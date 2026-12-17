import { useSyncExternalStore } from 'react';

// Per-device kiosk performance switches. They are per device (URL / this
// browser's storage), not in a display's saved settings, on purpose: how fast
// a screen renders depends on the hardware plugged into that link, not on which
// family layout it shows - two displays on the same config can be a Pi and a tablet.
//
//   &perf=low   Light mode (kiosk URL). Flat panels with no shadows, no looping
//               motion, and a plainer screensaver (no zoom/slide, no blurred
//               backdrop).
//   debug       A small live readout in the corner: frame rate, slow frames,
//               long tasks, memory, and whether the GPU is real. Turn it on or
//               off from the kiosk's test panel (Debugging tab); the choice is
//               remembered on this device. A `&debug=1` / `&debug=0` in the
//               kiosk URL still works and sets the remembered choice on load.
const params = new URLSearchParams(window.location.search);

export const perfLow = params.get('perf') === 'low';

if (perfLow) document.documentElement.classList.add('perf-low');

const DEBUG_KEY = 'roost.kiosk.debug';

function readStored(): boolean {
  try {
    return window.localStorage.getItem(DEBUG_KEY) === '1';
  } catch {
    return false;
  }
}

let debugOn = readStored();
const listeners = new Set<() => void>();

export function setDebugOverlay(on: boolean) {
  debugOn = on;
  try {
    window.localStorage.setItem(DEBUG_KEY, on ? '1' : '0');
  } catch {
    // Private mode / storage blocked: the switch still works until a reload.
  }
  listeners.forEach((fn) => fn());
}

// The URL wins once, at load, so an existing `&debug=1` link keeps working and
// `&debug=0` can switch a device back off.
const urlDebug = params.get('debug');
if (urlDebug === '1' || urlDebug === '0') setDebugOverlay(urlDebug === '1');

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useDebugOverlay(): boolean {
  return useSyncExternalStore(subscribe, () => debugOn);
}
