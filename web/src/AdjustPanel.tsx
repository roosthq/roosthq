import { useState, type ReactNode } from 'react';
import LucideIcon from './LucideIcon';

type Kind = 'tokens' | 'freeze';

// Give = green, take = red. The app's light-to-dark utility bridge has no
// green/red entries, so Tailwind's bg-green-50 etc. stay pastel in dark mode.
// Mixing the hue into the theme's own surface/text tokens reads right in both.
const GREEN = '#16a34a';
const RED = '#dc2626';
const tint = (hue: string) => ({
  background: `color-mix(in srgb, ${hue} 16%, var(--surface))`,
  color: `color-mix(in srgb, ${hue} 65%, var(--text))`,
});

// One place for an adult to give or take either currency, replacing the two
// separate "Adjust tokens" / "Adjust streak freezes" boxes. The point is that
// you can see what you are about to do before you press the button: which
// item (icon + balance), which direction (colored), how many, and what the
// person ends up with.
export default function AdjustPanel({
  name,
  tokenName,
  tokenIcon,
  tokensAvailable,
  freezesAvailable,
  balance,
  freezeBank,
  onAdjust,
}: {
  name: string;
  tokenName: string;
  tokenIcon: string;
  tokensAvailable: boolean;
  freezesAvailable: boolean;
  balance: number;
  freezeBank: number;
  onAdjust: (kind: Kind, delta: number, reason: string) => Promise<void>;
}) {
  const [picked, setKind] = useState<Kind>('tokens');
  const kind: Kind = picked === 'tokens' && !tokensAvailable ? 'freeze' : picked === 'freeze' && !freezesAvailable ? 'tokens' : picked;
  const [dir, setDir] = useState<1 | -1>(1);
  const [amount, setAmount] = useState(1);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const isTokens = kind === 'tokens';
  const unit = isTokens ? tokenName : amount === 1 ? 'streak freeze' : 'streak freezes';
  const current = isTokens ? balance : freezeBank;
  // Freezes never go below zero (the server clamps); tokens can.
  const after = isTokens ? current + dir * amount : Math.max(0, current + dir * amount);
  const give = dir === 1;
  const canSubmit = amount > 0 && reason.trim().length > 0 && !busy;
  const quick = isTokens ? [1, 5, 10, 25] : [1, 2, 3];

  const Icon = ({ size }: { size: number }) =>
    isTokens ? <LucideIcon name={tokenIcon} size={size} /> : <LucideIcon name="snowflake" slot="badge.streakFreeze" size={size} />;

  const tile = (k: Kind, label: string, sub: string, icon: ReactNode) => {
    const on = kind === k;
    return (
      <button
        type="button"
        role="radio"
        aria-checked={on}
        onClick={() => {
          setKind(k);
          setAmount(1);
        }}
        className="flex flex-1 items-center gap-3 rounded-lg border-2 p-3 text-left"
        style={{ borderColor: on ? 'var(--accent)' : 'var(--border)', background: on ? 'var(--reward-bg)' : undefined }}
      >
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-slate-100">{icon}</span>
        <span className="min-w-0">
          <span className="block text-sm font-semibold">{label}</span>
          <span className="block text-xs text-slate-400">{sub}</span>
        </span>
        {on && (
          <span className="ml-auto shrink-0" style={{ color: 'var(--accent)' }}>
            <LucideIcon name="check" size={18} />
          </span>
        )}
      </button>
    );
  };

  async function submit() {
    if (!canSubmit) return;
    setBusy(true);
    try {
      await onAdjust(kind, dir * amount, reason.trim());
      setAmount(1);
      setReason('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mt-6 rounded border bg-white p-4">
      <h3 className="text-sm font-semibold">Give or take away</h3>
      <p className="mt-0.5 text-xs text-slate-400">Pick what, pick which way, say how many and why. The preview shows what {name} ends up with.</p>

      {tokensAvailable && freezesAvailable && (
        <div role="radiogroup" aria-label="What to change" className="mt-3 flex flex-col gap-2 sm:flex-row">
          {tile('tokens', tokenName, `${balance} now`, <LucideIcon name={tokenIcon} size={22} />)}
          {tile('freeze', 'Streak freezes', `${freezeBank} spare now`, <LucideIcon name="snowflake" slot="badge.streakFreeze" size={22} />)}
        </div>
      )}

      <div role="radiogroup" aria-label="Give or take away" className="mt-3 grid grid-cols-2 gap-2">
        <button
          type="button"
          role="radio"
          aria-checked={give}
          onClick={() => setDir(1)}
          className="flex items-center justify-center gap-2 rounded-lg border-2 px-3 py-2 text-sm font-semibold"
          style={give ? { borderColor: GREEN, ...tint(GREEN) } : { borderColor: 'var(--border)', color: 'var(--text-2)' }}
        >
          <LucideIcon name="plus" size={16} /> Give
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={!give}
          onClick={() => setDir(-1)}
          className="flex items-center justify-center gap-2 rounded-lg border-2 px-3 py-2 text-sm font-semibold"
          style={!give ? { borderColor: RED, ...tint(RED) } : { borderColor: 'var(--border)', color: 'var(--text-2)' }}
        >
          <LucideIcon name="minus" size={16} /> Take away
        </button>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-1">
          <button type="button" aria-label="One less" onClick={() => setAmount((a) => Math.max(1, a - 1))} className="flex h-10 w-10 items-center justify-center rounded-lg border text-lg font-semibold">
            <LucideIcon name="minus" size={16} />
          </button>
          <span className="flex min-w-[5.5rem] items-center justify-center gap-1.5 text-xl font-bold">
            <Icon size={20} />
            <input
              type="number"
              min={1}
              value={amount}
              onChange={(e) => setAmount(Math.max(1, Math.floor(Number(e.target.value)) || 1))}
              onFocus={(e) => e.target.select()}
              aria-label="Amount"
              className="w-14 bg-transparent text-center text-xl font-bold"
            />
          </span>
          <button type="button" aria-label="One more" onClick={() => setAmount((a) => a + 1)} className="flex h-10 w-10 items-center justify-center rounded-lg border text-lg font-semibold">
            <LucideIcon name="plus" size={16} />
          </button>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {quick.map((q) => (
            <button key={q} type="button" onClick={() => setAmount(q)} className={`rounded-full border px-3 py-1 text-xs font-medium ${amount === q ? 'border-slate-500 bg-slate-100' : 'text-slate-500'}`}>
              {q}
            </button>
          ))}
        </div>
      </div>

      <label className="mt-3 block text-sm">
        <span className="text-slate-500">Why? (required, {name} can see it)</span>
        <input
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void submit();
          }}
          className="mt-1 w-full rounded border px-2 py-2 text-sm"
          placeholder={give ? 'e.g. Helped a neighbor' : 'e.g. Broke a house rule'}
        />
      </label>

      <div className="mt-3 flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm" style={tint(give ? GREEN : RED)}>
        <span className="flex items-center gap-1.5 font-medium">
          <Icon size={16} />
          {name}: {current}
          <LucideIcon name="arrow-right" size={14} />
          <span className="text-base font-bold">{after}</span>
        </span>
        {!isTokens && !give && current - amount < 0 && <span className="text-xs">can't go below 0</span>}
      </div>

      <button
        type="button"
        disabled={!canSubmit}
        onClick={submit}
        className={`mt-3 flex w-full items-center justify-center gap-2 rounded-lg px-4 py-3 text-sm font-semibold text-white disabled:opacity-40 ${give ? 'bg-green-600 hover:bg-green-500' : 'bg-red-600 hover:bg-red-500'}`}
      >
        <LucideIcon name={give ? 'plus' : 'minus'} size={16} />
        {give ? 'Give' : 'Take away'} {amount} <Icon size={16} /> {unit} {give ? 'to' : 'from'} {name}
      </button>
    </section>
  );
}
