import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import Collapsible from './Collapsible';
import {
  api,
  screensaverPhotoUrl,
  type DisplayPatch,
  type ScreensaverLibrary as Library,
  type ScreensaverPhotoInfo,
  type ScreensaverSettings,
  type ScreensaverPosition,
} from './api';
import { useDialog } from './Dialog';

// Owner / family manager only - the Displays tab these live in is already gated
// to those roles, and the server checks again on every write.

const LIBRARY_CHANGED = 'rhq-screensaver-library-changed';
const announceLibraryChanged = () => window.dispatchEvent(new Event(LIBRARY_CHANGED));

// ---------------------------------------------------------------------------
// Preparing a photo for upload
// ---------------------------------------------------------------------------

const FULL_MAX = 1920; // long edge; plenty for a wall display, ~200-500KB as JPEG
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
async function prepareImage(file: File, withThumb: boolean) {
  if (!file.type.startsWith('image/')) throw new Error('is not a picture');
  const img = await loadImage(file);
  const image = encode(img, FULL_MAX, 0.82);
  return {
    image,
    thumb: withThumb ? encode(img, THUMB_MAX, 0.7) : undefined,
    takenAt: file.lastModified ? new Date(file.lastModified).toISOString() : null,
  };
}

// ---------------------------------------------------------------------------
// Upload box (shared by photos and backgrounds)
// ---------------------------------------------------------------------------

function UploadBox({
  label,
  hint,
  disabled,
  onFiles,
  progress,
}: {
  label: string;
  hint: string;
  disabled?: boolean;
  onFiles: (files: File[]) => void;
  progress: string | null;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        if (!disabled) setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        if (!disabled) onFiles(Array.from(e.dataTransfer.files));
      }}
      className={`rounded-lg border-2 border-dashed p-4 text-center text-sm ${over ? 'bg-slate-50' : ''}`}
    >
      <input
        ref={input}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => {
          onFiles(Array.from(e.target.files ?? []));
          e.target.value = '';
        }}
      />
      <button
        type="button"
        disabled={disabled}
        onClick={() => input.current?.click()}
        className="rounded bg-slate-800 px-3 py-1.5 text-sm text-white hover:bg-slate-700 disabled:opacity-50"
      >
        {label}
      </button>
      <p className="mt-2 text-xs text-slate-400">{progress ?? hint}</p>
    </div>
  );
}

function Thumb({ photo, onDelete, size = 'thumb' }: { photo: ScreensaverPhotoInfo; onDelete: () => void; size?: 'thumb' }) {
  return (
    <div className="relative aspect-square overflow-hidden rounded border">
      <img src={screensaverPhotoUrl(photo.id, size)} alt="" loading="lazy" className="h-full w-full object-cover" />
      <button
        type="button"
        onClick={onDelete}
        title="Remove this photo"
        aria-label="Remove this photo"
        className="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-full text-sm leading-none text-white"
        style={{ background: 'rgba(0,0,0,0.6)' }}
      >
        ×
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The photo library (family-wide)
// ---------------------------------------------------------------------------

export function ScreensaverLibraryManager() {
  const { confirm, alert } = useDialog();
  const [lib, setLib] = useState<Library | null>(null);
  const [albumId, setAlbumId] = useState<string | null>(null);
  const [photos, setPhotos] = useState<ScreensaverPhotoInfo[]>([]);
  const [newAlbum, setNewAlbum] = useState('');
  const [progress, setProgress] = useState<string | null>(null);
  const [bgProgress, setBgProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const l = await api.screensaverLibrary();
      setLib(l);
      setAlbumId((cur) => (cur && l.albums.some((a) => a.id === cur) ? cur : (l.albums[0]?.id ?? null)));
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    if (!albumId) {
      setPhotos([]);
      return;
    }
    api.screensaverAlbumPhotos(albumId).then(setPhotos).catch(() => setPhotos([]));
  }, [albumId, lib?.photoCount]);

  const album = lib?.albums.find((a) => a.id === albumId) ?? null;

  async function addAlbum() {
    const name = newAlbum.trim();
    if (!name) return;
    try {
      const a = await api.createScreensaverAlbum(name);
      setNewAlbum('');
      await refresh();
      setAlbumId(a.id);
      announceLibraryChanged();
    } catch (e) {
      await alert((e as Error).message);
    }
  }

  async function renameAlbum() {
    if (!album) return;
    const name = window.prompt('Rename this album', album.name)?.trim();
    if (!name || name === album.name) return;
    try {
      await api.renameScreensaverAlbum(album.id, name);
      await refresh();
      announceLibraryChanged();
    } catch (e) {
      await alert((e as Error).message);
    }
  }

  async function deleteAlbum() {
    if (!album) return;
    const ok = await confirm(
      `Delete the album "${album.name}" and its ${album.photoCount} photo${album.photoCount === 1 ? '' : 's'}? This can't be undone.`,
      { danger: true, confirmLabel: 'Delete album' },
    );
    if (!ok) return;
    await api.deleteScreensaverAlbum(album.id);
    await refresh();
    announceLibraryChanged();
  }

  // One at a time: resizing a few-megapixel photo is CPU-heavy, and sequential
  // uploads keep the progress line honest and a phone from running out of memory.
  async function upload(files: File[], kind: 'PHOTO' | 'BACKGROUND') {
    if (!files.length) return;
    const setMsg = kind === 'PHOTO' ? setProgress : setBgProgress;
    if (kind === 'PHOTO' && !albumId) {
      await alert('Make an album first, then add photos to it.');
      return;
    }
    const failed: string[] = [];
    let done = 0;
    for (const file of files) {
      setMsg(`Uploading ${done + 1} of ${files.length}...`);
      try {
        const p = await prepareImage(file, kind === 'PHOTO');
        await api.addScreensaverPhoto({ albumId: kind === 'PHOTO' ? albumId : null, kind, image: p.image, thumb: p.thumb, takenAt: kind === 'PHOTO' ? p.takenAt : null });
        done++;
      } catch (e) {
        const msg = (e as Error).message;
        failed.push(`${file.name}: ${msg}`);
        if (/full|Remove some|Remove one/i.test(msg)) break; // no point trying the rest
      }
    }
    setMsg(null);
    await refresh();
    announceLibraryChanged();
    if (failed.length) {
      await alert(`${done} added. ${failed.length} skipped:\n\n${failed.slice(0, 8).join('\n')}${failed.length > 8 ? `\n...and ${failed.length - 8} more` : ''}`);
    }
  }

  async function removePhoto(p: ScreensaverPhotoInfo) {
    await api.removeScreensaverPhoto(p.id);
    await refresh();
    announceLibraryChanged();
  }

  if (error) return <p className="text-sm text-slate-500">{error}</p>;
  if (!lib) return <p className="text-sm text-slate-400">Loading...</p>;

  const full = lib.photoCount >= lib.limits.photos;
  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          {lib.albums.map((a) => (
            <button
              key={a.id}
              onClick={() => setAlbumId(a.id)}
              className={`rounded-full border px-3 py-1 text-xs ${a.id === albumId ? 'bg-slate-800 text-white' : 'hover:bg-slate-50'}`}
            >
              {a.name} <span className="opacity-70">({a.photoCount})</span>
            </button>
          ))}
          {lib.albums.length === 0 && <span className="text-sm text-slate-400">No albums yet.</span>}
        </div>
        <div className="flex flex-wrap gap-2">
          <input
            value={newAlbum}
            onChange={(e) => setNewAlbum(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && addAlbum()}
            placeholder="New album, e.g. Family"
            maxLength={60}
            className="min-w-0 flex-1 rounded border px-3 py-1.5 text-sm sm:max-w-xs"
          />
          <button onClick={addAlbum} className="rounded bg-slate-800 px-3 py-1.5 text-sm text-white hover:bg-slate-700">
            Add album
          </button>
        </div>
        <p className="text-xs text-slate-400">
          {lib.photoCount} of {lib.limits.photos} photos used. Each display can play every album or only the ones you pick.
        </p>
      </div>

      {album && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="text-sm font-semibold">{album.name}</h4>
            <button onClick={renameAlbum} className="rounded border px-2 py-1 text-xs hover:bg-slate-50">
              Rename
            </button>
            <button onClick={deleteAlbum} className="btn-delete rounded px-2 py-0.5 text-xs">
              Delete album
            </button>
          </div>
          <UploadBox
            label="Add photos"
            hint="Pick several at once, or drop them here. They are shrunk to fit a wall display, and location data is removed."
            disabled={full || progress !== null}
            progress={progress}
            onFiles={(f) => upload(f, 'PHOTO')}
          />
          {photos.length > 0 ? (
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-5 md:grid-cols-6">
              {photos.map((p) => (
                <Thumb key={p.id} photo={p} onDelete={() => removePhoto(p)} />
              ))}
            </div>
          ) : (
            <p className="text-sm text-slate-400">This album is empty.</p>
          )}
        </div>
      )}

      <div className="space-y-3 border-t pt-4">
        <h4 className="text-sm font-semibold">Background pictures</h4>
        <p className="text-xs text-slate-400">
          A still picture a display can use behind the clock instead of plain black. These are separate from the slideshow albums.
        </p>
        <UploadBox
          label="Add a background"
          hint="One or more pictures. Choose which one each display uses in its screensaver settings."
          disabled={lib.backgrounds.length >= lib.limits.backgrounds || bgProgress !== null}
          progress={bgProgress}
          onFiles={(f) => upload(f, 'BACKGROUND')}
        />
        {lib.backgrounds.length > 0 && (
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-5 md:grid-cols-6">
            {lib.backgrounds.map((p) => (
              <Thumb key={p.id} photo={p} onDelete={() => removePhoto(p)} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Per-display look
// ---------------------------------------------------------------------------

const POSITIONS: Array<{ id: ScreensaverPosition; label: string }> = [
  { id: 'top-left', label: 'Top left' },
  { id: 'top-right', label: 'Top right' },
  { id: 'center', label: 'Center' },
  { id: 'bottom-left', label: 'Bottom left' },
  { id: 'bottom-right', label: 'Bottom right' },
];

const INTERVALS: Array<{ sec: number; label: string }> = [
  { sec: 5, label: '5 seconds' },
  { sec: 10, label: '10 seconds' },
  { sec: 15, label: '15 seconds' },
  { sec: 30, label: '30 seconds' },
  { sec: 60, label: '1 minute' },
  { sec: 120, label: '2 minutes' },
  { sec: 300, label: '5 minutes' },
  { sec: 600, label: '10 minutes' },
];

function Row({ label, help, children }: { label: string; help?: string; children: ReactNode }) {
  return (
    <div>
      <div className="text-sm font-medium text-slate-700">{label}</div>
      {help && <p className="text-xs text-slate-400">{help}</p>}
      <div className="mt-1.5">{children}</div>
    </div>
  );
}

// Saved when the person lets go, not on every pixel of the drag - each save
// reloads the whole display list.
function DimSlider({ value, onCommit }: { value: number; onCommit: (n: number) => void }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const commit = () => v !== value && onCommit(v);
  return (
    <div className="flex items-center gap-3">
      <input
        type="range"
        min={0}
        max={80}
        step={5}
        value={v}
        onChange={(e) => setV(Number(e.target.value))}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
        className="w-48"
      />
      <span className="w-10 text-sm tabular-nums text-slate-500">{v}%</span>
    </div>
  );
}

export function ScreensaverLook({ settings: s, onPatch }: { settings: ScreensaverSettings; onPatch: (body: DisplayPatch) => Promise<void> }) {
  const [lib, setLib] = useState<Library | null>(null);
  useEffect(() => {
    const load = () => api.screensaverLibrary().then(setLib).catch(() => setLib(null));
    load();
    window.addEventListener(LIBRARY_CHANGED, load);
    return () => window.removeEventListener(LIBRARY_CHANGED, load);
  }, []);

  const set = (p: NonNullable<DisplayPatch['screensaver']>) => onPatch({ screensaver: p });
  const chosen = new Set(s.albumIds);

  return (
    <div className="space-y-3">
      <div className="space-y-5">
        <Row label="What the screensaver shows">
          <div className="flex flex-wrap gap-2">
            {(
              [
                ['clock', 'Clock on a plain background'],
                ['photos', 'Photo slideshow'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                onClick={() => s.mode !== id && set({ mode: id })}
                className={`rounded-full border px-3 py-1 text-xs ${s.mode === id ? 'bg-slate-800 text-white' : 'hover:bg-slate-50'}`}
              >
                {label}
              </button>
            ))}
          </div>
        </Row>

        {s.mode === 'photos' && (
          <Collapsible title="Photos and playback" hint="Albums, order, timing, transition" defaultOpen>
            <div className="space-y-5">
            <Row label="Albums to play" help="Leave all unchecked to play every album.">
              {lib && lib.albums.length > 0 ? (
                <div className="flex flex-wrap gap-3">
                  {lib.albums.map((a) => (
                    <label key={a.id} className="flex items-center gap-1.5 text-sm">
                      <input
                        type="checkbox"
                        checked={chosen.has(a.id)}
                        onChange={(e) => {
                          const next = new Set(chosen);
                          if (e.target.checked) next.add(a.id);
                          else next.delete(a.id);
                          set({ albumIds: [...next] });
                        }}
                      />
                      {a.name} <span className="text-xs text-slate-400">({a.photoCount})</span>
                    </label>
                  ))}
                </div>
              ) : (
                <p className="text-sm text-slate-400">No albums yet. Add photos in "Screensaver photos" below.</p>
              )}
            </Row>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Row label="Order">
                <select value={s.order} onChange={(e) => set({ order: e.target.value as ScreensaverSettings['order'] })} className="w-full rounded border px-2 py-1.5 text-sm">
                  <option value="shuffle">Shuffle (stable)</option>
                  <option value="newest">Newest added first</option>
                  <option value="chronological">Oldest photo first</option>
                </select>
              </Row>
              <Row label="Time on each photo">
                <select value={s.intervalSec} onChange={(e) => set({ intervalSec: Number(e.target.value) })} className="w-full rounded border px-2 py-1.5 text-sm">
                  {INTERVALS.some((i) => i.sec === s.intervalSec) ? null : <option value={s.intervalSec}>{s.intervalSec} seconds</option>}
                  {INTERVALS.map((i) => (
                    <option key={i.sec} value={i.sec}>
                      {i.label}
                    </option>
                  ))}
                </select>
              </Row>
              <Row label="Transition">
                <select value={s.transition} onChange={(e) => set({ transition: e.target.value as ScreensaverSettings['transition'] })} className="w-full rounded border px-2 py-1.5 text-sm">
                  <option value="fade">Fade</option>
                  <option value="slide">Slide</option>
                  <option value="kenburns">Slow zoom and pan</option>
                  <option value="none">None (instant)</option>
                </select>
              </Row>
              <Row label="Fit">
                <select value={s.fit} onChange={(e) => set({ fit: e.target.value as ScreensaverSettings['fit'] })} className="w-full rounded border px-2 py-1.5 text-sm">
                  <option value="fit">Show the whole photo (blurred edges)</option>
                  <option value="fill">Fill the screen (crops)</option>
                </select>
              </Row>
            </div>

            {s.order === 'shuffle' && (
              <Row
                label="Shuffle"
                help="Each display shuffles in its own order, so two screens showing the same photos never march in step. Photos you add later slot into place without disturbing the rest of the order."
              >
                <button
                  onClick={() => set({ seed: Math.random().toString(36).slice(2, 12) })}
                  className="rounded border px-3 py-1 text-xs hover:bg-slate-50"
                  title="Pick a brand new order for this display"
                >
                  Reshuffle this display
                </button>
              </Row>
            )}

            <Row label="Darken the photo" help="Keeps the clock readable on bright pictures.">
              <DimSlider value={s.dim} onCommit={(n) => set({ dim: n })} />
            </Row>
            </div>
          </Collapsible>
        )}

        <Collapsible title="Background" hint={s.background.type === 'black' ? 'Black' : s.background.type === 'color' ? 'A solid color' : 'A picture'}>
        <Row label="Style" help={s.mode === 'photos' ? 'Shown before the first photo loads, and whenever there are no photos to play.' : undefined}>
          <div className="flex flex-wrap items-center gap-3">
            <select
              value={s.background.type}
              onChange={(e) => set({ background: { type: e.target.value as ScreensaverSettings['background']['type'] } })}
              className="rounded border px-2 py-1.5 text-sm"
            >
              <option value="black">Black</option>
              <option value="color">A solid color</option>
              <option value="image">A picture</option>
            </select>
            {s.background.type === 'color' && (
              <input
                type="color"
                value={s.background.color}
                onChange={(e) => set({ background: { color: e.target.value } })}
                className="h-9 w-14 cursor-pointer rounded border p-0.5"
                aria-label="Background color"
              />
            )}
          </div>
          {s.background.type === 'image' &&
            (lib && lib.backgrounds.length > 0 ? (
              <div className="mt-2 grid grid-cols-4 gap-2 sm:grid-cols-6">
                {lib.backgrounds.map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => set({ background: { imageId: b.id } })}
                    className={`aspect-square overflow-hidden rounded border-2 ${s.background.imageId === b.id ? 'border-slate-800' : 'border-transparent'}`}
                    aria-label="Use this background"
                  >
                    <img src={screensaverPhotoUrl(b.id, 'thumb')} alt="" loading="lazy" className="h-full w-full object-cover" />
                  </button>
                ))}
              </div>
            ) : (
              <p className="mt-2 text-sm text-slate-400">No background pictures yet. Add one under "Background pictures" in "Screensaver photos" below.</p>
            ))}
        </Row>
        </Collapsible>

        <Collapsible title="Clock, weather and today list" hint="Where they sit and which ones show">
        <Row label="Position">
          <div className="flex flex-wrap gap-2">
            {POSITIONS.map((p) => (
              <button
                key={p.id}
                onClick={() => s.position !== p.id && set({ position: p.id })}
                className={`rounded-full border px-3 py-1 text-xs ${s.position === p.id ? 'bg-slate-800 text-white' : 'hover:bg-slate-50'}`}
              >
                {p.label}
              </button>
            ))}
          </div>
          <div className="mt-2 flex flex-wrap gap-4">
            {(
              [
                ['showClock', 'Clock and date'],
                ['showWeather', 'Weather'],
                ['showToday', 'Today list'],
              ] as const
            ).map(([key, label]) => (
              <label key={key} className="flex items-center gap-1.5 text-sm">
                <input type="checkbox" checked={s[key]} onChange={(e) => set({ [key]: e.target.checked } as Pick<ScreensaverSettings, typeof key>)} />
                {label}
              </label>
            ))}
          </div>
        </Row>
        </Collapsible>

        <p className="text-xs text-slate-400">
          To see it on the kiosk, tap the screensaver button in its header. The screensaver only turns on by itself once you set the idle minutes above.
        </p>
      </div>
    </div>
  );
}
