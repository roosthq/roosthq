import { useEffect, useRef, useState, type CSSProperties } from 'react';
import Logo from './Logo';
import { dget, displayPhotoUrl } from './displayApi';
import type { CalEvent, DisplayTodaySummary, ResolvedDisplayConfig, ScreensaverSettings } from './api';
import { parseLocalDate, type WeatherNow } from './useWeather';
import { hashString, nextPhoto, type OrderPhoto, type SortKey } from './screensaverOrder';
import { isPerfLow } from './kioskPerf';

const REFRESH_MS = 5 * 60_000;
const PHOTO_LIST_REFRESH_MS = 60_000;
const TRANSITION_MS = 1200;

// What a display with no saved screensaver settings looks like: the original
// black clock screen. Mirrors server DEFAULT_SCREENSAVER.
const FALLBACK: ScreensaverSettings = {
  mode: 'clock',
  background: { type: 'black', color: '#0f172a', imageId: null },
  albumIds: [],
  order: 'shuffle',
  seed: '',
  intervalSec: 30,
  transition: 'fade',
  fit: 'fit',
  dim: 25,
  position: 'center',
  showClock: true,
  showWeather: true,
  showToday: true,
};

interface PhotoInfo extends OrderPhoto {
  width: number;
  height: number;
}

interface Slide {
  n: number; // unique per showing, so React keeps the same DOM node as a slide moves from "current" to "leaving"
  id: string;
  url: string;
}

function isAllDay(e: CalEvent): boolean {
  return !!e.start?.date && !e.start?.dateTime;
}

function eventTime(e: CalEvent): string {
  if (isAllDay(e)) return 'All day';
  if (!e.start?.dateTime) return '';
  return new Date(e.start.dateTime).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', hour12: true });
}

function choreTime(hhmm: string | null): string {
  if (!hhmm) return '';
  const [hh, mm] = hhmm.split(':').map(Number);
  return new Date(2000, 0, 1, hh, mm).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', hour12: true });
}

// Resolves once the browser has the image downloaded AND decoded, so swapping
// it in later is instant - decoding a 1920px JPEG on a Pi mid-transition is
// what makes a slideshow stutter.
function preload(url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      (typeof img.decode === 'function' ? img.decode() : Promise.resolve()).catch(() => undefined).then(() => resolve());
    };
    img.onerror = () => reject(new Error('image failed to load'));
    img.src = url;
  });
}

const prefersReducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

// The photo slideshow layer. Owns the timer, the "which photo is next" cursor,
// and the periodic refetch of the photo list - all only while the screensaver
// is actually on screen (this unmounts with it).
function PhotoLayer({
  settings,
  seed,
  onHasPhotos,
}: {
  settings: ScreensaverSettings;
  seed: string;
  onHasPhotos: (has: boolean) => void;
}) {
  const [photos, setPhotos] = useState<PhotoInfo[] | null>(null);
  const [slides, setSlides] = useState<{ cur: Slide | null; prev: Slide | null }>({ cur: null, prev: null });
  const photosRef = useRef<PhotoInfo[] | null>(null);
  const cursorRef = useRef<SortKey | null>(null);
  const counterRef = useRef(0);
  const intervalRef = useRef(settings.intervalSec);
  intervalRef.current = settings.intervalSec;

  // The list is refetched on a timer, not per slide, and the order is
  // recomputed from it every time a slide is picked - so a photo uploaded while
  // this is playing joins the rotation within a minute, in the place its hash
  // gives it for THIS display's seed.
  useEffect(() => {
    let stopped = false;
    const load = () => {
      dget<{ photos: PhotoInfo[] }>('/display/screensaver/photos')
        .then((r) => {
          if (stopped) return;
          photosRef.current = r.photos;
          setPhotos(r.photos);
        })
        .catch(() => undefined); // keep whatever list we already have
    };
    load();
    const id = setInterval(load, PHOTO_LIST_REFRESH_MS);
    return () => {
      stopped = true;
      clearInterval(id);
    };
  }, []);

  const hasPhotos = !!photos && photos.length > 0;
  useEffect(() => {
    onHasPhotos(hasPhotos && !!slides.cur);
  }, [hasPhotos, !!slides.cur]); // eslint-disable-line react-hooks/exhaustive-deps

  // The slideshow loop. Restarts (cursor and all) only when the order or seed
  // changes; interval changes are picked up from the ref on the next tick.
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    cursorRef.current = null;
    const step = async () => {
      const list = photosRef.current;
      if (!list || list.length === 0) {
        timer = setTimeout(step, 2000); // nothing to show yet - check again shortly
        return;
      }
      const next = nextPhoto(list, settings.order, seed, cursorRef.current);
      if (!next) {
        timer = setTimeout(step, 2000);
        return;
      }
      // Advance the cursor before loading: a photo that fails to load is
      // skipped instead of retried forever.
      cursorRef.current = next.key;
      const url = displayPhotoUrl(next.photo.id);
      try {
        await preload(url);
      } catch {
        if (!stopped) timer = setTimeout(step, 500);
        return;
      }
      if (stopped) return;
      setSlides((s) => {
        // A one-photo pool "advances" to itself - don't re-run the transition.
        if (s.cur?.id === next.photo.id) return s;
        counterRef.current += 1;
        return { prev: s.cur, cur: { n: counterRef.current, id: next.photo.id, url } };
      });
      timer = setTimeout(step, Math.max(5, intervalRef.current) * 1000);
    };
    step();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [settings.order, seed]);

  // Drop the leaving slide once its fade/slide has finished.
  useEffect(() => {
    if (!slides.prev) return;
    const t = setTimeout(() => setSlides((s) => ({ ...s, prev: null })), TRANSITION_MS + 200);
    return () => clearTimeout(t);
  }, [slides.prev]);

  // Light mode keeps a plain cross-fade: zoom and slide move a full-screen
  // image every frame, which is the heaviest thing this screen does.
  const transition = (prefersReducedMotion() || isPerfLow()) && settings.transition !== 'none' ? 'fade' : settings.transition;
  return (
    <>
      {[slides.prev, slides.cur].map((slide, i) =>
        slide ? (
          <SlideView
            key={slide.n}
            slide={slide}
            leaving={i === 0}
            first={slide.n === 1}
            transition={transition}
            fit={settings.fit}
            intervalSec={settings.intervalSec}
          />
        ) : null,
      )}
    </>
  );
}

function SlideView({
  slide,
  leaving,
  first,
  transition,
  fit,
  intervalSec,
}: {
  slide: Slide;
  leaving: boolean;
  first: boolean;
  transition: ScreensaverSettings['transition'];
  fit: ScreensaverSettings['fit'];
  intervalSec: number;
}) {
  const dur = `${TRANSITION_MS}ms`;
  let wrapperAnim: string | undefined;
  if (transition !== 'none') {
    if (transition === 'slide' && !first) wrapperAnim = leaving ? `rhq-ss-slide-out ${dur} ease-in-out both` : `rhq-ss-slide-in ${dur} ease-in-out both`;
    else wrapperAnim = leaving ? `rhq-ss-fade-out ${dur} ease-in-out both` : `rhq-ss-fade-in ${dur} ease-in-out both`;
  }
  // Ken Burns: a slow zoom/drift across the time the slide is up, in one of four
  // directions picked from the photo id (so it's the same for a given photo).
  const kb = transition === 'kenburns' ? `rhq-ss-kb-${hashString(slide.id) % 4} ${intervalSec + 4}s linear both` : undefined;
  const wrapper: CSSProperties = { position: 'absolute', inset: 0, overflow: 'hidden', backgroundColor: '#000', animation: wrapperAnim, willChange: 'opacity, transform' };
  return (
    <div style={wrapper}>
      {fit === 'fit' && !isPerfLow() && (
        // A blurred copy of the photo fills the bars around a "fit" photo. Done
        // as a tiny image scaled up 8x with a small blur - the same look as a
        // big blur radius, at a sliver of the cost on a Raspberry Pi.
        <div style={{ position: 'absolute', left: 0, top: 0, width: '12.5%', height: '12.5%', transformOrigin: '0 0', transform: 'scale(8)' }}>
          <img src={slide.url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover', filter: 'blur(3px) brightness(0.55)' }} />
        </div>
      )}
      <img
        src={slide.url}
        alt=""
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          objectFit: fit === 'fit' ? 'contain' : 'cover',
          objectPosition: 'center 35%', // when cropping, favor the top third - faces beat floors
          animation: kb,
          willChange: kb ? 'transform' : undefined,
        }}
      />
    </div>
  );
}

// Full-screen clock + "at a glance" (today's chores/events) + weather, shown
// after DisplayConfig.screensaverMinutes of no touch/mouse/key activity (see
// the idle-timer effect in Display.tsx). Tapping anywhere dismisses it - the
// tap itself also counts as activity via the same document-level listeners,
// so the idle timer restarts automatically.
//
// What's behind the clock is the display's screensaver settings: plain black
// (the original look), a solid color, a still image, or a photo slideshow.
export default function Screensaver({
  weather,
  onDismiss,
  config,
}: {
  weather: WeatherNow | null;
  onDismiss: () => void;
  config?: ResolvedDisplayConfig | null;
}) {
  const [now, setNow] = useState(new Date());
  const [summary, setSummary] = useState<DisplayTodaySummary | null>(null);
  const [photosShowing, setPhotosShowing] = useState(false);
  const settings = config?.screensaver ?? FALLBACK;
  const seed = settings.seed || config?.id || 'roost';

  useEffect(() => {
    // Only hours and minutes are shown, so tick once a minute (just after it
    // rolls over). A 1s tick re-rendered the whole screen 60x as often for no
    // visible change.
    let id: number;
    const schedule = () => {
      id = window.setTimeout(() => {
        setNow(new Date());
        schedule();
      }, 60_000 - (Date.now() % 60_000) + 50);
    };
    schedule();
    return () => window.clearTimeout(id);
  }, []);

  // Refetches only while this component is mounted (i.e. only while the
  // screensaver is actually showing) - no point polling chores/events in the
  // background when nobody's looking at this view.
  useEffect(() => {
    let stopped = false;
    const load = () => {
      dget<DisplayTodaySummary>('/display/today')
        .then((s) => !stopped && setSummary(s))
        .catch(() => undefined);
    };
    load();
    const id = setInterval(load, REFRESH_MS);
    return () => {
      stopped = true;
      clearInterval(id);
    };
  }, []);

  const chores = summary?.chores ?? [];
  const events = summary?.events ?? [];

  const bg = settings.background;
  const bgImage = bg.type === 'image' && bg.imageId ? displayPhotoUrl(bg.imageId) : null;
  const bgColor = bg.type === 'color' ? bg.color : '#000';
  const photoMode = settings.mode === 'photos';
  // Anything image-like behind the text gets the dim layer so the clock stays legible.
  const imageBehind = photosShowing || !!bgImage;
  const photoText = imageBehind; // lighter secondary text + a soft shadow over a photo
  // The app theme restyles text-slate-* classes ahead of inline colors, so when a photo is
  // behind the text those classes are dropped and the inline light colors below apply.
  const tone = (c: string) => (photoText ? '' : c);
  const sub: CSSProperties = photoText ? { color: 'rgba(255,255,255,0.85)' } : {};
  const subMuted: CSSProperties = photoText ? { color: 'rgba(255,255,255,0.7)' } : {};
  const shadow: CSSProperties = imageBehind ? { textShadow: '0 1px 8px rgba(0,0,0,0.7), 0 0 2px rgba(0,0,0,0.5)' } : {};

  const centered = settings.position === 'center';
  const corner = settings.position;
  // Drift direction: toward the middle of the screen from whichever corner, so
  // the slow burn-in-protecting wander never pushes the block off an edge.
  const dx = centered ? '3vw' : corner.endsWith('left') ? '1.5vw' : '-1.5vw';
  const dy = centered ? '2vh' : corner.startsWith('top') ? '1vh' : '-1vh';

  const clockBlock = (compact: boolean) => (
    <div className={`flex flex-col gap-3 ${compact ? 'items-start' : 'items-center md:items-start'}`}>
      {settings.showClock && (
        <>
          {!compact && !photoMode && <Logo size={40} />}
          <div className={`${compact ? 'text-6xl' : 'text-7xl'} font-bold tabular-nums`} style={shadow}>
            {now.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', hour12: true })}
          </div>
        </>
      )}
      {(settings.showClock || (settings.showWeather && weather)) && (
        <div className={`flex items-center gap-3 text-lg ${tone('text-slate-400')}`} style={{ ...sub, ...shadow }}>
          {settings.showClock && <span>{now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}</span>}
          {settings.showWeather && weather && (
            <span title={weather.label}>
              {weather.icon} {weather.tempF}°F
            </span>
          )}
        </div>
      )}
      {!compact && settings.showWeather && weather && weather.forecast.length > 0 && (
        <div className="mt-2 flex gap-3">
          {weather.forecast.slice(0, 7).map((d) => (
            <div key={d.date} className={`flex flex-col items-center gap-0.5 text-xs ${tone('text-slate-400')}`} style={{ ...sub, ...shadow }} title={d.label}>
              <span>{parseLocalDate(d.date).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' })}</span>
              <span className="text-base">{d.icon}</span>
              <span>
                {d.hi}°
                <span className={tone('text-slate-600')} style={subMuted}>
                  /{d.lo}°
                </span>
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  const todayBlock = (compact: boolean) => {
    const rows = [
      ...events.map((e) => ({ key: `e${e.id}`, time: eventTime(e), label: e.title || 'Untitled event', who: '' })),
      ...chores.map((c) => ({ key: `c${c.id}`, time: choreTime(c.dueTime) || 'Today', label: c.title, who: c.assignedTo })),
    ];
    const shown = compact ? rows.slice(0, 6) : rows;
    return (
      <div className={`w-full text-left ${compact ? 'max-w-xs' : 'max-w-sm'}`}>
        <div className={`text-sm font-semibold uppercase tracking-wide ${tone('text-slate-500')}`} style={{ ...subMuted, ...shadow }}>
          Today
        </div>
        <ul className={`mt-2 space-y-1.5 ${compact ? 'text-base' : 'text-lg'}`} style={shadow}>
          {shown.map((r) => (
            <li key={r.key} className="flex items-baseline gap-2">
              <span className={`w-20 shrink-0 text-sm ${tone('text-slate-500')}`} style={subMuted}>
                {r.time}
              </span>
              <span className="truncate">
                {r.label}
                {r.who && (
                  <span className={tone('text-slate-500')} style={subMuted}>
                    {' '}
                    · {r.who}
                  </span>
                )}
              </span>
            </li>
          ))}
          {rows.length === 0 && (
            <li className={tone('text-slate-500')} style={subMuted}>
              Nothing on the books today.
            </li>
          )}
        </ul>
      </div>
    );
  };

  const showAnything = settings.showClock || settings.showToday || (settings.showWeather && !!weather);
  // Light mode skips the burn-in drift (a looping transform on the whole block).
  const driftStyle: CSSProperties = isPerfLow() ? {} : { animation: 'rhq-screensaver-drift 90s ease-in-out infinite', ['--dx' as string]: dx, ['--dy' as string]: dy };
  const cornerPos: CSSProperties = {
    position: 'absolute',
    padding: 'clamp(24px, 5vw, 64px)',
    ...(corner.startsWith('top') ? { top: 0 } : { bottom: 0 }),
    ...(corner.endsWith('left') ? { left: 0 } : { right: 0 }),
  };

  return (
    <div
      // onClick only - NOT onTouchStart. Dismissing on touchstart unmounts this
      // overlay mid-gesture, so the browser's synthetic click that follows
      // touchend re-hit-tests at that screen position and lands on whatever's
      // now underneath (opening a chore/event/whatever was there). Handling
      // only the final click means this overlay is still mounted for the
      // whole tap and fully absorbs it - nothing leaks through.
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onDismiss();
      }}
      className="fixed inset-0 z-[100] cursor-pointer overflow-hidden text-white"
      style={{ backgroundColor: bgColor }}
    >
      {/* Slow drift so the bright clock text isn't pinned to the exact same
          pixels for hours at a stretch - cheap insurance against LCD burn-in,
          imperceptible as motion. The Ken Burns / transition keyframes below
          belong to the photo slideshow. */}
      <style>{`
        @keyframes rhq-screensaver-drift {
          0%, 100% { transform: translate(0, 0); }
          50% { transform: translate(var(--dx, 3vw), var(--dy, 2vh)); }
        }
        @keyframes rhq-ss-fade-in { from { opacity: 0; } to { opacity: 1; } }
        @keyframes rhq-ss-fade-out { from { opacity: 1; } to { opacity: 0; } }
        @keyframes rhq-ss-slide-in { from { transform: translateX(100%); } to { transform: translateX(0); } }
        @keyframes rhq-ss-slide-out { from { transform: translateX(0); } to { transform: translateX(-100%); } }
        @keyframes rhq-ss-kb-0 { from { transform: scale(1) translate(0, 0); } to { transform: scale(1.12) translate(-2%, -1.5%); } }
        @keyframes rhq-ss-kb-1 { from { transform: scale(1.12) translate(2%, 1.5%); } to { transform: scale(1) translate(0, 0); } }
        @keyframes rhq-ss-kb-2 { from { transform: scale(1) translate(0, 0); } to { transform: scale(1.12) translate(2%, -1.5%); } }
        @keyframes rhq-ss-kb-3 { from { transform: scale(1.12) translate(-2%, 1.5%); } to { transform: scale(1) translate(0, 0); } }
      `}</style>

      {bgImage && <img src={bgImage} alt="" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }} />}
      {photoMode && <PhotoLayer settings={settings} seed={seed} onHasPhotos={setPhotosShowing} />}
      {imageBehind && settings.dim > 0 && <div style={{ position: 'absolute', inset: 0, backgroundColor: `rgba(0,0,0,${settings.dim / 100})` }} />}

      {showAnything && centered && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-8 px-8">
          <div
            className="flex w-full max-w-4xl flex-col items-center gap-8 md:flex-row md:items-start md:justify-between"
            style={driftStyle}
          >
            {clockBlock(false)}
            {settings.showToday && todayBlock(false)}
          </div>
          {!photoMode && <div className="text-sm text-slate-600">Tap to wake</div>}
        </div>
      )}
      {showAnything && !centered && (
        <div className="flex max-w-full flex-col gap-6" style={{ ...cornerPos, ...driftStyle }}>
          {clockBlock(true)}
          {settings.showToday && todayBlock(true)}
        </div>
      )}
    </div>
  );
}
