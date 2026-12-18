import sharp from 'sharp';

// Turns a picture from anywhere (an Immich preview, a file someone dropped in a
// folder) into what the screensaver stores: a JPEG no bigger than 1920 on its
// long edge, plus a small thumbnail. Same shape the Settings page produces in
// the browser, so kiosks never care where a photo came from.
//
// The browser path already strips EXIF (and with it GPS); this one does too,
// since sharp drops all metadata unless asked to keep it. `rotate()` applies the
// camera's orientation first, so a portrait photo is not stored on its side.

export const FULL_MAX = 1920;
export const THUMB_MAX = 320;
const MAX_INPUT_PIXELS = 100_000_000; // refuse absurd decompression bombs

export interface NormalizedImage {
  main: Buffer;
  thumb: Buffer;
  width: number;
  height: number;
}

export async function normalizeImage(input: Buffer): Promise<NormalizedImage> {
  const base = () => sharp(input, { failOn: 'none', limitInputPixels: MAX_INPUT_PIXELS }).rotate();
  const main = await base()
    .resize(FULL_MAX, FULL_MAX, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 82, mozjpeg: false })
    .toBuffer({ resolveWithObject: true });
  const thumb = await base()
    .resize(THUMB_MAX, THUMB_MAX, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 70 })
    .toBuffer();
  return { main: main.data, thumb, width: main.info.width, height: main.info.height };
}
