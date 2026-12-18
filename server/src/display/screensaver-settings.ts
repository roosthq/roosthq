// Look of a display's screensaver, stored as free-form JSON on
// DisplayConfig.screensaver. Everything the kiosk needs has a default here, so a
// display that never touched these settings (column is null) keeps showing the
// original black clock screen, and a new knob later never needs a migration.
//
// The same shape is mirrored in web/src/api.ts (ScreensaverSettings).

export const SCREENSAVER_MODES = ['clock', 'photos'] as const;
export const SCREENSAVER_BACKGROUNDS = ['black', 'color', 'image'] as const;
export const SCREENSAVER_ORDERS = ['shuffle', 'newest', 'chronological'] as const;
export const SCREENSAVER_TRANSITIONS = ['fade', 'slide', 'kenburns', 'none'] as const;
export const SCREENSAVER_FITS = ['fit', 'fill'] as const;
export const SCREENSAVER_POSITIONS = ['center', 'top-left', 'top-right', 'bottom-left', 'bottom-right'] as const;

// ---- Overlay layout (phase 2) ----
// Everything drawn over the background is a "widget" with its own placement.
// A widget sits at (x, y) - percentages of the screen - with `anchor` saying
// which point of the widget that coordinate refers to, so a widget pinned to
// the right edge stays on the right edge on a 16:9, a 4:3 and a portrait
// screen alike. `scale` sizes the whole widget (percent).
export const SCREENSAVER_WIDGETS = [
  'logo',
  'clock',
  'date',
  'weather',
  'forecast',
  'today',
  'people',
  'tonight',
  'countdowns',
  'announcement',
] as const;
export type ScreensaverWidgetId = (typeof SCREENSAVER_WIDGETS)[number];
export const SCREENSAVER_ANCHORS = ['tl', 't', 'tr', 'l', 'c', 'r', 'bl', 'b', 'br'] as const;
export type ScreensaverAnchor = (typeof SCREENSAVER_ANCHORS)[number];

// Per-widget options. Only the keys a widget understands are kept.
export interface WidgetOptions {
  balances?: boolean; // people: token balance next to each name
  progress?: boolean; // people: chores done today, "3 of 5"
  kidsOnly?: boolean; // people: leave adults out
  max?: number; // today / countdowns: how many rows
  days?: number; // forecast: how many days
  hour24?: boolean; // clock: 24 hour time
}
const OPTION_KEYS: Record<ScreensaverWidgetId, ReadonlyArray<keyof WidgetOptions>> = {
  logo: [],
  clock: ['hour24'],
  date: [],
  weather: [],
  forecast: ['days'],
  today: ['max'],
  people: ['balances', 'progress', 'kidsOnly'],
  tonight: [],
  countdowns: ['max'],
  announcement: [],
};

export interface WidgetPlacement {
  show: boolean;
  x: number; // 0-100, percent of the screen width
  y: number; // 0-100, percent of the screen height
  anchor: ScreensaverAnchor;
  scale: number; // 40-300, percent
  opts: WidgetOptions;
}
export type ScreensaverLayout = Record<ScreensaverWidgetId, WidgetPlacement>;

export interface ScreensaverSettings {
  // 'clock' = plain background behind the clock; 'photos' = slideshow behind it
  // (falls back to the background below while there are no photos to show).
  mode: (typeof SCREENSAVER_MODES)[number];
  background: {
    type: (typeof SCREENSAVER_BACKGROUNDS)[number];
    color: string; // #rrggbb, used when type === 'color'
    imageId: string | null; // a ScreensaverPhoto of kind BACKGROUND, used when type === 'image'
  };
  albumIds: string[]; // [] = every album
  // shuffle = the stable seeded shuffle (see web/src/screensaverOrder.ts);
  // newest = most recently added first; chronological = oldest photo first.
  order: (typeof SCREENSAVER_ORDERS)[number];
  // Seeds the shuffle. '' = use the display's own id, which already gives two
  // displays showing the same photos two different orders.
  seed: string;
  intervalSec: number; // seconds each photo stays up
  transition: (typeof SCREENSAVER_TRANSITIONS)[number];
  fit: (typeof SCREENSAVER_FITS)[number]; // fit = whole photo over a blurred copy; fill = crop to the screen
  dim: number; // 0-80, percent of black laid over the photo so the clock stays readable
  position: (typeof SCREENSAVER_POSITIONS)[number]; // where the clock block sits
  showClock: boolean;
  showWeather: boolean;
  showToday: boolean; // the "Today" events/chores list
  // Where each overlay widget sits. The three show* flags and `position` above
  // are the pre-layout settings: they only seed the layout of a display that
  // has never saved one.
  layout: ScreensaverLayout;
  // Photo list refetched every 10s and a newly added photo plays next (instead
  // of landing at its shuffled position). For a party or a live event.
  eventMode: boolean;
}

function place(x: number, y: number, anchor: ScreensaverAnchor, scale = 100, show = true, opts: WidgetOptions = {}): WidgetPlacement {
  return { show, x, y, anchor, scale, opts };
}

// Default option values per widget.
const DEFAULT_OPTS: Partial<Record<ScreensaverWidgetId, WidgetOptions>> = {
  clock: { hour24: false },
  forecast: { days: 5 },
  today: { max: 6 },
  people: { balances: true, progress: true, kidsOnly: true },
  countdowns: { max: 2 },
};

// The layout a display gets before anyone has touched the editor, built from
// the old position / show-this-and-that settings so an existing display looks
// the way it always did. The new widgets (people, tonight, countdowns,
// announcement) start hidden: nobody asked for them yet.
export function layoutFromLegacy(
  mode: 'clock' | 'photos',
  position: (typeof SCREENSAVER_POSITIONS)[number],
  showClock: boolean,
  showWeather: boolean,
  showToday: boolean,
): ScreensaverLayout {
  const o = (id: ScreensaverWidgetId): WidgetOptions => ({ ...(DEFAULT_OPTS[id] ?? {}) });
  // Where the newer widgets land the moment someone switches them on: a row of
  // people along the bottom, an announcement across the top, dinner and the
  // countdowns on the right.
  const FRESH: Partial<Record<ScreensaverWidgetId, WidgetPlacement>> = {
    people: place(50, 94, 'b', 100, false),
    tonight: place(70, 18, 'c', 100, false),
    countdowns: place(70, 80, 'c', 100, false),
    announcement: place(50, 5, 't', 100, false),
  };
  const hidden = (id: ScreensaverWidgetId) => ({ ...(FRESH[id] ?? place(50, 50, 'c', 100, false)), opts: o(id) });
  const base = {} as ScreensaverLayout;
  if (position === 'center') {
    const lx = 30;
    base.logo = { ...place(lx, 24, 'c', 100, showClock && mode === 'clock'), opts: o('logo') };
    base.clock = { ...place(lx, 41, 'c', 100, showClock), opts: o('clock') };
    base.date = { ...place(lx, 53, 'c', 100, showClock), opts: o('date') };
    base.weather = { ...place(lx, 60, 'c', 100, showWeather), opts: o('weather') };
    base.forecast = { ...place(lx, 71, 'c', 100, showWeather), opts: o('forecast') };
    base.today = { ...place(70, 46, 'c', 100, showToday), opts: o('today') };
  } else {
    // A corner stack: clock, date, weather and the Today list hang below one
    // another from the corner. Bottom corners start lower so the whole stack
    // still ends near the bottom edge.
    const left = position.endsWith('left');
    const ax = left ? 4 : 96;
    const anchor: ScreensaverAnchor = left ? 'tl' : 'tr';
    const y0 = position.startsWith('top') ? 5 : 52;
    base.logo = { ...place(ax, y0 - 4, anchor, 60, false), opts: o('logo') };
    base.clock = { ...place(ax, y0, anchor, 100, showClock), opts: o('clock') };
    base.date = { ...place(ax, y0 + 14, anchor, 100, showClock), opts: o('date') };
    base.weather = { ...place(ax, y0 + 20, anchor, 100, showWeather), opts: o('weather') };
    base.today = { ...place(ax, y0 + 30, anchor, 85, showToday), opts: { ...o('today'), max: 4 } };
  }
  for (const id of SCREENSAVER_WIDGETS) if (!base[id]) base[id] = hidden(id);
  return base;
}

export const DEFAULT_SCREENSAVER: ScreensaverSettings = {
  mode: 'clock',
  background: { type: 'black', color: '#0f172a', imageId: null },
  albumIds: [],
  order: 'shuffle',
  seed: '',
  intervalSec: 30,
  transition: 'fade',
  fit: 'fit',
  dim: 25,
  position: 'center',
  showClock: true,
  showWeather: true,
  showToday: true,
  layout: layoutFromLegacy('clock', 'center', true, true, true),
  eventMode: false,
};

function pick<T extends string>(allowed: readonly T[], v: unknown, fallback: T): T {
  return typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
}

function bool(v: unknown, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : fallback;
}

function int(v: unknown, min: number, max: number, fallback: number): number {
  if (v === undefined || v === null || v === '') return fallback;
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function idList(v: unknown, fallback: string[]): string[] {
  if (!Array.isArray(v)) return fallback;
  const out = new Set<string>();
  for (const x of v) if (typeof x === 'string' && /^[A-Za-z0-9]{1,40}$/.test(x)) out.add(x);
  return [...out].slice(0, 50);
}

function sanitizeOpts(id: ScreensaverWidgetId, raw: unknown, base: WidgetOptions): WidgetOptions {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const out: WidgetOptions = {};
  for (const k of OPTION_KEYS[id]) {
    if (k === 'max') out.max = int(r.max, 1, 10, base.max ?? 6);
    else if (k === 'days') out.days = int(r.days, 2, 7, base.days ?? 5);
    else out[k] = bool(r[k], base[k] ?? false);
  }
  return out;
}

function sanitizeLayout(raw: unknown, base: ScreensaverLayout): ScreensaverLayout {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const out = {} as ScreensaverLayout;
  for (const id of SCREENSAVER_WIDGETS) {
    const w = r[id] && typeof r[id] === 'object' ? (r[id] as Record<string, unknown>) : {};
    const b = base[id];
    out[id] = {
      show: bool(w.show, b.show),
      x: int(w.x, 0, 100, b.x),
      y: int(w.y, 0, 100, b.y),
      anchor: pick(SCREENSAVER_ANCHORS, w.anchor, b.anchor),
      scale: int(w.scale, 40, 300, b.scale),
      opts: sanitizeOpts(id, w.opts, b.opts),
    };
  }
  return out;
}

// Turns anything stored or submitted into a complete, in-range settings object.
// Unknown keys are dropped. A missing or invalid value falls back to `base`
// (the defaults, or - when applying an update - whatever is already saved), so
// a typo or a stale client can never wipe a setting or break a kiosk: it just
// leaves that one setting as it was. Never throws.
export function sanitizeScreensaver(raw: unknown, base: ScreensaverSettings = DEFAULT_SCREENSAVER): ScreensaverSettings {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const bg = r.background && typeof r.background === 'object' ? (r.background as Record<string, unknown>) : {};
  const color = typeof bg.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(bg.color) ? bg.color.toLowerCase() : base.background.color;
  // null clears the picture; a valid id selects one; anything else leaves it alone.
  const imageId =
    bg.imageId === null ? null : typeof bg.imageId === 'string' && /^[A-Za-z0-9]{1,40}$/.test(bg.imageId) ? bg.imageId : base.background.imageId;
  const mode = pick(SCREENSAVER_MODES, r.mode, base.mode);
  const position = pick(SCREENSAVER_POSITIONS, r.position, base.position);
  const showClock = bool(r.showClock, base.showClock);
  const showWeather = bool(r.showWeather, base.showWeather);
  const showToday = bool(r.showToday, base.showToday);
  // Nothing saved yet (base is the untouched default): the layout starts as
  // whatever the old position and show-this settings describe.
  const layoutBase = base === DEFAULT_SCREENSAVER ? layoutFromLegacy(mode, position, showClock, showWeather, showToday) : base.layout;
  return {
    mode,
    background: { type: pick(SCREENSAVER_BACKGROUNDS, bg.type, base.background.type), color, imageId },
    albumIds: idList(r.albumIds, base.albumIds),
    order: pick(SCREENSAVER_ORDERS, r.order, base.order),
    seed: typeof r.seed === 'string' ? r.seed.trim().slice(0, 40) : base.seed,
    intervalSec: int(r.intervalSec, 5, 600, base.intervalSec),
    transition: pick(SCREENSAVER_TRANSITIONS, r.transition, base.transition),
    fit: pick(SCREENSAVER_FITS, r.fit, base.fit),
    dim: int(r.dim, 0, 80, base.dim),
    position,
    showClock,
    showWeather,
    showToday,
    layout: sanitizeLayout(r.layout, layoutBase),
    eventMode: bool(r.eventMode, base.eventMode),
  };
}

// A partial update from the settings page laid over what's already stored:
// the stored settings are the fallback for everything the update leaves out
// or gets wrong.
export function mergeScreensaver(existing: unknown, patch: unknown): ScreensaverSettings {
  return sanitizeScreensaver(patch, sanitizeScreensaver(existing));
}
