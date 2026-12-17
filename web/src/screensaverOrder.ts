// Stable, seeded slideshow order.
//
// The point: several screens can play the SAME pool of photos, each in its own
// order, and a photo added (or removed) while they're playing slots into every
// screen's order without disturbing the rest of it.
//
// How: a photo's position comes from a hash of (seed + photo id) - nothing
// else. It does not depend on how many photos there are, or on the order the
// list happened to arrive in. So adding photo X never moves photo Y; X simply
// lands wherever ITS hash puts it. (Drawing numbers one after another from a
// seeded random generator, by position in the list, does NOT have this
// property: one insertion shifts every later photo onto a different number.)
//
// The kiosk keeps a CURSOR - the sort key of the photo it just showed - rather
// than a numeric index. "Next" is the photo with the smallest key greater than
// the cursor, wrapping to the smallest overall. An index would drift whenever
// something is inserted before it (repeating or skipping a slide); a cursor
// can't, because it names a place in the order, not a count into the list.
// A photo whose key is ahead of the cursor plays later in this pass; one
// behind it plays at the start of the next pass.

export type OrderMode = 'shuffle' | 'newest' | 'chronological';

export interface OrderPhoto {
  id: string;
  takenAt: string | null;
  createdAt: string;
}

// [primary, tiebreak]. Compared primary first, then id, so the order is total
// even when two photos share a hash or a timestamp.
export interface SortKey {
  p: number;
  id: string;
}

// cyrb53: a small, well-mixed string hash returning a 53-bit integer (exact in
// a JS number). Not cryptographic - it only has to spread ids evenly.
export function hashString(str: string, seed = 0): number {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

export function sortKey(photo: OrderPhoto, mode: OrderMode, seed: string): SortKey {
  switch (mode) {
    case 'newest':
      return { p: -Date.parse(photo.createdAt), id: photo.id };
    case 'chronological':
      return { p: Date.parse(photo.takenAt ?? photo.createdAt), id: photo.id };
    default:
      return { p: hashString(`${seed}:${photo.id}`), id: photo.id };
  }
}

export function compareKeys(a: SortKey, b: SortKey): number {
  if (a.p !== b.p) return a.p < b.p ? -1 : 1;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

// The photo after `cursor` in this order (null = nothing shown yet -> the
// first). Single pass, no sort: the list is only a few hundred long and this
// runs once per slide. Returns null for an empty list.
export function nextPhoto<T extends OrderPhoto>(
  photos: readonly T[],
  mode: OrderMode,
  seed: string,
  cursor: SortKey | null,
): { photo: T; key: SortKey } | null {
  let after: { photo: T; key: SortKey } | null = null; // smallest key greater than the cursor
  let first: { photo: T; key: SortKey } | null = null; // smallest key overall (the wrap-around)
  for (const photo of photos) {
    const key = sortKey(photo, mode, seed);
    if (!first || compareKeys(key, first.key) < 0) first = { photo, key };
    if (cursor && compareKeys(key, cursor) > 0 && (!after || compareKeys(key, after.key) < 0)) after = { photo, key };
  }
  return cursor ? (after ?? first) : first;
}

// The whole order, for tests and for previewing.
export function orderPhotos<T extends OrderPhoto>(photos: readonly T[], mode: OrderMode, seed: string): T[] {
  return photos
    .map((photo) => ({ photo, key: sortKey(photo, mode, seed) }))
    .sort((a, b) => compareKeys(a.key, b.key))
    .map((x) => x.photo);
}
