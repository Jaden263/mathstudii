// Runs the whole world with every nation under AI control and prints a yearly summary.
// Usage: npm run simtest -- [years] [playerTag]
import { readFileSync } from 'node:fs';
import { parseMap } from '../src/sim/mapdata.ts';
import type { RawMap } from '../src/sim/mapdata.ts';
import { createWorld } from '../src/sim/world.ts';
import { Game } from '../src/sim/sim.ts';
import { fmtDate, DAY } from '../src/sim/types.ts';
import { NATIONS } from '../src/sim/scenario.ts';

const years = Number(process.argv[2] ?? 6);
const raw = JSON.parse(readFileSync(new URL('../public/data/map.json', import.meta.url), 'utf8')) as RawMap;
const m = parseMap(raw);

// regions without an owner in the scenario
const listed = new Set(NATIONS.flatMap((d) => [...d.regions, ...(d.colonies ?? [])]));
const unlisted = m.regions.filter((r) => !listed.has(r));
if (unlisted.length) console.log('Regions not in the scenario (given to nearest owner):', unlisted.join(', '));

const t0 = Date.now();
const s = createWorld(m, null);
const g = new Game(s, m);
g.listeners.push((e) => {
  if (e.kind === 'war' || e.kind === 'event' || e.kind === 'peace') console.log(`  ${fmtDate(e.t)}  ${e.text}`);
});
console.log(`world created in ${Date.now() - t0} ms: ${m.n} provinces, ${s.nations.length} nations, ${s.divisions.length} divisions`);

const show = ['GER', 'ENG', 'FRA', 'ITA', 'SOV', 'JAP', 'USA', 'CHI', 'POL'];
const summary = () => {
  for (const tag of show) {
    const i = s.nations.findIndex((n) => n.tag === tag);
    const n = s.nations[i];
    let provs = 0;
    for (let p = 0; p < m.n; p++) if (s.controller[p] === i) provs++;
    console.log(`  ${tag} ${n.alive ? '' : '(dead) '}${n.capitulated ? '(capitulated) ' : ''}civ ${n.civTotal} mil ${n.milTotal} divs ${n.divCount}` +
      ` train ${n.training.length} prov ${provs} mp ${(n.mpPool / 1000).toFixed(0)}k arms ${n.stock.arms.toFixed(0)} planes ${n.stock.planes.toFixed(0)}` +
      ` techs ${n.techs.length} fuel ${n.fuel.toFixed(0)} surrender ${(n.surrender * 100).toFixed(0)}%/${(n.surrenderLimit * 100).toFixed(0)}%`);
  }
};
for (let y = 0; y < years; y++) {
  const t1 = Date.now();
  for (let h = 0; h < DAY * 365; h++) g.step();
  console.log(`== ${fmtDate(s.hour)}  (${((Date.now() - t1) / 1000).toFixed(1)} s for the year, ${s.divisions.length} divisions, tension ${s.tension.toFixed(0)}%)`);
  summary();
}
const bad = s.divisions.filter((d) => !Number.isFinite(d.str) || !Number.isFinite(d.org) || d.prov < 0 || d.prov >= m.n);
if (bad.length) {
  console.log('BROKEN DIVISIONS', bad.length, bad[0]);
  process.exit(1);
}
const json = JSON.stringify(s);
console.log(`save size ${(json.length / 1024).toFixed(0)} KiB`);
