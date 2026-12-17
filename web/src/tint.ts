// Semantic hues (give / take, waiting / approved / declined). The app's
// light-to-dark utility bridge in index.css has no green/red/amber entries, so
// Tailwind's bg-green-50 and friends stay pastel on a dark theme. Mixing the
// hue into the theme's own surface and text tokens reads correctly on both.
export const GREEN = '#16a34a';
export const RED = '#dc2626';
export const AMBER = '#d97706';

export const tint = (hue: string) => ({
  background: `color-mix(in srgb, ${hue} 16%, var(--surface))`,
  color: `color-mix(in srgb, ${hue} 65%, var(--text))`,
});

export const tintBorder = (hue: string) => `color-mix(in srgb, ${hue} 45%, var(--border))`;
