// Glue between the simulation, the globe and the touch UI.
import * as THREE from 'three';
import type { BuildType, Division, GameEvent, GameState, LogEntry, MapData, UnitType } from '../sim/types.ts';
import { DAY, dateOf, fmtDate } from '../sim/types.ts';
import { Game } from '../sim/sim.ts';
import { BUILDS, SPEEDS, UNITS } from '../sim/rules.ts';
import type { Item } from '../sim/types.ts';
import { atWar, createWorld, factionMembers, isAlly } from '../sim/world.ts';
import { resolveEvent, restorePending } from '../sim/events.ts';
import { aiResearch, balanceLines } from '../sim/ai.ts';
import { NATIONS } from '../sim/scenario.ts';
import type { Globe } from '../render/globe.ts';
import { UnitLayer, MapText, slerp, unitScale } from '../render/units.ts';
import type { FigureKind, MapLabel, Stack } from '../render/units.ts';
import * as P from './panels.ts';
import { ICON } from './icons.ts';
import { btn, chip, esc, num, pct } from './util.ts';

const SAVE_KEY = 'meridian1936.save.';
const TABS: { id: string; label: string; icon: string }[] = [
  { id: 'army', label: 'Army', icon: ICON.army },
  { id: 'industry', label: 'Industry', icon: ICON.industry },
  { id: 'build', label: 'Build', icon: ICON.build },
  { id: 'research', label: 'Research', icon: ICON.research },
  { id: 'politics', label: 'Politics', icon: ICON.politics },
  { id: 'diplomacy', label: 'Diplomacy', icon: ICON.diplomacy },
  { id: 'log', label: 'Log', icon: ICON.log },
];
const MAP_MODES = ['Political', 'Terrain', 'Supply', 'Alliances'];

const BLURB: Record<string, string> = {
  GER: 'A rearming dictatorship in the heart of Europe, hemmed in by France, Poland and Czechoslovakia. Fast, but short of oil.',
  ENG: 'An island empire spanning a quarter of the globe, with the largest navy afloat and a small army.',
  FRA: 'The largest army in western Europe waits behind its eastern fortifications, led by a divided republic.',
  ITA: 'A Mediterranean power already at war in East Africa, dreaming of a new Roman empire.',
  SOV: 'A vast communist state industrialising at a brutal pace, with millions under arms.',
  JAP: 'An island empire with a modern fleet, entrenched in Manchuria and eyeing the rest of China.',
  USA: 'The greatest industrial power on earth, isolationist and almost disarmed.',
};

export class App {
  m: MapData;
  globe: Globe;
  units: UnitLayer;
  text: MapText;
  ui: HTMLElement;
  g: Game | null = null;
  preview: GameState | null = null;
  pickTag: string | null = null;
  speed = 0;
  lastSpeed = 2;
  acc = 0;
  sel = new Set<number>();
  selProv = -1;
  buildMode: BuildType | null = null;
  trainAt = -1;
  sheet: string | null = null;
  diploOpen = -1;
  mapMode = 0;
  modalOpen = false;
  flags: Uint8Array;
  private lastHour = -1;
  private stacksDirty = true;
  private provDirty = true;
  private sheetDirty = true;
  private sheetHtml = '';
  private touchHold = 0;
  private lastScale = 0;
  private hudT = 0;
  private sheetT = 0;
  private quality: 'high' | 'low';
  private el: Record<string, HTMLElement> = {};

  constructor(m: MapData, globe: Globe, quality: 'high' | 'low') {
    this.m = m;
    this.globe = globe;
    this.quality = quality;
    this.ui = document.getElementById('ui')!;
    this.units = new UnitLayer(globe, document.getElementById('ulabels')!);
    this.text = new MapText(globe, document.getElementById('mlabels')!);
    this.flags = new Uint8Array(m.n);
    globe.onTap = (x, y) => this.onTap(x, y);
    globe.onLongPress = (x, y) => this.onLongPress(x, y);
    this.buildDom();
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.g && !this.g.s.gameOver) this.save('auto');
    });
    window.addEventListener('keydown', (e) => {
      if (!this.g || this.modalOpen) return;
      if (e.key === ' ') {
        e.preventDefault();
        this.setSpeed(this.speed ? 0 : this.lastSpeed);
      } else if (/^[1-5]$/.test(e.key)) this.setSpeed(Number(e.key));
      else if (e.key === 'Escape') this.clearSelection();
    });
  }

  // ------------------------------------------------------------------ DOM

  private buildDom() {
    this.ui.innerHTML = `
      <div id="hud" hidden>
        <div class="hrow">
          <button id="me" class="me" data-a="tab" data-x="politics"></button>
          <div id="date" class="date"></div>
          <div class="speed">
            <button id="pause" class="ib" data-a="pause"></button>
            <div id="speeds">${[1, 2, 3, 4, 5].map((k) => `<button data-a="speed" data-x="${k}" aria-label="Speed ${k}"><i></i></button>`).join('')}</div>
          </div>
        </div>
        <div id="res" class="res"></div>
      </div>
      <div id="toasts"></div>
      <div id="fabs" hidden>
        <button class="fab" data-a="modeMenu" aria-label="Map mode">${ICON.layers}</button>
        <button class="fab" data-a="home" aria-label="Capital">${ICON.target}</button>
        <button class="fab" data-a="menu" aria-label="Menu">${ICON.menu}</button>
      </div>
      <div id="modes" class="pop" hidden></div>
      <div id="ctx" hidden></div>
      <section id="sheet" hidden>
        <header><h3 id="stitle"></h3><button class="ib" data-a="closeSheet" aria-label="Close">${ICON.close}</button></header>
        <div id="sbody"></div>
      </section>
      <nav id="nav" hidden>${TABS.map((t) => `<button data-a="tab" data-x="${t.id}">${t.icon}<span>${t.label}</span></button>`).join('')}</nav>
      <div id="modal" hidden><div class="dlg" id="dlg"></div></div>
      <div id="start" hidden></div>
    `;
    for (const id of ['hud', 'me', 'date', 'pause', 'speeds', 'res', 'toasts', 'fabs', 'modes', 'ctx', 'sheet', 'stitle', 'sbody', 'nav', 'modal', 'dlg', 'start']) {
      this.el[id] = document.getElementById(id)!;
    }
    this.ui.addEventListener('click', (e) => {
      const t = (e.target as HTMLElement).closest('[data-a]') as HTMLElement | null;
      if (!t || (t as HTMLButtonElement).disabled) return;
      if (t.tagName === 'INPUT') return;
      e.preventDefault();
      this.act(t.dataset.a!, t.dataset.x, t.dataset.y);
    });
    this.ui.addEventListener('change', (e) => {
      const t = e.target as HTMLElement;
      if (t.dataset?.a) this.act(t.dataset.a, t.dataset.x, t.dataset.y);
    });
    // do not rebuild the sheet under a finger
    this.el.sheet.addEventListener('pointerdown', () => (this.touchHold = performance.now()));
  }

  // ------------------------------------------------------------------ start screen

  showStart() {
    const s = (this.preview = createWorld(this.m, null));
    this.globe.setPalette(s.nations.map((n) => n.color));
    this.globe.setProvinces(s.owner, s.controller, this.flags.fill(0), null);
    this.units.setColors(s.nations.map((n) => n.color));
    this.units.setStacks([]);
    this.text.setLabels(this.nationLabels(s, true));
    this.globe.autoSpin = 4;
    this.globe.flyTo(15, 30, 2.4, 1);
    const hasAuto = !!localStorage.getItem(SAVE_KEY + 'auto'), hasManual = !!localStorage.getItem(SAVE_KEY + 'manual');
    const st = this.el.start;
    st.hidden = false;
    st.innerHTML = `
      <div class="title">
        <h1>MERIDIAN <span>1936</span></h1>
        <p>The world on the brink. Lead any nation through the decade that remade the map.</p>
      </div>
      <div class="startbtns">
        ${hasAuto || hasManual ? btn('Continue', 'continue', { cls: 'pri big' }) : ''}
        ${btn('New campaign', 'newGame', { cls: hasAuto || hasManual ? 'big' : 'pri big' })}
        ${btn('How to play', 'help', { cls: 'big ghost' })}
      </div>
      <p class="credits">Satellite imagery: NASA Blue Marble · Borders: Natural Earth · An original game, not affiliated with any publisher.</p>`;
  }

  showPicker() {
    const st = this.el.start;
    const s = this.preview!;
    const majors = s.nations.map((n, i) => ({ n, i })).filter((x) => x.n.major);
    st.innerHTML = `
      <div class="picker">
        <h2>Choose your nation</h2>
        <p class="hint">Pick a great power, or tap any country on the globe.</p>
        <div class="majors">${majors.map(({ n }) => `<button class="major${this.pickTag === n.tag ? ' on' : ''}" data-a="pick" data-x="${n.tag}">${chip(n.color)}<b>${esc(n.name)}</b></button>`).join('')}</div>
        <div id="pickcard"></div>
        <div class="seg">${btn('Back', 'backStart', { cls: 'ghost' })}</div>
      </div>`;
    this.renderPickCard();
  }

  private renderPickCard() {
    const card = document.getElementById('pickcard');
    if (!card) return;
    const s = this.preview!;
    if (!this.pickTag) {
      card.innerHTML = '';
      return;
    }
    const i = s.nations.findIndex((n) => n.tag === this.pickTag);
    const n = s.nations[i];
    let provs = 0;
    for (let p = 0; p < this.m.n; p++) if (s.owner[p] === i) provs++;
    let civ = 0, mil = 0;
    for (let p = 0; p < this.m.n; p++) if (s.owner[p] === i) {
      civ += s.civ[p];
      mil += s.mil[p];
    }
    const divs = s.divisions.filter((d) => d.nation === i).length;
    const fac = n.faction >= 0 ? s.factions[n.faction].name : n.overlord >= 0 ? `subject of ${s.nations[n.overlord].name}` : 'none';
    card.innerHTML = `<div class="pcard" style="--c:${n.color}">
      <h3>${chip(n.color)}${esc(n.name)}</h3>
      <p>${esc(BLURB[n.tag] ?? `${n.gov}, ${n.ideology}.`)}</p>
      <div class="grid3 small">
        <div class="kv"><span>Government</span><b>${esc(n.gov)}</b></div>
        <div class="kv"><span>Population</span><b>${n.basePop.toFixed(1)} M</b></div>
        <div class="kv"><span>Provinces</span><b>${provs}</b></div>
        <div class="kv"><span>Civilian / arms works</span><b>${civ} / ${mil}</b></div>
        <div class="kv"><span>Divisions</span><b>${divs}</b></div>
        <div class="kv"><span>Alliance</span><b>${esc(fac)}</b></div>
      </div>
      ${n.overlord >= 0 ? '<p class="hint">Subject nations follow their overlord into war.</p>' : ''}
      ${btn(`Play as ${esc(n.name)}`, 'play', { x: n.tag, cls: 'pri big' })}
    </div>`;
  }

  private pickOnGlobe(x: number, y: number) {
    const hit = this.globe.pick(x, y);
    if (!hit || hit.prov < 0 || !this.preview) return;
    const s = this.preview;
    const o = s.owner[hit.prov];
    this.pickTag = s.nations[o].tag;
    for (let p = 0; p < this.m.n; p++) this.flags[p] = s.owner[p] === o ? 2 : 0;
    this.globe.setProvinces(s.owner, s.controller, this.flags, null);
    this.globe.autoSpin = 0;
    if (!document.getElementById('pickcard')) this.showPicker();
    else {
      this.renderPickCard();
      document.querySelectorAll('.major').forEach((b) => b.classList.toggle('on', (b as HTMLElement).dataset.x === this.pickTag));
    }
  }

  newGame(tag: string) {
    const s = createWorld(this.m, tag);
    s.assist = { research: false, production: true, construction: false };
    const g = new Game(s, this.m);
    // a sensible start: lines staffed and research begun; the player can change both
    balanceLines(g, s.player);
    aiResearch(g, s.player);
    this.startGame(g);
    const n = s.nations[s.player];
    this.toast(`You lead ${n.name}. The date is ${fmtDate(s.hour)}.`, 'info');
    this.setSpeed(0);
    setTimeout(() => this.help(true), 300);
  }

  startGame(g: Game) {
    this.g = g;
    this.preview = null;
    this.el.start.hidden = true;
    this.el.start.innerHTML = '';
    for (const id of ['hud', 'nav', 'fabs']) this.el[id].hidden = false;
    this.sel.clear();
    this.selProv = -1;
    this.buildMode = null;
    this.closeSheet();
    this.globe.autoSpin = 0;
    const s = g.s;
    this.units.setColors(s.nations.map((n) => n.color));
    this.applyPalette();
    this.text.setLabels(this.nationLabels(s, false));
    g.dirtyMap = false;
    g.listeners.push((e) => this.onLog(e));
    const cap = s.nations[s.player].capital;
    this.globe.flyTo(this.m.lon[cap], this.m.lat[cap] - 4, 0.55, 1.6);
    this.lastHour = -1;
    this.provDirty = this.stacksDirty = this.sheetDirty = true;
    this.renderHud();
  }

  // ------------------------------------------------------------------ main loop

  frame(dt: number) {
    const g = this.g;
    if (g) {
      const s = g.s;
      const blocked = this.modalOpen || !!s.gameOver;
      if (!blocked && this.speed > 0) {
        this.acc = Math.min(this.acc + dt * SPEEDS[this.speed], 48);
        const t0 = performance.now();
        while (this.acc >= 1 && performance.now() - t0 < 14) {
          const month = dateOf(s.hour).getUTCMonth();
          g.step();
          this.acc -= 1;
          if (dateOf(s.hour).getUTCMonth() !== month) this.save('auto');
          if (s.pendingEvents.some((e) => e.nation === s.player) || s.gameOver) break;
        }
      }
      if (s.hour !== this.lastHour) {
        this.lastHour = s.hour;
        this.provDirty = this.stacksDirty = true;
        if (g.dirtyMap) {
          g.dirtyMap = false;
          this.text.setLabels(this.nationLabels(s, false));
          if (this.mapMode === 3) this.applyPalette();
        }
        if (s.hour % DAY === 0) {
          this.sheetDirty = true;
          if (this.mapMode === 3) this.applyPalette();
        }
      }
      if (!this.modalOpen) {
        const ev = s.pendingEvents.find((e) => e.nation === s.player);
        if (ev) this.showEvent(ev);
        else if (s.gameOver) this.showGameOver();
      }
      if (this.provDirty) this.syncProvinces();
      if (this.stacksDirty) this.syncStacks();
      this.hudT -= dt;
      if (this.hudT <= 0) {
        this.hudT = 0.25;
        this.renderHud();
      }
      this.sheetT -= dt;
      if (this.sheet && (this.sheetDirty || this.sheetT <= 0) && performance.now() - this.touchHold > 700) {
        this.sheetT = 1;
        this.renderSheet();
      }
    }
    this.globe.update(dt);
    const sc = unitScale(this.globe.view.alt);
    if (Math.abs(sc - this.lastScale) / sc > 0.02) {
      this.lastScale = sc;
      this.units.layout();
      if (this.sel.size) this.syncPaths();
    }
    this.units.updateLabels();
    this.text.update();
    this.globe.render();
  }

  // ------------------------------------------------------------------ map sync

  applyPalette() {
    const s = this.g!.s;
    if (this.mapMode === 3) {
      const cols = s.nations.map((n, i) => {
        let r = i;
        while (s.nations[r].overlord >= 0 && r !== s.nations[r].overlord) r = s.nations[r].overlord;
        const f = s.nations[r].faction >= 0 ? s.nations[r].faction : n.faction;
        return f >= 0 ? s.factions[f].color : null;
      });
      this.globe.setPalette(cols);
    } else this.globe.setPalette(s.nations.map((n) => n.color));
  }

  syncProvinces() {
    this.provDirty = false;
    const g = this.g!, s = g.s, me = s.player;
    const f = this.flags;
    f.fill(0);
    if (this.selProv >= 0) f[this.selProv] |= 1;
    if (this.buildMode) {
      for (let p = 0; p < this.m.n; p++) if (s.owner[p] === me && s.controller[p] === me && !g.canBuild(me, this.buildMode, p)) f[p] |= 2;
    }
    for (const d of s.divisions) {
      if (!d.combat) continue;
      if (d.path.length && atWar(s, d.nation, s.controller[d.path[0]])) f[d.path[0]] |= 4;
      else f[d.prov] |= 4;
    }
    let sup: Float32Array | null = null;
    if (this.mapMode === 2) {
      // supply matters on our side of the front and in enemy land
      const raw = g.supply.get(me);
      sup = new Float32Array(this.m.n).fill(NaN);
      if (raw) for (let p = 0; p < this.m.n; p++) {
        const c = s.controller[p];
        if (c === me || isAlly(s, me, c) || atWar(s, me, c)) sup[p] = raw[p];
      }
    }
    this.globe.setProvinces(s.owner, s.controller, f, sup);
  }

  syncStacks() {
    this.stacksDirty = false;
    const g = this.g!, s = g.s, m = this.m, me = s.player;
    const map = new Map<string, Stack & { kinds: Record<string, number>; n: number }>();
    const V = (p: number) => new THREE.Vector3(m.vec[p * 3], m.vec[p * 3 + 1], m.vec[p * 3 + 2]);
    for (const d of s.divisions) {
      let key: string, pos: THREE.Vector3, heading: THREE.Vector3 | null = null;
      if (d.sea) {
        key = `s${d.sea.from}>${d.sea.to}:${d.nation}`;
        const t = 1 - d.sea.hours / Math.max(1, d.sea.total);
        pos = slerp(V(d.sea.from), V(d.sea.to), Math.max(0.03, Math.min(0.97, t)));
        heading = V(d.sea.to);
      } else if (d.path.length) {
        const nx = d.path[0];
        key = `${d.prov}>${nx}:${d.nation}`;
        const k = m.adj[d.prov].indexOf(nx);
        const dist = k >= 0 ? m.adjDist[d.prov][k] : 100;
        const t = Math.min(0.45, d.progress / dist);
        pos = slerp(V(d.prov), V(nx), t + 0.12);
        heading = V(nx);
      } else {
        key = `${d.prov}:${d.nation}`;
        pos = V(d.prov);
      }
      let st = map.get(key);
      if (!st) {
        st = {
          key, nation: d.nation, pos, heading, kind: 'inf', count: 0, str: 0, org: 0, divIds: [], mine: d.nation === me,
          enemy: atWar(s, me, d.nation), combat: false, selected: false, kinds: {}, n: 0,
        };
        map.set(key, st);
      }
      st.count++;
      st.str += d.str;
      st.org += d.org / g.maxOrg(d);
      st.divIds.push(d.id);
      st.combat ||= d.combat;
      st.selected ||= this.sel.has(d.id);
      st.kinds[d.sea ? 'ship' : d.type] = (st.kinds[d.sea ? 'ship' : d.type] ?? 0) + 1;
    }
    const stacks: Stack[] = [];
    const perProv = new Map<string, Stack[]>();
    for (const st of map.values()) {
      st.str /= st.count;
      st.org /= st.count;
      const k = st.kinds;
      st.kind = (k.ship ? 'ship' : k.arm ? 'arm' : k.mot ? 'mot' : (Object.entries(k).sort((a, b) => b[1] - a[1])[0][0])) as FigureKind;
      stacks.push(st);
      const pk = st.key.split(':')[0];
      const arr = perProv.get(pk);
      if (arr) arr.push(st);
      else perProv.set(pk, [st]);
    }
    // spread stacks of several nations in one place
    for (const arr of perProv.values()) {
      if (arr.length < 2) continue;
      const up = arr[0].pos.clone().normalize();
      const e = new THREE.Vector3(0, 1, 0).cross(up).normalize();
      const nn = new THREE.Vector3().crossVectors(up, e);
      arr.forEach((st, i) => {
        const a = (i / arr.length) * Math.PI * 2;
        const r = this.units.scale * 1.7;
        st.pos = st.pos.clone().addScaledVector(e, Math.cos(a) * r).addScaledVector(nn, Math.sin(a) * r).normalize();
      });
    }
    // drop selected ids that no longer exist
    if (this.sel.size) {
      const alive = new Set(s.divisions.map((d) => d.id));
      for (const id of [...this.sel]) if (!alive.has(id)) this.sel.delete(id);
      if (!this.sel.size) this.renderCtx();
    }
    this.units.setStacks(stacks);
    this.syncPaths();
  }

  syncPaths() {
    const g = this.g!, s = g.s, m = this.m;
    const V = (p: number) => new THREE.Vector3(m.vec[p * 3], m.vec[p * 3 + 1], m.vec[p * 3 + 2]);
    const paths: { pts: THREE.Vector3[]; hostile: boolean[] }[] = [];
    const seen = new Set<string>();
    for (const d of s.divisions) {
      if (!this.sel.has(d.id)) continue;
      if (d.sea) {
        const k = `s${d.sea.from}-${d.sea.to}`;
        if (seen.has(k)) continue;
        seen.add(k);
        const t = 1 - d.sea.hours / Math.max(1, d.sea.total);
        paths.push({ pts: [slerp(V(d.sea.from), V(d.sea.to), t), V(d.sea.to)], hostile: [atWar(s, d.nation, s.controller[d.sea.to])] });
        continue;
      }
      if (!d.path.length) continue;
      const k = `${d.prov}:${d.path.join(',')}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const pts = [V(d.prov), ...d.path.map(V)];
      paths.push({ pts, hostile: d.path.map((p) => atWar(s, d.nation, s.controller[p])) });
    }
    this.units.setPaths(paths);
  }

  nationLabels(s: GameState, preview: boolean): MapLabel[] {
    const m = this.m;
    const out: MapLabel[] = [];
    const seen = new Int32Array(m.n).fill(-1);
    const V = (p: number) => new THREE.Vector3(m.vec[p * 3], m.vec[p * 3 + 1], m.vec[p * 3 + 2]);
    // largest connected piece of each nation
    const best = new Map<number, { size: number; sum: THREE.Vector3 }>();
    const hasCore = new Set<number>();
    for (let p = 0; p < m.n; p++) if (s.core[p] >= 0 && s.core[p] === s.owner[p]) hasCore.add(s.owner[p]);
    // a nation is labelled over its home territory, not its largest colony
    const home = (p: number) => !hasCore.has(s.owner[p]) || s.core[p] === s.owner[p];
    for (let p = 0; p < m.n; p++) {
      if (seen[p] >= 0 || !home(p)) continue;
      const o = s.owner[p];
      const stack = [p];
      seen[p] = p;
      let size = 0;
      const sum = new THREE.Vector3();
      while (stack.length) {
        const q = stack.pop()!;
        size++;
        sum.add(V(q));
        for (const r of m.adj[q]) if (seen[r] < 0 && s.owner[r] === o && home(r)) {
          seen[r] = p;
          stack.push(r);
        }
      }
      const b = best.get(o);
      if (!b || size > b.size) best.set(o, { size, sum });
    }
    for (const [o, b] of best) {
      const n = s.nations[o];
      if (b.size < 2 && !n.major) continue;
      out.push({ text: n.name.toUpperCase(), pos: b.sum.normalize(), kind: 'nation', size: b.size, minAlt: preview ? 0 : 0.42, maxAlt: 9 });
    }
    out.sort((a, b) => b.size - a.size);
    const cities: MapLabel[] = [];
    const caps = new Set(s.nations.filter((n) => n.alive).map((n) => n.capital));
    for (let p = 0; p < m.n; p++) {
      const cap = caps.has(p);
      if (!cap && (s.vp[p] < 2 || !m.city[p])) continue;
      cities.push({ text: m.name[p], pos: V(p).multiplyScalar(1.001), kind: cap ? 'capital' : 'city', size: s.vp[p] + (cap ? 30 : 0), minAlt: 0, maxAlt: cap ? 1.3 : 0.25 + s.vp[p] * 0.05 });
    }
    cities.sort((a, b) => b.size - a.size);
    return preview ? out : [...cities, ...out];
  }

  // ------------------------------------------------------------------ input

  onTap(x: number, y: number) {
    if (!this.g) {
      if (this.preview && !this.el.start.querySelector('.title')) this.pickOnGlobe(x, y);
      return;
    }
    if (this.modalOpen) return;
    this.el.modes.hidden = true;
    const g = this.g, s = g.s, me = s.player;
    const hit = this.globe.pick(x, y);
    if (this.buildMode) {
      if (!hit || hit.prov < 0) return;
      const err = g.canBuild(me, this.buildMode, hit.prov);
      if (err) this.toast(err, 'warn');
      else {
        g.queueBuild(me, this.buildMode, hit.prov);
        this.toast(`${BUILDS[this.buildMode].name} queued in ${this.m.name[hit.prov]}.`, 'ok');
        this.provDirty = true;
      }
      this.renderCtx();
      return;
    }
    // own miniatures first
    const st = this.units.pickStack(x, y, (k) => k.mine && k.kind !== 'ship');
    if (st && (!this.sel.size || st.selected)) {
      // tap selects a stack; tapping the selection again clears it
      const allSel = st.divIds.every((id) => this.sel.has(id));
      this.sel.clear();
      if (!allSel) for (const id of st.divIds) this.sel.add(id);
      this.selProv = -1;
      this.afterSelection();
      return;
    }
    if (st && this.sel.size) {
      this.orderTo(this.g.s.divisions.find((d) => d.id === st.divIds[0])!.prov);
      return;
    }
    if (!hit || hit.prov < 0) {
      this.clearSelection();
      return;
    }
    if (this.sel.size) {
      this.orderTo(hit.prov);
      return;
    }
    this.selProv = hit.prov;
    this.provDirty = true;
    this.openSheet('province');
  }

  onLongPress(x: number, y: number) {
    if (!this.g || this.modalOpen) return;
    const st = this.units.pickStack(x, y, (k) => k.mine && k.kind !== 'ship');
    if (st) {
      // add to (or remove from) the selection
      const allSel = st.divIds.every((id) => this.sel.has(id));
      for (const id of st.divIds) {
        if (allSel) this.sel.delete(id);
        else this.sel.add(id);
      }
      navigator.vibrate?.(15);
      this.afterSelection();
      return;
    }
    const hit = this.globe.pick(x, y);
    if (hit && hit.prov >= 0) {
      this.selProv = hit.prov;
      this.provDirty = true;
      this.openSheet('province');
    }
  }

  private afterSelection() {
    this.stacksDirty = true;
    this.provDirty = true;
    if (this.sheet) this.closeSheet();
    this.renderCtx();
  }

  clearSelection() {
    this.sel.clear();
    this.selProv = -1;
    this.buildMode = null;
    this.stacksDirty = this.provDirty = true;
    this.renderCtx();
  }

  private selectedDivs(): Division[] {
    return this.g!.s.divisions.filter((d) => this.sel.has(d.id));
  }

  orderTo(p: number) {
    const g = this.g!;
    const divs = this.selectedDivs().filter((d) => !d.sea);
    if (!divs.length) return;
    const before = divs.map((d) => d.path.join(',') + (d.sea ? 's' : ''));
    const msg = g.order(divs, p);
    let moved = 0;
    divs.forEach((d, k) => {
      if (d.path.join(',') + (d.sea ? 's' : '') !== before[k] || d.sea || d.path.length) {
        d.auto = 0;
        moved++;
      }
    });
    if (msg) this.toast(msg, moved ? 'ok' : 'warn');
    else if (moved) {
      const hostile = atWar(g.s, g.s.player, g.s.controller[p]);
      const verb = hostile ? (moved > 1 ? 'attack' : 'attacks') : moved > 1 ? 'move to' : 'moves to';
      this.toast(`${moved} division${moved > 1 ? 's' : ''} ${verb} ${this.m.name[p]}.`, 'ok');
    }
    this.stacksDirty = true;
    this.renderCtx();
  }

  // ------------------------------------------------------------------ HUD

  renderHud() {
    const g = this.g;
    if (!g) return;
    const s = g.s, n = s.nations[s.player];
    const meHtml = `${chip(n.color)}<b>${esc(n.name)}</b>`;
    if (this.el.me.innerHTML !== meHtml) this.el.me.innerHTML = meHtml;
    const d = dateOf(s.hour);
    this.el.date.innerHTML = `<b>${fmtDate(s.hour)}</b><small>${String(d.getUTCHours()).padStart(2, '0')}:00</small>`;
    this.el.pause.innerHTML = this.speed ? ICON.pause : ICON.play;
    this.el.pause.classList.toggle('paused', !this.speed);
    this.el.speeds.querySelectorAll('button').forEach((b, k) => b.classList.toggle('on', k < (this.speed || this.lastSpeed)));
    this.el.speeds.classList.toggle('dim', !this.speed);
    const used = n.lines.reduce((a, l) => a + l.factories, 0);
    const res = [
      ['🏭', `${n.civFree}<small>/${n.civTotal}</small>`, 'Civilian works free for building / total', 'build'],
      ['⚙️', `${n.milTotal}${n.milTotal > used ? '<small class="warn">!</small>' : ''}`, 'Arms factories', 'industry'],
      ['🪖', num(n.mpPool), 'Manpower available', 'army'],
      ['✦', Math.floor(n.influence).toString(), 'Influence', 'politics'],
      ['⚖️', pct(n.stability), 'Stability', 'politics'],
      ['🎖️', pct(n.warSupport), 'War support', 'politics'],
      ['🛢️', n.oilNeed > n.oil && n.fuel < 500 ? `<span class="warn">${num(n.fuel)}</span>` : num(n.fuel), 'Fuel', 'industry'],
      ['🔫', num(n.stock.arms), 'Infantry arms in stock', 'industry'],
    ];
    const html = res.map(([i, v, t, tab]) => `<button class="pill" data-a="tab" data-x="${tab}" title="${t}"><i>${i}</i>${v}</button>`).join('');
    if (this.el.res.innerHTML !== html) this.el.res.innerHTML = html;
  }

  setSpeed(k: number) {
    this.speed = k;
    if (k) this.lastSpeed = k;
    this.renderHud();
  }

  renderCtx() {
    const c = this.el.ctx;
    const g = this.g;
    if (!g) {
      c.hidden = true;
      return;
    }
    if (this.buildMode) {
      const n = g.s.nations[g.s.player];
      const q = n.builds.filter((b) => b.type === this.buildMode).length;
      c.innerHTML = `<div class="ctxt"><b>${BUILDS[this.buildMode].icon} Placing ${BUILDS[this.buildMode].name}</b><small>Tap a glowing province · ${q} queued</small></div>
        <div class="seg">${btn('Done', 'buildDone', { cls: 'pri' })}</div>`;
      c.hidden = false;
      return;
    }
    const divs = this.selectedDivs();
    if (!divs.length) {
      c.hidden = true;
      return;
    }
    const kinds: Record<string, number> = {};
    let org = 0, str = 0;
    const auto = [0, 0, 0];
    for (const d of divs) {
      kinds[d.type] = (kinds[d.type] ?? 0) + 1;
      org += d.org / g.maxOrg(d);
      str += d.str;
      auto[d.auto]++;
    }
    const am = auto.indexOf(Math.max(...auto));
    const ks = Object.entries(kinds).map(([k, v]) => `${UNITS[k as UnitType].short} ×${v}`).join(' · ');
    c.innerHTML = `<div class="ctxt"><b>${divs.length} division${divs.length > 1 ? 's' : ''}</b><small>${ks} · org ${pct(org / divs.length)} · str ${pct(str / divs.length)}</small>
      <small class="hint">Tap a province to move or attack · hold another miniature to add it</small></div>
      <div class="seg wrap ctxb">${btn('Manual', 'selAuto', { x: 0, cls: am === 0 ? 'on' : '' })}${btn('Hold', 'selAuto', { x: 1, cls: am === 1 ? 'on' : '' })}${btn('Attack', 'selAuto', { x: 2, cls: am === 2 ? 'on' : '' })}${btn('Stop', 'selStop')}${btn('✕', 'deselect', { cls: 'x' })}</div>`;
    c.hidden = !!this.sheet;
  }

  // ------------------------------------------------------------------ sheet

  openSheet(name: string) {
    if (this.sheet === name && name !== 'province') {
      this.closeSheet();
      return;
    }
    if (name !== 'army') this.trainAt = name === 'province' ? this.trainAt : -1;
    this.sheet = name;
    this.buildMode = null;
    this.el.sheet.hidden = false;
    this.el.sheet.classList.remove('in');
    void this.el.sheet.offsetWidth;
    this.el.sheet.classList.add('in');
    this.el.sbody.scrollTop = 0;
    this.sheetHtml = '';
    this.el.nav.querySelectorAll('button').forEach((b) => b.classList.toggle('on', (b as HTMLElement).dataset.x === name));
    this.renderSheet();
    this.renderCtx();
  }

  closeSheet() {
    if (this.sheet === 'province') {
      this.selProv = -1;
      this.provDirty = true;
    }
    this.sheet = null;
    this.el.sheet.hidden = true;
    this.el.nav.querySelectorAll('button').forEach((b) => b.classList.remove('on'));
    this.renderCtx();
  }

  renderSheet() {
    this.sheetDirty = false;
    if (!this.g || !this.sheet) return;
    let title = '', html = '';
    switch (this.sheet) {
      case 'army': title = 'Army'; html = P.armyPanel(this); break;
      case 'industry': title = 'Industry'; html = P.industryPanel(this); break;
      case 'build': title = 'Construction'; html = P.buildPanel(this); break;
      case 'research': title = 'Research'; html = P.researchPanel(this); break;
      case 'politics': title = 'Politics'; html = P.politicsPanel(this); break;
      case 'diplomacy': title = 'Diplomacy'; html = P.diplomacyPanel(this); break;
      case 'log': title = 'Chronicle'; html = P.logPanel(this); break;
      case 'province':
        if (this.selProv < 0) return this.closeSheet();
        title = esc(this.m.name[this.selProv]) + `<small>${esc(this.m.regions[this.m.region[this.selProv]])}</small>`;
        html = P.provincePanel(this, this.selProv);
        break;
    }
    if (this.el.stitle.innerHTML !== title) this.el.stitle.innerHTML = title;
    if (html !== this.sheetHtml) {
      this.sheetHtml = html;
      const top = this.el.sbody.scrollTop;
      this.el.sbody.innerHTML = html;
      this.el.sbody.scrollTop = top;
    }
  }

  // ------------------------------------------------------------------ actions

  trainSpot(): number {
    const s = this.g!.s, me = s.player;
    if (this.trainAt >= 0 && s.controller[this.trainAt] === me) return this.trainAt;
    return s.nations[me].capital;
  }

  trainSpotName(): string {
    return this.m.name[this.trainSpot()] ?? '—';
  }

  justifyCheck(k: number): string | null {
    const s = this.g!.s, me = s.player, A = s.nations[me];
    if (isAlly(s, me, k)) return 'Not against an ally';
    if (A.overlord >= 0) return 'Your overlord decides on war';
    if (A.ideology === 'democratic' && s.tension < 35) return 'Democracies need 35% world tension';
    if (A.influence < 50) return 'Needs 50 influence';
    return null;
  }

  guaranteeCheck(k: number): string | null {
    const s = this.g!.s, me = s.player, n = s.nations[me], x = s.nations[k];
    if (n.guarantees.includes(k)) return null;
    if (x.major) return 'Only minor nations';
    if (x.capitulated) return 'Capitulated';
    if (atWar(s, me, k)) return 'At war with them';
    if (n.influence < 50) return 'Needs 50 influence';
    return null;
  }

  peaceCheck(k: number, cede: boolean): string | null {
    const s = this.g!.s, me = s.player, A = s.nations[me], B = s.nations[k];
    if (!atWar(s, me, k)) return 'Not at war';
    if (B.overlord >= 0) return `Negotiate with ${s.nations[B.overlord].name}`;
    if (B.faction >= 0 && s.factions[B.faction].leader !== k && factionMembers(s, B.faction).some((x) => x !== k && atWar(s, me, x))) {
      return `Their alliance fights on; talk to ${s.nations[s.factions[B.faction].leader].name}`;
    }
    const days = (s.hour - s.war[me][k]) / DAY;
    if (days < 60) return `Too soon: the war is ${Math.floor(days)} days old`;
    if (cede) return B.surrender > 0.3 && B.surrender > A.surrender + 0.2 ? null : 'They are not beaten enough';
    if (B.surrender > A.surrender + 0.12) return null;
    if (days > 365 && A.surrender < 0.1 && B.surrender < 0.1 && !B.major) return null;
    return 'They expect to win';
  }

  private bestBuildSpot(t: BuildType): number {
    const g = this.g!, s = g.s, m = this.m, me = s.player;
    let best = -1, bv = -1e9;
    for (let p = 0; p < m.n; p++) {
      if (s.owner[p] !== me || s.controller[p] !== me || g.canBuild(me, t, p)) continue;
      let v = 0;
      const queued = s.nations[me].builds.filter((b) => b.prov === p).length;
      if (t === 'civ' || t === 'mil' || t === 'refinery') v = s.infra[p] * 2 + s.vp[p] + (s.civ[p] + s.mil[p]) * 0.5 - (s.colony[p] ? 8 : 0) - queued * 3;
      else if (t === 'infra') v = s.vp[p] + s.civ[p] + s.mil[p] - s.infra[p] * 4 - queued * 5;
      else {
        const border = m.adj[p].some((q) => s.owner[q] !== me && !isAlly(s, me, s.owner[q]));
        v = (border ? 10 : -20) + s.vp[p] - s.fort[p] * 3 - queued * 5 + m.adj[p].filter((q) => atWar(s, me, s.controller[q])).length * 5;
      }
      if (v > bv) {
        bv = v;
        best = p;
      }
    }
    return best;
  }

  act(a: string, x?: string, y?: string) {
    const g = this.g;
    const ix = x !== undefined ? Number(x) : -1;
    // actions available before a game exists
    switch (a) {
      case 'newGame': this.pickTag = null; this.showPicker(); return;
      case 'backStart': this.pickTag = null; this.flags.fill(0); this.showStart(); return;
      case 'pick': {
        this.pickTag = x!;
        const s = this.preview!;
        const i = s.nations.findIndex((n) => n.tag === x);
        for (let p = 0; p < this.m.n; p++) this.flags[p] = s.owner[p] === i ? 2 : 0;
        this.globe.setProvinces(s.owner, s.controller, this.flags, null);
        this.globe.autoSpin = 0;
        const c = s.nations[i].capital;
        this.globe.flyTo(this.m.lon[c], this.m.lat[c], 1.3, 1.5);
        this.showPicker();
        return;
      }
      case 'play': this.newGame(x!); return;
      case 'continue': this.load(localStorage.getItem(SAVE_KEY + 'manual') && this.newerSave() === 'manual' ? 'manual' : 'auto'); return;
      case 'help': this.help(false); return;
      case 'closeModal': this.closeModal(); return;
      case 'loadSlot': this.closeModal(); this.load(x!); return;
      case 'quality':
        localStorage.setItem('meridian1936.quality', x!);
        if (this.g) this.save('auto');
        location.reload();
        return;
    }
    if (!g) return;
    const s = g.s, me = s.player, n = s.nations[me];
    switch (a) {
      case 'tab': this.openSheet(x!); break;
      case 'closeSheet': this.closeSheet(); break;
      case 'pause': this.setSpeed(this.speed ? 0 : this.lastSpeed); break;
      case 'speed': this.setSpeed(ix); break;
      case 'home': {
        const c = n.capital;
        this.globe.flyTo(this.m.lon[c], this.m.lat[c] - 3, 0.5);
        break;
      }
      case 'modeMenu': {
        const el = this.el.modes;
        el.innerHTML = MAP_MODES.map((t, k) => btn(t, 'mode', { x: k, cls: k === this.mapMode ? 'on' : '' })).join('');
        el.hidden = !el.hidden;
        break;
      }
      case 'mode':
        this.mapMode = ix;
        this.globe.setMode(ix === 3 ? 0 : ix);
        this.applyPalette();
        this.provDirty = true;
        this.el.modes.hidden = true;
        this.toast(`${MAP_MODES[ix]} map`, 'info');
        break;
      case 'menu': this.menu(); break;
      case 'save':
        this.save('manual');
        this.toast('Game saved.', 'ok');
        this.closeModal();
        break;
      case 'loadMenu': this.loadMenu(); break;
      case 'quit':
        this.closeModal();
        this.save('auto');
        location.reload();
        break;
      case 'eventOpt': {
        const ev = s.pendingEvents.find((e) => e.id === x);
        if (ev) resolveEvent(g, ev.id, Number(y));
        this.closeModal();
        this.provDirty = this.stacksDirty = true;
        g.dirtyMap = true;
        break;
      }
      case 'confirmWar': {
        this.closeModal();
        g.declareWar(me, ix);
        this.stacksDirty = this.provDirty = true;
        break;
      }
      case 'confirmAtom': {
        this.closeModal();
        const err = g.atomicStrike(me, ix);
        if (err) this.toast(err, 'warn');
        break;
      }
      // army
      case 'train': {
        const t = x as UnitType;
        const err = g.canTrain(me, t);
        if (err) this.toast(err, 'warn');
        else {
          g.train(me, t, this.trainSpot());
          this.toast(`${UNITS[t].name} in training at ${this.trainSpotName()}.`, 'ok');
        }
        break;
      }
      case 'cancelTrain': {
        const t = n.training[ix];
        if (!t) break;
        const u = UNITS[t.type];
        for (const [it, c] of Object.entries(u.cost) as [Item, number][]) n.stock[it] += c;
        n.mpPool += u.manpower;
        n.mpUsed -= u.manpower;
        n.training.splice(ix, 1);
        break;
      }
      case 'armyAuto':
        for (const d of s.divisions) if (d.nation === me) {
          if (ix > 0 && d.auto === 0) d.path = [];
          d.auto = ix;
        }
        this.toast(`All divisions: ${['manual orders', 'hold the fronts', 'attack where the odds are good'][ix]}.`, 'ok');
        break;
      case 'stackSel': {
        const sea = y === '1';
        this.sel.clear();
        for (const d of s.divisions) {
          if (d.nation !== me) continue;
          if (sea ? d.sea?.to === ix : !d.sea && d.prov === ix) this.sel.add(d.id);
        }
        this.closeSheet();
        this.globe.flyTo(this.m.lon[ix], this.m.lat[ix] - 1.5, Math.min(this.globe.view.alt, 0.35));
        this.afterSelection();
        break;
      }
      case 'selectHere':
        this.sel.clear();
        for (const d of g.provDivs[ix] ?? []) if (d.nation === me) this.sel.add(d.id);
        this.selProv = -1;
        this.closeSheet();
        this.afterSelection();
        break;
      case 'trainHere':
        this.trainAt = ix;
        this.selProv = -1;
        this.provDirty = true;
        this.openSheet('army');
        break;
      case 'selAuto':
        for (const d of this.selectedDivs()) {
          if (ix > 0) d.path = [];
          d.auto = ix;
        }
        this.toast(['Manual orders.', 'Holding the front.', 'Attacking where the odds are good.'][ix], 'ok');
        this.renderCtx();
        break;
      case 'selStop':
        for (const d of this.selectedDivs()) {
          d.path = [];
          d.auto = 0;
        }
        this.stacksDirty = true;
        this.renderCtx();
        break;
      case 'deselect': this.clearSelection(); break;
      // industry
      case 'line': {
        const l = n.lines.find((q) => q.item === x);
        if (!l) break;
        const used = n.lines.reduce((acc, q) => acc + q.factories, 0);
        const max = Math.max(l.factories, n.milTotal - (used - l.factories));
        l.factories = Math.max(0, Math.min(max, l.factories + Number(y)));
        break;
      }
      case 'autotrade': n.autoTrade = !n.autoTrade; break;
      case 'assist': {
        const a = (s.assist ??= { research: false, production: false, construction: false });
        const k = x as 'research' | 'production' | 'construction';
        a[k] = !a[k];
        if (a[k]) {
          if (k === 'research') aiResearch(g, me);
          if (k === 'production') balanceLines(g, me);
        }
        break;
      }
      case 'balance': balanceLines(g, me); break;
      // construction
      case 'buildMode':
        this.closeSheet();
        this.buildMode = x as BuildType;
        this.provDirty = true;
        this.renderCtx();
        this.globe.flyTo(this.m.lon[n.capital], this.m.lat[n.capital] - 2, Math.max(0.45, Math.min(this.globe.view.alt, 0.9)));
        break;
      case 'buildDone': this.buildMode = null; this.provDirty = true; this.renderCtx(); break;
      case 'buildAuto': {
        const p = this.bestBuildSpot(x as BuildType);
        if (p < 0) this.toast('No suitable province.', 'warn');
        else {
          g.queueBuild(me, x as BuildType, p);
          this.toast(`${BUILDS[x as BuildType].name} queued in ${this.m.name[p]}.`, 'ok');
        }
        break;
      }
      case 'buildHere': {
        const err = g.canBuild(me, x as BuildType, Number(y));
        if (err) this.toast(err, 'warn');
        else {
          g.queueBuild(me, x as BuildType, Number(y));
          this.toast(`${BUILDS[x as BuildType].name} queued.`, 'ok');
        }
        break;
      }
      case 'cancelBuild': n.builds.splice(ix, 1); break;
      // research
      case 'research':
        if (!g.startResearch(me, x!)) this.toast('No free research slot.', 'warn');
        break;
      case 'cancelResearch': n.research.splice(ix, 1); break;
      // politics
      case 'law': {
        const err = g.setLaw(me, x as 'economy' | 'draft', Number(y));
        if (err) this.toast(err, 'warn');
        break;
      }
      case 'directive': {
        const err = g.useDirective(me, x!);
        if (err) this.toast(err, 'warn');
        else this.stacksDirty = true;
        break;
      }
      // diplomacy
      case 'diploOpen': this.diploOpen = this.diploOpen === ix ? -1 : ix; break;
      case 'diploFor':
        this.diploOpen = ix;
        this.selProv = -1;
        this.openSheet('diplomacy');
        break;
      case 'flyNation': {
        const c = s.nations[ix].capital;
        this.closeSheet();
        if (c >= 0) this.globe.flyTo(this.m.lon[c], this.m.lat[c], 0.7);
        break;
      }
      case 'justify': {
        const err = g.justify(me, ix);
        if (err) this.toast(err, 'warn');
        else this.toast(`Justifying war against ${s.nations[ix].name}.`, 'ok');
        break;
      }
      case 'declare': {
        const err = g.canDeclareWar(me, ix);
        if (err) {
          this.toast(err, 'warn');
          break;
        }
        const allies = factionMembers(s, s.nations[ix].faction).filter((k) => k !== ix).map((k) => s.nations[k].name);
        const guar = s.nations.filter((q, k) => k !== me && q.alive && q.guarantees.includes(ix)).map((q) => q.name);
        this.modal(`<h3>Declare war on ${esc(s.nations[ix].name)}?</h3>
          <p>${allies.length ? `Their allies will join: ${esc(allies.join(', '))}. ` : ''}${guar.length ? `Guaranteed by: ${esc(guar.join(', '))}. ` : ''}World tension will rise.</p>
          <div class="seg">${btn('Declare war', 'confirmWar', { x: ix, cls: 'danger' })}${btn('Cancel', 'closeModal', { cls: 'ghost' })}</div>`);
        break;
      }
      case 'guarantee': {
        if (n.guarantees.includes(ix)) n.guarantees = n.guarantees.filter((k) => k !== ix);
        else {
          const err = this.guaranteeCheck(ix);
          if (err) {
            this.toast(err, 'warn');
            break;
          }
          n.influence -= 50;
          n.guarantees.push(ix);
          g.log(`${n.name} guarantees the independence of ${s.nations[ix].name}.`, 'info', [me, ix]);
        }
        break;
      }
      case 'invite': {
        if (n.influence < 25) break;
        n.influence -= 25;
        if (g.acceptsFaction(ix, n.faction)) g.joinFaction(ix, n.faction);
        else this.toast(`${s.nations[ix].name} declines.`, 'warn');
        this.stacksDirty = this.provDirty = true;
        if (this.mapMode === 3) this.applyPalette();
        break;
      }
      case 'askJoin': {
        if (g.acceptsFaction(me, ix)) {
          g.joinFaction(me, ix);
          this.toast(`You join the ${s.factions[ix].name}.`, 'ok');
        } else this.toast(`The ${s.factions[ix].name} turns you down.`, 'warn');
        if (this.mapMode === 3) this.applyPalette();
        break;
      }
      case 'leaveFaction': g.leaveFaction(me); if (this.mapMode === 3) this.applyPalette(); break;
      case 'foundFaction':
        n.influence -= 50;
        g.createFaction(me, `${n.name} Pact`, n.color);
        if (this.mapMode === 3) this.applyPalette();
        break;
      case 'peace': {
        const cede = y === 'cede';
        const err = this.peaceCheck(ix, cede);
        if (err) {
          this.toast(err, 'warn');
          break;
        }
        if (cede) {
          for (let p = 0; p < this.m.n; p++) {
            const o = s.owner[p];
            if (s.controller[p] === me && (o === ix || s.nations[o].overlord === ix)) g.transferProvince(p, me, true);
          }
        }
        g.makePeace(me, ix);
        g.indexDivisions();
        this.stacksDirty = this.provDirty = true;
        g.dirtyMap = true;
        break;
      }
      case 'atom':
        this.modal(`<h3>Use an atomic weapon on ${esc(this.m.name[ix])}?</h3><p>The city's industry and every division there will be destroyed. The world will not forget.</p>
          <div class="seg">${btn('Strike', 'confirmAtom', { x: ix, cls: 'danger' })}${btn('Cancel', 'closeModal', { cls: 'ghost' })}</div>`);
        break;
    }
    this.sheetDirty = true;
    this.touchHold = 0;
    if (this.sheet) this.renderSheet();
    this.renderHud();
  }

  // ------------------------------------------------------------------ modals and toasts

  modal(html: string) {
    this.el.dlg.innerHTML = html;
    this.el.modal.hidden = false;
    this.modalOpen = true;
  }

  closeModal() {
    this.el.modal.hidden = true;
    this.modalOpen = false;
  }

  showEvent(ev: GameEvent) {
    this.modal(`<div class="event"><small>${fmtDate(this.g!.s.hour)}</small><h3>${esc(ev.title)}</h3><p>${esc(ev.text)}</p>
      <div class="opts">${ev.options.map((o, k) => btn(esc(o), 'eventOpt', { x: ev.id, y: k, cls: k === 0 ? 'pri' : '' })).join('')}</div></div>`);
  }

  showGameOver() {
    const go = this.g!.s.gameOver!;
    this.speed = 0;
    localStorage.removeItem(SAVE_KEY + 'auto');
    this.modal(`<div class="event"><h3>${go.won ? 'The campaign is over' : 'Defeat'}</h3><p>${esc(go.text)}</p>
      <div class="opts">${btn('Back to the main menu', 'quit', { cls: 'pri' })}</div></div>`);
  }

  menu() {
    const auto = this.saveInfo('auto'), manual = this.saveInfo('manual');
    this.modal(`<h3>Menu</h3>
      <div class="opts">
        ${btn('Resume', 'closeModal', { cls: 'pri' })}
        ${btn('Save game', 'save')}
        ${btn('Load game', 'loadMenu', { why: auto || manual ? null : 'No saved games' })}
        ${btn('How to play', 'help')}
        ${btn(`Graphics: ${this.quality === 'high' ? 'High' : 'Battery saver'} (tap to switch)`, 'quality', { x: this.quality === 'high' ? 'low' : 'high' })}
        ${btn('Main menu', 'quit', { cls: 'ghost' })}
      </div>`);
  }

  loadMenu() {
    const auto = this.saveInfo('auto'), manual = this.saveInfo('manual');
    this.modal(`<h3>Load game</h3><div class="opts">
      ${manual ? btn(`Saved game · ${manual}`, 'loadSlot', { x: 'manual' }) : ''}
      ${auto ? btn(`Autosave · ${auto}`, 'loadSlot', { x: 'auto' }) : ''}
      ${btn('Cancel', 'closeModal', { cls: 'ghost' })}</div>`);
  }

  help(first: boolean) {
    this.modal(`<div class="help"><h3>${first ? 'Your orders' : 'How to play'}</h3>
      <ul>
        <li><b>Globe:</b> drag to turn, pinch to zoom; up close the camera tilts toward the horizon.</li>
        <li><b>Time:</b> ▶ starts the clock; the five bars set the speed. Events pause the game.</li>
        <li><b>Divisions:</b> tap a miniature to select it, hold another to add it, then tap a province to move or attack. Red arrows mean an attack.</li>
        <li><b>Let generals fight:</b> in Army choose “Hold front” or “Attack” and the staff runs the fronts for you.</li>
        <li><b>Economy:</b> civilian works build (Build), arms factories fill production lines (Industry), and equipment plus manpower trains divisions (Army).</li>
        <li><b>War:</b> justify a war goal in Diplomacy, then declare. Take enough victory points and the enemy capitulates.</li>
      </ul>
      ${first ? '<p class="hint">The game is paused. Press ▶ when you are ready.</p>' : ''}
      <div class="opts">${btn(first ? 'To work' : 'Close', 'closeModal', { cls: 'pri' })}</div></div>`);
  }

  toast(text: string, kind: 'ok' | 'warn' | 'info' | 'war' | 'peace' | 'event' | 'tech' | 'battle') {
    const t = document.createElement('div');
    t.className = `toast ${kind}`;
    t.textContent = text;
    const box = this.el.toasts;
    box.appendChild(t);
    while (box.children.length > 3) box.firstChild!.remove();
    setTimeout(() => t.classList.add('out'), 3800);
    setTimeout(() => t.remove(), 4300);
  }

  private onLog(e: LogEntry) {
    const s = this.g!.s;
    const mine = e.nations?.includes(s.player);
    if (mine || e.kind === 'war' || e.kind === 'peace' || e.kind === 'event') this.toast(e.text, e.kind);
    if (this.sheet === 'log') this.sheetDirty = true;
    if (e.kind === 'war' || e.kind === 'peace') {
      this.provDirty = this.stacksDirty = true;
      if (this.mapMode === 3) this.applyPalette();
    }
  }

  // ------------------------------------------------------------------ saving

  save(slot: 'auto' | 'manual') {
    if (!this.g) return;
    try {
      localStorage.setItem(SAVE_KEY + slot, JSON.stringify(this.g.s));
      localStorage.setItem(SAVE_KEY + slot + '.meta', JSON.stringify({ when: Date.now(), date: fmtDate(this.g.s.hour), nation: this.g.s.nations[this.g.s.player].name }));
    } catch {
      this.toast('Saving failed: the browser storage is full.', 'warn');
    }
  }

  saveInfo(slot: string): string | null {
    const meta = localStorage.getItem(SAVE_KEY + slot + '.meta');
    if (!meta || !localStorage.getItem(SAVE_KEY + slot)) return null;
    const m = JSON.parse(meta) as { date: string; nation: string };
    return `${m.nation}, ${m.date}`;
  }

  newerSave(): 'auto' | 'manual' {
    const t = (k: string) => (JSON.parse(localStorage.getItem(SAVE_KEY + k + '.meta') ?? '{"when":0}') as { when: number }).when;
    return t('manual') > t('auto') ? 'manual' : 'auto';
  }

  load(slot: string) {
    const raw = localStorage.getItem(SAVE_KEY + slot);
    if (!raw) return;
    try {
      const s = JSON.parse(raw) as GameState;
      if (s.nations.length !== NATIONS.length) throw new Error('old save');
      const g = new Game(s, this.m);
      restorePending(g);
      this.startGame(g);
      this.setSpeed(0);
      this.toast(`Loaded: ${s.nations[s.player].name}, ${fmtDate(s.hour)}.`, 'ok');
    } catch (err) {
      console.error(err);
      this.toast('This save cannot be loaded.', 'warn');
    }
  }
}

