import { useEffect, useRef, useState } from 'react';
import { photoDropInfo, photoDropUpload } from './api';
import { prepareImage } from './photoPrep';
import Logo from './Logo';

// What a phone sees after scanning the QR code from Settings: pick photos, they
// go into the family's screensaver album. No sign-in; the secret in the address
// is the whole credential, so this page never shows anything but the album name.
export default function PhotoDrop({ token }: { token: string }) {
  const [info, setInfo] = useState<{ albumName: string; expiresAt: string; remaining: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(0);
  const [total, setTotal] = useState(0);
  const [failed, setFailed] = useState<string[]>([]);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    photoDropInfo(token).then(setInfo).catch((e: Error) => setError(e.message));
  }, [token]);

  async function send(files: File[]) {
    if (!files.length) return;
    setBusy(true);
    setDone(0);
    setTotal(files.length);
    setFailed([]);
    const bad: string[] = [];
    let ok = 0;
    for (const f of files) {
      try {
        const p = await prepareImage(f, true);
        await photoDropUpload(token, p);
        ok++;
        setDone(ok);
      } catch (e) {
        bad.push(`${f.name || 'A picture'}: ${(e as Error).message}`);
        // A full library or a spent link will not get better on the next picture.
        if (/limit|full|expired|turned off/i.test((e as Error).message)) break;
      }
    }
    setFailed(bad);
    setBusy(false);
    photoDropInfo(token).then(setInfo).catch(() => undefined);
  }

  return (
    <div className="mx-auto flex min-h-screen max-w-md flex-col items-center gap-6 px-6 py-10 text-center">
      <Logo size={36} />
      {error ? (
        <div className="space-y-2">
          <h1 className="text-xl font-semibold">This link no longer works</h1>
          <p className="text-sm text-slate-500">{error}. Ask whoever showed you the code for a new one.</p>
        </div>
      ) : !info ? (
        <p className="text-sm text-slate-500">Opening…</p>
      ) : (
        <>
          <div className="space-y-1">
            <h1 className="text-xl font-semibold">Add photos to “{info.albumName}”</h1>
            <p className="text-sm text-slate-500">They will show up on the family screensaver. Pick as many as you like.</p>
          </div>
          <input
            ref={input}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={(e) => {
              void send(Array.from(e.target.files ?? []));
              e.target.value = '';
            }}
          />
          <button
            type="button"
            disabled={busy || info.remaining <= 0}
            onClick={() => input.current?.click()}
            className="min-h-14 w-full rounded-xl bg-slate-800 px-6 py-3 text-lg font-semibold text-white disabled:opacity-50"
          >
            {busy ? `Sending ${done + 1} of ${total}…` : 'Choose photos'}
          </button>
          {!busy && total > 0 && (
            <p className="text-sm">
              {done > 0 && <span className="font-medium">Sent {done} {done === 1 ? 'photo' : 'photos'}.</span>}
              {failed.length === 0 && done > 0 && ' Thank you!'}
            </p>
          )}
          {failed.length > 0 && (
            <ul className="w-full space-y-1 text-left text-xs text-red-600">
              {failed.slice(0, 5).map((m, i) => (
                <li key={i}>{m}</li>
              ))}
              {failed.length > 5 && <li>and {failed.length - 5} more</li>}
            </ul>
          )}
          <p className="text-xs text-slate-400">
            Photos are shrunk on your phone first and their location is removed. This link works until{' '}
            {new Date(info.expiresAt).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}.
          </p>
        </>
      )}
    </div>
  );
}
