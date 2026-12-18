import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import Modal from './Modal';
import { HELP_URL } from './help';

// Help for the wall display. It is drawn by the app itself, so the kiosk never
// navigates away and it keeps working with no internet. The cards are short
// and kid-facing on purpose; the full guide lives on the project site and is
// reachable by scanning the QR code with a phone.

export type KioskHelpFlags = {
  chores: boolean;
  tokens: boolean;
  store: boolean;
  games: boolean;
  learning: boolean;
  meals: boolean;
  rules: boolean;
};

type Card = { icon: string; title: string; text: string };

export function helpCards(f: KioskHelpFlags): Card[] {
  const cards: Card[] = [
    {
      icon: '🙂',
      title: 'Pick who you are',
      text: 'Tap your picture in the list. If you have a PIN, type it. When you are finished, tap Switch / lock so nobody else can use your page.',
    },
  ];
  if (f.chores) {
    cards.push({
      icon: '✅',
      title: 'Mark a chore done',
      text: 'Pick yourself, then tap Mark done on a chore when you finish it. If it says Pending approval, a grown-up has to approve it before it counts. A chore that is Not due yet cannot be marked early. Tap Claim this on a chore anyone can do.',
    });
  }
  if (f.tokens) {
    cards.push({
      icon: '🪙',
      title: 'Your tokens',
      text: 'The tokens you earn from approved chores show at the top of your page. Ask a grown-up if the number looks wrong.',
    });
  }
  if (f.store) {
    cards.push({
      icon: '🎁',
      title: 'Spend tokens in the Store',
      text: 'After you pick yourself, the Store list shows prizes and passes. Tap one to spend your tokens on it. Some say Ask for it, which means a grown-up has to say yes first.',
    });
  }
  if (f.games) {
    cards.push({
      icon: '🎮',
      title: 'Games',
      text: 'After you pick yourself, the Games box on your page lists the games you can play. Some are free and some cost tokens.',
    });
  }
  if (f.learning) {
    cards.push({
      icon: '📚',
      title: 'Learn',
      text: 'After you pick yourself, choose a subject and answer the questions. You earn tokens for right answers.',
    });
  }
  if (f.meals) {
    cards.push({
      icon: '🍽️',
      title: "What's for dinner",
      text: 'Tonight\'s dinner is shown near the top. Tap it to see the whole week.',
    });
  }
  if (f.rules) {
    cards.push({
      icon: '📋',
      title: 'House rules',
      text: 'After you pick yourself, tap Rules to read the family rules.',
    });
  }
  cards.push(
    {
      icon: '🏠',
      title: 'Status',
      text: 'Tap Status to say you are home, away or on vacation, so chores and reminders fit where you are.',
    },
    {
      icon: '🌙',
      title: 'Screensaver',
      text: 'The screen shows photos and the clock when nobody is using it. Touch anywhere to wake it. The moon button turns it on right away.',
    },
    {
      icon: '⟳',
      title: 'Something looks stuck?',
      text: 'Tap the refresh button (the circle arrow) at the top. It reloads this screen and stays on the family display.',
    },
  );
  return cards;
}

export default function KioskHelpModal({ flags, onClose }: { flags: KioskHelpFlags; onClose: () => void }) {
  const [qr, setQr] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    QRCode.toDataURL(HELP_URL, { margin: 1, width: 260, errorCorrectionLevel: 'M' })
      .then((u) => live && setQr(u))
      .catch(() => live && setQr(null));
    return () => {
      live = false;
    };
  }, []);

  const cards = helpCards(flags);

  return (
    <Modal
      maxWidthClass="max-w-3xl"
      onBackdropClick={onClose}
      onClose={onClose}
      header={<h3 className="text-lg font-semibold">How to use this screen</h3>}
      footer={
        <button onClick={onClose} className="rounded border px-5 py-3 text-base font-medium hover:bg-slate-50">
          Close
        </button>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        {cards.map((c) => (
          <div key={c.title} className="flex gap-3 rounded-lg border p-3">
            <div className="text-3xl leading-none" aria-hidden="true">
              {c.icon}
            </div>
            <div className="min-w-0">
              <div className="text-base font-semibold">{c.title}</div>
              <p className="mt-0.5 text-sm text-slate-600">{c.text}</p>
            </div>
          </div>
        ))}
      </div>

      <div className="mt-4 flex items-center gap-4 rounded-lg border p-3">
        {qr ? (
          // White tile on purpose: QR codes scan best dark-on-white, even in dark theme.
          <img src={qr} alt="QR code for the full guide" width={130} height={130} className="shrink-0 rounded bg-white p-1" />
        ) : (
          <div className="h-[130px] w-[130px] shrink-0 rounded bg-slate-100" />
        )}
        <div className="min-w-0">
          <div className="text-base font-semibold">Want the full guide?</div>
          <p className="mt-0.5 text-sm text-slate-600">
            Scan this with a phone camera to read the whole how-to on your phone. Nothing changes on this screen.
          </p>
        </div>
      </div>
    </Modal>
  );
}
