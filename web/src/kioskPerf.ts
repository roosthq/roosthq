import { useSyncExternalStore } from 'react';

// Per-device kiosk performance switches. They are per device (this browser's
// storage, with the kiosk URL as the starting default), not in a display's saved
// settings, on purpose: how fast a screen renders depends on the hardware
// plugged into that link, not on which family layout it shows - two displays on
// the same config can be a Pi and a tablet.
//
//   perf    Light mode. Flat panels with no shadows, no looping motion, and a
//           plainer screensaver (no zoom/slide, no blurred backdrop).
//           Kiosk link default: &perf=low
//   debug   A small live readout in the corner: frame rate, slow frames, long
//           tasks, memory, and whether the GPU is real.
//           Kiosk link default: &debug=1
//
// Both are switched from the kiosk's test panel (owner's wrench button >
// Debugging tab). That choice is remembered on the device and wins over the
// link; the link's value only applies to a device that has never been switched.
// "Reset to link defaults" on that tab forgets the saved choices.
const params = new URLSearchParams(window.location.search);

const PERF_KEY = 'roost.kiosk.perf';
const DEBUG_KEY = 'roost.kiosk.debug';

function readStored(key: string): boolean | null {
  try {
    const v = window.localStorage.getItem(key);
    return v === '1' ? true : v === '0' ? false : null;
  } catch {
    return null;
  }
}

function makeFlag(key: string, fromLink: boolean, onChange?: (on: boolean) => void) {
  let value = readStored(key) ?? fromLink;
  const listeners = new Set<() => void>();
  onChange?.(value);
  return {
    get: () => value,
    set(on: boolean) {
      value = on;
      try {
        window.localStorage.setItem(key, on ? '1' : '0');
      } catch {
        // Private mode / storage blocked: the switch still works until a reload.
      }
      onChange?.(on);
      listeners.forEach((fn) => fn());
    },
    reset() {
      try {
        window.localStorage.removeItem(key);
      } catch {
        // nothing saved to forget
      }
      value = fromLink;
      onChange?.(value);
      listeners.forEach((fn) => fn());
    },
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

const perf = makeFlag(PERF_KEY, params.get('perf') === 'low', (on) => document.documentElement.classList.toggle('perf-low', on));
const debug = makeFlag(DEBUG_KEY, params.get('debug') === '1');

/** Light mode, read at the moment of the call (components that remount per use). */
export const isPerfLow = perf.get;
export const setPerfLow = perf.set;
export const setDebugOverlay = debug.set;

/** Forget both saved choices so the kiosk link's own flags apply again. */
export function resetPerfFlags() {
  perf.reset();
  debug.reset();
}

/** The link's own defaults, shown on the Debugging tab. */
export const linkDefaults = { perfLow: params.get('perf') === 'low', debug: params.get('debug') === '1' };

export function usePerfLow(): boolean {
  return useSyncExternalStore(perf.subscribe, perf.get);
}

export function useDebugOverlay(): boolean {
  return useSyncExternalStore(debug.subscribe, debug.get);
}
