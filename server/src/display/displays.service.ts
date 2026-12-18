import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma.service';
import { CalendarsService } from '../calendars/calendars.service';
import { DisplayEventsService } from './display-events.service';
import { LocalCalendarsService } from '../local-calendars/local-calendars.service';
import { ChoresService } from '../chores/chores.service';
import { DEFAULT_TIMEZONE, addDaysToKey, endOfDayInZone, startOfDayInZone, todayKeyInZone, weekRangeInZone, type DateKey } from '../common/timezone';
import { HOLIDAYS_CALENDAR_ID, HOLIDAYS_CALENDAR_NAME, HOLIDAYS_CALENDAR_COLOR } from '../holidays/holidays.service';
import { isVisibleAtLocations } from '../calendars/calendar-visibility';
import { isFeatureEnabled } from '../common/features';
import { ScreensaverService } from './screensaver.service';
import { mergeScreensaver, sanitizeScreensaver, type ScreensaverSettings } from './screensaver-settings';

// Same synthetic entry CalendarsService.listShared appends - kept in sync
// deliberately (both need the exact same id/name/color so a display's
// calendarIds selection round-trips against either picker).
const HOLIDAYS_CALENDAR_ENTRY = {
  id: HOLIDAYS_CALENDAR_ID,
  name: HOLIDAYS_CALENDAR_NAME,
  color: HOLIDAYS_CALENDAR_COLOR,
  source: 'holiday' as const,
};

// An event has "passed" once its end (or start, if it has no end) is
// behind us - all-day events (date-only, no dateTime) never count as
// passed within the day they're already scoped to.
function eventHasPassed(e: Record<string, unknown>, now: Date): boolean {
  const start = e.start as { dateTime?: string; date?: string } | undefined;
  const end = e.end as { dateTime?: string; date?: string } | undefined;
  const endInstant = end?.dateTime ?? (!end?.date ? start?.dateTime : undefined);
  if (!endInstant) return false;
  return new Date(endInstant) < now;
}

function keyToIso(key: DateKey): string {
  return `${key.y}-${String(key.m).padStart(2, '0')}-${String(key.d).padStart(2, '0')}`;
}

// Google (and iCal generally) treats an all-day event's start/end.date as
// timezone-naive UTC-midnight for query purposes, not the location's own
// midnight. For any zone behind UTC, "today's" end-of-day instant
// (23:59:59.999 local) lands well into UTC tomorrow - past tomorrow's
// midnight-UTC all-day start - so the Google API's timeMin/timeMax window
// hands back tomorrow's all-day event alongside today's. That's the actual
// bleed the screensaver was showing.
//
// Fix: for all-day events specifically, ignore the instant-based window
// Google (or anything else) matched on and check plain calendar-date
// membership instead - end.date is exclusive per the iCal/Google convention,
// so a genuine 3-day trip still shows on all 3 days, just never on a 4th.
function isAllDayEvent(e: Record<string, unknown>): boolean {
  const start = e.start as { dateTime?: string; date?: string } | undefined;
  return !!start?.date && !start?.dateTime;
}

function allDayEventCoversKey(e: Record<string, unknown>, key: DateKey): boolean {
  const start = e.start as { date?: string } | undefined;
  const end = e.end as { date?: string } | undefined;
  const dayIso = keyToIso(key);
  const startIso = start?.date;
  if (!startIso) return false;
  const endIso = end?.date ?? startIso;
  return dayIso >= startIso && dayIso < endIso;
}

export interface DisplayConfigInput {
  name?: string;
  locationId?: string | null;
  // undefined (never sent) or null = inherit whatever's shared to this
  // display's location; an actual array = explicit override. See §16.
  calendarIds?: string[] | null;
  enabledFeatures?: string[];
  theme?: string;
  colorTheme?: string;
  soundEffects?: boolean;
  fontSize?: string;
  onScreenKeyboard?: boolean;
  screensaverMinutes?: number;
  weatherLocation?: string | null;
  bedtimeStart?: string | null;
  bedtimeEnd?: string | null;
  // A partial update, merged over what's stored (see mergeScreensaver). Owner /
  // family manager only - checked in create()/update() below.
  screensaver?: Partial<Omit<ScreensaverSettings, 'background'>> & { background?: Partial<ScreensaverSettings['background']> };
}

export interface ResolvedConfig {
  id: string | null;
  name: string;
  locationId: string | null;
  calendarIds: string[];
  enabledFeatures: string[];
  theme: string;
  colorTheme: string;
  soundEffects: boolean;
  fontSize: string;
  onScreenKeyboard: boolean;
  screensaverMinutes: number;
  weatherLocation: string | null;
  bedtimeStart: string | null;
  bedtimeEnd: string | null;
  // Always complete. `seed` is already resolved to the display's own id when the
  // owner never set one, so every kiosk has a stable seed to shuffle with.
  screensaver: ScreensaverSettings;
}

@Injectable()
export class DisplaysService {
  constructor(
    private prisma: PrismaService,
    private calendars: CalendarsService,
    private displayEvents: DisplayEventsService,
    private localCalendars: LocalCalendarsService,
    private chores: ChoresService,
    private screensaverSvc: ScreensaverService,
  ) {}

  private async assertAdult(userId: string) {
    const u = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!u || !['OWNER', 'FAMILY_MANAGER', 'ADULT'].includes(u.role)) throw new ForbiddenException('Adults only');
  }

  // Same fallback chain as todaysSummary below - a display's own location's
  // timezone, or the instance-wide default if it has none.
  private async resolveTimezone(locationId?: string | null): Promise<string> {
    if (!locationId) return DEFAULT_TIMEZONE;
    const loc = await this.prisma.location.findUnique({ where: { id: locationId }, select: { timezone: true } });
    return loc?.timezone || DEFAULT_TIMEZONE;
  }

  private async owned(familyId: string, id: string) {
    const c = await this.prisma.displayConfig.findFirst({ where: { id, familyId } });
    if (!c) throw new NotFoundException('Display not found');
    return c;
  }

  // The raw column is free-form JSON (or null); the settings page always gets it
  // completed with defaults so it never has to know what "unset" looks like.
  private withScreensaver<T extends { screensaver: unknown }>(row: T): Omit<T, 'screensaver'> & { screensaver: ScreensaverSettings } {
    return { ...row, screensaver: sanitizeScreensaver(row.screensaver) };
  }

  async list(familyId: string) {
    const rows = await this.prisma.displayConfig.findMany({ where: { familyId }, orderBy: { createdAt: 'asc' } });
    return rows.map((r) => this.withScreensaver(r));
  }

  // Pushes a reload over the same SSE stream every kiosk already holds open -
  // for a Pi that's frozen, stuck on a stale render, or otherwise misbehaving,
  // without anyone walking over to it. Scoped to one display config, or every
  // kiosk in the family when omitted. Can't help a kiosk whose own display
  // token was actually revoked (its stream never connected in the first place
  // - nothing is listening); this only reaches ones that are still up.
  async remoteReload(actorId: string, familyId: string, displayConfigId?: string | null) {
    await this.assertAdult(actorId);
    if (displayConfigId) await this.owned(familyId, displayConfigId);
    this.displayEvents.publish(familyId, { type: 'reload', displayConfigId: displayConfigId ?? null });
    return { ok: true };
  }

  async create(familyId: string, actorId: string, dto: DisplayConfigInput) {
    await this.assertAdult(actorId);
    const locationId = dto.locationId ?? null;
    // null/undefined (a brand-new display, nobody's touched the calendar
    // checklist yet) = inherit; only a real array is an explicit override.
    const calendarIds =
      dto.calendarIds == null ? null : await this.constrainToLocation(familyId, locationId, dto.calendarIds);
    let screensaver: ScreensaverSettings | undefined;
    if (dto.screensaver !== undefined) {
      await this.screensaverSvc.assertManager(actorId);
      screensaver = mergeScreensaver(null, dto.screensaver);
      await this.screensaverSvc.checkSettingsRefs(familyId, screensaver);
    }
    const created = await this.prisma.displayConfig.create({
      data: {
        familyId,
        name: dto.name?.trim() || 'Display',
        locationId,
        calendarIds: calendarIds === null ? Prisma.DbNull : calendarIds,
        enabledFeatures: dto.enabledFeatures ?? ['calendar', 'chores'],
        theme: dto.theme ?? 'light',
        colorTheme: dto.colorTheme ?? 'meadow',
        soundEffects: dto.soundEffects ?? true,
        fontSize: dto.fontSize ?? 'md',
        onScreenKeyboard: dto.onScreenKeyboard ?? false,
        screensaverMinutes: Math.max(0, dto.screensaverMinutes ?? 0),
        weatherLocation: dto.weatherLocation?.trim() || null,
        bedtimeStart: dto.bedtimeStart?.trim() || null,
        bedtimeEnd: dto.bedtimeEnd?.trim() || null,
        screensaver: screensaver ? (screensaver as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
        createdById: actorId,
      },
    });
    return this.withScreensaver(created);
  }

  async update(familyId: string, actorId: string, id: string, dto: DisplayConfigInput) {
    await this.assertAdult(actorId);
    const existing = await this.owned(familyId, id);
    // If the location is changing (or calendars are), re-check calendarIds against
    // whoever is in scope now - a calendar shared only by someone outside the new
    // location shouldn't silently stay selected.
    const locationId = dto.locationId !== undefined ? dto.locationId : existing.locationId;
    // undefined below means "don't touch the column"; null means "switch to
    // inherit"; an array means "explicit override, re-checked against
    // whatever's actually allowed at the (possibly just-changed) location".
    let calendarIds: string[] | null | undefined;
    if (dto.calendarIds !== undefined) {
      calendarIds = dto.calendarIds === null ? null : await this.constrainToLocation(familyId, locationId, dto.calendarIds);
    } else if (dto.locationId !== undefined) {
      const existingIds = existing.calendarIds as string[] | null;
      calendarIds = existingIds === null ? null : await this.constrainToLocation(familyId, locationId, existingIds);
    }
    // Built imperatively (not the usual conditional-spread-shortcircuit
    // pattern) - Prisma's generated update-input union stopped narrowing
    // reliably through that pattern once calendarIds became nullable Json,
    // spuriously flagging every OTHER field's type too.
    const data: Prisma.DisplayConfigUncheckedUpdateInput = {};
    if (dto.name !== undefined) data.name = dto.name;
    if (dto.locationId !== undefined) data.locationId = dto.locationId;
    if (calendarIds !== undefined) data.calendarIds = calendarIds === null ? Prisma.DbNull : calendarIds;
    if (dto.enabledFeatures !== undefined) data.enabledFeatures = dto.enabledFeatures;
    if (dto.theme !== undefined) data.theme = dto.theme;
    if (dto.colorTheme !== undefined) data.colorTheme = dto.colorTheme;
    if (dto.soundEffects !== undefined) data.soundEffects = dto.soundEffects;
    if (dto.fontSize !== undefined) data.fontSize = dto.fontSize;
    if (dto.onScreenKeyboard !== undefined) data.onScreenKeyboard = dto.onScreenKeyboard;
    if (dto.screensaverMinutes !== undefined) data.screensaverMinutes = Math.max(0, dto.screensaverMinutes);
    if (dto.weatherLocation !== undefined) data.weatherLocation = dto.weatherLocation?.trim() || null;
    if (dto.bedtimeStart !== undefined) data.bedtimeStart = dto.bedtimeStart?.trim() || null;
    if (dto.bedtimeEnd !== undefined) data.bedtimeEnd = dto.bedtimeEnd?.trim() || null;
    if (dto.screensaver !== undefined) {
      // Wider than the assertAdult above: how the screensaver looks, and which
      // photos it plays, is for owners and family managers only.
      await this.screensaverSvc.assertManager(actorId);
      const merged = mergeScreensaver(existing.screensaver, dto.screensaver);
      await this.screensaverSvc.checkSettingsRefs(familyId, merged);
      data.screensaver = merged as unknown as Prisma.InputJsonValue;
    }
    const updated = await this.prisma.displayConfig.update({
      where: { id },
      data,
    });
    this.displayEvents.publish(familyId, { type: 'display', id });
    return this.withScreensaver(updated);
  }

  // Family-wide token balances for the idle profile picker - no signed-in
  // profile needed (same "display token is enough" rule as membersFor
  // below), so a kid's balance is visible on the tap-your-photo screen
  // before anyone's actually unlocked anything.
  balancesFor(familyId: string) {
    return this.chores.balances(familyId);
  }

  // Sticker counts + the three newest for the idle profile picker, family-wide,
  // behind the same display-token rule as balancesFor. Empty when Learning
  // Games is turned off, so the picker shows nothing for a feature that isn't on.
  async stickersFor(familyId: string) {
    if (!(await isFeatureEnabled(this.prisma, familyId, 'learningGames'))) return [];
    const rows = await this.prisma.eduMonsterFriend.findMany({
      where: { user: { familyId } },
      orderBy: { befriendedAt: 'desc' },
      select: { userId: true, subject: true, grade: true },
    });
    const byUser = new Map<string, { userId: string; count: number; recent: { subject: string; grade: number }[] }>();
    for (const r of rows) {
      const e = byUser.get(r.userId) ?? { userId: r.userId, count: 0, recent: [] };
      e.count++;
      if (e.recent.length < 3) e.recent.push({ subject: r.subject, grade: r.grade });
      byUser.set(r.userId, e);
    }
    return [...byUser.values()];
  }

  // People assigned to a location (adults: one; kids: possibly several) - or the
  // whole family when the display isn't scoped to a location.
  async membersFor(familyId: string, locationId?: string | null) {
    const users = await this.prisma.user.findMany({
      where: { familyId, ...(locationId ? { locations: { some: { locationId } } } : {}) },
      select: {
        id: true,
        displayName: true,
        role: true,
        avatar: true,
        pinHash: true,
        pinDisabled: true,
        colorTheme: true,
        tokensDisabled: true,
        simpleMode: true,
        presenceStatus: true,
        presenceLocationId: true,
      },
    });
    return users.map((u) => ({
      id: u.id,
      displayName: u.displayName,
      role: u.role,
      avatar: u.avatar,
      // Whether the kiosk should actually prompt for a PIN - a kid with a
      // stored PIN they've been temporarily excused from entering shows no
      // lock icon and unlocks with a tap, same as never having set one.
      hasPin: !!u.pinHash && !u.pinDisabled,
      colorTheme: u.colorTheme,
      simpleMode: u.simpleMode,
      tokensDisabled: u.tokensDisabled,
      // #9 - lets the tile itself show "away"/"on vacation", or gray out if
      // this display IS location-scoped but the person is HOME at a
      // DIFFERENT one, without anyone having to tap in first.
      presenceStatus: u.presenceStatus,
      presenceLocationId: u.presenceLocationId,
    }));
  }

  // "Family at a glance" for the screensaver: who is here, how far along each
  // person is with today's chores, and (when tokens are on) their balance.
  // Readable with just the display token, like the picker's own data.
  //
  // What it never sends: a balance for anyone with tokens turned off, or any
  // balance at all when the Tokens feature is off; chore counts when Chores is
  // off. The screensaver then simply has nothing to draw for that part.
  async peopleGlance(familyId: string, config: ResolvedConfig) {
    const [members, tokensOn, choresOn] = await Promise.all([
      this.membersFor(familyId, config.locationId),
      isFeatureEnabled(this.prisma, familyId, 'tokens'),
      isFeatureEnabled(this.prisma, familyId, 'chores'),
    ]);
    const tz = await this.resolveTimezone(config.locationId);
    const key = todayKeyInZone(tz);
    const progress = new Map<string, { done: number; total: number }>();
    if (choresOn) {
      const instances = await this.prisma.choreInstance.findMany({
        where: {
          status: { in: ['OPEN', 'PENDING', 'APPROVED', 'MISSED'] },
          dueDate: { gte: startOfDayInZone(key, tz), lte: endOfDayInZone(key, tz) },
          chore: {
            familyId,
            ...(config.locationId ? { OR: [{ locationId: null }, { locationId: config.locationId }] } : {}),
          },
        },
        select: {
          status: true,
          claimedByUserId: true,
          chore: { select: { assignmentType: true, assignees: { select: { userId: true } } } },
        },
      });
      for (const i of instances) {
        // A "do it once, anyone" chore counts for whoever claimed it; an
        // unclaimed one belongs to nobody yet. A named chore counts for each
        // person it is assigned to.
        const people = i.chore.assignmentType === 'ANYONE' ? (i.claimedByUserId ? [i.claimedByUserId] : []) : i.chore.assignees.map((a) => a.userId);
        const done = i.status === 'PENDING' || i.status === 'APPROVED';
        for (const uid of people) {
          const e = progress.get(uid) ?? { done: 0, total: 0 };
          e.total += 1;
          if (done) e.done += 1;
          progress.set(uid, e);
        }
      }
    }
    const balances = tokensOn ? new Map((await this.chores.balances(familyId)).map((b) => [b.userId, b.balance])) : new Map<string, number>();
    return {
      choresOn,
      tokensOn,
      people: members.map((m) => ({
        id: m.id,
        displayName: m.displayName,
        role: m.role,
        avatar: m.avatar,
        presenceStatus: m.presenceStatus,
        balance: tokensOn && !m.tokensDisabled ? (balances.get(m.id) ?? 0) : null,
        done: progress.get(m.id)?.done ?? 0,
        total: progress.get(m.id)?.total ?? 0,
      })),
    };
  }

  // Calendars explicitly shared to this location (see calendar-visibility.ts
  // / PLANNING.md §16) - or every shared family calendar when there's no
  // location scope (an unscoped display is family-wide by design, so no
  // location filter applies at all). Used both as the picker pool for a
  // display's optional calendar override AND, when a display has no override
  // set (calendarIds === null), as the actual list it renders - see
  // normalize() below.
  async calendarsForLocation(familyId: string, locationId?: string | null) {
    const calendars = await this.prisma.calendar.findMany({
      where: { familyId },
      include: { shares: true, locationShares: true },
    });
    const locSet = locationId ? new Set([locationId]) : null;
    const google = calendars
      .filter((c) => !locSet || (c.shares.length > 0 && isVisibleAtLocations(c.locationShares, locSet)))
      .map((c) => ({ id: c.id, name: c.name, color: c.color }));
    const local = await this.localCalendars.calendarsForLocation(familyId, locationId);
    return [...google, ...local, HOLIDAYS_CALENDAR_ENTRY];
  }

  private async constrainToLocation(familyId: string, locationId: string | null, calendarIds: string[]): Promise<string[]> {
    if (!locationId || !calendarIds.length) return calendarIds;
    const allowed = new Set((await this.calendarsForLocation(familyId, locationId)).map((c) => c.id));
    return calendarIds.filter((id) => allowed.has(id));
  }

  // Flips this kiosk's own light/dark setting - deliberately reachable with
  // just the display token, no signed-in adult, same as the other physical
  // kiosk controls (screensaver-now, refresh, fullscreen). It's a property of
  // the hardware sitting on the wall, not a family-data mutation, so gating
  // it behind a PIN unlock would just be friction for no safety benefit.
  async setTheme(familyId: string, id: string, theme: string) {
    await this.owned(familyId, id);
    const value = theme === 'dark' ? 'dark' : 'light';
    const updated = await this.prisma.displayConfig.update({ where: { id }, data: { theme: value } });
    this.displayEvents.publish(familyId, { type: 'display', id });
    return updated;
  }

  async remove(familyId: string, actorId: string, id: string) {
    await this.assertAdult(actorId);
    await this.owned(familyId, id);
    await this.prisma.displayConfig.delete({ where: { id } });
    return { ok: true };
  }

  // Resolve which config a kiosk should show: explicit id -> first config ->
  // legacy family display settings -> empty default.
  async resolveConfig(familyId: string, configId?: string | null): Promise<ResolvedConfig> {
    if (configId) {
      const c = await this.prisma.displayConfig.findFirst({ where: { id: configId, familyId } });
      if (c) return this.normalize(familyId, c);
    }
    const first = await this.prisma.displayConfig.findFirst({
      where: { familyId },
      orderBy: { createdAt: 'asc' },
    });
    if (first) return this.normalize(familyId, first);

    const legacy = await this.prisma.displaySettings.findUnique({ where: { familyId } });
    if (legacy) {
      return {
        id: null,
        name: 'Display',
        locationId: null,
        calendarIds: (legacy.defaultCalendarIds as string[]) ?? [],
        enabledFeatures: (legacy.enabledFeatures as string[]) ?? ['calendar'],
        theme: legacy.theme,
        colorTheme: 'meadow',
        soundEffects: true,
        fontSize: 'md',
        onScreenKeyboard: false,
        screensaverMinutes: 0,
        weatherLocation: null,
        bedtimeStart: null,
        bedtimeEnd: null,
        screensaver: sanitizeScreensaver(null),
      };
    }
    return {
      id: null,
      name: 'Display',
      locationId: null,
      calendarIds: [],
      enabledFeatures: ['calendar'],
      theme: 'light',
      colorTheme: 'meadow',
      soundEffects: true,
      fontSize: 'md',
      onScreenKeyboard: false,
      screensaverMinutes: 0,
      weatherLocation: null,
      bedtimeStart: null,
      bedtimeEnd: null,
      screensaver: sanitizeScreensaver(null),
    };
  }

  // Re-filters calendarIds against the location's current members every time a
  // kiosk resolves its config, so a location/share change elsewhere takes effect
  // immediately instead of waiting for someone to re-save the display.
  private async normalize(
    familyId: string,
    c: {
      id: string;
      name: string;
      locationId: string | null;
      calendarIds: unknown;
      enabledFeatures: unknown;
      theme: string;
      colorTheme: string;
      soundEffects: boolean;
      fontSize: string;
      onScreenKeyboard: boolean;
      screensaverMinutes: number;
      weatherLocation: string | null;
      bedtimeStart: string | null;
      bedtimeEnd: string | null;
      screensaver: unknown;
    },
  ): Promise<ResolvedConfig> {
    // null = inherit (no override ever set, or switched back to automatic) -
    // resolve to whatever's actually shared to this display's location right
    // now, same live re-check constrainToLocation already gives an explicit
    // override below.
    const rawIds = c.calendarIds as string[] | null;
    const calendarIds =
      rawIds === null
        ? (await this.calendarsForLocation(familyId, c.locationId)).map((x) => x.id)
        : await this.constrainToLocation(familyId, c.locationId, rawIds ?? []);
    return {
      id: c.id,
      name: c.name,
      locationId: c.locationId,
      calendarIds,
      enabledFeatures: (c.enabledFeatures as string[]) ?? ['calendar'],
      theme: c.theme,
      colorTheme: c.colorTheme,
      soundEffects: c.soundEffects,
      fontSize: c.fontSize,
      onScreenKeyboard: c.onScreenKeyboard,
      screensaverMinutes: c.screensaverMinutes,
      weatherLocation: c.weatherLocation,
      bedtimeStart: c.bedtimeStart,
      bedtimeEnd: c.bedtimeEnd,
      screensaver: (() => {
        const ss = sanitizeScreensaver(c.screensaver);
        return { ...ss, seed: ss.seed || c.id };
      })(),
    };
  }

  // Events for a resolved display config. userId (the kiosk's currently
  // unlocked profile, if any) is client-supplied off a read-only display-
  // token route - re-check it's actually a member of this family before
  // trusting it for a per-user calendar color lookup, rather than passing
  // an arbitrary caller-supplied id straight through.
  async events(familyId: string, config: ResolvedConfig, start?: string, end?: string, userId?: string) {
    if (!config.calendarIds.length) return [];
    const range = start && end ? { start, end } : weekRangeInZone(await this.resolveTimezone(config.locationId));
    const verifiedUserId = userId && (await this.prisma.user.findFirst({ where: { id: userId, familyId } })) ? userId : undefined;
    return this.calendars.events(familyId, config.calendarIds, range.start, range.end, verifiedUserId);
  }

  // Combined "at a glance" feed for the kiosk's idle screensaver: still-open
  // chores plus calendar events, scoped exactly like the rest of a display's
  // config (location for chores, calendarIds for events) - works with just a
  // display token, no signed-in profile needed.
  //
  // Today's already-passed items are dropped (a chore due at 8am, or an
  // event that already ended, has nothing left to tell you at 9pm). If
  // that leaves today empty, walks forward day by day (capped at 14) for the
  // next day with anything at all, unfiltered - nothing "passed" yet on a
  // day that hasn't happened.
  async todaysSummary(familyId: string, config: ResolvedConfig) {
    // Same fix as ChoresService.dueToday: "today" has to mean the display's
    // own location's wall-clock day, not the server process's ambient UTC -
    // otherwise a naive UTC day boundary shows tomorrow's (or yesterday's)
    // events depending on the hour, for any family not in UTC.
    const tz = await this.resolveTimezone(config.locationId);
    const now = new Date();
    let key = todayKeyInZone(tz);

    for (let offset = 0; offset <= 14; offset++) {
      const isToday = offset === 0;
      const startOfDay = startOfDayInZone(key, tz);
      const endOfDay = endOfDayInZone(key, tz);
      const [chores, rawEvents] = await Promise.all([
        this.chores.dueOnDay(familyId, config.locationId, key, tz, { excludePassed: isToday }),
        this.events(familyId, config, startOfDay.toISOString(), endOfDay.toISOString()),
      ]);
      // All-day membership is checked on every day walked, not just today -
      // the same UTC-boundary bleed would otherwise just shift the wrong
      // event onto whichever future day's fetch happened to catch it.
      const events = rawEvents
        .filter((e) => !isAllDayEvent(e) || allDayEventCoversKey(e, key))
        .filter((e) => !isToday || !eventHasPassed(e, now));
      if (chores.length || events.length || offset === 14) {
        return { date: keyToIso(key), isToday, chores, events };
      }
      key = addDaysToKey(key, 1);
    }
    // Unreachable (the offset === 14 branch above always returns), but keeps
    // the function's return type honest without a non-null assertion.
    return { date: keyToIso(key), isToday: true, chores: [], events: [] };
  }
}
