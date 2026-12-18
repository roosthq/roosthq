import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import ScreensaverOverlay, { type OverlayData } from './ScreensaverOverlay';
import { useDialog } from './Dialog';
import {
  ANCHORS,
  ANCHOR_LABEL,
  PRESETS,
  WIDGET_IDS,
  WIDGET_META,
  applyPreset,
  clampPct,
  type PresetId,
} from './screensaverLayout';
import { screensaverPhotoUrl, type ScreensaverAnchor, type ScreensaverLayout, type ScreensaverPatch, type ScreensaverSettings, type ScreensaverWidgetId } from './api';

// Phase 2 of the screensaver: place every overlay widget by dragging it around
// a live preview. The preview is the real overlay drawn with sample data, and
// the shape switcher shows the same layout on a wide, a boxy and a portrait
// screen - positions are percentages, so it holds on all of them.

const RATIOS: Array<{ id: string; label: string; aspect: string; maxW: string }> = [
  { id: '16:9', label: 'Wide 16:9', aspect: '16 / 9', maxW: '100%' },
  { id: '4:3', label: 'Boxy 4:3', aspect: '4 / 3', maxW: '82%' },
  { id: '9:16', label: 'Portrait 9:16', aspect: '9 / 16', maxW: '36%' },
];

// Sample content so every widget has something to show while arranging.
function sampleData(): OverlayData {
  const d = new Date();
  const key = (n: number) => {
    const x = new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
    return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
  };
  const at = (h: number, m: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m).toISOString();
  return {
    // 11:59 PM on purpose: it is the widest a 12-hour clock can get, so the box in
    // the editor is as wide as the real clock will ever be.
    now: new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59),
    weather: {
      tempF: 72,
      label: 'Partly cloudy',
      icon: '⛅',
      lat: 0,
      lon: 0,
      forecast: [
        { date: key(1), hi: 75, lo: 55, icon: '☀️', label: 'Clear' },
        { date: key(2), hi: 71, lo: 52, icon: '⛅', label: 'Partly cloudy' },
        { date: key(3), hi: 66, lo: 50, icon: '🌦️', label: 'Showers' },
        { date: key(4), hi: 68, lo: 49, icon: '☀️', label: 'Clear' },
        { date: key(5), hi: 73, lo: 54, icon: '☀️', label: 'Clear' },
        { date: key(6), hi: 77, lo: 57, icon: '☀️', label: 'Clear' },
        { date: key(7), hi: 79, lo: 58, icon: '⛅', label: 'Partly cloudy' },
      ],
    },
    today: {
      events: [
        { id: 'e1', uid: 'e1', calendarId: 'c', title: 'Soccer practice', start: { dateTime: at(16, 30) } },
        { id: 'e2', uid: 'e2', calendarId: 'c', title: 'Dentist', start: { dateTime: at(18, 0) } },
        { id: 'e3', uid: 'e3', calendarId: 'c', title: 'Piano lesson', start: { dateTime: at(19, 0) } },
        { id: 'e4', uid: 'e4', calendarId: 'c', title: 'Parent teacher night', start: { dateTime: at(19, 30) } },
      ],
      chores: [
        { id: 'c1', title: 'Feed the dog', dueTime: '17:00', assignedTo: 'Sam' },
        { id: 'c2', title: 'Set the table', dueTime: '17:45', assignedTo: 'Riley' },
        { id: 'c3', title: 'Take out recycling', dueTime: null, assignedTo: 'Anyone' },
        { id: 'c4', title: 'Empty the dishwasher', dueTime: '18:15', assignedTo: 'Jo' },
        { id: 'c5', title: 'Practice violin', dueTime: '18:30', assignedTo: 'Sam' },
        { id: 'c6', title: 'Pack school bags', dueTime: '20:00', assignedTo: 'Riley' },
        { id: 'c7', title: 'Water the plants', dueTime: null, assignedTo: 'Jo' },
        { id: 'c8', title: 'Tidy your room', dueTime: '20:30', assignedTo: 'Sam' },
        { id: 'c9', title: 'Fold the laundry', dueTime: null, assignedTo: 'Anyone' },
      ],
    },
    people: {
      choresOn: true,
      tokensOn: true,
      people: [
        { id: 'p1', displayName: 'Sam', role: 'KID', avatar: null, presenceStatus: null, balance: 42, done: 3, total: 4 },
        { id: 'p2', displayName: 'Riley', role: 'KID', avatar: null, presenceStatus: null, balance: 18, done: 1, total: 3 },
        { id: 'p3', displayName: 'Jo', role: 'KID', avatar: null, presenceStatus: null, balance: 65, done: 2, total: 2 },
      ],
    },
    household: {
      today: key(0),
      meals: [{ date: key(0), title: 'Taco night' }],
      countdowns: [
        { id: 'k1', title: "Riley's birthday", emoji: '🎂', date: key(12) },
        { id: 'k2', title: 'Beach trip', emoji: '🏖️', date: key(30) },
        { id: 'k3', title: 'Grandma visits', emoji: '🏠', date: key(45) },
        { id: 'k4', title: 'Winter break', emoji: '⛷️', date: key(60) },
      ],
      announcements: [{ id: 'a1', text: 'Grandma is visiting this weekend. Please tidy your rooms.' }],
    },
    tokenIcon: 'coins',
  };
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-center gap-1.5 text-sm">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

// Saved on release, not on every step of the drag.
function RangeField({ label, value, min, max, step, suffix, onCommit }: { label: string; value: number; min: number; max: number; step: number; suffix: string; onCommit: (n: number) => void }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const commit = () => v !== value && onCommit(v);
  return (
    <label className="block text-sm">
      <span className="text-slate-600">{label}</span>
      <span className="mt-1 flex items-center gap-3">
        <input type="range" min={min} max={max} step={step} value={v} onChange={(e) => setV(Number(e.target.value))} onPointerUp={commit} onKeyUp={commit} onBlur={commit} className="w-48" />
        <span className="w-12 text-sm tabular-nums text-slate-500">
          {v}
          {suffix}
        </span>
      </span>
    </label>
  );
}

export default function ScreensaverLayoutEditor({
  settings,
  onPatch,
  children,
}: {
  settings: ScreensaverSettings;
  onPatch: (p: ScreensaverPatch) => Promise<void>;
  children?: ReactNode;
}) {
  const { confirm } = useDialog();
  const [ratio, setRatio] = useState(RATIOS[0]);
  const [selected, setSelected] = useState<ScreensaverWidgetId | null>('clock');
  // The layout as dragged but not yet saved. null = show what is saved.
  const [draft, setDraft] = useState<ScreensaverLayout | null>(null);
  const draftRef = useRef<ScreensaverLayout | null>(null);
  const setDraftBoth = (l: ScreensaverLayout | null) => {
    draftRef.current = l;
    setDraft(l);
  };
  const layout = draft ?? settings.layout;
  const canvasRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: ScreensaverWidgetId; startX: number; startY: number; origX: number; origY: number; moved: boolean } | null>(null);
  const data = useMemo(sampleData, []);

  const patchWidget = (id: ScreensaverWidgetId, p: NonNullable<ScreensaverPatch['layout']>[ScreensaverWidgetId]) => onPatch({ layout: { [id]: p } });

  function onWidgetDown(id: ScreensaverWidgetId, e: ReactPointerEvent<HTMLDivElement>) {
    e.preventDefault();
    setSelected(id);
    const p = layout[id];
    drag.current = { id, startX: e.clientX, startY: e.clientY, origX: p.x, origY: p.y, moved: false };
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  }

  useEffect(() => {
    function move(e: PointerEvent) {
      const d = drag.current;
      const box = canvasRef.current?.getBoundingClientRect();
      if (!d || !box) return;
      const dx = ((e.clientX - d.startX) / box.width) * 100;
      const dy = ((e.clientY - d.startY) / box.height) * 100;
      if (!d.moved && Math.abs(dx) + Math.abs(dy) < 0.6) return;
      d.moved = true;
      let x = d.origX + dx;
      let y = d.origY + dy;
      // A light pull toward the middle lines, so centering is easy.
      if (Math.abs(x - 50) < 1.6) x = 50;
      if (Math.abs(y - 50) < 1.6) y = 50;
      const base = draftRef.current ?? settings.layout;
      setDraftBoth({ ...base, [d.id]: { ...base[d.id], x: clampPct(x), y: clampPct(y) } });
    }
    function up() {
      const d = drag.current;
      drag.current = null;
      const cur = draftRef.current;
      if (!d?.moved || !cur) {
        setDraftBoth(null);
        return;
      }
      const p = cur[d.id];
      // Keep showing the dragged position until the save lands, then hand back
      // to the saved layout - otherwise the widget would jump back for a moment.
      void patchWidget(d.id, { x: p.x, y: p.y }).finally(() => setDraftBoth(null));
    }
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.layout]);

  // A starting point repositions the widgets it covers, so a layout someone has
  // spent time arranging must not be replaced by one stray tap. Only asks when
  // the preset would actually change something.
  async function startFrom(id: PresetId, label: string) {
    const next = applyPreset(settings.layout, id);
    const changed = WIDGET_IDS.filter((w) => {
      const a = settings.layout[w];
      const b = next[w];
      return a.x !== b.x || a.y !== b.y || a.anchor !== b.anchor || a.scale !== b.scale || a.show !== b.show;
    });
    if (changed.length === 0) return;
    const names = changed.map((w) => WIDGET_META[w].label).join(', ');
    const ok = await confirm(
      `"${label}" resets the position, size and on/off setting of ${changed.length} widget${changed.length === 1 ? '' : 's'} (${names}) and replaces anything you moved. Widgets it does not list stay where they are. This cannot be undone.`,
      { title: 'Reset your positions?', confirmLabel: 'Reset positions', danger: true },
    );
    if (ok) onPatch({ layout: next });
  }

  const sel = selected ? layout[selected] : null;
  const bg = settings.background;
  const canvasBg =
    bg.type === 'image' && bg.imageId
      ? { backgroundImage: `url(${screensaverPhotoUrl(bg.imageId, 'thumb')})`, backgroundSize: 'cover', backgroundPosition: 'center' }
      : bg.type === 'color'
        ? { backgroundColor: bg.color }
        : settings.mode === 'photos'
          ? { backgroundImage: 'linear-gradient(135deg, #334155 0%, #0f172a 55%, #1e293b 100%)' }
          : { backgroundColor: '#000' };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-slate-700">Start from</span>
        {PRESETS.map((p) => (
          <button
            key={p.id}
            onClick={() => void startFrom(p.id as PresetId, p.label)}
            className="rounded-full border px-3 py-1 text-xs hover:bg-slate-50"
          >
            {p.label}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-slate-700">Preview as</span>
        {RATIOS.map((r) => (
          <button
            key={r.id}
            onClick={() => setRatio(r)}
            className={`rounded-full border px-3 py-1 text-xs ${ratio.id === r.id ? 'bg-slate-800 text-white' : 'hover:bg-slate-50'}`}
          >
            {r.label}
          </button>
        ))}
        <span className="text-xs text-slate-400">Drag a widget to move it. Sample content shown.</span>
      </div>

      <div className="mx-auto" style={{ width: ratio.maxW }}>
        <div
          ref={canvasRef}
          className="relative overflow-hidden rounded-lg border"
          style={{ aspectRatio: ratio.aspect, ...canvasBg }}
          onPointerDown={(e) => {
            if (e.target === e.currentTarget || (e.target as HTMLElement).hasAttribute('data-ss-overlay')) setSelected(null);
          }}
        >
          {settings.mode === 'photos' && settings.dim > 0 && <div className="absolute inset-0" style={{ backgroundColor: `rgba(0,0,0,${settings.dim / 100})` }} />}
          <ScreensaverOverlay layout={layout} data={data} editing={{ selected, onPointerDown: onWidgetDown }} />
        </div>
      </div>

      <div>
        <div className="mb-1.5 text-sm font-medium text-slate-700">Widgets</div>
        <div className="flex flex-wrap gap-2">
          {WIDGET_IDS.map((id) => {
            const p = layout[id];
            return (
              <div key={id} className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs ${selected === id ? 'border-sky-500 bg-sky-50 text-sky-900' : ''}`}>
                <input type="checkbox" checked={p.show} onChange={(e) => { void patchWidget(id, { show: e.target.checked }); if (e.target.checked) setSelected(id); }} aria-label={`Show ${WIDGET_META[id].label}`} />
                <button onClick={() => setSelected(id)} className="font-medium">
                  {WIDGET_META[id].label}
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {selected && sel && (
        <div className="space-y-3 rounded-lg border p-3">
          <div>
            <div className="text-sm font-semibold">{WIDGET_META[selected].label}</div>
            <p className="text-xs text-slate-500">
              {WIDGET_META[selected].blurb}
              {WIDGET_META[selected].needs ? ` ${WIDGET_META[selected].needs}` : ''}
            </p>
          </div>
          <Toggle label="Show on the screensaver" checked={sel.show} onChange={(v) => void patchWidget(selected, { show: v })} />
          {sel.show && (
            <>
              <RangeField label="Size" value={sel.scale} min={40} max={300} step={5} suffix="%" onCommit={(n) => void patchWidget(selected, { scale: n })} />
              <label className="block text-sm">
                <span className="text-slate-600">Pinned by its</span>
                <select
                  value={sel.anchor}
                  onChange={(e) => void patchWidget(selected, { anchor: e.target.value as ScreensaverAnchor })}
                  className="mt-1 block rounded border px-2 py-1.5 text-sm"
                >
                  {ANCHORS.map((a) => (
                    <option key={a} value={a}>
                      {ANCHOR_LABEL[a]}
                    </option>
                  ))}
                </select>
                <span className="text-xs text-slate-400">Pin a widget by its right edge and a longer name grows to the left, not off the screen.</span>
              </label>
              <WidgetOptionsFields id={selected} opts={sel.opts} onChange={(o) => void patchWidget(selected, { opts: o })} />
            </>
          )}
        </div>
      )}
      {children}
    </div>
  );
}

function WidgetOptionsFields({ id, opts, onChange }: { id: ScreensaverWidgetId; opts: NonNullable<ScreensaverLayout[ScreensaverWidgetId]['opts']>; onChange: (o: ScreensaverLayout[ScreensaverWidgetId]['opts']) => void }) {
  const num = (label: string, key: 'max' | 'days', min: number, max: number) => (
    <label className="block text-sm">
      <span className="text-slate-600">{label}</span>
      <select value={opts[key] ?? min} onChange={(e) => onChange({ [key]: Number(e.target.value) })} className="mt-1 block rounded border px-2 py-1.5 text-sm">
        {Array.from({ length: max - min + 1 }, (_, i) => min + i).map((n) => (
          <option key={n} value={n}>
            {n}
          </option>
        ))}
      </select>
    </label>
  );
  if (id === 'clock') return <Toggle label="24-hour time" checked={!!opts.hour24} onChange={(v) => onChange({ hour24: v })} />;
  if (id === 'forecast') return num('Days to show', 'days', 2, 7);
  if (id === 'today') return num('Most rows to show', 'max', 1, 10);
  if (id === 'countdowns') return num('Most countdowns to show', 'max', 1, 4);
  if (id === 'people') {
    return (
      <div className="space-y-1.5">
        <Toggle label="Kids only (leave adults out)" checked={opts.kidsOnly !== false} onChange={(v) => onChange({ kidsOnly: v })} />
        <Toggle label="Chores done today" checked={opts.progress !== false} onChange={(v) => onChange({ progress: v })} />
        <Toggle label="Token balance" checked={opts.balances !== false} onChange={(v) => onChange({ balances: v })} />
        <p className="text-xs text-slate-400">Balances only appear for people who have tokens turned on. Anyone passing the wall display can read this, so switch it off if you would rather not show them.</p>
      </div>
    );
  }
  return null;
}
