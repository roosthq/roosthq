// Per-device kiosk performance switches, read from the kiosk URL. They live in
// the URL (not in a display's saved settings) on purpose: how fast a screen
// renders depends on the hardware plugged into that link, not on which family
// layout it shows - two displays on the same config can be a Pi and a tablet.
//
//   &perf=low   Light mode. Flat panels with no shadows, no looping motion,
//               and a plainer screensaver (no zoom/slide, no blurred backdrop).
//   &debug=1    Draws a small live readout in the corner: frame rate, slow
//               frames, long tasks, memory, and whether the GPU is real.
const params = new URLSearchParams(window.location.search);

export const perfLow = params.get('perf') === 'low';
export const debugOverlay = params.get('debug') === '1';

if (perfLow) document.documentElement.classList.add('perf-low');
