import { useEffect, useState, type ReactNode } from 'react';
import { BASE_URL } from './api';
import { linkDefaults, resetPerfFlags, setDebugOverlay, setPerfLow, useDebugOverlay, usePerfLow } from './kioskPerf';
import { bootAt, clearLogs, clearSlow, formatLogs, formatSlow, readHealth, useDiag, type HealthInfo } from './kioskDiag';

export interface KioskDebugActions {
  reload: () => void;
  refreshData: () => void;
  startScreensaver: () => void;
}

// Owner-only. Everything here is read from the page itself, so it works on any
// kiosk with no setup, except the Pi health block, which needs the optional
// logger script running on the kiosk computer (deploy/kiosk-perf-log.py).

function ago(t: number, now: number): string {
  if (!t) return 'never';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 90) return `${s} s ago`;
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  return `${Math.round(s / 3600)} h ago`;
}

function Section({ title, children, open = true }: { title: string; children: ReactNode; open?: boolean }) {
  return (
    <details open={open} className="rounded border">
      <summary className="cursor-pointer select-none px-3 py-2 text-sm font-semibold">{title}</summary>
      <div className="flex flex-col gap-2 border-t p-3 text-sm">{children}</div>
    </details>
  );
}

function Row({ label, value, tone }: { label: string; value: string; tone?: 'good' | 'warn' | 'bad' }) {
  const color = tone === 'good' ? '#16a34a' : tone === 'warn' ? '#d97706' : tone === 'bad' ? '#dc2626' : undefined;
  return (
    <div className="flex items-start justify-between gap-3">
      <span className="shrink-0 text-slate-500">{label}</span>
      <span className="min-w-0 break-words text-right font-medium" style={{ color }}>
        {value}
      </span>
    </div>
  );
}

function Toggle({ label, help, checked, onChange }: { label: string; help: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-3 rounded border p-3">
      <span className="min-w-0">
        <span className="block font-medium">{label}</span>
        <span className="block text-xs text-slate-400">{help}</span>
      </span>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="h-6 w-6 shrink-0" aria-label={label} />
    </label>
  );
}

function Btn({ onClick, children, danger }: { onClick: () => void; children: ReactNode; danger?: boolean }) {
  return (
    <button onClick={onClick} className={`rounded border px-3 py-1.5 text-xs hover:bg-slate-50 ${danger ? 'text-red-600' : ''}`}>
      {children}
    </button>
  );
}

function CopyBtn({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setDone(true);
    window.setTimeout(() => setDone(false), 1500);
  };
  return <Btn onClick={copy}>{done ? 'Copied' : 'Copy'}</Btn>;
}

export default function KioskDebugTab({ actions }: { actions: KioskDebugActions }) {
  const debugOn = useDebugOverlay();
  const perfLow = usePerfLow();
  const diag = useDiag();
  const [now, setNow] = useState(Date.now());
  const [health, setHealth] = useState<HealthInfo | null>(readHealth);
  const [ping, setPing] = useState<string>('');
  const [busy, setBusy] = useState(false);

  // Clock for the "x s ago" labels, and a fresh look at the health block the
  // logger script writes into the page.
  useEffect(() => {
    const id = window.setInterval(() => {
      setNow(Date.now());
      setHealth(readHealth());
    }, 2000);
    return () => window.clearInterval(id);
  }, []);

  const testConnection = async () => {
    setPing('testing...');
    const t0 = performance.now();
    try {
      const res = await fetch(`${BASE_URL}/health`, { cache: 'no-store' });
      setPing(`${res.status} in ${Math.round(performance.now() - t0)} ms`);
    } catch (e) {
      setPing(`failed: ${e instanceof Error ? e.message : 'no response'}`);
    }
  };

  const clearCachesAndReload = async () => {
    setBusy(true);
    try {
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister()));
      }
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
    } finally {
      actions.reload();
    }
  };

  const recentReqs = [...diag.reqs].reverse().slice(0, 8);
  const slowReqs = diag.reqs.filter((r) => r.ms > 1500).length;
  const lastOkAge = diag.lastOkAt ? (now - diag.lastOkAt) / 1000 : Infinity;
  const streamQuiet = diag.streamMsgAt ? (now - diag.streamMsgAt) / 1000 : Infinity;
  const healthFresh = health && now - health.at < 20_000;
  const throttled = health?.throttled && health.throttled !== '0x0';
  const logs = [...diag.logs].reverse();
  const slow = [...diag.slow].reverse();

  return (
    <div className="flex flex-col gap-3 text-sm">
      <Section title="Switches (saved on this device only)">
        <Toggle
          label="Performance readout"
          help="Frame rate, slow frames, long tasks, memory and the graphics chip, in the bottom-left corner. Also fills the slow-moments list below."
          checked={debugOn}
          onChange={setDebugOverlay}
        />
        <Toggle
          label="Light mode"
          help="Flat panels, no shadows or looping motion, plain screensaver. Makes slow screens smoother."
          checked={perfLow}
          onChange={setPerfLow}
        />
        <p className="text-xs text-slate-400">
          The readout draws every frame itself, so it makes a slow screen a little slower: leave it off when you are not measuring. The
          kiosk link's own flags (<code>&amp;debug=1</code>, <code>&amp;perf=low</code>) only apply to a device you have never switched
          here. This link has readout {linkDefaults.debug ? 'on' : 'off'} and light mode {linkDefaults.perfLow ? 'on' : 'off'}.
        </p>
        <div>
          <Btn
            onClick={() => {
              resetPerfFlags();
            }}
          >
            Reset both to the link's defaults
          </Btn>
        </div>
      </Section>

      <Section title="Connection">
        <Row label="Browser says online" value={navigator.onLine ? 'yes' : 'NO'} tone={navigator.onLine ? 'good' : 'bad'} />
        <Row
          label="Last successful data request"
          value={ago(diag.lastOkAt, now)}
          tone={lastOkAge < 600 ? 'good' : lastOkAge < 3600 ? 'warn' : 'bad'}
        />
        <Row label="Last failed request" value={diag.lastFailAt ? `${diag.lastFail} (${ago(diag.lastFailAt, now)})` : 'none since page load'} tone={diag.lastFailAt ? 'warn' : 'good'} />
        <Row
          label="Live updates stream"
          value={`${diag.streamState}${diag.streamMsgAt ? `, last message ${ago(diag.streamMsgAt, now)}` : ''}`}
          tone={diag.streamState === 'connected' ? (streamQuiet < 120 ? 'good' : 'warn') : 'bad'}
        />
        <Row label="Page loaded" value={`${ago(bootAt, now).replace(' ago', '')} ago (${new Date(bootAt).toLocaleString()})`} />
        <Row label="Slow requests this page (over 1.5 s)" value={String(slowReqs)} tone={slowReqs ? 'warn' : undefined} />
        <div className="flex items-center gap-2">
          <Btn onClick={testConnection}>Test connection</Btn>
          {ping && <span className="text-xs text-slate-500">{ping}</span>}
        </div>
        {recentReqs.length > 0 && (
          <div className="rounded border">
            <div className="border-b px-2 py-1 text-xs font-semibold text-slate-500">Latest requests</div>
            <ul className="max-h-40 overflow-y-auto text-xs">
              {recentReqs.map((r, i) => (
                <li key={i} className="flex items-center justify-between gap-2 border-b px-2 py-1 last:border-b-0">
                  <span className="min-w-0 truncate">
                    {r.method} {r.path.replace(/^\/api/, '')}
                  </span>
                  <span className="shrink-0" style={{ color: r.status >= 200 && r.status < 400 ? undefined : '#dc2626' }}>
                    {r.status || 'failed'} / {r.ms} ms
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Section>

      <Section title="Kiosk computer health (Raspberry Pi)">
        {healthFresh && health ? (
          <>
            {health.cpuTempC !== undefined && (
              <Row label="CPU temperature" value={`${health.cpuTempC.toFixed(1)} C`} tone={health.cpuTempC >= 80 ? 'bad' : health.cpuTempC >= 70 ? 'warn' : 'good'} />
            )}
            {health.throttled !== undefined && (
              <Row label="Throttling flags" value={throttled ? `${health.throttled} (was throttled or under-volted)` : 'none'} tone={throttled ? 'bad' : 'good'} />
            )}
            {health.memUsedMb !== undefined && health.memTotalMb !== undefined && (
              <Row label="Memory used" value={`${health.memUsedMb} / ${health.memTotalMb} MB`} tone={health.memUsedMb / health.memTotalMb > 0.9 ? 'warn' : undefined} />
            )}
            {health.load1 !== undefined && <Row label="Load (1 min)" value={health.load1.toFixed(2)} />}
            {health.uptimeMin !== undefined && <Row label="Computer up" value={`${Math.round(health.uptimeMin / 60)} h`} />}
            <p className="text-xs text-slate-400">Updated {ago(health.at, now)} by the logger script.</p>
          </>
        ) : (
          <p className="text-xs text-slate-400">
            No health numbers. A web page cannot read the computer's temperature, so these come from the optional logger script
            (<code>python3 deploy/kiosk-perf-log.py</code> on the kiosk computer), which hands them to this page. Not running, or this is not a Pi.
          </p>
        )}
      </Section>

      <Section title={`Errors and warnings from this page (${diag.logs.length})`} open={diag.logs.length > 0}>
        {logs.length === 0 ? (
          <p className="text-xs text-slate-400">Nothing logged. Errors the page reports are kept here (last 50, saved across reloads), with kiosk tokens hidden.</p>
        ) : (
          <>
            <ul className="max-h-48 overflow-y-auto rounded border text-xs">
              {logs.map((l, i) => (
                <li key={i} className="border-b px-2 py-1 last:border-b-0">
                  <span className="text-slate-400">{new Date(l.t).toLocaleTimeString()} </span>
                  <span className="font-semibold" style={{ color: l.level === 'warn' ? '#d97706' : '#dc2626' }}>
                    {l.level}
                  </span>{' '}
                  <span className="break-words">{l.msg}</span>
                </li>
              ))}
            </ul>
            <div className="flex gap-2">
              <CopyBtn text={formatLogs(diag.logs)} />
              <Btn onClick={clearLogs}>Clear</Btn>
            </div>
          </>
        )}
      </Section>

      <Section title={`Slow moments (${diag.slow.length})`} open={diag.slow.length > 0}>
        {slow.length === 0 ? (
          <p className="text-xs text-slate-400">
            {debugOn
              ? 'Nothing slow recorded yet. Use the screen normally and slow moments show up here.'
              : 'Turn the performance readout on above to record slow moments (frame rate under 45, a frame over 100 ms, or a long task). Last 100, saved across reloads.'}
          </p>
        ) : (
          <>
            <ul className="max-h-48 overflow-y-auto rounded border font-mono text-xs">
              {slow.map((s, i) => (
                <li key={i} className="border-b px-2 py-1 last:border-b-0">
                  {new Date(s.t).toLocaleTimeString()} fps={s.fps} worst={s.worstMs}ms slow={s.slowFrames} tasks={s.longTasks}/{s.blockedMs}ms
                  {s.heapMb !== null ? ` heap=${s.heapMb}MB` : ''}
                  {s.ctx ? ` [${s.ctx}]` : ''}
                </li>
              ))}
            </ul>
            <div className="flex gap-2">
              <CopyBtn text={formatSlow(diag.slow)} />
              <Btn onClick={clearSlow}>Clear</Btn>
            </div>
          </>
        )}
      </Section>

      <Section title="Actions">
        <div className="flex flex-wrap gap-2">
          <Btn onClick={actions.refreshData}>Refresh data now</Btn>
          <Btn onClick={actions.startScreensaver}>Start screensaver now</Btn>
          <Btn onClick={actions.reload}>Reload this page</Btn>
          <Btn onClick={clearCachesAndReload} danger>
            {busy ? 'Clearing...' : 'Clear caches and reload'}
          </Btn>
        </div>
        <p className="text-xs text-slate-400">
          Reload fetches a fresh copy of the page. Clear caches also removes anything the browser stored for this site first. Your saved
          switches above are kept. Either reload puts this screen back on the profile picker.
        </p>
      </Section>

      <Section title="Where the logs are" open={false}>
        <p className="text-xs text-slate-400">
          The lists above live in this page (and this browser's storage). For a record that survives a cleared browser, run the optional
          logger on the kiosk computer while the readout is on. It writes to the home folder of the user that runs it:
        </p>
        <ul className="flex flex-col gap-1.5 text-xs">
          <li className="rounded border p-2">
            <code className="font-semibold">~/kiosk-perf.log</code>
            <span className="block text-slate-400">A line every 2 seconds while the screen is slow, otherwise one a minute. Slow lines say SLOW.</span>
          </li>
          <li className="rounded border p-2">
            <code className="font-semibold">~/kiosk-perf-trace.log</code>
            <span className="block text-slate-400">What the browser was busy with, saved automatically when the frame rate stays under 40.</span>
          </li>
          <li className="rounded border p-2">
            <code className="font-semibold">deploy/kiosk-perf-log.py</code>
            <span className="block text-slate-400">
              The logger, in the Roost HQ source. Run <code>python3 deploy/kiosk-perf-log.py</code> on the kiosk computer. It needs Chromium
              started with <code>--remote-debugging-port=9222</code>. Read a log with <code>tail -f ~/kiosk-perf.log</code>. It also feeds the
              health block above.
            </span>
          </li>
        </ul>
      </Section>
    </div>
  );
}
