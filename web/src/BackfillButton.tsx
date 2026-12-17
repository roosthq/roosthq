import { useState } from 'react';
import type { Member } from './api';
import { celebrate } from './celebrate';
import { useDialog } from './Dialog';

// What the button needs from either client (the signed-in portal's `api` or a
// kiosk profile's choreClient) - both expose these two calls.
interface BackfillClient {
  members: () => Promise<Member[]>;
  backfillInstance: (instanceId: string, userId?: string) => Promise<unknown>;
}

// Adult-only "they forgot to tap it" button for a chore occurrence that went
// MISSED (or sits OPEN past its deadline on a late-allowed chore). The adult
// picks who did it when more than one person could have; the server counts it
// as done on time (full tokens, streak counted) and tells the kid.
export default function BackfillButton({
  client,
  instanceId,
  assignmentType,
  assigneeIds,
  choreTitle,
  tokenName = 'tokens',
  onDone,
}: {
  client: BackfillClient;
  instanceId: string;
  assignmentType: 'SPECIFIC' | 'ANYONE';
  assigneeIds: string[];
  choreTitle: string;
  tokenName?: string;
  onDone: () => void;
}) {
  const { alert, confirm } = useDialog();
  const [busy, setBusy] = useState(false);
  const [choices, setChoices] = useState<Member[] | null>(null);
  const [picked, setPicked] = useState('');

  async function run(userId: string | undefined, name: string) {
    const ok = await confirm(
      `Mark "${choreTitle}" as done for ${name}? They get the full ${tokenName} and it counts toward their streak, as if they did it on time. ${name} is told you did this.`,
      { confirmLabel: 'Yes, mark it done' },
    );
    if (!ok) return;
    setBusy(true);
    try {
      await client.backfillInstance(instanceId, userId);
      onDone();
    } catch (e) {
      await alert((e as Error).message || 'Something went wrong');
    } finally {
      setBusy(false);
    }
  }

  async function start(e: React.MouseEvent<HTMLButtonElement>) {
    setBusy(true);
    try {
      const all = await client.members();
      const candidates = assignmentType === 'SPECIFIC' ? all.filter((m) => assigneeIds.includes(m.id)) : all.filter((m) => m.role === 'KID' || m.role === 'ADULT' || m.role === 'FAMILY_MANAGER' || m.role === 'OWNER');
      if (candidates.length === 1) {
        setBusy(false);
        await run(candidates[0].id, candidates[0].displayName);
        celebrate(e.currentTarget, 'choreApproved');
        return;
      }
      setChoices(candidates);
      setPicked(candidates[0]?.id ?? '');
    } catch (err) {
      await alert((err as Error).message || 'Something went wrong');
    } finally {
      setBusy(false);
    }
  }

  if (choices) {
    const name = choices.find((m) => m.id === picked)?.displayName ?? 'them';
    return (
      <span className="inline-flex flex-wrap items-center gap-2">
        <label className="text-xs text-slate-500">Done by</label>
        <select value={picked} onChange={(e) => setPicked(e.target.value)} className="rounded border px-2 py-1 text-xs">
          {choices.map((m) => (
            <option key={m.id} value={m.id}>
              {m.displayName}
            </option>
          ))}
        </select>
        <button disabled={busy || !picked} onClick={() => run(picked, name)} className="rounded-md bg-green-600 px-3 py-1 text-xs text-white hover:bg-green-500 disabled:opacity-50">
          Mark done
        </button>
        <button disabled={busy} onClick={() => setChoices(null)} className="rounded-md border px-3 py-1 text-xs hover:bg-slate-50">
          Cancel
        </button>
      </span>
    );
  }

  return (
    <button
      disabled={busy}
      onClick={start}
      title="They forgot to tap it. Mark it done for them, as if on time."
      className="rounded-md border border-green-600 px-3 py-1 text-xs text-green-700 hover:bg-green-50 disabled:opacity-50"
    >
      Mark done for them
    </button>
  );
}
