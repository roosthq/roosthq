import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, familyFeatureEnabled, DATA_REFRESH_EVENT, type FamilySettings, type Me, type Member } from '../api';
import TokenBadge from '../TokenBadge';
import MiniGamesTab from './MiniGamesTab';
import LearningGamesTab from './LearningGamesTab';

type PlayTab = 'games' | 'learning';

// Games and Learning, split out of the Store (they spend and earn tokens but
// are not a place to buy prizes). Kid View has separate bottom-nav buttons for
// each, so it passes hideTabSwitcher and picks the tab by URL (?tab=).
export default function PlayPage({
  me,
  tokenName,
  tokenIcon,
  hideTabSwitcher = false,
}: {
  me: Me;
  tokenName: string;
  tokenIcon: string;
  hideTabSwitcher?: boolean;
}) {
  const isAdult = me.role === 'OWNER' || me.role === 'FAMILY_MANAGER' || me.role === 'ADULT';
  const [params, setParams] = useSearchParams();
  const [family, setFamily] = useState<FamilySettings | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [balance, setBalance] = useState(0);

  useEffect(() => {
    api.familySettings().then(setFamily).catch(() => undefined);
  }, []);
  useEffect(() => {
    if (isAdult) api.listUsers().then(setMembers).catch(() => setMembers([]));
  }, [isAdult]);

  // A kid's balance in the header, kept fresh when a game spends or pays out
  // (same event ChoresPanel fires after a completion).
  const refreshBalance = useCallback(() => {
    if (!isAdult) api.tokenBalance().then((b) => setBalance(b.balance)).catch(() => undefined);
  }, [isAdult]);
  useEffect(() => {
    refreshBalance();
    window.addEventListener(DATA_REFRESH_EVENT, refreshBalance);
    return () => window.removeEventListener(DATA_REFRESH_EVENT, refreshBalance);
  }, [refreshBalance]);

  const gamesOn = familyFeatureEnabled(family, 'miniGames');
  const learningOn = familyFeatureEnabled(family, 'learningGames');
  const urlTab = params.get('tab');
  // The URL decides, then falls back to whichever is actually on.
  const wanted: PlayTab = urlTab === 'learning' ? 'learning' : urlTab === 'games' ? 'games' : gamesOn ? 'games' : 'learning';
  const tab: PlayTab = wanted === 'games' && !gamesOn && learningOn ? 'learning' : wanted === 'learning' && !learningOn && gamesOn ? 'games' : wanted;

  function selectTab(next: PlayTab) {
    setParams({ tab: next }, { replace: true });
  }

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Play</h2>
        {!isAdult && <TokenBadge icon={tokenIcon} amount={balance} label={tokenName} size="lg" />}
      </div>

      {family && !hideTabSwitcher && gamesOn && learningOn && (
        <div className="mt-3 flex rounded border p-0.5 text-sm" style={{ width: 'fit-content' }}>
          <button onClick={() => selectTab('games')} className={`rounded px-4 py-1.5 ${tab === 'games' ? 'bg-slate-800 text-white' : 'hover:bg-slate-50'}`}>
            Games
          </button>
          <button onClick={() => selectTab('learning')} className={`rounded px-4 py-1.5 ${tab === 'learning' ? 'bg-slate-800 text-white' : 'hover:bg-slate-50'}`}>
            Learning
          </button>
        </div>
      )}

      {family && !gamesOn && !learningOn ? (
        <p className="mt-4 text-sm text-slate-500">
          Games and Learning are turned off for this family.{isAdult ? ' Enable them under Family Settings → Features.' : ''}
        </p>
      ) : tab === 'games' && gamesOn ? (
        <div className="mt-4">
          <MiniGamesTab isAdult={isAdult} members={members} tokenIcon={tokenIcon} />
        </div>
      ) : tab === 'learning' && learningOn ? (
        <LearningGamesTab isAdult={isAdult} members={members} tokenIcon={tokenIcon} myUserId={me.id} />
      ) : null}
    </div>
  );
}
