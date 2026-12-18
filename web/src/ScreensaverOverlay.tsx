import { useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import Logo from './Logo';
import LucideIcon from './LucideIcon';
import { formatTokenAmount } from './TokenBadge';
import { parseLocalDate, type WeatherNow } from './useWeather';
import { alignFor, anchorStyle, WIDGET_IDS } from './screensaverLayout';
import type { CalEvent, ScreensaverLayout, ScreensaverPeopleGlance, ScreensaverWidgetId, ScreensaverWidgetPlacement } from './api';

// Everything drawn over the screensaver background. It is used twice: by the
// real kiosk screensaver, and by the layout editor in Settings (with sample
// data), so the preview is the real thing and not a drawing of it.
//
// Sizes are in em. Each widget's font-size comes from one "unit" - 1% of the
// shorter side of the overlay - times the widget's scale, so a layout looks
// the same on a 1080p wall display, a phone-sized preview and a portrait screen.

export interface OverlayHousehold {
  today: string;
  meals: Array<{ date: string; title: string; isEatingOut?: boolean; eatOutPlaceName?: string | null }>;
  countdowns: Array<{ id: string; title: string; emoji: string; date: string }>;
  announcements: Array<{ id: string; text: string }>;
}

export interface OverlayToday {
  chores: Array<{ id: string; title: string; dueTime: string | null; assignedTo: string }>;
  events: CalEvent[];
}

export interface OverlayData {
  now: Date;
  weather: WeatherNow | null;
  today: OverlayToday | null;
  people: ScreensaverPeopleGlance | null;
  household: OverlayHousehold | null;
  tokenIcon: string;
}

export interface OverlayEditing {
  selected: ScreensaverWidgetId | null;
  onPointerDown: (id: ScreensaverWidgetId, e: ReactPointerEvent<HTMLDivElement>) => void;
}

const WHITE = '#fff';
const SOFT = 'rgba(255,255,255,0.82)';
const MUTED = 'rgba(255,255,255,0.64)';

function isAllDay(e: CalEvent): boolean {
  return !!e.start?.date && !e.start?.dateTime;
}
function eventTime(e: CalEvent): string {
  if (isAllDay(e)) return 'All day';
  if (!e.start?.dateTime) return '';
  return new Date(e.start.dateTime).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', hour12: true });
}
function choreTime(hhmm: string | null): string {
  if (!hhmm) return '';
  const [hh, mm] = hhmm.split(':').map(Number);
  return new Date(2000, 0, 1, hh, mm).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', hour12: true });
}

function localDateKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function daysUntil(todayKey: string, date: string): number {
  const a = parseLocalDate(todayKey).getTime();
  const b = parseLocalDate(date).getTime();
  return Math.round((b - a) / 86_400_000);
}

const shadow = '0 1px 8px rgba(0,0,0,0.7), 0 0 2px rgba(0,0,0,0.5)';

function Heading({ children }: { children: ReactNode }) {
  return (
    <div style={{ fontSize: '0.8em', fontWeight: 600, letterSpacing: '0.08em', textTransform: 'uppercase', color: MUTED }}>{children}</div>
  );
}

// ---- the widgets ----

function ClockW({ p, d }: { p: ScreensaverWidgetPlacement; d: OverlayData }) {
  const hour24 = !!p.opts.hour24;
  return (
    <div style={{ fontSize: '6.4em', fontWeight: 700, lineHeight: 1, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
      {d.now.toLocaleTimeString(undefined, { hour: hour24 ? '2-digit' : 'numeric', minute: '2-digit', hour12: !hour24 })}
    </div>
  );
}

function DateW({ d }: { d: OverlayData }) {
  return (
    <div style={{ fontSize: '1.7em', color: SOFT, whiteSpace: 'nowrap' }}>
      {d.now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}
    </div>
  );
}

function WeatherW({ d }: { d: OverlayData }) {
  if (!d.weather) return null;
  return (
    <div style={{ fontSize: '1.7em', color: SOFT, whiteSpace: 'nowrap' }} title={d.weather.label}>
      {d.weather.icon} {d.weather.tempF}°F
      <span style={{ fontSize: '0.7em', color: MUTED, marginLeft: '0.6em' }}>{d.weather.label}</span>
    </div>
  );
}

function ForecastW({ p, d }: { p: ScreensaverWidgetPlacement; d: OverlayData }) {
  const days = d.weather?.forecast.slice(0, p.opts.days ?? 5) ?? [];
  if (days.length === 0) return null;
  return (
    <div style={{ display: 'flex', gap: '1.4em' }}>
      {days.map((day) => (
        <div key={day.date} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.15em', fontSize: '1.05em', color: SOFT }} title={day.label}>
          <span>{parseLocalDate(day.date).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' })}</span>
          <span style={{ fontSize: '1.4em' }}>{day.icon}</span>
          <span>
            {day.hi}°<span style={{ color: MUTED }}>/{day.lo}°</span>
          </span>
        </div>
      ))}
    </div>
  );
}

function TodayW({ p, d }: { p: ScreensaverWidgetPlacement; d: OverlayData }) {
  const max = p.opts.max ?? 6;
  const rows = [
    ...(d.today?.events ?? []).map((e) => ({ key: `e${e.id}`, time: eventTime(e), label: e.title || 'Untitled event', who: '' })),
    ...(d.today?.chores ?? []).map((c) => ({ key: `c${c.id}`, time: choreTime(c.dueTime) || 'Today', label: c.title, who: c.assignedTo })),
  ];
  const shown = rows.slice(0, max);
  const more = rows.length - shown.length;
  return (
    <div style={{ width: '24em', textAlign: 'left' }}>
      <Heading>Today</Heading>
      <ul style={{ listStyle: 'none', margin: '0.6em 0 0', padding: 0, display: 'flex', flexDirection: 'column', gap: '0.45em', fontSize: '1.6em' }}>
        {shown.map((r) => (
          <li key={r.key} style={{ display: 'flex', alignItems: 'baseline', gap: '0.5em' }}>
            <span style={{ width: '4.6em', flexShrink: 0, fontSize: '0.62em', color: MUTED }}>{r.time}</span>
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {r.label}
              {r.who && <span style={{ color: MUTED }}> · {r.who}</span>}
            </span>
          </li>
        ))}
        {rows.length === 0 && <li style={{ color: MUTED }}>Nothing on the books today.</li>}
        {more > 0 && <li style={{ fontSize: '0.7em', color: MUTED }}>+{more} more</li>}
      </ul>
    </div>
  );
}

function PeopleW({ p, d }: { p: ScreensaverWidgetPlacement; d: OverlayData }) {
  const g = d.people;
  if (!g) return null;
  const kidsOnly = p.opts.kidsOnly !== false;
  const list = g.people.filter((x) => (kidsOnly ? x.role === 'CHILD' || x.role === 'KID' : true) && x.presenceStatus !== 'VACATION');
  const showBal = p.opts.balances !== false;
  const showProg = p.opts.progress !== false;
  if (list.length === 0) return null;
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: '1.4em 2.4em' }}>
      {list.map((x) => {
        const pct = x.total > 0 ? Math.round((x.done / x.total) * 100) : 0;
        const balance = showBal && x.balance !== null ? x.balance : null;
        const progress = showProg && g.choresOn;
        return (
          <div key={x.id} style={{ display: 'flex', alignItems: 'center', gap: '0.8em' }}>
            {x.avatar ? (
              <img src={x.avatar} alt="" style={{ width: '3.2em', height: '3.2em', borderRadius: '50%', objectFit: 'cover', flexShrink: 0 }} />
            ) : (
              <span
                style={{
                  width: '3.2em',
                  height: '3.2em',
                  borderRadius: '50%',
                  flexShrink: 0,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  background: 'rgba(255,255,255,0.22)',
                  fontSize: '1.4em',
                  fontWeight: 600,
                }}
              >
                {x.displayName.charAt(0).toUpperCase()}
              </span>
            )}
            <div style={{ minWidth: '7em' }}>
              <div style={{ fontSize: '1.5em', fontWeight: 600, lineHeight: 1.1 }}>{x.displayName}</div>
              {progress && (
                <>
                  <div style={{ marginTop: '0.35em', height: '0.35em', borderRadius: '1em', background: 'rgba(255,255,255,0.25)', overflow: 'hidden' }}>
                    <div style={{ width: `${pct}%`, height: '100%', background: pct >= 100 ? '#4ade80' : '#fbbf24' }} />
                  </div>
                  <div style={{ marginTop: '0.25em', fontSize: '1.05em', color: SOFT }}>
                    {x.total === 0 ? 'No chores today' : pct >= 100 ? 'All done' : `${x.done} of ${x.total} done`}
                  </div>
                </>
              )}
              {balance !== null && (
                <div style={{ marginTop: '0.25em', display: 'inline-flex', alignItems: 'center', gap: '0.35em', fontSize: '1.15em', color: '#fde68a', fontWeight: 600 }}>
                  <LucideIcon name={d.tokenIcon} size="1.05em" />
                  {formatTokenAmount(balance)}
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function TonightW({ d }: { d: OverlayData }) {
  const meal = d.household?.meals.find((m) => m.date === d.household?.today);
  if (!meal) return null;
  return (
    <div>
      <Heading>Tonight</Heading>
      <div style={{ marginTop: '0.3em', fontSize: '2em', fontWeight: 600, lineHeight: 1.15, maxWidth: '16em' }}>
        {meal.isEatingOut ? `Eating out${meal.eatOutPlaceName ? `: ${meal.eatOutPlaceName}` : ''}` : meal.title}
      </div>
    </div>
  );
}

function CountdownsW({ p, d }: { p: ScreensaverWidgetPlacement; d: OverlayData }) {
  const h = d.household;
  // The bundle can be a day old when the screensaver runs past midnight, so count
  // from whichever "today" is later and drop anything already over.
  const nowKey = localDateKey();
  const todayKey = h && h.today > nowKey ? h.today : nowKey;
  const list = (h?.countdowns ?? []).filter((c) => daysUntil(todayKey, c.date) >= 0).slice(0, p.opts.max ?? 2);
  if (!h || list.length === 0) return null;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.7em' }}>
      {list.map((c) => {
        const n = daysUntil(todayKey, c.date);
        return (
          <div key={c.id} style={{ display: 'flex', alignItems: 'center', gap: '0.7em' }}>
            <span style={{ fontSize: '2em', lineHeight: 1, display: 'inline-flex' }}>
              <LucideIcon name={c.emoji} size="1em" />
            </span>
            <div>
              <div style={{ fontSize: '1.5em', fontWeight: 600, lineHeight: 1.1 }}>{c.title}</div>
              <div style={{ fontSize: '1.1em', color: SOFT }}>{n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : `in ${n} days`}</div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function AnnouncementW({ d }: { d: OverlayData }) {
  const a = d.household?.announcements[0];
  if (!a) return null;
  return (
    <div
      style={{
        maxWidth: '34em',
        fontSize: '1.7em',
        lineHeight: 1.25,
        display: '-webkit-box',
        WebkitLineClamp: 3,
        WebkitBoxOrient: 'vertical',
        overflow: 'hidden',
      }}
    >
      {a.text}
    </div>
  );
}

function renderWidget(id: ScreensaverWidgetId, p: ScreensaverWidgetPlacement, d: OverlayData): ReactNode {
  switch (id) {
    case 'logo':
      return <Logo size={40} em />;
    case 'clock':
      return <ClockW p={p} d={d} />;
    case 'date':
      return <DateW d={d} />;
    case 'weather':
      return <WeatherW d={d} />;
    case 'forecast':
      return <ForecastW p={p} d={d} />;
    case 'today':
      return <TodayW p={p} d={d} />;
    case 'people':
      return <PeopleW p={p} d={d} />;
    case 'tonight':
      return <TonightW d={d} />;
    case 'countdowns':
      return <CountdownsW p={p} d={d} />;
    case 'announcement':
      return <AnnouncementW d={d} />;
  }
}

// Stacking order: later in the list draws on top.
const ORDER: ScreensaverWidgetId[] = WIDGET_IDS;

export default function ScreensaverOverlay({
  layout,
  data,
  editing,
  drift,
  className,
  style,
}: {
  layout: ScreensaverLayout;
  data: OverlayData;
  editing?: OverlayEditing;
  // A style for the layer that slowly wanders (burn-in protection on the kiosk).
  drift?: CSSProperties;
  className?: string;
  style?: CSSProperties;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // 1% of the shorter side, in px. Measured, because container query units are
  // not on every Chromium a wall display might run.
  const [unit, setUnit] = useState(() => (typeof window === 'undefined' ? 10 : Math.min(window.innerWidth, window.innerHeight) / 100));
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) setUnit(Math.min(r.width, r.height) / 100);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Keep every widget on the screen. A layout built on a wide screen can put a
  // centered widget so near an edge of a narrow one that half of it falls off;
  // each widget is measured and nudged back inside, never the other way round.
  const layerRef = useRef<HTMLDivElement>(null);
  const [nudge, setNudge] = useState<Partial<Record<ScreensaverWidgetId, { x: number; y: number }>>>({});
  const shownKey = WIDGET_IDS.map((id) => (layout[id]?.show ? `${id}:${layout[id].x},${layout[id].y},${layout[id].anchor},${layout[id].scale}` : '')).join('|');
  useLayoutEffect(() => {
    const layer = layerRef.current;
    if (!layer) return;
    const box = layer.getBoundingClientRect();
    const margin = box.width * 0.015;
    const next: Partial<Record<ScreensaverWidgetId, { x: number; y: number }>> = {};
    let changed = false;
    layer.querySelectorAll<HTMLElement>('[data-widget]').forEach((el) => {
      const id = el.dataset.widget as ScreensaverWidgetId;
      const cur = nudge[id] ?? { x: 0, y: 0 };
      const r = el.getBoundingClientRect();
      const left = r.left - cur.x;
      const right = r.right - cur.x;
      const top = r.top - cur.y;
      const bottom = r.bottom - cur.y;
      let x = 0;
      let y = 0;
      if (right > box.right - margin) x = box.right - margin - right;
      if (left + x < box.left + margin) x = box.left + margin - left;
      if (bottom > box.bottom - margin) y = box.bottom - margin - bottom;
      if (top + y < box.top + margin) y = box.top + margin - top;
      x = Math.round(x);
      y = Math.round(y);
      next[id] = { x, y };
      if (Math.abs(x - cur.x) > 1 || Math.abs(y - cur.y) > 1) changed = true;
    });
    if (changed) setNudge(next);
  }); // after every render: cheap, and a widget's size changes with its data
  void shownKey;

  return (
    <div ref={ref} className={className} style={{ position: 'absolute', inset: 0, overflow: 'hidden', ...style }} data-ss-overlay="">
      <div ref={layerRef} style={{ position: 'absolute', inset: 0, ...drift }}>
        {ORDER.map((id) => {
          const p = layout[id];
          if (!p?.show) return null;
          const body = renderWidget(id, p, data);
          // In the kiosk a widget with nothing to say draws nothing. In the editor
          // it still needs a box to grab, so it gets a placeholder.
          if (body === null && !editing) return null;
          const align = alignFor(p.anchor);
          const sel = editing?.selected === id;
          return (
            <div
              key={id}
              data-widget={id}
              onPointerDown={editing ? (e) => editing.onPointerDown(id, e) : undefined}
              style={{
                position: 'absolute',
                ...anchorStyle(p),
                marginLeft: nudge[id]?.x ?? 0,
                marginTop: nudge[id]?.y ?? 0,
                fontSize: `${unit * 1.05 * (p.scale / 100)}px`,
                color: WHITE,
                textAlign: align,
                textShadow: shadow,
                display: 'flex',
                flexDirection: 'column',
                alignItems: align === 'left' ? 'flex-start' : align === 'right' ? 'flex-end' : 'center',
                width: 'max-content',
                maxWidth: '96%',
                ...(editing
                  ? {
                      cursor: 'grab',
                      touchAction: 'none',
                      userSelect: 'none',
                      outline: sel ? '2px solid #38bdf8' : '1px dashed rgba(255,255,255,0.35)',
                      outlineOffset: '0.3em',
                      zIndex: sel ? 5 : 1,
                    }
                  : {}),
              }}
            >
              {body ?? <span style={{ fontSize: '1em', color: MUTED }}>(nothing to show yet)</span>}
            </div>
          );
        })}
      </div>
    </div>
  );
}
