import { useSyncExternalStore } from 'react';

// Kiosk diagnostics that run in the page itself, so a slow or broken screen can
// be looked at from the screen (owner's wrench panel > Debugging) without SSH or
// the browser's debug port. Imported once by Display.tsx; the web app never loads
// it. Everything is kept small and short: a ring of recent errors, a ring of
// recent API calls, and (when the performance readout is on) a ring of slow
// moments. Errors and slow moments are also saved to this browser's storage so a
// reload does not wipe the evidence.

export interface LogEntry {
  t: number; // epoch ms
  level: 'error' | 'warn' | 'unhandled';
  msg: string;
}
export interface ReqEntry {
  t: number;
  method: string;
  path: string; // no query string: kiosk links carry a token there
  status: number; // 0 = network failure
  ms: number;
}
export interface SlowEntry {
  t: number;
  fps: number;
  worstMs: number;
  slowFrames: number;
  longTasks: number;
  blockedMs: number;
  heapMb: number | null;
  ctx: string; // which dialog/panel was open
}
export interface HealthInfo {
  at: number; // epoch ms the logger last wrote it
  cpuTempC?: number;
  throttled?: string; // e.g. "0x0" or "0x50005"
  memUsedMb?: number;
  memTotalMb?: number;
  load1?: number;
  uptimeMin?: number;
}

const MAX_LOGS = 50;
const MAX_REQS = 30;
const MAX_SLOW = 100;
const STORE_KEY = 'roost.kiosk.diag';

export const bootAt = Date.now();

interface State {
  logs: LogEntry[];
  reqs: ReqEntry[];
  slow: SlowEntry[];
  lastOkAt: number;
  lastFailAt: number;
  lastFail: string;
  streamState: string;
  streamMsgAt: number;
}

const state: State = { logs: [], reqs: [], slow: [], lastOkAt: 0, lastFailAt: 0, lastFail: '', streamState: 'not started', streamMsgAt: 0 };

try {
  const saved = JSON.parse(window.localStorage.getItem(STORE_KEY) || 'null');
  if (saved && Array.isArray(saved.logs) && Array.isArray(saved.slow)) {
    state.logs = saved.logs.slice(-MAX_LOGS);
    state.slow = saved.slow.slice(-MAX_SLOW);
  }
} catch {
  // unreadable saved data: start fresh
}

// ---- change notification (throttled: this fires on every API call) ----
let version = 0;
const listeners = new Set<() => void>();
let notifyTimer: number | undefined;
function changed() {
  if (!listeners.size || notifyTimer !== undefined) return;
  notifyTimer = window.setTimeout(() => {
    notifyTimer = undefined;
    version += 1;
    listeners.forEach((fn) => fn());
  }, 400);
}
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
/** Re-renders the caller whenever the diagnostics change; read `diag` after. */
export function useDiag(): State {
  useSyncExternalStore(subscribe, () => version);
  return state;
}

let saveTimer: number | undefined;
function scheduleSave() {
  if (saveTimer !== undefined) return;
  saveTimer = window.setTimeout(() => {
    saveTimer = undefined;
    try {
      window.localStorage.setItem(STORE_KEY, JSON.stringify({ logs: state.logs, slow: state.slow }));
    } catch {
      // storage full or blocked: the in-memory copy still works
    }
  }, 5000);
}

// Kiosk tokens must never end up in a log someone copies into a chat.
function redact(s: string): string {
  return s
    .replace(/([?&](?:token|t)=)[^&\s"')]+/gi, '$1[hidden]')
    .replace(/x-kiosk-token\S*/gi, 'x-kiosk-token[hidden]')
    .replace(/\b[a-f0-9]{32,}\b/gi, '[hidden]');
}

function describe(v: unknown): string {
  if (typeof v === 'string') return v;
  if (v instanceof Error) return `${v.name}: ${v.message}`;
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

function addLog(level: LogEntry['level'], msg: string) {
  const text = redact(msg).slice(0, 400);
  const last = state.logs[state.logs.length - 1];
  if (last && last.msg === text && last.level === level && Date.now() - last.t < 2000) return; // same error in a loop
  state.logs.push({ t: Date.now(), level, msg: text });
  if (state.logs.length > MAX_LOGS) state.logs.shift();
  changed();
  scheduleSave();
}

export function clearLogs() {
  state.logs = [];
  changed();
  scheduleSave();
}
export function clearSlow() {
  state.slow = [];
  changed();
  scheduleSave();
}

/** Called once a second by the performance readout when something was slow. */
export function recordSlow(e: Omit<SlowEntry, 't'>) {
  const last = state.slow[state.slow.length - 1];
  if (last && Date.now() - last.t < 2000) return;
  state.slow.push({ t: Date.now(), ...e });
  if (state.slow.length > MAX_SLOW) state.slow.shift();
  changed();
  scheduleSave();
}

/** Which dialog or panel is open, read from the page (for slow-moment entries). */
export function currentContext(): string {
  try {
    return [...document.querySelectorAll('.fixed.inset-0,[role=dialog]')]
      .map((el) => {
        const h = el.querySelector('h1,h2,h3,[aria-label]');
        return ((h && ((h as HTMLElement).innerText || h.getAttribute('aria-label'))) || '').toString().trim().slice(0, 40);
      })
      .filter(Boolean)
      .join(' > ');
  } catch {
    return '';
  }
}

// ---- live-update stream status, reported by Display.tsx ----
export function noteStream(stateText: string) {
  state.streamState = stateText;
  changed();
}
export function noteStreamMessage() {
  state.streamMsgAt = Date.now();
  changed();
}

// ---- capture ----
if (!(window as unknown as { __roostDiag?: boolean }).__roostDiag) {
  (window as unknown as { __roostDiag?: boolean }).__roostDiag = true;

  for (const level of ['error', 'warn'] as const) {
    const orig = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      try {
        addLog(level, args.map(describe).join(' '));
      } catch {
        // never let logging break the page
      }
      orig(...args);
    };
  }
  window.addEventListener('error', (ev) => {
    addLog('unhandled', `${ev.message}${ev.filename ? ` (${ev.filename.split('/').pop()}:${ev.lineno})` : ''}`);
  });
  window.addEventListener('unhandledrejection', (ev) => {
    addLog('unhandled', `Promise rejected: ${describe(ev.reason)}`);
  });

  // Times every API call. Records path and status only, never the query string,
  // headers or body.
  const origFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const started = performance.now();
    let path = '';
    let method = init?.method ?? 'GET';
    try {
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (typeof input !== 'string' && !(input instanceof URL)) method = init?.method ?? input.method;
      path = new URL(raw, window.location.href).pathname;
    } catch {
      path = '';
    }
    const record = (status: number) => {
      if (!path.includes('/api/')) return;
      const ms = Math.round(performance.now() - started);
      state.reqs.push({ t: Date.now(), method, path, status, ms });
      if (state.reqs.length > MAX_REQS) state.reqs.shift();
      if (status >= 200 && status < 400) state.lastOkAt = Date.now();
      else {
        state.lastFailAt = Date.now();
        state.lastFail = `${status || 'no response'} ${method} ${path}`;
      }
      changed();
    };
    try {
      const res = await origFetch(input, init);
      record(res.status);
      return res;
    } catch (e) {
      record(0);
      throw e;
    }
  };
}

/** Pi health, pushed into the page by deploy/kiosk-perf-log.py through the browser's debug port. */
export function readHealth(): HealthInfo | null {
  const h = (window as unknown as { __roostHealth?: HealthInfo }).__roostHealth;
  return h && typeof h.at === 'number' ? h : null;
}

/** Everything useful in one block of plain text, for the Copy buttons. */
export function formatLogs(logs: LogEntry[]): string {
  return logs.map((l) => `${new Date(l.t).toLocaleTimeString()} ${l.level.toUpperCase()} ${l.msg}`).join('\n');
}
export function formatSlow(slow: SlowEntry[]): string {
  return slow
    .map(
      (s) =>
        `${new Date(s.t).toLocaleTimeString()} fps=${s.fps} worst=${s.worstMs}ms slow=${s.slowFrames} longtasks=${s.longTasks}/${s.blockedMs}ms` +
        `${s.heapMb !== null ? ` heap=${s.heapMb}MB` : ''}${s.ctx ? ` ctx=[${s.ctx}]` : ''}`,
    )
    .join('\n');
}
