// Computer opponents. The same front logic also drives the player's divisions set to "Hold" or "Attack".
import type { Division, Item, UnitType } from './types.ts';
import { DAY } from './types.ts';
import type { Game } from './sim.ts';
import { DIRECTIVES, ECONOMY_LAWS, DRAFT_LAWS, TECH_BY_ID, TERRAIN_MOD, UNITS, BUILDS } from './rules.ts';
import { atWar, atWarAny, enemiesOf, isAlly } from './world.ts';
import { greatCircle } from './mapdata.ts';

const RESEARCH_ORDER = ['ind1', 'con1', 'inf1', 'art1', 'mot1', 'air1', 'arm1', 'synth', 'ind2', 'at1', 'DOC', 'con2', 'lab',
  'inf2', 'arm2', 'radar0', 'air2', 'logi', 'radar', 'nav1', 'sub', 'mot2', 'art2', 'amph', 'comp', 'cas', 'ind3', 'at2', 'arm3',
  'inf3', 'bomb1', 'nav2', 'art3', 'air3', 'doc_comb', 'atom1', 'atom2', 'arm4', 'mtn'];

function doctrineFor(ideology: string): string {
  return ideology === 'fascist' ? 'doc_mobile' : ideology === 'communist' ? 'doc_mass' : 'doc_def';
}

export function aiDaily(g: Game, i: number) {
  const s = g.s;
  const n = s.nations[i];
  const war = atWarAny(s, i);
  const day = Math.floor(s.hour / DAY);

  aiResearch(g, i);

  // production lines, rebalanced monthly or when factories change
  const assigned = n.lines.reduce((a, l) => a + l.factories, 0);
  if (assigned !== n.milTotal || (day + i) % 30 === 0) balanceLines(g, i);

  aiConstruction(g, i);

  // armies
  const target = Math.round((12 + n.milTotal * 1.1 + n.civTotal * 0.25) * (war ? 1.25 : 1) * (n.major ? 1 : 0.8));
  const have = n.divCount + n.training.length;
  if (have < target) {
    for (let k = 0; k < 3; k++) {
      const type = pickUnit(g, i);
      if (!type || g.canTrain(i, type)) break;
      const p = trainingSpot(g, i);
      g.train(i, type, p);
    }
  }

  // laws
  if (n.influence >= 140) {
    const wantEco = war ? 3 : s.tension > 25 || n.ideology !== 'democratic' ? 2 : 1;
    if (n.economyLaw < wantEco && n.economyLaw < 3 && (n.warSupport >= ECONOMY_LAWS[n.economyLaw + 1].ws || (war && n.economyLaw < 2))) {
      g.setLaw(i, 'economy', n.economyLaw + 1);
    } else {
      const lowMp = n.mpPool < UNITS.inf.manpower * 8;
      if ((war || lowMp || s.tension > 40) && n.draftLaw < 3 &&
        (n.warSupport >= DRAFT_LAWS[n.draftLaw + 1].ws || (war && n.draftLaw < 2))) g.setLaw(i, 'draft', n.draftLaw + 1);
    }
  }

  // national programs
  if (n.influence > 230) {
    const choice = war
      ? (n.warSupport < 0.4 ? 'propaganda' : n.stability < 0.4 ? 'unity' : n.mpPool < 40000 ? 'reserves' : 'rearm')
      : ['plan', 'rearm', 'grants', 'rail'][(day + i) % 4];
    const def = DIRECTIVES.find((d) => d.id === choice)!;
    if (!def.days || !n.directives.some((d) => d.id === choice)) g.useDirective(i, choice);
  }

  // diplomacy: democratic majors guarantee minors threatened by others
  if (n.major && n.ideology === 'democratic' && s.tension > 30) {
    for (let x = 0; x < s.nations.length; x++) {
      const X = s.nations[x];
      if (!X.alive || !X.major || X.ideology === 'democratic') continue;
      for (const w of X.wargoals) {
        const t = s.nations[w.target];
        if (t.major || !t.alive || n.guarantees.includes(w.target) || isAlly(s, i, x)) continue;
        if (greatCircle(g.m, n.capital, t.capital) > 2500) continue;
        n.guarantees.push(w.target);
        g.log(`${n.name} guarantees the independence of ${t.name}.`, 'info', [i, w.target]);
      }
    }
  }
}

/** Fills free research slots in a sensible order. Also used for the player's ministers. */
export function aiResearch(g: Game, i: number) {
  const n = g.s.nations[i];
  const slots = (n.major ? 3 : 2) + g.f(i, 'slots');
  for (const t0 of RESEARCH_ORDER) {
    if (n.research.length >= slots) break;
    const t = t0 === 'DOC' ? doctrineFor(n.ideology) : t0;
    if (!n.major && ['atom1', 'atom2', 'nav2', 'bomb1', 'air3', 'arm4'].includes(t)) continue;
    if (g.canResearch(i, t)) g.startResearch(i, t);
  }
}

/** Keeps the construction queue busy. */
export function aiConstruction(g: Game, i: number) {
  const n = g.s.nations[i];
  if (n.builds.length < Math.max(2, Math.ceil(n.civFree / 10) + 1)) planBuild(g, i);
}

export function balanceLines(g: Game, i: number) {
  const n = g.s.nations[i];
  const naval = ['ENG', 'USA', 'JAP', 'ITA', 'FRA'].includes(n.tag);
  const w: Partial<Record<Item, number>> = {
    arms: 0.5, vehicles: n.techs.includes('mot1') ? 0.1 : 0, tanks: n.techs.includes('arm1') && n.major ? (n.tag === 'GER' ? 0.2 : 0.12) : 0,
    planes: n.major ? 0.18 : 0.08, ships: naval ? 0.14 : n.major ? 0.03 : 0,
  };
  // keep arms flowing when stocks run low
  if (n.stock.arms < 300) w.arms = (w.arms ?? 0) + 0.3;
  if (n.stock.arms > 80 * Math.max(10, n.divCount)) w.arms = 0.15;
  if (n.stock.planes > 40 * Math.max(10, n.divCount)) w.planes = 0.05;
  let total = 0;
  for (const l of n.lines) total += w[l.item] ?? 0;
  let left = n.milTotal;
  const lines = [...n.lines].sort((a, b) => (w[b.item] ?? 0) - (w[a.item] ?? 0));
  for (const l of lines) {
    const share = total > 0 ? (w[l.item] ?? 0) / total : 0;
    const f = Math.min(left, Math.round(n.milTotal * share));
    l.factories = f;
    left -= f;
  }
  if (left > 0 && lines.length) lines[0].factories += left;
}

function planBuild(g: Game, i: number) {
  const s = g.s, m = g.m;
  const n = s.nations[i];
  const war = atWarAny(s, i);
  const year = 1936 + s.hour / (DAY * 365);
  let type: 'civ' | 'mil' | 'infra' | 'fort' | 'refinery' = 'civ';
  if (n.techs.includes('synth') && n.oil < n.oilNeed && n.builds.every((b) => b.type !== 'refinery')) type = 'refinery';
  else if (war || year > 1938.5) type = n.civTotal > n.milTotal * 0.7 ? 'mil' : 'civ';
  else type = n.civTotal < n.milTotal * 2 + 6 ? 'civ' : 'mil';
  if (war && n.ideology === 'democratic' && (s.hour / DAY) % 7 < 1) type = 'fort';
  const cands: number[] = [];
  for (let p = 0; p < m.n; p++) if (s.owner[p] === i && s.controller[p] === i && !g.canBuild(i, type, p)) cands.push(p);
  if (!cands.length) {
    type = 'infra';
    for (let p = 0; p < m.n; p++) if (s.owner[p] === i && s.controller[p] === i && !g.canBuild(i, type, p) && (s.civ[p] + s.mil[p] > 0 || s.vp[p] > 1)) cands.push(p);
  }
  if (!cands.length) return;
  const sup = g.supply.get(i);
  const score = (p: number) => {
    let v = s.vp[p] * 2 + s.civ[p] + s.mil[p] + (s.core[p] === i ? 6 : 0) + s.infra[p];
    if (type === 'fort') {
      let front = 0;
      for (const q of m.adj[p]) if (atWar(s, i, s.controller[q])) front++;
      v = front * 10 + s.vp[p];
    }
    // build away from the front
    let danger = 0;
    for (const q of m.adj[p]) if (atWar(s, i, s.controller[q])) danger++;
    if (type !== 'fort') v -= danger * 8;
    return v + (sup ? sup[p] : 0);
  };
  cands.sort((a, b) => score(b) - score(a));
  g.queueBuild(i, type, cands[0]);
}

function pickUnit(g: Game, i: number): UnitType | null {
  const n = g.s.nations[i];
  const k = n.divCount + n.training.length;
  const order: UnitType[] = [];
  const armorShare = n.tag === 'GER' ? 4 : n.major ? 6 : 0;
  if (armorShare && k % armorShare === 1 && n.techs.includes('arm1') && n.stock.tanks >= UNITS.arm.cost.tanks!) order.push('arm');
  if (n.major && k % 5 === 2 && n.techs.includes('mot1') && n.stock.vehicles >= UNITS.mot.cost.vehicles!) order.push('mot');
  if (n.techs.includes('mtn') && k % 9 === 4) order.push('mtn');
  order.push('inf');
  if (!n.major) order.push('gar');
  for (const t of order) if (!g.canTrain(i, t)) return t;
  return null;
}

function trainingSpot(g: Game, i: number): number {
  const s = g.s;
  const n = s.nations[i];
  // the biggest home city behind the lines
  let best = n.capital, bv = -1;
  for (let p = 0; p < g.m.n; p++) {
    if (s.owner[p] !== i || s.controller[p] !== i || s.core[p] !== i) continue;
    let danger = 0;
    for (const q of g.m.adj[p]) if (atWar(s, i, s.controller[q])) danger++;
    const v = s.vp[p] - danger * 20;
    if (v > bv) {
      bv = v;
      best = p;
    }
  }
  return best;
}

// ---------------- military

export function aiMilitary(g: Game, i: number) {
  const s = g.s, m = g.m;
  const n = s.nations[i];
  const units = s.divisions.filter((d) => d.nation === i && d.auto > 0 && !d.sea);
  if (!units.length) return;
  const enemies = enemiesOf(s, i);
  if (!enemies.length) {
    if ((s.hour / 12 + i) % 20 < 1) peacetimeDeploy(g, i, units);
    return;
  }
  const friendly = (p: number) => s.controller[p] === i || isAlly(s, i, s.controller[p]);
  const hostile = (p: number) => atWar(s, i, s.controller[p]);

  // front provinces and their threat
  const front: number[] = [];
  const threat = new Map<number, number>();
  for (let p = 0; p < m.n; p++) {
    if (!friendly(p)) continue;
    let t = 0, touches = false;
    for (const q of m.adj[p]) {
      if (!hostile(q)) continue;
      touches = true;
      for (const d of g.provDivs[q]) if (atWar(s, i, d.nation)) t += d.str * (d.type === 'arm' ? 2 : 1);
    }
    if (!touches) continue;
    // fronts held mostly by allies matter less to us unless they are ours
    const mine = s.controller[p] === i;
    t = (t + 0.6) * (mine ? 1 : 0.6) * (1 + s.vp[p] * 0.08) * (p === n.capital ? 2 : 1);
    front.push(p);
    threat.set(p, t);
  }

  // coasts and the capital need garrisons against landings
  let enemyNavy0 = 0;
  for (const e of enemies) enemyNavy0 += s.nations[e].navalPower;
  const seaThreat = enemyNavy0 / (enemyNavy0 + n.navalPower + 1);
  if (seaThreat > 0.3) {
    for (let p = 0; p < m.n; p++) {
      if (threat.has(p) || s.controller[p] !== i || !m.coast[p] || s.vp[p] < 3 || s.owner[p] !== i) continue;
      front.push(p);
      threat.set(p, (0.25 + s.vp[p] * 0.05) * seaThreat * (p === n.capital ? 3 : 1));
    }
  }
  if (n.capital >= 0 && s.controller[n.capital] === i && !threat.has(n.capital)) {
    front.push(n.capital);
    threat.set(n.capital, 1.2);
  }

  // distances over friendly land from the front (multi-source)
  const dist = new Float32Array(m.n).fill(1e9);
  const queue: number[] = [];
  for (const p of front) {
    dist[p] = 0;
    queue.push(p);
  }
  // simple label-correcting BFS with real distances (graph is small)
  for (let qi = 0; qi < queue.length; qi++) {
    const p = queue[qi];
    const adj = m.adj[p];
    for (let k = 0; k < adj.length; k++) {
      const q = adj[k];
      if (!friendly(q)) continue;
      const c = dist[p] + m.adjDist[p][k];
      if (c < dist[q] - 1) {
        dist[q] = c;
        queue.push(q);
      }
    }
  }

  // connected pieces of friendly land: units only redeploy within their own piece
  const comp = new Int32Array(m.n).fill(-1);
  let nc = 0;
  for (let p0 = 0; p0 < m.n; p0++) {
    if (comp[p0] >= 0 || !friendly(p0)) continue;
    const st = [p0];
    comp[p0] = nc;
    while (st.length) {
      const p = st.pop()!;
      for (const q of m.adj[p]) if (comp[q] < 0 && friendly(q)) {
        comp[q] = nc;
        st.push(q);
      }
    }
    nc++;
  }

  // which units are free to be placed
  const reachable = units.filter((d) => dist[d.prov] < 1e9);
  const stranded = units.filter((d) => dist[d.prov] >= 1e9 && !d.combat);
  const totalThreat = front.reduce((a, p) => a + (threat.get(p) ?? 0), 0) || 1;
  const want = new Map<number, number>();
  for (const p of front) want.set(p, (reachable.length * (threat.get(p) ?? 0)) / totalThreat);
  const have = new Map<number, number>();
  const target = (d: Division) => (d.path.length ? d.path[d.path.length - 1] : d.prov);
  for (const d of reachable) {
    const t = target(d);
    if (want.has(t)) have.set(t, (have.get(t) ?? 0) + 1);
  }
  // move units that are not at (or heading to) a front, or whose front is over-manned
  const movers = reachable.filter((d) => {
    if (d.combat) return false;
    const t = target(d);
    if (!want.has(t)) return true;
    const over = (have.get(t) ?? 0) - (want.get(t) ?? 0);
    return over > 1.5 && d.prov === t && (s.hour / 12 + d.id) % 4 < 1;
  });
  for (const d of movers) {
    let best = -1, bv = -1e9;
    for (const p of front) {
      if (comp[p] !== comp[d.prov]) continue;
      const need = (want.get(p) ?? 0) - (have.get(p) ?? 0);
      const km = greatCircle(m, d.prov, p);
      const v = need * 3 - km / 400;
      if (v > bv) {
        bv = v;
        best = p;
      }
    }
    if (best < 0) continue;
    const old = target(d);
    if (old === best) continue;
    const path = g.findPath(d, best, true);
    if (!path) continue;
    d.path = path;
    d.progress = 0;
    if (want.has(old)) have.set(old, (have.get(old) ?? 1) - 1);
    have.set(best, (have.get(best) ?? 0) + 1);
  }

  // attacks: every enemy province next to a front is weighed against all units that can reach it in one step
  const avail = new Map<number, Division[]>();
  for (const p of front) {
    const ok = g.provDivs[p].filter((d) => d.nation === i && d.auto === 2 && !d.path.length && d.org > g.maxOrg(d) * 0.6 && d.str > 0.45);
    if (ok.length) avail.set(p, ok);
  }
  const targets = new Set<number>();
  for (const p of avail.keys()) for (const q of m.adj[p]) if (hostile(q)) targets.add(q);
  const used = new Set<Division>();
  const evaluated = [...targets].map((q) => {
    const def = g.provDivs[q].filter((d) => atWar(s, i, d.nation));
    const t = TERRAIN_MOD[m.terrain[q]];
    let D = 0;
    for (const d of def) D += g.defenseOf(d) * 0.6 * d.str * (0.4 + 0.6 * d.org / g.maxOrg(d)) * t.def * (1 + 0.12 * s.fort[q]) * (1 + d.entrench * 0.25);
    const avgH = def.length ? def.reduce((a, d) => a + UNITS[d.type].hardness, 0) / def.length : 0;
    return { q, D, avgH, empty: def.length === 0, value: 1 + s.vp[q] * 0.15 + (q === s.nations[s.controller[q]].capital ? 2 : 0) };
  }).sort((x, y) => y.value - x.value || x.D - y.D);
  for (const tgt of evaluated) {
    const { q } = tgt;
    const t = TERRAIN_MOD[m.terrain[q]];
    const sources: { p: number; units: Division[]; keep: number }[] = [];
    let A = 0;
    for (const p of m.adj[q]) {
      const list = avail.get(p)?.filter((d) => !used.has(d));
      if (!list?.length) continue;
      // keep a division back where other enemy troops are adjacent
      const exposed = m.adj[p].some((x) => x !== q && hostile(x) && g.provDivs[x].some((d) => atWar(s, i, d.nation)));
      const keep = exposed && list.length > 1 ? 1 : exposed ? 1 : 0;
      const k = m.adj[p].indexOf(q);
      const river = m.adjFlag[p][k] & 1 ? 0.7 : m.adjFlag[p][k] & 2 ? 0.55 : 1;
      const go = list.slice(keep);
      for (const d of go) A += g.attackOf(d, tgt.avgH) * d.str * t.atk * river;
      if (go.length) sources.push({ p, units: go, keep });
    }
    if (!sources.length) continue;
    if (tgt.empty) {
      // one fast unit walks in
      const all = sources.flatMap((x) => x.units).sort((a, b) => UNITS[b.type].speed - UNITS[a.type].speed);
      const d = all[0];
      d.path = [q];
      d.progress = 0;
      used.add(d);
      continue;
    }
    const ratio = A / Math.max(1, tgt.D);
    if (ratio < 1.1) continue;
    for (const src of sources) for (const d of src.units) {
      d.path = [q];
      d.progress = 0;
      used.add(d);
    }
  }

  // stranded units: ship them to a front or land on an enemy coast
  let enemyNavy = 0;
  for (const e of enemies) enemyNavy += s.nations[e].navalPower;
  const naval = n.navalPower / (n.navalPower + enemyNavy + 1);
  if (stranded.length && n.navalPower > 0 && naval > 0.35) {
    let shipped = 0;
    const coastFront = front.filter((p) => m.coast[p] > 0 && s.controller[p] === i);
    const allyCoastFront = coastFront.length ? coastFront : front.filter((p) => m.coast[p] > 0);
    for (const d of stranded) {
      if (shipped >= 2) break;
      if (d.path.length) continue;
      let dest = -1;
      if (allyCoastFront.length) {
        dest = allyCoastFront.reduce((b, p) => ((threat.get(p) ?? 0) > (threat.get(b) ?? 0) ? p : b), allyCoastFront[0]);
      } else {
        // invade the weakest enemy coast within reach
        let bv = 1e9;
        for (let q = 0; q < m.n; q++) {
          if (!hostile(q) || !m.coast[q]) continue;
          const km = greatCircle(m, d.prov, q);
          if (km > 3000 || naval < 0.55) continue;
          const def = g.provDivs[q].filter((x) => atWar(s, i, x.nation)).length;
          const v = def * 2000 + km - s.vp[q] * 150;
          if (v < bv) {
            bv = v;
            dest = q;
          }
        }
      }
      if (dest >= 0 && g.seaMove(d, dest)) shipped++;
    }
  }
}

function peacetimeDeploy(g: Game, i: number, units: Division[]) {
  const s = g.s, m = g.m;
  const n = s.nations[i];
  // border provinces facing other nations, weighted by their armies and our war plans
  const border: number[] = [];
  const weight = new Map<number, number>();
  const strength = new Map<number, number>();
  for (const d of s.divisions) strength.set(d.nation, (strength.get(d.nation) ?? 0) + 1);
  for (let p = 0; p < m.n; p++) {
    if (s.controller[p] !== i) continue;
    let w = 0;
    for (const q of m.adj[p]) {
      const o = s.controller[q];
      if (o === i || isAlly(s, i, o)) continue;
      const theirs = strength.get(o) ?? 0;
      const goal = n.wargoals.some((x) => x.target === o) || s.nations[o].wargoals.some((x) => x.target === i);
      w += Math.sqrt(theirs + 1) * (goal ? 4 : 1);
    }
    if (w > 0) {
      border.push(p);
      weight.set(p, w);
    }
  }
  if (!border.length) {
    // islands and isolated nations keep their army near the capital and cities
    for (const d of units) {
      if (d.path.length || d.prov === n.capital) continue;
      if (s.vp[d.prov] > 0) continue;
      const path = g.findPath(d, n.capital);
      if (path) d.path = path;
    }
    return;
  }
  const total = [...weight.values()].reduce((a, b) => a + b, 0);
  const have = new Map<number, number>();
  for (const d of units) have.set(d.path.length ? d.path[d.path.length - 1] : d.prov, (have.get(d.path.length ? d.path[d.path.length - 1] : d.prov) ?? 0) + 1);
  const keepHome = Math.min(2, Math.floor(units.length / 8));
  let home = 0;
  for (const d of units) {
    if (d.path.length) continue;
    if (weight.has(d.prov) && (have.get(d.prov) ?? 0) <= (units.length * weight.get(d.prov)!) / total + 1) continue;
    if (d.prov === n.capital && home < keepHome) {
      home++;
      continue;
    }
    let best = -1, bv = -1e9;
    for (const p of border) {
      const need = (units.length * weight.get(p)!) / total - (have.get(p) ?? 0);
      const v = need * 4 - greatCircle(m, d.prov, p) / 500;
      if (v > bv) {
        bv = v;
        best = p;
      }
    }
    if (best < 0 || best === d.prov) continue;
    const path = g.findPath(d, best);
    if (!path) continue;
    d.path = path;
    have.set(d.prov, (have.get(d.prov) ?? 1) - 1);
    have.set(best, (have.get(best) ?? 0) + 1);
  }
}

export function techName(id: string) {
  return TECH_BY_ID[id]?.name ?? id;
}
export const BUILD_NAMES = BUILDS;
