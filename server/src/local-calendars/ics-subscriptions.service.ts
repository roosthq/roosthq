import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../prisma.service';
import { DisplayEventsService } from '../display/display-events.service';
import { decrypt, encrypt } from '../crypto/token-crypto';
import { FetchRefused, fetchText, normalizeFeedUrl } from './safe-fetch';
import { FeedEvent, looksLikeIcs, parseFeed } from './ics-parse';

export interface SubscribeInput {
  url: string;
  name?: string;
  color?: string;
  locationId?: string | null;
}

interface SyncResult {
  status: string;
  changed: boolean;
  name: string | null;
}

// A calendar kept in step with a public iCal/ICS link (iCloud, Outlook, Proton, a
// school or team site, ...). It is stored as an ordinary local calendar, so colors,
// location scoping, the month grid and the kiosk already work with it; the only
// differences are that it is read-only and a cron refreshes it from the link.
@Injectable()
export class IcsSubscriptionsService {
  private readonly log = new Logger(IcsSubscriptionsService.name);
  private running = new Set<string>();

  constructor(
    private prisma: PrismaService,
    private displayEvents: DisplayEventsService,
  ) {}

  private async assertAdult(userId: string) {
    const u = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!u || !['OWNER', 'FAMILY_MANAGER', 'ADULT'].includes(u.role)) throw new ForbiddenException('Adults only');
    return u;
  }

  private async mine(familyId: string, id: string) {
    const c = await this.prisma.localCalendar.findFirst({ where: { id, familyId, icsUrlEnc: { not: null } } });
    if (!c) throw new NotFoundException('Subscription not found');
    return c;
  }

  private parseUrl(raw: string): URL {
    try {
      return normalizeFeedUrl(raw);
    } catch (e) {
      throw new BadRequestException((e as Error).message);
    }
  }

  private sameLink(stored: string, url: URL): boolean {
    try {
      return normalizeFeedUrl(stored).toString() === url.toString();
    } catch {
      return false;
    }
  }

  // Fetch and parse; throws a plain-language Error for anything a person can act on.
  private async load(url: string) {
    let text: string;
    try {
      text = await fetchText(url);
    } catch (e) {
      if (e instanceof FetchRefused) throw new BadRequestException(e.message);
      const msg = (e as Error).message || 'Could not reach that link';
      const code = (e as { code?: string }).code ?? '';
      if (/ENOTFOUND|EAI_AGAIN/.test(`${code} ${msg}`)) throw new BadRequestException('That address could not be found');
      if (/ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH/.test(`${code} ${msg}`)) throw new BadRequestException('Could not connect to that address');
      if (/EPROTO|SSL|TLS|CERT|self.signed|wrong version/i.test(`${code} ${msg}`)) throw new BadRequestException('Could not make a secure connection to that address');
      throw new BadRequestException(msg.slice(0, 200));
    }
    if (!looksLikeIcs(text)) {
      throw new BadRequestException('That link did not return a calendar. It may be a web page or need a sign-in. Use the calendar\'s public ICS link');
    }
    try {
      return parseFeed(text, new Date());
    } catch {
      throw new BadRequestException('That calendar file could not be read');
    }
  }

  async subscribe(familyId: string, actorId: string, dto: SubscribeInput) {
    await this.assertAdult(actorId);
    if (!dto.url?.trim()) throw new BadRequestException('Paste the calendar link');
    const url = this.parseUrl(dto.url);
    // Keep the link as typed: a webcal:// link is allowed to fall back to plain http.
    const raw = dto.url.trim();
    if (dto.locationId) {
      const loc = await this.prisma.location.findFirst({ where: { id: dto.locationId, familyId } });
      if (!loc) throw new BadRequestException('Location not found');
    }
    const existing = await this.prisma.localCalendar.findMany({ where: { familyId, icsUrlEnc: { not: null } }, select: { icsUrlEnc: true, name: true } });
    for (const e of existing) {
      let have: string | null = null;
      try {
        have = decrypt(e.icsUrlEnc as string);
      } catch {
        /* an undecryptable row cannot match */
      }
      if (have && this.sameLink(have, url)) throw new BadRequestException(`Already subscribed as "${e.name}"`);
    }
    if (existing.length >= 20) throw new BadRequestException('A family can follow up to 20 calendar links');

    // Fetch first: a bad link is reported right here instead of leaving an empty calendar.
    const feed = await this.load(raw);
    const name = (dto.name?.trim() || feed.name || url.hostname).slice(0, 150);
    const cal = await this.prisma.localCalendar.create({
      data: {
        familyId,
        name,
        color: dto.color || null,
        locationId: dto.locationId || null,
        createdById: actorId,
        icsUrlEnc: encrypt(raw),
        icsHost: url.host.slice(0, 190),
      },
    });
    const res = await this.apply(cal.id, cal.createdById, feed.events, feed.dropped);
    await this.prisma.localCalendar.update({ where: { id: cal.id }, data: { icsSyncedAt: new Date(), icsStatus: res.status } });
    this.displayEvents.publish(familyId, { type: 'calendar' });
    return { id: cal.id, name, status: res.status };
  }

  // Replace the link of an existing subscription (the calendar keeps its color,
  // location and name).
  async changeUrl(familyId: string, actorId: string, id: string, rawUrl: string) {
    await this.assertAdult(actorId);
    const cal = await this.mine(familyId, id);
    const url = this.parseUrl(rawUrl);
    const feed = await this.load(rawUrl.trim());
    await this.prisma.localCalendar.update({
      where: { id },
      data: { icsUrlEnc: encrypt(rawUrl.trim()), icsHost: url.host.slice(0, 190) },
    });
    const res = await this.apply(cal.id, cal.createdById, feed.events, feed.dropped);
    await this.prisma.localCalendar.update({ where: { id }, data: { icsSyncedAt: new Date(), icsStatus: res.status } });
    this.displayEvents.publish(familyId, { type: 'calendar' });
    return { ok: true, status: res.status };
  }

  async syncNow(familyId: string, actorId: string, id: string) {
    await this.assertAdult(actorId);
    await this.mine(familyId, id);
    if (this.running.has(id)) return { ok: true, status: 'Already refreshing' };
    const status = await this.sync(id);
    return { ok: true, status };
  }

  // Refreshed about every 15 minutes: a school schedule rarely moves faster than
  // that, and it keeps the load on someone else's server small.
  @Cron(CronExpression.EVERY_10_MINUTES)
  async syncAll() {
    const all = await this.prisma.localCalendar.findMany({ where: { icsUrlEnc: { not: null } }, select: { id: true, icsSyncedAt: true } });
    const now = Date.now();
    for (const c of all) {
      // 10-minute tick, 15-minute refresh: skip anything refreshed within the last 14 minutes.
      if (c.icsSyncedAt && now - c.icsSyncedAt.getTime() < 14 * 60_000) continue;
      await this.sync(c.id);
    }
  }

  private async sync(id: string): Promise<string> {
    if (this.running.has(id)) return 'Already refreshing';
    this.running.add(id);
    let status: string;
    let familyId: string | null = null;
    let changed = false;
    try {
      const cal = await this.prisma.localCalendar.findUnique({ where: { id } });
      if (!cal || !cal.icsUrlEnc) return 'Not a subscription';
      familyId = cal.familyId;
      const feed = await this.load(decrypt(cal.icsUrlEnc));
      const res = await this.apply(cal.id, cal.createdById, feed.events, feed.dropped);
      status = res.status;
      changed = res.changed;
    } catch (e) {
      // Keep whatever was copied last time; just say why this refresh did not work.
      status = `Could not refresh: ${(e as Error).message}`.slice(0, 480);
      this.log.warn(`Calendar subscription ${id}: ${status}`);
    } finally {
      this.running.delete(id);
    }
    // A failed refresh keeps the old "last refreshed" time, so it reads honestly.
    const failed = status.startsWith('Could not refresh');
    await this.prisma.localCalendar
      .update({ where: { id }, data: { icsStatus: status, ...(failed ? {} : { icsSyncedAt: new Date() }) } })
      .catch(() => undefined);
    if (changed && familyId) this.displayEvents.publish(familyId, { type: 'calendar' });
    return status;
  }

  // Bring the stored rows in line with the feed: add what is new, change what
  // moved, drop what the feed no longer lists. Existing rows keep their ids.
  private async apply(calendarId: string, createdById: string, events: FeedEvent[], dropped: number): Promise<SyncResult> {
    const have = await this.prisma.localEvent.findMany({ where: { localCalendarId: calendarId } });
    const byExt = new Map(have.filter((h) => h.externalId).map((h) => [h.externalId as string, h]));
    const want = new Set(events.map((e) => e.externalId));

    const toCreate: FeedEvent[] = [];
    const toUpdate: Array<{ id: string; e: FeedEvent }> = [];
    for (const e of events) {
      const h = byExt.get(e.externalId);
      if (!h) {
        toCreate.push(e);
        continue;
      }
      if (
        h.title !== e.title ||
        (h.description ?? null) !== e.description ||
        (h.location ?? null) !== e.location ||
        h.allDay !== e.allDay ||
        h.startAt.getTime() !== e.startAt.getTime() ||
        h.endAt.getTime() !== e.endAt.getTime()
      ) {
        toUpdate.push({ id: h.id, e });
      }
    }
    const toDelete = have.filter((h) => !h.externalId || !want.has(h.externalId)).map((h) => h.id);

    if (toDelete.length) await this.prisma.localEvent.deleteMany({ where: { id: { in: toDelete } } });
    for (let i = 0; i < toCreate.length; i += 500) {
      await this.prisma.localEvent.createMany({
        data: toCreate.slice(i, i + 500).map((e) => ({
          localCalendarId: calendarId,
          title: e.title,
          description: e.description,
          location: e.location,
          allDay: e.allDay,
          startAt: e.startAt,
          endAt: e.endAt,
          externalId: e.externalId,
          createdById,
          // Imported events never trigger the "starting soon" reminder.
          remindedAt: new Date(),
        })),
      });
    }
    for (const u of toUpdate) {
      await this.prisma.localEvent.update({
        where: { id: u.id },
        data: {
          title: u.e.title,
          description: u.e.description,
          location: u.e.location,
          allDay: u.e.allDay,
          startAt: u.e.startAt,
          endAt: u.e.endAt,
        },
      });
    }

    const changed = toCreate.length + toUpdate.length + toDelete.length > 0;
    const parts: string[] = [];
    if (toCreate.length) parts.push(`${toCreate.length} added`);
    if (toUpdate.length) parts.push(`${toUpdate.length} changed`);
    if (toDelete.length) parts.push(`${toDelete.length} removed`);
    let status = parts.length ? parts.join(', ') : 'Up to date';
    status = `${status}, following ${events.length} event${events.length === 1 ? '' : 's'}`;
    if (dropped) status += `, ${dropped} left out (too many)`;
    return { status: status.replace(/^./, (c) => c.toUpperCase()), changed, name: null };
  }
}
