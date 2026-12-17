// The bottom-sheet panels. Each returns an HTML string; buttons carry data-a actions handled in app.ts.
import type { App } from './app.ts';
import type { BuildType, Item, UnitType } from '../sim/types.ts';
import { TERRAIN, ITEMS, fmtDate, DAY } from '../sim/types.ts';
import { BUILDS, DIRECTIVES, DRAFT_LAWS, ECONOMY_LAWS, ITEM_INFO, TECHS, TECH_BY_ID, UNITS, LAW_COST } from '../sim/rules.ts';
import { atWar, isAlly, factionMembers, root, recruitable } from '../sim/world.ts';
import { bar, btn, chip, esc, num, pct, row } from './util.ts';

const UNIT_ORDER: UnitType[] = ['inf', 'mtn', 'mot', 'arm', 'gar'];
const AUTO_NAMES = ['Manual', 'Hold front', 'Attack'];

function nationName(app: App, i: number): string {
  const n = app.g!.s.nations[i];
  return `${chip(n.color)}${esc(n.name)}`;
}

// ------------------------------------------------------------------ army

export function armyPanel(app: App): string {
  const g = app.g!, s = g.s, me = s.player, n = s.nations[me];
  const mine = s.divisions.filter((d) => d.nation === me);
  const autoCount = [0, 0, 0];
  for (const d of mine) autoCount[d.auto]++;
  const dom = autoCount.indexOf(Math.max(...autoCount));
  let h = `<div class="grid3">
    ${row('Divisions', String(mine.length))}
    ${row('In training', String(n.training.length))}
    ${row('Manpower', num(n.mpPool))}
  </div>
  <div class="grid3 small">
    ${ITEMS.filter((it) => it !== 'ships').map((it) => row(ITEM_INFO[it].name, num(n.stock[it]))).join('')}
    ${row('Warships', num(n.stock.ships))}
  </div>
  <h4>Orders for the whole army</h4>
  <div class="seg">${[0, 1, 2].map((k) => btn(AUTO_NAMES[k], 'armyAuto', { x: k, cls: k === dom ? 'on' : '' })).join('')}</div>
  <p class="hint">“Hold front” lets your generals man the fronts and coasts; “Attack” also lets them push where the odds are good. Orders you give a division yourself switch it to manual.</p>
  <h4>Train new divisions <small>at ${esc(app.trainSpotName())}</small></h4>
  <div class="cards">`;
  for (const t of UNIT_ORDER) {
    const u = UNITS[t];
    if (u.needs && !n.techs.includes(u.needs)) continue;
    const cost = Object.entries(u.cost).map(([it, c]) => `${c} ${ITEM_INFO[it as Item].name.toLowerCase()}`).join(', ');
    h += `<div class="card"><b>${u.name}</b><small>${num(u.manpower)} men · ${cost} · ${u.days} days</small>
      <small>Attack ${u.soft} / ${u.hard} · Defense ${u.def} · Speed ${u.speed} km/h</small>
      ${btn('Train', 'train', { x: t, why: g.canTrain(me, t) })}</div>`;
  }
  h += `</div>`;
  if (n.training.length) {
    h += `<h4>In training</h4>`;
    n.training.forEach((t, k) => {
      h += `<div class="line"><span>${UNITS[t.type].name} <small>${esc(app.m.name[t.prov])}</small></span>${bar(1 - t.days / t.total)}<small>${t.days} d</small>${btn('✕', 'cancelTrain', { x: k, cls: 'x' })}</div>`;
    });
  }
  // formations by location
  const groups = new Map<string, { prov: number; ids: number[]; org: number; str: number; combat: boolean; kinds: Record<string, number>; auto: number[]; sea: boolean }>();
  for (const d of mine) {
    const key = d.sea ? `sea${d.sea.to}` : String(d.prov);
    let gr = groups.get(key);
    if (!gr) groups.set(key, (gr = { prov: d.sea ? d.sea.to : d.prov, ids: [], org: 0, str: 0, combat: false, kinds: {}, auto: [0, 0, 0], sea: !!d.sea }));
    gr.ids.push(d.id);
    gr.org += d.org / g.maxOrg(d);
    gr.str += d.str;
    gr.combat ||= d.combat;
    gr.kinds[d.type] = (gr.kinds[d.type] ?? 0) + 1;
    gr.auto[d.auto]++;
  }
  const list = [...groups.values()].sort((a, b) => Number(b.combat) - Number(a.combat) || b.ids.length - a.ids.length);
  h += `<h4>Formations <small>${list.length} locations</small></h4>`;
  for (const gr of list.slice(0, 80)) {
    const kinds = Object.entries(gr.kinds).map(([k, c]) => `${UNITS[k as UnitType].short} ×${c}`).join(', ');
    const am = gr.auto.indexOf(Math.max(...gr.auto));
    h += `<div class="frow${gr.combat ? ' fight' : ''}" data-a="stackSel" data-x="${gr.prov}" data-y="${gr.sea ? 1 : 0}">
      <div><b>${gr.sea ? '⚓ to ' : ''}${esc(app.m.name[gr.prov])}</b> <small>${gr.ids.length} div · ${kinds}</small></div>
      <div class="bars"><small>Org</small>${bar(gr.org / gr.ids.length, 'org')}<small>Str</small>${bar(gr.str / gr.ids.length, 'str')}<small class="am">${AUTO_NAMES[am]}</small></div>
    </div>`;
  }
  if (list.length > 80) h += `<p class="hint">…and ${list.length - 80} more locations.</p>`;
  return h;
}

// ------------------------------------------------------------------ industry

export function industryPanel(app: App): string {
  const g = app.g!, s = g.s, me = s.player, n = s.nations[me];
  const used = n.lines.reduce((a, l) => a + l.factories, 0);
  const law = ECONOMY_LAWS[n.economyLaw];
  const outMul = (1 + g.f(me, 'output')) * law.output * (1 - n.bombDamage);
  let h = `<div class="grid3">
    ${row('Arms factories', String(n.milTotal))}
    ${row('Unassigned', `<span class="${n.milTotal - used > 0 ? 'warn' : ''}">${Math.max(0, n.milTotal - used)}</span>`)}
    ${row('Output', pct(outMul))}
  </div>
  <label class="toggle"><input type="checkbox" data-a="assist" data-x="production" ${s.assist?.production ? 'checked' : ''}> Ministers manage the lines (rebalanced monthly)</label>
  <h4>Production lines <small>${btn('Balance now', 'balance', { cls: 'x' })}</small></h4>`;
  for (const l of n.lines) {
    const info = ITEM_INFO[l.item];
    if (info.needs && !n.techs.includes(info.needs)) continue;
    const perDay = (l.factories * 4.5 * l.eff * outMul) / (info.cost * 10);
    h += `<div class="pline">
      <div><b>${info.icon} ${info.name}</b><small>stock ${num(n.stock[l.item])} · ${perDay >= 1 ? perDay.toFixed(1) : perDay.toFixed(2)}/day · efficiency ${pct(l.eff)}</small>${bar(l.eff)}</div>
      <div class="stepper">${btn('−5', 'line', { x: l.item, y: -5 })}${btn('−', 'line', { x: l.item, y: -1 })}<b>${l.factories}</b>${btn('+', 'line', { x: l.item, y: 1 })}${btn('+5', 'line', { x: l.item, y: 5 })}</div>
    </div>`;
  }
  h += `<h4>Resources & trade</h4>
  <div class="grid2">
    ${row('Oil', `${n.oil.toFixed(0)} / need ${n.oilNeed}`)}
    ${row('Steel', `${n.steel.toFixed(0)} / need ${n.steelNeed}`)}
    ${row('Fuel reserve', num(n.fuel))}
    ${row('Bomb damage', pct(n.bombDamage))}
    ${row('Civilian works on trade', String(n.tradeFactories))}
    ${row('Consumer goods', `${Math.ceil(n.civTotal * law.consumer)} works`)}
  </div>
  <label class="toggle"><input type="checkbox" data-a="autotrade" ${n.autoTrade ? 'checked' : ''}> Buy missing oil and steel abroad (uses civilian works)</label>
  <p class="hint">Missing steel slows every line; missing fuel stalls motor and armored divisions and grounds aircraft. Efficiency grows while a line keeps running.</p>`;
  return h;
}

// ------------------------------------------------------------------ construction

export function buildPanel(app: App): string {
  const g = app.g!, s = g.s, me = s.player, n = s.nations[me];
  const conSpeed = (1 + g.f(me, 'construction')) * (0.6 + 0.4 * n.stability);
  let h = `<div class="grid3">
    ${row('Civilian works', String(n.civTotal))}
    ${row('Free for building', String(n.civFree))}
    ${row('Speed', pct(conSpeed))}
  </div>
  <label class="toggle"><input type="checkbox" data-a="assist" data-x="construction" ${s.assist?.construction ? 'checked' : ''}> Ministers plan construction</label>
  <p class="hint">Each project uses up to 10 civilian works. Pick a type, then tap glowing provinces on the globe.</p>
  <div class="cards">`;
  for (const [t, def] of Object.entries(BUILDS) as [BuildType, (typeof BUILDS)[BuildType]][]) {
    const locked = def.needs && !n.techs.includes(def.needs);
    const days = Math.ceil(def.cost / (Math.min(10, Math.max(1, n.civFree)) * 5 * conSpeed));
    h += `<div class="card${app.buildMode === t ? ' on' : ''}"><b>${def.icon} ${def.name}</b>
      <small>${locked ? `Needs ${TECH_BY_ID[def.needs!].name}` : `≈ ${days} days with 10 works`}</small>
      <div class="seg">${btn(app.buildMode === t ? 'Placing…' : 'Place', 'buildMode', { x: t, why: locked ? 'Locked' : null })}${btn('Auto', 'buildAuto', { x: t, why: locked ? 'Locked' : null })}</div></div>`;
  }
  h += `</div>`;
  if (n.builds.length) {
    h += `<h4>Queue <small>${n.builds.length} projects</small></h4>`;
    let pool = n.civFree;
    n.builds.forEach((b, k) => {
      const use = Math.min(10, Math.max(0, pool));
      pool -= use;
      const eta = use > 0 ? Math.ceil((b.cost - b.progress) / (use * 5 * conSpeed)) : Infinity;
      h += `<div class="line"><span>${BUILDS[b.type].icon} ${BUILDS[b.type].name} <small>${esc(app.m.name[b.prov])} · ${use} works · ${Number.isFinite(eta) ? eta + ' d' : 'waiting'}</small></span>${bar(b.progress / b.cost)}${btn('✕', 'cancelBuild', { x: k, cls: 'x' })}</div>`;
    });
  }
  return h;
}

// ------------------------------------------------------------------ research

export function researchPanel(app: App): string {
  const g = app.g!, s = g.s, me = s.player, n = s.nations[me];
  const slots = (n.major ? 3 : 2) + g.f(me, 'slots');
  const rs = (1 + g.f(me, 'research')) * (n.major ? 1 : 0.85);
  const year = 1936 + s.hour / (DAY * 365.25);
  let h = `<label class="toggle"><input type="checkbox" data-a="assist" data-x="research" ${s.assist?.research ? 'checked' : ''}> Ministers pick research when a slot is free</label>
  <h4>Research slots <small>${n.research.length} / ${slots}</small></h4>`;
  for (const [k, r] of n.research.entries()) {
    const t = TECH_BY_ID[r.tech];
    const ahead = Math.max(0, t.year - year);
    const left = Math.ceil((t.days - r.progress) / (rs / (1 + ahead * 1.2)));
    h += `<div class="line"><span><b>${t.name}</b> <small>${left} days left</small></span>${bar(r.progress / t.days)}${btn('✕', 'cancelResearch', { x: k, cls: 'x' })}</div>`;
  }
  for (let k = n.research.length; k < slots; k++) h += `<div class="line empty"><span>Free slot: pick a technology below</span></div>`;
  const cats = [...new Set(TECHS.map((t) => t.cat))];
  for (const c of cats) {
    const techs = TECHS.filter((t) => t.cat === c);
    const done = techs.filter((t) => n.techs.includes(t.id)).length;
    h += `<h4>${c} <small>${done} / ${techs.length}</small></h4><div class="techs">`;
    for (const t of techs) {
      const has = n.techs.includes(t.id);
      const act = n.research.some((r) => r.tech === t.id);
      const avail = g.canResearch(me, t.id);
      const ahead = Math.max(0, t.year - year);
      const days = Math.ceil(t.days / (rs / (1 + ahead * 1.2)));
      const why = has ? 'Researched' : act ? 'In progress' : !avail ? `Needs ${(t.req ?? []).map((r) => TECH_BY_ID[r].name).join(', ')}` : n.research.length >= slots ? 'No free slot' : null;
      h += `<button class="tech${has ? ' done' : act ? ' act' : avail ? '' : ' locked'}" data-a="research" data-x="${t.id}"${why ? ' disabled' : ''}>
        <b>${t.name}</b><small>${t.year}${ahead > 0 ? ` · ahead of time` : ''} · ${has ? 'done' : `${days} days`}</small><small>${t.desc}</small></button>`;
    }
    h += `</div>`;
  }
  return h;
}

// ------------------------------------------------------------------ politics

export function politicsPanel(app: App): string {
  const g = app.g!, s = g.s, me = s.player, n = s.nations[me];
  const war = s.war[me].some((w) => w >= 0);
  let h = `<div class="grid2">
    ${row('Government', esc(n.gov))}
    ${row('Influence', `${Math.floor(n.influence)} <small>+${((n.major ? 1.2 : 0.8) + (n.stability > 0.6 ? 0.2 : 0)).toFixed(1)}/day</small>`)}
    <div class="kv"><span>Stability</span><b>${pct(n.stability)}</b>${bar(n.stability, 'stab')}</div>
    <div class="kv"><span>War support</span><b>${pct(n.warSupport)}</b>${bar(n.warSupport, 'ws')}</div>
    ${row('World tension', pct(s.tension / 100))}
    ${row('Recruitable population', num(recruitable(s, me)))}
  </div>
  <h4>Economy law</h4><div class="laws">`;
  ECONOMY_LAWS.forEach((l, k) => {
    const why = k === n.economyLaw ? 'In force' : g.setLawCheck(me, 'economy', k);
    h += `<button class="law${k === n.economyLaw ? ' on' : ''}" data-a="law" data-x="economy" data-y="${k}"${why ? ' disabled' : ''}>
      <b>${l.name}</b><small>Consumer goods ${pct(l.consumer)} · output ${pct(l.output)}</small><small>${k === n.economyLaw ? 'In force' : why ?? `Adopt: ${LAW_COST} influence`}</small></button>`;
  });
  h += `</div><h4>Conscription law</h4><div class="laws">`;
  DRAFT_LAWS.forEach((l, k) => {
    const why = k === n.draftLaw ? 'In force' : g.setLawCheck(me, 'draft', k);
    h += `<button class="law${k === n.draftLaw ? ' on' : ''}" data-a="law" data-x="draft" data-y="${k}"${why ? ' disabled' : ''}>
      <b>${l.name}</b><small>${(l.share * 100).toFixed(1)}% of the population may serve</small><small>${k === n.draftLaw ? 'In force' : why ?? `Adopt: ${LAW_COST} influence`}</small></button>`;
  });
  h += `</div>${war ? '' : '<p class="hint">At war, War Economy and General Draft need no war support.</p>'}<h4>National programs</h4><div class="cards">`;
  for (const d of DIRECTIVES) {
    const active = n.directives.find((x) => x.id === d.id);
    const why = active ? `Active until ${fmtDate(active.until)}` : n.influence < d.cost ? `Needs ${d.cost} influence` : null;
    h += `<div class="card${active ? ' on' : ''}"><b>${d.name}</b><small>${d.desc}</small><small>${d.days ? `${d.days} days · ` : ''}${d.cost} influence</small>
      ${btn(active ? 'Active' : 'Launch', 'directive', { x: d.id, why })}</div>`;
  }
  h += `</div>`;
  return h;
}

// ------------------------------------------------------------------ diplomacy

export function diplomacyPanel(app: App): string {
  const g = app.g!, s = g.s, me = s.player, n = s.nations[me];
  const neighbours = new Set<number>();
  for (let p = 0; p < app.m.n; p++) {
    if (s.owner[p] !== me) continue;
    for (const q of app.m.adj[p]) if (s.owner[q] !== me) neighbours.add(s.owner[q]);
  }
  const f = n.faction;
  let h = `<div class="grid2">${row('World tension', pct(s.tension / 100))}${row('Influence', String(Math.floor(n.influence)))}</div>`;
  if (f >= 0) {
    const fac = s.factions[f];
    h += `<h4>${chip(fac.color)}${esc(fac.name)} <small>led by ${esc(s.nations[fac.leader].name)}</small></h4>
      <p class="members">${factionMembers(s, f).map((k) => nationName(app, k)).join(' ')}</p>
      <div class="seg">${btn('Leave', 'leaveFaction')}</div>`;
  } else {
    h += `<h4>No alliance</h4><div class="seg">${btn('Found an alliance', 'foundFaction', { why: n.overlord >= 0 ? 'Subjects cannot' : n.influence < 50 ? 'Needs 50 influence' : null })}</div>`;
  }
  const list = s.nations.map((_, k) => k).filter((k) => k !== me && s.nations[k].alive);
  const score = (k: number) => (atWar(s, me, k) ? 1000 : 0) + (isAlly(s, me, k) ? 500 : 0) + (neighbours.has(k) ? 300 : 0) + (s.nations[k].major ? 200 : 0) - k * 0.01;
  list.sort((a, b) => score(b) - score(a));
  h += `<h4>Nations</h4>`;
  for (const k of list) {
    const x = s.nations[k];
    const tags: string[] = [];
    if (atWar(s, me, k)) tags.push('<em class="t war">War</em>');
    else if (isAlly(s, me, k)) tags.push('<em class="t ally">Ally</em>');
    if (x.overlord >= 0) tags.push(`<em class="t">Subject of ${esc(s.nations[x.overlord].name)}</em>`);
    if (x.faction >= 0 && !isAlly(s, me, k)) tags.push(`<em class="t">${esc(s.factions[x.faction].name)}</em>`);
    if (n.guarantees.includes(k)) tags.push('<em class="t ally">Guaranteed</em>');
    if (x.capitulated) tags.push('<em class="t">Capitulated</em>');
    if (neighbours.has(k)) tags.push('<em class="t">Neighbour</em>');
    const wg = n.wargoals.find((w) => w.target === k);
    if (wg) tags.push(wg.days > 0 ? `<em class="t">Justifying ${wg.days} d</em>` : '<em class="t war">Justified</em>');
    const open = app.diploOpen === k;
    h += `<div class="drow${open ? ' open' : ''}"><div class="dhead" data-a="diploOpen" data-x="${k}">${nationName(app, k)} <small>${x.ideology}</small> ${tags.join('')}</div>`;
    if (open) {
      const warState = atWar(s, me, k);
      h += `<div class="dbody"><div class="grid3 small">
        ${row('Civilian', String(x.civTotal))}${row('Arms', String(x.milTotal))}${row('Divisions', String(x.divCount))}
        ${row('Stability', pct(x.stability))}${row('War support', pct(x.warSupport))}${row('Surrender', warState ? pct(x.surrender) : '—')}
      </div><div class="seg wrap">`;
      if (warState) {
        h += btn('White peace', 'peace', { x: k, y: 'white', why: app.peaceCheck(k, false) });
        h += btn('Peace, keep occupied land', 'peace', { x: k, y: 'cede', why: app.peaceCheck(k, true) });
      } else {
        h += btn('Justify war (50)', 'justify', { x: k, why: wg ? 'In progress' : app.justifyCheck(k) });
        h += btn('Declare war', 'declare', { x: k, why: g.canDeclareWar(me, k) });
        h += btn(n.guarantees.includes(k) ? 'Revoke guarantee' : 'Guarantee (50)', 'guarantee', { x: k, why: app.guaranteeCheck(k) });
        if (f >= 0 && s.factions[f].leader === me && x.faction !== f) h += btn('Invite to alliance (25)', 'invite', { x: k, why: x.overlord >= 0 ? 'Subject nation' : n.influence < 25 ? 'Needs 25 influence' : null });
        if (x.faction >= 0 && s.factions[x.faction].leader === k && n.faction !== x.faction) h += btn(`Ask to join ${esc(s.factions[x.faction].name)}`, 'askJoin', { x: x.faction, why: n.overlord >= 0 ? 'Subject nation' : null });
      }
      h += btn('Show on map', 'flyNation', { x: k });
      h += `</div></div>`;
    }
    h += `</div>`;
  }
  void root;
  return h;
}

// ------------------------------------------------------------------ log

export function logPanel(app: App): string {
  const s = app.g!.s;
  const me = s.player;
  const items = s.log.slice(-120).reverse();
  let h = '<div class="log">';
  for (const e of items) {
    const mine = e.nations?.includes(me);
    h += `<div class="le ${e.kind}${mine ? ' mine' : ''}"><small>${fmtDate(e.t)}</small> ${esc(e.text)}</div>`;
  }
  return h + '</div>';
}

// ------------------------------------------------------------------ province

export function provincePanel(app: App, p: number): string {
  const g = app.g!, s = g.s, m = app.m, me = s.player;
  const o = s.owner[p], c = s.controller[p];
  const sup = g.supply.get(me)?.[p];
  let h = `<div class="grid2">
    ${row('Owner', nationName(app, o))}
    ${c !== o ? row('Occupied by', nationName(app, c)) : ''}
    ${row('Terrain', TERRAIN[m.terrain[p]] + (m.coast[p] ? ', coast' : ''))}
    ${row('Population', s.ppop[p] >= 0.1 ? `${s.ppop[p].toFixed(1)} M` : `${Math.round(s.ppop[p] * 1000)} k`)}
    ${row('Victory points', String(s.vp[p]))}
    ${row('Core of', s.core[p] >= 0 ? nationName(app, s.core[p]) : 'none (colony)')}
    ${row('Civilian / arms works', `${s.civ[p]} / ${s.mil[p]}`)}
    ${row('Roads & rail', `${s.infra[p]} / 5`)}
    ${row('Fortifications', `${s.fort[p]} / 5`)}
    ${row('Oil / steel', `${(s.oilRes[p] + s.refinery[p] * 3).toFixed(0)} / ${s.steelRes[p].toFixed(0)}`)}
    ${sup !== undefined ? row('Your supply here', pct(sup)) : ''}
  </div>`;
  const here = g.provDivs[p] ?? [];
  const byN = new Map<number, number>();
  for (const d of here) byN.set(d.nation, (byN.get(d.nation) ?? 0) + 1);
  if (byN.size) h += `<h4>Divisions here</h4><p class="members">${[...byN].map(([k, cnt]) => `${nationName(app, k)} ×${cnt}`).join(' ')}</p>`;
  h += `<div class="seg wrap">`;
  if (here.some((d) => d.nation === me)) h += btn('Select my divisions', 'selectHere', { x: p, cls: 'pri' });
  if (o === me && c === me) {
    for (const t of Object.keys(BUILDS) as BuildType[]) {
      h += btn(`${BUILDS[t].icon} ${BUILDS[t].name}`, 'buildHere', { x: t, y: p, why: g.canBuild(me, t, p) });
    }
    h += btn('Train here', 'trainHere', { x: p });
  }
  if (o !== me && !isAlly(s, me, o) && !atWar(s, me, o)) h += btn(`Relations with ${esc(s.nations[o].name)}`, 'diploFor', { x: o });
  if (atWar(s, me, c) && s.nations[me].techs.includes('atom2')) h += btn('☢ Atomic strike', 'atom', { x: p, why: g.atomicCheck(me, p) });
  h += `</div>`;
  return h;
}
