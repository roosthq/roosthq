// Getting a picture ready to send to the server: shrink it, bake in its rotation
// and drop its EXIF (so GPS never leaves the device). Shared by the Settings page
// and the phone-upload page.

export const FULL_MAX = 1920; // long edge; plenty for a wall display, ~200-500KB as JPEG
const THUMB_MAX = 320;

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("couldn't be read (iPhone HEIC photos may need to be shared as JPEG)"));
    };
    img.src = url;
  });
}

function encode(img: HTMLImageElement, maxDim: number, quality: number): string {
  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('this browser cannot resize pictures');
  // White under transparent PNGs, instead of the black JPEG would otherwise give.
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  return canvas.toDataURL('image/jpeg', quality);
}

// Re-encoding through a canvas does three useful things at once: shrinks the
// photo, bakes in its rotation, and drops the EXIF block - including GPS
// coordinates - so a photo's location never reaches the server.
export async function prepareImage(file: File, withThumb: boolean) {
  if (!file.type.startsWith('image/')) throw new Error('is not a picture');
  const img = await loadImage(file);
  const image = encode(img, FULL_MAX, 0.82);
  return {
    image,
    thumb: withThumb ? encode(img, THUMB_MAX, 0.7) : undefined,
    takenAt: file.lastModified ? new Date(file.lastModified).toISOString() : null,
  };
}
