// Entry point: loads the map and imagery, builds the globe and starts the app loop.
import './style.css';
import { decodeIdMap, parseMap } from './sim/mapdata.ts';
import type { RawMap } from './sim/mapdata.ts';
import { Globe } from './render/globe.ts';
import { App } from './ui/app.ts';

const loader = document.getElementById('loader')!;
const msg = document.getElementById('loadmsg')!;
const fill = document.getElementById('loadfill')!;

function progress(text: string, f: number) {
  msg.textContent = text;
  fill.style.width = `${Math.round(f * 100)}%`;
}

async function fetchWithProgress(url: string, onp: (f: number) => void): Promise<ArrayBuffer> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  const total = Number(res.headers.get('content-length') ?? 0);
  if (!res.body || !total) return res.arrayBuffer();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    onp(Math.min(1, got / total));
  }
  const out = new Uint8Array(got);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out.buffer;
}

async function boot() {
  if (!document.createElement('canvas').getContext('webgl2')) {
    progress('This game needs a browser with WebGL 2 (any current phone or desktop browser).', 0);
    return;
  }
  const stored = localStorage.getItem('meridian1936.quality');
  const quality: 'high' | 'low' = stored === 'low' || stored === 'high' ? stored : (navigator.hardwareConcurrency || 8) <= 4 ? 'low' : 'high';
  const base = import.meta.env.BASE_URL;
  progress('Surveying the world…', 0.05);
  const [mapBuf, idBuf] = await Promise.all([
    fetchWithProgress(base + 'data/map.json', (f) => progress('Surveying the world…', 0.05 + f * 0.25)),
    fetchWithProgress(base + 'data/idmap.bin', () => undefined),
  ]);
  const raw = JSON.parse(new TextDecoder().decode(mapBuf)) as RawMap;
  const ids = decodeIdMap(idBuf, raw.W, raw.H);
  const m = parseMap(raw);
  progress('Drawing borders…', 0.35);
  const canvas = document.getElementById('globe') as HTMLCanvasElement;
  const globe = new Globe(canvas, ids, raw.W, raw.H, m.n, quality);
  globe.setRivers(raw.rivers);
  const big = quality === 'high' && globe.renderer.capabilities.maxTextureSize >= 4096;
  progress('Receiving satellite imagery…', 0.45);
  await globe.loadTextures(base + (big ? 'tex/earth-4k.jpg' : 'tex/earth-2k.jpg'), base + 'tex/relief-2k.jpg');
  progress('Ready', 1);
  const app = new App(m, globe, quality);
  (window as unknown as { __app: App }).__app = app;
  app.showStart();
  let last = performance.now();
  const loop = (t: number) => {
    const dt = Math.min(0.1, Math.max(0, (t - last) / 1000));
    last = t;
    app.frame(dt);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  loader.classList.add('done');
  setTimeout(() => loader.remove(), 900);
  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    navigator.serviceWorker.register(base + 'sw.js').catch(() => undefined);
  }
}

boot().catch((e) => {
  console.error(e);
  progress(`Could not start: ${e instanceof Error ? e.message : String(e)}`, 0);
});
