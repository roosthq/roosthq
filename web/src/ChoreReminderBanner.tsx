import { useEffect, useMemo, useRef } from 'react';
import { playSlotSound } from './sounds';
import LucideIcon from './LucideIcon';

export interface ChoreReminderItem {
  userId: string;
  name: string;
  title: string;
  locationId: string | null;
}

// How long the banner stays up with nobody touching the kiosk, so a reminder
// sent at 7:30 pm does not sit over the screen all night.
const AUTO_DISMISS_MS = 20 * 60 * 1000;

// Evening "mark your chores" banner on the kiosk. Raised by the server's
// chore-reminder event. A signed-in profile only sees its own chores; the idle
// picker shows everyone's, grouped by person. Chores for another house are
// dropped (same location rule as the rest of the kiosk).
export default function ChoreReminderBanner({
  items,
  activeUserId,
  locationId,
  soundOn,
  onDismiss,
}: {
  items: ChoreReminderItem[];
  activeUserId: string | null;
  locationId: string | null;
  soundOn: boolean;
  onDismiss: () => void;
}) {
  const shown = useMemo(
    () =>
      items.filter(
        (i) =>
          (i.userId === 'test' || !activeUserId || i.userId === activeUserId) &&
          (!i.locationId || !locationId || i.locationId === locationId),
      ),
    [items, activeUserId, locationId],
  );

  const byPerson = useMemo(() => {
    const m = new Map<string, { name: string; titles: string[] }>();
    for (const i of shown) {
      const e = m.get(i.userId) ?? { name: i.name, titles: [] };
      e.titles.push(i.title);
      m.set(i.userId, e);
    }
    return [...m.values()];
  }, [shown]);

  // One chime per time the banner is raised, not on every re-render.
  useEffect(() => {
    if (soundOn && shown.length > 0) playSlotSound('notification');
  }, [items]); // eslint-disable-line react-hooks/exhaustive-deps

  // onDismiss is a fresh closure on every kiosk render; keep it in a ref so
  // the countdown is not restarted each time.
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;
  useEffect(() => {
    const t = setTimeout(() => dismissRef.current(), AUTO_DISMISS_MS);
    return () => clearTimeout(t);
  }, [items]);

  if (shown.length === 0) return null;

  return (
    <div className="fixed inset-x-0 bottom-0 z-[120] flex justify-center p-4" role="alert">
      <div className="modal-card w-full max-w-xl rounded-lg border bg-white p-5 shadow-2xl">
        <div className="flex items-center gap-3">
          <LucideIcon name="alarm-clock" slot="notif.CHORE_REMINDER" size={28} />
          <h3 className="text-lg font-semibold">Mark your chores before bed</h3>
        </div>
        <div className="mt-3 max-h-[40vh] space-y-2 overflow-y-auto">
          {byPerson.map((p) => (
            <div key={p.name} className="text-sm">
              {(byPerson.length > 1 || !activeUserId) && <span className="font-semibold">{p.name}: </span>}
              <span className="text-slate-600">{p.titles.join(', ')}</span>
            </div>
          ))}
        </div>
        <div className="mt-4 flex justify-end">
          <button onClick={onDismiss} className="rounded bg-slate-800 px-5 py-3 text-base text-white hover:bg-slate-700">
            Got it
          </button>
        </div>
      </div>
    </div>
  );
}
