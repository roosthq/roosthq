// Same-origin by default: the reverse proxy (Caddy behind the Cloudflare Tunnel)
// routes /api to the server. In dev, the Vite proxy forwards /api to localhost:3000.
const BASE = import.meta.env.VITE_API_BASE_URL ?? '/api';

// Read directly off the URL rather than importing displayApi.ts's own
// `displayToken` constant - that module already imports BASE_URL from here,
// so importing back would be circular. A kiosk's ?token= never changes for
// the life of the tab, so re-reading it here is exactly equivalent.
const KIOSK_DISPLAY_TOKEN = new URLSearchParams(window.location.search).get('token');

// Display.tsx registers this once so a silent kiosk-token refresh (below)
// can push the fresh token into its own `active` state - every call AFTER
// the one that triggered the refresh then uses it too, not just the retried
// one. Nothing else needs to know this happened.
let onKioskTokenRefreshed: ((newToken: string) => void) | null = null;
export function setKioskTokenRefreshHandler(fn: ((newToken: string) => void) | null) {
  onKioskTokenRefreshed = fn;
}

// Coalesces concurrent refreshes (several requests can all 401 in the same
// tick) into one server round-trip instead of a stampede of them.
let kioskRefreshInFlight: Promise<string | null> | null = null;

// A kid can leave the kiosk selected for most of a day - signKiosk's 12h
// token WILL eventually need renewing no matter how proactive Display.tsx's
// own refresh interval is (a suspended tab, one missed tick, a network
// blip). This is the actual fix for "unauthorized" ever reaching a kid who
// has no way to know what that word means or how to fix it: mint a fresh
// token from the display token (never expires - that's the kiosk's real
// credential) plus the old kiosk token's own signature, silently, before
// the failure is ever shown to anyone. Returns null (not authenticated as a
// kiosk at all, or the display token itself is gone/revoked) if there's
// nothing sensible to do, in which case the caller's normal error handling
// takes over same as always.
async function refreshKioskToken(oldToken: string): Promise<string | null> {
  if (!KIOSK_DISPLAY_TOKEN) return null;
  if (!kioskRefreshInFlight) {
    kioskRefreshInFlight = fetch(`${BASE}/display/kiosk-refresh?token=${encodeURIComponent(KIOSK_DISPLAY_TOKEN)}`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ oldToken }),
    })
      .then(async (res) => {
        if (!res.ok) return null;
        const body = await res.json().catch(() => null);
        return typeof body?.token === 'string' ? body.token : null;
      })
      .catch(() => null)
      .finally(() => {
        kioskRefreshInFlight = null;
      });
  }
  const fresh = await kioskRefreshInFlight;
  if (fresh) onKioskTokenRefreshed?.(fresh);
  return fresh;
}

// kioskToken: when set, authenticate as a kiosk-selected profile (x-kiosk-token
// header) instead of the browser session cookie.
async function req<T>(path: string, init?: RequestInit, kioskToken?: string): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (kioskToken) headers['x-kiosk-token'] = kioskToken;
  const res = await fetch(`${BASE}${path}`, { credentials: 'include', ...init, headers });
  if (!res.ok) {
    // See refreshKioskToken's own comment - never let a stale kiosk session
    // surface as "Unauthorized" to a kid if a silent refresh+retry can fix
    // it first. Skipped entirely for a plain (non-kiosk) request - an
    // adult's expired cookie session should just fail normally, there's no
    // display token to silently re-auth from.
    if (res.status === 401 && kioskToken) {
      const fresh = await refreshKioskToken(kioskToken);
      if (fresh) {
        const retryRes = await fetch(`${BASE}${path}`, { credentials: 'include', ...init, headers: { ...headers, 'x-kiosk-token': fresh } });
        if (retryRes.ok) return retryRes.status === 204 ? (undefined as T) : ((await retryRes.json()) as T);
      }
    }
    // Surface the server's actual message (e.g. "Password must be at least
    // 8 characters") instead of a generic "400 Bad Request" - every caller
    // that does `catch (e) { alert(e.message) }` benefits, not just new ones.
    const body = await res.json().catch(() => null);
    const message = typeof body?.message === 'string' ? body.message : Array.isArray(body?.message) ? body.message[0] : null;
    throw new Error(message || `${res.status} ${res.statusText}`);
  }
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}

export const loginUrl = `${BASE}/auth/google`;

export interface FamilySetupStatus {
  members: number;
  kids: number;
  chores: number;
  prizes: number;
  calendars: number;
  displays: number;
}

// Saves everything this family has entered as a JSON file (owner / family manager).
export async function downloadFamilyExport(): Promise<void> {
  const res = await fetch(`${BASE}/family/export`, { credentials: 'include' });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(typeof body?.message === 'string' ? body.message : `${res.status} ${res.statusText}`);
  }
  const blob = await res.blob();
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'roost-hq-export.json';
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export type FontSize = 'sm' | 'md' | 'lg' | 'xl';

export interface SearchHit {
  id: string;
  label: string;
  sublabel?: string;
  link: string;
}

export interface SearchResult {
  chores: SearchHit[];
  events: SearchHit[];
  notifications: SearchHit[];
  rules: SearchHit[];
  prizes: SearchHit[];
  awards: SearchHit[];
}

export interface Me {
  id: string;
  displayName: string;
  email?: string;
  username?: string;
  role: string;
  avatar?: string;
  familyId: string;
  themePref?: 'light' | 'dark';
  colorTheme?: string;
  fontSizePref?: FontSize;
  soundEffects?: boolean;
  simpleMode?: boolean;
  kidView?: boolean;
  birthday?: string | null;
  disabledPermissions?: string[];
  notifyByEmail?: boolean;
  // Whether a local password is set - never the hash itself. Drives whether
  // the password-change form asks for the current one at all.
  hasPassword?: boolean;
  // Set only while the instance owner is ghosting as this account.
  ghostedBy?: { id: string; displayName: string } | null;
}

export interface GoogleAccountInfo {
  id: string;
  email: string | null;
  picture: string | null;
  needsReconnect: boolean;
  createdAt: string;
}

export interface FamilyInfo {
  id: string;
  name: string;
  memberCount: number;
  createdAt: string;
}

export interface AuditLogEntry {
  id: string;
  actorId: string | null;
  actorName: string;
  action: string;
  targetId: string | null;
  targetLabel: string | null;
  detail: string | null;
  createdAt: string;
}

export type HolidayRuleType = 'FIXED' | 'NTH_WEEKDAY' | 'EASTER_OFFSET';

export interface HolidayRule {
  id: string;
  title: string;
  ruleType: HolidayRuleType;
  month: number | null;
  day: number | null;
  weekday: number | null;
  ordinal: number | null;
  offsetDays: number | null;
  createdAt: string;
  // Only present on the list() response (server computes it fresh each
  // time) - the soonest occurrence on or after today, ISO date or null for
  // a malformed row.
  nextOccurrence?: string | null;
}

// Owner-only app-update feature (PLANNING.md #15).
export interface UpdateVersionInfo {
  sha: string | null;
  shortSha: string | null;
  tag: string | null;
  dirty: boolean;
}
export interface UpdateJobStatus {
  inProgress: boolean;
  lastResult: string | null;
  lastRanAt: string | null;
}
export interface UpdateSettings {
  updateChannel: 'stable' | 'latest';
  autoCheckEnabled: boolean;
  autoApplyEnabled: boolean;
  autoCheckHour: number;
  lastCheckedAt: string | null;
  lastKnownLatest: string | null;
  lastUpdateResult: string | null;
  lastUpdateAt: string | null;
  previousCommit: string | null;
}
export interface UpdateStatus {
  version: UpdateVersionInfo | null;
  job: UpdateJobStatus | null;
  settings: UpdateSettings;
  // Set when the server just re-checked against the commit history: true only if
  // the latest really is newer than what is running. null/absent = use the
  // cached comparison.
  updateAvailable?: boolean | null;
}

export type HolidayRuleInput = Omit<HolidayRule, 'id' | 'createdAt'>;

export interface GoogleCalendar {
  googleAccountId: string;
  googleCalendarId: string;
  name: string;
  color?: string;
  primary: boolean;
}

export interface SharedCalendar {
  id: string;
  name: string;
  color?: string;
  image?: string | null;
  googleCalendarId?: string;
  shareCount?: number;
  sharedByMe?: boolean;
  source?: 'google' | 'local' | 'holiday';
  locationId?: string | null;
  // Set on a calendar that follows an iCal/ICS link (read-only, refreshed by the server).
  // Never carries the link itself, only its host name and how the last refresh went.
  subscription?: { host: string | null; syncedAt: string | null; status: string | null } | null;
  // Google calendars only - which locations it's explicitly shared to.
  // Empty/absent = whole family. See PLANNING.md §16.
  locationIds?: string[];
}

export interface LocalCalendarInput {
  name: string;
  color?: string;
  image?: string | null;
  locationId?: string | null;
}

export interface LocalEventInput {
  title: string;
  description?: string;
  location?: string;
  allDay?: boolean;
  start: string;
  end: string;
}

export interface CalEvent {
  id: string;
  uid: string;
  calendarId: string;
  calendarColor?: string;
  calendarName?: string;
  ownerName?: string;
  ownerAvatar?: string;
  title?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
  location?: string;
  description?: string;
  addedByUserId?: string;
  addedByName?: string;
}

// Mirrors the Google Calendar event resource shape closely enough to build
// all-day, multi-day, and timed events from one form.
export interface EventInput {
  summary: string;
  start: { date?: string; dateTime?: string; timeZone?: string };
  end: { date?: string; dateTime?: string; timeZone?: string };
  location?: string;
  description?: string;
}

// #9 - HOME needs presenceLocationId to mean anything once there's more
// than one household; AWAY/VACATION never carry a location.
export type PresenceStatus = 'HOME' | 'AWAY' | 'VACATION';

export interface Member {
  id: string;
  displayName: string;
  role: string;
  avatar?: string;
  hasPin?: boolean;
  colorTheme?: string;
  email?: string;
  tokensDisabled?: boolean;
  simpleMode?: boolean;
  kidView?: boolean;
  allowanceTokens?: number;
  birthday?: string | null; // YYYY-MM-DD
  disabledPermissions?: string[];
  username?: string | null;
  active?: boolean; // instance-owner lockout switch (owner member lists only)
  pinDisabled?: boolean; // kid-only: PIN capability turned off entirely (can't have one)
  // Person-level freeze bank - manually granted, awarded, or won; see
  // StreakFreezeService. Separate from any chore's own earned bank.
  bonusStreakFreezes?: number;
  presenceStatus?: PresenceStatus;
  presenceLocationId?: string | null;
  presenceUpdatedAt?: string | null;
}

export interface MyPresence {
  status: PresenceStatus;
  locationId: string | null;
  updatedAt: string | null;
  locations: Array<{ id: string; name: string }>;
}

export interface UnlockResult {
  token: string;
  user: {
    id: string;
    displayName: string;
    role: string;
    avatar?: string;
    colorTheme?: string;
    presenceStatus?: PresenceStatus;
    presenceLocationId?: string | null;
  };
}

// Kiosk-identifiable per-person full page theme ("micro-theme") - swaps the
// whole palette (bg/surface/text/border/tags), not just an accent color. Keep
// in sync with COLOR_THEMES in server/src/users/users.service.ts.
export const COLOR_THEMES: { id: string; label: string; swatch: string }[] = [
  { id: 'meadow', label: 'Meadow', swatch: '#4e7a4c' },
  { id: 'ocean', label: 'Ocean', swatch: '#2a7bb8' },
  { id: 'ember', label: 'Ember', swatch: '#c85c3a' },
  { id: 'lavender', label: 'Lavender', swatch: '#7254c8' },
  { id: 'slate', label: 'Slate', swatch: '#3a5a8a' },
  { id: 'rose', label: 'Rose', swatch: '#b84878' },
  { id: 'sand', label: 'Sand', swatch: '#a07840' },
  { id: 'mint', label: 'Mint', swatch: '#2a9a78' },
  { id: 'midnight', label: 'Midnight', swatch: '#4a6ab8' },
  { id: 'stone', label: 'Stone', swatch: '#6b6b64' },
  { id: 'crimson', label: 'Crimson', swatch: '#c23b3b' },
  { id: 'teal', label: 'Teal', swatch: '#1f8f8f' },
  { id: 'amber', label: 'Amber', swatch: '#c9932e' },
  { id: 'indigo', label: 'Indigo', swatch: '#5750c8' },
];

// Shown next to a role anywhere it appears - profile switchers, the family
// member list in Settings, invite rows. Values are Lucide icon names (see
// LucideIcon.tsx), rendered via <LucideIcon name={ROLE_ICON[role]} slot={ROLE_SLOT[role]}/>
// so a family/platform icon-slot override (Settings -> Icons) can replace it.
export const ROLE_ICON: Record<string, string> = {
  OWNER: 'crown',
  FAMILY_MANAGER: 'key',
  ADULT: 'user',
  KID: 'baby',
};

export const ROLE_SLOT: Record<string, string> = {
  OWNER: 'role.owner',
  FAMILY_MANAGER: 'role.familyManager',
  ADULT: 'role.adult',
  KID: 'role.kid',
};

// Human-readable label for a role - needed anywhere a role gets displayed
// as text, since the raw enum value (FAMILY_MANAGER) doesn't read as UI copy.
export const ROLE_LABEL: Record<string, string> = {
  OWNER: 'Owner',
  FAMILY_MANAGER: 'Family Manager',
  ADULT: 'Adult',
  KID: 'Kid',
};

export interface DisplaySettings {
  familyId: string;
  defaultCalendarIds: string[];
  enabledFeatures: string[];
  theme: string;
}

export interface ChecklistItem {
  id: string;
  label: string;
  sort: number;
  required: boolean;
}

export interface ChoreInstance {
  id: string;
  dueDate: string;
  status: 'OPEN' | 'PENDING' | 'APPROVED' | 'REJECTED' | 'MISSED' | 'SKIPPED';
  completedAt?: string;
  claimedByUserId?: string | null;
  checks: Array<{ checklistId: string }>;
  hasProof?: boolean; // photo attached (fetch via proofImage())
  // Adults only - the server omits this entirely for a kid's session.
  approvedByUser?: { id: string; displayName: string } | null;
  // Set once an adult uses the optional "add a bonus" action on this
  // instance (only possible once it's APPROVED) - null/undefined = not
  // given yet, so the 🎁 button still shows.
  bonusGrantedAt?: string | null;
  // Set when an adult dismisses this instance off the "Ready for a bonus?"
  // panel ("no thanks, not this one") - same suppression effect as
  // bonusGrantedAt, just without actually granting anything.
  bonusDismissedAt?: string | null;
}

// One row of the adults-only "did this actually work right" activity log -
// every occurrence of every chore (or one chore's, with choreId), unlike the
// main chore list's per-chore 5-row cap.
export interface ChoreHistoryEntry {
  id: string;
  choreId: string;
  choreTitle: string;
  status: 'OPEN' | 'PENDING' | 'APPROVED' | 'REJECTED' | 'MISSED' | 'SKIPPED';
  dueDate: string;
  completedAt: string | null;
  claimedByUserId: string | null;
  claimedByName: string | null;
  approvedByUser: { id: string; displayName: string } | null;
  // Who the chore belongs to, so an adult can pick the right person when
  // marking a missed occurrence done after the fact.
  choreAssignmentType: 'SPECIFIC' | 'ANYONE';
  assigneeIds: string[];
}

// One entry in a chore's settings-change audit trail (create/edit/delete,
// who did it) - distinct from ChoreHistoryEntry above, which is per-occurrence
// activity (completed/approved), not a record of who changed what setting.
export interface ChoreAuditEntry {
  id: string;
  actorId: string | null;
  actorName: string;
  action: string;
  targetId: string | null;
  targetLabel: string | null;
  detail: string | null;
  createdAt: string;
}

// A chore that's since been deleted - just enough to pick it in
// ChoreAuditPanel's dropdown and pull its (still-recorded) audit trail by id.
export interface DeletedChore {
  id: string;
  title: string;
  deletedAt: string;
}

export interface PendingWheel {
  id: string;
  minTokens: number;
  maxTokens: number;
  slotCount?: number | null;
  reason: string;
  style: 'WHEEL' | 'MYSTERY_BOX' | 'SCRATCH_CARD' | 'SLOT_MACHINE' | 'DICE_ROLL' | 'COIN_FLIP' | 'GIFT_BOX' | 'PLINKO';
}

export interface SpinResponse {
  wonKind: 'TOKENS' | 'PRIZE';
  amount?: number;
  min?: number;
  max?: number;
  prize?: { name: string; icon: string | null } | null;
  reason?: string;
}

export interface MealPlanEntry {
  id: string;
  locationId?: string | null; // null = family-wide
  date: string; // YYYY-MM-DD
  title: string;
  notes?: string | null;
  isEatingOut?: boolean;
  eatOutPlaceId?: string | null;
  eatOutPlaceName?: string | null; // null while isEatingOut but nobody's picked/spun a place yet
}

export interface EatOutPlace {
  id: string;
  locationId?: string | null; // null = family-wide
  name: string;
  notes?: string | null;
}

export interface GroceryItem {
  id: string;
  locationId?: string | null; // null = family-wide
  label: string;
  checked: boolean;
  createdAt: string;
}

export interface CountdownEntry {
  id: string;
  locationId?: string | null; // null = family-wide
  title: string;
  emoji: string;
  date: string; // YYYY-MM-DD
}

export interface AnnouncementEntry {
  id: string;
  locationId?: string | null; // null = family-wide
  text: string;
  createdAt: string;
  expiresAt?: string | null;
}

export interface ChoreAssigneeRef {
  userId: string;
  user: { id: string; displayName: string; avatar?: string };
}

export interface Chore {
  id: string;
  title: string;
  tokenValue: number;
  recurrenceRule?: string;
  dayOfWeek?: number | null;
  daysOfWeek?: number[] | null;
  // EACH (default): every picked day is its own separate occurrence. ANY:
  // the picked days share ONE occurrence per period, completable on any
  // one of them - see ChoresPanel's day-picker toggle.
  daysOfWeekMode?: 'EACH' | 'ANY';
  dueTime?: string | null;
  assignmentType: 'SPECIFIC' | 'ANYONE';
  assignees: ChoreAssigneeRef[];
  // timezone here (already returned by the server, just not typed before) -
  // "due today" for this chore has to mean today in its own location's
  // zone, not the viewing device's.
  location?: { id: string; name: string; timezone?: string } | null;
  // Adults only - who set this chore up (the server strips it for kids).
  createdBy?: { id: string; displayName: string } | null;
  checklist: ChecklistItem[];
  instances: ChoreInstance[];
  allowLate: boolean;
  allowSkip: boolean;
  autoApprove: boolean;
  requireProof: boolean;
  firstFinisherBonus: number;
  streakFreezes: number;
  latePenaltyPercent: number;
  currentStreak: number;
  bestStreak: number;
  streakGoal?: number | null;
  streakBonusTokens: number;
  useWheelForBonus: boolean;
  streakGameType?: string | null; // pinned reward game for the streak bonus; null = random
  // Never offer the 🎁 bonus for this chore, even while the family-wide
  // toggle is on - an adult's permanent per-chore exclude.
  bonusExcluded?: boolean;
}

export interface Balance {
  userId: string;
  balance: number;
  earned?: number; // lifetime positive total - XP for the level badge
  spent?: number; // lifetime negative total (positive number), same invariant dollar units as earned
}

export type NotifyChannel = 'inapp' | 'push' | 'email';
export interface NotifyPrefs {
  kid?: Record<string, Partial<Record<string, NotifyChannel[]>>>; // kidUserId -> type -> channels
  global?: Partial<Record<string, NotifyChannel[]>>; // type -> channels
}
export interface NotifyPrefsResult {
  prefs: NotifyPrefs;
  notifyByEmail: boolean;
  kidScopedTypes: string[];
  globalTypes: string[];
}

export interface AppNotification {
  id: string;
  userId: string;
  type: string;
  title: string;
  body?: string | null;
  link?: string | null;
  createdAt: string;
  readAt?: string | null;
  user?: { id: string; displayName: string }; // present in the family-wide activity view
}

export interface Rule {
  id: string;
  text: string;
  targetUserId: string | null; // null = shared, visible to every kid
  targetUserName: string | null;
  createdAt: string;
}

export type PoolEntry =
  | { kind: 'TOKENS'; min: number; max: number; weight?: number }
  | { kind: 'PRIZE'; prizeId: string; weight?: number }
  | { kind: 'STREAK_FREEZE'; min: number; max: number; weight?: number };

export type GameType = 'WHEEL' | 'MYSTERY_BOX' | 'SCRATCH_CARD' | 'SLOT_MACHINE' | 'DICE_ROLL' | 'COIN_FLIP' | 'GIFT_BOX' | 'PLINKO';

// ---------- Mini-games (PLANNING.md §18) ----------

// Per-gameType settings (step count, time limit, difficulty, misses allowed,
// ...) - deliberately untyped here, same free-form-Json spirit as PoolEntry
// is typed but the settings around it aren't. Each game component owns its
// own shape for this.
export type MiniGameConfig = Record<string, unknown>;

export interface MiniGameCatalogItem {
  id: string;
  name: string;
  icon: string | null;
  description: string | null;
  gameType: string;
  configJson: MiniGameConfig;
  poolJson: PoolEntry[];
  loseTokenValue: number;
  partialCreditEnabled: boolean;
  partialCreditPerStep: number;
  createdAt: string;
}

// One PENDING/IN_PROGRESS play session - a grant or a purchase, same shape
// either way once it reaches this point (see PLANNING.md §18).
export interface MiniGamePlaySession {
  id: string;
  status: 'PENDING' | 'IN_PROGRESS';
  game: { name: string; icon: string | null; description: string | null; gameType: string };
  drawnResult: { kind: 'TOKENS'; amount: number } | { kind: 'PRIZE'; prizeId: string } | { kind: 'STREAK_FREEZE'; amount: number };
  config: MiniGameConfig;
}

export interface MiniGamePlayResult {
  won: boolean;
  tokensAwarded: number;
  prizeWonId: string | null;
  drawnResult: MiniGamePlaySession['drawnResult'];
}

export interface PublishedMiniGameTierItem {
  id: string;
  label: string;
  priceTokens: number;
  configJson: MiniGameConfig;
  poolJson: PoolEntry[];
  loseTokenValue: number;
  partialCreditEnabled: boolean;
  partialCreditPerStep: number;
  sort: number;
}

export interface PublishedMiniGameItem {
  id: string;
  active: boolean;
  createdAt: string;
  purchaseLimitCount: number;
  purchaseLimitPeriod: 'DAY' | 'WEEK' | 'MONTH';
  miniGame: { name: string; icon: string | null; description: string | null; gameType: string };
  tiers: PublishedMiniGameTierItem[];
  // Kid-shop context only (api.miniGameShop) - how many of THIS viewer's own
  // purchases of this game count against the limit right now.
  purchasesUsed?: number;
  purchasesRemaining?: number;
}

export interface MiniGameInput {
  name: string;
  icon?: string | null;
  description?: string | null;
  gameType: string;
  config: MiniGameConfig;
  pool: PoolEntry[];
  loseTokenValue?: number;
  partialCreditEnabled?: boolean;
  partialCreditPerStep?: number;
}

export interface MiniGamePurchaseRecord {
  id: string;
  userId: string;
  userDisplayName: string;
  tierLabel: string;
  status: 'PENDING' | 'IN_PROGRESS' | 'PLAYED' | 'FORFEITED';
  won: boolean | null;
  pricePaid: number;
  tokensAwarded: number | null;
  createdAt: string;
  playedAt: string | null;
}

export interface MiniGameTierInput {
  label: string;
  priceTokens: number;
  config: MiniGameConfig;
  pool: PoolEntry[];
  loseTokenValue?: number;
  partialCreditEnabled?: boolean;
  partialCreditPerStep?: number;
}

// ---------- Learning games (PLANNING.md §19) ----------
export const EDU_SUBJECTS = ['MATH', 'READING', 'SCIENCE', 'SPELLING', 'LOGIC', 'SOCIAL', 'BIOLOGY'] as const;
export type EduSubject = (typeof EDU_SUBJECTS)[number];

export interface EduGradeRow {
  userId: string;
  displayName: string;
  subjects: Record<EduSubject, number>;
}

export interface ChoreBonusSettings {
  // Off by default - a family-wide toggle, no per-chore setting. Most
  // approvals never touch this at all even once it's on.
  enabled: boolean;
  pool: PoolEntry[]; // empty = the pool-draw option isn't offered yet; flat bonus tokens still work either way
}

export interface LearningGamesSettings {
  tokensPerCorrect: number;
  bonusPool: PoolEntry[];
  // null (default) = no cap - every family's behavior before this setting
  // existed. Set = how many REWARDED sessions/day (any subject combined) a
  // kid can complete before payout stops for the rest of the day - see
  // EduSession.practiceOnly.
  dailySessionCap: number | null;
}

// Optional word-problem illustration - rendered by QuestionVisual.tsx as
// hand-drawn SVG icons (apple/star/cookie/balloon), not emoji or the site's
// icon-substitution system. 'count' = one group of N icons; 'combine' = two
// groups with a + between them (Sam has A apples, gets B more...).
export type EduQuestionVisual =
  | { kind: 'count'; item: 'apple' | 'star' | 'cookie' | 'balloon'; n: number }
  | { kind: 'combine'; item: 'apple' | 'star' | 'cookie' | 'balloon'; a: number; b: number };

// Photo/audio attached to a question - paths are relative to the site root
// ("learning/img/lion.webp"), see web/public/learning/CREDITS.md. For an
// IMAGE_CHOICE question `choiceImages[i]` is the picture for `choices[i]`
// (the choices themselves are just labels like "A"/"B" shown as badges).
export interface EduQuestionMedia {
  image?: string;
  audio?: string;
  alt?: string;
  choiceImages?: string[];
  choiceAlts?: string[];
}

export type EduQuestionType = 'MULTIPLE_CHOICE' | 'TEXT_INPUT' | 'IMAGE_CHOICE';

export interface EduQuestionForPlay {
  id: string;
  type: EduQuestionType;
  prompt: string;
  choices: string[] | null; // answer is never sent to the client
  visual: EduQuestionVisual | null;
  media?: EduQuestionMedia | null;
}

export interface EduSessionStart {
  sessionId: string;
  subject: EduSubject;
  grade: number;
  // Usually BLOCK_A (a fresh session), but startSession resumes whatever
  // was already in flight for this subject instead of dealing a new hand -
  // BREAK or BLOCK_B here means "pick back up where you left off," not
  // "here's a brand new set." BREAK carries no questions (the arcade break
  // has none); the client picks a break game same as a normal block-A finish.
  phase: 'BLOCK_A' | 'BREAK' | 'BLOCK_B';
  questions: EduQuestionForPlay[];
  // Running total from before this resume, if any - so the "N so far"
  // display picks up where it left off instead of visibly resetting to 0.
  tokensAwarded: number;
  // Set once, before the first question - true means today's rewarded-
  // session cap is already used up, so this one plays completely
  // normally (still tracks progress/mastery) but won't pay any tokens no
  // matter how it goes. Told upfront so the "N so far" counter never
  // promises something that won't land.
  practiceOnly: boolean;
  // NORMAL, or REVIEW = "Explore & Review" (top of the ladder: only unseen /
  // still-wrong questions, half pay, no perfect bonus).
  // HUNT = Monster Hunt: replaying a grade below the kid's own to befriend its
  // monster, paying `payPct`% of the normal rate (0 = free) on newly mastered questions.
  mode?: 'NORMAL' | 'REVIEW' | 'HUNT';
  payPct?: number;
  // Already befriended this grade's monster? Until then it stays a mystery
  // (no name, no art) everywhere the client would otherwise show it.
  monsterKnown?: boolean;
  // Right answers already given in a resumed session (so the hit meter
  // picks up where it left off).
  correctSoFar?: number;
}

export interface EduAnswerResult {
  correct: boolean;
  correctAnswer: string;
  tokensAwarded: number;
  phase: 'BLOCK_A' | 'BLOCK_B' | 'BREAK' | 'DONE';
  allCorrect?: boolean;
  bonusTokens?: number;
  bonusPrizeId?: string | null;
  // Set only on the DONE answer, only if mastering every active question in
  // this grade's bank just bumped the kid up a grade (LearningService.
  // maybePromote) - the new grade number, for a "leveled up!" banner.
  promotedTo?: number | null;
  // Echoes EduSessionStart.practiceOnly - the client already has this from
  // session start, but it's included here too for a result screen that
  // doesn't want to thread the original start-response through.
  practiceOnly?: boolean;
  mode?: 'NORMAL' | 'REVIEW' | 'HUNT';
  // Set only on the DONE answer: this session just befriended its grade's
  // monster (mastering the grade to the promotion bar).
  befriended?: boolean;
  befriendedGrades?: number[];
  // One-time token bonus per newly befriended grade (already paid).
  monsterBonus?: Record<number, number>;
  // The session grade's monster: mastered so far vs. the bar that befriends it.
  monsterMastered?: number;
  monsterTarget?: number;
  // Right answers in the whole session, and whether this grade's monster was
  // already a friend from an earlier session.
  correctCount?: number;
  alreadyFriend?: boolean;
  // DONE answer only: exactly one wrong in a rewarded session - offer the
  // Redemption Round bonus question.
  redemptionOffer?: boolean;
}

export interface EduRedemptionStart {
  ok: boolean;
  question?: EduQuestionForPlay;
}

export interface EduRedemptionResult {
  correct: boolean;
  correctAnswer: string;
  tokensAwarded: number;
  bonusTokens: number;
  bonusPrizeId: string | null;
  promotedTo: number | null;
}

export interface EduSticker {
  subject: string;
  grade: number;
  earnedAt: string;
}
export interface EduStickerBook {
  earned: number;
  total: number;
  stickers: EduSticker[]; // newest first
  slots: { subject: string; grade: number }[];
}

export interface EduMonster {
  subject: EduSubject;
  grade: number;
  befriended: boolean;
  masteredPct: number; // 0-100 of that grade's bank mastered - drives the monster's stage
  mastered: number; // questions mastered at that grade
  target: number; // mastered count that befriends it (the promotion bar)
  where: 'below' | 'now' | 'above'; // vs the grade the kid is in now
  huntPayPct: number; // Monster Hunt pay, % of normal (0 = free)
  huntable: boolean; // below their grade with something left to master
}

export interface EduAdvanceResult {
  phase: 'BLOCK_B';
  questions: EduQuestionForPlay[];
}

export interface EduWrongQuestion {
  id: string;
  type: EduQuestionType;
  prompt: string;
  choices: string[] | null;
  media?: EduQuestionMedia | null;
  correctAnswer: string;
  attempts: number;
}

export interface EduSubjectProgress {
  grade: number;
  bankSize: number;
  masteredCount: number;
  wrongCount: number;
  untriedCount: number;
  // Mastered count needed to move up a grade (90% of the bank) - progress bars
  // scale to this so a full bar means "ready for the next grade".
  promoteAt?: number;
  // Top of the ladder but unseen/still-wrong questions exist at or below this
  // grade: the subject plays as "Explore & Review" instead of locking.
  reviewAvailable?: number;
  accuracyPct: number | null; // null = never attempted anything at this grade
  // Mastered every active question at this grade with nothing at the next
  // grade to promote into yet - startSession refuses a new session in this
  // state; the client greys out Play and shows a "mastered for now" badge
  // instead of letting a kid tap into what would just get rejected.
  locked: boolean;
  wrongQuestions: EduWrongQuestion[];
}

export interface EduRecentSession {
  id: string;
  subject: EduSubject;
  grade: number;
  status: 'BLOCK_A' | 'BREAK' | 'BLOCK_B' | 'DONE' | 'ABANDONED';
  correctCount: number;
  totalCount: number;
  tokensAwarded: number;
  allCorrect: boolean;
  startedAt: string;
  finishedAt: string | null;
}

export interface EduProgress {
  userId: string;
  displayName: string;
  subjects: Record<EduSubject, EduSubjectProgress>;
  recentSessions: EduRecentSession[];
  monsters?: EduMonster[];
}

// ---- Question bank admin (owner-only - LearningQuestionsPanel) ----

export interface EduQuestionRow {
  id: string;
  subject: EduSubject;
  grade: number;
  type: EduQuestionType;
  prompt: string;
  active: boolean;
  isCustom: boolean; // true = an owner added/edited it; false = original seed content
  answeredByCount: number; // >0 blocks a real delete - deactivate instead
  hasPhoto?: boolean;
  hasSound?: boolean;
}

export interface EduQuestionDetail {
  id: string;
  subject: EduSubject;
  grade: number;
  type: EduQuestionType;
  prompt: string;
  choices: string[] | null;
  answer: string;
  acceptedAnswers?: string[];
  media?: EduQuestionMedia | null;
  active: boolean;
  isCustom: boolean;
  answeredByCount: number;
}

export interface EduQuestionInput {
  subject: EduSubject;
  grade: number;
  type: EduQuestionType;
  prompt: string;
  choices?: string[];
  answer: string;
  acceptedAnswers?: string[];
  // undefined = leave media as is (edit), null = remove it all.
  media?: EduQuestionMediaInput | null;
  active?: boolean;
}

export interface EduQuestionMediaInput {
  image?: string | null;
  audio?: string | null;
  alt?: string | null;
  choiceImages?: string[] | null;
  choiceAlts?: string[] | null;
}

export interface EduMediaUpload {
  id: string;
  kind: 'IMAGE' | 'AUDIO';
  path: string; // store this in the question's media ("api/learning/media/<id>")
  bytes: number;
  width: number | null;
  height: number | null;
  durationMs: number | null;
}

export interface AwardCatalogItem {
  id: string;
  wheelMin?: number;
  wheelMax?: number; // 0/undefined = no wheel
  // #5 Pool reward type - mutually exclusive with the wheel range above.
  pool?: PoolEntry[] | null;
  gameType?: GameType | null; // pinned, or null = "surprise me"
  slotCount?: number | null;
  name: string;
  icon: string | null;
  description: string | null;
  defaultTokenValue: number;
  defaultStreakFreezeValue: number;
  grantCount: number;
}

// An award this person hasn't been shown the celebration popup for yet.
export interface UnseenAward {
  id: string; // grant id
  awardName: string;
  icon: string | null;
  description: string | null;
  note: string | null;
  grantedByName: string;
  tokenValue: number;
  streakFreezeValue: number;
  hasGame: boolean; // a reward game came with it and is still waiting to be played
  createdAt: string;
}

export interface EarnedAwardGrant {
  id: string;
  note: string | null;
  createdAt: string;
  grantedByName: string;
}

export interface EarnedAward {
  id: string;
  name: string;
  icon: string | null;
  description: string | null;
  count: number;
  // Every individual time this was given, newest first - a kid earning the
  // same award repeatedly can have a different note (or none) each time.
  grants: EarnedAwardGrant[];
}

export interface AwardGrantHistoryItem {
  id: string;
  award: { id: string; name: string; icon: string | null };
  user: { id: string; displayName: string };
  grantedBy: { id: string; displayName: string };
  note: string | null;
  tokenValue: number;
  streakFreezeValue: number;
  createdAt: string;
}

export interface DisplayTokenInfo {
  id: string;
  label?: string;
  displayConfigId?: string | null;
  createdAt: string;
  revokedAt?: string | null;
}

export interface MintedToken {
  id: string;
  label?: string;
  token: string;
}

export interface InviteInfo {
  id: string;
  role: string;
  label?: string;
  email?: string | null;
  createdAt: string;
  acceptedAt?: string | null;
  expiresAt?: string | null;
}

export interface MintedInvite {
  id: string;
  role: string;
  label?: string;
  email?: string | null;
  token: string;
  sentTo?: string;
}

// Icon-overhaul (2026-08) - see server IconsService.effective. Sparse: a slot
// with no entry means "render its own hardcoded default." `familySlots`/
// `appSlots` are the raw override layers so the Settings UI can show
// "inherited" vs "overridden" and reset one.
export interface SlotPick {
  iconKey: string;
  iconSet: string;
}
export interface IconSettingsResponse {
  effective: Record<string, SlotPick>;
  familySlots: Record<string, SlotPick>;
  appSlots: Record<string, SlotPick>;
}

export interface FamilySettings {
  id: string;
  name: string;
  tokenName: string;
  tokenIcon: string;
  tokenValueUsd: number;
  choreWord: string;
  // Evening "mark your chores" reminder (off until a family turns it on).
  choreReminderEnabled: boolean;
  choreReminderTime: string; // HH:MM, family local time
  // Family-level feature switches - stored as the DISABLED list so new
  // features default on. See FEATURE_TREE.
  disabledFeatures: string[];
  // Which sound plays for which action slot (#1) - see SOUND_SLOTS in
  // sounds.ts. A slot with no entry falls back to the default chime.
  soundAssignments: Record<string, { type: 'builtin' | 'custom'; id: string }>;
  // #8 - roughly how often (days) an eligible kid gets a surprise reward
  // game, on average. Only matters while the surpriseReward sub-feature is on.
  surpriseRewardDays: number;
  // Chore-streak milestone bonus wheel's reward range - rescales along with
  // everything else in Token scale (PLANNING.md §17).
  streakWheelMin: number;
  streakWheelMax: number;
  // Which reveal game plays for it - one of GAME_TYPES (rewardGames.ts), or
  // null = "surprise me" (random each time).
  streakWheelGameType: string | null;
}

// PLANNING.md §17 - preview of a token rescale, computed read-only by the
// exact same math commit() actually runs, so it can never drift from what
// committing would do.
export interface TokenScalePreviewMember {
  userId: string;
  displayName: string;
  balanceBefore: number;
  balanceAfter: number;
  rebaseDelta: number;
  // Had a real balance that would round down to next-to-nothing - scaling
  // DOWN hard enough loses all resolution. Doesn't block anything.
  crushWarning: boolean;
}
export interface TokenScalePreview {
  oldTokenValueUsd: number;
  newTokenValueUsd: number;
  factor: number;
  // false = the ratio doesn't divide evenly either direction (e.g. $0.35/
  // token) - rounding drift is unavoidable. Doesn't block anything either.
  cleanRatio: boolean;
  members: TokenScalePreviewMember[];
  affected: { chores: number; prizes: number; awards: number; unplayedGames: number };
}

export interface TokenScaleEvent {
  id: string;
  actorName: string;
  oldTokenValueUsd: number;
  newTokenValueUsd: number;
  factor: number;
  createdAt: string;
}

export interface CustomSound {
  id: string;
  label: string;
  dataUri: string;
  createdAt: string;
}

// Everything a family can turn off wholesale (Family Settings > Features),
// as a tree: 5 top-level modules, each with the sub-features that already
// existed as a flat list before this - see MEMORY/the 2026-08 nav+features
// reorg. `requires` names another TOP-LEVEL id that must also be on -
// checked the same way a tree parent is (see featureAncestors below) so a
// child can depend on a sibling's parent without being nested under it
// (Store isn't a child of Tokens - it just doesn't work without it).
export interface FeatureNode {
  id: string;
  label: string;
  help: string;
  requires?: string;
  children?: FeatureNode[];
}

export const FEATURE_TREE: FeatureNode[] = [
  {
    id: 'tokens',
    label: 'Tokens',
    help: 'The reward currency itself - balances, ledger, give/take. Off hides every token balance and action everywhere, including the kiosk.',
    children: [
      { id: 'levels', label: 'Levels & XP', help: 'Level badges from lifetime tokens earned - spending never lowers it.' },
      { id: 'leaderboard', label: 'Kid leaderboard', help: 'Ranks kids by level on the Profiles page. Off if sibling comparison is not something you want.' },
      { id: 'allowance', label: 'Weekly allowance', help: 'Automatic weekly token grants per person (set in Family).' },
      { id: 'digest', label: 'Weekly digest', help: 'Sunday-evening summary of chores done and tokens earned, sent to adults.' },
      {
        id: 'surpriseReward',
        label: 'Surprise rewards',
        help: 'A rare, unscheduled reward game - off by default, since a random token grant nobody asked for is a bad surprise in the wrong direction.',
      },
    ],
  },
  {
    id: 'chores',
    label: 'Chores',
    help: 'The task/chore system. Off removes Chores from the nav, the kiosk chores panel, and every chore entry on the calendar/agenda.',
    children: [
      { id: 'photoProof', label: 'Photo proof', help: 'Chores can require a photo before a kid can mark them done.' },
      { id: 'streakFreeze', label: 'Streak freezes', help: 'Each streak milestone banks a freeze (max 3) that absorbs one missed day.' },
      {
        id: 'bonusWheel',
        label: 'Bonus wheel',
        help: 'Extra tokens on every streak milestone - set the range and which game plays below.',
        requires: 'tokens',
      },
    ],
  },
  {
    id: 'store',
    label: 'Store',
    help: 'The Store page: prizes, quick passes (time and permissions bought by the unit), the hidden prize pool, kid wishlist requests with their history, and redemptions.',
    requires: 'tokens',
  },
  {
    id: 'awards',
    label: 'Awards',
    help: 'The award catalog and give-it flow, found on Profiles > Awards. Independent of Tokens: an award can be a pure badge with no token value.',
  },
  {
    id: 'miniGames',
    label: 'Games',
    help: 'Skill-based mini-games under Play > Games - hand one to a kid directly, or publish it for kids to buy a play with their own tokens.',
    requires: 'tokens',
  },
  {
    id: 'learningGames',
    label: 'Learning games',
    help: 'Grade-level quiz sessions under Play > Learning (math, reading, science, spelling, logic, social studies) with a subject-specific arcade break - tokens per correct answer, bonus for a perfect session.',
    requires: 'tokens',
  },
  {
    id: 'household',
    label: 'Household',
    help: 'The whole Household page - off hides the page, its nav link, and the kiosk\'s "Tonight" banner entirely.',
    children: [
      { id: 'meals', label: 'Dinner plans', help: "Plan dinners (incl. the eat-out picker); the kiosk shows tonight's meal." },
      { id: 'grocery', label: 'Grocery list', help: 'Shared list anyone can add to and check off.' },
      { id: 'countdowns', label: 'Countdowns', help: 'Birthday/vacation countdown widgets.' },
      { id: 'announcements', label: 'Announcements', help: 'Short family-wide notices on the kiosk.' },
      { id: 'rules', label: 'Rules', help: 'House rules, shared or per-kid.' },
    ],
  },
];

// Every real feature id in the tree, flattened - used to validate whatever
// gets written to disabledFeatures (server does the same) so a stray/typo'd
// string can't silently accumulate in that list forever.
export const ALL_FEATURE_IDS: string[] = FEATURE_TREE.flatMap((n) => [n.id, ...(n.children ?? []).map((c) => c.id)]);

// The set of ids a feature transitively depends on - its tree parent (if
// it's a child) plus whatever it `requires` (if anything). All of them have
// to be enabled for this one to actually do anything.
function featureAncestors(id: string): string[] {
  for (const node of FEATURE_TREE) {
    if (node.id === id) return node.requires ? [node.requires] : [];
    const child = node.children?.find((c) => c.id === id);
    if (child) return child.requires ? [node.id, child.requires] : [node.id];
  }
  return [];
}

// Per-kid ability switches (User.disabledPermissions) - adults manage them
// per member in Family & PINs; the server enforces them for KID roles.
export const KID_PERMISSIONS: Array<{ id: string; label: string }> = [
  { id: 'grocery', label: 'Add & check grocery items' },
  { id: 'store', label: 'Redeem prizes from the store' },
  { id: 'calendarAdd', label: 'Add calendar events' },
  { id: 'calendarShare', label: 'Share/unshare their own Google calendars (once connected)' },
];

export function kidPermissionEnabled(m: { role?: string; disabledPermissions?: string[] } | null | undefined, permission: string): boolean {
  if (!m || m.role !== 'KID') return true;
  return !(m.disabledPermissions ?? []).includes(permission);
}

export function familyFeatureEnabled(f: FamilySettings | null | undefined, feature: string): boolean {
  const disabled = f?.disabledFeatures ?? [];
  if (disabled.includes(feature)) return false;
  return featureAncestors(feature).every((a) => !disabled.includes(a));
}

// Level = XP badge derived from lifetime tokens EARNED (never reduced by
// spending). sqrt pacing: 1 at 0, 2 at 5, 3 at 20, 4 at 45, 5 at 80...
export function levelFor(earned: number): number {
  return Math.floor(Math.sqrt(Math.max(0, earned) / 5)) + 1;
}

// Naive English pluralization - good enough for a family-chosen word like
// "Chore" -> "Chores" or "Quest" -> "Quests"; families with an irregular word
// can just type the plural form they want with a trailing "s" already there.
export function pluralize(word: string): string {
  return word.endsWith('s') ? word : `${word}s`;
}

export interface FamilyLocation {
  id: string;
  name: string;
  timezone: string;
  users: Array<{ userId: string }>;
}

// Look of a display's screensaver (DisplayConfig.screensaver). Mirrors
// server/src/display/screensaver-settings.ts - keep the two in step.
export type ScreensaverOrder = 'shuffle' | 'newest' | 'chronological';
export type ScreensaverTransition = 'fade' | 'slide' | 'kenburns' | 'none';
export type ScreensaverPosition = 'center' | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
export type ScreensaverWidgetId = 'logo' | 'clock' | 'date' | 'weather' | 'forecast' | 'today' | 'people' | 'tonight' | 'countdowns' | 'announcement';
export type ScreensaverAnchor = 'tl' | 't' | 'tr' | 'l' | 'c' | 'r' | 'bl' | 'b' | 'br';
export interface ScreensaverWidgetOptions {
  balances?: boolean;
  progress?: boolean;
  kidsOnly?: boolean;
  max?: number;
  days?: number;
  hour24?: boolean;
}
export interface ScreensaverWidgetPlacement {
  show: boolean;
  x: number; // percent of screen width
  y: number; // percent of screen height
  anchor: ScreensaverAnchor; // which point of the widget (x, y) refers to
  scale: number; // percent
  opts: ScreensaverWidgetOptions;
}
export type ScreensaverLayout = Record<ScreensaverWidgetId, ScreensaverWidgetPlacement>;
export interface ScreensaverSettings {
  mode: 'clock' | 'photos';
  background: { type: 'black' | 'color' | 'image'; color: string; imageId: string | null };
  albumIds: string[]; // [] = every album
  order: ScreensaverOrder;
  seed: string; // '' = this display's own id (kiosks get the resolved value)
  intervalSec: number;
  transition: ScreensaverTransition;
  fit: 'fit' | 'fill';
  dim: number;
  position: ScreensaverPosition;
  showClock: boolean;
  showWeather: boolean;
  showToday: boolean;
  layout: ScreensaverLayout;
  eventMode: boolean;
}
export type ScreensaverLayoutPatch = Partial<Record<ScreensaverWidgetId, Partial<Omit<ScreensaverWidgetPlacement, 'opts'>> & { opts?: ScreensaverWidgetOptions }>>;
export type ScreensaverPatch = Partial<Omit<ScreensaverSettings, 'background' | 'layout'>> & {
  background?: Partial<ScreensaverSettings['background']>;
  layout?: ScreensaverLayoutPatch;
};

// GET /display/people-glance - the screensaver's "people" widget.
export interface ScreensaverPerson {
  id: string;
  displayName: string;
  role: string;
  avatar: string | null;
  presenceStatus: string | null;
  balance: number | null; // null = tokens off for the family or this person
  done: number;
  total: number;
}
export interface ScreensaverPeopleGlance {
  choresOn: boolean;
  tokensOn: boolean;
  people: ScreensaverPerson[];
}

export interface ScreensaverPhotoInfo {
  id: string;
  albumId: string | null;
  width: number;
  height: number;
  takenAt: string | null;
  createdAt: string;
}
export interface ScreensaverUploadLinkInfo {
  id: string;
  albumId: string;
  albumName: string;
  expiresAt: string;
  uploadCount: number;
}
export interface ScreensaverSourceInfo {
  id: string;
  type: 'IMMICH' | 'FOLDER';
  name: string;
  albumId: string;
  albumName: string;
  baseUrl: string | null;
  externalAlbumId: string | null;
  lastSyncAt: string | null;
  lastStatus: string | null;
  syncing: boolean;
}
export interface ScreensaverSourcesOverview {
  sources: ScreensaverSourceInfo[];
  folder: { available: boolean; folders: string[] };
}
export interface ScreensaverLibrary {
  albums: Array<{ id: string; name: string; photoCount: number }>;
  backgrounds: ScreensaverPhotoInfo[];
  photoCount: number;
  limits: { photos: number; backgrounds: number };
}

export interface DisplayConfig {
  id: string;
  name: string;
  locationId: string | null;
  // null = automatically show whatever's shared to this display's location
  // (see PLANNING.md §16); an array is a fixed, explicit override.
  calendarIds: string[] | null;
  enabledFeatures: string[];
  theme: string;
  colorTheme: string;
  soundEffects: boolean;
  fontSize: FontSize;
  onScreenKeyboard: boolean;
  screensaverMinutes: number;
  weatherLocation: string | null;
  bedtimeStart: string | null;
  bedtimeEnd: string | null;
  screensaver: ScreensaverSettings;
}

// What the Settings page sends to PATCH /displays/:id - screensaver is a partial.
export type DisplayPatch = Partial<Omit<DisplayConfig, 'screensaver'>> & { screensaver?: ScreensaverPatch };

// The resolved config a kiosk renders (id may be null for legacy/default).
export interface ResolvedDisplayConfig {
  id: string | null;
  name: string;
  locationId: string | null;
  calendarIds: string[];
  enabledFeatures: string[];
  theme: string;
  colorTheme: string;
  soundEffects: boolean;
  fontSize: FontSize;
  onScreenKeyboard: boolean;
  screensaverMinutes: number;
  weatherLocation: string | null;
  bedtimeStart: string | null;
  bedtimeEnd: string | null;
  screensaver: ScreensaverSettings; // seed already resolved
}

// The kiosk screensaver's "at a glance" feed (GET /display/today). `date`
// (YYYY-MM-DD) is whichever day this actually is - today with its passed
// items dropped, or the next day with anything at all if today's now empty.
export interface DisplayTodaySummary {
  date: string;
  isToday: boolean;
  chores: Array<{ id: string; title: string; dueTime: string | null; status: string; assignedTo: string }>;
  events: CalEvent[];
}

export interface LedgerEntry {
  id: string;
  delta: number;
  reason: string;
  type: 'CHORE' | 'MANUAL' | 'PHYSICAL' | 'REDEEM' | 'STREAK_BONUS' | 'AWARD' | 'CO_VIEW';
  refId?: string | null;
  createdAt: string;
  // Adults only - the server omits this entirely for a kid's session.
  createdByName?: string;
  // delta * (the family's tokenValueUsd when this row was written) - an
  // invariant amount that doesn't move if the family's token scale changes
  // later (PLANNING.md §17). Divide by the family's CURRENT tokenValueUsd to
  // redisplay this entry as if it happened at today's scale. `REBASE` rows
  // (the scale-change adjustment itself) never appear here at all - the
  // server excludes them from every per-person ledger/activity list.
  dollarEquivalent: number;
}

// One row of the merged profile timeline (tokens + awards + purchases +
// streak freezes) - see TokensService.activity. `kind` picks the left-column
// icon client-side: TOKEN_* uses the family's own token icon, AWARD_BADGE
// uses that award's own icon (carried in `icon` below), REDEMPTION and
// FREEZE_* get a fixed icon each.
export interface ActivityEntry {
  id: string; // "<source>:<rowId>" - a real deletable TokenLedger row's id is everything after the first ':'
  kind: string;
  label: string;
  detail?: string | null;
  icon?: string | null;
  amount?: number;
  amountUnit?: 'TOKENS' | 'FREEZE';
  createdAt: string;
  createdByName?: string;
  // Adults only (same gate as createdByName) - who actually created this,
  // for the client-side "can I delete this one" check (self-created always
  // allowed; see tokens.service.deleteLedgerEntry for the full rule).
  createdById?: string;
}

// Same shape as ImageCropper's CropRect - duplicated here (rather than
// imported) so this file stays free of any React-component dependency.
export interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface StorePrize {
  id: string;
  name: string;
  description?: string | null;
  image?: string | null;
  // Which region of `image` shows on the store card - never applied to the
  // image itself (see Prize model comment). Null/absent = show the whole
  // thing (cover-fit) - same as a prize created before this existed.
  imageCrop?: CropRect | null;
  url?: string | null;
  realPrice?: string | number | null;
  tokenCost: number;
  type: 'ITEM' | 'EVENT' | 'PASS';
  scope: 'GLOBAL' | 'SPECIFIC';
  // 'STORE' (default, purchasable/visible to kids) or 'AWARD_ONLY' (hidden -
  // never shows in the kid-facing Store list, only reachable via a #5
  // reward-game pool).
  visibility?: 'STORE' | 'AWARD_ONLY';
  assignedUserIds: string[];
  location?: { id: string; name: string } | null;
  repeatable: boolean;
  archived: boolean;
  createdByName?: string | null;
  suggested: boolean;
  suggestedById?: string | null;
  suggestedByName?: string | null;
  // Wishlist lifecycle - null for a prize an adult added directly. A pending
  // request is `suggested` (and 'PENDING'); an approved one stays 'APPROVED'
  // as a record of where it came from. DENIED ones never come back from the
  // store list - they live in the request history (prizeRequests).
  suggestionStatus?: 'PENDING' | 'APPROVED' | 'DENIED' | null;
  // When the wishlist request was made (null for a prize that was never one).
  requestedAt?: string | null;
  // true (default) = normal request->approve queue; false = redeem()
  // resolves straight to FULFILLED, no adult action. Not PASS-exclusive but
  // that's the type it's really for.
  requiresApproval: boolean;
  // PASS type only - what one unit of quantity means, so the buy card/
  // confirm step can say "a 30 minute pass" or "3 cookies" instead of a
  // bare "x1". See schema.prisma's Prize model for the full contract.
  passUnitKind?: 'TIME' | 'COUNT' | null;
  passUnitMinutes?: number | null;
  passUnitLabel?: string | null;
  passUnitLabelPlural?: string | null;
  passDailyLimit?: number | null;
  passWeeklyLimit?: number | null;
  passMonthlyLimit?: number | null;
  // int[], 0=Sun..6=Sat - weekdays this pass can't be bought on. null/empty = no restriction.
  passBlockedDaysOfWeek?: number[] | null;
  // Kid-view only (undefined for an adult, or a PASS with no limit set) -
  // the tightest of whichever day/week/month limit currently applies, so
  // the buy stepper can cap itself instead of letting a request that's
  // guaranteed to be rejected go through.
  remainingNow?: number | null;
  // Server-computed like remainingNow - true iff today's weekday is in
  // passBlockedDaysOfWeek. The client never redoes this math itself (see
  // PassCard) - same reasoning as remainingNow, one source of truth.
  blockedToday?: boolean;
}

// One answered wishlist request, as the request-history endpoint returns it.
export interface PrizeRequest {
  id: string;
  name: string;
  description?: string | null;
  image?: string | null;
  imageCrop?: CropRect | null;
  url?: string | null;
  status: 'APPROVED' | 'DENIED';
  requestedAt: string;
  resolvedAt: string | null;
  resolvedByName: string | null;
  requestedById: string | null;
  requestedByName: string | null;
  tokenCost: number;
  // Approved and still in the store (not since archived or bought out).
  inStore: boolean;
}

export interface PrizeRequestPage {
  items: PrizeRequest[];
  hasMore: boolean;
  counts: { pending: number; approved: number; denied: number };
}

export type PrizeArchiveKind = 'ITEM' | 'PASS' | 'POOL';

export interface Redemption {
  id: string;
  prizeId: string;
  userId: string;
  status: 'REQUESTED' | 'APPROVED' | 'REJECTED' | 'FULFILLED';
  // 'PURCHASE' (default) or 'GAME' - a #5 reward game rolled this prize,
  // already auto-fulfilled, never enters the pending-approval queue.
  source?: 'PURCHASE' | 'GAME';
  requestedAt: string;
  usedAt?: string | null;
  // PASS type only (always 1 for ITEM/EVENT) - how many units this one
  // redemption bought.
  quantity: number;
  prize: {
    name: string;
    tokenCost: number;
    type: string;
    passUnitKind?: 'TIME' | 'COUNT' | null;
    passUnitMinutes?: number | null;
    passUnitLabel?: string | null;
    passUnitLabelPlural?: string | null;
  };
  user?: { id: string; displayName: string };
  // Adults only - the server omits this entirely for a kid's session.
  approvedByUser?: { id: string; displayName: string } | null;
  // Family members separately charged for watching/using this along with
  // whoever actually redeemed it - see chargeCoViewer below.
  coViewers?: { id: string; userId: string; displayName: string; tokens: number }[];
  // What was actually paid, from the REDEEM ledger entry - NOT prize.tokenCost
  // (that's the prize's current price, which drifts if it's changed since
  // this redemption happened). 0 for a #5 reward-game win (source: 'GAME') -
  // nothing was spent, it was won.
  tokensSpent: number;
}

export const BASE_URL = BASE;

// Image URL for a screensaver photo as seen from the Settings page (the
// signed-in session cookie authorizes it). The kiosk builds its own with the
// display token - see displayApi.ts.
export function screensaverPhotoUrl(id: string, size?: 'thumb'): string {
  return `${BASE}/display/screensaver/photo/${id}${size ? `?size=${size}` : ''}`;
}

// Fired on window whenever a notification's read state changes, so the Nav
// bell badge can refetch immediately instead of waiting for its next poll.
export const NOTIFICATIONS_CHANGED_EVENT = 'rhq:notifications-changed';

// Fired on window whenever opening a notification implies something else
// changed server-side (a new bonus wheel, a redemption's status, etc) - the
// main portal has no SSE stream the way the kiosk does, so without this a
// component that already mounted before the change happened (e.g. ChoresPanel
// sitting open when a wheel got granted) never refetches until an unrelated
// remount or a manual reload. Listeners: ChoresPanel (wheels + chores).
export const DATA_REFRESH_EVENT = 'rhq:data-refresh';
export const displayStreamUrl = `${BASE}/display/stream`;

export const api = {
  me: () => req<Me>('/auth/me'),
  members: () => req<Member[]>('/auth/members'),
  logout: () => req<{ ok: boolean }>('/auth/logout', { method: 'POST' }),
  setupStatus: () => req<{ needsSetup: boolean }>('/auth/setup'),
  familySetupStatus: () => req<FamilySetupStatus>('/family/setup-status'),
  registerLocal: (body: { displayName: string; email?: string; username?: string; password: string; inviteToken?: string; setupCode?: string }) =>
    req<{ ok: boolean }>('/auth/local/register', { method: 'POST', body: JSON.stringify(body) }),
  loginLocal: (body: { identifier: string; password: string }) =>
    req<{ ok: boolean }>('/auth/local/login', { method: 'POST', body: JSON.stringify(body) }),
  setLocalPassword: (userId: string, password: string, currentPassword?: string) =>
    req<{ ok: boolean }>(`/auth/local/${userId}/password`, { method: 'PUT', body: JSON.stringify({ password, currentPassword }) }),
  updateProfile: (body: Partial<{ displayName: string; username: string | null; email: string | null; avatar: string | null }>) =>
    req<Me>('/auth/me/profile', { method: 'PATCH', body: JSON.stringify(body) }),
  listGoogleAccounts: () => req<GoogleAccountInfo[]>('/auth/google/accounts'),
  disconnectGoogleAccount: (id: string) => req<{ ok: boolean }>(`/auth/google/accounts/${id}`, { method: 'DELETE' }),
  deleteMyAccount: () => req<{ ok: boolean }>('/users/me', { method: 'DELETE' }),
  createLocalMember: (body: { role: 'ADULT' | 'KID'; displayName: string; email?: string; username?: string; password?: string }) =>
    req<Member>('/auth/local/member', { method: 'POST', body: JSON.stringify(body) }),
  forgotPassword: (email: string) =>
    req<{ ok: boolean }>('/auth/local/forgot-password', { method: 'POST', body: JSON.stringify({ email }) }),
  resetPassword: (token: string, password: string) =>
    req<{ ok: boolean }>('/auth/local/reset-password', { method: 'POST', body: JSON.stringify({ token, password }) }),

  googleCalendars: () => req<GoogleCalendar[]>('/calendars/google'),
  googleAccountStatus: () => req<{ needsReconnect: boolean }>('/calendars/google/status'),
  sharedCalendars: (kioskToken?: string) => req<SharedCalendar[]>('/calendars', undefined, kioskToken),
  share: (googleAccountId: string, selections: Array<{ googleCalendarId: string; name: string; color?: string }>) =>
    req('/calendars/share', { method: 'POST', body: JSON.stringify({ googleAccountId, selections }) }),
  unshare: (googleCalendarId: string) =>
    req('/calendars/unshare', { method: 'POST', body: JSON.stringify({ googleCalendarId }) }),
  // My own personal override of how a calendar renders for me - null clears
  // it back to the calendar's own color. Works for Google, local, or the
  // Holidays sentinel id, since the server keys this off calendarId alone.
  setCalendarColor: (calendarId: string, color: string | null) =>
    req<{ ok: boolean; color: string | null }>(`/calendars/${calendarId}/color`, { method: 'PUT', body: JSON.stringify({ color }) }),
  // Calendars relevant to my own location(s) only - the personal color
  // picker in My Settings uses this instead of the unrestricted list.
  myCalendars: () => req<SharedCalendar[]>('/calendars/mine'),
  // Owner/family-manager only - the calendar's own shared default color.
  setCalendarBaseColor: (calendarId: string, color: string) =>
    req<{ ok: boolean }>(`/calendars/${calendarId}/base-color`, { method: 'PUT', body: JSON.stringify({ color }) }),
  // Which locations this Google calendar is explicitly visible at - [] means
  // whole family. See PLANNING.md §16.
  setCalendarLocations: (calendarId: string, locationIds: string[]) =>
    req<{ ok: boolean; locationIds: string[] }>(`/calendars/${calendarId}/locations`, {
      method: 'PUT',
      body: JSON.stringify({ locationIds }),
    }),
  events: (calendarIds: string[], start: string, end: string) =>
    req<CalEvent[]>(`/calendars/events?calendarIds=${calendarIds.join(',')}&start=${start}&end=${end}`),
  createCalendarEvent: (
    calendarId: string,
    body: EventInput,
    kioskToken?: string,
  ) => req<CalEvent>(`/calendars/${calendarId}/events`, { method: 'POST', body: JSON.stringify(body) }, kioskToken),
  updateCalendarEvent: (calendarId: string, eventId: string, body: Partial<EventInput>, kioskToken?: string) =>
    req<CalEvent>(`/calendars/${calendarId}/events/${eventId}`, { method: 'PATCH', body: JSON.stringify(body) }, kioskToken),
  deleteCalendarEvent: (calendarId: string, eventId: string, kioskToken?: string) =>
    req<{ ok: boolean }>(`/calendars/${calendarId}/events/${eventId}`, { method: 'DELETE' }, kioskToken),

  localCalendars: () => req<SharedCalendar[]>('/local-calendars'),
  createLocalCalendar: (body: LocalCalendarInput) =>
    req<SharedCalendar>('/local-calendars', { method: 'POST', body: JSON.stringify(body) }),
  updateLocalCalendar: (id: string, body: Partial<LocalCalendarInput>) =>
    req<SharedCalendar>(`/local-calendars/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteLocalCalendar: (id: string) => req<{ ok: boolean }>(`/local-calendars/${id}`, { method: 'DELETE' }),
  subscribeCalendar: (body: { url: string; name?: string; color?: string; locationId?: string | null }) =>
    req<{ id: string; name: string; status: string }>('/local-calendars/subscribe', { method: 'POST', body: JSON.stringify(body) }),
  refreshCalendarLink: (id: string) => req<{ ok: boolean; status: string }>(`/local-calendars/${id}/sync`, { method: 'POST' }),
  changeCalendarLink: (id: string, url: string) =>
    req<{ ok: boolean; status: string }>(`/local-calendars/${id}/subscription`, { method: 'PUT', body: JSON.stringify({ url }) }),

  displaySettings: () => req<DisplaySettings>('/display/settings'),
  updateDisplaySettings: (data: Partial<DisplaySettings>) =>
    req<DisplaySettings>('/display/settings', { method: 'PUT', body: JSON.stringify(data) }),

  listDisplayTokens: () => req<DisplayTokenInfo[]>('/display/tokens'),
  mintDisplayToken: (label?: string, displayConfigId?: string) =>
    req<MintedToken>('/display/tokens', { method: 'POST', body: JSON.stringify({ label, displayConfigId }) }),
  revokeDisplayToken: (id: string) => req(`/display/tokens/${id}`, { method: 'DELETE' }),
  regenerateDisplayToken: (id: string) => req<MintedToken>(`/display/tokens/${id}/regenerate`, { method: 'POST' }),
  // Real delete, not another revoke - only works on an already-revoked link.
  deleteDisplayToken: (id: string) => req(`/display/tokens/${id}/permanent`, { method: 'DELETE' }),
  deleteAllRevokedDisplayTokens: () => req<{ ok: boolean; count: number }>('/display/tokens/revoked', { method: 'DELETE' }),

  listDisplays: () => req<DisplayConfig[]>('/displays'),
  createDisplay: (body: {
    name: string;
    locationId?: string | null;
    calendarIds?: string[] | null;
    enabledFeatures?: string[];
    theme?: string;
    fontSize?: FontSize;
    onScreenKeyboard?: boolean;
    screensaverMinutes?: number;
    weatherLocation?: string | null;
    screensaver?: ScreensaverPatch;
  }) => req<DisplayConfig>('/displays', { method: 'POST', body: JSON.stringify(body) }),
  updateDisplay: (
    id: string,
    body: Partial<{
      name: string;
      locationId: string | null;
      calendarIds: string[] | null;
      enabledFeatures: string[];
      theme: string;
      fontSize: FontSize;
      onScreenKeyboard: boolean;
      screensaverMinutes: number;
      weatherLocation: string | null;
      screensaver: ScreensaverPatch;
    }>,
  ) => req<DisplayConfig>(`/displays/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),

  // Screensaver photo library (owner / family manager). The files themselves
  // are fetched with screensaverPhotoUrl, not through req().
  screensaverLibrary: () => req<ScreensaverLibrary>('/screensaver'),
  createScreensaverAlbum: (name: string) =>
    req<{ id: string; name: string; photoCount: number }>('/screensaver/albums', { method: 'POST', body: JSON.stringify({ name }) }),
  renameScreensaverAlbum: (id: string, name: string) =>
    req<{ ok: boolean }>(`/screensaver/albums/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  deleteScreensaverAlbum: (id: string) => req<{ ok: boolean; removed: number }>(`/screensaver/albums/${id}`, { method: 'DELETE' }),
  screensaverLinks: () => req<ScreensaverUploadLinkInfo[]>('/screensaver/links'),
  createScreensaverLink: (body: { albumId: string; hours: number }) =>
    req<{ id: string; token: string; albumName: string; expiresAt: string }>('/screensaver/links', { method: 'POST', body: JSON.stringify(body) }),
  revokeScreensaverLink: (id: string) => req<{ ok: boolean }>(`/screensaver/links/${id}`, { method: 'DELETE' }),
  screensaverSources: () => req<ScreensaverSourcesOverview>('/screensaver/sources'),
  immichAlbums: (baseUrl: string, apiKey: string) =>
    req<Array<{ id: string; name: string; assetCount: number }>>('/screensaver/sources/immich-albums', { method: 'POST', body: JSON.stringify({ baseUrl, apiKey }) }),
  createScreensaverSource: (body: { type: 'IMMICH' | 'FOLDER'; name?: string; albumId: string; baseUrl?: string; apiKey?: string; externalAlbumId?: string }) =>
    req<{ id: string }>('/screensaver/sources', { method: 'POST', body: JSON.stringify(body) }),
  syncScreensaverSource: (id: string) => req<{ ok: boolean; started: boolean }>(`/screensaver/sources/${id}/sync`, { method: 'POST' }),
  removeScreensaverSource: (id: string, removePhotos: boolean) =>
    req<{ ok: boolean; removed: number }>(`/screensaver/sources/${id}?removePhotos=${removePhotos ? 1 : 0}`, { method: 'DELETE' }),
  screensaverAlbumPhotos: (albumId: string) => req<ScreensaverPhotoInfo[]>(`/screensaver/albums/${albumId}/photos`),
  addScreensaverPhoto: (body: { albumId?: string | null; kind?: 'PHOTO' | 'BACKGROUND'; image: string; thumb?: string; takenAt?: string | null }) =>
    req<ScreensaverPhotoInfo>('/screensaver/photos', { method: 'POST', body: JSON.stringify(body) }),
  removeScreensaverPhoto: (id: string) => req<{ ok: boolean }>(`/screensaver/photos/${id}`, { method: 'DELETE' }),
  deleteDisplay: (id: string) => req(`/displays/${id}`, { method: 'DELETE' }),
  // Pushes a reload to every kiosk currently on this config (or, with no id,
  // every kiosk in the family) over the SSE stream they already hold open -
  // fixes a frozen/stuck Pi without walking over to it. Can't reach a kiosk
  // whose display token was actually revoked; its stream was never connected.
  reloadDisplay: (displayConfigId?: string) =>
    req<{ ok: boolean }>('/displays/reload', { method: 'POST', body: JSON.stringify({ displayConfigId }) }),
  // Calendars selectable for a display: all shared calendars, or (scoped) only
  // those shared by someone assigned to that location.
  displaysCalendars: (locationId?: string | null) =>
    req<SharedCalendar[]>(`/displays/calendars${locationId ? `?locationId=${locationId}` : ''}`),

  listUsers: () => req<Member[]>('/users'),
  setUserPin: (id: string, pin: string | null) =>
    req(`/users/${id}/pin`, { method: 'PUT', body: JSON.stringify({ pin }) }),
  // Kid-only master switch: blocks setting a PIN at all, clears any existing one.
  setPinDisabled: (id: string, disabled: boolean) =>
    req<{ ok: boolean; pinDisabled: boolean }>(`/users/${id}/pin-disabled`, { method: 'PUT', body: JSON.stringify({ disabled }) }),
  setUserRole: (id: string, role: 'OWNER' | 'FAMILY_MANAGER' | 'ADULT' | 'KID') =>
    req(`/users/${id}/role`, { method: 'PUT', body: JSON.stringify({ role }) }),
  setTokensDisabled: (id: string, disabled: boolean) =>
    req<{ ok: boolean }>(`/users/${id}/tokens-disabled`, { method: 'PUT', body: JSON.stringify({ disabled }) }),
  removeUser: (id: string) => req(`/users/${id}`, { method: 'DELETE' }),
  resetUser: (id: string) => req<{ ok: boolean }>(`/users/${id}/reset`, { method: 'POST' }),
  setTheme: (theme: 'light' | 'dark') =>
    req<{ ok: boolean; theme: string }>('/users/me/theme', { method: 'PUT', body: JSON.stringify({ theme }) }),
  setColorTheme: (colorTheme: string) =>
    req<{ ok: boolean; colorTheme: string }>('/users/me/color-theme', {
      method: 'PUT',
      body: JSON.stringify({ colorTheme }),
    }),
  setFontSize: (fontSize: FontSize) =>
    req<{ ok: boolean; fontSize: string }>('/users/me/font-size', { method: 'PUT', body: JSON.stringify({ fontSize }) }),
  setNotifyByEmail: (notifyByEmail: boolean) =>
    req<{ ok: boolean; notifyByEmail: boolean }>('/users/me/notify-by-email', {
      method: 'PUT',
      body: JSON.stringify({ notifyByEmail }),
    }),
  // #4 - safe to call from any surface looking at this person; only fires
  // (and takes effect) once per level, server-side.
  levelCheck: (kioskToken?: string) =>
    req<{ leveledUp: boolean; oldLevel: number; newLevel: number }>('/users/me/level-check', undefined, kioskToken),
  pendingWheels: () => req<PendingWheel[]>('/wheels/pending'),
  spinWheel: (id: string) => req<SpinResponse>(`/wheels/${id}/spin`, { method: 'POST' }),
  setOwnBirthday: (birthday: string | null) =>
    req<{ ok: boolean; birthday: string | null }>('/users/me/birthday', { method: 'PUT', body: JSON.stringify({ birthday }) }),
  setSoundEffects: (soundEffects: boolean) =>
    req<{ ok: boolean; soundEffects: boolean }>('/users/me/sound-effects', {
      method: 'PUT',
      body: JSON.stringify({ soundEffects }),
    }),
  setMemberPrefs: (
    userId: string,
    prefs: { simpleMode?: boolean; kidView?: boolean; allowanceTokens?: number; birthday?: string | null; disabledPermissions?: string[] },
  ) => req<{ ok: boolean }>(`/users/${userId}/prefs`, { method: 'PUT', body: JSON.stringify(prefs) }),
  givenStats: (userId: string, kioskToken?: string) =>
    req<{ tokensGiven: number; awardsGiven: number; approvals: number; rejections: number }>(
      `/users/${userId}/given-stats`,
      undefined,
      kioskToken,
    ),

  // Household widgets (meals / grocery / countdowns / announcements).
  // locationId scopes reads to one household (its items + family-wide ones)
  // and writes to that household; omit for family-wide.
  meals: (start: string, end: string, locationId?: string | null, kioskToken?: string) =>
    req<MealPlanEntry[]>(
      `/household/meals?start=${start}&end=${end}${locationId ? `&locationId=${locationId}` : ''}`,
      undefined,
      kioskToken,
    ),
  setMeal: (
    date: string,
    body: { title?: string; notes?: string | null; locationId?: string | null; isEatingOut?: boolean; eatOutPlaceId?: string | null },
    kioskToken?: string,
  ) => req<MealPlanEntry>(`/household/meals/${date}`, { method: 'PUT', body: JSON.stringify(body) }, kioskToken),
  deleteMeal: (date: string, locationId?: string | null, kioskToken?: string) =>
    req(`/household/meals/${date}${locationId ? `?locationId=${locationId}` : ''}`, { method: 'DELETE' }, kioskToken),
  spinEatOut: (date: string, locationId?: string | null, kioskToken?: string) =>
    req<MealPlanEntry>(`/household/meals/${date}/spin-out`, { method: 'POST', body: JSON.stringify({ locationId }) }, kioskToken),
  eatOutPlaces: (locationId?: string | null, kioskToken?: string) =>
    req<EatOutPlace[]>(`/household/eat-out-places${locationId ? `?locationId=${locationId}` : ''}`, undefined, kioskToken),
  addEatOutPlace: (name: string, notes?: string, locationId?: string | null) =>
    req<EatOutPlace>('/household/eat-out-places', { method: 'POST', body: JSON.stringify({ name, notes, locationId }) }),
  updateEatOutPlace: (id: string, body: { name?: string; notes?: string | null; locationId?: string | null }) =>
    req<EatOutPlace>(`/household/eat-out-places/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteEatOutPlace: (id: string) => req(`/household/eat-out-places/${id}`, { method: 'DELETE' }),
  grocery: (locationId?: string | null) => req<GroceryItem[]>(`/household/grocery${locationId ? `?locationId=${locationId}` : ''}`),
  addGrocery: (label: string, locationId?: string | null) =>
    req<GroceryItem>('/household/grocery', { method: 'POST', body: JSON.stringify({ label, locationId }) }),
  patchGrocery: (id: string, body: { checked?: boolean; label?: string }) =>
    req<GroceryItem>(`/household/grocery/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteGrocery: (id: string) => req(`/household/grocery/${id}`, { method: 'DELETE' }),
  clearCheckedGrocery: (locationId?: string | null) =>
    req(`/household/grocery/checked${locationId ? `?locationId=${locationId}` : ''}`, { method: 'DELETE' }),
  countdowns: (locationId?: string | null) =>
    req<CountdownEntry[]>(`/household/countdowns${locationId ? `?locationId=${locationId}` : ''}`),
  addCountdown: (body: { title: string; date: string; emoji?: string; locationId?: string | null }) =>
    req<CountdownEntry>('/household/countdowns', { method: 'POST', body: JSON.stringify(body) }),
  deleteCountdown: (id: string) => req(`/household/countdowns/${id}`, { method: 'DELETE' }),
  announcements: (locationId?: string | null) =>
    req<AnnouncementEntry[]>(`/household/announcements${locationId ? `?locationId=${locationId}` : ''}`),
  addAnnouncement: (body: { text: string; expiresInHours?: number; locationId?: string | null }) =>
    req<AnnouncementEntry>('/household/announcements', { method: 'POST', body: JSON.stringify(body) }),
  deleteAnnouncement: (id: string) => req(`/household/announcements/${id}`, { method: 'DELETE' }),

  pushPublicKey: () => req<{ key: string | null }>('/notifications/push/public-key'),
  subscribePush: (sub: { endpoint: string; keys: { p256dh: string; auth: string } }) =>
    req('/notifications/push/subscribe', { method: 'POST', body: JSON.stringify(sub) }),
  unsubscribePush: (endpoint: string) =>
    req('/notifications/push/subscribe', { method: 'DELETE', body: JSON.stringify({ endpoint }) }),

  listInvites: () => req<InviteInfo[]>('/invites'),
  // Owner-only: any family's invites, not just the caller's own - for the
  // instance-wide Families panel.
  listInvitesForFamily: (familyId: string) => req<InviteInfo[]>(`/invites/family/${familyId}`),
  // email is optional: given, the server sends the invite in this same call
  // (the whole point of "type an email + pick a role" as ONE action);
  // omitted, this is just "generate a link" to share yourself.
  createInvite: (role: 'OWNER' | 'FAMILY_MANAGER' | 'ADULT' | 'KID', opts: { label?: string; familyId?: string; email?: string } = {}) =>
    req<MintedInvite>('/invites', { method: 'POST', body: JSON.stringify({ role, ...opts }) }),
  revokeInvite: (id: string) => req(`/invites/${id}`, { method: 'DELETE' }),
  regenerateInvite: (id: string) => req<MintedInvite>(`/invites/${id}/regenerate`, { method: 'POST' }),
  // Resend a pending invite - reuses the address already on file unless a
  // different one is given.
  resendInvite: (id: string, email?: string) =>
    req<MintedInvite>(`/invites/${id}/resend`, { method: 'POST', body: JSON.stringify({ email }) }),

  listFamilies: () => req<FamilyInfo[]>('/owner/families'),
  createFamily: (name: string) => req<FamilyInfo>('/owner/families', { method: 'POST', body: JSON.stringify({ name }) }),
  deleteFamily: (id: string) => req<{ ok: boolean }>(`/owner/families/${id}`, { method: 'DELETE' }),
  renameFamily: (id: string, name: string) =>
    req<{ id: string; name: string }>(`/owner/families/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  auditLog: (skip = 0, take = 50) => req<{ items: AuditLogEntry[]; hasMore: boolean }>(`/owner/audit-log?skip=${skip}&take=${take}`),
  ownerFamilyMembers: (familyId: string) => req<Member[]>(`/owner/families/${familyId}/members`),
  // Instance-owner user controls: lock out (reversible), delete (not), and
  // create an account in any family without an invite.
  ownerSetUserActive: (id: string, active: boolean) =>
    req<{ ok: boolean; active: boolean }>(`/owner/users/${id}/active`, { method: 'POST', body: JSON.stringify({ active }) }),
  ownerDeleteUser: (id: string) => req<{ ok: boolean }>(`/owner/users/${id}`, { method: 'DELETE' }),
  ownerCreateUser: (body: {
    familyId: string;
    role: 'OWNER' | 'FAMILY_MANAGER' | 'ADULT' | 'KID';
    displayName: string;
    email?: string;
    username?: string;
    password?: string;
  }) => req<Member>('/owner/users', { method: 'POST', body: JSON.stringify(body) }),
  moveUser: (id: string, familyId: string, role: 'OWNER' | 'FAMILY_MANAGER' | 'ADULT' | 'KID') =>
    req<{ ok: boolean }>(`/owner/users/${id}/move`, { method: 'POST', body: JSON.stringify({ familyId, role }) }),
  ghost: (userId: string) => req<{ ok: boolean }>(`/owner/ghost/${userId}`, { method: 'POST' }),
  unghost: () => req<{ ok: boolean }>('/owner/unghost', { method: 'POST' }),
  // Any adult ghosting one of their OWN family's kids (not instance-owner-only,
  // not cross-family) - "hand me your phone" for completing a chore etc.
  ghostChild: (userId: string) => req<{ ok: boolean }>(`/users/${userId}/ghost`, { method: 'POST' }),

  // Global "Holidays" calendar rule set - owner-only (see HolidaysService).
  listHolidays: () => req<HolidayRule[]>('/holidays'),
  createHoliday: (body: HolidayRuleInput) => req<HolidayRule>('/holidays', { method: 'POST', body: JSON.stringify(body) }),
  updateHoliday: (id: string, body: Partial<HolidayRuleInput>) =>
    req<HolidayRule>(`/holidays/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteHoliday: (id: string) => req<{ ok: boolean }>(`/holidays/${id}`, { method: 'DELETE' }),

  // Owner-only app-update feature (PLANNING.md #15) - see UpdatesPanel.tsx.
  updateStatus: () => req<UpdateStatus>('/updates/status'),
  checkForUpdate: () => req<{ channel: 'stable' | 'latest'; latest: string | null; shortLatest: string | null }>('/updates/check', { method: 'POST' }),
  installUpdate: () => req<{ started: boolean; channel: string; previousCommit: string }>('/updates/install', { method: 'POST' }),
  rollbackUpdate: () => req<{ started: boolean }>('/updates/rollback', { method: 'POST' }),
  saveUpdateSettings: (patch: Partial<Pick<UpdateSettings, 'updateChannel' | 'autoCheckEnabled' | 'autoApplyEnabled' | 'autoCheckHour'>>) =>
    req<UpdateSettings>('/updates/settings', { method: 'POST', body: JSON.stringify(patch) }),

  familySettings: (kioskToken?: string) => req<FamilySettings>('/family/settings', undefined, kioskToken),

  // Icon-overhaul (2026-08): sparse slot overrides, plus both raw layers -
  // see IconsService.effective server-side.
  iconSettings: (kioskToken?: string) => req<IconSettingsResponse>('/icons/effective', undefined, kioskToken),
  // pick: null clears the override (DELETE) - a separate verb from PUT-with-
  // null-body, since Express's JSON parser rejects a bare `null` root value.
  setFamilySlotIcon: (slotId: string, pick: SlotPick | null) =>
    pick
      ? req<{ ok: boolean }>(`/icons/family/${encodeURIComponent(slotId)}`, { method: 'PUT', body: JSON.stringify(pick) })
      : req<{ ok: boolean }>(`/icons/family/${encodeURIComponent(slotId)}`, { method: 'DELETE' }),
  setAppSlotIcon: (slotId: string, pick: SlotPick | null) =>
    pick
      ? req<{ ok: boolean }>(`/icons/app/${encodeURIComponent(slotId)}`, { method: 'PUT', body: JSON.stringify(pick) })
      : req<{ ok: boolean }>(`/icons/app/${encodeURIComponent(slotId)}`, { method: 'DELETE' }),
  // tokenValueUsd deliberately isn't settable here - see Token scale below.
  updateFamilySettings: (data: {
    name?: string;
    tokenName?: string;
    tokenIcon?: string;
    choreWord?: string;
    choreReminderEnabled?: boolean;
    choreReminderTime?: string;
    disabledFeatures?: string[];
    soundAssignments?: Record<string, { type: 'builtin' | 'custom'; id: string }>;
    surpriseRewardDays?: number;
    streakWheelMin?: number;
    streakWheelMax?: number;
    streakWheelGameType?: string | null;
  }) => req<FamilySettings>('/family/settings', { method: 'PUT', body: JSON.stringify(data) }),

  // Token rescaling (PLANNING.md §17) - family manager/owner only. preview()
  // is read-only (same calc as commit(), never writes). tokenValueUsd is the
  // NEW value being proposed.
  previewTokenScale: (tokenValueUsd: number) =>
    req<TokenScalePreview>('/token-scale/preview', { method: 'POST', body: JSON.stringify({ tokenValueUsd }) }),
  commitTokenScale: (tokenValueUsd: number) =>
    req<{ ok: boolean }>('/token-scale/commit', { method: 'POST', body: JSON.stringify({ tokenValueUsd }) }),
  tokenScaleHistory: () => req<TokenScaleEvent[]>('/token-scale/history'),

  customSounds: () => req<CustomSound[]>('/sounds/custom'),
  createCustomSound: (body: { label: string; dataUri: string }) =>
    req<CustomSound>('/sounds/custom', { method: 'POST', body: JSON.stringify(body) }),
  deleteCustomSound: (id: string) => req<{ ok: boolean }>(`/sounds/custom/${id}`, { method: 'DELETE' }),

  tokenBalances: () => req<Array<{ userId: string; balance: number }>>('/tokens/balances'),
  tokenBalance: (userId?: string, kioskToken?: string) =>
    req<{ userId: string; balance: number }>(`/tokens/balance${userId ? `?userId=${userId}` : ''}`, undefined, kioskToken),
  tokenLedger: (userId?: string, kioskToken?: string, skip = 0, take = 50) => {
    const sp = new URLSearchParams({ skip: String(skip), take: String(take) });
    if (userId) sp.set('userId', userId);
    return req<{ items: LedgerEntry[]; hasMore: boolean }>(`/tokens/ledger?${sp}`, undefined, kioskToken);
  },
  adjustTokens: (body: { userId: string; delta: number; reason: string; type?: 'MANUAL' | 'PHYSICAL' }) =>
    req<LedgerEntry>('/tokens/adjust', { method: 'POST', body: JSON.stringify(body) }),
  deleteLedgerEntry: (id: string) => req(`/tokens/ledger/${id}`, { method: 'DELETE' }),
  deleteStreakFreezeEntry: (id: string) => req(`/streak-freeze/ledger/${id}`, { method: 'DELETE' }),
  activity: (userId?: string, skip = 0, take = 50) => {
    const sp = new URLSearchParams({ skip: String(skip), take: String(take) });
    if (userId) sp.set('userId', userId);
    return req<{ items: ActivityEntry[]; hasMore: boolean }>(`/tokens/activity?${sp}`);
  },

  locations: (kioskToken?: string) => req<FamilyLocation[]>('/locations', undefined, kioskToken),
  createLocation: (name: string) => req<FamilyLocation>('/locations', { method: 'POST', body: JSON.stringify({ name }) }),
  updateLocation: (id: string, body: { name?: string; timezone?: string }) =>
    req<FamilyLocation>(`/locations/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteLocation: (id: string) => req(`/locations/${id}`, { method: 'DELETE' }),
  assignLocation: (id: string, userId: string) =>
    req(`/locations/${id}/assign`, { method: 'POST', body: JSON.stringify({ userId }) }),
  unassignLocation: (id: string, userId: string) => req(`/locations/${id}/users/${userId}`, { method: 'DELETE' }),
  // Self-service: set MY OWN full set of locations in one call - the join
  // modal (zero locations yet) and My Account (change anytime) both use this.
  selfJoinLocations: (locationIds: string[]) =>
    req('/locations/self-join', { method: 'POST', body: JSON.stringify({ locationIds }) }),

  // #9 - presence status. Works with a kiosk token too (the kiosk's own
  // "I'm here/I'm back" card), same auth as everything else in this file.
  presenceMine: (kioskToken?: string) => req<MyPresence>('/presence/me', undefined, kioskToken),
  // Read a family member's status (self, or any adult reading a kid's) - for
  // preloading the picker with THAT person's own households.
  presenceFor: (userId: string) => req<MyPresence>(`/presence/${userId}`),
  setPresence: (body: { status: PresenceStatus; locationId?: string | null }, kioskToken?: string) =>
    req<MyPresence>('/presence', { method: 'POST', body: JSON.stringify(body) }, kioskToken),
  // Adult setting a KID's status directly, no ghosting needed.
  setPresenceFor: (userId: string, body: { status: PresenceStatus; locationId?: string | null }) =>
    req<MyPresence>(`/presence/${userId}`, { method: 'POST', body: JSON.stringify(body) }),

  prizes: () => req<StorePrize[]>('/prizes'),
  createPrize: (body: Record<string, unknown>, kioskToken?: string) =>
    req<StorePrize>('/prizes', { method: 'POST', body: JSON.stringify(body) }, kioskToken),
  suggestPrize: (body: { name: string; description?: string; image?: string; url?: string }) =>
    req<StorePrize>('/prizes/suggest', { method: 'POST', body: JSON.stringify(body) }),
  updatePrize: (id: string, body: Record<string, unknown>, kioskToken?: string) =>
    req<StorePrize>(`/prizes/${id}`, { method: 'PATCH', body: JSON.stringify(body) }, kioskToken),
  deletePrize: (id: string) => req(`/prizes/${id}`, { method: 'DELETE' }),
  // Declining keeps the request in the history (revivable); deletePrize is the permanent delete.
  declinePrizeRequest: (id: string) => req(`/prizes/${id}/decline`, { method: 'POST' }),
  revivePrizeRequest: (id: string) => req(`/prizes/${id}/revive-request`, { method: 'POST' }),
  prizeRequests: (opts: { status?: 'APPROVED' | 'DENIED'; skip?: number; take?: number } = {}) => {
    const sp = new URLSearchParams({ skip: String(opts.skip ?? 0), take: String(opts.take ?? 10) });
    if (opts.status) sp.set('status', opts.status);
    return req<PrizeRequestPage>(`/prizes/requests?${sp}`);
  },
  prizeArchive: (kind: PrizeArchiveKind, opts: { skip?: number; take?: number } = {}) => {
    const sp = new URLSearchParams({ kind, skip: String(opts.skip ?? 0), take: String(opts.take ?? 12) });
    return req<{ items: StorePrize[]; hasMore: boolean; total: number }>(`/prizes/archive?${sp}`);
  },
  redeemPrize: (id: string, quantity?: number) =>
    req<Redemption>(`/prizes/${id}/redeem`, { method: 'POST', body: JSON.stringify({ quantity }) }),
  redemptions: (opts: { userId?: string; prizeId?: string; skip?: number; take?: number } = {}) => {
    const sp = new URLSearchParams({ skip: String(opts.skip ?? 0), take: String(opts.take ?? 50) });
    if (opts.userId) sp.set('userId', opts.userId);
    if (opts.prizeId) sp.set('prizeId', opts.prizeId);
    return req<{ items: Redemption[]; hasMore: boolean }>(`/prizes/redemptions?${sp}`);
  },
  fulfillRedemption: (id: string) => req(`/prizes/redemptions/${id}/fulfill`, { method: 'POST' }),
  rejectRedemption: (id: string) => req(`/prizes/redemptions/${id}/reject`, { method: 'POST' }),
  search: (q: string, kioskToken?: string) => req<SearchResult>(`/search?q=${encodeURIComponent(q)}`, undefined, kioskToken),
  markRedemptionUsed: (id: string, used: boolean) =>
    req(`/prizes/redemptions/${id}/used`, { method: 'PATCH', body: JSON.stringify({ used }) }),
  // Adult charges another family member for watching/using this redemption
  // along with whoever actually paid for it. tokens defaults server-side to
  // the prize's own tokenCost when omitted.
  chargeCoViewer: (redemptionId: string, userId: string, tokens?: number) =>
    req<{ id: string }>(`/prizes/redemptions/${redemptionId}/co-view`, { method: 'POST', body: JSON.stringify({ userId, tokens }) }),

  chores: () => req<Chore[]>('/chores'),
  balances: () => req<Balance[]>('/chores/balances'),
  // Adults-only full activity log (no per-chore cap, unlike the main list) -
  // omit choreId for everything, or pass it to drill into one chore.
  choreHistory: (choreId?: string, skip = 0, take = 50, missedOnly = false) => {
    const sp = new URLSearchParams({ skip: String(skip), take: String(take) });
    if (choreId) sp.set('choreId', choreId);
    if (missedOnly) sp.set('missed', '1');
    return req<{ items: ChoreHistoryEntry[]; hasMore: boolean }>(`/chores/history?${sp}`);
  },
  // Owner/family-manager only - server 403s anyone else.
  choreAudit: (choreId: string) => req<ChoreAuditEntry[]>(`/chores/${choreId}/audit`),
  deletedChores: () => req<DeletedChore[]>('/chores/deleted'),
  createChore: (body: Record<string, unknown>) =>
    req<Chore>('/chores', { method: 'POST', body: JSON.stringify(body) }),
  checkItem: (instanceId: string, checklistId: string, checked: boolean) =>
    req(`/chores/instances/${instanceId}/check`, { method: 'POST', body: JSON.stringify({ checklistId, checked }) }),
  completeInstance: (instanceId: string) =>
    req(`/chores/instances/${instanceId}/complete`, { method: 'POST' }),
  skipInstance: (instanceId: string) =>
    req(`/chores/instances/${instanceId}/skip`, { method: 'POST' }),
  unskipInstance: (instanceId: string) =>
    req(`/chores/instances/${instanceId}/unskip`, { method: 'POST' }),
  attachProof: (instanceId: string, image: string) =>
    req(`/chores/instances/${instanceId}/proof`, { method: 'POST', body: JSON.stringify({ image }) }),
  proofImage: (instanceId: string) => req<{ image: string | null }>(`/chores/instances/${instanceId}/proof`),
  approveInstance: (instanceId: string) =>
    req(`/chores/instances/${instanceId}/approve`, { method: 'POST' }),
  rejectInstance: (instanceId: string) =>
    req(`/chores/instances/${instanceId}/reject`, { method: 'POST' }),
  // Adult: mark a missed occurrence done after the fact (counts as on time).
  // Adult: show the evening reminder banner on this family's kiosks (notifies nobody).
  testChoreReminder: () => req<{ shown: number; sample: boolean }>('/chores/reminders/test', { method: 'POST' }),
  backfillInstance: (instanceId: string, userId?: string) =>
    req(`/chores/instances/${instanceId}/backfill`, { method: 'POST', body: JSON.stringify({ userId }) }),
  choreBonusSettings: () => req<ChoreBonusSettings>('/chores/bonus-settings'),
  updateChoreBonusSettings: (enabled: boolean, pool: PoolEntry[]) =>
    req<ChoreBonusSettings>('/chores/bonus-settings', { method: 'PATCH', body: JSON.stringify({ enabled, pool }) }),

  // all=true -> family-wide activity feed (adults only, enforced server-side).
  notifications: (all = false, skip = 0, take = 50) =>
    req<{ items: AppNotification[]; hasMore: boolean }>(`/notifications?skip=${skip}&take=${take}${all ? '&all=1' : ''}`),
  unreadNotificationCount: () => req<{ count: number }>('/notifications/unread-count'),
  markNotificationRead: (id: string) => req(`/notifications/${id}/read`, { method: 'POST' }),
  markAllNotificationsRead: () => req('/notifications/read-all', { method: 'POST' }),

  // Adults-only (enforced server-side): per-kid + global channel overrides.
  notifyPrefs: () => req<NotifyPrefsResult>('/notifications/prefs'),
  setNotifyPrefs: (prefs: NotifyPrefs) => req<{ prefs: NotifyPrefs }>('/notifications/prefs', { method: 'POST', body: JSON.stringify({ prefs }) }),

  // kioskToken lets a kid pull this up on the kiosk itself, not just their
  // own phone/tablet - read-only for them either way (server-scoped to
  // shared + their own targeted rules; see rules.service.ts's list()).
  rules: (kioskToken?: string) => req<Rule[]>('/rules', undefined, kioskToken),
  createRule: (body: { text: string; targetUserId?: string | null }, kioskToken?: string) =>
    req<Rule>('/rules', { method: 'POST', body: JSON.stringify(body) }, kioskToken),
  updateRule: (id: string, body: Partial<{ text: string; targetUserId: string | null }>, kioskToken?: string) =>
    req<Rule>(`/rules/${id}`, { method: 'PATCH', body: JSON.stringify(body) }, kioskToken),
  deleteRule: (id: string, kioskToken?: string) => req(`/rules/${id}`, { method: 'DELETE' }, kioskToken),

  awardsCatalog: (kioskToken?: string) => req<AwardCatalogItem[]>('/awards', undefined, kioskToken),
  earnedAwards: (userId?: string, kioskToken?: string) =>
    req<EarnedAward[]>(`/awards/earned${userId ? `?userId=${userId}` : ''}`, undefined, kioskToken),
  unseenAwards: (kioskToken?: string) => req<UnseenAward[]>('/awards/unseen', undefined, kioskToken),
  markAwardSeen: (grantId: string, kioskToken?: string) => req(`/awards/grants/${grantId}/seen`, { method: 'POST' }, kioskToken),
  awardHistory: (skip = 0, take = 50) => req<{ items: AwardGrantHistoryItem[]; hasMore: boolean }>(`/awards/history?skip=${skip}&take=${take}`),
  createAward: (
    body: {
      name: string;
      icon?: string;
      description?: string;
      defaultTokenValue?: number;
      defaultStreakFreezeValue?: number;
      wheelMin?: number;
      wheelMax?: number;
      pool?: PoolEntry[] | null;
      gameType?: GameType | null;
      slotCount?: number | null;
    },
    kioskToken?: string,
  ) => req<AwardCatalogItem>('/awards', { method: 'POST', body: JSON.stringify(body) }, kioskToken),
  updateAward: (
    id: string,
    body: Partial<{
      name: string;
      icon: string;
      description: string;
      defaultTokenValue: number;
      defaultStreakFreezeValue: number;
      wheelMin: number;
      wheelMax: number;
      pool: PoolEntry[] | null;
      gameType: GameType | null;
      slotCount: number | null;
    }>,
    kioskToken?: string,
  ) => req<AwardCatalogItem>(`/awards/${id}`, { method: 'PATCH', body: JSON.stringify(body) }, kioskToken),
  deleteAward: (id: string) => req(`/awards/${id}`, { method: 'DELETE' }),
  grantAward: (
    id: string,
    body: { userId: string; note?: string; tokenValue?: number; streakFreezeValue?: number; wheelMin?: number; wheelMax?: number },
    kioskToken?: string,
  ) => req<{ wheelQueued?: boolean }>(`/awards/${id}/grant`, { method: 'POST', body: JSON.stringify(body) }, kioskToken),
  adjustStreakFreeze: (userId: string, delta: number, reason: string) =>
    req<{ userId: string; bonusStreakFreezes: number }>('/streak-freeze/adjust', { method: 'POST', body: JSON.stringify({ userId, delta, reason }) }),
  // What removing a grant would claw back, split by source, so the confirm
  // dialog can name the actual numbers instead of guessing.
  awardGrantImpact: (grantId: string) =>
    req<{ award: number; wheel: number; total: number }>(`/awards/grants/${grantId}/impact`),
  removeAwardGrant: (grantId: string, removeTokens = true) =>
    req(`/awards/grants/${grantId}?removeTokens=${removeTokens ? '1' : '0'}`, { method: 'DELETE' }),

  // ---------- Mini-games ----------
  miniGamesCatalog: (kioskToken?: string) => req<MiniGameCatalogItem[]>('/mini-games', undefined, kioskToken),
  createMiniGame: (body: MiniGameInput, kioskToken?: string) =>
    req<MiniGameCatalogItem>('/mini-games', { method: 'POST', body: JSON.stringify(body) }, kioskToken),
  updateMiniGame: (id: string, body: Partial<MiniGameInput>, kioskToken?: string) =>
    req<MiniGameCatalogItem>(`/mini-games/${id}`, { method: 'PATCH', body: JSON.stringify(body) }, kioskToken),
  deleteMiniGame: (id: string) => req(`/mini-games/${id}`, { method: 'DELETE' }),
  grantMiniGame: (
    id: string,
    body: {
      userId: string;
      config?: MiniGameConfig;
      pool?: PoolEntry[];
      loseTokenValue?: number;
      partialCreditEnabled?: boolean;
      partialCreditPerStep?: number;
    },
    kioskToken?: string,
  ) => req(`/mini-games/${id}/grant`, { method: 'POST', body: JSON.stringify(body) }, kioskToken),

  // Kid-facing queues + shop
  pendingMiniGameGrants: (kioskToken?: string) => req<MiniGamePlaySession[]>('/mini-games/pending', undefined, kioskToken),
  pendingMiniGamePurchases: (kioskToken?: string) => req<MiniGamePlaySession[]>('/mini-games/purchases/pending', undefined, kioskToken),
  miniGameShop: (kioskToken?: string) => req<PublishedMiniGameItem[]>('/mini-games/shop', undefined, kioskToken),
  purchaseMiniGameTier: (tierId: string, kioskToken?: string) =>
    req(`/mini-games/tiers/${tierId}/purchase`, { method: 'POST' }, kioskToken),

  // Play sessions - `kind` picks the grant vs. purchase route, identical
  // shape either way past this point (PLANNING.md §18).
  startMiniGamePlay: (kind: 'grant' | 'purchase', id: string, kioskToken?: string) =>
    req(`/mini-games/${kind === 'grant' ? 'grants' : 'purchases'}/${id}/start`, { method: 'POST' }, kioskToken),
  playMiniGame: (
    kind: 'grant' | 'purchase',
    id: string,
    report: { won: boolean; stepsCompleted: number; totalSteps: number; timeTakenSeconds: number },
    kioskToken?: string,
  ) =>
    req<MiniGamePlayResult>(
      `/mini-games/${kind === 'grant' ? 'grants' : 'purchases'}/${id}/play`,
      { method: 'POST', body: JSON.stringify(report) },
      kioskToken,
    ),

  // Publishing (adult-only)
  publishedMiniGames: (kioskToken?: string) => req<PublishedMiniGameItem[]>('/mini-games/published', undefined, kioskToken),
  publishMiniGame: (miniGameId: string, tiers: MiniGameTierInput[], purchaseLimitCount?: number, purchaseLimitPeriod?: string) =>
    req<PublishedMiniGameItem>('/mini-games/published', {
      method: 'POST',
      body: JSON.stringify({ miniGameId, tiers, purchaseLimitCount, purchaseLimitPeriod }),
    }),
  setMiniGamePublishedActive: (id: string, active: boolean) =>
    req(`/mini-games/published/${id}/active`, { method: 'PATCH', body: JSON.stringify({ active }) }),
  updateMiniGameTiers: (id: string, tiers: MiniGameTierInput[], purchaseLimitCount?: number, purchaseLimitPeriod?: string) =>
    req<PublishedMiniGameItem>(`/mini-games/published/${id}/tiers`, {
      method: 'PATCH',
      body: JSON.stringify({ tiers, purchaseLimitCount, purchaseLimitPeriod }),
    }),
  deletePublishedMiniGame: (id: string) => req(`/mini-games/published/${id}`, { method: 'DELETE' }),
  // Recent plays + clearing one out of the purchase-limit count - see
  // MiniGamesService.recentPurchases/deletePurchaseRecord.
  recentMiniGamePurchases: (publishedGameId: string) => req<MiniGamePurchaseRecord[]>(`/mini-games/published/${publishedGameId}/purchases`),
  deleteMiniGamePurchase: (id: string) => req(`/mini-games/purchases/${id}`, { method: 'DELETE' }),

  // ---------- Learning games ----------
  learningGrades: () => req<EduGradeRow[]>('/learning/grades'),
  setLearningGrade: (userId: string, subject: EduSubject, grade: number) =>
    req<{ grade: number }>('/learning/grades', { method: 'PATCH', body: JSON.stringify({ userId, subject, grade }) }),
  learningSettings: () => req<LearningGamesSettings>('/learning/settings'),
  updateLearningSettings: (tokensPerCorrect: number, bonusPool: PoolEntry[], dailySessionCap?: number | null) =>
    req<LearningGamesSettings>('/learning/settings', { method: 'PATCH', body: JSON.stringify({ tokensPerCorrect, bonusPool, dailySessionCap }) }),
  // `grade` below the kid's own = a Monster Hunt at that grade.
  startLearningSession: (subject: EduSubject, kioskToken?: string, grade?: number) =>
    req<EduSessionStart>('/learning/sessions', { method: 'POST', body: JSON.stringify({ subject, grade }) }, kioskToken),
  answerLearningQuestion: (sessionId: string, questionId: string, given: string, kioskToken?: string) =>
    req<EduAnswerResult>(`/learning/sessions/${sessionId}/answer`, { method: 'POST', body: JSON.stringify({ questionId, given }) }, kioskToken),
  startRedemption: (sessionId: string, accept: boolean, kioskToken?: string) =>
    req<EduRedemptionStart>(`/learning/sessions/${sessionId}/redemption`, { method: 'POST', body: JSON.stringify({ accept }) }, kioskToken),
  answerRedemption: (sessionId: string, given: string, kioskToken?: string) =>
    req<EduRedemptionResult>(`/learning/sessions/${sessionId}/redemption/answer`, { method: 'POST', body: JSON.stringify({ given }) }, kioskToken),
  advanceLearningSession: (sessionId: string, kioskToken?: string) =>
    req<EduAdvanceResult>(`/learning/sessions/${sessionId}/advance`, { method: 'POST' }, kioskToken),
  abandonLearningSession: (sessionId: string, kioskToken?: string) =>
    req<{ ok: true }>(`/learning/sessions/${sessionId}/abandon`, { method: 'POST' }, kioskToken),
  learningProgress: (userId: string, kioskToken?: string) => req<EduProgress>(`/learning/progress/${userId}`, {}, kioskToken),
  learningStickers: (userId: string, kioskToken?: string) => req<EduStickerBook>(`/learning/stickers/${userId}`, {}, kioskToken),
  // ---- Question bank admin (owner-only) ----
  listEduQuestions: (
    filters: { subject?: EduSubject; grade?: number; type?: string; search?: string; activeOnly?: boolean },
    skip: number,
    take = 30,
  ) => {
    const params = new URLSearchParams();
    if (filters.subject) params.set('subject', filters.subject);
    if (filters.grade != null) params.set('grade', String(filters.grade));
    if (filters.type) params.set('type', filters.type);
    if (filters.search) params.set('search', filters.search);
    if (filters.activeOnly) params.set('activeOnly', 'true');
    params.set('skip', String(skip));
    params.set('take', String(take));
    return req<{ items: EduQuestionRow[]; hasMore: boolean }>(`/learning/questions?${params}`);
  },
  eduQuestionHealth: () =>
    req<Array<{ id: string; subject: EduSubject; grade: number; type: EduQuestionType; prompt: string; answer: string; kidsStuck: number; mostAttempts: number }>>(
      '/learning/questions-health',
    ),
  uploadEduMedia: (kind: 'IMAGE' | 'AUDIO', dataUri: string) =>
    req<EduMediaUpload>('/learning/media', { method: 'POST', body: JSON.stringify({ kind, dataUri }) }),
  getEduQuestion: (id: string) => req<EduQuestionDetail>(`/learning/questions/${id}`),
  createEduQuestion: (dto: EduQuestionInput) => req<EduQuestionDetail>('/learning/questions', { method: 'POST', body: JSON.stringify(dto) }),
  updateEduQuestion: (id: string, dto: Partial<EduQuestionInput>) =>
    req<EduQuestionDetail>(`/learning/questions/${id}`, { method: 'PATCH', body: JSON.stringify(dto) }),
  deleteEduQuestion: (id: string) => req<{ ok: true }>(`/learning/questions/${id}`, { method: 'DELETE' }),
};

// Chore/member operations bound to an auth context: the browser cookie (default)
// or a kiosk token (when acting as a profile selected on the touch hub).
export function choreClient(kioskToken?: string) {
  return {
    chores: () => req<Chore[]>('/chores', undefined, kioskToken),
    balances: () => req<Balance[]>('/chores/balances', undefined, kioskToken),
    members: () => req<Member[]>('/auth/members', undefined, kioskToken),
    familySettings: () => req<FamilySettings>('/family/settings', undefined, kioskToken),
    locations: () => req<FamilyLocation[]>('/locations', undefined, kioskToken),
    createChore: (body: Record<string, unknown>) =>
      req<Chore>('/chores', { method: 'POST', body: JSON.stringify(body) }, kioskToken),
    updateChore: (id: string, body: Record<string, unknown>) =>
      req<Chore>(`/chores/${id}`, { method: 'PATCH', body: JSON.stringify(body) }, kioskToken),
    deleteChore: (id: string) => req(`/chores/${id}`, { method: 'DELETE' }, kioskToken),
    reopenChore: (id: string) => req(`/chores/${id}/reopen`, { method: 'POST' }, kioskToken),
    claimInstance: (instanceId: string) =>
      req(`/chores/instances/${instanceId}/claim`, { method: 'POST' }, kioskToken),
    // Kid backing out of their own still-open claim - the adult-only
    // assignInstance below can reassign anyone's claim any time instead.
    unclaimInstance: (instanceId: string) =>
      req(`/chores/instances/${instanceId}/unclaim`, { method: 'POST' }, kioskToken),
    assignInstance: (instanceId: string, userId: string | null) =>
      req(`/chores/instances/${instanceId}/assign`, { method: 'POST', body: JSON.stringify({ userId }) }, kioskToken),
    checkItem: (instanceId: string, checklistId: string, checked: boolean) =>
      req(`/chores/instances/${instanceId}/check`, { method: 'POST', body: JSON.stringify({ checklistId, checked }) }, kioskToken),
    completeInstance: (instanceId: string) =>
      req(`/chores/instances/${instanceId}/complete`, { method: 'POST' }, kioskToken),
    skipInstance: (instanceId: string) =>
      req(`/chores/instances/${instanceId}/skip`, { method: 'POST' }, kioskToken),
    unskipInstance: (instanceId: string) =>
      req(`/chores/instances/${instanceId}/unskip`, { method: 'POST' }, kioskToken),
    attachProof: (instanceId: string, image: string) =>
      req(`/chores/instances/${instanceId}/proof`, { method: 'POST', body: JSON.stringify({ image }) }, kioskToken),
    proofImage: (instanceId: string) => req<{ image: string | null }>(`/chores/instances/${instanceId}/proof`, undefined, kioskToken),
    pendingWheels: () => req<PendingWheel[]>('/wheels/pending', undefined, kioskToken),
    spinWheel: (id: string) => req<SpinResponse>(`/wheels/${id}/spin`, { method: 'POST' }, kioskToken),
    approveInstance: (instanceId: string) =>
      req(`/chores/instances/${instanceId}/approve`, { method: 'POST' }, kioskToken),
    rejectInstance: (instanceId: string) =>
      req(`/chores/instances/${instanceId}/reject`, { method: 'POST' }, kioskToken),
    backfillInstance: (instanceId: string, userId?: string) =>
      req(`/chores/instances/${instanceId}/backfill`, { method: 'POST', body: JSON.stringify({ userId }) }, kioskToken),
    // opts is exactly one of {tokens} (flat bonus) or {draw: true} (roll the
    // configured pool) - the server rejects anything else.
    grantBonus: (instanceId: string, opts: { tokens?: number; draw?: boolean }) =>
      req<{ ok: true; kind: 'TOKENS' | 'DRAW'; amount?: number }>(`/chores/instances/${instanceId}/bonus`, { method: 'POST', body: JSON.stringify(opts) }, kioskToken),
    // "No thanks, not this one" - drops it off the "Ready for a bonus?"
    // panel without granting anything.
    dismissBonus: (instanceId: string) =>
      req<{ ok: true }>(`/chores/instances/${instanceId}/bonus/dismiss`, { method: 'POST' }, kioskToken),
    choreBonusSettings: () => req<ChoreBonusSettings>('/chores/bonus-settings', undefined, kioskToken),
    updateChoreBonusSettings: (enabled: boolean, pool: PoolEntry[]) =>
      req<ChoreBonusSettings>('/chores/bonus-settings', { method: 'PATCH', body: JSON.stringify({ enabled, pool }) }, kioskToken),
  };
}

export type ChoreClient = ReturnType<typeof choreClient>;

// Prize/redeem operations bound to the same auth context as choreClient -
// lets a kid browse and redeem prizes from the kiosk (adding/editing prizes
// stays admin-portal-only, so there's no create/update/delete here).
export function prizeClient(kioskToken?: string) {
  return {
    prizes: () => req<StorePrize[]>('/prizes', undefined, kioskToken),
    redeemPrize: (id: string, quantity?: number) =>
      req<Redemption>(`/prizes/${id}/redeem`, { method: 'POST', body: JSON.stringify({ quantity }) }, kioskToken),
    tokenBalance: (userId?: string) =>
      req<{ userId: string; balance: number }>(`/tokens/balance${userId ? `?userId=${userId}` : ''}`, undefined, kioskToken),
    familySettings: () => req<FamilySettings>('/family/settings', undefined, kioskToken),
    redemptions: (userId: string) => req<{ items: Redemption[]; hasMore: boolean }>(`/prizes/redemptions?userId=${userId}`, undefined, kioskToken),
    suggestPrize: (body: { name: string; description?: string; image?: string; url?: string }) =>
      req<StorePrize>('/prizes/suggest', { method: 'POST', body: JSON.stringify(body) }, kioskToken),
    // Family-wide, not scoped to one person - for the kiosk's adult-only
    // "pending approvals" panel. Filter to status REQUESTED client-side.
    // Server now always paginates this route ({items, hasMore}) - unwrap
    // here since this call is a live pending-queue, not a browsable list.
    allRedemptions: () => req<{ items: Redemption[]; hasMore: boolean }>('/prizes/redemptions', undefined, kioskToken).then((r) => r.items),
    fulfillRedemption: (id: string) => req(`/prizes/redemptions/${id}/fulfill`, { method: 'POST' }, kioskToken),
    rejectRedemption: (id: string) => req(`/prizes/redemptions/${id}/reject`, { method: 'POST' }, kioskToken),
    adjustTokens: (body: { userId: string; delta: number; reason: string; type?: 'MANUAL' | 'PHYSICAL' }) =>
      req<LedgerEntry>('/tokens/adjust', { method: 'POST', body: JSON.stringify(body) }, kioskToken),
    commonReasons: () => req<string[]>('/tokens/reasons', undefined, kioskToken),
    awardsCatalog: () => req<AwardCatalogItem[]>('/awards', undefined, kioskToken),
    grantAward: (
      id: string,
      body: { userId: string; note?: string; tokenValue?: number; streakFreezeValue?: number; wheelMin?: number; wheelMax?: number },
    ) =>
      req(`/awards/${id}/grant`, { method: 'POST', body: JSON.stringify(body) }, kioskToken),
    listUsers: () => req<Member[]>('/users', undefined, kioskToken),
    setPin: (userId: string, pin: string | null) =>
      req(`/users/${userId}/pin`, { method: 'PUT', body: JSON.stringify({ pin }) }, kioskToken),
    setColorTheme: (colorTheme: string) =>
      req<{ ok: boolean; colorTheme: string }>(
        '/users/me/color-theme',
        { method: 'PUT', body: JSON.stringify({ colorTheme }) },
        kioskToken,
      ),
  };
}

export type PrizeClient = ReturnType<typeof prizeClient>;

// The phone-upload page: no sign-in, the secret in the link is the credential.
export async function photoDropInfo(token: string): Promise<{ albumName: string; expiresAt: string; remaining: number }> {
  const res = await fetch(`${BASE}/photo-drop/${encodeURIComponent(token)}`);
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.message ?? 'This link is not valid');
  return res.json();
}
export async function photoDropUpload(token: string, body: { image: string; thumb?: string; takenAt: string | null }): Promise<void> {
  const res = await fetch(`${BASE}/photo-drop/${encodeURIComponent(token)}/photos`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.message ?? 'Upload failed');
}
