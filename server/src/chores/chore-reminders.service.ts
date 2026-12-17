import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { PrismaService } from '../prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { DisplayEventsService } from '../display/display-events.service';
import { PresenceService } from '../presence/presence.service';
import { DEFAULT_TIMEZONE, endOfDayInZone, todayKeyInZone, parseHHmm } from '../common/timezone';

// One item the kiosk banner shows: a chore that someone still has to mark.
export interface ReminderItem {
  userId: string;
  name: string;
  title: string;
  locationId: string | null;
}

const pad = (n: number) => String(n).padStart(2, '0');

// Evening "mark your chores" reminder. Kids forget to tap chores done, and the
// existing due-soon warnings fire relative to the chore's deadline, which is
// end of day by default, so they land after bedtime. This fires once a day at a
// time the family picks (default 19:30) and does three things for chores still
// open today:
//   - tells each person their own list (in-app feed, plus push if they have it),
//   - sends the adults one summary of who still has what,
//   - raises a banner and a chime on the kiosks.
// Off until a family turns it on in Settings.
@Injectable()
export class ChoreRemindersService {
  private readonly log = new Logger(ChoreRemindersService.name);

  // If the server was down at the reminder time, still send it for a while
  // after rather than skipping the whole evening, but never at 3 a.m.
  private static readonly CATCH_UP_MINUTES = 180;

  constructor(
    private prisma: PrismaService,
    private notifications: NotificationsService,
    private displayEvents: DisplayEventsService,
    private presence: PresenceService,
  ) {}

  private localMinutes(at: Date, tz: string): number {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at);
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
    return get('hour') * 60 + get('minute');
  }

  @Interval(60_000)
  async tick() {
    try {
      const families = await this.prisma.family.findMany({
        where: { choreReminderEnabled: true },
        select: { id: true, choreReminderTime: true, choreReminderLastDate: true },
      });
      if (!families.length) return;
      const tz = DEFAULT_TIMEZONE;
      const k = todayKeyInZone(tz);
      const todayStr = `${k.y}-${pad(k.m)}-${pad(k.d)}`;
      const nowMin = this.localMinutes(new Date(), tz);
      for (const f of families) {
        const t = parseHHmm(f.choreReminderTime);
        if (!t) continue;
        const at = t.hh * 60 + t.mm;
        if (nowMin < at || nowMin >= at + ChoreRemindersService.CATCH_UP_MINUTES) continue;
        if (f.choreReminderLastDate === todayStr) continue;
        // Claim today atomically, so two ticks (or two servers) can't both send.
        const claimed = await this.prisma.family.updateMany({
          where: { id: f.id, OR: [{ choreReminderLastDate: null }, { choreReminderLastDate: { not: todayStr } }] },
          data: { choreReminderLastDate: todayStr },
        });
        if (claimed.count === 0) continue;
        await this.send(f.id);
      }
    } catch (e) {
      this.log.warn(`chore reminder tick failed: ${(e as Error).message}`);
    }
  }

  // Chores that are still open today and belong to someone who can do them.
  private async collect(familyId: string): Promise<{ items: ReminderItem[]; unclaimed: string[] }> {
    const tz = DEFAULT_TIMEZONE;
    const now = new Date();
    const endOfToday = endOfDayInZone(todayKeyInZone(tz), tz);
    const instances = await this.prisma.choreInstance.findMany({
      where: { status: 'OPEN', dueDate: { gt: now, lte: endOfToday }, chore: { familyId } },
      include: { chore: { include: { assignees: true } } },
      orderBy: { dueDate: 'asc' },
    });
    const wanted: Array<{ userId: string; title: string; locationId: string | null }> = [];
    const unclaimed: string[] = [];
    for (const inst of instances) {
      const chore = inst.chore;
      const people =
        chore.assignmentType === 'SPECIFIC'
          ? chore.assignees.map((a) => a.userId)
          : inst.claimedByUserId
            ? [inst.claimedByUserId]
            : [];
      if (people.length === 0) {
        unclaimed.push(chore.title);
        continue;
      }
      for (const userId of people) {
        // Away, on vacation, or at the other house at the deadline: not their
        // chore tonight, same rule the missed-chore sweep uses.
        if (!(await this.presence.wasPresentForChore(userId, chore.locationId, inst.dueDate))) continue;
        wanted.push({ userId, title: chore.title, locationId: chore.locationId });
      }
    }
    const users = wanted.length
      ? await this.prisma.user.findMany({ where: { id: { in: [...new Set(wanted.map((w) => w.userId))] }, familyId }, select: { id: true, displayName: true } })
      : [];
    const nameById = new Map(users.map((u) => [u.id, u.displayName]));
    const items: ReminderItem[] = wanted
      .filter((w) => nameById.has(w.userId))
      .map((w) => ({ userId: w.userId, name: nameById.get(w.userId)!, title: w.title, locationId: w.locationId }));
    return { items, unclaimed };
  }

  // The scheduled send: person-by-person notifications, the adult summary and
  // the kiosk banner. Sends nothing at all when every chore is already marked.
  async send(familyId: string): Promise<{ people: number; chores: number }> {
    const { items, unclaimed } = await this.collect(familyId);
    if (items.length === 0 && unclaimed.length === 0) return { people: 0, chores: 0 };

    const byPerson = new Map<string, { name: string; titles: string[] }>();
    for (const i of items) {
      const e = byPerson.get(i.userId) ?? { name: i.name, titles: [] };
      e.titles.push(i.title);
      byPerson.set(i.userId, e);
    }
    const list = (titles: string[]) => (titles.length > 5 ? `${titles.slice(0, 5).join(', ')} and ${titles.length - 5} more` : titles.join(', '));

    for (const [userId, e] of byPerson) {
      const n = e.titles.length;
      await this.notifications.create(
        familyId,
        userId,
        'CHORE_REMINDER',
        `${n} chore${n === 1 ? '' : 's'} not marked yet`,
        { body: `Tap them done when you finish: ${list(e.titles)}`, link: '/chores' },
      );
    }

    if (byPerson.size > 0 || unclaimed.length > 0) {
      const heads = [...byPerson.values()].map((e) => `${e.name} ${e.titles.length}`);
      const lines = [...byPerson.values()].map((e) => `${e.name}: ${list(e.titles)}`);
      if (unclaimed.length) {
        heads.push(`open to anyone ${unclaimed.length}`);
        lines.push(`Open to anyone: ${list(unclaimed)}`);
      }
      await this.notifications.notifyAdults(familyId, 'CHORE_DIGEST', `Not marked yet tonight: ${heads.join(', ')}`, {
        body: lines.join('\n'),
        link: '/chores',
      });
    }

    this.displayEvents.publish(familyId, { type: 'chore-reminder', items: items.slice(0, 60) });
    return { people: byPerson.size, chores: items.length };
  }

  // "Send a test" button: raises the banner and chime on this family's kiosks
  // only. Does not notify anyone, so testing never nags the kids. With nothing
  // open tonight it shows a sample line so there is something to look at.
  async test(familyId: string, actorId: string): Promise<{ shown: number; sample: boolean }> {
    const actor = await this.prisma.user.findUnique({ where: { id: actorId }, select: { role: true } });
    if (!actor || !['OWNER', 'FAMILY_MANAGER', 'ADULT'].includes(actor.role)) throw new ForbiddenException('Adults only');
    const { items } = await this.collect(familyId);
    if (items.length === 0) {
      this.displayEvents.publish(familyId, {
        type: 'chore-reminder',
        test: true,
        items: [{ userId: 'test', name: 'Test', title: 'This is only a test of the evening reminder', locationId: null }],
      });
      return { shown: 1, sample: true };
    }
    this.displayEvents.publish(familyId, { type: 'chore-reminder', test: true, items: items.slice(0, 60) });
    return { shown: items.length, sample: false };
  }
}
