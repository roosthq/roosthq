import { useState, type ReactNode } from 'react';
import { api, type PrizeArchiveKind, type PrizeRequest, type StorePrize } from './api';
import TokenBadge from './TokenBadge';
import LucideIcon from './LucideIcon';
import LoadMoreButton from './LoadMoreButton';
import { PrizeImage, TYPE_TAG } from './Prize';
import { usePaginatedList } from './usePaginatedList';
import { useDialog } from './Dialog';
import { formatDate } from './dateFormat';
import { AMBER, GREEN, RED, tint, tintBorder } from './tint';

// Shared pieces of the Store page: the sub-nav, the one prize card every
// prize is shown with, the wishlist/request sections, the per-section
// archives, and the prize pool explainer. StorePage.tsx wires them together.

export const PRIZE_GRID = 'grid grid-cols-2 gap-3 md:grid-cols-3';
// Quick passes carry a stepper and a buy button, so they need more width
// than a two-up phone grid gives them.
export const PASS_GRID = 'grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3';

// ---------------------------------------------------------------- sub-nav

export interface StoreTab {
  id: string;
  label: string;
  // Shorter label for a phone-width screen, so every tab fits without scrolling.
  short?: string;
  icon: string;
  slot?: string;
  // Things waiting on this person in this tab (adults only) - an amber count.
  waiting?: number;
}

export function StoreTabs({ tabs, active, onChange }: { tabs: StoreTab[]; active: string; onChange: (id: string) => void }) {
  if (tabs.length < 2) return null;
  return (
    <div role="tablist" aria-label="Store sections" className="-mx-1 mt-3 flex overflow-x-auto border-b px-1 pb-px [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {tabs.map((t) => {
        const on = t.id === active;
        return (
          <button
            key={t.id}
            role="tab"
            aria-selected={on}
            onClick={() => onChange(t.id)}
            className="relative -mb-px flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-2.5 py-2.5 text-sm font-medium sm:px-3"
            style={{ borderColor: on ? 'var(--accent)' : 'transparent', color: on ? 'var(--text)' : 'var(--text-2)' }}
          >
            <LucideIcon name={t.icon} slot={t.slot} size={16} />
            {t.short ? (
              <>
                <span className="sm:hidden">{t.short}</span>
                <span className="hidden sm:inline">{t.label}</span>
              </>
            ) : (
              t.label
            )}
            {!!t.waiting && (
              <span className="rounded-full px-1.5 py-0.5 text-[11px] font-bold leading-none" style={{ background: AMBER, color: '#fff' }} title={`${t.waiting} waiting for your response`}>
                {t.waiting}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------- headings

export function SectionTitle({ icon, title, count, hint, right }: { icon?: string; title: string; count?: number | null; hint?: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-2">
      <div className="min-w-0">
        <h3 className="flex items-center gap-1.5 text-base font-semibold">
          {icon && <LucideIcon name={icon} size={16} />}
          {title}
          {count != null && <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-500">{count}</span>}
        </h3>
        {hint && <p className="mt-0.5 text-xs text-slate-400">{hint}</p>}
      </div>
      {right}
    </div>
  );
}

// A collapsible section with a visible count - used for the long, mostly-idle
// lists (request history, archives) so they don't push the live store down.
export function Disclosure({
  icon,
  title,
  summary,
  open,
  onToggle,
  children,
}: {
  icon: string;
  title: string;
  summary?: ReactNode;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <section className="mt-8 rounded-xl border bg-white">
      <button type="button" onClick={onToggle} aria-expanded={open} className="flex w-full items-center gap-2 px-3 py-3 text-left">
        <LucideIcon name={icon} size={16} />
        <span className="text-base font-semibold">{title}</span>
        {summary && <span className="min-w-0 flex-1 truncate text-xs text-slate-400">{summary}</span>}
        {!summary && <span className="flex-1" />}
        <span className="shrink-0 text-slate-400" style={{ transform: open ? 'rotate(180deg)' : undefined }}>
          <LucideIcon name="chevron-down" size={18} />
        </span>
      </button>
      {open && <div className="border-t p-3">{children}</div>}
    </section>
  );
}

export function StatusPill({ status }: { status: 'PENDING' | 'APPROVED' | 'DENIED' }) {
  const hue = status === 'APPROVED' ? GREEN : status === 'DENIED' ? RED : AMBER;
  const label = status === 'APPROVED' ? 'Approved' : status === 'DENIED' ? 'Declined' : 'Waiting';
  const icon = status === 'APPROVED' ? 'check' : status === 'DENIED' ? 'x' : 'clock';
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold" style={tint(hue)}>
      <LucideIcon name={icon} size={12} /> {label}
    </span>
  );
}

// ---------------------------------------------------------------- prize card

// Every prize in the store - item, event, pool prize, archived - is drawn by
// this one card, and every slot is always present (a placeholder when the
// data is missing, a clamp when there is too much), so a row of cards lines
// up no matter what each prize has filled in.
export function PrizeCard({
  prize,
  tokenIcon,
  onOpen,
  footer,
  dim,
}: {
  prize: StorePrize;
  tokenIcon: string;
  onOpen: () => void;
  footer?: ReactNode;
  dim?: boolean;
}) {
  const tag = TYPE_TAG[prize.type];
  const meta = [prize.location ? `📍 ${prize.location.name}` : null, prize.createdByName ? `Added by ${prize.createdByName}` : null].filter(Boolean).join(' · ');
  return (
    <div className={`flex h-full flex-col overflow-hidden rounded-xl border bg-white ${dim ? 'opacity-80' : ''}`}>
      <button type="button" onClick={onOpen} className="flex flex-1 flex-col text-left hover:bg-slate-50/60">
        <PrizeImage src={prize.image} alt={prize.name} crop={prize.imageCrop} className="aspect-[16/9] w-full" />
        <div className="flex w-full flex-1 flex-col gap-1 p-2.5 sm:p-3">
          <p className="line-clamp-2 min-h-[2.5em] break-words text-sm font-semibold leading-tight sm:text-base sm:leading-tight" title={prize.name}>
            {prize.name}
          </p>
          {prize.description ? (
            <p className="line-clamp-2 min-h-[2.5em] break-words text-xs leading-tight text-slate-500 sm:text-sm sm:leading-tight">{prize.description}</p>
          ) : (
            <p className="min-h-[2.5em] text-xs italic leading-tight text-slate-300 sm:text-sm sm:leading-tight">No description</p>
          )}
          <div className="mt-auto flex items-center justify-between gap-2 pt-1">
            <TokenBadge icon={tokenIcon} amount={prize.tokenCost} />
            <span className={`flex shrink-0 items-center gap-1 text-xs ${tag.className}`}>
              <LucideIcon name={tag.icon} slot={tag.slot} size={12} /> {tag.label}
            </span>
          </div>
          <p className="min-h-[1.1em] truncate text-[11px] leading-tight text-slate-400" title={meta}>
            {meta || '\u00a0'}
          </p>
        </div>
      </button>
      {footer && <div className="flex gap-2 border-t p-2">{footer}</div>}
    </div>
  );
}

// ---------------------------------------------------------------- row shell

// One list row: text on the left, actions on the right on a wide screen and
// underneath, full-width, on a phone.
export function Row({ children, actions, highlight, rowRef }: { children: ReactNode; actions?: ReactNode; highlight?: boolean; rowRef?: React.Ref<HTMLLIElement> }) {
  return (
    <li
      ref={rowRef}
      className="flex flex-col gap-2 rounded-xl border bg-white p-3 sm:flex-row sm:items-center sm:gap-3"
      style={highlight ? { boxShadow: '0 0 0 2px var(--accent)' } : undefined}
    >
      <div className="min-w-0 flex-1">{children}</div>
      {actions && <div className="flex shrink-0 gap-2 [&>*]:flex-1 sm:[&>*]:flex-none">{actions}</div>}
    </li>
  );
}

const btn = 'rounded-lg border px-3 py-2 text-sm font-medium hover:bg-slate-50 sm:py-1.5';
const btnPrimary = 'rounded-lg bg-slate-800 px-3 py-2 text-sm font-medium text-white hover:bg-slate-700 sm:py-1.5';
const btnDanger = 'rounded-lg border px-3 py-2 text-sm font-medium text-red-500 hover:bg-red-50 sm:py-1.5';

// ---------------------------------------------------------------- waiting requests

// The wishlist requests an adult has not answered yet. Loud on purpose: an
// amber panel with a count, so a request cannot sit unnoticed.
export function WaitingRequests({
  requests,
  highlightId,
  highlightRef,
  onReview,
  onDecline,
}: {
  requests: StorePrize[];
  highlightId: string | null;
  highlightRef: React.Ref<HTMLLIElement>;
  onReview: (p: StorePrize) => void;
  onDecline: (p: StorePrize) => void;
}) {
  if (requests.length === 0) return null;
  // Oldest first - the one that has waited longest is the one to answer.
  const sorted = [...requests].sort((a, b) => String(a.requestedAt ?? '').localeCompare(String(b.requestedAt ?? '')));
  return (
    <section className="mt-4 rounded-xl border-2 p-3" style={{ borderColor: tintBorder(AMBER), background: tint(AMBER).background }}>
      <div className="flex items-start gap-2">
        <span className="mt-0.5 shrink-0" style={{ color: tint(AMBER).color }}>
          <LucideIcon name="inbox" size={20} />
        </span>
        <div className="min-w-0">
          <h3 className="text-base font-semibold" style={{ color: tint(AMBER).color }}>
            {requests.length === 1 ? '1 wishlist request is waiting for you' : `${requests.length} wishlist requests are waiting for you`}
          </h3>
          <p className="text-xs text-slate-500">
            Review one to set its cost and put it in the store, or decline it. Declined requests are kept in the request history below, so you can bring one back.
          </p>
        </div>
      </div>
      <ul className="mt-3 space-y-2">
        {sorted.map((p) => (
          <Row
            key={p.id}
            highlight={p.id === highlightId}
            rowRef={p.id === highlightId ? highlightRef : undefined}
            actions={
              <>
                <button onClick={() => onReview(p)} className={btnPrimary}>
                  Review
                </button>
                <button onClick={() => onDecline(p)} className={btnDanger}>
                  Decline
                </button>
              </>
            }
          >
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="break-words font-semibold">{p.name}</span>
              <StatusPill status="PENDING" />
            </div>
            <p className="text-xs text-slate-400">
              {p.suggestedByName ? `From ${p.suggestedByName}` : 'From someone'}
              {p.requestedAt ? ` · asked ${formatDate(p.requestedAt)}` : ''}
            </p>
            {p.description && <p className="mt-1 line-clamp-3 break-words text-sm text-slate-500">{p.description}</p>}
            {p.url && (
              <a href={p.url} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 text-sm text-blue-600 hover:underline">
                View link <LucideIcon name="external-link" size={12} />
              </a>
            )}
          </Row>
        ))}
      </ul>
    </section>
  );
}

// A kid's own requests that are still waiting.
export function MyWaitingRequests({ requests }: { requests: StorePrize[] }) {
  if (requests.length === 0) return null;
  return (
    <section className="mt-4">
      <SectionTitle icon="inbox" title="My requests" count={requests.length} hint="Waiting for a grown-up to look at these." />
      <ul className="mt-2 space-y-2">
        {requests.map((p) => (
          <Row key={p.id}>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="break-words font-medium">{p.name}</span>
              <StatusPill status="PENDING" />
            </div>
            {p.requestedAt && <p className="text-xs text-slate-400">Asked {formatDate(p.requestedAt)}</p>}
          </Row>
        ))}
      </ul>
    </section>
  );
}

// ---------------------------------------------------------------- request history

type HistoryFilter = 'RESOLVED' | 'APPROVED' | 'DENIED';

// Every wishlist request that has been answered: who asked, who decided, when,
// and what happened. An adult can bring a declined one back (revive puts it in
// the waiting list again) or delete it for good; a kid just sees their own.
export function RequestHistory({
  isAdult,
  tokenIcon,
  reloadKey,
  onChanged,
  onOpenPrize,
}: {
  isAdult: boolean;
  tokenIcon: string;
  reloadKey: number;
  onChanged: () => void;
  onOpenPrize: (id: string) => void;
}) {
  const { confirm, alert } = useDialog();
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<HistoryFilter>('RESOLVED');
  const [counts, setCounts] = useState<{ approved: number; denied: number } | null>(null);
  const list = usePaginatedList<PrizeRequest>(
    async (skip) => {
      const page = await api.prizeRequests({ status: filter === 'RESOLVED' ? undefined : filter, skip, take: 10 });
      setCounts({ approved: page.counts.approved, denied: page.counts.denied });
      return page;
    },
    [filter, reloadKey],
  );
  const total = counts ? counts.approved + counts.denied : null;
  // Nothing ever answered and nothing to show: stay out of the way entirely.
  if (total === 0 && !open) return null;

  async function revive(r: PrizeRequest) {
    try {
      await api.revivePrizeRequest(r.id);
      onChanged();
    } catch (e) {
      await alert(e instanceof Error ? e.message : 'Could not revive that request.');
    }
  }
  async function remove(r: PrizeRequest) {
    if (!(await confirm(`Permanently delete the request for "${r.name}"? It will be gone from the history and can't be brought back.`, { danger: true, confirmLabel: 'Delete forever' }))) return;
    try {
      await api.deletePrize(r.id);
      onChanged();
    } catch (e) {
      await alert(e instanceof Error ? e.message : 'Could not delete that request.');
    }
  }

  const chip = (id: HistoryFilter, label: string, n: number | null) => (
    <button
      key={id}
      onClick={() => setFilter(id)}
      className={`rounded-full border px-3 py-1 text-xs font-medium ${filter === id ? 'border-slate-500 bg-slate-100' : 'text-slate-500'}`}
    >
      {label}
      {n != null && ` (${n})`}
    </button>
  );

  return (
    <Disclosure
      icon="history"
      title={isAdult ? 'Wishlist history' : 'My past requests'}
      summary={counts ? `${counts.approved} approved · ${counts.denied} declined` : undefined}
      open={open}
      onToggle={() => setOpen((o) => !o)}
    >
      <div className="flex flex-wrap gap-1.5">
        {chip('RESOLVED', 'All', total)}
        {chip('APPROVED', 'Approved', counts?.approved ?? null)}
        {chip('DENIED', 'Declined', counts?.denied ?? null)}
      </div>
      {list.loading && list.items.length === 0 ? (
        <p className="mt-3 text-sm text-slate-400">Loading…</p>
      ) : list.items.length === 0 ? (
        <p className="mt-3 text-sm text-slate-400">Nothing here yet.</p>
      ) : (
        <ul className="mt-3 space-y-2">
          {list.items.map((r) => (
            <Row
              key={r.id}
              actions={
                isAdult && r.status === 'DENIED' ? (
                  <>
                    <button onClick={() => revive(r)} className={btn}>
                      Revive
                    </button>
                    <button onClick={() => remove(r)} className={btnDanger}>
                      Delete forever
                    </button>
                  </>
                ) : r.status === 'APPROVED' && r.inStore ? (
                  <button onClick={() => onOpenPrize(r.id)} className={btn}>
                    Open
                  </button>
                ) : undefined
              }
            >
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="break-words font-medium">{r.name}</span>
                <StatusPill status={r.status} />
              </div>
              <p className="text-xs text-slate-400">
                {isAdult && r.requestedByName ? `From ${r.requestedByName} · ` : ''}asked {formatDate(r.requestedAt)}
              </p>
              <p className="text-xs text-slate-400">
                {r.status === 'APPROVED' ? 'Approved' : 'Declined'}
                {r.resolvedByName ? ` by ${r.resolvedByName}` : ''}
                {r.resolvedAt ? ` · ${formatDate(r.resolvedAt)}` : ''}
                {r.status === 'APPROVED' && (
                  <>
                    {' · '}
                    {r.inStore ? (
                      <>
                        in the store for <TokenBadge icon={tokenIcon} amount={r.tokenCost} />
                      </>
                    ) : (
                      'no longer in the store'
                    )}
                  </>
                )}
              </p>
              {r.description && <p className="mt-1 line-clamp-2 break-words text-sm text-slate-500">{r.description}</p>}
              {isAdult && r.url && (
                <a href={r.url} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 text-sm text-blue-600 hover:underline">
                  View link <LucideIcon name="external-link" size={12} />
                </a>
              )}
            </Row>
          ))}
        </ul>
      )}
      <LoadMoreButton hasMore={list.hasMore} loading={list.loadingMore} onClick={list.loadMore} />
    </Disclosure>
  );
}

// ---------------------------------------------------------------- archive

// One section's archive: prizes taken off the shelf (sold one-offs, or put
// away by hand). Loads only once it is opened, a page at a time.
export function ArchiveSection({
  kind,
  blurb,
  reloadKey,
  tokenIcon,
  grid,
  onOpen,
  onRevive,
  onDelete,
}: {
  kind: PrizeArchiveKind;
  blurb: string;
  reloadKey: number;
  tokenIcon: string;
  grid: string;
  onOpen: (p: StorePrize) => void;
  onRevive: (p: StorePrize) => void;
  onDelete: (p: StorePrize) => void;
}) {
  const [open, setOpen] = useState(false);
  const [total, setTotal] = useState<number | null>(null);
  const list = usePaginatedList<StorePrize>(
    async (skip) => {
      if (!open) return { items: [], hasMore: false };
      const page = await api.prizeArchive(kind, { skip, take: 12 });
      setTotal(page.total);
      return page;
    },
    [open, kind, reloadKey],
  );
  return (
    <Disclosure icon="archive" title="Archive" summary={total != null ? `${total} archived` : blurb} open={open} onToggle={() => setOpen((o) => !o)}>
      <p className="mb-3 text-xs text-slate-400">{blurb}</p>
      {list.loading && list.items.length === 0 ? (
        <p className="text-sm text-slate-400">Loading…</p>
      ) : list.items.length === 0 ? (
        <p className="text-sm text-slate-400">Nothing archived here yet.</p>
      ) : (
        <ul className={grid}>
          {list.items.map((p) => (
            <li key={p.id}>
              <PrizeCard
                prize={p}
                tokenIcon={tokenIcon}
                dim
                onOpen={() => onOpen(p)}
                footer={
                  <>
                    <button onClick={() => onRevive(p)} className={`${btn} flex-1`}>
                      Revive
                    </button>
                    <button onClick={() => onDelete(p)} className={btnDanger} aria-label={`Delete ${p.name}`}>
                      <LucideIcon name="trash-2" size={16} />
                    </button>
                  </>
                }
              />
            </li>
          ))}
        </ul>
      )}
      <LoadMoreButton hasMore={list.hasMore} loading={list.loadingMore} onClick={list.loadMore} />
    </Disclosure>
  );
}

// ---------------------------------------------------------------- prize pool info

const POOL_IDEAS: { title: string; blurb: string; examples: string[] }[] = [
  {
    title: 'Small and common',
    blurb: 'The everyday win. Cheap for you, still a treat for them. Give these the biggest weight.',
    examples: ['A sticker or a small treat', 'Pick the music in the car', 'Choose what is for dessert', 'Extra bedtime story'],
  },
  {
    title: 'Experiences',
    blurb: 'Time and attention cost nothing and are often what kids remember. Make these an Event.',
    examples: ['One-on-one outing with a parent', 'Pick the family movie', 'Breakfast out, just the two of you', 'A friend over for a sleepover'],
  },
  {
    title: 'Privileges',
    blurb: 'A pass they can cash in. Good for the middle of the pool.',
    examples: ['Stay up 30 minutes late', 'Skip one chore (their pick)', 'Pick the family game night', 'A day as "boss of the remote"'],
  },
  {
    title: 'Rare jackpot',
    blurb: 'Keep one or two. Weight 1 against 10 for the common ones, so it feels like a real event when it lands.',
    examples: ['A new toy up to a set price', 'A day trip they choose', 'A bigger experience (zoo, trampoline park)'],
  },
];

// A short, plain explanation of what a prize pool is for, since "Award only"
// was never obvious from the form alone.
export function PoolInfo({ defaultOpen }: { defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="mt-4 rounded-xl border bg-white">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex w-full items-center gap-2 px-3 py-3 text-left">
        <LucideIcon name="lightbulb" size={18} />
        <span className="flex-1 text-base font-semibold">How the prize pool works</span>
        <span className="shrink-0 text-slate-400" style={{ transform: open ? 'rotate(180deg)' : undefined }}>
          <LucideIcon name="chevron-down" size={18} />
        </span>
      </button>
      {open && (
        <div className="space-y-4 border-t p-3 text-sm">
          <div>
            <h4 className="font-semibold">What it is</h4>
            <p className="mt-1 text-slate-600">
              Your stash of surprise rewards. Prizes here are hidden from the Store. Kids never see them, cannot buy them, and do not know they exist. The only way
              to get one is to win it.
            </p>
          </div>

          <div>
            <h4 className="font-semibold">How they get won</h4>
            <ol className="mt-1 list-decimal space-y-1 pl-5 text-slate-600">
              <li>Add a prize here. It is saved as "Award only" so it stays hidden.</li>
              <li>
                Put it in a pool. A pool is a list of possible outcomes: a range of tokens, a range of streak freezes, or one of these prizes. You build one on an{' '}
                <strong>Award</strong> (Profiles, then Awards) or on a <strong>mini-game</strong> (Play, then Games).
              </li>
              <li>
                When that award is given, or the game is played, it picks one outcome and plays it out as a reward game: a wheel, scratch card, mystery box and so on.
              </li>
              <li>A prize that is won lands in their purchases as already fulfilled. No tokens are spent and nothing to approve.</li>
            </ol>
          </div>

          <div>
            <h4 className="font-semibold">Weights decide the odds</h4>
            <p className="mt-1 text-slate-600">
              Every row in a pool has a weight. A weight of 10 comes up ten times as often as a weight of 1. Lots of small prizes, a few medium ones and one rare
              jackpot keeps it exciting without giving the good stuff away.
            </p>
          </div>

          <div>
            <h4 className="font-semibold">Ideas to put in yours</h4>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {POOL_IDEAS.map((g) => (
                <div key={g.title} className="rounded-lg border p-3">
                  <p className="font-medium">{g.title}</p>
                  <p className="mt-0.5 text-xs text-slate-400">{g.blurb}</p>
                  <ul className="mt-2 list-disc space-y-0.5 pl-4 text-slate-600">
                    {g.examples.map((e) => (
                      <li key={e}>{e}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>

          <p className="text-xs text-slate-400">
            Tip: a prize in a pool can be an Item, an Event or a Pass. Its token cost only matters if you ever move it back into the Store, so a rough number is fine.
          </p>
        </div>
      )}
    </section>
  );
}
