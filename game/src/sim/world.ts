// Builds the 1936 world from the map and the scenario, and holds the relation helpers.
import type { Division, GameState, Item, MapData, Nation, UnitType } from './types.ts';
import { ITEMS, hourOf } from './types.ts';
import { FACTIONS_1936, NAMES_1936, NATIONS, RESOURCES } from './scenario.ts';
import { UNITS } from './rules.ts';
import { lonLatToVec } from './mapdata.ts';

const NAVY: Record<string, number> = { ENG: 64, USA: 52, JAP: 42, FRA: 30, ITA: 26, GER: 10, SOV: 12, SPR: 5, NOR: 2, SWE: 4,
  HOL: 6, ARG: 5, BRA: 4, TUR: 3, GRE: 3, CHL: 3, AST: 3, CAN: 2, POL: 2, YUG: 2, ROM: 1, DEN: 2, FIN: 1, PER: 1, SIA: 2, CHI: 2, RAJ: 2 };
const AIR: Record<string, number> = { GER: 650, SOV: 900, ENG: 520, FRA: 520, ITA: 480, JAP: 460, USA: 420, POL: 160, CZE: 160,
  CHI: 90, ROM: 90, YUG: 70, SPR: 80, SWE: 60, HUN: 40, TUR: 50, BEL: 60, HOL: 50, CAN: 30, AST: 40, RAJ: 30, ARG: 50, BRA: 40 };
const DIVS: Record<string, number> = { USA: 10, ENG: 18, RAJ: 12, CAN: 3, AST: 3, NZL: 1, SAF: 3, EGY: 2, IRQ: 2, GER: 38,
  SOV: 60, FRA: 34, ITA: 30, JAP: 28, CHI: 56, POL: 24, CZE: 16, PRC: 4, MAN: 8, ETH: 10, SPR: 14, TUR: 12 };
const WAR_SUPPORT: Record<string, number> = { GER: 0.35, ITA: 0.45, JAP: 0.45, SOV: 0.4, ENG: 0.15, FRA: 0.15, USA: 0.05,
  ETH: 0.8, CHI: 0.4, PRC: 0.6, POL: 0.3 };

export function ordinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd'], v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

export function nearestProvince(m: MapData, lon: number, lat: number, filter?: (p: number) => boolean): number {
  const [x, y, z] = lonLatToVec(lon, lat);
  let best = -1, bd = -2;
  for (let p = 0; p < m.n; p++) {
    if (filter && !filter(p)) continue;
    const d = m.vec[p * 3] * x + m.vec[p * 3 + 1] * y + m.vec[p * 3 + 2] * z;
    if (d > bd) {
      bd = d;
      best = p;
    }
  }
  return best;
}

export function createWorld(m: MapData, playerTag: string | null): GameState {
  const N = NATIONS.length;
  const tagIndex = new Map(NATIONS.map((d, i) => [d.tag, i]));
  const regionOwner = new Map<string, { nation: number; colony: boolean }>();
  NATIONS.forEach((d, i) => {
    for (const r of d.regions) regionOwner.set(r, { nation: i, colony: false });
    for (const r of d.colonies ?? []) regionOwner.set(r, { nation: i, colony: true });
  });
  const owner = new Array<number>(m.n).fill(-1);
  const colony = new Array<number>(m.n).fill(0);
  for (let p = 0; p < m.n; p++) {
    const r = m.regions[m.region[p]];
    const o = regionOwner.get(r);
    if (o) {
      owner[p] = o.nation;
      colony[p] = o.colony ? 1 : 0;
    }
  }
  // regions the scenario does not list go to the owner of the nearest listed province
  for (let p = 0; p < m.n; p++) {
    if (owner[p] >= 0) continue;
    const q = nearestProvince(m, m.lon[p], m.lat[p], (x) => owner[x] >= 0 && regionOwner.has(m.regions[m.region[x]]));
    owner[p] = owner[q];
    colony[p] = 1;
  }
  const core = owner.map((o, p) => (colony[p] ? -1 : o));

  // 1936 place names
  for (let p = 0; p < m.n; p++) {
    const nm = NAMES_1936[m.name[p]];
    if (nm) m.name[p] = nm;
  }

  // population (millions): scenario totals spread by town population and area
  const ppop = new Array<number>(m.n).fill(0);
  const weight = (p: number) => Math.pow(m.pop[p] + 1, 0.8) + m.area[p] * 1.5;
  const wsum = new Array<number>(N).fill(0);
  for (let p = 0; p < m.n; p++) if (!colony[p]) wsum[owner[p]] += weight(p);
  for (let p = 0; p < m.n; p++) {
    if (colony[p]) ppop[p] = (m.pop[p] * 0.25 + m.area[p] * 6) / 1e6;
    else ppop[p] = (NATIONS[owner[p]].pop * weight(p)) / Math.max(1, wsum[owner[p]]);
  }

  // capitals
  const capital = NATIONS.map((d, i) => {
    let c = nearestProvince(m, d.capital[0], d.capital[1], (p) => owner[p] === i && !colony[p]);
    if (c < 0) c = nearestProvince(m, d.capital[0], d.capital[1], (p) => owner[p] === i);
    if (c >= 0) m.name[c] = d.capital[2];
    return c;
  });

  // victory points
  const vp = new Array<number>(m.n).fill(0);
  for (let p = 0; p < m.n; p++) {
    if (m.city[p] || m.pop[p] > 200000) vp[p] = Math.max(1, Math.min(8, 1 + Math.floor(Math.log2(Math.max(1, m.pop[p]) / 300000))));
  }
  capital.forEach((c, i) => {
    if (c >= 0) vp[c] += NATIONS[i].major ? 15 : 8;
  });

  // factories
  const civ = new Array<number>(m.n).fill(0), mil = new Array<number>(m.n).fill(0);
  NATIONS.forEach((d, i) => {
    const provs: number[] = [];
    for (let p = 0; p < m.n; p++) if (owner[p] === i && !colony[p]) provs.push(p);
    if (!provs.length) return;
    const w = provs.map((p) => Math.pow(m.pop[p] + 50000, 0.85) * (p === capital[i] ? 2 : 1));
    const spread = (total: number, arr: number[]) => {
      const tw = w.reduce((a, b) => a + b, 0);
      const exact = w.map((x) => (total * x) / tw);
      const base = exact.map((x) => Math.min(12, Math.floor(x)));
      let left = total - base.reduce((a, b) => a + b, 0);
      const order = exact.map((x, k) => [x - Math.floor(x), k]).sort((a, b) => b[0] - a[0]);
      for (let k = 0; left > 0 && k < order.length * 3; k++) {
        const j = order[k % order.length][1];
        if (base[j] < 12) {
          base[j]++;
          left--;
        }
      }
      provs.forEach((p, k) => (arr[p] += base[k]));
    };
    spread(d.civ, civ);
    spread(d.mil, mil);
  });

  // infrastructure
  const DEV: Record<string, number> = { GER: 2, ENG: 2, FRA: 2, USA: 2, BEL: 2, HOL: 2, SWI: 2, LUX: 2, DEN: 2, ITA: 1, JAP: 1,
    SOV: 1, CZE: 1, AUS: 1, SWE: 1, NOR: 1, CAN: 1, AST: 1, NZL: 1, POL: 1, HUN: 1, FIN: 1, IRE: 1 };
  const infra = new Array<number>(m.n).fill(1);
  for (let p = 0; p < m.n; p++) {
    let v = 1 + (colony[p] ? 0 : (DEV[NATIONS[owner[p]].tag] ?? 0) + (NATIONS[owner[p]].civ >= 2 ? 1 : 0));
    if (m.city[p]) v += 1;
    const t = m.terrain[p];
    if (t === 3 || t === 4 || t === 5 || t === 7) v -= 1;
    infra[p] = Math.max(1, Math.min(5, v));
  }

  // resources
  const oilRes = new Array<number>(m.n).fill(0), steelRes = new Array<number>(m.n).fill(0);
  for (const r of RESOURCES) {
    const p = nearestProvince(m, r.at[0], r.at[1]);
    if (r.oil) oilRes[p] += r.oil;
    if (r.steel) steelRes[p] += r.steel;
  }
  // small baseline deposits so every large country has some
  for (let p = 0; p < m.n; p++) if (m.terrain[p] === 3 && m.area[p] > 40000 && steelRes[p] === 0 && (p * 7919) % 5 === 0) steelRes[p] = 1;

  const nations: Nation[] = NATIONS.map((d, i) => {
    const isPlayer = playerTag === d.tag;
    const stock: Record<Item, number> = { arms: 0, vehicles: 0, tanks: 0, planes: 0, ships: 0 };
    stock.planes = AIR[d.tag] ?? (d.civ + d.mil) * 8;
    stock.ships = NAVY[d.tag] ?? 0;
    stock.arms = 120 + d.mil * 60;
    stock.vehicles = d.techs?.includes('mot1') ? 40 + d.mil * 10 : 0;
    stock.tanks = d.techs?.includes('arm1') ? 30 + d.mil * 6 : 0;
    const stab = d.ideology === 'democratic' ? 0.7 : d.ideology === 'fascist' ? 0.65 : d.ideology === 'communist' ? 0.6 : 0.55;
    const n: Nation = {
      tag: d.tag, name: d.name, color: d.color, ideology: d.ideology, gov: d.gov, major: !!d.major, capital: capital[i],
      alive: capital[i] >= 0, capitulated: false, overlord: d.overlord ? tagIndex.get(d.overlord)! : -1, faction: -1,
      basePop: d.pop, mpPool: 0, mpUsed: 0, influence: 30, stability: stab, warSupport: WAR_SUPPORT[d.tag] ?? 0.2,
      economyLaw: d.economy ?? 0, draftLaw: d.draft ?? (d.major ? 1 : 0), stock, fuel: 200 + d.mil * 50, lines: [], builds: [],
      training: [], research: [], techs: [...(d.techs ?? [])], directives: [], wargoals: [], guarantees: [], nonAggression: [],
      truceUntil: 0, bombDamage: 0, autoTrade: true, civTotal: 0, milTotal: 0, civFree: 0, oil: 0, steel: 0, oilNeed: 0,
      steelNeed: 0, tradeFactories: 0, airPower: 0, navalPower: 0, surrender: 0, surrenderLimit: 0.6, casualties: 0,
      divCount: 0, ai: !isPlayer, coreCount0: 0, atomReady: 0,
    };
    for (let p = 0; p < m.n; p++) if (core[p] === i) n.coreCount0++;
    return n;
  });

  const s: GameState = {
    version: 1, hour: 0, seed: 1936, player: playerTag ? tagIndex.get(playerTag) ?? -1 : -1, nations,
    factions: [], war: nations.map(() => nations.map(() => -1)), owner, controller: owner.slice(), core, colony, civ, mil,
    infra, fort: new Array<number>(m.n).fill(0), vp, ppop, oilRes, steelRes, refinery: new Array<number>(m.n).fill(0),
    divisions: [], nextDivId: 1, tension: 12, firedEvents: [], pendingEvents: [], log: [], gameOver: null, supplyDay: -1,
    stats: { battlesWon: 0, provincesTaken: 0 },
  };

  // factions
  for (const f of FACTIONS_1936) {
    const idx = s.factions.length;
    s.factions.push({ name: f.name, leader: tagIndex.get(f.leader)!, color: f.color });
    for (const t of [f.leader, ...f.members]) nations[tagIndex.get(t)!].faction = idx;
  }

  // production lines
  nations.forEach((n) => setupDefaultLines(n));

  // armies
  NATIONS.forEach((d, i) => {
    const n = nations[i];
    if (!n.alive) return;
    let count = DIVS[d.tag] ?? Math.round(Math.min(30, 1 + Math.sqrt(d.pop) * 1.8 + d.mil * 1.5));
    if (d.pop < 0.8) count = 1;
    const home: number[] = [];
    for (let p = 0; p < m.n; p++) if (owner[p] === i && !colony[p]) home.push(p);
    const provs = home.length ? home : owner.map((o, p) => (o === i ? p : -1)).filter((p) => p >= 0);
    // border provinces first, then cities
    const score = (p: number) => {
      let foreign = 0;
      for (const q of m.adj[p]) if (owner[q] !== i) foreign++;
      return foreign * 3 + (p === capital[i] ? 4 : 0) + vp[p] * 0.5 + ((p * 2654435761) % 97) / 97;
    };
    provs.sort((a, b) => score(b) - score(a));
    const types: UnitType[] = [];
    const t = n.techs;
    for (let k = 0; k < count; k++) {
      if (t.includes('arm1') && d.major && k % 10 === 3) types.push('arm');
      else if (t.includes('mot1') && d.major && k % 10 === 6) types.push('mot');
      else if (t.includes('mtn') && k % 12 === 5) types.push('mtn');
      else if (!d.major && d.civ + d.mil < 4 && k % 3 === 2) types.push('gar');
      else types.push('inf');
    }
    types.forEach((ty, k) => {
      const p = provs[k % Math.max(1, Math.min(provs.length, Math.max(6, Math.ceil(count * 0.7))))] ?? provs[0];
      const div = spawnDivision(s, i, ty, p);
      if (d.tag === 'CHI' || d.tag === 'ETH' || d.tag === 'PRC') div.str = 0.7;
      n.mpUsed += UNITS[ty].manpower;
    });
  });

  // fortified borders of 1936
  const fortify = (tag: string, against: string[], level: number) => {
    const i = tagIndex.get(tag)!;
    const others = new Set(against.map((t) => tagIndex.get(t)!));
    for (let p = 0; p < m.n; p++) {
      if (owner[p] !== i || colony[p]) continue;
      if (m.adj[p].some((q) => others.has(owner[q]))) s.fort[p] = Math.max(s.fort[p], level);
    }
  };
  fortify('FRA', ['GER', 'ITA'], 4);
  fortify('FRA', ['SWI', 'LUX'], 2);
  fortify('CZE', ['GER', 'AUS', 'HUN'], 3);
  fortify('FIN', ['SOV'], 3);
  fortify('GER', ['FRA'], 1);
  fortify('SOV', ['POL', 'ROM', 'LAT', 'EST'], 1);
  fortify('BEL', ['GER'], 2);
  fortify('GRE', ['BUL'], 2);

  // Italy is at war with Ethiopia since October 1935 and holds the north and the Ogaden
  const ITA = tagIndex.get('ITA')!, ETH = tagIndex.get('ETH')!;
  for (let p = 0; p < m.n; p++) {
    if (owner[p] !== ETH) continue;
    if (m.lat[p] > 12.3 || (m.lon[p] > 42.3 && m.lat[p] < 8.8)) {
      s.controller[p] = ITA;
      for (const d of s.divisions) if (d.prov === p && d.nation === ETH) d.prov = capital[ETH];
    }
  }
  s.war[ITA][ETH] = s.war[ETH][ITA] = -hourOf(1936, 1, 1) - 24 * 80;
  // Italian expeditionary force in East Africa
  const eritrea = owner.map((o, p) => (o === ITA && colony[p] && m.lat[p] > 12 && m.lon[p] < 44 && m.lon[p] > 36 ? p : -1)).filter((p) => p >= 0);
  for (let k = 0; k < 8 && eritrea.length; k++) spawnDivision(s, ITA, k % 4 === 3 ? 'mot' : 'inf', eritrea[k % eritrea.length]);
  const somalia = owner.map((o, p) => (o === ITA && colony[p] && m.lat[p] < 6 && m.lon[p] > 40 ? p : -1)).filter((p) => p >= 0);
  for (let k = 0; k < 3 && somalia.length; k++) spawnDivision(s, ITA, 'inf', somalia[k % somalia.length]);

  // starting manpower pool
  nations.forEach((n, i) => {
    const share = [0.015, 0.03, 0.06, 0.1][n.draftLaw] / 0.01;
    n.mpPool = Math.max(20000, recruitable(s, i) * share - n.mpUsed);
  });
  return s;
}

export function recruitable(s: GameState, i: number): number {
  let pop = 0;
  for (let p = 0; p < s.owner.length; p++) {
    if (s.controller[p] !== i) continue;
    if (s.core[p] === i) pop += s.ppop[p];
    else if (s.owner[p] === i) pop += s.ppop[p] * 0.12;
    else pop += s.ppop[p] * 0.05;
  }
  return pop * 1e6 * 0.01;
}

export function setupDefaultLines(n: Nation) {
  n.lines = [];
  const add = (item: Item) => n.lines.push({ item, factories: 0, eff: 0.3, progress: 0 });
  for (const it of ITEMS) {
    if (it === 'vehicles' && !n.techs.includes('mot1')) continue;
    if (it === 'tanks' && !n.techs.includes('arm1')) continue;
    if (it === 'ships' && n.stock.ships <= 0 && !n.major) continue;
    add(it);
  }
}

const typeCounters = new WeakMap<GameState, Map<string, number>>();
export function spawnDivision(s: GameState, nation: number, type: UnitType, prov: number): Division {
  let c = typeCounters.get(s);
  if (!c) {
    c = new Map();
    for (const d of s.divisions) c.set(d.nation + d.type, (c.get(d.nation + d.type) ?? 0) + 1);
    typeCounters.set(s, c);
  }
  const k = nation + type;
  const num = (c.get(k) ?? 0) + 1;
  c.set(k, num);
  const u = UNITS[type];
  const d: Division = {
    id: s.nextDivId++, nation, type, name: `${ordinal(num)} ${u.short}`, prov, path: [], progress: 0, str: 1,
    org: u.org * 0.8, entrench: 0.3, xp: 0, auto: s.nations[nation]?.ai === false ? 0 : 2, sea: null, combat: false,
    retreating: false, lastBattle: -1e9,
  };
  s.divisions.push(d);
  return d;
}

// ---------- relations

export function root(s: GameState, a: number): number {
  let r = a;
  for (let k = 0; k < 4 && s.nations[r].overlord >= 0; k++) r = s.nations[r].overlord;
  return r;
}

export function bloc(s: GameState, a: number): number {
  const r = root(s, a);
  const f = s.nations[r].faction >= 0 ? s.nations[r].faction : s.nations[a].faction;
  return f >= 0 ? 1000 + f : r;
}

export function isAlly(s: GameState, a: number, b: number): boolean {
  if (a === b) return true;
  if (a < 0 || b < 0) return false;
  return bloc(s, a) === bloc(s, b);
}

export function atWar(s: GameState, a: number, b: number): boolean {
  return a >= 0 && b >= 0 && s.war[a][b] !== -1;
}

export function atWarAny(s: GameState, a: number): boolean {
  const w = s.war[a];
  for (let k = 0; k < w.length; k++) if (w[k] !== -1) return true;
  return false;
}

export function enemiesOf(s: GameState, a: number): number[] {
  const out: number[] = [];
  s.war[a].forEach((v, k) => {
    if (v !== -1) out.push(k);
  });
  return out;
}

export function subjectsOf(s: GameState, a: number): number[] {
  const out: number[] = [];
  s.nations.forEach((n, k) => {
    if (n.alive && n.overlord === a) out.push(k, ...subjectsOf(s, k));
  });
  return out;
}

export function factionMembers(s: GameState, f: number): number[] {
  const out: number[] = [];
  s.nations.forEach((n, k) => {
    if (n.alive && n.faction === f) out.push(k);
  });
  return out;
}

/** Everybody who fights on b's side when b is attacked. */
export function defensiveBloc(s: GameState, b: number): number[] {
  const r = root(s, b);
  const set = new Set<number>([b, r, ...subjectsOf(s, r)]);
  const f = s.nations[r].faction;
  if (f >= 0) for (const k of factionMembers(s, f)) {
    set.add(k);
    for (const x of subjectsOf(s, k)) set.add(x);
  }
  return [...set].filter((k) => s.nations[k].alive);
}

export function canEnter(s: GameState, nation: number, p: number): boolean {
  const c = s.controller[p];
  return c === nation || isAlly(s, nation, c) || atWar(s, nation, c);
}

export function totalDivisionsOf(s: GameState, nation: number): number {
  let k = 0;
  for (const d of s.divisions) if (d.nation === nation) k++;
  return k;
}
