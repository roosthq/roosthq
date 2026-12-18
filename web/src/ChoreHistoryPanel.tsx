import { useEffect, useMemo, useRef, useState } from 'react';
import { api, DATA_REFRESH_EVENT } from './api';
import { formatDate, formatDateTime } from './dateFormat';
import { usePaginatedList } from './usePaginatedList';
import LoadMoreButton from './LoadMoreButton';
import BackfillButton from './BackfillButton';

const STATUS_LABEL: Record<string, string> = {
  OPEN: 'Open',
  PENDING: 'Pending approval',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  MISSED: 'Missed',
  SKIPPED: 'Skipped',
};

const STATUS_COLOR: Record<string, string> = {
  OPEN: 'text-slate-500',
  PENDING: 'text-amber-600',
  APPROVED: 'text-green-600',
  REJECTED: 'text-red-500',
  MISSED: 'text-red-500',
  SKIPPED: 'text-slate-400',
};

// Adults-only (owner/family manager/adult; a kid never sees this) full
// activity log - every occurrence of every chore, not the main list's
// per-chore 5-row cap. For spot-checking that the schedule/approval/claim
// machinery is actually doing what it should, not day-to-day use, so it
// starts collapsed same as the Awards page's history.
export default function ChoreHistoryPanel() {
  const [open, setOpen] = useState(false);
  const [choreFilter, setChoreFilter] = useState('');

  // Gated on `open` inside the fetcher itself (returning an empty page while
  // closed) rather than skipping the hook call - hooks can't be conditional,
  // and this still means nothing fetches until the panel's opened once.
  const page = usePaginatedList(
    (skip) => (open ? api.choreHistory(choreFilter || undefined, skip) : Promise.resolve({ items: [], hasMore: false })),
    [open, choreFilter],
  );
  const rows = page.items;

  // This panel has its own independent fetch, gated on `open` - approving/
  // completing/claiming a chore elsewhere on the same page (ChoresPanel)
  // updates THAT component's own state immediately, but never told this
  // one anything changed, so a copy left open from earlier just sat there
  // showing stale data indefinitely. No-op while closed - it'll fetch fresh
  // the next time it's opened either way.
  useEffect(() => {
    const onDataRefresh = () => {
      if (open) page.reload();
    };
    window.addEventListener(DATA_REFRESH_EVENT, onDataRefresh);
    return () => window.removeEventListener(DATA_REFRESH_EVENT, onDataRefresh);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- page.reload is stable per (open, choreFilter); open itself is read fresh via closure each call
  }, [open]);

  // The dropdown must not shrink to the chores in the CURRENT rows: once a
  // chore is picked the rows are only that chore, so deriving options from
  // them left "All chores" and the one selected. Load the family's chores
  // once, and remember every title seen in rows (covers deleted chores).
  const known = useRef(new Map<string, string>());
  const [allChores, setAllChores] = useState<Array<{ id: string; title: string }>>([]);
  useEffect(() => {
    if (!open) return;
    let live = true;
    api.chores().then((cs) => live && setAllChores(cs.map((c) => ({ id: c.id, title: c.title })))).catch(() => {});
    return () => {
      live = false;
    };
  }, [open]);
  const choreOptions = useMemo(() => {
    for (const r of rows) known.current.set(r.choreId, r.choreTitle);
    for (const c of allChores) known.current.set(c.id, c.title);
    return [...known.current.entries()].sort((x, y) => x[1].localeCompare(y[1]));
  }, [rows, allChores]);

  const who = (r: (typeof rows)[number]) =>
    r.claimedByName ?? (r.choreAssignmentType === 'SPECIFIC' && r.assigneeNames.length ? r.assigneeNames.join(', ') : 'Anyone');
  const canBackfill = (r: (typeof rows)[number]) =>
    (r.status === 'MISSED' || (r.status === 'OPEN' && new Date(r.dueDate).getTime() < Date.now())) &&
    Date.now() - new Date(r.dueDate).getTime() <= 14 * 86_400_000;
  const backfillBtn = (r: (typeof rows)[number]) => (
    <BackfillButton
      client={api}
      instanceId={r.id}
      assignmentType={r.choreAssignmentType}
      assigneeIds={r.assigneeIds}
      choreTitle={r.choreTitle}
      onDone={page.reload}
    />
  );

  return (
    <section className="panel mt-6">
      <button onClick={() => setOpen((o) => !o)} className="text-sm font-semibold hover:underline">
        {open ? '▾' : '▸'} Chore history
      </button>
      {open && (
        <>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
            <span className="text-slate-500">Chore</span>
            <select
              value={choreFilter}
              onChange={(e) => setChoreFilter(e.target.value)}
              className="rounded border px-2 py-1"
            >
              <option value="">All chores</option>
              {choreOptions.map(([id, title]) => (
                <option key={id} value={id}>
                  {title}
                </option>
              ))}
            </select>
            <span className="text-slate-400">
              {rows.length} occurrence{rows.length === 1 ? '' : 's'}
              {page.hasMore ? '+' : ''}
            </span>
          </div>

          {/* Phone: one compact card per occurrence, nothing to scroll sideways. */}
          <ul className="mt-2 divide-y md:hidden">
            {rows.map((r) => (
              <li key={r.id} className="py-2 text-xs">
                <div className="flex items-start justify-between gap-2">
                  <span className="min-w-0 break-words text-sm font-medium">{r.choreTitle}</span>
                  <span className={`shrink-0 font-medium ${STATUS_COLOR[r.status] ?? ''}`}>{STATUS_LABEL[r.status] ?? r.status}</span>
                </div>
                <div className="mt-0.5 text-slate-500">
                  {who(r)} · due {formatDate(r.dueDate)}
                </div>
                {(r.completedAt || r.approvedByUser) && (
                  <div className="text-slate-500">
                    {r.completedAt && <>done {formatDateTime(r.completedAt)}</>}
                    {r.completedAt && r.approvedByUser && ' · '}
                    {r.approvedByUser && <>approved by {r.approvedByUser.displayName}</>}
                  </div>
                )}
                {canBackfill(r) && <div className="mt-1.5">{backfillBtn(r)}</div>}
              </li>
            ))}
            {rows.length === 0 && !page.loading && <li className="py-3 text-center text-slate-400">No history yet.</li>}
          </ul>

          {/* Tablet and up: the full table. */}
          <div className="mt-2 hidden overflow-x-auto md:block">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b text-slate-500">
                  <th className="px-2 py-1.5">Chore</th>
                  <th className="px-2 py-1.5">Who</th>
                  <th className="px-2 py-1.5">Due</th>
                  <th className="px-2 py-1.5">Status</th>
                  <th className="px-2 py-1.5">Approved by</th>
                  <th className="px-2 py-1.5">Completed</th>
                  <th className="px-2 py-1.5"></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className="border-b last:border-0">
                    <td className="px-2 py-1.5 font-medium">{r.choreTitle}</td>
                    <td className="px-2 py-1.5 text-slate-500">{who(r)}</td>
                    <td className="px-2 py-1.5 text-slate-500">{formatDateTime(r.dueDate)}</td>
                    <td className={`px-2 py-1.5 font-medium ${STATUS_COLOR[r.status] ?? ''}`}>{STATUS_LABEL[r.status] ?? r.status}</td>
                    <td className="px-2 py-1.5 text-slate-500">{r.approvedByUser?.displayName ?? '-'}</td>
                    <td className="px-2 py-1.5 text-slate-500">{r.completedAt ? formatDateTime(r.completedAt) : '-'}</td>
                    <td className="px-2 py-1.5">{canBackfill(r) && backfillBtn(r)}</td>
                  </tr>
                ))}
                {rows.length === 0 && !page.loading && (
                  <tr>
                    <td colSpan={7} className="px-2 py-3 text-center text-slate-400">
                      No history yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <LoadMoreButton hasMore={page.hasMore} loading={page.loadingMore} onClick={page.loadMore} />
        </>
      )}
    </section>
  );
}
