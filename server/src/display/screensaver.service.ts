import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { promises as fs } from 'fs';
import * as path from 'path';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma.service';
import { sanitizeScreensaver } from './screensaver-settings';

// Where photo files live. A Docker volume in prod (docker-compose.prod.yml),
// ./server/data in dev. Metadata is in MySQL; bytes never are (see the
// ScreensaverPhoto model's comment for why).
const BASE_DIR = process.env.SCREENSAVER_DIR || path.join(process.cwd(), 'data', 'screensaver');

export const MAX_PHOTOS = 500; // per family; keeps the volume (and a Pi's list fetch) bounded
export const MAX_BACKGROUNDS = 12;
const MAX_IMAGE_BYTES = 3 * 1024 * 1024; // decoded; the client sends ~300KB, this is just a ceiling
const MAX_THUMB_BYTES = 200 * 1024;
const MAX_DIMENSION = 8000;
const SAFE_ID = /^[A-Za-z0-9]+$/;

export interface PhotoDto {
  id: string;
  albumId: string | null;
  width: number;
  height: number;
  takenAt: Date | null;
  createdAt: Date;
}

const PHOTO_SELECT = { id: true, albumId: true, width: true, height: true, takenAt: true, createdAt: true } as const;

// Reads width/height out of a JPEG's start-of-frame header, and doubles as the
// "is this really a JPEG" check: a file that doesn't parse is rejected, so the
// extension and Content-Type we serve are never the uploader's claim alone.
export function jpegInfo(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) return null;
  let i = 2;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) return null;
    let marker = buf[i + 1];
    // Fill bytes: any run of 0xFF before the marker code.
    while (marker === 0xff && i + 2 < buf.length) {
      i++;
      marker = buf[i + 1];
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2; // standalone markers carry no length
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return null; // end of image / start of scan before any frame header
    if (i + 4 > buf.length) return null;
    const len = buf.readUInt16BE(i + 2);
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      if (i + 9 > buf.length) return null;
      const height = buf.readUInt16BE(i + 5);
      const width = buf.readUInt16BE(i + 7);
      if (!width || !height || width > MAX_DIMENSION || height > MAX_DIMENSION) return null;
      return { width, height };
    }
    if (len < 2) return null;
    i += 2 + len;
  }
  return null;
}

function decodeJpegDataUri(dataUri: unknown, maxBytes: number, what: string): { buf: Buffer; width: number; height: number } {
  if (typeof dataUri !== 'string' || !dataUri.startsWith('data:image/jpeg;base64,')) {
    throw new BadRequestException(`${what} must be a JPEG`);
  }
  // Cheap length check before allocating: base64 is 4 chars per 3 bytes.
  if (dataUri.length > Math.ceil((maxBytes * 4) / 3) + 64) throw new BadRequestException(`${what} is too big`);
  const buf = Buffer.from(dataUri.slice('data:image/jpeg;base64,'.length), 'base64');
  if (buf.length > maxBytes) throw new BadRequestException(`${what} is too big`);
  const info = jpegInfo(buf);
  if (!info) throw new BadRequestException(`${what} is not a readable JPEG`);
  return { buf, ...info };
}

@Injectable()
export class ScreensaverService {
  private readonly log = new Logger(ScreensaverService.name);

  constructor(private prisma: PrismaService) {}

  // Setting up the screensaver (photos, albums, how it looks) is limited to
  // owners and family managers - broader than nothing, narrower than "any adult".
  async assertManager(userId: string) {
    const u = await this.prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
    if (!u || (u.role !== 'OWNER' && u.role !== 'FAMILY_MANAGER')) {
      throw new ForbiddenException('Only an owner or family manager can set up the screensaver');
    }
  }

  // ---- files -------------------------------------------------------------

  private filePath(familyId: string, id: string, thumb = false): string {
    if (!SAFE_ID.test(familyId) || !SAFE_ID.test(id)) throw new NotFoundException('Photo not found');
    return path.join(BASE_DIR, familyId, thumb ? `${id}.t.jpg` : `${id}.jpg`);
  }

  private async writeFile(file: string, data: Buffer) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    await fs.writeFile(tmp, data);
    await fs.rename(tmp, file); // never leave a half-written file where the kiosk could read it
  }

  private async removeFiles(familyId: string, id: string) {
    for (const thumb of [false, true]) {
      await fs.unlink(this.filePath(familyId, id, thumb)).catch((e) => {
        if (e?.code !== 'ENOENT') this.log.warn(`Could not delete photo file ${id}: ${e?.message}`);
      });
    }
  }

  // Resolves the file to stream for one photo (checked against the family so one
  // household's photo id never opens another's). size=thumb falls back to the
  // full image for anything uploaded without a thumbnail.
  async fileFor(familyId: string, id: string, size?: string): Promise<{ file: string; length: number }> {
    const row = await this.prisma.screensaverPhoto.findFirst({ where: { id, familyId }, select: { id: true } });
    if (!row) throw new NotFoundException('Photo not found');
    const candidates = size === 'thumb' ? [this.filePath(familyId, id, true), this.filePath(familyId, id)] : [this.filePath(familyId, id)];
    for (const file of candidates) {
      const st = await fs.stat(file).catch(() => null);
      if (st?.isFile()) return { file, length: st.size };
    }
    throw new NotFoundException('Photo file is missing');
  }

  // Removes a deleted album / background from every display's settings. Without
  // this a display whose only album was deleted would keep a dangling id, and
  // "albums: [that one]" plays nothing - instead of falling back to "all albums"
  // the way an empty list does.
  private async scrubReferences(familyId: string, refs: { albumId?: string; photoId?: string }) {
    const displays = await this.prisma.displayConfig.findMany({ where: { familyId }, select: { id: true, screensaver: true } });
    for (const d of displays) {
      if (!d.screensaver) continue;
      const ss = sanitizeScreensaver(d.screensaver);
      let changed = false;
      if (refs.albumId && ss.albumIds.includes(refs.albumId)) {
        ss.albumIds = ss.albumIds.filter((id) => id !== refs.albumId);
        changed = true;
      }
      if (refs.photoId && ss.background.imageId === refs.photoId) {
        ss.background.imageId = null;
        changed = true;
      }
      if (changed) {
        await this.prisma.displayConfig.update({ where: { id: d.id }, data: { screensaver: ss as unknown as Prisma.InputJsonValue } });
      }
    }
  }

  // ---- albums ------------------------------------------------------------

  async library(familyId: string) {
    const [albums, counts, backgrounds, total] = await Promise.all([
      this.prisma.screensaverAlbum.findMany({ where: { familyId }, orderBy: { createdAt: 'asc' } }),
      this.prisma.screensaverPhoto.groupBy({ by: ['albumId'], where: { familyId, kind: 'PHOTO' }, _count: { _all: true } }),
      this.prisma.screensaverPhoto.findMany({
        where: { familyId, kind: 'BACKGROUND' },
        orderBy: { createdAt: 'asc' },
        select: PHOTO_SELECT,
      }),
      this.prisma.screensaverPhoto.count({ where: { familyId, kind: 'PHOTO' } }),
    ]);
    const byAlbum = new Map(counts.map((c) => [c.albumId, c._count._all]));
    return {
      albums: albums.map((a) => ({ id: a.id, name: a.name, photoCount: byAlbum.get(a.id) ?? 0 })),
      backgrounds,
      photoCount: total,
      limits: { photos: MAX_PHOTOS, backgrounds: MAX_BACKGROUNDS },
    };
  }

  async createAlbum(familyId: string, actorId: string, name: string) {
    await this.assertManager(actorId);
    const clean = typeof name === 'string' ? name.trim().slice(0, 60) : '';
    if (!clean) throw new BadRequestException('Give the album a name');
    const a = await this.prisma.screensaverAlbum.create({ data: { familyId, name: clean } });
    return { id: a.id, name: a.name, photoCount: 0 };
  }

  async renameAlbum(familyId: string, actorId: string, id: string, name: string) {
    await this.assertManager(actorId);
    const clean = typeof name === 'string' ? name.trim().slice(0, 60) : '';
    if (!clean) throw new BadRequestException('Give the album a name');
    const found = await this.prisma.screensaverAlbum.findFirst({ where: { id, familyId }, select: { id: true } });
    if (!found) throw new NotFoundException('Album not found');
    await this.prisma.screensaverAlbum.update({ where: { id }, data: { name: clean } });
    return { ok: true };
  }

  // Deletes the album AND its photos (the rows cascade; the files are removed here).
  async deleteAlbum(familyId: string, actorId: string, id: string) {
    await this.assertManager(actorId);
    const found = await this.prisma.screensaverAlbum.findFirst({ where: { id, familyId }, select: { id: true } });
    if (!found) throw new NotFoundException('Album not found');
    const photos = await this.prisma.screensaverPhoto.findMany({ where: { albumId: id, familyId }, select: { id: true } });
    await this.prisma.screensaverAlbum.delete({ where: { id } });
    for (const p of photos) await this.removeFiles(familyId, p.id);
    await this.scrubReferences(familyId, { albumId: id });
    return { ok: true, removed: photos.length };
  }

  // ---- photos ------------------------------------------------------------

  listAlbumPhotos(familyId: string, albumId: string): Promise<PhotoDto[]> {
    return this.prisma.screensaverPhoto.findMany({
      where: { familyId, albumId, kind: 'PHOTO' },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      select: PHOTO_SELECT,
    });
  }

  async addPhoto(
    familyId: string,
    actorId: string,
    dto: { albumId?: string | null; kind?: string; image: string; thumb?: string; takenAt?: string | null },
  ): Promise<PhotoDto> {
    await this.assertManager(actorId);
    return this.addPhotoUnchecked(familyId, actorId, dto);
  }

  // Same as addPhoto without the "is this person a manager" check, for callers
  // that have their own authority: a phone-upload link a manager created.
  async addPhotoUnchecked(
    familyId: string,
    createdById: string,
    dto: { albumId?: string | null; kind?: string; image: string; thumb?: string; takenAt?: string | null },
    origin?: { source: string; sourceRef: string },
  ): Promise<PhotoDto> {
    const actorId = createdById;
    const kind = dto.kind === 'BACKGROUND' ? 'BACKGROUND' : 'PHOTO';
    let albumId: string | null = null;
    if (kind === 'PHOTO') {
      if (!dto.albumId) throw new BadRequestException('Pick an album first');
      const album = await this.prisma.screensaverAlbum.findFirst({ where: { id: dto.albumId, familyId }, select: { id: true } });
      if (!album) throw new NotFoundException('Album not found');
      albumId = album.id;
    }
    const main = decodeJpegDataUri(dto.image, MAX_IMAGE_BYTES, 'The photo');
    const thumb = dto.thumb ? decodeJpegDataUri(dto.thumb, MAX_THUMB_BYTES, 'The thumbnail') : null;
    let takenAt: Date | null = null;
    if (dto.takenAt) {
      const d = new Date(dto.takenAt);
      // Plausible-date guard: a camera with a dead clock battery reports 1970.
      if (!Number.isNaN(d.getTime()) && d.getFullYear() >= 1990 && d.getTime() <= Date.now() + 86_400_000) takenAt = d;
    }
    return this.storePhoto(familyId, actorId, {
      albumId,
      kind,
      main: main.buf,
      width: main.width,
      height: main.height,
      thumb: thumb?.buf ?? null,
      takenAt,
      source: origin?.source,
      sourceRef: origin?.sourceRef,
    });
  }

  // The one place a photo becomes a row plus files, whoever is sending it: the
  // Settings page, a phone link, or a sync from Immich or a folder. The caller
  // has already checked who may do this and that the album is the family's.
  async storePhoto(
    familyId: string,
    createdById: string,
    p: {
      albumId: string | null;
      kind: 'PHOTO' | 'BACKGROUND';
      main: Buffer;
      width: number;
      height: number;
      thumb: Buffer | null;
      takenAt: Date | null;
      source?: string;
      sourceRef?: string | null;
      externalId?: string | null;
    },
  ): Promise<PhotoDto> {
    const cap = p.kind === 'PHOTO' ? MAX_PHOTOS : MAX_BACKGROUNDS;
    const have = await this.prisma.screensaverPhoto.count({ where: { familyId, kind: p.kind } });
    if (have >= cap) {
      throw new BadRequestException(
        p.kind === 'PHOTO' ? `The photo library is full (${MAX_PHOTOS} photos). Remove some first.` : `You can keep up to ${MAX_BACKGROUNDS} background images. Remove one first.`,
      );
    }
    const row = await this.prisma.screensaverPhoto.create({
      data: {
        familyId,
        albumId: p.albumId,
        kind: p.kind,
        mime: 'image/jpeg',
        width: p.width,
        height: p.height,
        bytes: p.main.length,
        takenAt: p.takenAt,
        createdById,
        source: p.source ?? 'UPLOAD',
        sourceRef: p.sourceRef ?? null,
        externalId: p.externalId ?? null,
      },
      select: PHOTO_SELECT,
    });
    try {
      await this.writeFile(this.filePath(familyId, row.id), p.main);
      if (p.thumb) await this.writeFile(this.filePath(familyId, row.id, true), p.thumb);
    } catch (e) {
      // Row without a file would 404 forever on the kiosk - undo it.
      await this.prisma.screensaverPhoto.delete({ where: { id: row.id } }).catch(() => undefined);
      await this.removeFiles(familyId, row.id);
      this.log.error(`Saving photo failed: ${(e as Error)?.message}`);
      throw new BadRequestException('Could not save that photo on the server');
    }
    return row;
  }

  // Removes photos (rows and files) without the manager check: used by syncs
  // that drop what vanished at the origin, and by deleting a source.
  async removePhotosInternal(familyId: string, ids: string[]) {
    if (!ids.length) return;
    await this.prisma.screensaverPhoto.deleteMany({ where: { familyId, id: { in: ids } } });
    for (const id of ids) await this.removeFiles(familyId, id);
  }

  async removePhoto(familyId: string, actorId: string, id: string) {
    await this.assertManager(actorId);
    const found = await this.prisma.screensaverPhoto.findFirst({ where: { id, familyId }, select: { id: true } });
    if (!found) throw new NotFoundException('Photo not found');
    await this.prisma.screensaverPhoto.delete({ where: { id } });
    await this.removeFiles(familyId, id);
    await this.scrubReferences(familyId, { photoId: id });
    return { ok: true };
  }

  // What a kiosk plays: every photo in the display's chosen albums (all albums
  // when none are chosen). Only ids, sizes and dates - the kiosk orders them
  // itself (web/src/screensaverOrder.ts) so a new upload slots in without the
  // server tracking where each screen is in its own sequence.
  displayPhotos(familyId: string, albumIds: string[]): Promise<PhotoDto[]> {
    return this.prisma.screensaverPhoto.findMany({
      where: { familyId, kind: 'PHOTO', ...(albumIds.length ? { albumId: { in: albumIds } } : {}) },
      select: PHOTO_SELECT,
    });
  }

  // Validates ids a settings update refers to, so a display can't point at
  // another family's album or at a photo that isn't a background.
  async checkSettingsRefs(familyId: string, s: { albumIds: string[]; background: { imageId: string | null } }) {
    if (s.albumIds.length) {
      const have = await this.prisma.screensaverAlbum.findMany({ where: { familyId, id: { in: s.albumIds } }, select: { id: true } });
      const ok = new Set(have.map((a) => a.id));
      s.albumIds = s.albumIds.filter((id) => ok.has(id));
    }
    if (s.background.imageId) {
      const bg = await this.prisma.screensaverPhoto.findFirst({
        where: { id: s.background.imageId, familyId, kind: 'BACKGROUND' },
        select: { id: true },
      });
      if (!bg) s.background.imageId = null;
    }
  }
}
