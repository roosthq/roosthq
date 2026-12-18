import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { dget, displayPhotoUrl } from './displayApi';
import type { DisplayTodaySummary, ResolvedDisplayConfig, ScreensaverPeopleGlance, ScreensaverSettings } from './api';
import type { WeatherNow } from './useWeather';
import ScreensaverOverlay, { type OverlayHousehold } from './ScreensaverOverlay';
import { applyPreset } from './screensaverLayout';
import { hashString, nextPhoto, type OrderPhoto, type SortKey } from './screensaverOrder';
import { isPerfLow } from './kioskPerf';

const REFRESH_MS = 5 * 60_000;
const PHOTO_LIST_REFRESH_MS = 60_000;
// Event mode: look for new photos this often, and play a new one soon after it shows up.
const EVENT_REFRESH_MS = 10_000;
const EVENT_MIN_GAP_MS = 6_000;
const TRANSITION_MS = 1200;

// What a display with no saved screensaver settings looks like: the original
// black clock screen. Mirrors server DEFAULT_SCREENSAVER.
// Only used when a display has no resolved config at all; the server always
// sends a complete layout otherwise.
const HIDDEN = { show: false, x: 50, y: 50, anchor: 'c' as const, scale: 100, opts: {} };
const EMPTY_LAYOUT: ScreensaverSettings['layout'] = {
  logo: { ...HIDDEN, show: true },
  clock: { ...HIDDEN, show: true },
  date: { ...HIDDEN, show: true },
  weather: { ...HIDDEN, show: true },
  forecast: { ...HIDDEN, show: true, opts: { days: 5 } },
  today: { ...HIDDEN, show: true, opts: { max: 6 } },
  people: { ...HIDDEN, x: 50, y: 94, anchor: 'b', opts: { balances: true, progress: true, kidsOnly: true } },
  tonight: { ...HIDDEN, x: 70, y: 18 },
  countdowns: { ...HIDDEN, x: 70, y: 80, opts: { max: 2 } },
  announcement: { ...HIDDEN, x: 50, y: 5, anchor: 't' },
};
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
  layout: applyPreset(EMPTY_LAYOUT, 'center'),
  eventMode: false,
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
  const eventRef = useRef(settings.eventMode);
  eventRef.current = settings.eventMode;
  // Event mode: photos that showed up since the last look, oldest first, and
  // the slideshow loop's "go now" hook.
  const knownRef = useRef<Set<string> | null>(null);
  const queueRef = useRef<string[]>([]);
  const kickRef = useRef<(() => void) | null>(null);
  const lastShownRef = useRef(0);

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
          // The very first list is "what was already here"; only photos that
          // arrive after it count as new.
          const known = knownRef.current;
          if (known && eventRef.current) {
            const fresh = r.photos.filter((ph) => !known.has(ph.id)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
            if (fresh.length) {
              queueRef.current.push(...fresh.map((ph) => ph.id));
              kickRef.current?.();
            }
          }
          knownRef.current = new Set(r.photos.map((ph) => ph.id));
        })
        .catch(() => undefined); // keep whatever list we already have
    };
    load();
    const id = setInterval(load, settings.eventMode ? EVENT_REFRESH_MS : PHOTO_LIST_REFRESH_MS);
    return () => {
      stopped = true;
      clearInterval(id);
    };
  }, [settings.eventMode]);

  const hasPhotos = !!photos && photos.length > 0;
  useEffect(() => {
    onHasPhotos(hasPhotos && !!slides.cur);
  }, [hasPhotos, !!slides.cur]); // eslint-disable-line react-hooks/exhaustive-deps

  // The slideshow loop. Restarts (cursor and all) only when the order or seed
  // changes; interval changes are picked up from the ref on the next tick.
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let busy = false; // a photo is loading: a kick must not start a second step
    cursorRef.current = null;
    const step = async () => {
      const list = photosRef.current;
      if (!list || list.length === 0) {
        timer = setTimeout(step, 2000); // nothing to show yet - check again shortly
        return;
      }
      // A photo that arrived while event mode is on plays before the normal
      // order resumes. It does not move the cursor, so the rest of the show
      // carries on exactly where it was.
      let photo: PhotoInfo | undefined;
      let fromQueue = false;
      while (eventRef.current && queueRef.current.length) {
        const id = queueRef.current.shift()!;
        photo = list.find((ph) => ph.id === id);
        if (photo) {
          fromQueue = true;
          break;
        }
      }
      if (!photo) {
        const next = nextPhoto(list, settings.order, seed, cursorRef.current);
        if (!next) {
          timer = setTimeout(step, 2000);
          return;
        }
        // Advance the cursor before loading: a photo that fails to load is
        // skipped instead of retried forever.
        cursorRef.current = next.key;
        photo = next.photo;
      }
      const url = displayPhotoUrl(photo.id);
      busy = true;
      try {
        await preload(url);
      } catch {
        busy = false;
        if (!stopped) timer = setTimeout(step, 500);
        return;
      }
      busy = false;
      if (stopped) return;
      const shown = photo;
      setSlides((s) => {
        // A one-photo pool "advances" to itself - don't re-run the transition.
        if (s.cur?.id === shown.id) return s;
        counterRef.current += 1;
        return { prev: s.cur, cur: { n: counterRef.current, id: shown.id, url } };
      });
      lastShownRef.current = Date.now();
      // A queued photo shortens the wait for the next one so a burst of new
      // photos plays through quickly, not one per interval.
      const waitMs = fromQueue && queueRef.current.length ? EVENT_MIN_GAP_MS : Math.max(5, intervalRef.current) * 1000;
      timer = setTimeout(step, waitMs);
    };
    // "A new photo just arrived": show it soon, but not on top of the slide
    // that just appeared.
    kickRef.current = () => {
      if (busy) return;
      clearTimeout(timer);
      const since = Date.now() - lastShownRef.current;
      timer = setTimeout(step, Math.max(0, EVENT_MIN_GAP_MS - since));
    };
    step();
    return () => {
      stopped = true;
      kickRef.current = null;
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
      {fit === 'fit' && (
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

// The idle screen: a background (plain black, a color, a still image or a photo
// slideshow) with the display's overlay widgets on top - clock, date, weather,
// today's list, who has done what, and so on - placed by the display's saved
// layout. It shows after DisplayConfig.screensaverMinutes of no touch/mouse/key
// activity (see the idle-timer effect in Display.tsx). Tapping anywhere
// dismisses it - the tap itself also counts as activity via the same
// document-level listeners, so the idle timer restarts automatically.
export default function Screensaver({
  weather,
  onDismiss,
  config,
  household,
  tokenIcon,
}: {
  weather: WeatherNow | null;
  onDismiss: () => void;
  config?: ResolvedDisplayConfig | null;
  household?: OverlayHousehold | null;
  tokenIcon?: string;
}) {
  const [now, setNow] = useState(new Date());
  const [summary, setSummary] = useState<DisplayTodaySummary | null>(null);
  const [people, setPeople] = useState<ScreensaverPeopleGlance | null>(null);
  const [photosShowing, setPhotosShowing] = useState(false);
  const settings = config?.screensaver ?? FALLBACK;
  const seed = settings.seed || config?.id || 'roost';
  const layout = settings.layout;
  const wantPeople = layout.people.show;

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
  // background when nobody's looking at this view. The people feed is only
  // asked for while that widget is switched on.
  useEffect(() => {
    let stopped = false;
    const load = () => {
      dget<DisplayTodaySummary>('/display/today')
        .then((s) => !stopped && setSummary(s))
        .catch(() => undefined);
      if (wantPeople) {
        dget<ScreensaverPeopleGlance>('/display/people-glance')
          .then((g) => !stopped && setPeople(g))
          .catch(() => undefined);
      }
    };
    load();
    const id = setInterval(load, REFRESH_MS);
    return () => {
      stopped = true;
      clearInterval(id);
    };
  }, [wantPeople]);

  // A widget about something this display doesn't show (dinner, countdowns,
  // announcements) stays blank here too, same as on the main kiosk screen.
  const feat = (f: string) => !config || config.enabledFeatures.includes(f);
  const shownHousehold: OverlayHousehold | null = household
    ? {
        today: household.today,
        meals: feat('meals') ? household.meals : [],
        countdowns: feat('countdowns') ? household.countdowns : [],
        announcements: feat('announcements') ? household.announcements : [],
      }
    : null;

  const bg = settings.background;
  const bgImage = bg.type === 'image' && bg.imageId ? displayPhotoUrl(bg.imageId) : null;
  const bgColor = bg.type === 'color' ? bg.color : '#000';
  const photoMode = settings.mode === 'photos';
  // Anything image-like behind the text gets the dim layer so the clock stays legible.
  const imageBehind = photosShowing || !!bgImage;

  // Burn-in protection: the whole overlay wanders a little on a long loop.
  // Light mode skips it (a looping transform on a full-screen layer).
  const driftStyle: CSSProperties = isPerfLow()
    ? {}
    : { animation: 'rhq-screensaver-drift 90s ease-in-out infinite', ['--dx' as string]: '1.2vw', ['--dy' as string]: '0.8vh' };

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

      <ScreensaverOverlay
        layout={layout}
        drift={driftStyle}
        data={{
          now,
          weather,
          today: summary,
          people,
          household: shownHousehold,
          tokenIcon: tokenIcon ?? 'coins',
        }}
      />
    </div>
  );
}
