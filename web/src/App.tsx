import { useEffect, useState, type ReactNode } from 'react';
import { Routes, Route, Navigate, useNavigate, useLocation } from 'react-router-dom';
import { api, loginUrl, pluralize, familyFeatureEnabled, type Me, type FamilySettings, type FontSize, type FamilyLocation, type MyPresence } from './api';
import { myLocationIds } from './displayScope';
import LocationJoinModal from './LocationJoinModal';
import PresenceModal from './PresenceModal';
import { setCelebrationSound } from './celebrate';
import { setSoundAssignments } from './sounds';
import { setTokensBadgeEnabled } from './TokenBadge';
import Nav from './Nav';
import KidApp from './KidApp';
import Logo from './Logo';
import LocalAuthForm from './LocalAuthForm';
import InstallNudge from './InstallNudge';
import FirstRunChecklist from './FirstRunChecklist';
import CalendarPage from './pages/CalendarPage';
import AwardCelebration from './AwardCelebration';
import ChoresPage from './pages/ChoresPage';
import StorePage from './pages/StorePage';
import PlayPage from './pages/PlayPage';
import ProfilesArea from './pages/ProfilesArea';
import StoreRouteGate from './StoreRouteGate';
import MySettingsPage from './pages/MySettingsPage';
import SettingsPage from './pages/SettingsPage';
import OwnerSettingsPage from './pages/OwnerSettingsPage';
import NotificationsPage from './pages/NotificationsPage';
import HouseholdPage from './pages/HouseholdPage';
import SearchPage from './pages/SearchPage';

// data-mode = light/dark; data-theme = which of the 9 color themes (see
// COLOR_THEMES in api.ts). Two independent attributes - see index.css.
function applyMode(t: string) {
  document.documentElement.setAttribute('data-mode', t === 'dark' ? 'dark' : 'light');
}

function applyColorTheme(c: string) {
  document.documentElement.setAttribute('data-theme', c || 'meadow');
}

function applyFontSize(f: string) {
  document.documentElement.setAttribute('data-font-size', ['sm', 'lg', 'xl'].includes(f) ? f : 'md');
}

export default function App() {
  const navigate = useNavigate();
  const location = useLocation();
  const [me, setMe] = useState<Me | null>(null);
  const [family, setFamily] = useState<FamilySettings | null>(null);
  const [locations, setLocations] = useState<FamilyLocation[] | null>(null);
  const [loading, setLoading] = useState(true);
  // Brand-new instance: the first account (the owner) needs a setup code from the server log.
  const [needsSetup, setNeedsSetup] = useState(false);
  const [setupCode, setSetupCode] = useState('');
  // #9 - nudge a real (non-ghosted) login to confirm where they are, once per
  // day - stale by calendar date is good enough for a reminder; it doesn't
  // need family-timezone precision the way a chore due-date does.
  const [presencePrompt, setPresencePrompt] = useState<MyPresence | null>(null);

  async function loadMe() {
    try {
      const u = await api.me();
      setMe(u);
      applyMode(u.themePref ?? 'light');
      applyColorTheme(u.colorTheme ?? 'meadow');
      applyFontSize(u.fontSizePref ?? 'md');
      // Per-user chime preference for the main app; the kiosk (which never
      // renders App) sets this from its own display config instead.
      setCelebrationSound(u.soundEffects !== false);
      try {
        const f = await api.familySettings();
        setFamily(f);
        setTokensBadgeEnabled(familyFeatureEnabled(f, 'tokens'));
        // Custom uploads are family-wide, same as the assignments themselves -
        // fetch once here rather than gating it behind opening Settings.
        const custom = await api.customSounds().catch(() => []);
        setSoundAssignments(f.soundAssignments, custom);
      } catch {
        /* ignore */
      }
      try {
        setLocations(await api.locations());
      } catch {
        setLocations([]);
      }
      // Only for a real session - ghosting in to fix something for someone
      // else shouldn't turn into a prompt asking where THAT person is.
      if (!u.ghostedBy) {
        try {
          const p = await api.presenceMine();
          const stale = !p.updatedAt || new Date(p.updatedAt).toDateString() !== new Date().toDateString();
          // Only worth a daily nag if they actually HAVE more than one place
          // to be - a single-household person's status can't drift on its
          // own, so the auto-prompt would just be noise. They can still set
          // it manually any time via the Status button.
          if (stale && p.locations.length > 1) setPresencePrompt(p);
        } catch {
          /* ignore - not worth blocking login over */
        }
      }
    } catch {
      setMe(null);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadMe();
    api.setupStatus().then((s) => setNeedsSetup(s.needsSetup)).catch(() => undefined);
  }, []);

  async function logout() {
    await api.logout();
    applyMode('light');
    applyColorTheme('meadow');
    applyFontSize('md');
    setMe(null);
  }

  async function toggleTheme() {
    if (!me) return;
    const next = me.themePref === 'dark' ? 'light' : 'dark';
    applyMode(next);
    setMe({ ...me, themePref: next });
    try {
      await api.setTheme(next);
    } catch {
      /* ignore */
    }
  }

  async function changeColorTheme(next: string) {
    if (!me) return;
    applyColorTheme(next);
    setMe({ ...me, colorTheme: next });
    try {
      await api.setColorTheme(next);
    } catch {
      /* ignore */
    }
  }

  // Identity fields (unlike theme/font-size above) can genuinely fail
  // validation (username taken, email required for this role) - no
  // optimistic update, no swallowed error; ProfilePage awaits this and
  // shows whatever it throws.
  async function updateProfile(patch: Partial<{ displayName: string; username: string | null; email: string | null; avatar: string | null }>) {
    if (!me) return;
    // Merge, don't replace: the server returns a plain User row, which has
    // no ghostedBy column (it's a session/JWT-only field, stamped in by
    // api.me() reading the cookie, not the DB) - replacing `me` outright
    // with that row silently ended the "Ghosting as X" banner on the next
    // identity/avatar edit, even though the underlying ghost session was
    // completely untouched. Same bug class as the OAuth-reconnect one fixed
    // server-side in auth.controller.ts; this was the client-side sibling.
    const updated = await api.updateProfile(patch);
    setMe((prev) => (prev ? { ...prev, ...updated } : updated));
  }

  async function changeFontSize(next: FontSize) {
    if (!me) return;
    applyFontSize(next);
    setMe({ ...me, fontSizePref: next });
    try {
      await api.setFontSize(next);
    } catch {
      /* ignore */
    }
  }

  if (loading) return <Centered>Loading…</Centered>;

  if (!me) {
    const params = new URLSearchParams(window.location.search);
    const invite = params.get('invite');
    const resetToken = params.get('resetToken');
    const needInvite = params.get('auth') === 'need_invite';
    const showSetup = needsSetup && !invite && !resetToken;
    const href = invite
      ? `${loginUrl}?invite=${encodeURIComponent(invite)}`
      : showSetup
        ? `${loginUrl}?setup=${encodeURIComponent(setupCode.trim())}`
        : loginUrl;
    return (
      <Centered>
        <Logo size={64} />
        <p className="text-slate-500">The family&apos;s home base.</p>
        {invite && <p className="text-sm text-slate-600">You&apos;ve been invited to join a family.</p>}
        {needInvite && (
          <p className="max-w-sm text-center text-sm text-amber-600">
            That account isn&apos;t part of a family yet. Ask the family owner to send you an invite link.
          </p>
        )}
        {showSetup && (
          <div className="mt-2 w-full max-w-xs space-y-1 rounded-lg border p-3 text-left">
            <p className="text-sm font-semibold">First-time setup</p>
            <p className="text-xs text-slate-500">
              Create the owner account. Enter the setup code from your server&apos;s log (run{' '}
              <code className="rounded bg-slate-100 px-1">docker compose logs server | grep &quot;SETUP CODE&quot;</code>).
            </p>
            <input
              className="w-full rounded-lg border px-3 py-2 font-mono text-sm uppercase"
              placeholder="XXXX-XXXX-XXXX"
              value={setupCode}
              onChange={(e) => setSetupCode(e.target.value)}
              autoComplete="off"
            />
          </div>
        )}
        {!resetToken && (
          <a
            href={href}
            aria-disabled={showSetup && !setupCode.trim()}
            onClick={(e) => {
              if (showSetup && !setupCode.trim()) e.preventDefault();
            }}
            className={`mt-4 rounded-lg bg-slate-800 px-5 py-2.5 font-medium text-white hover:bg-slate-700 ${showSetup && !setupCode.trim() ? 'pointer-events-none opacity-50' : ''}`}
          >
            {invite ? 'Sign in with Google to join' : 'Sign in with Google'}
          </a>
        )}
        <LocalAuthForm
          inviteToken={invite}
          resetToken={resetToken}
          setupCode={showSetup ? setupCode.trim() : undefined}
          onLoggedIn={() => {
            setLoading(true);
            loadMe();
          }}
        />
      </Centered>
    );
  }

  const tokenName = family?.tokenName ?? 'Tokens';
  const tokenIcon = family?.tokenIcon ?? 'coins'; // Lucide name, not the emoji - LucideIcon/AppIcon renders a name, not a raw character (a literal 🪙 here silently renders nothing)
  const tokenValueUsd = family?.tokenValueUsd ?? 1;
  const choreWord = family?.choreWord ?? 'Chore';
  const chorePlural = pluralize(choreWord);
  const isAdult = me.role === 'OWNER' || me.role === 'FAMILY_MANAGER' || me.role === 'ADULT';
  const isFamilyManager = me.role === 'OWNER' || me.role === 'FAMILY_MANAGER';

  // Kid View - a whole different, simplified shell (KidApp.tsx), swapped in
  // per-kid via User.kidView (MembersManager's own toggle, default off).
  // Casey's own instruction 2026-09-12: the full app reads as too
  // complicated to a kid, so this short-circuits before any of the adult
  // Nav/routing below ever renders.
  if (me.role === 'KID' && me.kidView) {
    return (
      <>
        {/* KidApp renders its own complete shell with no adult chrome at
            all - the ghost-return banner has to be hoisted out here, or an
            adult who ghosts into a kid-view kid (Casey does this routinely
            to check on/set up a kid's account) has no way back to their
            own account from the UI. */}
        {me.ghostedBy && (
          <div className="no-print flex items-center justify-center gap-3 bg-purple-700 px-4 py-2 text-sm text-white">
            <span>
              👻 Ghosting as <strong>{me.displayName}</strong>
            </span>
            <button onClick={returnToOwner} className="rounded border border-white/40 px-2 py-0.5 hover:bg-white/10">
              Return to {me.ghostedBy.displayName}
            </button>
          </div>
        )}
        <KidApp
          me={me}
          family={family}
          tokenName={tokenName}
          tokenIcon={tokenIcon}
          tokenValueUsd={tokenValueUsd}
          onChangeColorTheme={changeColorTheme}
          onChangeFontSize={changeFontSize}
          onUpdateProfile={updateProfile}
          onLoggedOut={logout}
        />
        {!me.ghostedBy && <AwardCelebration tokenIcon={tokenIcon} onPlayGame={() => navigate('/chores')} />}
      </>
    );
  }

  const choresOn = familyFeatureEnabled(family, 'chores');
  // Store is prizes only. Games and Learning are /play; Awards is a tab on
  // /profile (see ProfilesArea).
  const storeRouteOn = familyFeatureEnabled(family, 'store');
  const playRouteOn = familyFeatureEnabled(family, 'miniGames') || familyFeatureEnabled(family, 'learningGames');
  const householdOn = familyFeatureEnabled(family, 'household');
  // Blocking: every role including kids, everywhere except the kiosk (which
  // never mounts App - see main.tsx) - if this family HAS locations, being
  // in none of them silently hides calendars/kiosk displays/scoped Household
  // items with no clue why, so it's not something to let slide unnoticed.
  const needsLocation = !!locations && locations.length > 0 && myLocationIds(locations, me.id).length === 0;

  async function returnToOwner() {
    await api.unghost();
    setLoading(true);
    await loadMe();
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-800">
      {needsLocation && (
        // Full reload, not just a locations re-fetch - every page that
        // scopes its own data by location (Calendar's calendar list,
        // Household's widgets, Displays) already ran its own fetch effects
        // before this modal ever appeared, using the "no location yet"
        // state. Re-fetching just `locations` here cleared the modal but
        // left all of that stale until a real navigation/reload happened.
        <LocationJoinModal locations={locations!} onJoined={() => window.location.reload()} />
      )}
      {!needsLocation && presencePrompt && (
        <PresenceModal
          displayName={me.displayName}
          current={presencePrompt}
          onSaved={() => setPresencePrompt(null)}
          onClose={() => setPresencePrompt(null)}
        />
      )}
      {me.ghostedBy && (
        <div className="no-print flex items-center justify-center gap-3 bg-purple-700 px-4 py-2 text-sm text-white">
          <span>
            👻 Ghosting as <strong>{me.displayName}</strong>
          </span>
          <button onClick={returnToOwner} className="rounded border border-white/40 px-2 py-0.5 hover:bg-white/10">
            Return to {me.ghostedBy.displayName}
          </button>
        </div>
      )}
      <Nav me={me} onLogout={logout} onToggleTheme={toggleTheme} />
      {/* Not while an adult is ghosting this account - dismissing it would
          mark the real person's award seen before they ever saw it. */}
      {!me.ghostedBy && <AwardCelebration tokenIcon={tokenIcon} onPlayGame={() => navigate('/chores')} />}
      <main className="mx-auto max-w-5xl p-6">
        {!me.ghostedBy && <InstallNudge />}
        {!me.ghostedBy && isFamilyManager && location.pathname === '/' && <FirstRunChecklist choreWord={choreWord} />}
        <Routes>
          <Route path="/" element={<CalendarPage me={me} />} />
          <Route path="/chores" element={choresOn ? <ChoresPage me={me} /> : <Navigate to="/" replace />} />
          <Route
            path="/store"
            element={
              <StoreRouteGate>
                {storeRouteOn ? <StorePage me={me} tokenName={tokenName} tokenIcon={tokenIcon} tokenValueUsd={tokenValueUsd} /> : <Navigate to="/" replace />}
              </StoreRouteGate>
            }
          />
          <Route
            path="/play"
            element={playRouteOn ? <PlayPage me={me} tokenName={tokenName} tokenIcon={tokenIcon} /> : <Navigate to="/" replace />}
          />
          <Route
            path="/profile"
            element={<ProfilesArea me={me} family={family} tokenName={tokenName} tokenIcon={tokenIcon} chorePlural={chorePlural} />}
          />
          <Route
            path="/profile/:id"
            element={<ProfilesArea me={me} family={family} tokenName={tokenName} tokenIcon={tokenIcon} chorePlural={chorePlural} />}
          />
          <Route
            path="/my-settings"
            element={
              <MySettingsPage
                me={me}
                onChangeColorTheme={changeColorTheme}
                onChangeFontSize={changeFontSize}
                onUpdateProfile={updateProfile}
                onLoggedOut={logout}
              />
            }
          />
          <Route path="/notifications" element={<NotificationsPage me={me} />} />
          <Route path="/search" element={<SearchPage />} />
          <Route path="/household" element={householdOn ? <HouseholdPage me={me} /> : <Navigate to="/" replace />} />
          <Route path="/settings" element={isAdult ? <SettingsPage me={me} /> : <Navigate to="/" replace />} />
          <Route path="/owner" element={me.role === 'OWNER' ? <OwnerSettingsPage /> : <Navigate to="/" replace />} />
          {/* Nav reorg (2026-08): Dashboard, Agenda, Rules, and Awards folded
              into Calendar/Household/Store respectively - these keep old
              bookmarks, PWA shortcuts, notification links, and search-result
              links from 404ing instead of silently updating every reference. */}
          <Route path="/dashboard" element={<Navigate to="/" replace />} />
          <Route path="/agenda" element={<Navigate to="/?view=agenda" replace />} />
          <Route path="/rules" element={householdOn ? <Navigate to="/household#rules" replace /> : <Navigate to="/" replace />} />
          <Route path="/awards" element={<Navigate to="/profile?tab=awards" replace />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </div>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-slate-50 text-slate-800">
      {children}
    </div>
  );
}
