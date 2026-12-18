import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import {
  api,
  downloadFamilyExport,
  COLOR_THEMES,
  type Me,
  type Member,
  type SharedCalendar,
  type DisplayConfig,
  type DisplayPatch,
  type FamilyLocation,
} from '../api';
import { CalendarFilterDropdown } from './CalendarPage';
import MembersManager from '../MembersManager';
import DisplayAccess from '../DisplayAccess';
import FeaturesTab from './FeaturesTab';
import IconsTab from './IconsTab';
import { useDialog } from '../Dialog';
import Collapsible, { SettingsSection } from '../Collapsible';
import { ScreensaverLibraryManager, ScreensaverLook } from '../ScreensaverSettings';
import { ScreensaverSources } from '../ScreensaverSources';
import { resizeImageFile } from '../Prize';

type TabId = 'features' | 'family' | 'calendars' | 'displays' | 'icons';

const TAB_LABELS: Record<TabId, string> = {
  features: 'Features',
  family: 'Family',
  calendars: 'Calendars',
  displays: 'Displays',
  icons: 'Icons',
};

// Old ?tab= values that still show up in bookmarks and older links:
// Locations moved into Family; the owner-only Instance tab moved out to its
// own page (/owner, handled below).
const TAB_ALIASES: Record<string, TabId> = { locations: 'family' };

// One tab rail instead of three different reveal patterns. Which tabs exist
// is exactly the isFamilyManager/isAdult logic this page always had. The
// instance-wide, owner-only pieces (families, holidays, updates, the shared
// question bank, platform icon defaults) live on Owner Settings now - this
// page is only ever about ONE family.
export default function SettingsPage({ me }: { me: Me }) {
  const isOwner = me.role === 'OWNER';
  const isFamilyManager = isOwner || me.role === 'FAMILY_MANAGER';
  // Route itself (App.tsx) already gates /settings to isAdult - the "family"
  // tab (people, locations) needs nothing tighter than that.

  const tabs: TabId[] = [
    ...(isFamilyManager ? (['features'] as TabId[]) : []),
    'family',
    ...(isFamilyManager ? (['calendars'] as TabId[]) : []),
    ...(isFamilyManager ? (['displays'] as TabId[]) : []),
    ...(isFamilyManager ? (['icons'] as TabId[]) : []),
  ];
  // ?tab= for direct links - invalid/inaccessible values fall through the
  // tabs.includes() guard below same as any other stale tab value.
  const [params, setParams] = useSearchParams();
  const rawTab = params.get('tab') ?? '';
  const [tab, setTab] = useState<TabId>(((TAB_ALIASES[rawTab] ?? rawTab) as TabId) || tabs[0]);
  const activeTab = tabs.includes(tab) ? tab : tabs[0];
  function selectTab(t: TabId) {
    setTab(t);
    setParams(t === tabs[0] ? {} : { tab: t }, { replace: true });
  }

  if (rawTab === 'instance' && isOwner) return <Navigate to="/owner" replace />;

  return (
    <div className="space-y-5">
      <h2 className="text-lg font-semibold">Family Settings</h2>

      {/* Pills, not a wrapped text row: each is a real 44px tap target and
          five fit one line on a phone. overflow-x-auto is the safety net for
          a big text-size setting. */}
      <div className="no-print flex gap-1 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="tablist" aria-label="Family settings">
        {tabs.map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={activeTab === t}
            onClick={() => selectTab(t)}
            className={`min-h-11 flex-1 shrink-0 rounded-full px-2 py-2 text-xs font-medium sm:flex-none sm:px-4 sm:text-sm ${activeTab === t ? 'bg-slate-800 text-white' : 'text-slate-600 hover:bg-slate-100'}`}
          >
            {TAB_LABELS[t]}
          </button>
        ))}
      </div>

      <div className="space-y-4">
        {activeTab === 'features' && <FeaturesTab />}
        {activeTab === 'family' && (
          <>
            <MembersManager me={me} />
            <SettingsSection
              id="locations"
              title="Locations"
              hint="For split households"
              help="Group people so calendars and displays can be scoped per house."
            >
              <LocationsSetting />
            </SettingsSection>
            {isFamilyManager && (
              <SettingsSection
                title="Your data"
                hint="Download everything as one file"
                help="Download everything your family has entered (people, chores, tokens, prizes, awards, rules, calendars, household lists) as one JSON file. Passwords, PINs and sign-in tokens are never included."
              >
                <ExportDataButton />
              </SettingsSection>
            )}
          </>
        )}
        {activeTab === 'calendars' && (
          <>
            <SettingsSection
              title="Calendar colors"
              hint="The color everyone sees for each calendar"
              help="The default color everyone sees for a calendar (Google or local), unless they've picked their own in My Account."
              defaultOpen
            >
              <CalendarColorsSetting />
            </SettingsSection>
            <SettingsSection
              title="Calendars by location"
              hint="Which house sees which Google calendar"
              help="Which locations see each shared Google calendar - leave a calendar with no locations checked to show it to the whole family. Displays follow this automatically unless one's been given its own specific calendar list."
            >
              <CalendarLocationsSetting />
            </SettingsSection>
            <SettingsSection
              title="Local calendars and calendar links"
              hint="Calendars that live in the app, or follow a link (iCloud, Outlook, school)"
              help="A local calendar lives in the app; give one a location to scope it to a household. A calendar link is a read-only copy of someone else's calendar (an iCloud, Outlook, school or team ICS link) that refreshes about every 15 minutes. Set either kind's color under Calendar colors, alongside every other calendar's."
            >
              <LocalCalendarsSetting />
            </SettingsSection>
          </>
        )}
        {activeTab === 'displays' && (
          <>
            <DisplaysManager />
            <SettingsSection
              title="Screensaver photos"
              hint="The photo library every display can play from"
              help="Photos a display can play as a slideshow when it goes idle. Each display chooses its albums, order and timing under its own Screensaver group above."
            >
              <ScreensaverLibraryManager />
              <div className="mt-4">
                <ScreensaverSources />
              </div>
            </SettingsSection>
            <SettingsSection title="Kiosk links" hint="Mint or revoke the links a wall screen opens" help="Mint or revoke the bearer-token links a physical kiosk actually opens.">
              <DisplayAccess />
            </SettingsSection>
          </>
        )}
        {activeTab === 'icons' && <IconsTab scope="family" />}
      </div>
    </div>
  );
}

function ExportDataButton() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-col items-start gap-2">
      <button
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            await downloadFamilyExport();
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
        className="rounded bg-slate-800 px-3 py-1.5 text-sm text-white hover:bg-slate-700 disabled:opacity-50"
      >
        {busy ? 'Preparing...' : 'Download my family data'}
      </button>
      {error && <p className="text-xs text-red-500">{error}</p>}
    </div>
  );
}

// Consistent labeled-field shell for every form control on this page - label
// above, control below, optional help text. Matches the pattern ChoresPanel's
// forms already use, so Settings reads like the rest of the app instead of
// its own thing.
function Field({ label, help, children }: { label: string; help?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="text-sm font-medium text-slate-700">{label}</span>
      {/* help sits under the label on phones, inline once there's room */}
      {help && <span className="mt-0.5 block text-xs text-slate-400 sm:ml-2 sm:mt-0 sm:inline">{help}</span>}
      <div className="mt-1.5">{children}</div>
    </label>
  );
}

// Real, complete IANA zone list straight from the browser - every modern
// browser (including iOS Safari 15.4+) supports this. Falls back to a short
// curated list on anything ancient enough not to.
const TIMEZONES: string[] =
  typeof Intl.supportedValuesOf === 'function'
    ? Intl.supportedValuesOf('timeZone')
    : ['UTC', 'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles'];

function LocationsSetting() {
  const [locations, setLocations] = useState<FamilyLocation[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [name, setName] = useState('');

  const refresh = useCallback(async () => {
    const [l, m] = await Promise.all([api.locations(), api.listUsers()]);
    setLocations(l);
    setMembers(m);
  }, []);
  useEffect(() => {
    refresh();
  }, [refresh]);

  async function add() {
    if (!name.trim()) return;
    await api.createLocation(name.trim());
    setName('');
    await refresh();
  }
  async function toggle(locId: string, userId: string, on: boolean) {
    if (on) await api.assignLocation(locId, userId);
    else await api.unassignLocation(locId, userId);
    await refresh();
  }
  async function setTimezone(locId: string, timezone: string) {
    await api.updateLocation(locId, { timezone });
    await refresh();
  }

  return (
    <div className="space-y-4">
      <Field label="Add a location">
        <div className="flex flex-wrap gap-2">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && add()}
            placeholder="e.g. Mom's house"
            className="min-w-0 flex-1 rounded border px-3 py-1.5 text-sm sm:max-w-xs"
          />
          <button onClick={add} className="rounded bg-slate-800 px-3 py-1.5 text-sm text-white hover:bg-slate-700">
            Add
          </button>
        </div>
      </Field>

      <ul className="space-y-3">
        {locations.map((loc) => {
          const assigned = new Set(loc.users.map((u) => u.userId));
          return (
            <li key={loc.id} className="card-nested rounded-lg p-3">
              <div className="flex items-center justify-between">
                <span className="font-medium">{loc.name}</span>
                <button
                  onClick={async () => {
                    await api.deleteLocation(loc.id);
                    await refresh();
                  }}
                  className="btn-delete rounded px-2 py-0.5 text-xs"
                >
                  Delete
                </button>
              </div>

              <div className="mt-3">
                <Field label="Timezone" help='chore due dates and "missed" checks at this location use this'>
                  <select
                    value={loc.timezone}
                    onChange={(e) => setTimezone(loc.id, e.target.value)}
                    className="w-full max-w-xs rounded border px-2 py-1.5 text-sm"
                  >
                    {!TIMEZONES.includes(loc.timezone) && <option value={loc.timezone}>{loc.timezone}</option>}
                    {TIMEZONES.map((tz) => (
                      <option key={tz} value={tz}>
                        {tz}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>

              <div className="mt-3">
                <span className="text-xs text-slate-500">Who's here:</span>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {members.map((m) => {
                    const on = assigned.has(m.id);
                    return (
                      <button
                        key={m.id}
                        onClick={() => toggle(loc.id, m.id, !on)}
                        className={`rounded-full border px-3 py-1 text-xs ${
                          on ? 'bg-slate-800 text-white' : 'hover:bg-slate-50'
                        }`}
                      >
                        {m.displayName}
                      </button>
                    );
                  })}
                </div>
              </div>
            </li>
          );
        })}
        {locations.length === 0 && <li className="text-sm text-slate-400">No locations yet.</li>}
      </ul>
    </div>
  );
}

const CALENDAR_COLORS = ['#ef4444', '#f97316', '#eab308', '#22c55e', '#0ea5e9', '#6366f1', '#a855f7', '#ec4899'];

function agoLabel(iso: string | null | undefined): string {
  if (!iso) return 'not yet';
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 90) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} minutes ago`;
  if (s < 86400) return `${Math.round(s / 3600)} hours ago`;
  return `${Math.round(s / 86400)} days ago`;
}

// The follow-a-link part of a calendar row: where it comes from, how the last
// refresh went, and the two things worth doing to it (refresh now, swap the link).
function SubscriptionInfo({ c, onChanged }: { c: SharedCalendar; onChanged: () => Promise<void> }) {
  const sub = c.subscription;
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [url, setUrl] = useState('');
  const [err, setErr] = useState('');
  if (!sub) return null;
  const failed = !!sub.status && sub.status.startsWith('Could not refresh');

  async function refresh() {
    setBusy(true);
    setErr('');
    try {
      await api.refreshCalendarLink(c.id);
      await onChanged();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function saveLink() {
    if (!url.trim()) return;
    setBusy(true);
    setErr('');
    try {
      await api.changeCalendarLink(c.id, url.trim());
      setUrl('');
      setEditing(false);
      await onChanged();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-1.5 rounded border px-2.5 py-2 text-xs">
      <div className="text-slate-500">
        Follows <span className="font-medium text-slate-700">{sub.host ?? 'a calendar link'}</span> (read-only). Last refreshed {agoLabel(sub.syncedAt)}.
      </div>
      {sub.status && <div className={failed ? 'text-red-600' : 'text-slate-500'}>{sub.status}</div>}
      <div className="flex flex-wrap items-center gap-2">
        <button onClick={refresh} disabled={busy} className="rounded border px-2 py-0.5 hover:bg-slate-50 disabled:opacity-50">
          {busy ? 'Working...' : 'Refresh now'}
        </button>
        <button onClick={() => setEditing((v) => !v)} className="rounded border px-2 py-0.5 hover:bg-slate-50">
          {editing ? 'Cancel' : 'Change link'}
        </button>
      </div>
      {editing && (
        <div className="flex flex-wrap gap-2">
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && saveLink()}
            placeholder="Paste the new calendar link"
            className="min-w-0 flex-1 rounded border px-2 py-1 text-sm"
          />
          <button onClick={saveLink} disabled={busy || !url.trim()} className="rounded bg-slate-800 px-3 py-1 text-sm text-white hover:bg-slate-700 disabled:opacity-50">
            Save link
          </button>
        </div>
      )}
      {err && <div className="text-red-600">{err}</div>}
    </div>
  );
}

function LocalCalendarsSetting() {
  const { confirm } = useDialog();
  const [calendars, setCalendars] = useState<SharedCalendar[]>([]);
  const [locations, setLocations] = useState<FamilyLocation[]>([]);
  const [name, setName] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [linkName, setLinkName] = useState('');
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkErr, setLinkErr] = useState('');
  const [linkOk, setLinkOk] = useState('');

  const refresh = useCallback(async () => {
    const [c, l] = await Promise.all([api.localCalendars(), api.locations()]);
    setCalendars(c);
    setLocations(l);
  }, []);
  useEffect(() => {
    refresh();
  }, [refresh]);

  async function add() {
    if (!name.trim()) return;
    await api.createLocalCalendar({ name: name.trim(), color: CALENDAR_COLORS[calendars.length % CALENDAR_COLORS.length] });
    setName('');
    await refresh();
  }
  async function follow() {
    if (!linkUrl.trim() || linkBusy) return;
    setLinkBusy(true);
    setLinkErr('');
    setLinkOk('');
    try {
      const r = await api.subscribeCalendar({
        url: linkUrl.trim(),
        name: linkName.trim() || undefined,
        color: CALENDAR_COLORS[calendars.length % CALENDAR_COLORS.length],
      });
      setLinkUrl('');
      setLinkName('');
      setLinkOk(`Following "${r.name}". ${r.status}.`);
      await refresh();
    } catch (e) {
      setLinkErr((e as Error).message);
    } finally {
      setLinkBusy(false);
    }
  }
  async function patch(id: string, body: Partial<{ name: string; color: string; image: string | null; locationId: string | null }>) {
    await api.updateLocalCalendar(id, body);
    await refresh();
  }
  async function del(id: string, calName: string) {
    if (await confirm(`Delete "${calName}"? This deletes all its events too.`, { danger: true, confirmLabel: 'Delete' })) {
      await api.deleteLocalCalendar(id);
      await refresh();
    }
  }
  async function onPhotoFile(id: string, file: File | undefined) {
    if (!file) return;
    const dataUri = await resizeImageFile(file, 160, 0.8);
    await patch(id, { image: dataUri });
  }

  return (
    <div className="space-y-4">
      <Field label="Add a local calendar">
        <div className="flex flex-wrap gap-2">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && add()}
            placeholder="e.g. Shea Family"
            className="min-w-0 flex-1 rounded border px-3 py-1.5 text-sm sm:max-w-xs"
          />
          <button onClick={add} className="rounded bg-slate-800 px-3 py-1.5 text-sm text-white hover:bg-slate-700">
            Add
          </button>
        </div>
      </Field>

      <Field label="Follow a calendar link">
        <div className="space-y-2">
          <div className="flex flex-wrap gap-2">
            <input
              value={linkUrl}
              onChange={(e) => setLinkUrl(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && follow()}
              placeholder="Paste a public calendar link (webcal:// or https://)"
              className="min-w-0 flex-1 rounded border px-3 py-1.5 text-sm"
            />
            <input
              value={linkName}
              onChange={(e) => setLinkName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && follow()}
              placeholder="Name (optional)"
              className="min-w-0 rounded border px-3 py-1.5 text-sm sm:w-44"
            />
            <button
              onClick={follow}
              disabled={linkBusy || !linkUrl.trim()}
              className="rounded bg-slate-800 px-3 py-1.5 text-sm text-white hover:bg-slate-700 disabled:opacity-50"
            >
              {linkBusy ? 'Checking...' : 'Follow'}
            </button>
          </div>
          <p className="text-xs text-slate-500">
            iCloud: Calendar app, share the calendar, turn on Public Calendar, copy the link. Outlook: Settings, Shared calendars, Publish a calendar, copy the ICS link.
            Google: Settings for the calendar, Secret address in iCal format. It is a read-only copy that refreshes about every 15 minutes.
          </p>
          {linkErr && <p className="text-sm text-red-600">{linkErr}</p>}
          {linkOk && <p className="text-sm text-emerald-600">{linkOk}</p>}
        </div>
      </Field>

      <ul className="space-y-2">
        {calendars.map((c) => (
          // Two rows, not one long flex-wrap line: the name input is the one
          // field that actually needs room to be usable, and it used to share
          // a row with the photo control, "Remove photo" (a fixed-width text
          // button that doesn't shrink), the location select, AND Delete -
          // on a narrow phone that squeezed the name input down to 2-3
          // visible characters, unreadable and barely editable. Photo +
          // name own the top row now; everything else (which only needs
          // occasional access, not constant typing room) wraps on its own
          // row below.
          <li key={c.id} className="card-nested space-y-2 rounded-lg p-3">
            <div className="flex items-center gap-3">
              <label
                title="Upload a photo so this calendar is recognizable at a glance - defaults to just the color swatch if you skip this."
                className="relative h-9 w-9 shrink-0 cursor-pointer overflow-hidden rounded-full border"
                style={!c.image ? { background: c.color ?? '#94a3b8' } : undefined}
              >
                {c.image && <img src={c.image} alt="" className="h-full w-full object-cover" />}
                <input
                  type="file"
                  accept="image/*"
                  onChange={(e) => onPhotoFile(c.id, e.target.files?.[0])}
                  className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                />
              </label>
              <input
                defaultValue={c.name}
                onBlur={(e) => e.target.value.trim() && e.target.value !== c.name && patch(c.id, { name: e.target.value.trim() })}
                className="min-w-0 flex-1 rounded border px-2 py-1 text-sm"
              />
            </div>
            <SubscriptionInfo c={c} onChanged={refresh} />
            <div className="flex flex-wrap items-center gap-2">
              {c.image && (
                <button
                  onClick={() => patch(c.id, { image: null })}
                  className="shrink-0 text-xs text-slate-400 hover:text-slate-600"
                  title="Remove photo, go back to just the color swatch"
                >
                  Remove photo
                </button>
              )}
              <select
                value={c.locationId ?? ''}
                onChange={(e) => patch(c.id, { locationId: e.target.value || null })}
                className="min-w-0 flex-1 rounded border px-2 py-1 text-sm sm:flex-none"
              >
                <option value="">Whole family</option>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
              <button onClick={() => del(c.id, c.name)} className="btn-delete ml-auto shrink-0 rounded px-2 py-0.5 text-xs">
                Delete
              </button>
            </div>
          </li>
        ))}
        {calendars.length === 0 && <li className="text-sm text-slate-400">No local calendars or calendar links yet - add one above.</li>}
      </ul>
    </div>
  );
}

// Owner/family-manager only: the shared default color for every calendar in
// the family, Google-backed or local - one list, one control, instead of
// local calendars having their own separate (and redundant) color picker
// down in LocalCalendarsSetting below. A personal override set in My Account
// still wins over this for whoever set one; this just changes what everyone
// else sees.
function CalendarColorsSetting() {
  const [calendars, setCalendars] = useState<SharedCalendar[]>([]);
  const [savingId, setSavingId] = useState<string | null>(null);

  const refresh = useCallback(() => {
    api.sharedCalendars().then(setCalendars).catch(() => setCalendars([]));
  }, []);
  useEffect(() => {
    refresh();
  }, [refresh]);

  async function setColor(id: string, color: string) {
    setSavingId(id);
    setCalendars((prev) => prev.map((c) => (c.id === id ? { ...c, color } : c)));
    try {
      await api.setCalendarBaseColor(id, color);
    } finally {
      setSavingId(null);
    }
  }

  // Holidays is a synthetic entry with no real row to recolor (see
  // HOLIDAYS_CALENDAR_ENTRY server-side) - skip it here.
  const editable = calendars.filter((c) => c.source !== 'holiday');

  return (
    <ul className="space-y-2">
      {editable.map((c) => (
        <li key={c.id} className="card-nested flex flex-wrap items-center gap-3 rounded-lg px-3 py-2">
          <span className="min-w-0 flex-1 break-words text-sm font-medium">{c.name}</span>
          <span className="shrink-0 text-xs text-slate-400">{c.source === 'local' ? 'Local' : 'Google'}</span>
          <input
            type="color"
            value={c.color ?? '#94a3b8'}
            onChange={(e) => setColor(c.id, e.target.value)}
            disabled={savingId === c.id}
            className="h-8 w-10 shrink-0 cursor-pointer rounded border p-0.5"
          />
        </li>
      ))}
      {editable.length === 0 && <li className="text-sm text-slate-400">No calendars yet.</li>}
    </ul>
  );
}

// Explicit per-location visibility for each shared Google calendar - see
// PLANNING.md §16. Replaces having to go re-pick calendars on every Display
// whenever sharing changes; a calendar checked here just shows up wherever
// it's checked, everywhere that reads calendar visibility (main app,
// Displays left on "Automatic"). Local calendars already have their own
// single-location field in LocalCalendarsSetting below and don't appear
// here - they don't need this, they never had the bug this fixes.
function CalendarLocationsSetting() {
  const [calendars, setCalendars] = useState<SharedCalendar[]>([]);
  const [locations, setLocations] = useState<FamilyLocation[]>([]);
  const [savingId, setSavingId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const [c, l] = await Promise.all([api.sharedCalendars(), api.locations()]);
    setCalendars(c);
    setLocations(l);
  }, []);
  useEffect(() => {
    refresh();
  }, [refresh]);

  async function toggle(calendarId: string, locationId: string, on: boolean) {
    const cal = calendars.find((c) => c.id === calendarId);
    if (!cal) return;
    const current = new Set(cal.locationIds ?? []);
    if (on) current.add(locationId);
    else current.delete(locationId);
    const next = [...current];
    setSavingId(calendarId);
    setCalendars((prev) => prev.map((c) => (c.id === calendarId ? { ...c, locationIds: next } : c)));
    try {
      await api.setCalendarLocations(calendarId, next);
    } catch {
      refresh(); // roll back to the real state if the save failed
    } finally {
      setSavingId(null);
    }
  }

  const google = calendars.filter((c) => c.source === 'google');

  if (locations.length === 0) {
    return <p className="text-sm text-slate-400">Add a location first (Family Settings &gt; Locations) for this to matter.</p>;
  }

  return (
    <ul className="space-y-3">
      {google.map((c) => {
        const checked = new Set(c.locationIds ?? []);
        return (
          <li key={c.id} className="card-nested rounded-lg p-3">
            <span className="break-words text-sm font-medium">{c.name}</span>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {locations.map((l) => {
                const on = checked.has(l.id);
                return (
                  <button
                    key={l.id}
                    onClick={() => toggle(c.id, l.id, !on)}
                    disabled={savingId === c.id}
                    className={`rounded-full border px-3 py-1 text-xs ${on ? 'bg-slate-800 text-white' : 'hover:bg-slate-50'}`}
                  >
                    {l.name}
                  </button>
                );
              })}
            </div>
            {checked.size === 0 && <p className="mt-1 text-xs text-slate-400">Shown to the whole family (nothing checked above).</p>}
          </li>
        );
      })}
      {google.length === 0 && <li className="text-sm text-slate-400">No Google calendars shared yet.</li>}
    </ul>
  );
}

// Not wrapped in a Section: each display is its own top-level collapsible
// (the Displays tab IS the displays), with "Add a display" as a small panel
// above them. Keeping the display at nesting level 0 means its groups are
// level 1 and the screensaver's sub-groups level 2 - every level a visibly
// different surface (see .cx in index.css).
function DisplaysManager() {
  const { confirm } = useDialog();
  const [displays, setDisplays] = useState<DisplayConfig[]>([]);
  const [locations, setLocations] = useState<FamilyLocation[]>([]);
  const [newName, setNewName] = useState('');
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback(async () => {
    const [d, l] = await Promise.all([api.listDisplays(), api.locations()]);
    setDisplays(d);
    setLocations(l);
    setLoaded(true);
  }, []);
  useEffect(() => {
    refresh();
  }, [refresh]);

  async function create() {
    if (!newName.trim()) return;
    // calendarIds omitted (not []) - a brand-new display starts on
    // "automatic" (inherit whatever's shared to its location), not blank.
    await api.createDisplay({ name: newName.trim(), enabledFeatures: ['calendar', 'chores'], theme: 'light' });
    setNewName('');
    await refresh();
  }
  async function patch(id: string, body: DisplayPatch) {
    await api.updateDisplay(id, body);
    await refresh();
  }
  async function del(id: string) {
    if (await confirm('Delete this display?', { danger: true, confirmLabel: 'Delete' })) {
      await api.deleteDisplay(id);
      await refresh();
    }
  }

  return (
    <>
      <section className="panel">
        <Field label="Add a display" help="One per kiosk, e.g. one per house. Each has its own calendars, features and look.">
          <div className="flex flex-wrap gap-2">
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && create()}
              placeholder="e.g. Kitchen"
              className="min-w-0 flex-1 rounded border px-3 py-1.5 text-sm sm:max-w-xs"
            />
            <button onClick={create} className="rounded bg-slate-800 px-3 py-1.5 text-sm text-white hover:bg-slate-700">
              Add
            </button>
          </div>
        </Field>
      </section>

      {displays.map((d) => (
        <DisplayRow
          key={d.id}
          display={d}
          locations={locations}
          startOpen={displays.length === 1}
          onPatch={(body) => patch(d.id, body)}
          onDelete={() => del(d.id)}
        />
      ))}
      {loaded && displays.length === 0 && <p className="px-1 text-sm text-slate-400">No displays yet - add one above.</p>}
    </>
  );
}

const FEATURES: Array<{ id: string; label: string }> = [
  { id: 'calendar', label: 'Calendar' },
  { id: 'chores', label: 'Chores' },
  { id: 'prizes', label: 'Prizes' },
  { id: 'miniGames', label: 'Mini-games' },
  { id: 'learningGames', label: 'Learning' },
  { id: 'meals', label: 'Meal plan' },
  { id: 'grocery', label: 'Grocery list' },
  { id: 'countdowns', label: 'Countdowns' },
  { id: 'announcements', label: 'Announcements' },
];

function DisplayRow({
  display: d,
  locations,
  startOpen,
  onPatch,
  onDelete,
}: {
  display: DisplayConfig;
  locations: FamilyLocation[];
  startOpen: boolean;
  onPatch: (body: DisplayPatch) => Promise<void>;
  onDelete: () => void;
}) {
  const [calendars, setCalendars] = useState<SharedCalendar[]>([]);
  const [reloaded, setReloaded] = useState(false);

  // Pushed over the SSE stream every kiosk on this display already holds
  // open - fixes a frozen/stuck Pi without walking over to it. Only reaches
  // a kiosk that's actually still connected; one whose display link was
  // revoked never had a live stream to push to in the first place.
  async function onReload() {
    await api.reloadDisplay(d.id);
    setReloaded(true);
    setTimeout(() => setReloaded(false), 2000);
  }

  useEffect(() => {
    api.displaysCalendars(d.locationId).then(setCalendars).catch(() => setCalendars([]));
  }, [d.locationId]);

  const inherited = d.calendarIds === null;
  const cals = new Set(inherited ? calendars.map((c) => c.id) : d.calendarIds);
  const feats = new Set(d.enabledFeatures);
  const locationName = locations.find((l) => l.id === d.locationId)?.name ?? 'Whole family';
  const screensaverHint =
    d.screensaverMinutes > 0
      ? `After ${d.screensaverMinutes} min idle: ${d.screensaver.mode === 'photos' ? 'photo slideshow' : 'clock'}`
      : 'Off';

  return (
    <Collapsible
      title={d.name}
      hint={`${locationName} · ${d.theme === 'dark' ? 'Dark' : 'Light'} · ${feats.size} feature${feats.size === 1 ? '' : 's'}`}
      defaultOpen={startOpen}
    >
      <div className="space-y-3">
        {/* Name on its own row, not squeezed between buttons - on a phone the
            input was left with barely enough room to show 3 characters of its
            own value. */}
        <Field label="Name">
          <input
            defaultValue={d.name}
            onBlur={(e) => e.target.value.trim() && e.target.value !== d.name && onPatch({ name: e.target.value.trim() })}
            className="w-full rounded border px-3 py-1.5 text-sm font-medium"
          />
        </Field>
        <div className="flex flex-wrap items-center gap-2">
          <button onClick={onReload} className="shrink-0 rounded border px-3 py-1.5 text-xs hover:bg-slate-50" title="Reload any kiosk currently showing this display">
            {reloaded ? '✓ Sent' : '🔄 Reload kiosk'}
          </button>
          <button onClick={onDelete} className="btn-delete ml-auto shrink-0 rounded px-3 py-1.5 text-xs">
            Delete display
          </button>
        </div>

        <Collapsible title="What it shows" hint="Location, calendars, features, weather">
          <div className="space-y-4">
            <Field label="Location" help="Limits this display to the people, and calendars, at one house.">
              <select
                value={d.locationId ?? ''}
                onChange={(e) => onPatch({ locationId: e.target.value || null })}
                className="w-full rounded border px-2 py-1.5 text-sm"
              >
                <option value="">All family members</option>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </Field>

            <Field label="Calendars shown">
              {/* "Automatic" (calendarIds: null) inherits whatever's shared to
                  this display's location (Family Settings > Calendars, §16) -
                  no more separately re-picking calendars here every time
                  sharing changes elsewhere. Switching to "Choose specific"
                  snapshots the current inherited set as the starting point,
                  so turning it on never blanks the display. */}
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={inherited} onChange={(e) => onPatch({ calendarIds: e.target.checked ? null : [...cals] })} />
                Automatic (match what's shared to this location)
              </label>
              {inherited ? (
                <p className="mt-1.5 text-xs text-slate-400">
                  {calendars.length ? calendars.map((c) => c.name).join(', ') : 'Nothing shared to this location yet.'}
                </p>
              ) : (
                <div className="mt-1.5">
                  <CalendarFilterDropdown
                    options={calendars}
                    visible={cals}
                    onChange={(next) => onPatch({ calendarIds: [...next] })}
                    label="Calendars"
                  />
                  {calendars.length === 0 && (
                    <p className="mt-1 text-xs text-slate-400">{d.locationId ? 'No calendars shared to this location.' : 'Add calendars first.'}</p>
                  )}
                </div>
              )}
            </Field>

            <Field label="Features">
              <div className="grid grid-cols-2 gap-x-3 gap-y-2.5 sm:grid-cols-3">
                {FEATURES.map((f) => (
                  <label key={f.id} className="flex items-center gap-1.5 text-sm">
                    <input
                      type="checkbox"
                      checked={feats.has(f.id)}
                      onChange={(e) => {
                        const n = new Set(feats);
                        if (e.target.checked) n.add(f.id);
                        else n.delete(f.id);
                        onPatch({ enabledFeatures: [...n] });
                      }}
                    />
                    {f.label}
                  </label>
                ))}
              </div>
            </Field>

            <Field label="Weather" help="Shown by the date, and on the screensaver. Leave blank to hide weather on this display.">
              <input
                defaultValue={d.weatherLocation ?? ''}
                placeholder="e.g. Phoenix, AZ"
                onBlur={(e) => {
                  const v = e.target.value.trim();
                  if (v !== (d.weatherLocation ?? '')) onPatch({ weatherLocation: v || null });
                }}
                className="w-full max-w-xs rounded border px-3 py-1.5 text-sm"
              />
            </Field>
          </div>
        </Collapsible>

        <Collapsible title="Look" hint="Light or dark, color theme, text size">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Theme">
              <select value={d.theme} onChange={(e) => onPatch({ theme: e.target.value })} className="w-full rounded border px-2 py-1.5 text-sm">
                <option value="light">Light</option>
                <option value="dark">Dark</option>
              </select>
            </Field>
            <Field label="Text size">
              <select
                value={d.fontSize}
                onChange={(e) => onPatch({ fontSize: e.target.value as DisplayConfig['fontSize'] })}
                className="w-full rounded border px-2 py-1.5 text-sm"
              >
                <option value="sm">Small</option>
                <option value="md">Normal</option>
                <option value="lg">Large</option>
                <option value="xl">Extra large</option>
              </select>
            </Field>
            <div className="sm:col-span-2">
              <Field label="Default color theme" help="Shown whenever nobody's signed in - a signed-in person's own color still takes over.">
                <select
                  value={d.colorTheme}
                  onChange={(e) => onPatch({ colorTheme: e.target.value })}
                  className="w-full rounded border px-2 py-1.5 text-sm sm:max-w-xs"
                >
                  {COLOR_THEMES.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
          </div>
        </Collapsible>

        <Collapsible title="Sound, bedtime and keyboard" hint="Chime, good-night screen, on-screen keyboard">
          <div className="space-y-4">
            <Field label="Sound effects" help="Celebration chime when someone completes a chore on this display.">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={d.soundEffects} onChange={(e) => onPatch({ soundEffects: e.target.checked })} />
                Play sounds
              </label>
            </Field>

            <Field label="Bedtime mode" help="Kiosk dims to a good-night screen inside this window. Leave blank to disable.">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <input
                  type="time"
                  value={d.bedtimeStart ?? ''}
                  onChange={(e) => onPatch({ bedtimeStart: e.target.value || null })}
                  className="rounded border px-2 py-1.5 text-sm"
                />
                <span className="text-slate-400">to</span>
                <input
                  type="time"
                  value={d.bedtimeEnd ?? ''}
                  onChange={(e) => onPatch({ bedtimeEnd: e.target.value || null })}
                  className="rounded border px-2 py-1.5 text-sm"
                />
              </div>
            </Field>

            <Field label="Touch keyboard" help="Turn this on for a touchscreen kiosk with no keyboard attached; leave it off if one's plugged in.">
              <label className="flex items-center gap-1.5 text-sm">
                <input type="checkbox" checked={d.onScreenKeyboard} onChange={(e) => onPatch({ onScreenKeyboard: e.target.checked })} />
                Pop up an on-screen keyboard when a text field is tapped
              </label>
            </Field>
          </div>
        </Collapsible>

        <Collapsible title="Screensaver" hint={screensaverHint}>
          <div className="space-y-4">
            <Field label="Start the screensaver after">
              {/* flex-wrap so this reads as one wrapping sentence on a phone. */}
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <input
                  type="number"
                  min={0}
                  defaultValue={d.screensaverMinutes}
                  onBlur={(e) => {
                    const n = Math.max(0, Math.floor(Number(e.target.value) || 0));
                    if (n !== d.screensaverMinutes) onPatch({ screensaverMinutes: n });
                  }}
                  className="w-20 rounded border px-2 py-1"
                />
                <span className="text-slate-500">idle minutes (0 = never). Tap anywhere to wake it.</span>
              </div>
            </Field>
            <ScreensaverLook settings={d.screensaver} onPatch={onPatch} />
          </div>
        </Collapsible>
      </div>
    </Collapsible>
  );
}
