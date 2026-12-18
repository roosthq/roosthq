import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { PrismaService } from '../prisma.service';
import { ScreensaverService } from './screensaver.service';

// A phone-upload link: a long unguessable address a manager makes for one album.
// Anyone holding it can add photos to that album (and only that) until it
// expires or is turned off. The point is the party or the camera roll: scan a QR
// code, pick photos, done - no account, no app.
//
// What is stored is a SHA-256 of the secret, never the secret, so a database leak
// does not hand out working links. The address is shown once, when it is made.

const MAX_HOURS = 24 * 14;
const DEFAULT_HOURS = 24;
const MAX_UPLOADS_PER_LINK = 300;

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

@Injectable()
export class ScreensaverLinksService {
  constructor(
    private prisma: PrismaService,
    private photos: ScreensaverService,
  ) {}

  async create(familyId: string, actorId: string, body: { albumId?: string; hours?: number }) {
    await this.photos.assertManager(actorId);
    const album = await this.prisma.screensaverAlbum.findFirst({ where: { id: body.albumId ?? '', familyId }, select: { id: true, name: true } });
    if (!album) throw new BadRequestException('Pick an album first');
    const hours = Math.min(MAX_HOURS, Math.max(1, Math.round(Number(body.hours) || DEFAULT_HOURS)));
    const token = randomBytes(24).toString('base64url');
    const expiresAt = new Date(Date.now() + hours * 3_600_000);
    const row = await this.prisma.screensaverUploadLink.create({
      data: { familyId, albumId: album.id, tokenHash: hash(token), expiresAt, createdById: actorId },
    });
    return { id: row.id, token, albumId: album.id, albumName: album.name, expiresAt };
  }

  async list(familyId: string) {
    const rows = await this.prisma.screensaverUploadLink.findMany({
      where: { familyId, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
      include: { album: { select: { name: true } } },
    });
    return rows.map((r) => ({ id: r.id, albumId: r.albumId, albumName: r.album.name, expiresAt: r.expiresAt, uploadCount: r.uploadCount }));
  }

  async revoke(familyId: string, actorId: string, id: string) {
    await this.photos.assertManager(actorId);
    const r = await this.prisma.screensaverUploadLink.updateMany({ where: { id, familyId, revokedAt: null }, data: { revokedAt: new Date() } });
    if (!r.count) throw new NotFoundException('Link not found');
    return { ok: true };
  }

  // ---- the public side (no sign-in; the secret is the credential) ----------

  private async live(token: string) {
    if (typeof token !== 'string' || token.length < 20 || token.length > 80) throw new NotFoundException('This link is not valid');
    const link = await this.prisma.screensaverUploadLink.findUnique({
      where: { tokenHash: hash(token) },
      include: { album: { select: { name: true } } },
    });
    if (!link || link.revokedAt || link.expiresAt <= new Date()) throw new NotFoundException('This link has expired or been turned off');
    return link;
  }

  async info(token: string) {
    const link = await this.live(token);
    return { albumName: link.album.name, expiresAt: link.expiresAt, remaining: Math.max(0, MAX_UPLOADS_PER_LINK - link.uploadCount) };
  }

  async upload(token: string, body: { image: string; thumb?: string; takenAt?: string | null }) {
    const link = await this.live(token);
    if (link.uploadCount >= MAX_UPLOADS_PER_LINK) throw new BadRequestException('This link has reached its limit of photos');
    const photo = await this.photos.addPhotoUnchecked(
      link.familyId,
      link.createdById,
      { albumId: link.albumId, kind: 'PHOTO', image: body?.image, thumb: body?.thumb, takenAt: body?.takenAt ?? null },
      { source: 'PHONE', sourceRef: link.id },
    );
    await this.prisma.screensaverUploadLink.update({ where: { id: link.id }, data: { uploadCount: { increment: 1 } } });
    return { ok: true, id: photo.id };
  }
}
