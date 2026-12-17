// The simulation: an hourly step for movement and battles, and a daily step for economy and politics.
import type { Division, GameState, LogEntry, MapData, BuildType, UnitType, Item } from './types.ts';
import { DAY, ITEMS, fmtDate } from './types.ts';
import { BUILDS, DRAFT_LAWS, ECONOMY_LAWS, ITEM_INFO, TECH_BY_ID, TERRAIN_MOD, UNITS, MAX_FACTORIES_PER_PROJECT, DIRECTIVES, LAW_COST } from './rules.ts';
import type { Fx } from './rules.ts';
import {
  atWar, atWarAny, canEnter, defensiveBloc, enemiesOf, factionMembers, isAlly, recruitable, root, setupDefaultLines,
  spawnDivision, subjectsOf,
} from './world.ts';
import { greatCircle } from './mapdata.ts';
import { checkEvents } from './events.ts';
import { aiConstruction, aiDaily, aiMilitary, aiResearch, balanceLines } from './ai.ts';

const RESIST: Record<string, number> = { CHI: 0.32, PRC: 0.3, SOV: 0.14, ENG: 0.1, USA: 0.12, JAP: 0.08, ETH: 0.1, FIN: 0.05 };

export class Game {
  s: GameState;
  m: MapData;
  supply = new Map<number, Float32Array>();
  provDivs: Division[][] = [];
  fxCache = new Map<number, Record<string, number>>();
  listeners: ((e: LogEntry) => void)[] = [];
  dirtyMap = true; // province ownership changed
  rng: () => number;

  constructor(s: GameState, m: MapData) {
    this.s = s;
    this.m = m;
    let seed = s.seed >>> 0 || 1;
    this.rng = () => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      s.seed = seed >>> 0;
      return (seed >>> 0) / 4294967296;
    };
    this.indexDivisions();
    this.dailyEconomy(true);
    this.computeSupply(true);
  }

  log(text: string, kind: LogEntry['kind'], nations?: number[]) {
    const e: LogEntry = { t: this.s.hour, text, kind, nations };
    this.s.log.push(e);
    if (this.s.log.length > 300) this.s.log.splice(0, this.s.log.length - 300);
    for (const l of this.listeners) l(e);
  }

  // ---------------- modifiers

  fx(n: number): Record<string, number> {
    let c = this.fxCache.get(n);
    if (c) return c;
    c = {};
    const nat = this.s.nations[n];
    for (const t of nat.techs) {
      const def = TECH_BY_ID[t];
      if (!def) continue;
      for (const [k, v] of Object.entries(def.fx)) c[k] = (c[k] ?? 0) + (v as number);
    }
    for (const d of nat.directives) {
      const def = DIRECTIVES.find((x) => x.id === d.id);
      if (def?.fx) for (const [k, v] of Object.entries(def.fx)) c[k] = (c[k] ?? 0) + (v as number);
    }
    this.fxCache.set(n, c);
    return c;
  }

  f(n: number, k: Fx): number {
    return this.fx(n)[k] ?? 0;
  }

  // ---------------- divisions

  indexDivisions() {
    const pd: Division[][] = Array.from({ length: this.m.n }, () => []);
    for (const d of this.s.divisions) if (!d.sea) pd[d.prov].push(d);
    this.provDivs = pd;
  }

  maxOrg(d: Division): number {
    return UNITS[d.type].org * (1 + 0.1 * Math.min(1, d.xp));
  }

  supplyOf(d: Division): number {
    if (d.sea) return 1;
    const sm = this.supply.get(d.nation);
    return sm ? sm[d.prov] : 1;
  }

  speedOf(d: Division, to: number): number {
    const u = UNITS[d.type];
    let v = u.speed;
    const mobile = d.type === 'mot' || d.type === 'arm';
    if (mobile) {
      v *= 1 + this.f(d.nation, 'mobileSpeed');
      if (this.s.nations[d.nation].fuel <= 0) v *= 0.4;
    }
    const t = TERRAIN_MOD[this.m.terrain[to]];
    let mv = t.move;
    if (d.type === 'mtn' && (this.m.terrain[to] === 3 || this.m.terrain[to] === 2)) mv = Math.min(1, mv + 0.25);
    v *= mv * (0.6 + 0.12 * this.s.infra[to]);
    v *= 0.5 + 0.5 * Math.min(1, this.supplyOf(d) + 0.3);
    v *= 1 - 0.4 * this.winter(to);
    return Math.max(0.6, v);
  }

  attackOf(d: Division, targetHardness: number): number {
    const u = UNITS[d.type];
    const n = d.nation;
    let soft = u.soft, hard = u.hard;
    const inf = d.type === 'inf' || d.type === 'mtn' || d.type === 'gar' || d.type === 'mot';
    if (inf) {
      soft *= 1 + this.f(n, 'infAtk');
      hard += this.f(n, 'antiTank') * 3;
    }
    if (d.type === 'arm') {
      const lvl = Math.max(1, this.f(n, 'armorLvl'));
      soft *= 1 + 0.18 * (lvl - 1);
      hard *= 1 + 0.25 * (lvl - 1);
    }
    if (d.type === 'arm' || d.type === 'mot') soft *= 1 + this.f(n, 'mobileAtk');
    let a = soft * (1 - targetHardness) + hard * targetHardness * 1.6;
    a *= 1 + this.f(n, 'landAtk');
    a *= 1 + 0.15 * Math.min(1, d.xp);
    return a;
  }

  defenseOf(d: Division): number {
    const u = UNITS[d.type];
    let v = u.def;
    if (d.type !== 'arm') v *= 1 + this.f(d.nation, 'infDef');
    else v *= 1 + 0.2 * (Math.max(1, this.f(d.nation, 'armorLvl')) - 1);
    v *= 1 + this.f(d.nation, 'defense');
    return v;
  }

  // ---------------- hourly step

  step() {
    const s = this.s;
    s.hour++;
    this.hourly();
    if (s.hour % DAY === 0) this.daily();
    // stagger AI military orders through the day
    const N = s.nations.length;
    const slot = s.hour % 12;
    for (let i = slot; i < N; i += 12) {
      const n = s.nations[i];
      if (n.alive && (n.ai || s.divisions.some((d) => d.nation === i && d.auto > 0))) aiMilitary(this, i);
    }
  }

  hourly() {
    const s = this.s, m = this.m;
    this.indexDivisions();
    const attackers = new Map<number, Division[]>();
    for (const d of s.divisions) {
      d.combat = false;
      if (d.sea) {
        if (d.sea.hours > 0) {
          d.sea.hours--;
          if (d.sea.hours <= 0) this.landFromSea(d);
        }
        if (d.sea && d.sea.hours <= 0 && d.sea.invade) {
          const list = attackers.get(d.sea.to) ?? [];
          list.push(d);
          attackers.set(d.sea.to, list);
        }
        continue;
      }
      if (!d.path.length) continue;
      const next = d.path[0];
      if (!canEnter(s, d.nation, next) || !m.adj[d.prov].includes(next)) {
        d.path = [];
        d.progress = 0;
        continue;
      }
      const ctrl = s.controller[next];
      if (atWar(s, d.nation, ctrl)) {
        const defenders = this.provDivs[next].filter((x) => atWar(s, d.nation, x.nation));
        if (defenders.length) {
          if (d.org < this.maxOrg(d) * 0.12) {
            d.path = [];
            d.progress = 0;
            continue;
          }
          const list = attackers.get(next) ?? [];
          list.push(d);
          attackers.set(next, list);
          continue;
        }
        d.progress += this.speedOf(d, next) * 0.8;
      } else {
        d.progress += this.speedOf(d, next);
      }
      const dist = m.adjDist[d.prov][m.adj[d.prov].indexOf(next)];
      if (d.progress >= dist) {
        if (atWar(s, d.nation, s.controller[next])) this.capture(next, d.nation);
        this.provDivs[d.prov].splice(this.provDivs[d.prov].indexOf(d), 1);
        d.prov = next;
        this.provDivs[next].push(d);
        d.path.shift();
        d.progress = 0;
        d.entrench = 0;
      }
    }
    for (const [p, atk] of attackers) this.battle(p, atk);
    // organisation recovery
    for (const d of s.divisions) {
      if (d.combat) continue;
      const max = this.maxOrg(d);
      const sup = this.supplyOf(d);
      let regen = 0.35 * (1 + this.f(d.nation, 'orgRegen')) * sup;
      if (d.path.length) regen *= 0.4;
      d.org = Math.min(max, d.org + regen);
    }
  }

  battle(p: number, atkAll: Division[]) {
    const s = this.s, m = this.m;
    const def = this.provDivs[p].filter((x) => atkAll.some((a) => atWar(s, a.nation, x.nation)));
    if (!def.length) {
      // beach landing against an empty coast
      for (const a of atkAll) if (a.sea) this.landFromSea(a, true);
      return;
    }
    const defNation = def[0].nation;
    const atk = atkAll.filter((a) => atWar(s, a.nation, defNation));
    if (!atk.length) return;
    const t = TERRAIN_MOD[m.terrain[p]];
    const avgDefHard = def.reduce((a, d) => a + UNITS[d.type].hardness, 0) / def.length;
    const avgAtkHard = atk.reduce((a, d) => a + UNITS[d.type].hardness, 0) / atk.length;
    const air = this.airFactor(atk[0].nation, defNation);
    // attacker power
    let A = 0, AMit = 0;
    for (const a of atk) {
      const max = this.maxOrg(a);
      let v = this.attackOf(a, avgDefHard) * a.str * (0.4 + 0.6 * a.org / max) * (0.5 + 0.5 * this.supplyOf(a));
      v *= t.atk;
      if (a.sea) v *= 0.45 + 0.5 * this.f(a.nation, 'invasion');
      else {
        const k = m.adj[a.prov].indexOf(p);
        const fl = k >= 0 ? m.adjFlag[a.prov][k] : 0;
        if (fl & 1) v *= 0.7;
        if (fl & 2) v *= 0.55;
      }
      if (a.type === 'mtn' && (m.terrain[p] === 2 || m.terrain[p] === 3)) v *= 1.25;
      A += v;
      AMit += (UNITS[a.type].brk + this.defenseOf(a) * 0.3) * a.str;
    }
    A *= (0.75 + 0.5 * air) * (1 - 0.3 * this.winter(p));
    // defender power
    let D = 0, DAtk = 0;
    for (const d of def) {
      const max = this.maxOrg(d);
      const of = 0.4 + 0.6 * d.org / max;
      const sup = 0.5 + 0.5 * this.supplyOf(d);
      let v = this.defenseOf(d) * 0.6 * d.str * of * sup * t.def * (1 + d.entrench * 0.25) * (1 + 0.12 * s.fort[p]);
      if (d.type === 'mtn' && (m.terrain[p] === 2 || m.terrain[p] === 3)) v *= 1.25;
      D += v;
      DAtk += this.attackOf(d, avgAtkHard) * d.str * of * sup;
    }
    DAtk *= 0.75 + 0.5 * (1 - air);
    // armor that the defenders cannot pierce is worth more
    const atkArmor = atk.some((a) => a.type === 'arm');
    if (atkArmor) {
      const pierce = Math.max(...def.map((d) => UNITS[d.type].pierce + this.f(d.nation, 'antiTank') * 15));
      const armor = UNITS.arm.armor + 10 * (Math.max(1, this.f(atk[0].nation, 'armorLvl')) - 1);
      if (pierce < armor) A *= 1.25;
    }
    const ratio = A / Math.max(1, D);
    const back = DAtk / Math.max(1, AMit);
    const defOrgLoss = Math.min(9, 1.7 * Math.pow(ratio, 0.85));
    const defStrLoss = Math.min(0.012, 0.0013 * Math.pow(ratio, 0.85));
    const atkOrgLoss = Math.min(9, 1.4 * Math.pow(back, 0.85));
    const atkStrLoss = Math.min(0.012, 0.0011 * Math.pow(back, 0.85));
    const hour = s.hour;
    for (const d of def) {
      d.combat = true;
      d.lastBattle = hour;
      d.org -= defOrgLoss * (0.7 + 0.6 * this.rng());
      const loss = defStrLoss * (0.7 + 0.6 * this.rng());
      d.str -= loss;
      this.casualty(d, loss);
      d.xp = Math.min(1, d.xp + 0.0008);
    }
    for (const a of atk) {
      a.combat = true;
      a.lastBattle = hour;
      a.org -= atkOrgLoss * (0.7 + 0.6 * this.rng());
      const loss = atkStrLoss * (0.7 + 0.6 * this.rng());
      a.str -= loss;
      this.casualty(a, loss);
      a.xp = Math.min(1, a.xp + 0.0008);
    }
    // outcomes
    for (const d of def) {
      if (d.str <= 0.05) this.destroy(d, 'destroyed');
      else if (d.org <= 0) this.retreat(d, p, atk);
    }
    for (const a of atk) {
      if (a.str <= 0.05) this.destroy(a, 'destroyed');
      else if (a.org < this.maxOrg(a) * 0.1) {
        if (a.sea) {
          a.prov = a.sea.from;
          a.sea = null;
          a.str *= 0.85;
          this.log(`${this.s.nations[a.nation].name}: landing at ${m.name[p]} repelled.`, 'battle', [a.nation, defNation]);
        }
        a.path = [];
        a.progress = 0;
      }
    }
    if (!this.provDivs[p].some((x) => atk.some((a) => atWar(s, a.nation, x.nation)))) {
      // defenders gone: landings come ashore at once
      for (const a of atk) if (a.sea) this.landFromSea(a, true);
      if (atk.some((a) => this.s.nations[a.nation] && a.nation === s.player)) s.stats.battlesWon++;
    }
  }

  casualty(d: Division, loss: number) {
    const u = UNITS[d.type];
    this.s.nations[d.nation].casualties += loss * u.manpower;
  }

  retreat(d: Division, from: number, attackers: Division[]) {
    const s = this.s, m = this.m;
    const opts = m.adj[from].filter((q) => {
      const c = s.controller[q];
      if (!(c === d.nation || isAlly(s, d.nation, c))) return false;
      return !attackers.some((a) => a.prov === q && !a.sea);
    });
    if (!opts.length) {
      this.destroy(d, 'encircled');
      return;
    }
    let best = opts[0], bs = -1e9;
    for (const q of opts) {
      const sc = this.provDivs[q].filter((x) => isAlly(s, x.nation, d.nation)).length * 2 + (this.supply.get(d.nation)?.[q] ?? 0.5) * 3 + this.rng();
      if (sc > bs) {
        bs = sc;
        best = q;
      }
    }
    const i = this.provDivs[from].indexOf(d);
    if (i >= 0) this.provDivs[from].splice(i, 1);
    d.prov = best;
    this.provDivs[best].push(d);
    d.path = [];
    d.progress = 0;
    d.org = 0;
    d.entrench = 0;
    d.str = Math.max(0.06, d.str - 0.02);
  }

  destroy(d: Division, why: string) {
    const s = this.s;
    const i = s.divisions.indexOf(d);
    if (i < 0) return;
    s.divisions.splice(i, 1);
    if (!d.sea) {
      const k = this.provDivs[d.prov].indexOf(d);
      if (k >= 0) this.provDivs[d.prov].splice(k, 1);
    }
    s.nations[d.nation].casualties += d.str * UNITS[d.type].manpower;
    if (d.nation === s.player || why === 'encircled') {
      this.log(`${s.nations[d.nation].name}: ${d.name} ${why} at ${this.m.name[d.prov]}.`, 'battle', [d.nation]);
    }
  }

  landFromSea(d: Division, force = false) {
    const s = this.s;
    const sea = d.sea!;
    const to = sea.to;
    const c = s.controller[to];
    if (c === d.nation || isAlly(s, d.nation, c)) {
      d.prov = to;
      d.sea = null;
      d.path = [];
      return;
    }
    if (atWar(s, d.nation, c)) {
      const def = this.provDivs[to].filter((x) => atWar(s, d.nation, x.nation));
      if (!def.length || force) {
        this.capture(to, d.nation);
        d.prov = to;
        d.sea = null;
        d.path = [];
        d.org *= 0.6;
        this.provDivs[to].push(d);
        return;
      }
      sea.invade = true;
      return;
    }
    // destination became neutral: sail home
    d.prov = sea.from;
    d.sea = null;
    d.path = [];
  }

  capture(p: number, by: number) {
    const s = this.s;
    const prev = s.controller[p];
    if (prev === by) return;
    // liberation: an ally's home province goes back to its owner
    let newCtrl = by;
    const own = s.owner[p];
    if (own !== by && isAlly(s, by, own) && s.nations[own].alive && !s.nations[own].capitulated) newCtrl = own;
    s.controller[p] = newCtrl;
    if (by === s.player) s.stats.provincesTaken++;
    this.dirtyMap = true;
    // supply is recomputed promptly for the nations involved
    s.supplyDay = -1;
    if (s.nations[prev] && p === s.nations[prev].capital) {
      this.log(`${s.nations[by].name} takes ${this.m.name[p]}, the capital of ${s.nations[prev].name}!`, 'war', [by, prev]);
      s.nations[prev].stability = Math.max(0, s.nations[prev].stability - 0.1);
    }
  }

  /** 0 = summer, 1 = deep winter, for the province's hemisphere and latitude. */
  winter(p: number): number {
    const lat = this.m.lat[p];
    if (Math.abs(lat) < 38) return 0;
    const month = new Date(Date.UTC(1936, 0, 1) + this.s.hour * 3600_000).getUTCMonth();
    const north = [1, 1, 0.6, 0, 0, 0, 0, 0, 0, 0, 0.5, 1][month];
    const south = [0, 0, 0, 0, 0.5, 1, 1, 1, 0.6, 0, 0, 0][month];
    return (lat > 0 ? north : south) * Math.min(1, (Math.abs(lat) - 38) / 14);
  }

  airFactor(a: number, b: number): number {
    const A = this.s.nations[a].airPower, B = this.s.nations[b].airPower;
    return (A + 1) / (A + B + 2);
  }

  // ---------------- daily step

  daily() {
    const s = this.s;
    this.fxCache.clear();
    this.dailyEconomy(false);
    const day = Math.floor(s.hour / DAY);
    this.computeSupply(day % 2 === 0);
    this.dailyArmies();
    this.dailyPolitics();
    checkEvents(this);
    for (let i = 0; i < s.nations.length; i++) {
      const n = s.nations[i];
      if (n.alive && n.ai && (i + day) % 3 === 0) aiDaily(this, i);
    }
    // the player's ministers
    const a = s.assist, me = s.player;
    if (a && me >= 0 && s.nations[me].alive) {
      if (a.research) aiResearch(this, me);
      if (a.production) {
        const n = s.nations[me];
        if (n.lines.reduce((x, l) => x + l.factories, 0) !== n.milTotal || day % 30 === 0) balanceLines(this, me);
      }
      if (a.construction) aiConstruction(this, me);
    }
    this.checkSurrender();
    s.tension = Math.max(0, s.tension - 0.01);
    if (s.hour % (DAY * 365) === 0) this.log(`A new year begins: ${fmtDate(s.hour)}.`, 'info');
    this.checkGameEnd();
  }

  dailyEconomy(initial: boolean) {
    const s = this.s, m = this.m;
    const N = s.nations.length;
    const civ = new Array(N).fill(0), mil = new Array(N).fill(0), oil = new Array(N).fill(0), steel = new Array(N).fill(0);
    for (let p = 0; p < m.n; p++) {
      const c = s.controller[p];
      if (c < 0) continue;
      const share = s.core[p] === c ? 1 : s.owner[p] === c ? 0.5 : 0.25;
      civ[c] += s.civ[p] * share;
      mil[c] += s.mil[p] * share;
      oil[c] += (s.oilRes[p] + s.refinery[p] * 3) * share;
      steel[c] += s.steelRes[p] * share;
    }
    for (let i = 0; i < N; i++) {
      const n = s.nations[i];
      if (!n.alive) continue;
      const law = ECONOMY_LAWS[n.economyLaw];
      n.civTotal = Math.round(civ[i]);
      n.milTotal = Math.round(mil[i]);
      n.oil = oil[i];
      n.steel = steel[i];
      const usedMil = n.lines.reduce((a, l) => a + l.factories, 0);
      n.steelNeed = Math.ceil(usedMil * 0.45);
      let mobile = 0;
      for (const d of s.divisions) if (d.nation === i) mobile += UNITS[d.type].fuel * (d.path.length || d.combat ? 1 : 0.2);
      n.oilNeed = Math.ceil(mobile * 0.15 + n.stock.planes * 0.003 * (atWarAny(s, i) ? 1 : 0.3));
      const consumer = Math.ceil(n.civTotal * law.consumer);
      let free = Math.max(0, n.civTotal - consumer);
      // trade: civilian factories buy what is missing (each buys 4 units); raiders cut it down
      n.tradeFactories = 0;
      if (n.autoTrade) {
        const deficit = Math.max(0, n.steelNeed - n.steel) + Math.max(0, n.oilNeed - n.oil) * 0.6;
        n.tradeFactories = Math.min(Math.floor(free * 0.4), Math.ceil(deficit / 4));
        free -= n.tradeFactories;
      }
      const raid = this.raidFactor(i);
      const imported = n.tradeFactories * 4 * raid;
      const steelHave = n.steel + Math.min(imported, Math.max(0, n.steelNeed - n.steel));
      const oilImp = Math.max(0, imported - Math.max(0, n.steelNeed - n.steel));
      n.civFree = free;
      if (initial) continue;
      // fuel
      n.fuel = Math.max(0, Math.min(5000 + n.oil * 60, n.fuel + n.oil + oilImp - n.oilNeed));
      // construction
      const conSpeed = (1 + this.f(i, 'construction')) * (0.6 + 0.4 * n.stability);
      let pool = free;
      for (const b of n.builds) {
        if (pool <= 0) break;
        const use = Math.min(MAX_FACTORIES_PER_PROJECT, pool);
        pool -= use;
        b.progress += use * 5 * conSpeed * (s.controller[b.prov] === i ? 1 : 0);
      }
      const done = n.builds.filter((b) => b.progress >= b.cost);
      for (const b of done) this.finishBuild(i, b.type, b.prov);
      n.builds = n.builds.filter((b) => b.progress < b.cost);
      // production
      const steelOk = n.steelNeed > 0 ? Math.min(1, steelHave / n.steelNeed) : 1;
      const outMul = (1 + this.f(i, 'output')) * law.output * (0.55 + 0.45 * steelOk) * (1 - n.bombDamage) *
        (n.stability < 0.4 ? 0.8 + n.stability * 0.5 : 1);
      let assigned = 0;
      const effCap = 0.9 + this.f(i, 'efficiencyCap');
      for (const l of n.lines) {
        const f = Math.min(l.factories, Math.max(0, n.milTotal - assigned));
        assigned += f;
        if (f <= 0) {
          l.eff = Math.max(0.2, l.eff - 0.01);
          continue;
        }
        l.progress += f * 4.5 * l.eff * outMul;
        const cost = ITEM_INFO[l.item].cost * 10;
        if (l.progress >= cost) {
          const k = Math.floor(l.progress / cost);
          l.progress -= k * cost;
          n.stock[l.item] += k;
        }
        l.eff = Math.min(effCap, l.eff + 0.004 * (1 - l.eff));
      }
      // research
      const slots = (n.major ? 3 : 2) + this.f(i, 'slots');
      if (n.research.length > slots) n.research.length = slots;
      const rs = (1 + this.f(i, 'research')) * (n.major ? 1 : 0.85);
      const year = 1936 + s.hour / (DAY * 365.25);
      for (const r of n.research) {
        const def = TECH_BY_ID[r.tech];
        const ahead = Math.max(0, def.year - year);
        r.progress += rs / (1 + ahead * 1.2);
      }
      const finished = n.research.filter((r) => r.progress >= TECH_BY_ID[r.tech].days);
      for (const r of finished) {
        n.techs.push(r.tech);
        this.fxCache.delete(i);
        this.onTech(i, r.tech);
      }
      n.research = n.research.filter((r) => r.progress < TECH_BY_ID[r.tech].days);
      // manpower
      const draft = DRAFT_LAWS[n.draftLaw].share * (1 + this.f(i, 'manpower'));
      const cap = recruitable(s, i) * (draft / 0.01);
      n.mpPool = Math.max(0, Math.min(cap - n.mpUsed, n.mpPool + cap / 300));
      // influence
      n.influence += (n.major ? 1.2 : 0.8) + (n.stability > 0.6 ? 0.2 : 0);
      n.influence = Math.min(999, n.influence);
      // directives expire
      const before = n.directives.length;
      n.directives = n.directives.filter((d) => d.until > s.hour);
      if (n.directives.length !== before) this.fxCache.delete(i);
      // war goals
      for (const w of n.wargoals) w.days = Math.max(0, w.days - 1);
      // bombing damage heals
      n.bombDamage = Math.max(0, n.bombDamage - 0.004);
      // air and navy
      n.airPower = n.stock.planes * (1 + this.f(i, 'airQuality')) * (n.fuel > 0 ? 1 : 0.5);
      n.navalPower = n.stock.ships * (1 + this.f(i, 'navalQuality'));
      // training
      for (const t of n.training) {
        if (s.controller[t.prov] !== i) t.prov = n.capital;
        t.days--;
      }
      const ready = n.training.filter((t) => t.days <= 0);
      n.training = n.training.filter((t) => t.days > 0);
      for (const t of ready) {
        const d = spawnDivision(s, i, t.type, s.controller[t.prov] === i ? t.prov : n.capital);
        d.auto = n.ai ? 2 : 0;
        d.org = this.maxOrg(d) * 0.6;
        if (i === s.player) this.log(`${d.name} Division is ready at ${m.name[d.prov]}.`, 'info', [i]);
      }
      n.divCount = 0;
    }
    if (!initial) this.dailyWarEconomy();
    for (const d of s.divisions) s.nations[d.nation].divCount++;
  }

  raidFactor(i: number): number {
    // enemy submarines and fleets cut imports
    let enemy = 0;
    for (const e of enemiesOf(this.s, i)) enemy += this.s.nations[e].navalPower * (1 + this.f(e, 'raiding'));
    const own = this.s.nations[i].navalPower + 1;
    return Math.max(0.3, 1 - enemy / (enemy + own * 2));
  }

  dailyWarEconomy() {
    const s = this.s;
    // air war: attrition and strategic bombing between nations at war
    for (let i = 0; i < s.nations.length; i++) {
      const n = s.nations[i];
      if (!n.alive) continue;
      const enemies = enemiesOf(s, i);
      if (!enemies.length) continue;
      let enemyAir = 0;
      for (const e of enemies) enemyAir += s.nations[e].airPower;
      const loss = Math.min(n.stock.planes * 0.004, enemyAir * 0.0007);
      n.stock.planes = Math.max(0, n.stock.planes - loss);
      if (this.f(i, 'bombing') > 0) {
        for (const e of enemies) {
          const E = s.nations[e];
          const ratio = n.airPower / (n.airPower + E.airPower * (1 + this.f(e, 'airDefense')) + 1);
          if (ratio > 0.55) {
            const dmg = 0.003 * (ratio - 0.5) * (E.techs.includes('ind3') ? 0.5 : 1) * 10;
            E.bombDamage = Math.min(0.4, E.bombDamage + dmg);
          }
        }
      }
    }
  }

  dailyArmies() {
    const s = this.s;
    for (const d of s.divisions) {
      const n = s.nations[d.nation];
      const sup = this.supplyOf(d);
      if (!d.path.length && !d.combat && !d.sea) d.entrench = Math.min(1 + this.f(d.nation, 'entrench'), d.entrench + 0.04);
      const cold = this.winter(d.prov);
      if ((sup < 0.25 || (cold > 0.5 && sup < 0.6)) && !d.sea) {
        d.str = Math.max(0.1, d.str - 0.006 * (1 - sup) - 0.004 * cold * (1 - sup));
        continue;
      }
      if (d.str < 1 && !d.combat && sup > 0.3) {
        const u = UNITS[d.type];
        let add = Math.min(1 - d.str, 0.02 + 0.03 * sup);
        // limited by equipment and manpower
        for (const [it, c] of Object.entries(u.cost) as [Item, number][]) {
          if (n.stock[it] < c * add) add = Math.max(0, n.stock[it] / c);
        }
        if (n.mpPool < u.manpower * add) add = Math.max(0, n.mpPool / u.manpower);
        if (add <= 0) continue;
        for (const [it, c] of Object.entries(u.cost) as [Item, number][]) n.stock[it] -= c * add;
        n.mpPool -= u.manpower * add;
        n.mpUsed += u.manpower * add;
        d.str += add;
      }
    }
    // enemy fleets sink troopships
    for (const d of s.divisions) {
      if (!d.sea || d.sea.hours <= 0) continue;
      const r = this.raidFactor(d.nation);
      if (r < 0.8 && this.rng() < (0.8 - r) * 0.15) {
        d.str *= 0.85;
        if (d.nation === s.player) this.log(`${d.name} under attack at sea.`, 'battle', [d.nation]);
      }
    }
  }

  dailyPolitics() {
    const s = this.s;
    for (let i = 0; i < s.nations.length; i++) {
      const n = s.nations[i];
      if (!n.alive) continue;
      const war = atWarAny(s, i);
      if (war) {
        // democracies tire of long wars; everybody tires of losses
        const losses = n.casualties / Math.max(1, n.basePop * 1e6);
        if (n.ideology === 'democratic') n.warSupport = Math.max(0.05, n.warSupport - 0.0004 - losses * 0.02);
        n.stability = Math.max(0.05, n.stability - (n.ideology === 'democratic' ? 0.0003 : 0.0001));
      } else {
        n.stability = Math.min(0.85, n.stability + 0.0002);
        n.warSupport += ((s.tension / 100) * 0.6 - n.warSupport) * 0.002;
      }
      n.warSupport = Math.min(1, Math.max(0, n.warSupport));
      if (n.atomReady > 0) n.atomReady--;
    }
  }

  // ---------------- supply

  computeSupply(full: boolean) {
    const s = this.s;
    const day = Math.floor(s.hour / DAY);
    if (!full && s.supplyDay === day) return;
    s.supplyDay = day;
    const need = new Set<number>();
    for (const d of s.divisions) need.add(d.nation);
    for (const k of [...this.supply.keys()]) if (!need.has(k)) this.supply.delete(k);
    for (const i of need) this.supply.set(i, this.supplyMap(i));
  }

  supplyMap(i: number): Float32Array {
    const s = this.s, m = this.m;
    const n = m.n;
    const cost = new Float32Array(n).fill(1e9);
    const heap: [number, number][] = [];
    const push = (p: number, c: number) => {
      if (c >= cost[p]) return;
      cost[p] = c;
      heap.push([c, p]);
      let k = heap.length - 1;
      while (k > 0) {
        const up = (k - 1) >> 1;
        if (heap[up][0] <= heap[k][0]) break;
        [heap[up], heap[k]] = [heap[k], heap[up]];
        k = up;
      }
    };
    const pop = (): [number, number] => {
      const top = heap[0];
      const last = heap.pop()!;
      if (heap.length) {
        heap[0] = last;
        let k = 0;
        for (;;) {
          const l = k * 2 + 1, r = l + 1;
          let mn = k;
          if (l < heap.length && heap[l][0] < heap[mn][0]) mn = l;
          if (r < heap.length && heap[r][0] < heap[mn][0]) mn = r;
          if (mn === k) break;
          [heap[mn], heap[k]] = [heap[k], heap[mn]];
          k = mn;
        }
      }
      return top;
    };
    const friendly = (p: number) => {
      const c = s.controller[p];
      return c === i || isAlly(s, i, c);
    };
    const nat = s.nations[i];
    // naval strength of this side against its enemies
    let own = nat.navalPower, enemy = 0;
    for (const k of s.nations.keys()) if (k !== i && isAlly(s, i, k)) own += s.nations[k].navalPower * 0.5;
    for (const e of enemiesOf(s, i)) enemy += s.nations[e].navalPower;
    const navalFactor = own <= 0 ? 0 : own / (own + enemy * 0.8);
    for (let p = 0; p < n; p++) {
      if (!friendly(p)) continue;
      const c = s.controller[p];
      const homeOwner = s.owner[p] === c;
      if (p === s.nations[c].capital && homeOwner) push(p, c === i ? 0 : 150);
      else if (homeOwner && s.civ[p] + s.mil[p] >= 4) push(p, c === i ? 50 : 200);
      else if (m.coast[p] > 0 && (m.city[p] || s.vp[p] > 0) && navalFactor > 0.05) push(p, 300 + 1200 * (1 - navalFactor));
    }
    while (heap.length) {
      const [c, p] = pop();
      if (c > cost[p]) continue;
      const adj = m.adj[p];
      for (let k = 0; k < adj.length; k++) {
        const q = adj[k];
        if (!friendly(q)) continue;
        const mv = TERRAIN_MOD[m.terrain[q]].move;
        const occupied = s.owner[q] !== s.controller[q] ? 1.5 : 1;
        push(q, c + m.adjDist[p][k] * (1.7 - 0.2 * s.infra[q]) * occupied / Math.sqrt(mv));
      }
    }
    const range = 700 * (1 + this.f(i, 'supply'));
    const out = new Float32Array(n);
    for (let p = 0; p < n; p++) out[p] = cost[p] >= 1e9 ? 0 : Math.max(0, Math.min(1, 1 - (cost[p] - range) / 700));
    return out;
  }

  // ---------------- player and AI actions

  canBuild(i: number, type: BuildType, p: number): string | null {
    const s = this.s;
    const def = BUILDS[type];
    if (s.owner[p] !== i || s.controller[p] !== i) return 'Not your province';
    if (def.needs && !s.nations[i].techs.includes(def.needs)) return `Needs ${TECH_BY_ID[def.needs].name}`;
    const queued = s.nations[i].builds.filter((b) => b.prov === p && b.type === type).length;
    const cur = type === 'civ' ? s.civ[p] : type === 'mil' ? s.mil[p] : type === 'infra' ? s.infra[p] : type === 'fort' ? s.fort[p] : s.refinery[p];
    let max = def.max;
    if ((type === 'civ' || type === 'mil') && !this.m.city[p]) max = 6;
    if ((type === 'civ' || type === 'mil') && s.colony[p]) max = 3;
    if (type === 'civ' || type === 'mil') {
      if (s.civ[p] + s.mil[p] + s.nations[i].builds.filter((b) => b.prov === p && (b.type === 'civ' || b.type === 'mil')).length >= max) return 'No room for more factories';
    } else if (cur + queued >= max) return 'Already at maximum';
    return null;
  }

  queueBuild(i: number, type: BuildType, p: number): boolean {
    if (this.canBuild(i, type, p)) return false;
    let cost = BUILDS[type].cost;
    if (this.s.colony[p] && (type === 'civ' || type === 'mil')) cost *= 1.5;
    this.s.nations[i].builds.push({ type, prov: p, progress: 0, cost });
    return true;
  }

  finishBuild(i: number, type: BuildType, p: number) {
    const s = this.s;
    if (type === 'civ') s.civ[p]++;
    else if (type === 'mil') s.mil[p]++;
    else if (type === 'infra') s.infra[p] = Math.min(5, s.infra[p] + 1);
    else if (type === 'fort') s.fort[p] = Math.min(5, s.fort[p] + 1);
    else if (type === 'refinery') s.refinery[p]++;
    if (i === s.player) this.log(`${BUILDS[type].name} completed in ${this.m.name[p]}.`, 'info', [i]);
  }

  canTrain(i: number, type: UnitType): string | null {
    const n = this.s.nations[i];
    const u = UNITS[type];
    if (u.needs && !n.techs.includes(u.needs)) return `Needs ${TECH_BY_ID[u.needs].name}`;
    if (n.mpPool < u.manpower) return 'Not enough manpower';
    for (const [it, c] of Object.entries(u.cost) as [Item, number][]) if (n.stock[it] < c) return `Not enough ${ITEM_INFO[it].name.toLowerCase()}`;
    return null;
  }

  train(i: number, type: UnitType, p: number): boolean {
    if (this.canTrain(i, type)) return false;
    const s = this.s;
    const n = s.nations[i];
    if (s.controller[p] !== i) p = n.capital;
    const u = UNITS[type];
    for (const [it, c] of Object.entries(u.cost) as [Item, number][]) n.stock[it] -= c;
    n.mpPool -= u.manpower;
    n.mpUsed += u.manpower;
    n.training.push({ type, prov: p, days: u.days, total: u.days });
    return true;
  }

  canResearch(i: number, tech: string): boolean {
    const n = this.s.nations[i];
    const t = TECH_BY_ID[tech];
    if (!t || n.techs.includes(tech) || n.research.some((r) => r.tech === tech)) return false;
    return (t.req ?? []).every((r) => n.techs.includes(r));
  }

  startResearch(i: number, tech: string): boolean {
    const n = this.s.nations[i];
    const slots = (n.major ? 3 : 2) + this.f(i, 'slots');
    if (!this.canResearch(i, tech) || n.research.length >= slots) return false;
    n.research.push({ tech, progress: 0 });
    return true;
  }

  onTech(i: number, tech: string) {
    const n = this.s.nations[i];
    if (tech === 'mot1' && !n.lines.some((l) => l.item === 'vehicles')) n.lines.push({ item: 'vehicles', factories: 0, eff: 0.3, progress: 0 });
    if (tech === 'arm1' && !n.lines.some((l) => l.item === 'tanks')) n.lines.push({ item: 'tanks', factories: 0, eff: 0.3, progress: 0 });
    if (i === this.s.player) this.log(`Research complete: ${TECH_BY_ID[tech].name}.`, 'tech', [i]);
  }

  setLawCheck(i: number, kind: 'economy' | 'draft', level: number): string | null {
    const n = this.s.nations[i];
    const laws = kind === 'economy' ? ECONOMY_LAWS : DRAFT_LAWS;
    const cur = kind === 'economy' ? n.economyLaw : n.draftLaw;
    if (level === cur) return 'Already in force';
    const law = laws[level];
    const war = atWarAny(this.s, i);
    if (level > cur && n.warSupport < law.ws && !(war && level <= 2)) return `Needs ${Math.round(law.ws * 100)}% war support`;
    if (n.influence < LAW_COST) return `Needs ${LAW_COST} influence`;
    return null;
  }

  setLaw(i: number, kind: 'economy' | 'draft', level: number): string | null {
    const n = this.s.nations[i];
    const err = this.setLawCheck(i, kind, level);
    if (err) return err;
    n.influence -= LAW_COST;
    if (kind === 'economy') n.economyLaw = level;
    else n.draftLaw = level;
    return null;
  }

  useDirective(i: number, id: string): string | null {
    const s = this.s, m = this.m;
    const n = s.nations[i];
    const def = DIRECTIVES.find((d) => d.id === id);
    if (!def) return 'Unknown';
    if (n.influence < def.cost) return `Needs ${def.cost} influence`;
    if (def.days && n.directives.some((d) => d.id === id)) return 'Already active';
    if (id === 'mobilize' && n.stock.arms < 100) return 'Needs 100 infantry arms';
    n.influence -= def.cost;
    if (def.days) {
      n.directives.push({ id, until: s.hour + def.days * DAY });
      this.fxCache.delete(i);
    } else if (id === 'propaganda') n.warSupport = Math.min(1, n.warSupport + 0.12);
    else if (id === 'unity') n.stability = Math.min(1, n.stability + 0.1);
    else if (id === 'reserves') {
      n.mpUsed -= recruitable(s, i);
      n.mpPool += recruitable(s, i);
      n.stability = Math.max(0, n.stability - 0.05);
    } else if (id === 'forts') {
      const border: number[] = [];
      for (let p = 0; p < m.n; p++) {
        if (s.owner[p] !== i || s.controller[p] !== i) continue;
        if (m.adj[p].some((q) => s.owner[q] !== i && !isAlly(s, i, s.owner[q]))) border.push(p);
      }
      border.sort((a, b) => s.fort[a] - s.fort[b] || s.vp[b] - s.vp[a]);
      for (const p of border.slice(0, 12)) s.fort[p] = Math.min(5, s.fort[p] + 2);
    } else if (id === 'rail') {
      const own: number[] = [];
      for (let p = 0; p < m.n; p++) if (s.owner[p] === i && s.controller[p] === i && s.core[p] === i) own.push(p);
      own.sort((a, b) => s.infra[a] - s.infra[b] || s.vp[b] - s.vp[a]);
      for (const p of own.slice(0, 15)) s.infra[p] = Math.min(5, s.infra[p] + 1);
    } else if (id === 'mobilize') {
      n.stock.arms -= 100;
      for (let k = 0; k < 4; k++) {
        const d = spawnDivision(s, i, 'gar', n.capital);
        d.auto = n.ai ? 2 : 0;
        n.mpUsed += 5000;
      }
    }
    return null;
  }

  // ---------------- diplomacy

  canDeclareWar(a: number, b: number): string | null {
    const s = this.s;
    const A = s.nations[a], B = s.nations[b];
    if (a === b || !B.alive) return 'Not possible';
    if (atWar(s, a, b)) return 'Already at war';
    if (isAlly(s, a, b)) return 'They are your ally';
    if (A.overlord >= 0) return 'Your overlord decides on war';
    if (B.truceUntil > s.hour) return 'Truce after their surrender';
    if (A.nonAggression.some((x) => x.nation === b && x.until > s.hour)) return 'Non-aggression pact in force';
    const goal = A.wargoals.find((w) => w.target === b && w.days <= 0);
    const enemyOfFriend = enemiesOf(s, b).some((e) => isAlly(s, a, e));
    if (!goal && !enemyOfFriend) return 'Needs a war justification first';
    if (A.ideology === 'democratic' && s.tension < 35 && !enemyOfFriend) return 'Democracies need world tension of 35% or more';
    return null;
  }

  justify(a: number, b: number): string | null {
    const s = this.s;
    const A = s.nations[a];
    if (A.wargoals.some((w) => w.target === b)) return 'Already justified or in progress';
    if (isAlly(s, a, b) || a === b) return 'Not against an ally';
    if (A.ideology === 'democratic' && s.tension < 35) return 'Democracies need world tension of 35% or more';
    const cost = 50;
    if (A.influence < cost) return `Needs ${cost} influence`;
    A.influence -= cost;
    const days = A.ideology === 'democratic' ? 90 : 60;
    A.wargoals.push({ target: b, days });
    s.tension = Math.min(100, s.tension + (s.nations[b].major ? 4 : 2));
    return null;
  }

  declareWar(a: number, b: number, reason = '') {
    const s = this.s;
    if (atWar(s, a, b) || a === b) return;
    const attackers = [a, ...subjectsOf(s, a)];
    const defenders = defensiveBloc(s, b);
    for (const x of attackers) for (const y of defenders) this.setWar(x, y);
    s.nations[a].wargoals = s.nations[a].wargoals.filter((w) => w.target !== b);
    s.tension = Math.min(100, s.tension + (s.nations[b].major || s.nations[a].major ? 12 : 5));
    const joined = defenders.filter((d) => d !== b && s.nations[d].major).map((d) => s.nations[d].name);
    this.log(`${s.nations[a].name} declares war on ${s.nations[b].name}${reason ? ' ' + reason : ''}.` +
      (joined.length ? ` ${joined.join(', ')} join${joined.length === 1 ? 's' : ''} the defense.` : ''), 'war', [a, b]);
    for (const y of defenders) {
      s.nations[y].warSupport = Math.min(1, s.nations[y].warSupport + 0.2);
    }
    // guarantees bring others in
    for (let g = 0; g < s.nations.length; g++) {
      const G = s.nations[g];
      if (!G.alive || g === a || atWar(s, g, a) || isAlly(s, g, a)) continue;
      if (G.capitulated) continue;
      if (G.guarantees.some((x) => defenders.includes(x))) {
        const guarantors = defensiveBloc(s, g).filter((x) => !atWar(s, x, a));
        for (const x of guarantors) for (const y of [a, ...subjectsOf(s, a)]) this.setWar(x, y);
        this.log(`${G.name} honors its guarantee and declares war on ${s.nations[a].name}.`, 'war', [g, a]);
      }
    }
    s.supplyDay = -1;
  }

  setWar(x: number, y: number) {
    const s = this.s;
    if (x === y || atWar(s, x, y) || isAlly(s, x, y)) return;
    s.war[x][y] = s.war[y][x] = s.hour;
    // forces inside the enemy's land go home
    for (const d of s.divisions) {
      if ((d.nation === x && s.controller[d.prov] === y) || (d.nation === y && s.controller[d.prov] === x)) {
        d.prov = s.nations[d.nation].capital;
        d.path = [];
      }
    }
  }

  makePeace(a: number, b: number) {
    const s = this.s;
    const A = [a, ...subjectsOf(s, root(s, a))], B = [b, ...subjectsOf(s, root(s, b))];
    for (const x of A) for (const y of B) {
      s.war[x][y] = s.war[y][x] = -1;
    }
    // occupied land goes back
    for (let p = 0; p < this.m.n; p++) {
      if (A.includes(s.owner[p]) && B.includes(s.controller[p])) s.controller[p] = s.owner[p];
      if (B.includes(s.owner[p]) && A.includes(s.controller[p])) s.controller[p] = s.owner[p];
    }
    for (const d of s.divisions) if (!canEnter(s, d.nation, d.prov)) {
      d.prov = s.nations[d.nation].capital;
      d.path = [];
    }
    this.dirtyMap = true;
    this.log(`Peace between ${s.nations[a].name} and ${s.nations[b].name}.`, 'peace', [a, b]);
  }

  /** Transfers provinces of the given regions to a nation (treaties, annexations). */
  transferRegions(regions: string[], to: number, onlyFrom?: number) {
    const s = this.s, m = this.m;
    const set = new Set(regions);
    let k = 0;
    for (let p = 0; p < m.n; p++) {
      if (!set.has(m.regions[m.region[p]])) continue;
      if (onlyFrom !== undefined && s.owner[p] !== onlyFrom) continue;
      this.transferProvince(p, to);
      k++;
    }
    return k;
  }

  transferProvince(p: number, to: number, keepCore = false) {
    const s = this.s;
    const from = s.owner[p];
    s.owner[p] = to;
    s.controller[p] = to;
    if (!keepCore && s.colony[p] === 0) s.core[p] = to;
    for (const d of [...s.divisions]) {
      if (d.prov === p && d.nation !== to && !isAlly(s, d.nation, to)) {
        const cap = s.nations[d.nation].capital;
        if (cap >= 0 && s.controller[cap] === d.nation) {
          d.prov = cap;
          d.path = [];
        } else this.destroy(d, 'disbanded');
      }
    }
    if (from >= 0 && s.nations[from].capital === p) this.moveCapital(from);
    this.dirtyMap = true;
  }

  moveCapital(i: number) {
    const s = this.s;
    let best = -1, bv = -1;
    for (let p = 0; p < this.m.n; p++) {
      if (s.owner[p] === i && s.controller[p] === i) {
        const v = s.vp[p] * 3 + s.civ[p] + s.mil[p] + (s.core[p] === i ? 50 : 0);
        if (v > bv) {
          bv = v;
          best = p;
        }
      }
    }
    s.nations[i].capital = best;
    if (best < 0) this.kill(i, -1);
  }

  annex(victim: number, by: number) {
    const s = this.s;
    for (let p = 0; p < this.m.n; p++) if (s.owner[p] === victim) this.transferProvince(p, by);
    this.kill(victim, by);
  }

  kill(i: number, by: number) {
    const s = this.s;
    const n = s.nations[i];
    if (!n.alive) return;
    n.alive = false;
    for (let k = 0; k < s.nations.length; k++) s.war[i][k] = s.war[k][i] = -1;
    s.divisions = s.divisions.filter((d) => d.nation !== i);
    n.training = [];
    for (const x of s.nations) if (x.overlord === i) x.overlord = -1;
    if (n.faction >= 0) this.leaveFaction(i);
    n.faction = -1;
    if (by >= 0) {
      for (let p = 0; p < this.m.n; p++) if (s.owner[p] === i) this.transferProvince(p, by);
    }
    this.log(`${n.name} has ceased to exist.`, 'war', [i]);
    this.indexDivisions();
    this.dirtyMap = true;
  }

  leaveFaction(i: number) {
    const s = this.s;
    const f = s.nations[i].faction;
    if (f < 0) return;
    s.nations[i].faction = -1;
    if (s.factions[f].leader === i) {
      const rest = factionMembers(s, f).filter((k) => k !== i);
      if (rest.length) {
        rest.sort((a, b) => s.nations[b].civTotal + s.nations[b].milTotal - s.nations[a].civTotal - s.nations[a].milTotal);
        s.factions[f].leader = rest[0];
      }
    }
  }

  joinFaction(i: number, f: number) {
    const s = this.s;
    const n = s.nations[i];
    if (n.faction === f) return;
    if (n.faction >= 0) this.leaveFaction(i);
    n.faction = f;
    // join the wars of the faction leader
    const leader = s.factions[f].leader;
    for (const e of enemiesOf(s, leader)) {
      for (const x of [i, ...subjectsOf(s, i)]) this.setWar(x, e);
    }
    this.log(`${n.name} joins the ${s.factions[f].name}.`, 'info', [i]);
  }

  createFaction(i: number, name: string, color: string): number {
    const s = this.s;
    s.factions.push({ name, leader: i, color });
    const f = s.factions.length - 1;
    if (s.nations[i].faction >= 0) this.leaveFaction(i);
    s.nations[i].faction = f;
    this.log(`${s.nations[i].name} founds the ${name}.`, 'info', [i]);
    return f;
  }

  /** Would AI nation `who` accept joining faction f (or an invitation from its leader)? */
  acceptsFaction(who: number, f: number): boolean {
    const s = this.s;
    const n = s.nations[who];
    const leader = s.nations[s.factions[f].leader];
    if (!n.alive || n.overlord >= 0) return false;
    if (n.ideology !== leader.ideology && !(n.ideology === 'neutral' && leader.ideology !== 'communist')) return false;
    // threatened nations want friends
    const threat = s.nations.some((x, k) => x.alive && x.major && k !== s.factions[f].leader && x.wargoals.some((w) => w.target === who));
    return threat || s.tension > 40 || leader.major;
  }

  checkSurrender() {
    const s = this.s, m = this.m;
    const N = s.nations.length;
    const total = new Array(N).fill(0), lost = new Array(N).fill(0);
    for (let p = 0; p < m.n; p++) {
      const c = s.core[p];
      if (c < 0) continue;
      const w = s.vp[p] + 1;
      total[c] += w;
      if (s.controller[p] !== c && atWar(s, c, s.controller[p])) lost[c] += w;
    }
    for (let i = 0; i < N; i++) {
      const n = s.nations[i];
      if (!n.alive) continue;
      n.surrender = total[i] ? lost[i] / total[i] : 0;
      n.surrenderLimit = Math.min(0.97, (n.major ? 0.5 : 0.42) + 0.3 * n.stability + (RESIST[n.tag] ?? 0));
      if (!atWarAny(s, i)) continue;
      let owned = 0;
      for (let p = 0; p < m.n; p++) if (s.controller[p] === i) owned++;
      if (owned === 0) {
        this.capitulate(i);
        continue;
      }
      if (n.surrender >= n.surrenderLimit) this.capitulate(i);
    }
  }

  capitulate(i: number) {
    const s = this.s, m = this.m;
    const n = s.nations[i];
    const enemies = enemiesOf(s, i);
    this.log(`${n.name} capitulates!`, 'war', [i, ...enemies]);
    // who gains most
    const gain = new Map<number, number>();
    for (let p = 0; p < m.n; p++) {
      if (s.owner[p] === i && s.controller[p] !== i && atWar(s, i, s.controller[p])) {
        gain.set(s.controller[p], (gain.get(s.controller[p]) ?? 0) + 1);
      }
    }
    // occupied land changes hands, land it occupied goes back
    for (let p = 0; p < m.n; p++) {
      if (s.owner[p] === i && s.controller[p] !== i && atWar(s, i, s.controller[p])) this.transferProvince(p, s.controller[p], true);
      else if (s.controller[p] === i && s.owner[p] !== i) s.controller[p] = s.owner[p];
    }
    s.divisions = s.divisions.filter((d) => d.nation !== i);
    n.training = [];
    for (const e of enemies) s.war[i][e] = s.war[e][i] = -1;
    for (const k of subjectsOf(s, i)) {
      s.nations[k].overlord = -1;
      for (const e of enemiesOf(s, k)) {
        if (enemies.includes(e)) s.war[k][e] = s.war[e][k] = -1;
      }
    }
    if (n.faction >= 0) this.leaveFaction(i);
    n.guarantees = [];
    let left = 0;
    for (let p = 0; p < m.n; p++) if (s.owner[p] === i && s.core[p] === i) left++;
    let top = -1, tv = 0;
    for (const [k, v] of gain) if (v > tv) {
      tv = v;
      top = k;
    }
    if (left < Math.max(1, n.coreCount0 * 0.12) && top >= 0) {
      this.annex(i, top);
    } else {
      n.capitulated = true;
      n.truceUntil = s.hour + DAY * 365 * 2;
      n.stability = 0.4;
      n.warSupport = 0.05;
      if (n.capital < 0 || s.controller[n.capital] !== i) this.moveCapital(i);
    }
    this.indexDivisions();
    this.dirtyMap = true;
    s.supplyDay = -1;
    if (i === s.player) {
      s.gameOver = { text: `${n.name} has capitulated on ${fmtDate(s.hour)}.`, won: false };
    }
  }

  checkGameEnd() {
    const s = this.s;
    if (s.gameOver || s.player < 0) return;
    const p = s.nations[s.player];
    if (!p.alive) {
      s.gameOver = { text: `${p.name} has been wiped off the map.`, won: false };
      return;
    }
    if (s.hour >= DAY * 365 * 12) {
      s.gameOver = { text: `The campaign ends on ${fmtDate(s.hour)}. ${p.name} endures.`, won: true };
    }
  }

  /** Path over land for a division; may end in (or cross) enemy land. A* with a binary heap. */
  findPath(d: Division, to: number, friendlyOnly = false): number[] | null {
    const s = this.s, m = this.m;
    if (d.prov === to) return [];
    if (!canEnter(s, d.nation, to)) return null;
    const pass = friendlyOnly
      ? (q: number) => s.controller[q] === d.nation || isAlly(s, d.nation, s.controller[q])
      : (q: number) => canEnter(s, d.nation, q);
    const n = m.n;
    const g = this.pathG ?? (this.pathG = new Float64Array(n));
    const prev = this.pathPrev ?? (this.pathPrev = new Int32Array(n));
    const stamp = this.pathStamp ?? (this.pathStamp = new Uint32Array(n));
    const run = ++this.pathRun;
    const heapF: number[] = [], heapP: number[] = [];
    const push = (p: number, f: number) => {
      heapF.push(f);
      heapP.push(p);
      let k = heapF.length - 1;
      while (k > 0) {
        const up = (k - 1) >> 1;
        if (heapF[up] <= heapF[k]) break;
        [heapF[up], heapF[k]] = [heapF[k], heapF[up]];
        [heapP[up], heapP[k]] = [heapP[k], heapP[up]];
        k = up;
      }
    };
    const pop = (): number => {
      const top = heapP[0];
      const lf = heapF.pop()!, lp = heapP.pop()!;
      if (heapF.length) {
        heapF[0] = lf;
        heapP[0] = lp;
        let k = 0;
        for (;;) {
          const l = 2 * k + 1, r = l + 1;
          let mn = k;
          if (l < heapF.length && heapF[l] < heapF[mn]) mn = l;
          if (r < heapF.length && heapF[r] < heapF[mn]) mn = r;
          if (mn === k) break;
          [heapF[mn], heapF[k]] = [heapF[k], heapF[mn]];
          [heapP[mn], heapP[k]] = [heapP[k], heapP[mn]];
          k = mn;
        }
      }
      return top;
    };
    const tx = m.vec[to * 3], ty = m.vec[to * 3 + 1], tz = m.vec[to * 3 + 2];
    const h = (p: number) => Math.acos(Math.min(1, Math.max(-1, m.vec[p * 3] * tx + m.vec[p * 3 + 1] * ty + m.vec[p * 3 + 2] * tz))) * 6371;
    stamp[d.prov] = run;
    g[d.prov] = 0;
    prev[d.prov] = -1;
    push(d.prov, h(d.prov));
    let found = false, guard = 0;
    while (heapF.length && guard++ < 60000) {
      const p = pop();
      if (p === to) {
        found = true;
        break;
      }
      const adj = m.adj[p];
      for (let k = 0; k < adj.length; k++) {
        const q = adj[k];
        if (!pass(q)) continue;
        const enemy = atWar(s, d.nation, s.controller[q]) ? 1.3 : 1;
        const c = g[p] + (m.adjDist[p][k] / TERRAIN_MOD[m.terrain[q]].move) * enemy * (m.adjFlag[p][k] & 2 ? 2 : 1);
        if (stamp[q] !== run || c < g[q]) {
          stamp[q] = run;
          g[q] = c;
          prev[q] = p;
          push(q, c + h(q));
        }
      }
    }
    if (!found) return null;
    const path: number[] = [];
    for (let p = to; p !== d.prov && p >= 0; p = prev[p]) path.unshift(p);
    return path;
  }
  pathG: Float64Array | null = null;
  pathPrev: Int32Array | null = null;
  pathStamp: Uint32Array | null = null;
  pathRun = 0;

  /** Orders a land move or, when the target is overseas, a sea transport. Returns a description or an error. */
  order(divs: Division[], to: number): string {
    const s = this.s, m = this.m;
    let land = 0, sea = 0, fail = 0;
    for (const d of divs) {
      if (d.sea) {
        fail++;
        continue;
      }
      const path = this.findPath(d, to);
      if (path) {
        d.path = path;
        d.progress = 0;
        land++;
        continue;
      }
      if (this.seaMove(d, to)) sea++;
      else fail++;
    }
    if (fail && !land && !sea) {
      if (!canEnter(s, divs[0]?.nation ?? 0, to)) return `Cannot enter ${m.name[to]}: not at war with ${s.nations[s.controller[to]].name}.`;
      return `No route to ${m.name[to]}.`;
    }
    return sea ? `${sea} division${sea > 1 ? 's' : ''} embark${sea > 1 ? '' : 's'} for ${m.name[to]}.` : '';
  }

  seaMove(d: Division, to: number): boolean {
    const s = this.s, m = this.m;
    if (!m.coast[to] || !canEnter(s, d.nation, to)) return false;
    // nearest friendly port reachable by land
    let from = -1;
    if (m.coast[d.prov]) from = d.prov;
    else {
      let best = Infinity;
      for (let p = 0; p < m.n; p++) {
        if (!m.coast[p]) continue;
        const c = s.controller[p];
        if (!(c === d.nation || isAlly(s, d.nation, c))) continue;
        const g = greatCircle(m, d.prov, p);
        if (g < best && g < 1500) {
          best = g;
          from = p;
        }
      }
      if (from < 0) return false;
      const path = this.findPath(d, from);
      if (!path) return false;
      // walk to the port first, then embark (simplified: the trip by land is added to the voyage)
      const extra = path.length * 24;
      const km = greatCircle(m, from, to) * 1.25;
      const hours = Math.ceil(km / 22) + extra;
      d.sea = { from, to, hours, total: hours, invade: false };
      d.path = [];
      return true;
    }
    const km = greatCircle(m, from, to) * 1.25;
    const hours = Math.ceil(km / 22) + 12;
    d.sea = { from, to, hours, total: hours, invade: false };
    d.path = [];
    return true;
  }

  atomicCheck(i: number, p: number): string | null {
    const s = this.s;
    const n = s.nations[i];
    if (!n.techs.includes('atom2')) return 'No atomic weapon';
    if (n.atomReady > 0) return `Next weapon ready in ${n.atomReady} days`;
    if (!atWar(s, i, s.controller[p])) return 'Only against an enemy';
    return null;
  }

  atomicStrike(i: number, p: number): string | null {
    const s = this.s;
    const n = s.nations[i];
    const err = this.atomicCheck(i, p);
    if (err) return err;
    s.civ[p] = Math.floor(s.civ[p] / 4);
    s.mil[p] = Math.floor(s.mil[p] / 4);
    s.infra[p] = 1;
    for (const d of [...this.provDivs[p]]) this.destroy(d, 'destroyed by an atomic strike');
    const victim = s.nations[s.owner[p]];
    victim.stability = Math.max(0, victim.stability - 0.25);
    victim.warSupport = Math.max(0, victim.warSupport - 0.3);
    n.atomReady = 180;
    s.tension = 100;
    this.log(`${n.name} uses an atomic weapon on ${this.m.name[p]}.`, 'war', [i, s.owner[p]]);
    return null;
  }

  // utilities for the UI
  provinceSummary(p: number) {
    const s = this.s;
    return {
      owner: s.owner[p], controller: s.controller[p], civ: s.civ[p], mil: s.mil[p], infra: s.infra[p], fort: s.fort[p],
      vp: s.vp[p], oil: s.oilRes[p] + s.refinery[p] * 3, steel: s.steelRes[p], pop: s.ppop[p],
    };
  }
}

export { setupDefaultLines, DIRECTIVES };
export const ALL_ITEMS = ITEMS;
