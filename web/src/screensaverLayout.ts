import type { ScreensaverAnchor, ScreensaverLayout, ScreensaverWidgetId, ScreensaverWidgetPlacement } from './api';

// The overlay on a display's screensaver is a set of widgets, each pinned to a
// point on the screen. The server (screensaver-settings.ts) owns validation and
// the defaults for a display that has never saved a layout; this file holds what
// only the client needs: what each widget is called, how an anchor maps to CSS,
// and the one-click starting layouts in the editor.

export const WIDGET_IDS: ScreensaverWidgetId[] = ['logo', 'clock', 'date', 'weather', 'forecast', 'today', 'people', 'tonight', 'countdowns', 'announcement'];

export interface WidgetMeta {
  label: string;
  blurb: string;
  // Needs household data, a feature, or similar - shown as a hint in the editor.
  needs?: string;
}

export const WIDGET_META: Record<ScreensaverWidgetId, WidgetMeta> = {
  logo: { label: 'Logo', blurb: 'The Roost HQ owl and name.' },
  clock: { label: 'Clock', blurb: 'The time, big.' },
  date: { label: 'Date', blurb: 'Day of the week, month and day.' },
  weather: { label: 'Weather now', blurb: 'Current temperature and conditions.', needs: 'Needs a weather location on the display.' },
  forecast: { label: 'Forecast', blurb: 'The next few days at a glance.', needs: 'Needs a weather location on the display.' },
  today: { label: 'Today', blurb: "Today's events and chores still to do." },
  people: { label: 'People', blurb: 'Everyone at home: chores done today and token balances.' },
  tonight: { label: "Tonight's dinner", blurb: "What's on the meal plan for tonight.", needs: 'Needs Household, Dinner plans.' },
  countdowns: { label: 'Countdowns', blurb: 'Birthdays and trips coming up.', needs: 'Needs Household, Countdowns.' },
  announcement: { label: 'Announcement', blurb: 'The latest family announcement.', needs: 'Needs Household, Announcements.' },
};

export const ANCHORS: ScreensaverAnchor[] = ['tl', 't', 'tr', 'l', 'c', 'r', 'bl', 'b', 'br'];

const ANCHOR_PCT: Record<ScreensaverAnchor, [number, number]> = {
  tl: [0, 0],
  t: [50, 0],
  tr: [100, 0],
  l: [0, 50],
  c: [50, 50],
  r: [100, 50],
  bl: [0, 100],
  b: [50, 100],
  br: [100, 100],
};

// CSS to put a widget's anchor point at (x%, y%) of its positioned parent.
export function anchorStyle(p: Pick<ScreensaverWidgetPlacement, 'x' | 'y' | 'anchor'>): { left: string; top: string; transform: string } {
  const [ax, ay] = ANCHOR_PCT[p.anchor];
  return { left: `${p.x}%`, top: `${p.y}%`, transform: `translate(${-ax}%, ${-ay}%)` };
}

export type Align = 'left' | 'center' | 'right';
// Text inside a widget lines up with the edge it is pinned to.
export function alignFor(anchor: ScreensaverAnchor): Align {
  const col = ANCHOR_PCT[anchor][0];
  return col === 0 ? 'left' : col === 100 ? 'right' : 'center';
}

export const ANCHOR_LABEL: Record<ScreensaverAnchor, string> = {
  tl: 'Top left',
  t: 'Top',
  tr: 'Top right',
  l: 'Left',
  c: 'Center',
  r: 'Right',
  bl: 'Bottom left',
  b: 'Bottom',
  br: 'Bottom right',
};

// Moving a widget keeps its anchor and just changes the point. Clamp to the
// screen so a widget can't be dragged off it entirely.
export function clampPct(n: number): number {
  return Math.max(0, Math.min(100, Math.round(n)));
}

export type PresetId = 'center' | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'clock-only';

export const PRESETS: Array<{ id: PresetId; label: string }> = [
  { id: 'center', label: 'Centered' },
  { id: 'top-left', label: 'Top left' },
  { id: 'top-right', label: 'Top right' },
  { id: 'bottom-left', label: 'Bottom left' },
  { id: 'bottom-right', label: 'Bottom right' },
  { id: 'clock-only', label: 'Just the clock' },
];

type Pos = Pick<ScreensaverWidgetPlacement, 'x' | 'y' | 'anchor' | 'scale'>;

// A starting arrangement for the widgets that always exist. It moves and resizes
// widgets but keeps what is switched on and each widget's options, so picking a
// layout never turns something off (except "Just the clock", which says so).
export function applyPreset(layout: ScreensaverLayout, preset: PresetId): ScreensaverLayout {
  const next = {} as ScreensaverLayout;
  const set = (id: ScreensaverWidgetId, pos: Pos, show?: boolean) => {
    next[id] = { ...layout[id], ...pos, ...(show === undefined ? {} : { show }) };
  };
  if (preset === 'center') {
    set('logo', { x: 30, y: 24, anchor: 'c', scale: 100 });
    set('clock', { x: 30, y: 41, anchor: 'c', scale: 100 });
    set('date', { x: 30, y: 53, anchor: 'c', scale: 100 });
    set('weather', { x: 30, y: 60, anchor: 'c', scale: 100 });
    set('forecast', { x: 30, y: 71, anchor: 'c', scale: 100 });
    set('today', { x: 70, y: 46, anchor: 'c', scale: 100 });
  } else if (preset === 'clock-only') {
    set('logo', { x: 50, y: 30, anchor: 'c', scale: 100 }, false);
    set('clock', { x: 50, y: 48, anchor: 'c', scale: 130 }, true);
    set('date', { x: 50, y: 62, anchor: 'c', scale: 100 }, true);
    set('weather', { x: 50, y: 70, anchor: 'c', scale: 100 });
    set('forecast', { x: 50, y: 80, anchor: 'c', scale: 100 }, false);
    set('today', { x: 70, y: 46, anchor: 'c', scale: 100 }, false);
  } else {
    const left = preset.endsWith('left');
    const ax = left ? 4 : 96;
    const anchor: ScreensaverAnchor = left ? 'tl' : 'tr';
    const y0 = preset.startsWith('top') ? 5 : 52;
    set('logo', { x: ax, y: y0 - 4, anchor, scale: 60 });
    set('clock', { x: ax, y: y0, anchor, scale: 100 });
    set('date', { x: ax, y: y0 + 14, anchor, scale: 100 });
    set('weather', { x: ax, y: y0 + 20, anchor, scale: 100 });
    set('today', { x: ax, y: y0 + 30, anchor, scale: 85 });
    set('forecast', { x: left ? 96 : 4, y: preset.startsWith('top') ? 5 : 52, anchor: left ? 'tr' : 'tl', scale: 85 });
  }
  // Everything else stays exactly where it is.
  for (const id of WIDGET_IDS) if (!next[id]) next[id] = layout[id];
  return next;
}
