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
  return {
    mode: pick(SCREENSAVER_MODES, r.mode, base.mode),
    background: { type: pick(SCREENSAVER_BACKGROUNDS, bg.type, base.background.type), color, imageId },
    albumIds: idList(r.albumIds, base.albumIds),
    order: pick(SCREENSAVER_ORDERS, r.order, base.order),
    seed: typeof r.seed === 'string' ? r.seed.trim().slice(0, 40) : base.seed,
    intervalSec: int(r.intervalSec, 5, 600, base.intervalSec),
    transition: pick(SCREENSAVER_TRANSITIONS, r.transition, base.transition),
    fit: pick(SCREENSAVER_FITS, r.fit, base.fit),
    dim: int(r.dim, 0, 80, base.dim),
    position: pick(SCREENSAVER_POSITIONS, r.position, base.position),
    showClock: bool(r.showClock, base.showClock),
    showWeather: bool(r.showWeather, base.showWeather),
    showToday: bool(r.showToday, base.showToday),
  };
}

// A partial update from the settings page laid over what's already stored:
// the stored settings are the fallback for everything the update leaves out
// or gets wrong.
export function mergeScreensaver(existing: unknown, patch: unknown): ScreensaverSettings {
  return sanitizeScreensaver(patch, sanitizeScreensaver(existing));
}
