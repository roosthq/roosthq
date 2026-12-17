import { useCallback, useEffect, useState, type ChangeEvent } from 'react';
import { api, FEATURE_TREE, type FamilySettings, type FeatureNode, type CustomSound } from '../api';
import Switch from '../Switch';
import IconPicker from '../IconPicker';
import { useDialog } from '../Dialog';
import { BUILTIN_SOUNDS, SOUND_SLOTS, playBuiltinSound, playCustomSound } from '../sounds';
import TokenScalePanel from '../TokenScalePanel';
import Collapsible, { SettingsSection } from '../Collapsible';

const input = 'w-full rounded border px-3 py-1.5 text-sm';

// Family Settings > Features. Each top-level module in FEATURE_TREE is its
// own card: a switch, a description, and - only while it's on - a slide-
// down region holding its sub-feature switches plus (for Tokens/Chores)
// the small bit of always-relevant customization that used to live in its
// own separate "Family" tab (reward name/icon/value, chore language). They
// belong here now: both are meaningless once their parent feature is off.
export default function FeaturesTab() {
  const [family, setFamily] = useState<FamilySettings | null>(null);
  const [saved, setSaved] = useState(false);

  const refresh = useCallback(() => {
    api.familySettings().then(setFamily).catch(() => undefined);
  }, []);
  useEffect(() => {
    refresh();
  }, [refresh]);

  if (!family) return null;

  async function setFeature(id: string, on: boolean) {
    const next = new Set(family!.disabledFeatures);
    if (on) next.delete(id);
    else next.add(id);
    const disabledFeatures = [...next];
    setFamily({ ...family!, disabledFeatures });
    await api.updateFamilySettings({ disabledFeatures });
    setSaved(true);
    setTimeout(() => setSaved(false), 1200);
  }

  const disabled = new Set(family.disabledFeatures);

  return (
    <div className="space-y-4">
      {FEATURE_TREE.map((node) => (
        <FeatureCard key={node.id} node={node} disabled={disabled} onToggle={setFeature} family={family} onFamilyChanged={setFamily} />
      ))}
      {saved && <p className="text-sm text-green-600">Saved</p>}
      <SoundsPanel family={family} onFamilyChanged={setFamily} />
    </div>
  );
}

function FeatureCard({
  node,
  disabled,
  onToggle,
  family,
  onFamilyChanged,
}: {
  node: FeatureNode;
  disabled: Set<string>;
  onToggle: (id: string, on: boolean) => void;
  family: FamilySettings;
  onFamilyChanged: (f: FamilySettings) => void;
}) {
  const blockedBy = node.requires && disabled.has(node.requires) ? FEATURE_TREE.find((n) => n.id === node.requires)?.label : null;
  const isOn = !disabled.has(node.id) && !blockedBy;
  const hasSlideContent = !!node.children?.length || node.id === 'tokens' || node.id === 'chores';

  return (
    // A collapsible per module: the switch lives in the header (outside the
    // toggle button, so tapping it never also opens the card), the settings
    // inside only exist while the feature is on - same rule the old slide-
    // down region had, minus a screen of wall-to-wall text per module.
    <Collapsible
      title={node.label}
      hint={blockedBy ? <span className="font-medium text-amber-600">Needs {blockedBy} on first.</span> : node.help}
      hintClamp={!blockedBy && hasSlideContent && isOn}
      locked={!hasSlideContent || !isOn}
      action={<Switch checked={isOn} disabled={!!blockedBy} onChange={(v) => onToggle(node.id, v)} label={node.label} />}
    >
      <div className="space-y-3">
        <p className="text-sm text-slate-500">{node.help}</p>
        {node.id === 'tokens' && <TokenFields family={family} onSaved={onFamilyChanged} />}
        {node.id === 'chores' && <ChoreWordField family={family} onSaved={onFamilyChanged} />}
        {node.id === 'chores' && <ChoreReminderField family={family} onSaved={onFamilyChanged} />}
        {node.children?.map((child) => (
          <SubFeatureRow key={child.id} node={child} disabled={disabled} onToggle={onToggle} family={family} onFamilyChanged={onFamilyChanged} />
        ))}
      </div>
    </Collapsible>
  );
}

function SubFeatureRow({
  node,
  disabled,
  onToggle,
  family,
  onFamilyChanged,
}: {
  node: FeatureNode;
  disabled: Set<string>;
  onToggle: (id: string, on: boolean) => void;
  family: FamilySettings;
  onFamilyChanged: (f: FamilySettings) => void;
}) {
  const blockedBy = node.requires && disabled.has(node.requires) ? FEATURE_TREE.find((n) => n.id === node.requires)?.label : null;
  const isOn = !disabled.has(node.id) && !blockedBy;
  return (
    <div className="pl-1">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">{node.label}</p>
          <p className="text-xs text-slate-400">{node.help}</p>
          {blockedBy && <p className="text-xs font-medium text-amber-600">Needs {blockedBy} on first.</p>}
        </div>
        <Switch size="sm" checked={isOn} disabled={!!blockedBy} onChange={(v) => onToggle(node.id, v)} label={node.label} />
      </div>
      {node.id === 'surpriseReward' && isOn && <SurpriseRewardField family={family} onSaved={onFamilyChanged} />}
      {node.id === 'bonusWheel' && isOn && <BonusWheelRangeField family={family} onSaved={onFamilyChanged} />}
    </div>
  );
}

// Moved here from the old standalone "Family" tab - meaningless with Tokens
// off, so it lives inside the Tokens card's slide-open region instead.
function TokenFields({ family, onSaved }: { family: FamilySettings; onSaved: (f: FamilySettings) => void }) {
  const [name, setName] = useState(family.tokenName);
  const [icon, setIcon] = useState(family.tokenIcon);
  const [saved, setSaved] = useState(false);

  async function save() {
    const updated = await api.updateFamilySettings({ tokenName: name, tokenIcon: icon });
    onSaved(updated);
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-4">
        <label className="block text-sm">
          <span className="text-slate-500">What do you call your reward currency?</span>
          <input value={name} onChange={(e) => setName(e.target.value)} className={`${input} mt-1 max-w-xs`} />
        </label>
        <label className="block text-sm">
          <span className="text-slate-500">Icon</span>
          <div className="mt-1">
            <IconPicker value={icon} onChange={setIcon} />
          </div>
        </label>
      </div>
      <div className="flex items-center gap-3">
        <button onClick={save} className="rounded bg-slate-800 px-4 py-2 text-sm text-white hover:bg-slate-700">
          Save
        </button>
        {saved && <span className="text-sm text-green-600">Saved</span>}
      </div>
      {/* $-per-token isn't a plain field here anymore - changing it rescales
          every token-denominated number in the family (PLANNING.md §17), so
          it gets its own guarded flow instead of a value that could be
          edited by accident alongside the name/icon above. */}
      <div className="border-t pt-3">
        <TokenScalePanel family={family} onChanged={() => api.familySettings().then(onSaved)} />
      </div>
    </div>
  );
}

// #8 - the one adjustable knob for surprise rewards: roughly how often, in
// days, an eligible kid should get one on average. The cron itself
// (household.service.ts) rolls 1-in-N odds per kid per day rather than a
// fixed date, so this is an average, not a countdown.
function SurpriseRewardField({ family, onSaved }: { family: FamilySettings; onSaved: (f: FamilySettings) => void }) {
  const [days, setDays] = useState(family.surpriseRewardDays);
  const [saved, setSaved] = useState(false);

  async function save() {
    const updated = await api.updateFamilySettings({ surpriseRewardDays: Math.max(1, Math.floor(Number(days) || 30)) });
    onSaved(updated);
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
  }

  return (
    <div className="mt-2 flex flex-wrap items-end gap-3 pl-1">
      <label className="block text-sm">
        <span className="text-slate-500">About once every</span>
        <span className="mt-1 flex items-center gap-2">
          <input
            type="number"
            min={1}
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
            onFocus={(e) => e.target.select()}
            className={`${input} w-20`}
          />
          <span className="text-slate-500">days, per kid</span>
        </span>
      </label>
      <button onClick={save} className="rounded bg-slate-800 px-3 py-2 text-sm text-white hover:bg-slate-700">
        Save
      </button>
      {saved && <span className="text-sm text-green-600">Saved</span>}
    </div>
  );
}

// The chore-streak milestone wheel's reward range - was a hardcoded 1-5
// literal until PLANNING.md §17 made it a real field so a token rescale has
// something to multiply. Editable directly here too (unlike tokenValueUsd,
// this doesn't cascade into anything else - it's just this one range), same
// min/max shape an Award's own wheelMin/wheelMax already uses on AwardsPage.
function BonusWheelRangeField({ family, onSaved }: { family: FamilySettings; onSaved: (f: FamilySettings) => void }) {
  const [min, setMin] = useState(family.streakWheelMin);
  const [max, setMax] = useState(family.streakWheelMax);
  const [saved, setSaved] = useState(false);

  async function save() {
    const updated = await api.updateFamilySettings({
      streakWheelMin: Math.max(0, Math.floor(min)),
      streakWheelMax: Math.max(0, Math.floor(max)),
    });
    setMin(updated.streakWheelMin);
    setMax(updated.streakWheelMax);
    onSaved(updated);
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
  }

  return (
    <div className="mt-2 flex flex-wrap items-end gap-3 pl-1">
      <label className="block text-sm">
        <span className="text-slate-500">Worth</span>
        <span className="mt-1 flex items-center gap-2">
          <input type="number" min={0} value={min} onChange={(e) => setMin(Number(e.target.value))} onFocus={(e) => e.target.select()} className={`${input} w-16`} />
          <span className="text-slate-500">to</span>
          <input type="number" min={0} value={max} onChange={(e) => setMax(Number(e.target.value))} onFocus={(e) => e.target.select()} className={`${input} w-16`} />
          <span className="text-slate-500">extra tokens</span>
        </span>
      </label>
      <button onClick={save} className="rounded bg-slate-800 px-3 py-2 text-sm text-white hover:bg-slate-700">
        Save
      </button>
      {saved && <span className="text-sm text-green-600">Saved</span>}
    </div>
  );
}

// Moved here from the old standalone "Family" tab - same reasoning, lives in
// the Chores card now.
function ChoreWordField({ family, onSaved }: { family: FamilySettings; onSaved: (f: FamilySettings) => void }) {
  const [word, setWord] = useState(family.choreWord);
  const [saved, setSaved] = useState(false);

  async function save() {
    const updated = await api.updateFamilySettings({ choreWord: word });
    onSaved(updated);
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
  }

  return (
    <div className="space-y-3">
      <label className="block text-sm">
        <span className="text-slate-500">What do you call chores?</span>
        <span className="ml-2 text-xs text-slate-400">try "Quest" or "Task" to put the focus on earning</span>
        <input value={word} onChange={(e) => setWord(e.target.value)} placeholder="Chore" className={`${input} mt-1 max-w-xs`} />
      </label>
      <div className="flex items-center gap-3">
        <button onClick={save} className="rounded bg-slate-800 px-4 py-2 text-sm text-white hover:bg-slate-700">
          Save
        </button>
        {saved && <span className="text-sm text-green-600">Saved</span>}
      </div>
    </div>
  );
}

// Evening "mark your chores" reminder. Kids forget to tap chores done and the
// deadline warnings land after bedtime, so this fires once a day at a time the
// family picks: a notification to each person with chores still open, one
// summary to the adults, and a banner plus chime on the kiosks.
function ChoreReminderField({ family, onSaved }: { family: FamilySettings; onSaved: (f: FamilySettings) => void }) {
  const [enabled, setEnabled] = useState(family.choreReminderEnabled);
  const [time, setTime] = useState(family.choreReminderTime || '19:30');
  const [saved, setSaved] = useState(false);
  const [testMsg, setTestMsg] = useState('');
  const [err, setErr] = useState('');

  async function save() {
    setErr('');
    try {
      const updated = await api.updateFamilySettings({ choreReminderEnabled: enabled, choreReminderTime: time });
      onSaved(updated);
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
    } catch (e) {
      setErr((e as Error).message || 'Could not save');
    }
  }

  async function test() {
    setErr('');
    setTestMsg('');
    try {
      const r = await api.testChoreReminder();
      setTestMsg(r.sample ? 'Sent a sample banner to your kiosks. Nothing is open tonight, so it shows a test line.' : `Showing ${r.shown} open chore${r.shown === 1 ? '' : 's'} on your kiosks. Nobody was notified.`);
    } catch (e) {
      setErr((e as Error).message || 'Could not send the test');
    }
  }

  return (
    <div className="space-y-3 border-t pt-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">Evening reminder to mark chores</p>
          <p className="text-xs text-slate-400">
            Once a day, if chores are still open: each person is told what they have left, adults get one summary, and kiosks show a banner and chime. Nothing is sent when everything is marked.
          </p>
        </div>
        <Switch size="sm" checked={enabled} onChange={setEnabled} label="Evening reminder to mark chores" />
      </div>
      {enabled && (
        <label className="block text-sm">
          <span className="text-slate-500">Send at</span>
          <input type="time" value={time} onChange={(e) => setTime(e.target.value)} className={`${input} mt-1 max-w-[10rem]`} />
        </label>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <button onClick={save} className="rounded bg-slate-800 px-4 py-2 text-sm text-white hover:bg-slate-700">
          Save
        </button>
        <button onClick={test} className="rounded border px-4 py-2 text-sm hover:bg-slate-50">
          Show a test on the kiosks
        </button>
        {saved && <span className="text-sm text-green-600">Saved</span>}
      </div>
      {testMsg && <p className="text-xs text-slate-500">{testMsg}</p>}
      {err && <p className="text-xs text-red-600">{err}</p>}
    </div>
  );
}

// #1: family-wide sound library. A standalone card, not tied to any one
// FEATURE_TREE node - every slot here fires regardless of which modules are
// on (a chore-completed chime still matters with tokens off, say).
function SoundsPanel({ family, onFamilyChanged }: { family: FamilySettings; onFamilyChanged: (f: FamilySettings) => void }) {
  const { alert } = useDialog();
  const [custom, setCustom] = useState<CustomSound[]>([]);
  const [uploadLabel, setUploadLabel] = useState('');
  const [uploading, setUploading] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    api.customSounds().then(setCustom).catch(() => undefined);
  }, []);

  // Unassigned must show whatever playSlotSound would ACTUALLY play for
  // this slot (sounds.ts) - was hardcoded to 'chime' for every slot, which
  // silently lied for eduCorrect/eduWrong/etc (their real fallback is
  // coin/bloop/successBell/fanfare, per-slot defaultId) until a family
  // picked something here for the first time.
  function valueFor(slotId: string): string {
    const a = family.soundAssignments[slotId];
    if (a) return `${a.type}:${a.id}`;
    return `builtin:${SOUND_SLOTS.find((s) => s.id === slotId)?.defaultId ?? 'chime'}`;
  }

  async function setSlot(slotId: string, value: string) {
    const [type, id] = value.split(':') as ['builtin' | 'custom', string];
    const next = { ...family.soundAssignments, [slotId]: { type, id } };
    const updated = await api.updateFamilySettings({ soundAssignments: next });
    onFamilyChanged(updated);
    setSaved(true);
    setTimeout(() => setSaved(false), 1200);
  }

  function preview(value: string) {
    const [type, id] = value.split(':');
    if (type === 'custom') {
      const c = custom.find((s) => s.id === id);
      if (c) playCustomSound(c.dataUri);
    } else {
      playBuiltinSound(id);
    }
  }

  async function onUploadFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!uploadLabel.trim()) {
      await alert('Give this sound a name first.');
      return;
    }
    if (file.size > 260_000) {
      await alert('That file is too big - keep custom sounds under ~250KB.');
      return;
    }
    setUploading(true);
    try {
      const dataUri = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(reader.error ?? new Error('Could not read file'));
        reader.readAsDataURL(file);
      });
      // A data: URI has no separate "duration" field to check server-side -
      // read it back through a throwaway <audio> element for the 4s cap.
      const duration = await new Promise<number>((resolve) => {
        const a = new Audio(dataUri);
        a.onloadedmetadata = () => resolve(a.duration || 0);
        a.onerror = () => resolve(0);
      });
      if (duration > 4.5) {
        await alert('Keep custom sounds to 4 seconds or under.');
        return;
      }
      const created = await api.createCustomSound({ label: uploadLabel.trim(), dataUri });
      setCustom((c) => [...c, created]);
      setUploadLabel('');
    } catch {
      await alert('Could not read that file.');
    } finally {
      setUploading(false);
    }
  }

  async function removeCustom(id: string) {
    await api.deleteCustomSound(id);
    setCustom((c) => c.filter((s) => s.id !== id));
    // Any slot pointing at this upload was cleared server-side too - refetch
    // so the dropdowns below reflect that instead of showing a stale value.
    onFamilyChanged(await api.familySettings());
  }

  return (
    <SettingsSection title="🔊 Sounds" hint="Which sound plays for which moment" help="Family-wide, same set for everyone.">
      <div className="space-y-2">
        {SOUND_SLOTS.map((slot) => {
          const value = valueFor(slot.id);
          return (
            <div key={slot.id} className="card-nested flex flex-wrap items-center gap-2 rounded-lg p-2 text-sm">
              <div className="min-w-[11rem] flex-1">
                <p className="font-medium">{slot.label}</p>
                <p className="text-xs text-slate-400">{slot.help}</p>
              </div>
              <select value={value} onChange={(e) => setSlot(slot.id, e.target.value)} className={`${input} w-auto`}>
                <optgroup label="Built-in">
                  {BUILTIN_SOUNDS.map((s) => (
                    <option key={s.id} value={`builtin:${s.id}`}>
                      {s.label}
                    </option>
                  ))}
                </optgroup>
                {custom.length > 0 && (
                  <optgroup label="Custom">
                    {custom.map((c) => (
                      <option key={c.id} value={`custom:${c.id}`}>
                        {c.label}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
              <button type="button" onClick={() => preview(value)} className="rounded border px-2 py-1 text-xs hover:bg-slate-50" title="Play this sound">
                ▶ Preview
              </button>
            </div>
          );
        })}
      </div>
      {saved && <p className="mt-2 text-sm text-green-600">Saved</p>}

      <div className="mt-4 border-t pt-3">
        <p className="text-sm font-medium">Custom sounds</p>
        <p className="text-xs text-slate-400">Up to ~250KB, 4 seconds - anything longer gets rejected with why.</p>
        <ul className="mt-2 space-y-1">
          {custom.map((c) => (
            <li key={c.id} className="flex items-center gap-2 text-sm">
              <span className="flex-1">{c.label}</span>
              <button type="button" onClick={() => playCustomSound(c.dataUri)} className="rounded border px-2 py-1 text-xs hover:bg-slate-50">
                ▶
              </button>
              <button type="button" onClick={() => removeCustom(c.id)} className="btn-delete rounded px-2 py-0.5 text-xs">
                Delete
              </button>
            </li>
          ))}
          {custom.length === 0 && <li className="text-xs text-slate-400">No custom sounds uploaded yet.</li>}
        </ul>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <input
            value={uploadLabel}
            onChange={(e) => setUploadLabel(e.target.value)}
            placeholder="Name this sound"
            className={`${input} max-w-xs`}
          />
          <label className="cursor-pointer rounded border px-3 py-1.5 text-sm hover:bg-slate-50">
            {uploading ? 'Uploading…' : '+ Upload a sound'}
            <input type="file" accept="audio/*" onChange={onUploadFile} className="hidden" disabled={uploading} />
          </label>
        </div>
      </div>
    </SettingsSection>
  );
}
