import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { promises as fs } from 'fs';
import * as path from 'path';
import { PrismaService } from '../prisma.service';
import { decrypt, encrypt } from '../crypto/token-crypto';
import { ScreensaverService } from './screensaver.service';
import { normalizeImage } from './screensaver-image';

// Keeps a screensaver album in step with somewhere else. Two kinds:
//
//  IMMICH  an album on a self-hosted Immich server. Read-only: it only ever
//          reads, with an API key the family pastes in (kept encrypted).
//  FOLDER  a sub-folder of the directory the server operator mounts for this
//          (SCREENSAVER_IMPORT_DIR). Drop pictures in from a NAS, Syncthing,
//          Nextcloud or a plain copy and they show up.
//
// A sync adds what is new, drops what has vanished at the origin, and never
// touches pictures that came from somewhere else (Settings uploads, phone links).
// Only pictures it brought in are ever removed by it.

const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.tif', '.tiff', '.avif']);
const MAX_PER_RUN = 60; // keeps one sync (and the Pi's next list refresh) short; the next run continues
const MAX_BYTES = 40 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 30_000;

interface RemoteItem {
  externalId: string;
  takenAt: Date | null;
  load: () => Promise<Buffer>;
}

export function importRoot(): string | null {
  const dir = process.env.SCREENSAVER_IMPORT_DIR;
  return dir ? path.resolve(dir) : null;
}

// "http://host:2283/" and "http://host:2283/api" both mean the same server.
export function cleanBaseUrl(raw: unknown): string {
  if (typeof raw !== 'string') throw new BadRequestException('Enter the address of your Immich server');
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new BadRequestException('That does not look like an address. Try something like http://192.168.1.20:2283');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new BadRequestException('The address must start with http:// or https://');
  if (u.username || u.password) throw new BadRequestException('Put the API key in its own box, not in the address');
  const p = u.pathname.replace(/\/+$/, '').replace(/\/api$/, '');
  return `${u.origin}${p}`;
}

async function immichGet(base: string, apiKey: string, pathAndQuery: string): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(`${base}/api${pathAndQuery}`, {
      headers: { 'x-api-key': apiKey, accept: 'application/json' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (e) {
    throw new BadRequestException(`Could not reach Immich at ${base}. Check the address and that this server can see it. (${(e as Error).message})`);
  }
  if (res.status === 401 || res.status === 403) throw new BadRequestException('Immich turned the API key down. Create a key with album read and asset read access.');
  return res;
}

@Injectable()
export class ScreensaverSourcesService {
  private readonly log = new Logger(ScreensaverSourcesService.name);
  private running = new Set<string>();

  constructor(
    private prisma: PrismaService,
    private photos: ScreensaverService,
  ) {}

  // ---- what the Settings page shows --------------------------------------

  async overview(familyId: string) {
    const rows = await this.prisma.screensaverSource.findMany({
      where: { familyId },
      orderBy: { createdAt: 'asc' },
      include: { album: { select: { name: true } } },
    });
    const root = importRoot();
    let folders: string[] = [];
    if (root) {
      const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
      folders = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name).sort();
    }
    return {
      sources: rows.map((r) => ({
        id: r.id,
        type: r.type,
        name: r.name,
        albumId: r.albumId,
        albumName: r.album.name,
        baseUrl: r.baseUrl,
        externalAlbumId: r.externalAlbumId,
        lastSyncAt: r.lastSyncAt,
        lastStatus: r.lastStatus,
        syncing: this.running.has(r.id),
      })),
      folder: { available: !!root, folders },
    };
  }

  // The albums on an Immich server, for the picker, before anything is saved.
  async immichAlbums(baseUrlRaw: string, apiKey: string) {
    const base = cleanBaseUrl(baseUrlRaw);
    if (!apiKey?.trim()) throw new BadRequestException('Paste your Immich API key');
    const res = await immichGet(base, apiKey.trim(), '/albums');
    if (!res.ok) throw new BadRequestException(`Immich answered ${res.status}. Is that the right address?`);
    const list = (await res.json().catch(() => null)) as Array<{ id: string; albumName: string; assetCount?: number }> | null;
    if (!Array.isArray(list)) throw new BadRequestException('That did not look like an Immich server');
    return list.map((a) => ({ id: a.id, name: a.albumName, assetCount: a.assetCount ?? 0 }));
  }

  // ---- create / delete ---------------------------------------------------

  async create(
    familyId: string,
    actorId: string,
    body: { type?: string; name?: string; albumId?: string; baseUrl?: string; apiKey?: string; externalAlbumId?: string },
  ) {
    await this.photos.assertManager(actorId);
    const album = await this.prisma.screensaverAlbum.findFirst({ where: { id: body.albumId ?? '', familyId }, select: { id: true } });
    if (!album) throw new BadRequestException('Pick the album these photos should go into');
    const name = (body.name ?? '').trim().slice(0, 60);

    let data: { type: string; name: string; baseUrl: string | null; apiKeyEnc: string | null; externalAlbumId: string | null };
    if (body.type === 'IMMICH') {
      const base = cleanBaseUrl(body.baseUrl);
      const key = (body.apiKey ?? '').trim();
      if (!key) throw new BadRequestException('Paste your Immich API key');
      if (!body.externalAlbumId) throw new BadRequestException('Pick the Immich album to copy');
      const check = await immichGet(base, key, `/albums/${encodeURIComponent(body.externalAlbumId)}?withoutAssets=true`);
      if (!check.ok) throw new BadRequestException(`Immich could not open that album (${check.status})`);
      const info = (await check.json().catch(() => null)) as { albumName?: string } | null;
      data = { type: 'IMMICH', name: name || info?.albumName || 'Immich album', baseUrl: base, apiKeyEnc: encrypt(key), externalAlbumId: body.externalAlbumId };
    } else if (body.type === 'FOLDER') {
      const root = importRoot();
      if (!root) throw new BadRequestException('No import folder is set up on this server (see "Photos from a folder" below)');
      const sub = body.externalAlbumId ?? '';
      await this.resolveFolder(root, sub); // throws if it is not a real sub-folder
      data = { type: 'FOLDER', name: name || (sub || 'Import folder'), baseUrl: null, apiKeyEnc: null, externalAlbumId: sub };
    } else {
      throw new BadRequestException('Pick where the photos come from');
    }

    const row = await this.prisma.screensaverSource.create({ data: { ...data, familyId, albumId: album.id, createdById: actorId } });
    void this.sync(familyId, row.id, true); // first copy runs in the background; the page shows its progress
    return { id: row.id };
  }

  async remove(familyId: string, actorId: string, id: string, removePhotos: boolean) {
    await this.photos.assertManager(actorId);
    const src = await this.prisma.screensaverSource.findFirst({ where: { id, familyId }, select: { id: true, type: true } });
    if (!src) throw new NotFoundException('Source not found');
    let removed = 0;
    if (removePhotos) {
      const ids = (await this.prisma.screensaverPhoto.findMany({ where: { familyId, source: src.type, sourceRef: id }, select: { id: true } })).map((p) => p.id);
      await this.photos.removePhotosInternal(familyId, ids);
      removed = ids.length;
    } else {
      // Keep the pictures as ordinary uploads, so they stop being "managed".
      await this.prisma.screensaverPhoto.updateMany({ where: { familyId, source: src.type, sourceRef: id }, data: { source: 'UPLOAD', sourceRef: null, externalId: null } });
    }
    await this.prisma.screensaverSource.delete({ where: { id } });
    return { ok: true, removed };
  }

  // ---- sync --------------------------------------------------------------

  async syncNow(familyId: string, actorId: string, id: string) {
    await this.photos.assertManager(actorId);
    const src = await this.prisma.screensaverSource.findFirst({ where: { id, familyId }, select: { id: true } });
    if (!src) throw new NotFoundException('Source not found');
    if (this.running.has(id)) return { ok: true, started: false };
    void this.sync(familyId, id, true);
    return { ok: true, started: true };
  }

  // Twice an hour is plenty: this is a slideshow, not a backup.
  @Cron(CronExpression.EVERY_30_MINUTES)
  async syncAll() {
    const all = await this.prisma.screensaverSource.findMany({ select: { id: true, familyId: true } });
    for (const s of all) await this.sync(s.familyId, s.id, false);
  }

  private async sync(familyId: string, id: string, force: boolean) {
    if (this.running.has(id)) return;
    this.running.add(id);
    let status: string;
    try {
      const src = await this.prisma.screensaverSource.findFirst({ where: { id, familyId } });
      if (!src) return;
      status = await this.runSync(src);
    } catch (e) {
      status = `Sync failed: ${(e as Error).message}`.slice(0, 500);
      if (force) this.log.warn(`Screensaver source ${id}: ${status}`);
    } finally {
      this.running.delete(id);
    }
    await this.prisma.screensaverSource.update({ where: { id }, data: { lastSyncAt: new Date(), lastStatus: status } }).catch(() => undefined);
  }

  private async runSync(src: {
    id: string;
    familyId: string;
    albumId: string;
    type: string;
    baseUrl: string | null;
    apiKeyEnc: string | null;
    externalAlbumId: string | null;
    createdById: string;
  }): Promise<string> {
    const { remote, skipped } = src.type === 'IMMICH' ? await this.listImmich(src) : await this.listFolder(src);
    const have = await this.prisma.screensaverPhoto.findMany({
      where: { familyId: src.familyId, source: src.type, sourceRef: src.id },
      select: { id: true, externalId: true },
    });
    const remoteIds = new Set(remote.map((r) => r.externalId));
    const haveIds = new Set(have.map((h) => h.externalId));
    // An origin that suddenly lists nothing is far more likely an unmounted share
    // or a wrong album than "every picture was deleted", so in that one case keep
    // what is here and say so. (Remove the source to clear its pictures on purpose.)
    if (remote.length === 0 && have.length > 0) {
      return `Found no pictures there, so the ${have.length} already copied were left alone`;
    }
    const gone = have.filter((h) => !h.externalId || !remoteIds.has(h.externalId)).map((h) => h.id);
    await this.photos.removePhotosInternal(src.familyId, gone);

    const fresh = remote.filter((r) => !haveIds.has(r.externalId));
    let added = 0;
    let failed = 0;
    let full = false;
    for (const item of fresh.slice(0, MAX_PER_RUN)) {
      try {
        const img = await normalizeImage(await item.load());
        await this.photos.storePhoto(src.familyId, src.createdById, {
          albumId: src.albumId,
          kind: 'PHOTO',
          main: img.main,
          width: img.width,
          height: img.height,
          thumb: img.thumb,
          takenAt: item.takenAt,
          source: src.type,
          sourceRef: src.id,
          externalId: item.externalId,
        });
        added++;
      } catch (e) {
        if (/library is full/i.test((e as Error).message)) {
          full = true;
          break;
        }
        failed++;
        this.log.warn(`Screensaver source ${src.id}: skipped one picture: ${(e as Error).message}`);
      }
    }
    const later = fresh.length - Math.min(fresh.length, MAX_PER_RUN);
    const parts: string[] = [];
    if (added) parts.push(`added ${added}`);
    if (gone.length) parts.push(`removed ${gone.length}`);
    if (failed) parts.push(`${failed} could not be read`);
    if (later > 0) parts.push(`${later} more to come on the next sync`);
    if (full) parts.push('the photo library is full');
    const skipNote = skipped ? `${skipped} file${skipped === 1 ? '' : 's'} skipped (not a supported picture type)` : '';
    if (!parts.length) return skipNote ? `Up to date, ${skipNote}` : 'Up to date';
    if (skipNote) parts.push(skipNote);
    return parts.join(', ').replace(/^./, (c) => c.toUpperCase());
  }

  // ---- Immich ------------------------------------------------------------

  private async listImmich(src: { baseUrl: string | null; apiKeyEnc: string | null; externalAlbumId: string | null }) {
    if (!src.baseUrl || !src.apiKeyEnc || !src.externalAlbumId) throw new Error('This source is missing its address, key or album');
    const base = src.baseUrl;
    const key = decrypt(src.apiKeyEnc);
    const res = await immichGet(base, key, `/albums/${encodeURIComponent(src.externalAlbumId)}`);
    if (!res.ok) throw new Error(`Immich answered ${res.status} for that album`);
    const album = (await res.json()) as { assets?: Array<{ id: string; type?: string; localDateTime?: string; fileCreatedAt?: string }> };
    const assets = album.assets ?? [];
    const images = assets.filter((a) => !a.type || a.type === 'IMAGE');
    const remote: RemoteItem[] = images.map((a) => ({
      externalId: a.id,
      takenAt: a.localDateTime || a.fileCreatedAt ? new Date((a.localDateTime ?? a.fileCreatedAt) as string) : null,
      load: async () => {
        // The "preview" rendition is already web sized; fall back to the original
        // for the odd asset without one.
        let r = await immichGet(base, key, `/assets/${encodeURIComponent(a.id)}/thumbnail?size=preview`);
        if (!r.ok) r = await immichGet(base, key, `/assets/${encodeURIComponent(a.id)}/original`);
        if (!r.ok) throw new Error(`Immich answered ${r.status} for a picture`);
        const len = Number(r.headers.get('content-length') ?? 0);
        if (len > MAX_BYTES) throw new Error('picture too large');
        return Buffer.from(await r.arrayBuffer());
      },
    }));
    return { remote, skipped: assets.length - images.length };
  }

  // ---- folders -----------------------------------------------------------

  // The real path of an import sub-folder, refusing anything that is not a direct
  // child of the import root (no "..", no absolute paths, no links out).
  private async resolveFolder(root: string, sub: string): Promise<string> {
    if (sub === '') return root;
    if (/[\\/]/.test(sub) || sub === '.' || sub === '..' || sub.startsWith('.')) throw new BadRequestException('Pick a folder from the list');
    const dir = path.join(root, sub);
    const real = await fs.realpath(dir).catch(() => null);
    const realRoot = await fs.realpath(root).catch(() => null);
    if (!real || !realRoot || path.dirname(real) !== realRoot) throw new BadRequestException('That folder is not inside the import folder');
    const st = await fs.stat(real);
    if (!st.isDirectory()) throw new BadRequestException('That is not a folder');
    return real;
  }

  private async listFolder(src: { externalAlbumId: string | null }) {
    const root = importRoot();
    if (!root) throw new Error('The import folder is not set up on this server any more');
    const dir = await this.resolveFolder(root, src.externalAlbumId ?? '');
    const entries = await fs.readdir(dir, { withFileTypes: true });
    const remote: RemoteItem[] = [];
    let skipped = 0;
    for (const e of entries) {
      if (!e.isFile() || e.name.startsWith('.')) continue;
      if (!IMAGE_EXT.has(path.extname(e.name).toLowerCase())) {
        skipped++;
        continue;
      }
      const file = path.join(dir, e.name);
      const st = await fs.stat(file);
      if (st.size > MAX_BYTES) {
        skipped++;
        continue;
      }
      // Name + size + modified time: a replaced file counts as a new picture.
      remote.push({ externalId: `${e.name}:${st.size}:${Math.floor(st.mtimeMs)}`.slice(0, 190), takenAt: st.mtime, load: () => fs.readFile(file) });
    }
    return { remote, skipped };
  }
}
