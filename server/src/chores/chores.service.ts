import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { DisplayEventsService } from '../display/display-events.service';
import { RewardGamesService, GAME_TYPES, type GameType, type PoolEntry } from '../reward-games/reward-games.service';

// A pinned reward game must be a real one; anything else (including the
// form's "random") stores null = pick a random one each time.
function sanitizeGameType(v: string | null | undefined): GameType | null {
  return v && (GAME_TYPES as readonly string[]).includes(v) ? (v as GameType) : null;
}
import { AuditLogService } from '../security/audit-log.service';
import { StreakFreezeService } from '../streak-freeze/streak-freeze.service';
import { PresenceService } from '../presence/presence.service';
import { paginate } from '../common/pagination';
import {
  DEFAULT_TIMEZONE,
  addDaysToKey,
  addMonthsToKey,
  dateKeyInZone,
  dowOfKey,
  dueInstant,
  endOfDayInZone,
  startOfDayInZone,
  todayKeyInZone,
  type DateKey,
} from '../common/timezone';
import { assertFeatureEnabled, isFeatureEnabled } from '../common/features';

export interface CreateChoreDto {
  title: string;
  assignmentType?: 'SPECIFIC' | 'ANYONE';
  assigneeUserIds?: string[];
  locationId?: string;
  tokenValue?: number;
  recurrenceRule?: string;
  dayOfWeek?: number;
  daysOfWeek?: number[];
  // EACH (default): every selected day is its own separate occurrence.
  // ANY: the selected days share ONE occurrence per period, completable on
  // any one of them - see anyModeWindow/windowStartKey. Only meaningful
  // with daysOfWeek.length > 1 and recurrenceRule WEEKLY/BIWEEKLY.
  daysOfWeekMode?: 'EACH' | 'ANY';
  dueTime?: string | null;
  checklist?: string[];
  dueDate?: string;
  allowLate?: boolean;
  allowSkip?: boolean;
  autoApprove?: boolean;
  requireProof?: boolean;
  firstFinisherBonus?: number;
  latePenaltyPercent?: number;
  streakGoal?: number | null;
  streakBonusTokens?: number;
  useWheelForBonus?: boolean;
  streakGameType?: string | null;
  // Opt OUT of the 🎁 bonus feature for this one chore - the family-wide
  // toggle (ChoreBonusSettings.enabled) still has to be on too; this just
  // lets an adult permanently exclude a specific chore they never want to
  // see it offered on (Casey's own ask - "some chores I might not want to
  // offer a bonus ever to").
  bonusExcluded?: boolean;
}

export type UpdateChoreDto = Partial<CreateChoreDto>;

function clampPercent(v: number | undefined, fallback: number): number {
  if (v == null || Number.isNaN(v)) return fallback;
  return Math.max(0, Math.min(100, Math.round(v)));
}

// Human-readable snapshot of a chore's settings, for the audit log at
// create/delete time (update() has diffChoreFields() for an actual diff).
function describeChoreSettings(fields: { tokenValue?: number | null; recurrenceRule?: string | null; dueTime?: string | null; allowLate?: boolean | null; allowSkip?: boolean | null; autoApprove?: boolean | null; requireProof?: boolean | null; firstFinisherBonus?: number | null; streakGoal?: number | null }, assignmentType: string): string {
  const parts: string[] = [`assignment: ${assignmentType === 'ANYONE' ? 'open to anyone' : 'specific people'}`];
  if (fields.tokenValue != null) parts.push(`tokens: ${fields.tokenValue}`);
  if (fields.recurrenceRule) parts.push(`recurrence: ${fields.recurrenceRule}`);
  if (fields.dueTime) parts.push(`due time: ${fields.dueTime}`);
  if (fields.allowLate) parts.push('allows late');
  if (fields.allowSkip) parts.push('allows skip');
  if (fields.autoApprove) parts.push('auto-approve');
  if (fields.requireProof) parts.push('requires photo proof');
  if (fields.firstFinisherBonus) parts.push(`first-finisher bonus: ${fields.firstFinisherBonus}`);
  if (fields.streakGoal) parts.push(`streak goal: ${fields.streakGoal}`);
  return parts.join(', ');
}

const CHORE_DIFF_FIELDS = [
  ['title', 'title'],
  ['tokenValue', 'tokens'],
  ['recurrenceRule', 'recurrence'],
  ['daysOfWeekMode', 'days mode'],
  ['dueTime', 'due time'],
  ['locationId', 'location'],
  ['allowLate', 'allow late'],
  ['allowSkip', 'allow skip'],
  ['autoApprove', 'auto-approve'],
  ['requireProof', 'requires proof'],
  ['firstFinisherBonus', 'first-finisher bonus'],
  ['latePenaltyPercent', 'late penalty %'],
  ['streakGoal', 'streak goal'],
  ['streakBonusTokens', 'streak bonus tokens'],
  ['useWheelForBonus', 'use reward game for bonus'],
  ['streakGameType', 'bonus reward game'],
] as const;

// Only the fields UpdateChoreDto can actually carry - a plain scalar
// before/after compare per field, plus the handful of relation-shaped ones
// (assignees, checklist, day/date scheduling) that need their own logic.
function diffChoreFields(
  before: Prisma.ChoreGetPayload<{ include: { assignees: true; checklist: true } }>,
  dto: UpdateChoreDto,
  newAssignmentType: 'ANYONE' | 'SPECIFIC' | undefined,
): string[] {
  const changes: string[] = [];
  for (const [key, label] of CHORE_DIFF_FIELDS) {
    const dtoVal = dto[key];
    if (dtoVal === undefined) continue;
    const beforeVal = before[key];
    if (dtoVal !== beforeVal) changes.push(`${label}: ${beforeVal ?? '(none)'} -> ${dtoVal ?? '(none)'}`);
  }
  if (newAssignmentType && newAssignmentType !== before.assignmentType) {
    const label = (t: string) => (t === 'ANYONE' ? 'open to anyone' : 'specific people');
    changes.push(`assignment: ${label(before.assignmentType)} -> ${label(newAssignmentType)}`);
  }
  if (dto.assigneeUserIds) {
    const beforeIds = before.assignees.map((a) => a.userId).sort().join(',');
    const afterIds = [...dto.assigneeUserIds].sort().join(',');
    if (beforeIds !== afterIds) changes.push(`assignees changed (${before.assignees.length} -> ${dto.assigneeUserIds.length})`);
  }
  // The edit form always resends the full checklist, whether or not it
  // actually touched it, so only log this when the labels genuinely differ.
  if (dto.checklist) {
    const beforeLabels = before.checklist.map((c) => c.label).join('|');
    const afterLabels = dto.checklist.join('|');
    if (beforeLabels !== afterLabels) changes.push('checklist updated');
  }
  if (dto.dayOfWeek !== undefined || dto.daysOfWeek !== undefined) {
    const beforeDays = resolveDaysOfWeek(before).join(',');
    const afterDays = (dto.daysOfWeek?.length ? dto.daysOfWeek : dto.dayOfWeek != null ? [dto.dayOfWeek] : []).join(',');
    if (afterDays && beforeDays !== afterDays) changes.push(`days: ${beforeDays || '(none)'} -> ${afterDays}`);
  }
  return changes;
}

// A chore's `daysOfWeek` (new, multi-day) always wins when set; `dayOfWeek`
// (legacy single-day column) is read only for rows created before it
// existed, so old chores keep resolving exactly as before.
function resolveDaysOfWeek(chore: { daysOfWeek: unknown; dayOfWeek: number | null }): number[] {
  if (Array.isArray(chore.daysOfWeek) && chore.daysOfWeek.length) return chore.daysOfWeek as number[];
  return chore.dayOfWeek != null ? [chore.dayOfWeek] : [];
}

// Every due date produced here resolves through dueInstant() - dueTime's
// wall-clock time in the chore's own location timezone if set, otherwise
// end-of-day (23:59:59.999) - never the server process's ambient timezone
// (UTC in the Docker image), which is what made due times render as ~5-6pm
// the day before on a Mountain Time family's screen.

// Smallest offset (0-6) from `fromKey` that lands on a day in `days`,
// optionally requiring the match be strictly after `fromKey` itself (so a
// completed Monday occurrence advances to Wednesday, not back to Monday).
function offsetToNextDayInSet(fromDow: number, days: number[], strictlyAfter: boolean): number {
  let best = 7;
  for (const d of days) {
    let offset = (d - fromDow + 7) % 7;
    if (strictlyAfter && offset === 0) offset = 7;
    if (offset < best) best = offset;
  }
  return best === 7 ? 0 : best;
}

// Next occurrence of ANY day in `days` strictly after `fromKey` (wraps into
// next week if needed) - the general form of "next weekday" that also
// handles a Mon/Wed/Fri-style pattern, not just a single anchor day.
function nextDayInSetAfter(fromKey: DateKey, days: number[]): DateKey {
  return addDaysToKey(fromKey, offsetToNextDayInSet(dowOfKey(fromKey), days, true));
}

// Same as above but "today counts" - used for the very first occurrence, so
// a chore due today shows up today instead of a week from now.
function nextDayInSetFrom(fromKey: DateKey, days: number[]): DateKey {
  return addDaysToKey(fromKey, offsetToNextDayInSet(dowOfKey(fromKey), days, false));
}

// For an ANY-mode day-set ("Mon OR Tue OR Wed"): which selected weekday is
// the LAST day of the window, and which is the FIRST - treating the set as
// a circle (Sun wraps to Sat) so a set like [Sat, Sun] gets a sane 2-day
// window instead of being stretched across almost the whole week. Found by
// locating the single biggest gap between consecutive selected days on that
// circle - the day right before the gap is "last", the day right after is
// "first". A one-day set has no gap to speak of; both ends are that day.
function anyModeWindow(daysOfWeek: number[]): { firstDow: number; lastDow: number } {
  const sorted = [...new Set(daysOfWeek)].sort((a, b) => a - b);
  if (sorted.length <= 1) return { firstDow: sorted[0] ?? 0, lastDow: sorted[0] ?? 0 };
  let bestGap = -1;
  let firstDow = sorted[0];
  let lastDow = sorted[sorted.length - 1];
  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i];
    const next = sorted[(i + 1) % sorted.length];
    const gap = (next - cur + 7) % 7;
    if (gap > bestGap) {
      bestGap = gap;
      lastDow = cur;
      firstDow = next;
    }
  }
  return { firstDow, lastDow };
}

// The first day of an ANY-mode instance's window, given the day its
// dueDate (the window's LAST day) actually landed on. EACH mode, or any
// day-set of 1, has no window to speak of - the instance's only actionable
// day is its own due date, same as it's always been.
function windowStartKey(dueKey: DateKey, daysOfWeek: number[], mode: string): DateKey {
  if (mode !== 'ANY' || daysOfWeek.length <= 1) return dueKey;
  const { firstDow, lastDow } = anyModeWindow(daysOfWeek);
  const spanBack = (lastDow - firstDow + 7) % 7;
  return addDaysToKey(dueKey, -spanBack);
}

function nextDue(rule: string | null, from: Date, daysOfWeek: number[], dueTime: string | null | undefined, tz: string, mode: string = 'EACH'): Date | null {
  const key = dateKeyInZone(from, tz);
  // A real day pattern (2+ days) always advances within/across the week to
  // the next matching day - "Mon-Fri homework" needs Tue after Mon, not a
  // flat +7. ANY mode instead falls straight through to the flat-interval
  // switch below: `from`'s own key already sits on the window's last day
  // (anyModeWindow's lastDow), by construction, so a plain +7/+14 lands on
  // that same weekday again next cycle - exactly the next window's own last
  // day - without needing to search for a "next matching day" at all.
  if (daysOfWeek.length > 1 && mode !== 'ANY') return dueInstant(nextDayInSetAfter(key, daysOfWeek), dueTime, tz);
  // A single scheduled day (e.g. "Saturday weekly") re-derives from that
  // actual weekday too, rather than blindly adding 7 to whatever the
  // previous instance's dueDate happened to be. Pure interval math is only
  // safe if the anchor is already on the right day - but it doesn't stay
  // there: reopen() ("Enable again") deliberately creates an occurrence due
  // *today* regardless of the chore's schedule, and once that becomes the
  // anchor, +7-forever would permanently drift the whole chore onto the
  // wrong weekday instead of snapping back to Saturday. This self-corrects
  // every time instead. BIWEEKLY/DAILY/MONTHLY have no weekday to re-derive
  // from, so they're unaffected - pure interval math for those, unchanged.
  if (daysOfWeek.length === 1 && rule === 'WEEKLY') {
    return dueInstant(nextDayInSetAfter(key, daysOfWeek), dueTime, tz);
  }
  switch (rule) {
    case 'DAILY':
      return dueInstant(addDaysToKey(key, 1), dueTime, tz);
    case 'WEEKLY':
      // No daysOfWeek configured at all (legacy plain-weekly chore, no day
      // pattern) - nothing to re-derive from, keep the flat +7.
      return dueInstant(addDaysToKey(key, 7), dueTime, tz);
    case 'BIWEEKLY':
      return dueInstant(addDaysToKey(key, 14), dueTime, tz);
    case 'MONTHLY':
      return dueInstant(addMonthsToKey(key, 1), dueTime, tz);
    default:
      return null;
  }
}

// Advances past an entire BACKLOG of already-elapsed occurrences in one
// jump, instead of the single step nextDue() takes on its own. Matters
// specifically for an allowLate chore: it's deliberately excluded from the
// periodic overdue sweep (see pollDueDates/markMissedAndAdvance - never
// auto-MISSED, that's the whole point of allowLate), so nothing else ever
// advances it while it sits untouched. Completing/skipping/approving a
// long-neglected occurrence would otherwise spawn the VERY NEXT one via a
// single nextDue() call - which, after a multi-week gap, is STILL already
// in the past, making the chore look "due again immediately" to whoever
// just did it. They'd have to repeat that (once per missed week) before
// ever reaching a truly current occurrence - confirmed live: exactly this,
// twice, on a weekly allowLate chore nobody had touched in weeks. Looping
// nextDue() here until it lands on something that hasn't already elapsed
// collapses that whole backlog into one jump. The iteration cap is pure
// paranoia against a malformed recurrence rule spinning forever - a real
// backlog is at most a few hundred cycles even for a neglected daily chore.
function catchUpDue(rule: string | null, from: Date, daysOfWeek: number[], dueTime: string | null | undefined, tz: string, mode: string = 'EACH'): Date | null {
  let due = nextDue(rule, from, daysOfWeek, dueTime, tz, mode);
  const now = new Date();
  let guard = 0;
  while (due && due <= now && guard++ < 1000) {
    due = nextDue(rule, due, daysOfWeek, dueTime, tz, mode);
  }
  return due;
}

// Day-of-week only anchors weekly-style chores (or a one-time "do it on X").
// Daily/monthly chores start today so they can be done immediately.
function firstDueDate(
  dto: { dueDate?: string; daysOfWeek?: number[]; dueTime?: string | null; recurrenceRule?: string; daysOfWeekMode?: string },
  tz: string,
): Date {
  if (dto.dueDate) return dueInstant(dateKeyInZone(new Date(dto.dueDate), tz), dto.dueTime, tz);
  const weekdayApplies = !dto.recurrenceRule || dto.recurrenceRule === 'WEEKLY' || dto.recurrenceRule === 'BIWEEKLY';
  if (dto.daysOfWeek?.length && weekdayApplies) {
    // ANY mode: the due date is the window's LAST day, not just the next
    // matching day - the next occurrence of THAT specific weekday on or
    // after today, so a brand-new chore created mid-window (e.g. today's
    // Tuesday, window is Mon-Wed) still gets this week's window rather than
    // skipping straight to next week's.
    if (dto.daysOfWeekMode === 'ANY' && dto.daysOfWeek.length > 1) {
      const { lastDow } = anyModeWindow(dto.daysOfWeek);
      return dueInstant(nextDayInSetFrom(todayKeyInZone(tz), [lastDow]), dto.dueTime, tz);
    }
    return dueInstant(nextDayInSetFrom(todayKeyInZone(tz), dto.daysOfWeek), dto.dueTime, tz);
  }
  return dueInstant(todayKeyInZone(tz), dto.dueTime, tz);
}

type StaleInstance = Prisma.ChoreInstanceGetPayload<{
  include: { chore: { include: { assignees: true; location: true } } };
}>;

const CHORE_INCLUDE = {
  checklist: { orderBy: { sort: 'asc' as const } },
  assignees: { include: { user: { select: { id: true, displayName: true, avatar: true } } } },
  createdBy: { select: { id: true, displayName: true } },
  location: true,
  instances: {
    orderBy: { dueDate: 'desc' as const },
    take: 5,
    include: { checks: true, approvedByUser: { select: { id: true, displayName: true } } },
  },
};

// Who approved a completion is adult-only context - a kid sees the same
// instance data minus that one field.
function stripApprover<T extends { instances: Array<Record<string, unknown>>; createdBy?: unknown }>(chores: T[]): T[] {
  return chores.map(({ createdBy, ...c }) => ({
    ...c,
    instances: c.instances.map(({ approvedByUser, ...rest }) => rest),
  })) as unknown as T[];
}

// Proof photos are data URIs - hundreds of KB each. The chores list only
// needs to know one EXISTS (hasProof); the actual image is fetched on demand
// via GET instances/:id/proof by whoever's about to approve.
function slimProof<T extends { instances: Array<Record<string, unknown>> }>(chores: T[]): T[] {
  return chores.map((c) => ({
    ...c,
    instances: c.instances.map(({ proofImage, ...rest }) => ({ ...rest, hasProof: !!proofImage })),
  })) as T[];
}

@Injectable()
export class ChoresService {
  constructor(
    private prisma: PrismaService,
    private notifications: NotificationsService,
    private displayEvents: DisplayEventsService,
    private rewardGames: RewardGamesService,
    private audit: AuditLogService,
    private streakFreeze: StreakFreezeService,
    private presence: PresenceService,
  ) {}

  private async user(userId: string) {
    return this.prisma.user.findUnique({ where: { id: userId } });
  }
  private isAdult(role?: string) {
    return role === 'OWNER' || role === 'FAMILY_MANAGER' || role === 'ADULT';
  }
  private async assertAdult(userId: string) {
    const u = await this.user(userId);
    if (!this.isAdult(u?.role)) throw new ForbiddenException('Adults only');
    return u!;
  }

  // The timezone due-date math for a chore should use - its location's, or
  // the instance-wide default if it has none / isn't scoped to one.
  private async resolveTimezone(locationId?: string | null): Promise<string> {
    if (!locationId) return DEFAULT_TIMEZONE;
    const loc = await this.prisma.location.findUnique({ where: { id: locationId }, select: { timezone: true } });
    return loc?.timezone || DEFAULT_TIMEZONE;
  }

  private async ownedChore(familyId: string, id: string) {
    // checklist included alongside assignees so update()'s diff can tell a
    // genuine checklist edit from the edit form simply resubmitting the same
    // list it was given (which it always does, unconditionally).
    const chore = await this.prisma.chore.findFirst({
      where: { id, familyId },
      include: { assignees: true, checklist: { orderBy: { sort: 'asc' } } },
    });
    if (!chore) throw new NotFoundException('Chore not found');
    return chore;
  }

  // Creates the "next" instance for a chore, silently no-oping if one already
  // exists at that exact due date - the DB's @@unique([choreId, dueDate]) is
  // the actual guard (sweepMissed/pollDueDates/finalizeApproval can all race
  // to spawn the same next occurrence); this just turns that race's loser
  // into a no-op instead of a 500.
  private async createNextInstance(choreId: string, dueDate: Date) {
    try {
      await this.prisma.choreInstance.create({ data: { choreId, dueDate } });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return;
      throw e;
    }
  }

  private async ownedInstance(familyId: string, instanceId: string) {
    const inst = await this.prisma.choreInstance.findUnique({
      where: { id: instanceId },
      include: { chore: { include: { checklist: true, assignees: true, location: true } }, checks: true },
    });
    if (!inst || inst.chore.familyId !== familyId) throw new NotFoundException('Instance not found');
    return inst;
  }

  // Thin wrapper so existing call sites below don't all need editing -
  // shared with household.service.ts via common/features.ts.
  private featureEnabled(familyId: string, feature: string) {
    return isFeatureEnabled(this.prisma, familyId, feature);
  }

  // Fetch one instance's proof photo, on demand (see slimProof above).
  async proofImage(familyId: string, instanceId: string) {
    const inst = await this.ownedInstance(familyId, instanceId);
    return { image: inst.proofImage ?? null };
  }

  // Kid attaches a photo to an OPEN occurrence of a photo-proof chore, before
  // completing it. Data-URI, capped - same storage approach as avatars.
  async attachProof(familyId: string, userId: string, instanceId: string, image: string) {
    const inst = await this.ownedInstance(familyId, instanceId);
    if (inst.status !== 'OPEN') throw new BadRequestException('This chore is not open');
    if (!this.canAct(inst.chore, inst, userId) && !(inst.chore.assignmentType === 'ANYONE' && !inst.claimedByUserId)) {
      throw new ForbiddenException('Not your chore');
    }
    if (!/^data:image\/(jpeg|png|webp);base64,/.test(image ?? '')) throw new BadRequestException('Bad image');
    if (image.length > 600_000) throw new BadRequestException('Image too large');
    const updated = await this.prisma.choreInstance.update({
      where: { id: instanceId },
      data: { proofImage: image, claimedByUserId: inst.claimedByUserId ?? (inst.chore.assignmentType === 'ANYONE' ? userId : inst.claimedByUserId) },
    });
    this.displayEvents.publish(familyId, { type: 'chores' });
    return { ok: true, id: updated.id };
  }

  async create(familyId: string, createdById: string, dto: CreateChoreDto) {
    await assertFeatureEnabled(this.prisma, familyId, 'chores');
    const actor = await this.assertAdult(createdById);
    const tz = await this.resolveTimezone(dto.locationId);
    const assignmentType = dto.assignmentType === 'ANYONE' ? 'ANYONE' : 'SPECIFIC';
    // A SPECIFIC chore with nobody picked is assigned to no one and claimable
    // by no one - it'd exist in the DB but never match any group in the UI,
    // effectively vanishing with no way to find or edit it again.
    if (assignmentType === 'SPECIFIC' && !dto.assigneeUserIds?.length) {
      throw new BadRequestException('Pick at least one person, or switch to "Open to anyone".');
    }
    const chore = await this.prisma.chore.create({
      data: {
        familyId,
        title: dto.title,
        assignmentType,
        dayOfWeek: dto.dayOfWeek ?? null,
        daysOfWeek: dto.daysOfWeek?.length ? dto.daysOfWeek : undefined,
        daysOfWeekMode: dto.daysOfWeekMode === 'ANY' ? 'ANY' : 'EACH',
        dueTime: dto.dueTime ?? null,
        locationId: dto.locationId,
        tokenValue: dto.tokenValue ?? 0,
        recurrenceRule: dto.recurrenceRule,
        allowLate: dto.allowLate ?? false,
        allowSkip: dto.allowSkip ?? false,
        autoApprove: dto.autoApprove ?? false,
        requireProof: dto.requireProof ?? false,
        firstFinisherBonus: Math.max(0, Math.round(dto.firstFinisherBonus ?? 0)),
        latePenaltyPercent: clampPercent(dto.latePenaltyPercent, 25),
        streakGoal: dto.streakGoal ?? null,
        streakBonusTokens: Math.max(0, dto.streakBonusTokens ?? 0),
        useWheelForBonus: !!dto.useWheelForBonus,
        streakGameType: dto.useWheelForBonus ? sanitizeGameType(dto.streakGameType) : null,
        bonusExcluded: !!dto.bonusExcluded,
        createdById,
        assignees:
          assignmentType === 'SPECIFIC' && dto.assigneeUserIds?.length
            ? { create: dto.assigneeUserIds.map((userId) => ({ userId })) }
            : undefined,
        checklist: dto.checklist?.length
          ? { create: dto.checklist.map((label, i) => ({ label, sort: i })) }
          : undefined,
      },
    });
    await this.prisma.choreInstance.create({
      data: { choreId: chore.id, dueDate: firstDueDate(dto, tz) },
    });
    this.displayEvents.publish(familyId, { type: 'chores' });
    await this.audit.record({
      actorId: createdById,
      actorName: actor.displayName,
      action: 'chore.create',
      targetId: chore.id,
      targetLabel: chore.title,
      detail: describeChoreSettings(dto, assignmentType),
      familyId,
    });
    return this.getChore(familyId, chore.id);
  }

  async getChore(familyId: string, id: string) {
    await this.sweepMissed(familyId);
    const chore = await this.prisma.chore.findFirst({ where: { id, familyId }, include: CHORE_INCLUDE });
    return chore ? slimProof([chore])[0] : chore;
  }

  // Owner/family manager see every chore, unscoped. A plain adult sees the
  // same household scoping a kid does - chores with no location, or one of
  // their own locations, plus (regardless of location) anything actually
  // assigned to them, so a cross-household assignment or an
  // upcoming/missed occurrence they can still act on never disappears.
  // Only kids get the approver field stripped - a plain adult still sees it.
  async list(familyId: string, actingUserId: string) {
    if (!(await this.featureEnabled(familyId, 'chores'))) return [];
    await this.sweepMissed(familyId);
    const chores = await this.prisma.chore.findMany({ where: { familyId }, include: CHORE_INCLUDE });
    const actor = await this.prisma.user.findUnique({ where: { id: actingUserId }, include: { locations: true } });
    if (!actor) return chores;
    const isTopManager = actor.role === 'OWNER' || actor.role === 'FAMILY_MANAGER';
    let result = chores;
    if (!isTopManager) {
      const myLocationIds = new Set(actor.locations.map((l) => l.locationId));
      result = chores.filter(
        (c) => !c.locationId || myLocationIds.has(c.locationId) || c.assignees.some((a) => a.userId === actingUserId),
      );
    }
    const slim = slimProof(result);
    return actor.role === 'KID' ? stripApprover(slim) : slim;
  }

  // Runs whenever anyone loads chores, as a belt-and-suspenders alongside the
  // timer-based sweep below (pollDueDates) - so a family whose app instance
  // somehow missed a poll still self-heals the moment someone opens the page.
  // Self-heal for a chore whose latest occurrence is awaiting approval with no
  // later occurrence behind it - the state every unapproved recurring chore was
  // left in before complete() started spawning the next one at completion time,
  // and what a crash between the two writes would leave. Creating the same
  // follow-up approval would have created is idempotent: the (choreId, dueDate)
  // unique turns an already-present row into a no-op, and catchUpDue always
  // lands on the current first-future occurrence, so a healthy chore is untouched.
  private async healPendingNext(familyId?: string) {
    const pending = await this.prisma.choreInstance.findMany({
      where: { status: 'PENDING', ...(familyId ? { chore: { familyId } } : {}) },
      include: { chore: { include: { assignees: true, location: true } } },
    });
    for (const inst of pending) {
      const tz = inst.chore.location?.timezone || DEFAULT_TIMEZONE;
      const due = catchUpDue(inst.chore.recurrenceRule, inst.dueDate, resolveDaysOfWeek(inst.chore), inst.chore.dueTime, tz, inst.chore.daysOfWeekMode);
      if (!due) continue;
      const later = await this.prisma.choreInstance.findFirst({ where: { choreId: inst.choreId, dueDate: { gte: due } }, select: { id: true } });
      if (later) continue;
      await this.createNextInstance(inst.choreId, due);
      this.displayEvents.publish(inst.chore.familyId, { type: 'chores' });
    }
  }

  private async sweepMissed(familyId: string) {
    const stale = await this.prisma.choreInstance.findMany({
      where: { status: 'OPEN', dueDate: { lt: new Date() }, chore: { familyId, allowLate: false } },
      include: { chore: { include: { assignees: true, location: true } } },
    });
    for (const inst of stale) await this.markMissedAndAdvance(inst);
    await this.healPendingNext(familyId);
  }

  // Any OPEN instance whose due date has fully passed, on a chore that doesn't
  // allow late credit, forfeits its reward (-> MISSED) and - since the next
  // occurrence otherwise only ever gets created on approval - spawns the next
  // one so the schedule doesn't freeze.
  //
  // dueDate is already a precise, zone-correct absolute instant (computed via
  // dueInstant() when it was set), so "dueDate < now" needs no further
  // per-instance zone handling - comparing two absolute instants is
  // zone-agnostic by construction.
  private async markMissedAndAdvance(inst: StaleInstance) {
    // #9 - "away shouldn't cost a streak." A SPECIFIC chore whose EVERY
    // assignee was away/on vacation/at a different household than this chore
    // is scoped to, as of the actual due date (not "right now" - this sweep
    // can run days later, by which point they may be back), gets excused
    // instead of missed: no reward either way, but unlike a real miss the
    // streak carries through untouched, same as a deliberate skip(). If even
    // one assignee genuinely could have done it, this is a real miss - an
    // ANYONE chore has no fixed assignee to excuse, so it's never eligible.
    let excused = false;
    if (inst.chore.assignmentType === 'SPECIFIC' && inst.chore.assignees.length > 0) {
      const present = await Promise.all(
        inst.chore.assignees.map((a) => this.presence.wasPresentForChore(a.userId, inst.chore.locationId, inst.dueDate)),
      );
      excused = !present.some(Boolean);
    }
    // Claim the instance atomically: sweepMissed (every chores list request)
    // and pollDueDates (60s timer) can both load the same stale OPEN row, and
    // both used to run the whole miss handling below - spending two streak
    // freezes (and creating two "next" occurrences) for one missed day. Only
    // the caller that actually flips OPEN -> MISSED/SKIPPED goes on.
    const claimed = await this.prisma.choreInstance.updateMany({
      where: { id: inst.id, status: 'OPEN' },
      data: { status: excused ? 'SKIPPED' : 'MISSED', claimedByUserId: null },
    });
    if (claimed.count === 0) return;
    if (excused) {
      const recipients = inst.claimedByUserId ? [inst.claimedByUserId] : inst.chore.assignees.map((a) => a.userId);
      await Promise.all(
        recipients.map((uid) =>
          this.notifications.create(
            inst.chore.familyId,
            uid,
            'CHORE_EXCUSED',
            `🧳 "${inst.chore.title}" skipped - you were away`,
            { link: '/chores', refId: inst.id },
          ),
        ),
      );
      const tz = inst.chore.location?.timezone || DEFAULT_TIMEZONE;
      const due = catchUpDue(inst.chore.recurrenceRule, inst.dueDate, resolveDaysOfWeek(inst.chore), inst.chore.dueTime, tz, inst.chore.daysOfWeekMode);
      if (due) await this.createNextInstance(inst.choreId, due);
      this.displayEvents.publish(inst.chore.familyId, { type: 'chores' });
      return;
    }
    // (The claim above also cleared claimedByUserId - for an ANYONE chore,
    // missing it shouldn't leave it stuck looking claimed by someone who
    // didn't do it; the notify-the-claimant logic just below still reads the
    // pre-update `inst` in memory, so this doesn't affect who gets told.)
    //
    // `inst.chore` is a snapshot from before this sweep started - an earlier
    // instance in the same sweep may already have spent this chore's freeze or
    // reset its streak - so the freeze decisions use the chore's live values.
    const live = await this.prisma.chore.findUnique({ where: { id: inst.choreId }, select: { currentStreak: true } });
    if ((live?.currentStreak ?? 0) !== 0) {
      // A banked streak freeze absorbs the miss: the occurrence still counts
      // as missed (no reward), but the streak survives. Two banks, checked in
      // order: this chore's own (earned automatically at streak milestones),
      // then - for a single-assignee chore only - that person's personal
      // bank (manually granted, awarded, or won; see StreakFreezeService). A
      // multi-assignee chore has no one obvious person to charge a personal
      // freeze to, so it skips straight to resetting if its own bank is dry.
      const freezeOn = await this.featureEnabled(inst.chore.familyId, 'streakFreeze');
      // Spend the chore's own freeze with a conditional decrement so the bank
      // can never go below zero, whatever else is running.
      const spentOwn =
        freezeOn &&
        (await this.prisma.chore.updateMany({ where: { id: inst.choreId, streakFreezes: { gt: 0 } }, data: { streakFreezes: { decrement: 1 } } })).count === 1;
      if (spentOwn) {
        const left = (await this.prisma.chore.findUnique({ where: { id: inst.choreId }, select: { streakFreezes: true } }))?.streakFreezes ?? 0;
        const protectees = inst.chore.assignees.map((a) => a.userId);
        await Promise.all(
          protectees.map((uid) =>
            this.notifications.create(
              inst.chore.familyId,
              uid,
              'STREAK_BONUS',
              `🧊 Streak freeze used on "${inst.chore.title}" - streak safe (${left} left).`,
              { link: '/chores', refId: inst.id },
            ),
          ),
        );
      } else if (freezeOn && inst.chore.assignees.length === 1) {
        const assigneeId = inst.chore.assignees[0].userId;
        const { consumed, remaining } = await this.streakFreeze.consumeOne(assigneeId, {
          reason: `Streak freeze used on "${inst.chore.title}"`,
          refId: inst.id,
        });
        if (consumed) {
          await this.notifications.create(
            inst.chore.familyId,
            assigneeId,
            'STREAK_BONUS',
            `🧊 Streak freeze used on "${inst.chore.title}" - streak safe (${remaining} left in your bank).`,
            { link: '/chores', refId: inst.id },
          );
        } else {
          await this.prisma.chore.update({ where: { id: inst.choreId }, data: { currentStreak: 0 } });
        }
      } else {
        await this.prisma.chore.update({ where: { id: inst.choreId }, data: { currentStreak: 0 } });
      }
    }
    const recipients = inst.claimedByUserId ? [inst.claimedByUserId] : inst.chore.assignees.map((a) => a.userId);
    await Promise.all(
      recipients.map((uid) =>
        this.notifications.create(inst.chore.familyId, uid, 'CHORE_MISSED', `Missed: "${inst.chore.title}"`, { link: '/chores', refId: inst.id }),
      ),
    );
    const tz = inst.chore.location?.timezone || DEFAULT_TIMEZONE;
    const due = catchUpDue(inst.chore.recurrenceRule, inst.dueDate, resolveDaysOfWeek(inst.chore), inst.chore.dueTime, tz, inst.chore.daysOfWeekMode);
    if (due) await this.createNextInstance(inst.choreId, due);
    this.displayEvents.publish(inst.chore.familyId, { type: 'chores' });
  }

  // Warning thresholds (minutes before due) - 2h, then hourly, then 30/15min,
  // then CHORE_MISSED (see markMissedAndAdvance) tells them they blew it.
  private static readonly DUE_SOON_THRESHOLDS = [120, 60, 30, 15];

  private dueSoonLabel(minutes: number): string {
    return minutes >= 60 ? `${minutes / 60} hour${minutes === 60 ? '' : 's'}` : `${minutes} minutes`;
  }

  // Runs on a timer (no dependency on anyone having the app open) so both the
  // missed-sweep and the due-soon warnings fire on time. See sweepMissed for
  // why the same missed-handling also runs opportunistically per-request.
  @Interval(60_000)
  async pollDueDates() {
    const now = new Date();
    const overdue = await this.prisma.choreInstance.findMany({
      where: { status: 'OPEN', dueDate: { lt: now }, chore: { allowLate: false } },
      include: { chore: { include: { assignees: true, location: true } } },
    });
    for (const inst of overdue) await this.markMissedAndAdvance(inst);
    await this.healPendingNext();

    const horizon = new Date(now.getTime() + ChoresService.DUE_SOON_THRESHOLDS[0] * 60_000);
    const dueSoon = await this.prisma.choreInstance.findMany({
      where: { status: 'OPEN', dueDate: { gte: now, lte: horizon } },
      include: { chore: { include: { assignees: true } } },
    });
    for (const inst of dueSoon) {
      const minutesLeft = (inst.dueDate.getTime() - now.getTime()) / 60_000;
      const candidates = ChoresService.DUE_SOON_THRESHOLDS.filter(
        (t) => minutesLeft <= t && (inst.warnedThreshold == null || t < inst.warnedThreshold),
      );
      if (!candidates.length) continue;
      const threshold = Math.min(...candidates);
      await this.prisma.choreInstance.update({ where: { id: inst.id }, data: { warnedThreshold: threshold } });
      const recipients = inst.claimedByUserId ? [inst.claimedByUserId] : inst.chore.assignees.map((a) => a.userId);
      await Promise.all(
        recipients.map((uid) =>
          this.notifications.create(
            inst.chore.familyId,
            uid,
            'CHORE_DUE_SOON',
            `"${inst.chore.title}" is due in ${this.dueSoonLabel(threshold)}`,
            { link: '/chores', refId: inst.id },
          ),
        ),
      );
    }
  }

  async update(familyId: string, userId: string, id: string, dto: UpdateChoreDto) {
    const actor = await this.assertAdult(userId);
    const before = await this.ownedChore(familyId, id);
    const assignmentType =
      dto.assignmentType === 'ANYONE' ? 'ANYONE' : dto.assignmentType === 'SPECIFIC' ? 'SPECIFIC' : undefined;
    // Same rule as create(): a SPECIFIC chore can't end up with nobody
    // assigned - check the effective state after this edit, not just what
    // this particular request happened to touch.
    const effectiveAssigneeCount = dto.assigneeUserIds !== undefined ? dto.assigneeUserIds.length : before.assignees.length;
    if ((assignmentType ?? before.assignmentType) === 'SPECIFIC' && effectiveAssigneeCount === 0) {
      throw new BadRequestException('Pick at least one person, or switch to "Open to anyone".');
    }

    const updateData: Prisma.ChoreUncheckedUpdateInput = {
      ...(dto.title !== undefined && { title: dto.title }),
        ...(assignmentType && { assignmentType }),
        ...(dto.dayOfWeek !== undefined && { dayOfWeek: dto.dayOfWeek }),
        ...(dto.daysOfWeek !== undefined && { daysOfWeek: dto.daysOfWeek?.length ? dto.daysOfWeek : Prisma.JsonNull }),
        ...(dto.daysOfWeekMode !== undefined && { daysOfWeekMode: dto.daysOfWeekMode === 'ANY' ? 'ANY' : 'EACH' }),
        ...(dto.dueTime !== undefined && { dueTime: dto.dueTime }),
        ...(dto.locationId !== undefined && { locationId: dto.locationId }),
        ...(dto.tokenValue !== undefined && { tokenValue: dto.tokenValue }),
        ...(dto.recurrenceRule !== undefined && { recurrenceRule: dto.recurrenceRule }),
        ...(dto.allowLate !== undefined && { allowLate: dto.allowLate }),
        ...(dto.allowSkip !== undefined && { allowSkip: dto.allowSkip }),
        ...(dto.autoApprove !== undefined && { autoApprove: dto.autoApprove }),
        ...(dto.requireProof !== undefined && { requireProof: dto.requireProof }),
        ...(dto.firstFinisherBonus !== undefined && { firstFinisherBonus: Math.max(0, Math.round(dto.firstFinisherBonus)) }),
        ...(dto.latePenaltyPercent !== undefined && { latePenaltyPercent: clampPercent(dto.latePenaltyPercent, 25) }),
        ...(dto.streakGoal !== undefined && { streakGoal: dto.streakGoal }),
        ...(dto.streakBonusTokens !== undefined && { streakBonusTokens: Math.max(0, dto.streakBonusTokens) }),
        ...(dto.useWheelForBonus !== undefined && { useWheelForBonus: !!dto.useWheelForBonus }),
        ...((dto.streakGameType !== undefined || dto.useWheelForBonus === false) && {
          streakGameType: dto.useWheelForBonus === false ? null : sanitizeGameType(dto.streakGameType),
        }),
        ...(dto.bonusExcluded !== undefined && { bonusExcluded: !!dto.bonusExcluded }),
    };
    await this.prisma.chore.update({ where: { id }, data: updateData });

    if (dto.assigneeUserIds) {
      await this.prisma.choreAssignee.deleteMany({ where: { choreId: id } });
      const type = assignmentType ?? (await this.prisma.chore.findUnique({ where: { id } }))?.assignmentType;
      if (type === 'SPECIFIC' && dto.assigneeUserIds.length) {
        await this.prisma.choreAssignee.createMany({
          data: dto.assigneeUserIds.map((userId2) => ({ choreId: id, userId: userId2 })),
        });
      }
    }

    if (dto.checklist) {
      await this.prisma.choreChecklist.deleteMany({ where: { choreId: id } });
      if (dto.checklist.length) {
        await this.prisma.choreChecklist.createMany({
          data: dto.checklist.map((label, i) => ({ choreId: id, label, sort: i })),
        });
      }
    }

    // nextDue() just adds a fixed interval to the previous instance's dueDate -
    // it never re-derives from dayOfWeek. So without this, changing "which day"
    // a chore falls on only updates the label; the actual still-open occurrence
    // (and everything generated after it) keeps running on the old schedule.
    // Only re-anchor when the day/rule actually changed (not just resent
    // unchanged by the edit form), and only touch an instance nobody has acted
    // on yet - never PENDING/APPROVED - so a manual "Enable again" grace
    // instance isn't silently snapped back by an unrelated edit.
    const dayChanged = dto.dayOfWeek !== undefined && dto.dayOfWeek !== before.dayOfWeek;
    const daysChanged = dto.daysOfWeek !== undefined && JSON.stringify(dto.daysOfWeek ?? []) !== JSON.stringify(resolveDaysOfWeek(before));
    const ruleChanged = dto.recurrenceRule !== undefined && dto.recurrenceRule !== before.recurrenceRule;
    const dueTimeChanged = dto.dueTime !== undefined && dto.dueTime !== before.dueTime;
    const modeChanged = dto.daysOfWeekMode !== undefined && dto.daysOfWeekMode !== before.daysOfWeekMode;
    if (dayChanged || daysChanged || ruleChanged || dueTimeChanged || modeChanged) {
      const fresh = await this.prisma.chore.findUniqueOrThrow({ where: { id } });
      const openInst = await this.prisma.choreInstance.findFirst({
        where: { choreId: id, status: 'OPEN' },
        orderBy: { dueDate: 'desc' },
      });
      if (openInst) {
        const tz = await this.resolveTimezone(fresh.locationId);
        const daysOfWeek = resolveDaysOfWeek(fresh);
        const asFirstDue = () =>
          firstDueDate(
            { daysOfWeek, dueTime: fresh.dueTime, recurrenceRule: fresh.recurrenceRule ?? undefined, daysOfWeekMode: fresh.daysOfWeekMode },
            tz,
          );
        // Anchor from the LAST INSTANCE THAT ACTUALLY HAPPENED (completed/
        // missed/skipped), not from today - firstDueDate() is "brand new
        // chore, starting now" semantics: for BIWEEKLY/MONTHLY it collapses
        // the whole interval down to "nearest matching day from today",
        // which yanks a still-open occurrence that's genuinely not due for
        // another week+ into being claimable immediately, just because an
        // unrelated field on the chore (even just dueTime) was edited.
        // catchUpDue() re-applies the (possibly just-changed) rule/days/mode
        // one interval past that real anchor, guaranteed to land in the
        // future - exactly what approve()/markMissedAndAdvance() already do
        // when spawning a next occurrence. Only a chore that has NEVER
        // actually run (this is its first-ever occurrence, still open) has
        // no such anchor to work from - that one case still legitimately
        // wants "starting now" semantics.
        const prev = await this.prisma.choreInstance.findFirst({
          where: { choreId: id, status: { not: 'OPEN' } },
          orderBy: { dueDate: 'desc' },
        });
        const newDue = prev
          ? catchUpDue(fresh.recurrenceRule, prev.dueDate, daysOfWeek, fresh.dueTime, tz, fresh.daysOfWeekMode) ?? asFirstDue()
          : asFirstDue();
        await this.prisma.choreInstance.update({ where: { id: openInst.id }, data: { dueDate: newDue } });
      }
    }

    this.displayEvents.publish(familyId, { type: 'chores' });
    const diff = diffChoreFields(before, dto, assignmentType);
    if (diff.length) {
      await this.audit.record({
        actorId: userId,
        actorName: actor.displayName,
        action: 'chore.update',
        targetId: id,
        targetLabel: dto.title ?? before.title,
        detail: diff.join('; '),
        familyId,
      });
    }
    return this.getChore(familyId, id);
  }

  async remove(familyId: string, userId: string, id: string) {
    const actor = await this.assertAdult(userId);
    const chore = await this.ownedChore(familyId, id);
    // Occurrences cascade with the chore; their notifications don't (refId is
    // not a real FK), so collect the ids first and clear them after.
    const instances = await this.prisma.choreInstance.findMany({ where: { choreId: id }, select: { id: true } });
    await this.prisma.chore.delete({ where: { id } });
    await this.notifications.removeByRef([id, ...instances.map((i) => i.id)]);
    this.displayEvents.publish(familyId, { type: 'chores' });
    // targetLabel carries the title since the chore itself is gone by the
    // time anyone reads this back - there's nothing left to look up.
    await this.audit.record({
      actorId: userId,
      actorName: actor.displayName,
      action: 'chore.delete',
      targetId: id,
      targetLabel: chore.title,
      detail: describeChoreSettings(chore, chore.assignmentType),
      familyId,
    });
    return { ok: true };
  }

  // Owner/family manager only - everyone else can edit a chore but not
  // review its change history, per Casey's call. listForTarget() itself
  // filters by familyId (not just targetId), so this stays correctly scoped
  // even for a chore that's since been deleted and has no row left to check.
  async auditTrail(familyId: string, userId: string, choreId: string) {
    const actor = await this.user(userId);
    if (actor?.role !== 'OWNER' && actor?.role !== 'FAMILY_MANAGER') {
      throw new ForbiddenException('Owners and family managers only');
    }
    return this.audit.listForTarget(choreId, familyId);
  }

  // Deleted chores worth still being able to pull history for - the chore
  // row and its own history are gone, but "chore.delete" audit rows aren't
  // (AuditLog has no FK to Chore, on purpose - it has to survive exactly
  // this). One entry per deleted chore, most recently deleted first; ids
  // are cuids and never reused, so a "chore.delete" row for an id always
  // means that id is gone for good, no need to re-check against the live
  // table. Same owner/family-manager gate as auditTrail() itself, since
  // this is the picker auditTrail() needs to reach a deleted chore's id.
  async deletedChores(familyId: string, userId: string) {
    const actor = await this.user(userId);
    if (actor?.role !== 'OWNER' && actor?.role !== 'FAMILY_MANAGER') {
      throw new ForbiddenException('Owners and family managers only');
    }
    const deletes = await this.audit.listByAction(familyId, 'chore.delete');
    const seen = new Set<string>();
    const out: { id: string; title: string; deletedAt: Date }[] = [];
    for (const d of deletes) {
      if (!d.targetId || seen.has(d.targetId)) continue;
      seen.add(d.targetId);
      out.push({ id: d.targetId, title: d.targetLabel ?? 'Untitled chore', deletedAt: d.createdAt });
    }
    return out;
  }

  // Whether a user may act on (complete/check) an instance.
  private canAct(chore: { assignmentType: string; assignees: { userId: string }[] }, inst: { claimedByUserId: string | null }, userId: string) {
    if (chore.assignmentType === 'ANYONE') return inst.claimedByUserId === userId;
    return chore.assignees.some((a) => a.userId === userId);
  }

  // Claim an open ("anyone") chore occurrence.
  async claim(familyId: string, userId: string, instanceId: string) {
    await assertFeatureEnabled(this.prisma, familyId, 'chores');
    const inst = await this.ownedInstance(familyId, instanceId);
    await this.presence.assertCanActOnChore(userId, inst.chore.locationId);
    if (inst.chore.assignmentType !== 'ANYONE') throw new BadRequestException('This chore is not open to claim');
    if (inst.claimedByUserId && inst.claimedByUserId !== userId) {
      throw new BadRequestException('Already claimed by someone else');
    }
    const updated = await this.prisma.choreInstance.update({ where: { id: instanceId }, data: { claimedByUserId: userId } });
    this.displayEvents.publish(familyId, { type: 'chores' });
    return updated;
  }

  // Self-service release of your OWN claim on an "anyone" chore - for
  // second-guessing, or letting a sibling take it after all. Kid-usable
  // (unlike setClaim below, which is the adult override for reassigning
  // someone else's claim). Scoped to OPEN only: once it's submitted for
  // approval there's nothing left to back out of, and an adult still has
  // setClaim/assign for that broader case.
  async unclaim(familyId: string, userId: string, instanceId: string) {
    const inst = await this.ownedInstance(familyId, instanceId);
    if (inst.chore.assignmentType !== 'ANYONE') throw new BadRequestException('This chore is not open to claim');
    if (inst.claimedByUserId !== userId) throw new ForbiddenException("This isn't your claim to release");
    if (inst.status !== 'OPEN') throw new BadRequestException('Already submitted - an adult can reassign it if needed');
    const updated = await this.prisma.choreInstance.update({ where: { id: instanceId }, data: { claimedByUserId: null } });
    this.displayEvents.publish(familyId, { type: 'chores' });
    return updated;
  }

  // Adult assigns (or clears, userId=null) who a claimed occurrence belongs to.
  async setClaim(familyId: string, actorId: string, instanceId: string, userId: string | null) {
    await this.assertAdult(actorId);
    await this.ownedInstance(familyId, instanceId);
    if (userId && !(await this.prisma.user.findFirst({ where: { id: userId, familyId }, select: { id: true } }))) {
      throw new NotFoundException('Member not found');
    }
    const updated = await this.prisma.choreInstance.update({
      where: { id: instanceId },
      data: { claimedByUserId: userId },
    });
    this.displayEvents.publish(familyId, { type: 'chores' });
    return updated;
  }

  async checkItem(familyId: string, userId: string, instanceId: string, checklistId: string, checked: boolean) {
    const inst = await this.ownedInstance(familyId, instanceId);
    if (!this.canAct(inst.chore, inst, userId)) throw new ForbiddenException('Not your chore');
    if (checked) {
      await this.prisma.choreItemCheck.upsert({
        where: { choreInstanceId_checklistId: { choreInstanceId: instanceId, checklistId } },
        update: {},
        create: { choreInstanceId: instanceId, checklistId },
      });
    } else {
      await this.prisma.choreItemCheck.deleteMany({ where: { choreInstanceId: instanceId, checklistId } });
    }
    this.displayEvents.publish(familyId, { type: 'chores' });
    return { ok: true };
  }

  // Mark done. Only the assignee/claimer can. Can't complete a future occurrence
  // (enforces once-per-period). Adults completing their own chore self-approve.
  async complete(familyId: string, userId: string, instanceId: string) {
    await assertFeatureEnabled(this.prisma, familyId, 'chores');
    const inst = await this.ownedInstance(familyId, instanceId);
    await this.presence.assertCanActOnChore(userId, inst.chore.locationId);
    if (inst.status !== 'OPEN') throw new BadRequestException('This chore is not open');

    // Auto-claim an ANYONE chore for the person completing it.
    if (inst.chore.assignmentType === 'ANYONE' && !inst.claimedByUserId) {
      await this.prisma.choreInstance.update({ where: { id: instanceId }, data: { claimedByUserId: userId } });
      inst.claimedByUserId = userId;
    }
    if (!this.canAct(inst.chore, inst, userId)) throw new ForbiddenException('Not your chore');

    const tz = inst.chore.location?.timezone || DEFAULT_TIMEZONE;
    // ANY mode ("Mon OR Tue OR Wed"): completable any day from the window's
    // FIRST selected day through its dueDate (the window's LAST day) - not
    // just on the due date itself. EACH mode/single-day chores are
    // unaffected: windowStartKey hands back the due date unchanged, so this
    // reduces to the exact same "not before its own due day" check as before.
    const windowStart = windowStartKey(dateKeyInZone(inst.dueDate, tz), resolveDaysOfWeek(inst.chore), inst.chore.daysOfWeekMode);
    if (startOfDayInZone(windowStart, tz) > new Date()) {
      throw new BadRequestException('Not available yet - this occurrence is scheduled for later.');
    }
    // Belt-and-suspenders: the periodic sweep (see sweepMissed) normally flips a
    // stale instance to MISSED before this is ever reachable from the UI, but
    // don't rely on that having already run. dueDate is now the precise deadline
    // instant (end-of-day or an explicit dueTime), so a direct comparison suffices.
    if (!inst.chore.allowLate && inst.dueDate < new Date()) {
      throw new BadRequestException('This chore was missed and can no longer be completed.');
    }

    const required = inst.chore.checklist.filter((c) => c.required).map((c) => c.id);
    const done = new Set(inst.checks.map((c) => c.checklistId));
    if (required.some((r) => !done.has(r))) {
      throw new BadRequestException('Complete all required checklist items first');
    }

    const actor = await this.user(userId);
    // Photo-proof chores need a picture attached before a kid can finish
    // (adults are trusted). Only enforced while the family feature is on, so
    // turning photoProof off never strands existing chores.
    if (
      inst.chore.requireProof &&
      !inst.proofImage &&
      !this.isAdult(actor?.role) &&
      (await this.featureEnabled(inst.chore.familyId, 'photoProof'))
    ) {
      throw new BadRequestException('Add a photo first - this one needs proof.');
    }
    // Adults don't need approval for their own chores; neither does anyone
    // on a trust chore (autoApprove) like brushing teeth.
    if (this.isAdult(actor?.role) || inst.chore.autoApprove) {
      return this.finalizeApproval(inst.id, userId, userId);
    }
    const updated = await this.prisma.choreInstance.update({
      where: { id: instanceId },
      data: { status: 'PENDING', completedAt: new Date(), claimedByUserId: inst.claimedByUserId ?? userId },
    });
    // The next occurrence is created NOW, not only when an adult approves.
    // It used to wait for approval, so a daily chore finished on Monday but
    // not approved until Tuesday (or later) had no Tuesday row at all: the
    // chore vanished from the kid's list and the schedule stalled behind the
    // approval queue. skip() already spawns at the same point. approve() still
    // calls createNextInstance, which no-ops on the (choreId, dueDate) unique.
    const nextDue = catchUpDue(inst.chore.recurrenceRule, inst.dueDate, resolveDaysOfWeek(inst.chore), inst.chore.dueTime, tz, inst.chore.daysOfWeekMode);
    if (nextDue) await this.createNextInstance(inst.choreId, nextDue);
    await this.notifications.notifyAdults(
      inst.chore.familyId,
      'CHORE_PENDING',
      `${actor?.displayName ?? 'Someone'} finished "${inst.chore.title}" - needs approval`,
      { link: `/chores?instanceId=${inst.id}`, refId: inst.id, subjectUserId: userId },
    );
    this.displayEvents.publish(familyId, { type: 'chores' });
    return updated;
  }

  // Assignee (or the claimer, for an ANYONE chore) deliberately skips this
  // occurrence instead of doing it - for a chore that's genuinely optional
  // some days (chore.allowSkip), e.g. homework that isn't assigned every
  // night. No approval step, no checklist requirement (skip is an
  // alternative to completing, not a shortcut through it), no token, and
  // the streak carries through untouched - a skip isn't a failure the way
  // a miss is, so it neither continues nor breaks it.
  async skip(familyId: string, userId: string, instanceId: string) {
    const inst = await this.ownedInstance(familyId, instanceId);
    await this.presence.assertCanActOnChore(userId, inst.chore.locationId);
    if (!inst.chore.allowSkip) throw new BadRequestException('Skipping is not allowed for this chore');
    if (inst.status !== 'OPEN') throw new BadRequestException('This chore is not open');

    // Auto-claim an ANYONE chore for the person skipping it - same as complete().
    if (inst.chore.assignmentType === 'ANYONE' && !inst.claimedByUserId) {
      await this.prisma.choreInstance.update({ where: { id: instanceId }, data: { claimedByUserId: userId } });
      inst.claimedByUserId = userId;
    }
    if (!this.canAct(inst.chore, inst, userId)) throw new ForbiddenException('Not your chore');

    const updated = await this.prisma.choreInstance.update({
      where: { id: instanceId },
      data: { status: 'SKIPPED', completedAt: new Date(), claimedByUserId: inst.claimedByUserId ?? userId },
    });

    const tz = inst.chore.location?.timezone || DEFAULT_TIMEZONE;
    const due = catchUpDue(inst.chore.recurrenceRule, inst.dueDate, resolveDaysOfWeek(inst.chore), inst.chore.dueTime, tz, inst.chore.daysOfWeekMode);
    if (due) await this.createNextInstance(inst.choreId, due);
    this.displayEvents.publish(familyId, { type: 'chores' });
    return updated;
  }

  async approve(familyId: string, approverId: string, instanceId: string) {
    await this.assertAdult(approverId);
    const inst = await this.ownedInstance(familyId, instanceId);
    return this.finalizeApproval(inst.id, approverId, inst.claimedByUserId ?? undefined);
  }

  // How far back an adult can mark a forgotten chore done. Long enough to cover a
  // weekend away or a week of forgetting, short enough that this stays a
  // "they forgot" tool rather than a way to rewrite last month.
  private static readonly BACKFILL_DAYS = 14;

  // An adult marks a chore the kid forgot to tap as done, after the fact. Works
  // on an occurrence that was MISSED (or, for a late-allowed chore, is still
  // OPEN past its deadline). It is counted as done ON TIME: full reward, and the
  // streak counts it, because the point is that the work happened and only the
  // tapping was forgotten. Everything else goes through finalizeApproval, the
  // same path a normal approval takes, so tokens, streak bonuses, notifications
  // and the (choreId, dueDate)-unique next occurrence behave identically and the
  // reward is written once. The ledger line and the kid's notification say an
  // adult did it, and the audit log records who.
  async backfill(familyId: string, adultId: string, instanceId: string, forUserId?: string) {
    const adult = await this.assertAdult(adultId);
    await assertFeatureEnabled(this.prisma, familyId, 'chores');
    const inst = await this.ownedInstance(familyId, instanceId);
    const now = new Date();
    const pastOpen = inst.status === 'OPEN' && inst.dueDate < now;
    if (inst.status !== 'MISSED' && !pastOpen) {
      throw new BadRequestException('Only a missed chore can be marked done after the fact.');
    }
    if (now.getTime() - inst.dueDate.getTime() > ChoresService.BACKFILL_DAYS * 86_400_000) {
      throw new BadRequestException(`That one is more than ${ChoresService.BACKFILL_DAYS} days old.`);
    }

    // Who did it. A one-person chore needs no answer; otherwise the adult picks.
    // The person must be someone this chore actually belongs to.
    let recipientId = forUserId ?? null;
    if (!recipientId) {
      if (inst.claimedByUserId) recipientId = inst.claimedByUserId;
      else if (inst.chore.assignmentType === 'SPECIFIC' && inst.chore.assignees.length === 1) recipientId = inst.chore.assignees[0].userId;
    }
    if (!recipientId) throw new BadRequestException('Pick who did this one.');
    if (inst.chore.assignmentType === 'SPECIFIC' && !inst.chore.assignees.some((a) => a.userId === recipientId)) {
      throw new BadRequestException('That person is not assigned to this chore.');
    }
    const recipient = await this.prisma.user.findFirst({ where: { id: recipientId, familyId }, select: { id: true, displayName: true } });
    if (!recipient) throw new BadRequestException('That person is not in this family.');

    // Claim atomically (two adults tapping at once must not pay twice). The row
    // goes through PENDING so finalizeApproval sees an ordinary completed chore;
    // completedAt = the deadline marks it on time (daysLate 0).
    const claimed = await this.prisma.choreInstance.updateMany({
      where: { id: instanceId, status: pastOpen ? 'OPEN' : 'MISSED' },
      data: { status: 'PENDING', completedAt: inst.dueDate, claimedByUserId: recipient.id },
    });
    if (claimed.count === 0) throw new BadRequestException('Someone else just changed this chore.');
    const result = await this.finalizeApproval(instanceId, adultId, recipient.id, { backfillBy: adult.displayName });
    await this.audit.record({
      actorId: adultId,
      actorName: adult.displayName,
      action: 'chore.backfill',
      targetId: inst.choreId,
      targetLabel: inst.chore.title,
      detail: `Marked done for ${recipient.displayName} after the fact (was ${inst.status}, due ${inst.dueDate.toISOString().slice(0, 10)})`,
      familyId,
    });
    return result;
  }

  // Shared approval path: mark approved, award tokens to whoever did it, spawn next.
  private async finalizeApproval(instanceId: string, approverId: string, recipientUserId?: string, opts?: { backfillBy?: string }) {
    const inst = await this.prisma.choreInstance.findUniqueOrThrow({
      where: { id: instanceId },
      include: { chore: { include: { location: true } } },
    });
    // Idempotency guard: two surfaces both showing this instance as pending
    // (the chores page and the hourglass indicator, say) can both fire an
    // approve - without this, the second one re-ran EVERY side effect below
    // (token ledger, streak bonus, wheel queue, notifications) a second
    // time, doubling the reward for one approval. Same "already done, just
    // return it" pattern reward-games.service.ts's spin() already uses.
    if (inst.status === 'APPROVED') return inst;
    const updated = await this.prisma.choreInstance.update({
      where: { id: instanceId },
      data: {
        status: 'APPROVED',
        approvedBy: approverId,
        completedAt: inst.completedAt ?? new Date(),
        claimedByUserId: inst.claimedByUserId ?? recipientUserId ?? null,
      },
    });
    const recipient = inst.claimedByUserId ?? recipientUserId;
    // The chore still completes/approves/streaks normally either way - this
    // only gates whether either ledger entry below actually gets written.
    const recipientTokensDisabled =
      (recipient
        ? !!(await this.prisma.user.findUnique({ where: { id: recipient }, select: { tokensDisabled: true } }))?.tokensDisabled
        : false) || !(await this.featureEnabled(inst.chore.familyId, 'tokens'));
    const completedAt = inst.completedAt ?? new Date();
    const daysLate = Math.max(0, Math.floor((completedAt.getTime() - inst.dueDate.getTime()) / 86_400_000));
    if (recipient && !recipientTokensDisabled && inst.chore.tokenValue > 0) {
      const penaltyPct = Math.min(100, daysLate * inst.chore.latePenaltyPercent);
      const awarded = Math.floor(inst.chore.tokenValue * (1 - penaltyPct / 100));
      const byNote = opts?.backfillBy ? ` (marked done by ${opts.backfillBy})` : '';
      if (awarded > 0) {
        await this.prisma.tokenLedger.create({
          data: {
            userId: recipient,
            delta: awarded,
            reason:
              daysLate > 0
                ? `Chore approved: ${inst.chore.title} (${daysLate}d late, ${100 - penaltyPct}% reward)${byNote}`
                : `Chore approved: ${inst.chore.title}${byNote}`,
            type: 'CHORE',
            refId: inst.id,
            createdById: approverId,
          },
        });
      }
    }

    // Streak: on-time keeps it going (and can trigger a bonus); late - even
    // when allowed - breaks it, since the point is consistency. Surfaced back
    // to the approver's own client so it can play the distinct "streak
    // milestone" sound (celebrate.ts) instead of the plain "chore approved"
    // one - sound playback is always client-side, tied to whoever tapped
    // Approve, never pushed to the recipient's device.
    let milestoneHit = false;
    if (recipient) {
      if (daysLate === 0) {
        const currentStreak = inst.chore.currentStreak + 1;
        const bestStreak = Math.max(inst.chore.bestStreak, currentStreak);
        await this.prisma.chore.update({ where: { id: inst.chore.id }, data: { currentStreak, bestStreak } });
        const milestone = !!inst.chore.streakGoal && currentStreak % inst.chore.streakGoal === 0;
        milestoneHit = milestone;
        // Wheel and flat bonus are mutually exclusive PER CHORE, not additive
        // and not a blanket family-wide override: a chore only spins the
        // wheel if it opted into useWheelForBonus itself, on top of the
        // family's bonusWheel feature also being on. Every other chore keeps
        // its plain streakBonusTokens exactly as configured, regardless of
        // whether bonusWheel is enabled for the family at all.
        const wheelActive =
          milestone &&
          inst.chore.useWheelForBonus &&
          !recipientTokensDisabled &&
          (await this.featureEnabled(inst.chore.familyId, 'bonusWheel'));
        if (milestone && !wheelActive && !recipientTokensDisabled && inst.chore.streakBonusTokens > 0) {
          await this.prisma.tokenLedger.create({
            data: {
              userId: recipient,
              delta: inst.chore.streakBonusTokens,
              reason: `Streak bonus: ${inst.chore.title} (${currentStreak} in a row)`,
              type: 'STREAK_BONUS',
              refId: inst.id,
              createdById: approverId,
            },
          });
          await this.notifications.create(
            inst.chore.familyId,
            recipient,
            'STREAK_BONUS',
            `${currentStreak} in a row on "${inst.chore.title}"! Bonus tokens awarded.`,
            { link: '/chores' },
          );
        }
        if (milestone) {
          // Bonus wheel: QUEUED for whoever did the chore, not rolled here.
          // An adult approving it shouldn't be the one who spins the kid's
          // wheel, and the amount stays unknown until the wheel stops.
          if (wheelActive) {
            // Range is a real Family-level field (token rescale, PLANNING.md
            // §17, multiplies it); the game itself is per-chore
            // (Chore.streakGameType, null = random each time).
            const wheelRange = await this.prisma.family.findUnique({
              where: { id: inst.chore.familyId },
              select: { streakWheelMin: true, streakWheelMax: true },
            });
            await this.rewardGames.create(
              inst.chore.familyId,
              recipient,
              wheelRange?.streakWheelMin ?? 1,
              wheelRange?.streakWheelMax ?? 5,
              `Bonus wheel: ${inst.chore.title} (${currentStreak} in a row)`,
              inst.id,
              (inst.chore.streakGameType as GameType | null) ?? undefined,
            );
            await this.notifications.create(
              inst.chore.familyId,
              recipient,
              'STREAK_BONUS',
              `🎁 You earned a bonus reward on "${inst.chore.title}" - go play it!`,
              { link: '/chores' },
            );
          }
          // Streak freeze: bank one per milestone (max 3) - spent
          // automatically by markMissedAndAdvance instead of breaking the
          // streak on a future miss.
          if (inst.chore.streakFreezes < 3 && (await this.featureEnabled(inst.chore.familyId, 'streakFreeze'))) {
            await this.prisma.chore.update({
              where: { id: inst.chore.id },
              data: { streakFreezes: { increment: 1 } },
            });
            await this.notifications.create(
              inst.chore.familyId,
              recipient,
              'STREAK_BONUS',
              `🧊 Streak freeze earned on "${inst.chore.title}" - one miss won't break the streak.`,
              { link: '/chores' },
            );
          }
        }
      } else if (inst.chore.currentStreak !== 0) {
        await this.prisma.chore.update({ where: { id: inst.chore.id }, data: { currentStreak: 0 } });
      }
    }

    // Chore race: first (only) finisher of an open-to-anyone chore gets the
    // configured extra on top of the normal reward.
    if (
      recipient &&
      !recipientTokensDisabled &&
      inst.chore.assignmentType === 'ANYONE' &&
      inst.chore.firstFinisherBonus > 0
    ) {
      await this.prisma.tokenLedger.create({
        data: {
          userId: recipient,
          delta: inst.chore.firstFinisherBonus,
          reason: `First finisher: ${inst.chore.title}`,
          type: 'CHORE',
          refId: inst.id,
          createdById: approverId,
        },
      });
    }

    if (recipient && approverId !== recipient) {
      await this.notifications.create(
        inst.chore.familyId,
        recipient,
        'CHORE_APPROVED',
        opts?.backfillBy ? `${opts.backfillBy} marked "${inst.chore.title}" done for you` : `"${inst.chore.title}" was approved`,
        { link: '/chores' },
      );
    }

    const due = catchUpDue(
      inst.chore.recurrenceRule,
      inst.dueDate,
      resolveDaysOfWeek(inst.chore),
      inst.chore.dueTime,
      inst.chore.location?.timezone || DEFAULT_TIMEZONE,
      inst.chore.daysOfWeekMode,
    );
    if (due) await this.createNextInstance(inst.chore.id, due);
    this.displayEvents.publish(inst.chore.familyId, { type: 'chores' });
    return { ...updated, milestoneHit };
  }

  // ---------------- Bonus (adult discretion, family-wide toggle, off by default) ----------------

  private async ensureBonusSettings(familyId: string, actorId: string) {
    const existing = await this.prisma.choreBonusSettings.findUnique({ where: { familyId } });
    if (existing) return existing;
    return this.prisma.choreBonusSettings.create({ data: { familyId, updatedById: actorId } });
  }

  async getBonusSettings(familyId: string, actorId: string) {
    await this.assertAdult(actorId);
    const s = await this.ensureBonusSettings(familyId, actorId);
    return { enabled: s.enabled, pool: (s.poolJson as unknown as PoolEntry[]) ?? [] };
  }

  // Never trust the client's own idea of a valid pool - same shape/reasoning
  // as Awards/MiniGames/Learning's own sanitizePool, deliberately duplicated
  // rather than shared (same call those files make: this is small enough
  // that sharing would cost more than copying). Unlike those, an empty pool
  // is fine here - the flat-tokens bonus option needs no pool at all.
  private sanitizeBonusPool(input: unknown): PoolEntry[] {
    if (!Array.isArray(input)) return [];
    const out: PoolEntry[] = [];
    for (const raw of input) {
      if (!raw || typeof raw !== 'object') continue;
      const p = raw as Record<string, unknown>;
      const weight = typeof p.weight === 'number' && p.weight > 0 ? p.weight : 1;
      if (p.kind === 'TOKENS' && typeof p.min === 'number' && typeof p.max === 'number') {
        out.push({ kind: 'TOKENS', min: Math.max(0, Math.floor(p.min)), max: Math.max(0, Math.floor(p.max)), weight });
      } else if (p.kind === 'STREAK_FREEZE' && typeof p.min === 'number' && typeof p.max === 'number') {
        out.push({ kind: 'STREAK_FREEZE', min: Math.max(1, Math.floor(p.min)), max: Math.max(1, Math.floor(p.max)), weight });
      } else if (p.kind === 'PRIZE' && typeof p.prizeId === 'string' && p.prizeId) {
        out.push({ kind: 'PRIZE', prizeId: p.prizeId, weight });
      }
    }
    return out;
  }

  async updateBonusSettings(familyId: string, actorId: string, enabled: boolean, pool: unknown) {
    await this.assertAdult(actorId);
    await this.ensureBonusSettings(familyId, actorId);
    const cleanPool = this.sanitizeBonusPool(pool);
    await this.prisma.choreBonusSettings.update({
      where: { familyId },
      data: {
        enabled: !!enabled,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Prisma's Json field type fights a plain nullable array here, same as Prize.passBlockedDaysOfWeek
        poolJson: (cleanPool.length ? cleanPool : null) as any,
        updatedById: actorId,
      },
    });
    return { enabled: !!enabled, pool: cleanPool };
  }

  // Separate action from approve/reject on purpose - approving stays exactly
  // as fast as it's always been (most approvals never touch this), and this
  // is something an adult reaches for occasionally, for a kid who genuinely
  // went above and beyond. Only on an already-APPROVED instance, only once
  // (bonusGrantedAt guards a second call), and only for a KID recipient -
  // the point is rewarding a kid's effort, not something an adult grants
  // themselves on their own auto-approved chore.
  async grantBonus(familyId: string, approverId: string, instanceId: string, opts: { tokens?: number; draw?: boolean }) {
    await this.assertAdult(approverId);
    const settings = await this.ensureBonusSettings(familyId, approverId);
    if (!settings.enabled) throw new BadRequestException('Chore bonuses are turned off for this family');
    if (!(await this.featureEnabled(familyId, 'tokens'))) throw new BadRequestException('Tokens are off for this family');
    const inst = await this.ownedInstance(familyId, instanceId);
    if (inst.status !== 'APPROVED') throw new BadRequestException('Approve it first, then add a bonus');
    if (inst.bonusGrantedAt) throw new BadRequestException('Already gave a bonus for this one');
    if (inst.bonusDismissedAt) throw new BadRequestException('This one was dismissed - not eligible for a bonus anymore');
    // Never trust the client to have hidden the button - re-check the
    // per-chore exclude here too, same as every other never-trust-the-
    // client gate in this service.
    if (inst.chore.bonusExcluded) throw new BadRequestException('This chore is excluded from bonuses');
    const recipientId = inst.claimedByUserId;
    if (!recipientId) throw new NotFoundException('No one to give the bonus to');
    const recipient = await this.prisma.user.findUnique({ where: { id: recipientId } });
    if (!recipient) throw new NotFoundException('Member not found');
    if (recipient.role !== 'KID') throw new BadRequestException("Bonuses are for a kid's effort, not an adult's own chore");
    if (recipient.tokensDisabled) throw new BadRequestException(`${recipient.displayName} has tokens turned off`);

    let result: { kind: 'TOKENS'; amount: number } | { kind: 'DRAW' };
    if (opts.draw) {
      // Same deferred "queue it, THEY roll it" pattern as the streak bonus
      // wheel above - an adult granting the bonus shouldn't be the one who
      // spins the kid's own draw, and the amount stays a real surprise
      // until they do.
      const pool = settings.poolJson as unknown as PoolEntry[] | null;
      if (!pool?.length) throw new BadRequestException('No bonus pool set up yet - add one in Settings, or give flat tokens instead');
      await this.rewardGames.createFromPool(familyId, recipientId, pool, { reason: `Bonus: ${inst.chore.title}`, refId: inst.id });
      await this.notifications.create(
        familyId,
        recipientId,
        'STREAK_BONUS',
        `🎁 You earned a bonus draw on "${inst.chore.title}" - go see what you got!`,
        { link: '/chores' },
      );
      result = { kind: 'DRAW' };
    } else {
      const amount = Math.max(0, Math.floor(Number(opts.tokens) || 0));
      if (!amount) throw new BadRequestException('Enter a positive number of bonus tokens');
      await this.prisma.tokenLedger.create({
        data: {
          userId: recipientId,
          delta: amount,
          reason: `Bonus: ${inst.chore.title}`,
          type: 'CHORE_BONUS',
          refId: inst.id,
          createdById: approverId,
        },
      });
      await this.notifications.create(familyId, recipientId, 'STREAK_BONUS', `🎁 Bonus awarded on "${inst.chore.title}"!`, { link: '/chores' });
      result = { kind: 'TOKENS', amount };
    }
    await this.prisma.choreInstance.update({ where: { id: instanceId }, data: { bonusGrantedAt: new Date() } });
    this.displayEvents.publish(familyId, { type: 'tokens' });
    return { ok: true, ...result };
  }

  // "No thanks, not this one" - the X next to a row on the "Ready for a
  // bonus?" panel. Just marks it settled so it stops showing up; no reward,
  // no notification, nothing else changes. Idempotent (dismissing an
  // already-dismissed or already-bonused row is a silent no-op) since the
  // client only ever calls this from a row it can already see.
  async dismissBonus(familyId: string, actorId: string, instanceId: string) {
    await this.assertAdult(actorId);
    const inst = await this.ownedInstance(familyId, instanceId);
    if (inst.bonusGrantedAt || inst.bonusDismissedAt) return { ok: true };
    await this.prisma.choreInstance.update({ where: { id: instanceId }, data: { bonusDismissedAt: new Date() } });
    return { ok: true };
  }

  async reject(familyId: string, approverId: string, instanceId: string) {
    await this.assertAdult(approverId);
    const inst = await this.ownedInstance(familyId, instanceId);
    // Already-resolved guard: a second adult rejecting an instance another
    // adult already approved (both saw it pending from separate surfaces -
    // the chores page, the hourglass indicator, a stale notification) must
    // not silently undo that approval - it used to unconditionally flip
    // APPROVED back to OPEN, discarding completedAt AND the token/streak
    // reward the approval already granted (which never gets reversed), plus
    // double-counting this adult's rejectionsGiven stat and firing a bogus
    // CHORE_REJECTED. Only a still-PENDING instance can actually be
    // rejected - same "already done, just return it" pattern
    // finalizeApproval's own APPROVED guard uses.
    if (inst.status !== 'PENDING') return inst;
    // Adult-profile stat; lifetime counter, tracked from 2026-08 onward.
    await this.prisma.user.update({ where: { id: approverId }, data: { rejectionsGiven: { increment: 1 } } });
    const updated = await this.prisma.choreInstance.update({
      where: { id: instanceId },
      data: { status: 'OPEN', completedAt: null },
    });
    if (inst.claimedByUserId) {
      await this.notifications.create(familyId, inst.claimedByUserId, 'CHORE_REJECTED', `"${inst.chore.title}" was sent back - try again`, {
        link: '/chores',
      });
    }
    this.displayEvents.publish(familyId, { type: 'chores' });
    return updated;
  }

  // Adult re-enables a chore to be done again now (even a periodic one already done),
  // by creating a fresh open occurrence due today.
  async reopen(familyId: string, actorId: string, choreId: string) {
    await this.assertAdult(actorId);
    const chore = await this.ownedChore(familyId, choreId);
    const tz = await this.resolveTimezone(chore.locationId);
    const due = dueInstant(todayKeyInZone(tz), chore.dueTime, tz);

    // An occurrence for today's slot may already exist in a finished state -
    // typically the one that was just skipped or missed. (choreId, dueDate) is
    // unique, so moving/creating another row at that same instant used to blow
    // up with a constraint error ("Enable again" on a skipped chore threw);
    // revive that row instead.
    const atDue = await this.prisma.choreInstance.findFirst({ where: { choreId, dueDate: due } });
    if (atDue) {
      const updated =
        atDue.status === 'OPEN'
          ? atDue
          : await this.prisma.choreInstance.update({
              where: { id: atDue.id },
              data: {
                status: 'OPEN',
                completedAt: null,
                approvedBy: null,
                proofImage: null,
                // A claim only means something while someone's actually doing
                // it; an ANYONE chore goes back up for grabs.
                claimedByUserId: chore.assignmentType === 'ANYONE' ? null : atDue.claimedByUserId,
              },
            });
      this.displayEvents.publish(familyId, { type: 'chores' });
      return updated;
    }

    // Otherwise re-use an already-open instance rather than stacking a second
    // one on top of it - clicking "Enable again" twice shouldn't leave two
    // open occurrences (this cycle's and a manual one) alive at once.
    const existing = await this.prisma.choreInstance.findFirst({ where: { choreId, status: 'OPEN' } });
    if (existing) {
      const updated = await this.prisma.choreInstance.update({ where: { id: existing.id }, data: { dueDate: due } });
      this.displayEvents.publish(familyId, { type: 'chores' });
      return updated;
    }
    await this.createNextInstance(choreId, due);
    this.displayEvents.publish(familyId, { type: 'chores' });
    return this.prisma.choreInstance.findFirst({ where: { choreId, dueDate: due } });
  }

  // Undo a skip on one specific occurrence: back to OPEN, and the follow-up
  // occurrence that skip() spawned is removed so the schedule doesn't end up
  // with both. Whoever it belongs to can undo their own skip (nothing was
  // awarded for it), as can any adult.
  async unskip(familyId: string, userId: string, instanceId: string) {
    const inst = await this.ownedInstance(familyId, instanceId);
    if (inst.status !== 'SKIPPED') throw new BadRequestException('That occurrence was not skipped');
    const actor = await this.user(userId);
    if (!this.isAdult(actor?.role) && !this.canAct(inst.chore, inst, userId)) {
      throw new ForbiddenException('Not your chore');
    }
    // Drop the next occurrence skip() created, so undoing leaves exactly one
    // live occurrence. Only ever a later, untouched OPEN row.
    const spawned = await this.prisma.choreInstance.findFirst({
      where: { choreId: inst.choreId, status: 'OPEN', dueDate: { gt: inst.dueDate }, completedAt: null },
      orderBy: { dueDate: 'asc' },
    });
    if (spawned) await this.prisma.choreInstance.delete({ where: { id: spawned.id } });
    const updated = await this.prisma.choreInstance.update({
      where: { id: instanceId },
      data: { status: 'OPEN', completedAt: null, claimedByUserId: inst.chore.assignmentType === 'ANYONE' ? null : inst.claimedByUserId },
    });
    this.displayEvents.publish(familyId, { type: 'chores' });
    return updated;
  }

  // Full activity log - every occurrence of every chore (or, with choreId,
  // just one), not the main list's per-chore 5-row cap. Adults-only (owner,
  // family manager, or plain adult - never a kid) so this is purely a
  // "check things are actually working right" tool, not something a kid
  // digs through to find an old missed chore. Real pagination now (see
  // common/pagination.ts) - this used to hard-cap at 300 with no way past
  // it, which was a real limitation once a family's had this running long
  // enough to actually hit it, not just "plenty for spot checks".
  async history(familyId: string, actorId: string, choreId?: string, skip = 0, take = 50, missedOnly = false) {
    await this.assertAdult(actorId);
    if (choreId) await this.ownedChore(familyId, choreId);
    // One timeline: each row sits at the moment it happened (completedAt) or, for
    // a miss that never got completed, the day it was due. Sorting by completedAt
    // alone sank every MISSED row (NULL completedAt) below ALL completed history,
    // so a real miss was invisible until you paged past everything. Upcoming
    // (not yet due) occurrences are not history, so they are left out. Prisma
    // can't order by COALESCE, so the page of ids comes from SQL and the rows
    // are loaded in that order.
    const missedSql = missedOnly
      ? Prisma.sql`AND (i.status = 'MISSED' OR (i.status = 'OPEN' AND i.dueDate < NOW(3)))`
      : Prisma.empty;
    const choreSql = choreId ? Prisma.sql`AND i.choreId = ${choreId}` : Prisma.empty;
    const idRows = await this.prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT i.id FROM ChoreInstance i
      JOIN Chore c ON c.id = i.choreId
      WHERE c.familyId = ${familyId}
        AND NOT (i.status = 'OPEN' AND i.dueDate >= NOW(3))
        ${choreSql} ${missedSql}
      ORDER BY COALESCE(i.completedAt, i.dueDate) DESC, i.dueDate DESC, i.id DESC
      LIMIT ${take + 1} OFFSET ${skip}`);
    const found = await this.prisma.choreInstance.findMany({
      where: { id: { in: idRows.map((r) => r.id) } },
      include: {
        chore: { select: { id: true, title: true, assignmentType: true, assignees: { select: { userId: true } } } },
        approvedByUser: { select: { id: true, displayName: true } },
      },
    });
    const byId = new Map(found.map((r) => [r.id, r]));
    const instances = idRows.map((r) => byId.get(r.id)).filter((r): r is NonNullable<typeof r> => !!r);
    const { items, hasMore } = paginate(instances, take);
    // claimedByUserId isn't a real relation (it's shared with the SPECIFIC-
    // assignment meaning too), so resolve display names separately rather
    // than adding a schema relation just for this read.
    const claimerIds = [...new Set(items.map((i) => i.claimedByUserId).filter((v): v is string => !!v))];
    const claimers = claimerIds.length
      ? await this.prisma.user.findMany({ where: { id: { in: claimerIds } }, select: { id: true, displayName: true } })
      : [];
    const nameById = new Map(claimers.map((u) => [u.id, u.displayName]));
    return {
      items: items.map((i) => ({
        id: i.id,
        choreId: i.choreId,
        choreTitle: i.chore.title,
        choreAssignmentType: i.chore.assignmentType,
        assigneeIds: i.chore.assignees.map((a) => a.userId),
        status: i.status,
        dueDate: i.dueDate,
        completedAt: i.completedAt,
        claimedByUserId: i.claimedByUserId,
        claimedByName: i.claimedByUserId ? nameById.get(i.claimedByUserId) ?? 'Removed member' : null,
        approvedByUser: i.approvedByUser,
      })),
      hasMore,
    };
  }

  async balances(familyId: string) {
    // `earned` (lifetime positive total) never goes down when tokens are
    // spent - it's the XP behind the level badge, so spending doesn't feel
    // like losing progress. Sums dollarEquivalent, not raw delta, and
    // excludes REBASE - an invariant total that doesn't move when the
    // family's token scale changes (PLANNING.md §17); LevelBadge divides it
    // back out for display, never for the level calculation itself. For any
    // row written before this existed, or a family that's never rescaled,
    // this is byte-for-byte identical to the old raw-delta sum.
    const [grouped, earnedGrouped, spentGrouped] = await Promise.all([
      this.prisma.tokenLedger.groupBy({
        by: ['userId'],
        _sum: { delta: true },
        where: { user: { familyId } },
      }),
      this.prisma.tokenLedger.groupBy({
        by: ['userId'],
        _sum: { dollarEquivalent: true },
        where: { user: { familyId }, delta: { gt: 0 }, type: { not: 'REBASE' } },
      }),
      this.prisma.tokenLedger.groupBy({
        by: ['userId'],
        _sum: { dollarEquivalent: true },
        where: { user: { familyId }, delta: { lt: 0 }, type: { not: 'REBASE' } },
      }),
    ]);
    const earnedBy = new Map(earnedGrouped.map((g) => [g.userId, g._sum.dollarEquivalent ?? 0]));
    // Negative rows store a negative dollarEquivalent; expose spent as a
    // positive invariant total, same sign convention the clients used when
    // they summed Math.abs() over the ledger themselves.
    const spentBy = new Map(spentGrouped.map((g) => [g.userId, Math.abs(g._sum.dollarEquivalent ?? 0)]));
    return grouped.map((g) => ({
      userId: g.userId,
      balance: g._sum.delta ?? 0,
      earned: earnedBy.get(g.userId) ?? 0,
      spent: spentBy.get(g.userId) ?? 0,
    }));
  }

  // Still-actionable chores due on a given calendar day, for the kiosk's idle
  // screensaver "at a glance" list - no signed-in profile needed, so this
  // can't reuse list()'s per-user scoping. Same location rule as the rest of
  // the app: unscoped (locationId null, the kiosk isn't tied to a household)
  // sees everything; scoped sees location-less chores plus that one
  // location's. `excludePassed` drops OPEN instances whose due instant has
  // already gone by (dueDate already IS the precise due instant - end-of-day
  // if the chore has no dueTime, else that exact wall-clock time - so a plain
  // `dueDate >= now` comparison is all that's needed); PENDING instances
  // (awaiting approval) are never excluded by this since they're not
  // "upcoming," they already happened.
  async dueOnDay(
    familyId: string,
    locationId: string | null | undefined,
    key: DateKey,
    tz: string,
    opts: { excludePassed?: boolean } = {},
  ) {
    const startOfDay = startOfDayInZone(key, tz);
    const endOfDay = endOfDayInZone(key, tz);
    const instances = await this.prisma.choreInstance.findMany({
      where: {
        status: { in: ['OPEN', 'PENDING'] },
        dueDate: { gte: startOfDay, lte: endOfDay },
        chore: {
          familyId,
          ...(locationId ? { OR: [{ locationId: null }, { locationId }] } : {}),
        },
      },
      include: { chore: { include: { assignees: { include: { user: { select: { displayName: true } } } } } } },
      orderBy: { dueDate: 'asc' },
    });
    const now = new Date();
    const filtered = opts.excludePassed ? instances.filter((i) => i.status === 'PENDING' || i.dueDate >= now) : instances;
    return filtered.map((i) => ({
      id: i.id,
      title: i.chore.title,
      dueTime: i.chore.dueTime,
      status: i.status,
      assignedTo:
        i.chore.assignmentType === 'ANYONE' ? 'Anyone' : i.chore.assignees.map((a) => a.user.displayName).join(', '),
    }));
  }

  // "Today" has to mean the location's (or family default) wall-clock day -
  // the server process runs UTC (Docker), so a naive `new Date()` +
  // setHours(0,0,0,0) computes UTC midnight, which for a Mountain-time
  // family is already mid-evening the day before or after depending on the
  // hour. Same class of bug the due-date math elsewhere in this file was
  // already fixed for (see dueInstant/todayKeyInZone).
  async dueToday(familyId: string, locationId?: string | null) {
    const tz = await this.resolveTimezone(locationId);
    return this.dueOnDay(familyId, locationId, todayKeyInZone(tz), tz, { excludePassed: true });
  }
}
