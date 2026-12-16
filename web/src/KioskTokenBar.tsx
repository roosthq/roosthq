import { useEffect, useState } from 'react';
import type { ChoreClient } from './api';
import LucideIcon from './LucideIcon';
import { formatTokenAmount, tokensBadgeEnabled } from './TokenBadge';

// The signed-in person's token balance on the wall display. It lives in the
// pinned part of the side panel (the part that does not scroll), so it stays
// readable from across the kitchen however far down the chores list is
// scrolled. Deliberately much bigger than the small balance badge the rest of
// the app uses: this is the number a child checks from a few steps away.
//
// `refreshSignal` is the same counter the chores and prize panels watch: the
// kiosk bumps it whenever the server pushes a chore/token change, so the
// number follows approvals, game wins and learning payouts without a reload.
export default function KioskTokenBar({
  client,
  userId,
  tokenIcon,
  tokenName,
  refreshSignal,
}: {
  client: ChoreClient;
  userId: string;
  tokenIcon: string;
  tokenName: string;
  refreshSignal: number;
}) {
  const [balance, setBalance] = useState<number | null>(null);

  useEffect(() => {
    let stale = false;
    client
      .balances()
      .then((all) => {
        if (!stale) setBalance(all.find((b) => b.userId === userId)?.balance ?? 0);
      })
      // A failed refresh keeps showing the last number rather than blanking it.
      .catch(() => undefined);
    return () => {
      stale = true;
    };
  }, [client, userId, refreshSignal]);

  if (!tokensBadgeEnabled()) return null;

  return (
    <div
      className="inline-flex shrink-0 items-center gap-2 rounded-full bg-amber-100 px-4 py-1.5 text-amber-700"
      aria-live="polite"
      aria-label={`${tokenName}: ${balance === null ? 'loading' : formatTokenAmount(balance)}`}
    >
      <LucideIcon name={tokenIcon} size={30} />
      <span className="text-3xl font-extrabold leading-none tabular-nums">{balance === null ? '–' : formatTokenAmount(balance)}</span>
      <span className="text-sm font-medium">{tokenName}</span>
    </div>
  );
}
