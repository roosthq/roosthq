import { useEffect, useState } from 'react';
import { usePerfLow } from './kioskPerf';
import { currentContext, recordSlow } from './kioskDiag';

// Live readout for tuning a kiosk screen (add &debug=1 to the kiosk URL).
// It exists to answer one question with numbers instead of feel: is this
// hardware too slow, or is it misconfigured? Pointer-events are off so it never
// blocks a tap, and it only runs when the flag is set.

interface Stats {
  fps: number;
  worstMs: number; // slowest single frame in the last 5 seconds
  slowFrames: number; // frames over 50ms in the last 5 seconds (visible stutter)
  longTasks: number; // main-thread blocks over 50ms in the last 10 seconds
  blockedMs: number; // total time those blocks ran
  heapMb: number | null;
}

// WebGL asks the GPU driver which renderer it got. A software renderer here
// means Chromium is painting on the CPU, which is the usual reason a Pi crawls.
function gpuInfo(): { renderer: string; software: boolean } {
  try {
    const canvas = document.createElement('canvas');
    const gl = (canvas.getContext('webgl') || canvas.getContext('experimental-webgl')) as WebGLRenderingContext | null;
    if (!gl) return { renderer: 'no WebGL', software: true };
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : 'unknown';
    return { renderer, software: /swiftshader|llvmpipe|software|softpipe/i.test(renderer) };
  } catch {
    return { renderer: 'unknown', software: false };
  }
}

export default function KioskDebug() {
  const [stats, setStats] = useState<Stats>({ fps: 0, worstMs: 0, slowFrames: 0, longTasks: 0, blockedMs: 0, heapMb: null });
  const [gpu] = useState(gpuInfo);
  const [upMin, setUpMin] = useState(0);
  const perfLow = usePerfLow();

  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    let frames = 0;
    let windowStart = last;
    const frameLog: { t: number; ms: number }[] = []; // frames from the last 5s
    const taskLog: { t: number; ms: number }[] = []; // long tasks from the last 10s

    let observer: PerformanceObserver | null = null;
    try {
      observer = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) taskLog.push({ t: e.startTime, ms: e.duration });
      });
      observer.observe({ entryTypes: ['longtask'] });
    } catch {
      observer = null; // not every browser reports long tasks
    }

    const loop = (now: number) => {
      frames += 1;
      frameLog.push({ t: now, ms: now - last });
      last = now;
      if (now - windowStart >= 1000) {
        const fps = Math.round((frames * 1000) / (now - windowStart));
        frames = 0;
        windowStart = now;
        while (frameLog.length && now - frameLog[0].t > 5000) frameLog.shift();
        while (taskLog.length && now - taskLog[0].t > 10_000) taskLog.shift();
        const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
        const next: Stats = {
          fps,
          worstMs: Math.round(frameLog.reduce((m, f) => Math.max(m, f.ms), 0)),
          slowFrames: frameLog.filter((f) => f.ms > 50).length,
          longTasks: taskLog.length,
          blockedMs: Math.round(taskLog.reduce((s, t) => s + t.ms, 0)),
          heapMb: mem ? Math.round(mem.usedJSHeapSize / 1048576) : null,
        };
        setStats(next);
        // Same 'slow' test the Pi logger script uses; kept for the Debugging tab.
        if (fps < 45 || next.worstMs > 100 || next.slowFrames > 0 || next.longTasks > 0) {
          recordSlow({ fps, worstMs: next.worstMs, slowFrames: next.slowFrames, longTasks: next.longTasks, blockedMs: next.blockedMs, heapMb: next.heapMb, ctx: currentContext() });
        }
        setUpMin(Math.floor(now / 60_000));
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      observer?.disconnect();
    };
  }, []);

  const fpsTone = stats.fps >= 50 ? '#4ade80' : stats.fps >= 30 ? '#fbbf24' : '#f87171';
  const row = (label: string, value: string, color?: string) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
      <span style={{ opacity: 0.65 }}>{label}</span>
      <span style={{ color, fontWeight: 600 }}>{value}</span>
    </div>
  );

  return (
    <div
      aria-hidden
      style={{
        position: 'fixed',
        left: 8,
        bottom: 8,
        zIndex: 99999,
        pointerEvents: 'none',
        minWidth: 190,
        maxWidth: 260,
        padding: '8px 10px',
        borderRadius: 8,
        background: 'rgba(0,0,0,0.78)',
        color: '#fff',
        font: '12px/1.45 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      }}
    >
      {row('FPS', String(stats.fps), fpsTone)}
      {row('Worst frame', `${stats.worstMs} ms`, stats.worstMs > 100 ? '#f87171' : undefined)}
      {row('Slow frames (5s)', String(stats.slowFrames), stats.slowFrames > 3 ? '#fbbf24' : undefined)}
      {row('Long tasks (10s)', `${stats.longTasks} / ${stats.blockedMs} ms`, stats.longTasks > 5 ? '#fbbf24' : undefined)}
      {stats.heapMb !== null && row('JS heap', `${stats.heapMb} MB`)}
      {row('Screen', `${window.innerWidth}x${window.innerHeight} @${window.devicePixelRatio}x`)}
      {row('Light mode', perfLow ? 'on' : 'off')}
      {row('Up', `${upMin} min`)}
      <div style={{ marginTop: 4, color: gpu.software ? '#f87171' : '#4ade80', wordBreak: 'break-word' }}>
        {gpu.software ? 'SOFTWARE RENDERING: ' : 'GPU: '}
        {gpu.renderer}
      </div>
    </div>
  );
}
