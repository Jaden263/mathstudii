import type { MapData } from './types.ts';

export interface RawMap {
  W: number;
  H: number;
  regions: string[];
  regionParent: string[];
  name: string[];
  lon: number[];
  lat: number[];
  region: number[];
  area: number[];
  pop: number[];
  terrain: number[];
  coast: number[];
  city: number[];
  adj: number[][]; // flattened triples: neighbour, flags, shared border pixels
  rivers: number[][];
}

export const R_EARTH = 6371;

export function greatCircle(m: MapData, a: number, b: number): number {
  const ax = m.vec[a * 3], ay = m.vec[a * 3 + 1], az = m.vec[a * 3 + 2];
  const bx = m.vec[b * 3], by = m.vec[b * 3 + 1], bz = m.vec[b * 3 + 2];
  const d = Math.min(1, Math.max(-1, ax * bx + ay * by + az * bz));
  return Math.acos(d) * R_EARTH;
}

export function lonLatToVec(lon: number, lat: number): [number, number, number] {
  const lo = (lon * Math.PI) / 180, la = (lat * Math.PI) / 180;
  return [Math.cos(la) * Math.cos(lo), Math.sin(la), -Math.cos(la) * Math.sin(lo)];
}

export function parseMap(raw: RawMap): MapData {
  const n = raw.name.length;
  const vec = new Float64Array(n * 3);
  for (let i = 0; i < n; i++) {
    const v = lonLatToVec(raw.lon[i], raw.lat[i]);
    vec[i * 3] = v[0];
    vec[i * 3 + 1] = v[1];
    vec[i * 3 + 2] = v[2];
  }
  const m: MapData = {
    n,
    regions: raw.regions,
    regionParent: raw.regionParent,
    name: raw.name,
    lon: Float64Array.from(raw.lon),
    lat: Float64Array.from(raw.lat),
    vec,
    region: Int32Array.from(raw.region),
    area: Float64Array.from(raw.area),
    pop: Float64Array.from(raw.pop),
    terrain: Uint8Array.from(raw.terrain),
    coast: Uint16Array.from(raw.coast),
    city: Uint8Array.from(raw.city),
    adj: [],
    adjFlag: [],
    adjDist: [],
    rivers: raw.rivers,
  };
  for (let i = 0; i < n; i++) {
    const t = raw.adj[i];
    const a: number[] = [], f: number[] = [], d: number[] = [];
    for (let k = 0; k < t.length; k += 3) {
      // ignore single-pixel corner contacts between big provinces unless they are straits
      if (t[k + 2] < 2 && !(t[k + 1] & 2)) continue;
      a.push(t[k]);
      f.push(t[k + 1]);
    }
    m.adj.push(a);
    m.adjFlag.push(f);
    m.adjDist.push(d);
  }
  // make adjacency symmetric after filtering
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < m.adj[i].length; k++) {
      const j = m.adj[i][k];
      if (!m.adj[j].includes(i)) {
        m.adj[j].push(i);
        m.adjFlag[j].push(m.adjFlag[i][k]);
      }
    }
  }
  for (let i = 0; i < n; i++) m.adjDist[i] = m.adj[i].map((j) => Math.max(40, greatCircle(m, i, j)));
  return m;
}

/** Decodes the run-length province raster into an RG8 texture buffer (id = r + 256 g, 0 = sea). */
export function decodeIdMap(buf: ArrayBuffer, W: number, H: number): Uint8Array {
  const src = new Uint16Array(buf);
  const out = new Uint8Array(W * H * 2);
  let o = 0;
  for (let k = 0; k < src.length; k += 2) {
    const v = src[k], len = src[k + 1];
    const lo = v & 255, hi = v >> 8;
    for (let i = 0; i < len; i++) {
      out[o++] = lo;
      out[o++] = hi;
    }
  }
  return out;
}
