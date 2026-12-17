import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, DATA_REFRESH_EVENT, NOTIFICATIONS_CHANGED_EVENT, type Me, type AppNotification } from '../api';
import { formatDateTime } from '../dateFormat';
import LucideIcon from '../LucideIcon';
import { usePaginatedList } from '../usePaginatedList';
import LoadMoreButton from '../LoadMoreButton';

// Catalog keys (Lucide names or 'emoji_<codepoints>' - see icons/catalog.ts),
// rendered via <LucideIcon slot={`notif.${type}`}/> so each notification
// type is independently re-pickable (Settings -> Icons).
const TYPE_ICON: Record<string, string> = {
  CHORE_PENDING: 'hourglass',
  CHORE_APPROVED: 'check-circle',
  CHORE_REJECTED: 'emoji_21a9_fe0f', // "right arrow curving left" - undo/return
  CHORE_MISSED: 'alert-triangle',
  CHORE_EXCUSED: 'moon',
  CHORE_DUE_SOON: 'alarm-clock',
  CHORE_REMINDER: 'alarm-clock',
  CHORE_DIGEST: 'clipboard-list',
  STREAK_BONUS: 'flame',
  REDEMPTION_REQUESTED: 'gift',
  REDEMPTION_FULFILLED: 'check-circle',
  REDEMPTION_REJECTED: 'emoji_21a9_fe0f',
  PRIZE_SUGGESTED: 'lightbulb',
  CALENDAR_EVENT_ADDED: 'calendar',
  CALENDAR_EVENT_REMINDER: 'alarm-clock',
  AWARD_GRANTED: 'trophy',
  GAME_PRIZE_WON: 'gift', // was missing entirely - fell back to the generic 🔔 default
  MEMBER_JOINED: 'user-plus',
};

// Push/email notification prefs moved to My Account - this page is the
// feed/list only now.
export default function NotificationsPage({ me }: { me: Me }) {
  const isAdult = me.role === 'OWNER' || me.role === 'FAMILY_MANAGER' || me.role === 'ADULT';
  const [params, setParams] = useSearchParams();
  const [view, setView] = useState<'mine' | 'family'>(isAdult && params.get('view') === 'family' ? 'family' : 'mine');
  function selectView(next: 'mine' | 'family') {
    setView(next);
    setParams(next === 'family' ? { view: 'family' } : {}, { replace: true });
  }
  const navigate = useNavigate();
  const page = usePaginatedList<AppNotification>((skip) => api.notifications(view === 'family', skip), [view]);
  const items = page.items;

  async function open(n: AppNotification) {
    if (!n.readAt) {
      await api.markNotificationRead(n.id);
      page.setItems((prev) => prev.map((i) => (i.id === n.id ? { ...i, readAt: new Date().toISOString() } : i)));
      window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED_EVENT));
    }
    // A notification always means something changed server-side since it
    // was created - a new bonus wheel to spin, a redemption's status, an
    // approval. Wherever it's about to navigate may already be mounted
    // (e.g. /chores sitting open in another tab) and won't otherwise know.
    window.dispatchEvent(new Event(DATA_REFRESH_EVENT));
    if (n.link) navigate(n.link);
  }

  async function markAllRead() {
    await api.markAllNotificationsRead();
    await page.reload();
    window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED_EVENT));
  }

  return (
    <div>
      {/* Wraps rather than sharing one line: at 375px the toggle plus
          "Mark all read" does not fit beside the heading. */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">{view === 'family' ? 'Family activity' : 'Notifications'}</h2>
        <div className="flex flex-wrap items-center gap-2">
          {isAdult && (
            <div className="flex rounded border text-sm">
              <button
                onClick={() => selectView('mine')}
                className={`px-3 py-1 rounded-l ${view === 'mine' ? 'bg-slate-800 text-white' : 'hover:bg-slate-50'}`}
              >
                Mine
              </button>
              <button
                onClick={() => selectView('family')}
                className={`px-3 py-1 rounded-r ${view === 'family' ? 'bg-slate-800 text-white' : 'hover:bg-slate-50'}`}
              >
                Everyone
              </button>
            </div>
          )}
          {view === 'mine' && (
            <button onClick={markAllRead} className="rounded border px-3 py-1.5 text-sm hover:bg-slate-50">
              Mark all read
            </button>
          )}
          {/* People could not find where to turn push/email on - deep-link to
              the exact section instead of making them hunt through settings. */}
          <Link to="/my-settings#notifications" className="rounded border px-3 py-1.5 text-sm hover:bg-slate-50">
            ⚙️ Notification settings
          </Link>
        </div>
      </div>

      <ul className="mt-4 space-y-1">
        {items.map((n) => (
          <li key={n.id}>
            <button
              onClick={() => open(n)}
              className={`flex w-full items-start gap-3 rounded-lg border p-3 text-left hover:bg-slate-50 ${
                !n.readAt && view === 'mine' ? 'bg-slate-100' : 'bg-white'
              }`}
            >
              <span className="flex text-lg">
                {TYPE_ICON[n.type] ? <LucideIcon name={TYPE_ICON[n.type]} slot={`notif.${n.type}`} size={18} /> : '🔔'}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block break-words text-sm">
                  {view === 'family' && n.user && <strong className="font-medium">{n.user.displayName}: </strong>}
                  {n.title}
                </span>
                {n.body && <span className="mt-0.5 block text-xs text-slate-500">{n.body}</span>}
                <span className="mt-0.5 block text-xs text-slate-400">{formatDateTime(n.createdAt)}</span>
              </span>
              {!n.readAt && view === 'mine' && <span className="mt-1 h-2 w-2 shrink-0 rounded-full bg-amber-500" />}
            </button>
          </li>
        ))}
        {!page.loading && items.length === 0 && (
          <li className="text-sm text-slate-400">{view === 'family' ? 'No activity yet.' : "You're all caught up."}</li>
        )}
      </ul>
      <LoadMoreButton hasMore={page.hasMore} loading={page.loadingMore} onClick={page.loadMore} />
    </div>
  );
}
