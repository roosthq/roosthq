import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import QRCode from 'qrcode';
import Collapsible from './Collapsible';
import { api, type ScreensaverLibrary, type ScreensaverSourceInfo, type ScreensaverSourcesOverview, type ScreensaverUploadLinkInfo } from './api';
import { useDialog } from './Dialog';
import { announceLibraryChanged } from './ScreensaverSettings';

// Phase 3 of the screensaver: more ways to get photos in than the upload box.
//   - a QR code a phone scans to send photos straight into an album
//   - an album on a self-hosted Immich server, kept in step
//   - a folder on the server (a NAS share, Syncthing, a plain copy), kept in step
// Owner / family manager only, like the rest of the photo library.

const HOURS: Array<{ h: number; label: string }> = [
  { h: 1, label: '1 hour' },
  { h: 8, label: '8 hours' },
  { h: 24, label: '1 day' },
  { h: 72, label: '3 days' },
  { h: 168, label: '1 week' },
];

function Field({ label, children, help }: { label: string; children: ReactNode; help?: string }) {
  return (
    <label className="block text-sm">
      <span className="font-medium text-slate-700">{label}</span>
      {help && <span className="block text-xs text-slate-400">{help}</span>}
      <span className="mt-1 block">{children}</span>
    </label>
  );
}

const inputCls = 'w-full rounded border px-2 py-1.5 text-sm';

function ago(iso: string | null): string {
  if (!iso) return 'Not yet';
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 90) return 'Just now';
  if (s < 3600) return `${Math.round(s / 60)} minutes ago`;
  if (s < 86400) return `${Math.round(s / 3600)} hours ago`;
  return `${Math.round(s / 86400)} days ago`;
}

// ---------------------------------------------------------------------------
// Phone link + QR code
// ---------------------------------------------------------------------------

function PhoneUpload({ lib }: { lib: ScreensaverLibrary | null }) {
  const { confirm, alert } = useDialog();
  const [albumId, setAlbumId] = useState('');
  const [hours, setHours] = useState(24);
  const [links, setLinks] = useState<ScreensaverUploadLinkInfo[]>([]);
  const [fresh, setFresh] = useState<{ url: string; qr: string; albumName: string; expiresAt: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const albums = lib?.albums ?? [];

  const load = useCallback(() => api.screensaverLinks().then(setLinks).catch(() => setLinks([])), []);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (!albumId && albums.length) setAlbumId(albums[0].id);
  }, [albums, albumId]);

  async function make() {
    if (!albumId) return;
    setBusy(true);
    try {
      const r = await api.createScreensaverLink({ albumId, hours });
      const url = `${window.location.origin}/?photo-drop=${r.token}`;
      const qr = await QRCode.toDataURL(url, { margin: 1, width: 360, errorCorrectionLevel: 'M' });
      setFresh({ url, qr, albumName: r.albumName, expiresAt: r.expiresAt });
      await load();
    } catch (e) {
      await alert((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function revoke(l: ScreensaverUploadLinkInfo) {
    if (!(await confirm(`Turn off the photo link for "${l.albumName}"? Anyone holding its code or address will no longer be able to add photos.`, { danger: true, confirmLabel: 'Turn off' }))) return;
    await api.revokeScreensaverLink(l.id);
    setFresh(null);
    await load();
  }

  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-500">
        Make a code a phone can scan to send photos straight into an album, with no sign-in. Good for a party or after a trip. The code stops working when it runs out, or when you turn it off.
      </p>
      {albums.length === 0 ? (
        <p className="text-sm text-slate-400">Make an album first (in "Albums" above).</p>
      ) : (
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Album">
            <select value={albumId} onChange={(e) => setAlbumId(e.target.value)} className={inputCls}>
              {albums.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Works for">
            <select value={hours} onChange={(e) => setHours(Number(e.target.value))} className={inputCls}>
              {HOURS.map((h) => (
                <option key={h.h} value={h.h}>
                  {h.label}
                </option>
              ))}
            </select>
          </Field>
          <button disabled={busy} onClick={make} className="rounded bg-slate-800 px-3 py-1.5 text-sm text-white hover:bg-slate-700 disabled:opacity-50">
            Make a code
          </button>
        </div>
      )}

      {fresh && (
        <div className="flex flex-wrap items-center gap-4 rounded-lg border p-3">
          <img src={fresh.qr} alt="QR code to add photos" width={180} height={180} className="rounded bg-white p-1" />
          <div className="min-w-0 flex-1 space-y-1 text-sm">
            <div className="font-semibold">Scan with a phone camera</div>
            <p className="text-xs text-slate-500">
              Adds photos to "{fresh.albumName}" until {new Date(fresh.expiresAt).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}. Anyone with this code can add photos, so share it only with people you want to.
            </p>
            <div className="break-all rounded bg-slate-50 px-2 py-1 text-xs">{fresh.url}</div>
            <div className="flex gap-2 pt-1">
              <button onClick={() => void navigator.clipboard?.writeText(fresh.url)} className="rounded border px-2.5 py-1 text-xs hover:bg-slate-50">
                Copy address
              </button>
              <button onClick={() => setFresh(null)} className="rounded border px-2.5 py-1 text-xs hover:bg-slate-50">
                Hide
              </button>
            </div>
            <p className="text-xs text-slate-400">This is the only time the code is shown. Make a new one any time.</p>
          </div>
        </div>
      )}

      {links.length > 0 && (
        <div>
          <div className="mb-1 text-sm font-medium text-slate-700">Codes that are working now</div>
          <ul className="divide-y rounded border text-sm">
            {links.map((l) => (
              <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <span>
                  {l.albumName} <span className="text-xs text-slate-400">· {l.uploadCount} {l.uploadCount === 1 ? 'photo' : 'photos'} sent · until {new Date(l.expiresAt).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</span>
                </span>
                <button onClick={() => void revoke(l)} className="rounded border px-2.5 py-1 text-xs hover:bg-slate-50">
                  Turn off
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Immich + folder sources
// ---------------------------------------------------------------------------

function TargetAlbum({ lib, value, onChange }: { lib: ScreensaverLibrary | null; value: string; onChange: (v: string) => void }) {
  return (
    <Field label="Put the photos in" help="A new album is made for them unless you pick one.">
      <select value={value} onChange={(e) => onChange(e.target.value)} className={inputCls}>
        <option value="">A new album</option>
        {(lib?.albums ?? []).map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
          </option>
        ))}
      </select>
    </Field>
  );
}

function AddImmich({ lib, onAdded }: { lib: ScreensaverLibrary | null; onAdded: () => void }) {
  const { alert } = useDialog();
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [albums, setAlbums] = useState<Array<{ id: string; name: string; assetCount: number }> | null>(null);
  const [pick, setPick] = useState('');
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false);

  async function connect() {
    setBusy(true);
    try {
      const list = await api.immichAlbums(baseUrl, apiKey);
      setAlbums(list);
      setPick(list[0]?.id ?? '');
      if (list.length === 0) await alert('Connected, but that Immich account has no albums yet. Make one in Immich first.');
    } catch (e) {
      setAlbums(null);
      await alert((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function add() {
    const chosen = albums?.find((a) => a.id === pick);
    if (!chosen) return;
    setBusy(true);
    try {
      let albumId = target;
      if (!albumId) albumId = (await api.createScreensaverAlbum(chosen.name)).id;
      await api.createScreensaverSource({ type: 'IMMICH', name: chosen.name, albumId, baseUrl, apiKey, externalAlbumId: chosen.id });
      setBaseUrl('');
      setApiKey('');
      setAlbums(null);
      announceLibraryChanged();
      onAdded();
    } catch (e) {
      await alert((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-500">
        Copy an album from your own Immich server. This only reads from Immich and never changes it. Photos added to or removed from the Immich album follow along within about half an hour.
        In Immich, make an API key under Account Settings, API Keys, with permission to read albums and assets.
      </p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Immich address" help="For example http://192.168.1.20:2283">
          <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="http://immich.local:2283" className={inputCls} autoComplete="off" />
        </Field>
        <Field label="API key">
          <input value={apiKey} onChange={(e) => setApiKey(e.target.value)} type="password" className={inputCls} autoComplete="off" />
        </Field>
      </div>
      <button disabled={busy || !baseUrl.trim() || !apiKey.trim()} onClick={connect} className="rounded border px-3 py-1.5 text-sm hover:bg-slate-50 disabled:opacity-50">
        {albums ? 'Reload albums' : 'Connect and list albums'}
      </button>
      {albums && albums.length > 0 && (
        <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-3">
          <Field label="Immich album">
            <select value={pick} onChange={(e) => setPick(e.target.value)} className={inputCls}>
              {albums.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({a.assetCount})
                </option>
              ))}
            </select>
          </Field>
          <TargetAlbum lib={lib} value={target} onChange={setTarget} />
          <button disabled={busy} onClick={add} className="rounded bg-slate-800 px-3 py-1.5 text-sm text-white hover:bg-slate-700 disabled:opacity-50">
            Copy this album
          </button>
        </div>
      )}
    </div>
  );
}

function AddFolder({ lib, overview, onAdded }: { lib: ScreensaverLibrary | null; overview: ScreensaverSourcesOverview; onAdded: () => void }) {
  const { alert } = useDialog();
  const [sub, setSub] = useState('');
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false);

  if (!overview.folder.available) {
    return (
      <p className="text-sm text-slate-500">
        This server has no import folder set up. The person who runs the server turns it on by mounting a folder at <code>/import</code> and setting <code>SCREENSAVER_IMPORT_DIR=/import</code>; the steps are under "Photos from a folder" in DEPLOY.md. On the standard setup, put pictures in the <code>screensaver-import</code> folder next to <code>docker-compose.yml</code> and come back here.
      </p>
    );
  }

  async function add() {
    setBusy(true);
    try {
      let albumId = target;
      const name = sub || 'Import folder';
      if (!albumId) albumId = (await api.createScreensaverAlbum(name)).id;
      await api.createScreensaverSource({ type: 'FOLDER', name, albumId, externalAlbumId: sub });
      announceLibraryChanged();
      onAdded();
    } catch (e) {
      await alert((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-500">
        Copy pictures from a folder on the server (a NAS share, Syncthing or Nextcloud sync, or a plain copy). Your originals are never changed. New pictures appear within about half an hour; ones you delete from the folder disappear. JPEG, PNG, WebP, GIF, TIFF and AVIF work. Phone HEIC files do not, so export them as JPEG.
      </p>
      <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-3">
        <Field label="Folder">
          <select value={sub} onChange={(e) => setSub(e.target.value)} className={inputCls}>
            <option value="">The top folder itself</option>
            {overview.folder.folders.map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>
        </Field>
        <TargetAlbum lib={lib} value={target} onChange={setTarget} />
        <button disabled={busy} onClick={add} className="rounded bg-slate-800 px-3 py-1.5 text-sm text-white hover:bg-slate-700 disabled:opacity-50">
          Copy this folder
        </button>
      </div>
    </div>
  );
}

function SourceRow({ s, onChange }: { s: ScreensaverSourceInfo; onChange: () => void }) {
  const { confirm, alert } = useDialog();
  async function sync() {
    try {
      await api.syncScreensaverSource(s.id);
      onChange();
    } catch (e) {
      await alert((e as Error).message);
    }
  }
  async function remove() {
    const keep = await confirm(`Stop copying "${s.name}"? The pictures already copied stay in the "${s.albumName}" album, and you can delete them there.`, { confirmLabel: 'Stop copying and keep photos' });
    if (keep) {
      await api.removeScreensaverSource(s.id, false);
    } else {
      const wipe = await confirm(`Stop copying "${s.name}" AND remove the pictures it copied from the "${s.albumName}" album?`, { danger: true, confirmLabel: 'Remove them too' });
      if (!wipe) return;
      await api.removeScreensaverSource(s.id, true);
      announceLibraryChanged();
    }
    onChange();
  }
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
      <div className="min-w-0">
        <div className="font-medium">
          {s.type === 'IMMICH' ? 'Immich' : 'Folder'}: {s.name} <span className="font-normal text-slate-400">→ {s.albumName}</span>
        </div>
        <div className="text-xs text-slate-400">
          {s.syncing ? 'Copying now…' : `${s.lastStatus ?? 'Waiting for the first copy'} · ${ago(s.lastSyncAt)}`}
        </div>
      </div>
      <div className="flex gap-2">
        <button disabled={s.syncing} onClick={() => void sync()} className="rounded border px-2.5 py-1 text-xs hover:bg-slate-50 disabled:opacity-50">
          Sync now
        </button>
        <button onClick={() => void remove()} className="rounded border px-2.5 py-1 text-xs hover:bg-slate-50">
          Remove
        </button>
      </div>
    </li>
  );
}

export function ScreensaverSources() {
  const [lib, setLib] = useState<ScreensaverLibrary | null>(null);
  const [overview, setOverview] = useState<ScreensaverSourcesOverview | null>(null);
  const pollUntil = useRef(0);

  const load = useCallback(async () => {
    const [l, o] = await Promise.all([api.screensaverLibrary().catch(() => null), api.screensaverSources().catch(() => null)]);
    setLib(l);
    setOverview(o);
    return o;
  }, []);
  useEffect(() => {
    void load();
    const refresh = () => void load();
    window.addEventListener('rhq-screensaver-library-changed', refresh);
    return () => window.removeEventListener('rhq-screensaver-library-changed', refresh);
  }, [load]);

  // While a copy is running, watch it finish.
  useEffect(() => {
    const id = setInterval(async () => {
      if (Date.now() > pollUntil.current && !overview?.sources.some((s) => s.syncing)) return;
      const o = await load();
      if (o && !o.sources.some((s) => s.syncing)) {
        pollUntil.current = 0;
        announceLibraryChanged();
      }
    }, 3000);
    return () => clearInterval(id);
  }, [load, overview]);

  const changed = () => {
    pollUntil.current = Date.now() + 60_000;
    void load();
  };

  return (
    <div className="space-y-3">
      <Collapsible title="Add photos from phones" hint="A QR code anyone can scan">
        <PhoneUpload lib={lib} />
      </Collapsible>
      <Collapsible title="Copy from Immich" hint="Keep an Immich album in step">
        <AddImmich lib={lib} onAdded={changed} />
      </Collapsible>
      <Collapsible title="Photos from a folder" hint="A folder on the server">
        {overview ? <AddFolder lib={lib} overview={overview} onAdded={changed} /> : <p className="text-sm text-slate-400">Loading…</p>}
      </Collapsible>
      {overview && overview.sources.length > 0 && (
        <div>
          <div className="mb-1 text-sm font-medium text-slate-700">Being copied</div>
          <ul className="divide-y rounded border">
            {overview.sources.map((s) => (
              <SourceRow key={s.id} s={s} onChange={changed} />
            ))}
          </ul>
          <p className="mt-1 text-xs text-slate-400">Pictures that come from a source are kept in step with it. If you delete one of them here, the next sync brings it back. Remove it at the source instead.</p>
        </div>
      )}
    </div>
  );
}
