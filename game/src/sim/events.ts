// Historical events. The AI takes the first option (what happened historically); the player gets to choose.
import type { GameEvent } from './types.ts';
import { DAY, hourOf } from './types.ts';
import type { Game } from './sim.ts';
import { atWar, atWarAny, enemiesOf, isAlly, spawnDivision } from './world.ts';
import { NATIONS } from './scenario.ts';
import { nearestProvince } from './world.ts';

interface Option {
  label: string;
  fx: (g: Game) => void;
}

interface EventDef {
  id: string;
  from: [number, number, number];
  until?: [number, number, number];
  who: string;
  title: string;
  text: string;
  cond: (g: Game) => boolean;
  options: Option[];
}

const T = (g: Game, tag: string) => g.s.nations.findIndex((n) => n.tag === tag);
const alive = (g: Game, tag: string) => {
  const i = T(g, tag);
  return i >= 0 && g.s.nations[i].alive;
};
const free = (g: Game, tag: string) => alive(g, tag) && !g.s.nations[T(g, tag)].capitulated;
const war = (g: Game, a: string, b: string) => atWar(g.s, T(g, a), T(g, b));
const ally = (g: Game, a: string, b: string) => isAlly(g.s, T(g, a), T(g, b));

/** Asks the nation `tag` (a dialog if it is the player, otherwise the AI picks option 0). */
function ask(g: Game, tag: string, ev: Omit<EventDef, 'from' | 'cond' | 'who'>) {
  const i = T(g, tag);
  if (i < 0 || !g.s.nations[i].alive) return;
  if (i === g.s.player) {
    pending.set(ev.id, ev.options);
    const e: GameEvent = { id: ev.id, title: ev.title, text: ev.text, options: ev.options.map((o) => o.label), nation: i };
    g.s.pendingEvents.push(e);
  } else ev.options[0].fx(g);
}

const pending = new Map<string, Option[]>();

function declare(g: Game, a: string, b: string, why = '') {
  const A = T(g, a), B = T(g, b);
  if (A < 0 || B < 0 || !g.s.nations[A].alive || !g.s.nations[B].alive || atWar(g.s, A, B) || isAlly(g.s, A, B)) return;
  g.declareWar(A, B, why);
}

function joinOrCreateAxis(g: Game, tag: string) {
  const i = T(g, tag);
  if (i < 0 || !g.s.nations[i].alive) return;
  let f = g.s.factions.findIndex((x) => x.name === 'Axis');
  if (f < 0) f = g.createFaction(T(g, 'GER'), 'Axis', '#2f3038');
  if (g.s.nations[i].faction !== f) g.joinFaction(i, f);
}

export function releaseNation(g: Game, tag: string, regions: string[], overlord: string | null, divs = 3) {
  const s = g.s, m = g.m;
  const i = T(g, tag);
  if (i < 0) return;
  const n = s.nations[i];
  const set = new Set(regions);
  let any = false;
  for (let p = 0; p < m.n; p++) {
    if (!set.has(m.regions[m.region[p]])) continue;
    g.transferProvince(p, i);
    s.core[p] = i;
    any = true;
  }
  if (!any) return;
  const def = NATIONS.find((d) => d.tag === tag)!;
  n.alive = true;
  n.capitulated = false;
  n.capital = nearestProvince(m, def.capital[0], def.capital[1], (p) => s.owner[p] === i);
  if (n.capital >= 0) m.name[n.capital] = def.capital[2];
  n.overlord = overlord ? T(g, overlord) : -1;
  if (n.overlord >= 0) n.faction = -1;
  for (let k = 0; k < divs; k++) spawnDivision(s, i, 'inf', n.capital);
  g.indexDivisions();
  g.log(`${n.name} is proclaimed${overlord ? ` under the protection of ${s.nations[n.overlord].name}` : ''}.`, 'event', [i]);
}

function provincesOf(g: Game, tag: string, region?: string): number[] {
  const i = T(g, tag);
  const out: number[] = [];
  for (let p = 0; p < g.m.n; p++) if (g.s.owner[p] === i && (!region || g.m.regions[g.m.region[p]] === region)) out.push(p);
  return out;
}

export const EVENTS: EventDef[] = [
  {
    id: 'rhineland', from: [1936, 3, 7], until: [1936, 12, 31], who: 'GER', title: 'The Rhineland',
    text: 'The demilitarized zone on the Rhine is all that stands between us and full sovereignty. The generals fear a French response; the Chancellery is sure there will be none.',
    cond: () => true,
    options: [
      { label: 'March into the Rhineland', fx: (g) => {
        const n = g.s.nations[T(g, 'GER')];
        n.warSupport = Math.min(1, n.warSupport + 0.08);
        n.influence += 30;
        g.s.tension += 4;
        g.log('German troops reoccupy the Rhineland. France protests and does nothing.', 'event');
      } },
      { label: 'Not yet', fx: (g) => {
        g.s.nations[T(g, 'GER')].stability += 0.05;
      } },
    ],
  },
  {
    id: 'abyssinia', from: [1936, 5, 5], until: [1937, 6, 1], who: 'ITA', title: 'Victory in East Africa',
    text: 'Our columns hold the heart of Ethiopia. The Emperor has fled. We can proclaim the new empire now.',
    cond: (g) => war(g, 'ITA', 'ETH') && free(g, 'ETH') && (() => {
      const e = T(g, 'ETH'), it = T(g, 'ITA');
      let tot = 0, held = 0;
      for (let p = 0; p < g.m.n; p++) if (g.s.owner[p] === e) {
        tot++;
        if (g.s.controller[p] === it) held++;
      }
      return held / Math.max(1, tot) > 0.3;
    })(),
    options: [
      { label: 'Proclaim the Italian Empire', fx: (g) => {
        g.annex(T(g, 'ETH'), T(g, 'ITA'));
        g.s.tension += 4;
        g.log('Italy annexes Ethiopia.', 'event');
      } },
      { label: 'Fight on', fx: () => {} },
    ],
  },
  {
    id: 'anticomintern', from: [1936, 11, 25], until: [1938, 1, 1], who: 'GER', title: 'A Pact against Communism',
    text: 'Tokyo shares our hatred of Moscow. A formal pact would bind Japan to us and warn the Soviets.',
    cond: (g) => free(g, 'JAP') && g.s.nations[T(g, 'GER')].faction < 0,
    options: [
      { label: 'Found the Axis with Japan', fx: (g) => {
        joinOrCreateAxis(g, 'GER');
        ask(g, 'JAP', {
          id: 'anticomintern_jap', title: 'Germany Proposes a Pact',
          text: 'Berlin invites us into a pact against the Comintern. It would give us a partner in Europe.',
          options: [
            { label: 'Join the Axis', fx: (g2) => joinOrCreateAxis(g2, 'JAP') },
            { label: 'Stay apart', fx: () => {} },
          ],
        });
        g.s.tension += 5;
      } },
      { label: 'Go it alone', fx: () => {} },
    ],
  },
  {
    id: 'marco_polo', from: [1937, 7, 7], until: [1939, 12, 31], who: 'JAP', title: 'Shots at the Marco Polo Bridge',
    text: 'A skirmish near Peiping gives the army the pretext it wanted. The Kwantung officers demand all-out war on China.',
    cond: (g) => free(g, 'CHI') && !war(g, 'JAP', 'CHI'),
    options: [
      { label: 'Full-scale war on China', fx: (g) => {
        declare(g, 'JAP', 'CHI', 'after the Marco Polo Bridge incident');
        if (alive(g, 'PRC')) declare(g, 'JAP', 'PRC');
      } },
      { label: 'Settle the incident locally', fx: (g) => {
        g.s.nations[T(g, 'JAP')].stability -= 0.1;
      } },
    ],
  },
  {
    id: 'italy_axis', from: [1937, 11, 6], until: [1940, 6, 1], who: 'ITA', title: 'Rome and Berlin',
    text: 'Mussolini is courted by Berlin. Joining the Axis would put Italy firmly on Germany\'s side.',
    cond: (g) => g.s.factions.some((f) => f.name === 'Axis') && g.s.nations[T(g, 'ITA')].faction < 0 && !war(g, 'ITA', 'GER'),
    options: [
      { label: 'Join the Axis', fx: (g) => joinOrCreateAxis(g, 'ITA') },
      { label: 'Keep our hands free', fx: () => {} },
    ],
  },
  {
    id: 'anschluss', from: [1938, 3, 12], until: [1939, 6, 1], who: 'GER', title: 'Union with Austria',
    text: 'Austria is a German land ruled from Vienna against the will of its people, or so our propaganda says. Demand union.',
    cond: (g) => free(g, 'AUS') && !ally(g, 'AUS', 'ENG') && !atWarAny(g.s, T(g, 'AUS')),
    options: [
      { label: 'Demand the Anschluss', fx: (g) => ask(g, 'AUS', {
        id: 'anschluss_aus', title: 'Berlin\'s Ultimatum',
        text: 'Germany demands that Austria join the Reich. Our army cannot hold against the Wehrmacht for long.',
        options: [
          { label: 'Submit', fx: (g2) => {
            g2.annex(T(g2, 'AUS'), T(g2, 'GER'));
            g2.s.tension += 6;
            g2.log('Austria is absorbed into Germany.', 'event');
          } },
          { label: 'Resist', fx: (g2) => declare(g2, 'GER', 'AUS') },
        ],
      }) },
      { label: 'Leave Austria be', fx: () => {} },
    ],
  },
  {
    id: 'munich', from: [1938, 9, 29], until: [1939, 3, 1], who: 'GER', title: 'The Sudeten Crisis',
    text: 'The border districts of Bohemia are home to three million Germans. London and Paris want peace at almost any price.',
    cond: (g) => free(g, 'CZE') && !atWarAny(g.s, T(g, 'CZE')),
    options: [
      { label: 'Demand the Sudetenland', fx: (g) => ask(g, 'CZE', {
        id: 'munich_cze', title: 'The Munich Agreement',
        text: 'The great powers have agreed over our heads: the border districts are to go to Germany. Our allies will not fight.',
        options: [
          { label: 'Accept', fx: (g2) => {
            const ger = T(g2, 'GER');
            const list = provincesOf(g2, 'CZE', 'Czechia').filter((p) => g2.m.adj[p].some((q) => g2.s.owner[q] === ger));
            for (const p of list) g2.transferProvince(p, ger);
            g2.s.tension += 6;
            g2.log(`Czechoslovakia cedes ${list.length} border provinces to Germany.`, 'event');
          } },
          { label: 'Fight', fx: (g2) => declare(g2, 'GER', 'CZE') },
        ],
      }) },
      { label: 'Not now', fx: () => {} },
    ],
  },
  {
    id: 'bohemia', from: [1939, 3, 15], until: [1940, 1, 1], who: 'GER', title: 'Bohemia and Moravia',
    text: 'What is left of Czechoslovakia is defenseless. Slovak nationalists ask for our protection.',
    cond: (g) => free(g, 'CZE') && !atWarAny(g.s, T(g, 'CZE')) && g.s.firedEvents.includes('munich'),
    options: [
      { label: 'Occupy Prague', fx: (g) => {
        const ger = T(g, 'GER');
        for (const p of provincesOf(g, 'CZE', 'Czechia')) g.transferProvince(p, ger);
        for (const p of provincesOf(g, 'CZE', 'Ukraine:Carpathia')) g.transferProvince(p, T(g, 'HUN'));
        releaseNation(g, 'SLO', ['Slovakia'], 'GER', 2);
        if (g.s.nations[T(g, 'CZE')].alive) g.kill(T(g, 'CZE'), -1);
        g.s.tension += 10;
        g.log('German troops enter Prague. Czechoslovakia is no more.', 'event');
      } },
      { label: 'Stop here', fx: () => {} },
    ],
  },
  {
    id: 'guarantee', from: [1939, 3, 31], until: [1941, 1, 1], who: 'ENG', title: 'A Guarantee for Poland',
    text: 'Appeasement has failed. Poland is next on Berlin\'s list. A public guarantee might deter, and if not, we fight.',
    cond: (g) => free(g, 'POL') && !ally(g, 'POL', 'GER'),
    options: [
      { label: 'Guarantee Poland, Romania and Greece', fx: (g) => {
        for (const t of ['ENG', 'FRA']) {
          const n = g.s.nations[T(g, t)];
          for (const x of ['POL', 'ROM', 'GRE']) if (alive(g, x) && !n.guarantees.includes(T(g, x))) n.guarantees.push(T(g, x));
        }
        g.s.tension += 5;
        g.log('Britain and France guarantee the independence of Poland, Romania and Greece.', 'event');
      } },
      { label: 'No commitments in Eastern Europe', fx: () => {} },
    ],
  },
  {
    id: 'albania', from: [1939, 4, 7], until: [1940, 6, 1], who: 'ITA', title: 'Across the Adriatic',
    text: 'Albania is already our client in all but name. A landing at Durazzo would make it ours.',
    cond: (g) => free(g, 'ALB') && !atWarAny(g.s, T(g, 'ALB')),
    options: [
      { label: 'Invade Albania', fx: (g) => ask(g, 'ALB', {
        id: 'albania_alb', title: 'Italian Landing',
        text: 'Italian troops are coming ashore. King Zog has fled.',
        options: [
          { label: 'Submit', fx: (g2) => {
            g2.annex(T(g2, 'ALB'), T(g2, 'ITA'));
            g2.log('Italy annexes Albania.', 'event');
          } },
          { label: 'Resist', fx: (g2) => declare(g2, 'ITA', 'ALB') },
        ],
      }) },
      { label: 'Leave it', fx: () => {} },
    ],
  },
  {
    id: 'hatay', from: [1939, 6, 29], until: [1941, 1, 1], who: 'FRA', title: 'The Sanjak of Alexandretta',
    text: 'Turkey wants Hatay. Giving it up would keep Ankara friendly as war approaches.',
    cond: (g) => free(g, 'TUR') && provincesOf(g, 'FRA', 'Turkey:Hatay').length > 0,
    options: [
      { label: 'Cede Hatay to Turkey', fx: (g) => g.transferRegions(['Turkey:Hatay'], T(g, 'TUR'), T(g, 'FRA')) },
      { label: 'Keep it', fx: () => {} },
    ],
  },
  {
    id: 'pact', from: [1939, 8, 23], until: [1940, 1, 1], who: 'GER', title: 'A Deal with Moscow',
    text: 'Before we deal with Poland we must be sure the Soviets stay out. Stalin wants half of Eastern Europe as his price.',
    cond: (g) => free(g, 'SOV') && !war(g, 'GER', 'SOV') && free(g, 'POL'),
    options: [
      { label: 'Sign a non-aggression pact', fx: (g) => ask(g, 'SOV', {
        id: 'pact_sov', title: 'Berlin\'s Offer',
        text: 'Germany offers ten years of peace and a free hand in eastern Poland, the Baltic states and Bessarabia.',
        options: [
          { label: 'Sign', fx: (g2) => {
            const a = T(g2, 'GER'), b = T(g2, 'SOV');
            const until = hourOf(1941, 6, 22);
            g2.s.nations[a].nonAggression.push({ nation: b, until });
            g2.s.nations[b].nonAggression.push({ nation: a, until });
            g2.log('Germany and the Soviet Union sign a non-aggression pact.', 'event');
          } },
          { label: 'Refuse', fx: () => {} },
        ],
      }) },
      { label: 'No deals with Bolsheviks', fx: () => {} },
    ],
  },
  {
    id: 'poland', from: [1939, 9, 1], until: [1941, 1, 1], who: 'GER', title: 'Case White',
    text: 'Danzig and the corridor are the excuse. The army is ready. Poland must be destroyed before the West can help.',
    cond: (g) => free(g, 'POL') && !war(g, 'GER', 'POL') && !ally(g, 'GER', 'POL'),
    options: [
      { label: 'Invade Poland', fx: (g) => declare(g, 'GER', 'POL', 'over Danzig') },
      { label: 'Hold back', fx: () => {} },
    ],
  },
  {
    id: 'soviet_poland', from: [1939, 9, 17], until: [1940, 6, 1], who: 'SOV', title: 'Into Eastern Poland',
    text: 'The Polish state is collapsing. Our share under the pact is there for the taking.',
    cond: (g) => free(g, 'POL') && war(g, 'GER', 'POL') && !war(g, 'SOV', 'GER') && g.s.firedEvents.includes('pact'),
    options: [
      { label: 'Cross the border', fx: (g) => {
        const sov = T(g, 'SOV'), pol = T(g, 'POL');
        let k = 0;
        for (let p = 0; p < g.m.n; p++) {
          const r = g.m.regions[g.m.region[p]];
          if (g.s.owner[p] !== pol || g.s.controller[p] !== pol) continue;
          if (r === 'Ukraine:Galicia' || r === 'Belarus:West') {
            g.transferProvince(p, sov);
            k++;
          } else if (r === 'Lithuania:Vilnius' && alive(g, 'LIT')) g.transferProvince(p, T(g, 'LIT'));
        }
        g.log(`The Red Army occupies eastern Poland (${k} provinces).`, 'event');
      } },
      { label: 'Stay out', fx: () => {} },
    ],
  },
  {
    id: 'winter_war', from: [1939, 11, 30], until: [1940, 6, 1], who: 'SOV', title: 'The Finnish Border',
    text: 'Leningrad lies within artillery range of the Finnish border. We demand the Karelian Isthmus.',
    cond: (g) => free(g, 'FIN') && !atWarAny(g.s, T(g, 'FIN')) && !ally(g, 'FIN', 'SOV'),
    options: [
      { label: 'Demand territory', fx: (g) => ask(g, 'FIN', {
        id: 'winter_war_fin', title: 'Moscow\'s Demands',
        text: 'The Soviets want Karelia and a base at Hanko. If we refuse, there will be war.',
        options: [
          { label: 'Refuse', fx: (g2) => declare(g2, 'SOV', 'FIN', 'over Karelia') },
          { label: 'Give in', fx: (g2) => g2.transferRegions(['Russia:Karelia'], T(g2, 'SOV')) },
        ],
      }) },
      { label: 'Leave Finland alone', fx: () => {} },
    ],
  },
  {
    id: 'moscow_peace', from: [1940, 3, 13], until: [1941, 6, 1], who: 'SOV', title: 'Peace with Finland',
    text: 'The Finns fought hard. We can end this war now and keep what matters.',
    cond: (g) => war(g, 'SOV', 'FIN') && free(g, 'FIN') && !war(g, 'SOV', 'GER'),
    options: [
      { label: 'Make peace, take Karelia', fx: (g) => {
        g.makePeace(T(g, 'SOV'), T(g, 'FIN'));
        g.transferRegions(['Russia:Karelia'], T(g, 'SOV'));
      } },
      { label: 'Fight on', fx: () => {} },
    ],
  },
  {
    id: 'baltics', from: [1940, 6, 15], until: [1941, 6, 1], who: 'SOV', title: 'The Baltic States',
    text: 'With the West busy in France, nobody will stop us taking Estonia, Latvia and Lithuania.',
    cond: (g) => ['EST', 'LAT', 'LIT'].some((t) => free(g, t) && !atWarAny(g.s, T(g, t))) && !war(g, 'SOV', 'GER'),
    options: [
      { label: 'Issue ultimatums', fx: (g) => {
        for (const t of ['EST', 'LAT', 'LIT']) {
          if (!free(g, t) || atWarAny(g.s, T(g, t)) || ally(g, t, 'GER')) continue;
          ask(g, t, {
            id: 'baltics_' + t, title: 'Soviet Ultimatum',
            text: 'Moscow demands a new government and the entry of the Red Army. Resistance would be hopeless.',
            options: [
              { label: 'Submit', fx: (g2) => g2.annex(T(g2, t), T(g2, 'SOV')) },
              { label: 'Resist', fx: (g2) => declare(g2, 'SOV', t) },
            ],
          });
        }
      } },
      { label: 'Not now', fx: () => {} },
    ],
  },
  {
    id: 'bessarabia', from: [1940, 6, 26], until: [1941, 6, 1], who: 'SOV', title: 'Bessarabia',
    text: 'Romania holds Bessarabia, which we never recognized as theirs. Northern Bukovina too.',
    cond: (g) => free(g, 'ROM') && !atWarAny(g.s, T(g, 'ROM')) && !war(g, 'SOV', 'GER') && !ally(g, 'ROM', 'GER'),
    options: [
      { label: 'Demand Bessarabia', fx: (g) => ask(g, 'ROM', {
        id: 'bessarabia_rom', title: 'Soviet Demands',
        text: 'The Soviets demand Bessarabia and Northern Bukovina within days. Nobody will help us.',
        options: [
          { label: 'Cede the land', fx: (g2) => g2.transferRegions(['Moldova', 'Ukraine:Bukovina', 'Ukraine:Budjak'], T(g2, 'SOV'), T(g2, 'ROM')) },
          { label: 'Refuse', fx: (g2) => declare(g2, 'SOV', 'ROM') },
        ],
      }) },
      { label: 'Let it go', fx: () => {} },
    ],
  },
  {
    id: 'weserubung', from: [1940, 4, 9], until: [1941, 6, 1], who: 'GER', title: 'The Northern Flank',
    text: 'Swedish iron ore reaches us through Narvik, and the Royal Navy is eyeing Norway. Strike first.',
    cond: (g) => war(g, 'GER', 'ENG') && free(g, 'NOR') && !atWarAny(g.s, T(g, 'NOR')),
    options: [
      { label: 'Occupy Denmark and Norway', fx: (g) => {
        if (free(g, 'DEN') && !atWarAny(g.s, T(g, 'DEN'))) {
          const den = T(g, 'DEN');
          // Denmark gives up at once
          const ger = T(g, 'GER');
          for (let p = 0; p < g.m.n; p++) if (g.s.owner[p] === den && !g.s.colony[p]) g.transferProvince(p, ger, true);
          g.log('Denmark is occupied without a fight.', 'event');
        }
        declare(g, 'GER', 'NOR');
      } },
      { label: 'Respect Scandinavian neutrality', fx: () => {} },
    ],
  },
  {
    id: 'fall_gelb', from: [1940, 5, 10], until: [1942, 1, 1], who: 'GER', title: 'Through the Low Countries',
    text: 'The Maginot Line cannot be taken head-on. Our armies can go around it through Belgium and the Netherlands.',
    cond: (g) => war(g, 'GER', 'FRA') && free(g, 'FRA') && ['BEL', 'HOL', 'LUX'].some((t) => free(g, t) && !war(g, 'GER', t)),
    options: [
      { label: 'Invade Belgium, the Netherlands and Luxembourg', fx: (g) => {
        for (const t of ['LUX', 'HOL', 'BEL']) if (free(g, t) && !war(g, 'GER', t)) declare(g, 'GER', t);
        for (const t of ['BEL', 'HOL', 'LUX']) {
          const i = T(g, t);
          const allies = g.s.factions.findIndex((f) => f.name === 'Allies');
          if (i >= 0 && g.s.nations[i].alive && allies >= 0 && g.s.nations[i].faction < 0) g.joinFaction(i, allies);
        }
      } },
      { label: 'Attack the Maginot Line head-on', fx: () => {} },
    ],
  },
  {
    id: 'italy_war', from: [1940, 5, 15], until: [1942, 1, 1], who: 'ITA', title: 'A Seat at the Table',
    text: 'France is collapsing. If we want a share of the spoils we must enter the war now.',
    cond: (g) => war(g, 'GER', 'FRA') && free(g, 'FRA') && !war(g, 'ITA', 'FRA') && g.s.nations[T(g, 'FRA')].surrender > 0.2 && ally(g, 'ITA', 'GER'),
    options: [
      { label: 'Declare war on France and Britain', fx: (g) => {
        declare(g, 'ITA', 'FRA');
        declare(g, 'ITA', 'ENG');
      } },
      { label: 'Stay out', fx: () => {} },
    ],
  },
  {
    id: 'greece', from: [1940, 10, 28], until: [1942, 1, 1], who: 'ITA', title: 'The Greek Campaign',
    text: 'Greece is a British base in waiting. From Albania we can strike first.',
    cond: (g) => free(g, 'GRE') && war(g, 'ITA', 'ENG') && !war(g, 'ITA', 'GRE') && !ally(g, 'ITA', 'GRE'),
    options: [
      { label: 'Invade Greece', fx: (g) => declare(g, 'ITA', 'GRE') },
      { label: 'Not now', fx: () => {} },
    ],
  },
  {
    id: 'tripartite', from: [1940, 11, 20], until: [1942, 1, 1], who: 'GER', title: 'Eastern Partners',
    text: 'Hungary, Romania, Bulgaria and Slovakia can be brought into the pact before we turn east.',
    cond: (g) => g.s.nations[T(g, 'GER')].faction >= 0 && !war(g, 'GER', 'SOV'),
    options: [
      { label: 'Invite them into the Axis', fx: (g) => {
        for (const t of ['HUN', 'ROM', 'BUL', 'SLO']) {
          if (!free(g, t) || g.s.nations[T(g, t)].faction >= 0 || atWarAny(g.s, T(g, t))) continue;
          ask(g, t, {
            id: 'tripartite_' + t, title: 'Join the Axis?',
            text: 'Berlin invites us to join the pact. It brings protection, and obligations.',
            options: [
              { label: 'Join', fx: (g2) => {
                const n = g2.s.nations[T(g2, t)];
                n.overlord = -1;
                joinOrCreateAxis(g2, t);
              } },
              { label: 'Decline', fx: () => {} },
            ],
          });
        }
      } },
      { label: 'We need no one', fx: () => {} },
    ],
  },
  {
    id: 'yugoslavia', from: [1941, 4, 6], until: [1942, 6, 1], who: 'GER', title: 'The Balkan Flank',
    text: 'A coup in Belgrade has thrown out our friends. Before the great campaign in the east, the Balkans must be secured.',
    cond: (g) => free(g, 'YUG') && war(g, 'GER', 'ENG') && !war(g, 'GER', 'YUG') && !ally(g, 'GER', 'YUG'),
    options: [
      { label: 'Attack Yugoslavia', fx: (g) => {
        declare(g, 'GER', 'YUG');
        if (free(g, 'GRE') && !war(g, 'GER', 'GRE')) declare(g, 'GER', 'GRE');
      } },
      { label: 'Leave the Balkans', fx: () => {} },
    ],
  },
  {
    id: 'barbarossa', from: [1941, 6, 22], until: [1943, 1, 1], who: 'GER', title: 'The War in the East',
    text: 'The pact was only ever a pause. Three army groups stand on the border from the Baltic to the Black Sea.',
    cond: (g) => free(g, 'SOV') && !war(g, 'GER', 'SOV') && (!free(g, 'FRA') || !war(g, 'GER', 'FRA')) &&
      g.s.nations[T(g, 'GER')].divCount >= 45,
    options: [
      { label: 'Invade the Soviet Union', fx: (g) => {
        const a = T(g, 'GER'), b = T(g, 'SOV');
        g.s.nations[a].nonAggression = g.s.nations[a].nonAggression.filter((x) => x.nation !== b);
        g.s.nations[b].nonAggression = g.s.nations[b].nonAggression.filter((x) => x.nation !== a);
        declare(g, 'GER', 'SOV', 'without warning');
        if (free(g, 'FIN') && !war(g, 'FIN', 'SOV') && !ally(g, 'FIN', 'SOV')) declare(g, 'FIN', 'SOV');
        for (const t of ['ITA', 'ROM', 'HUN', 'SLO']) if (free(g, t) && ally(g, t, 'GER')) declare(g, t, 'SOV');
      } },
      { label: 'Keep the peace in the east', fx: () => {} },
    ],
  },
  {
    id: 'lendlease', from: [1941, 3, 11], until: [1945, 1, 1], who: 'USA', title: 'The Arsenal of Democracy',
    text: 'Britain cannot pay for what it needs. We can lend it instead.',
    cond: (g) => free(g, 'ENG') && war(g, 'ENG', 'GER') && !war(g, 'USA', 'GER'),
    options: [
      { label: 'Pass Lend-Lease', fx: (g) => {
        const e = g.s.nations[T(g, 'ENG')];
        e.stock.arms += 900;
        e.stock.planes += 220;
        e.stock.vehicles += 150;
        e.stock.ships += 6;
        g.s.nations[T(g, 'USA')].warSupport += 0.1;
        g.log('The United States sends weapons to Britain under Lend-Lease.', 'event');
      } },
      { label: 'Stay strictly neutral', fx: () => {} },
    ],
  },
  {
    id: 'pearl_harbor', from: [1941, 12, 7], until: [1944, 1, 1], who: 'JAP', title: 'Strike South',
    text: 'The oil embargo leaves us months of fuel. The fleet can cripple the Americans at Pearl Harbor while the army takes the riches of the south.',
    cond: (g) => free(g, 'USA') && !war(g, 'JAP', 'USA') && (war(g, 'JAP', 'CHI') || ally(g, 'JAP', 'GER')),
    options: [
      { label: 'Attack the United States and the European colonies', fx: (g) => {
        declare(g, 'JAP', 'USA', 'with a surprise attack');
        if (free(g, 'ENG') && !war(g, 'JAP', 'ENG')) declare(g, 'JAP', 'ENG');
        if (free(g, 'HOL') && !war(g, 'JAP', 'HOL')) declare(g, 'JAP', 'HOL');
        const usa = T(g, 'USA');
        const allies = g.s.factions.findIndex((f) => f.name === 'Allies');
        if (allies >= 0 && g.s.nations[usa].faction < 0) g.joinFaction(usa, allies);
        g.s.nations[usa].warSupport = 1;
      } },
      { label: 'Negotiate with Washington', fx: (g) => {
        g.s.nations[T(g, 'JAP')].stability -= 0.1;
      } },
    ],
  },
  {
    id: 'axis_usa', from: [1941, 12, 11], until: [1944, 1, 1], who: 'GER', title: 'War with America',
    text: 'Japan has attacked the United States. The pact does not oblige us, but war with America seems inevitable anyway.',
    cond: (g) => war(g, 'JAP', 'USA') && !war(g, 'GER', 'USA') && ally(g, 'GER', 'JAP'),
    options: [
      { label: 'Declare war on the United States', fx: (g) => {
        declare(g, 'GER', 'USA');
        if (free(g, 'ITA') && ally(g, 'ITA', 'GER')) declare(g, 'ITA', 'USA');
      } },
      { label: 'Leave America to Japan', fx: () => {} },
    ],
  },
  {
    id: 'us_entry', from: [1942, 9, 1], until: [1946, 1, 1], who: 'USA', title: 'The Great Crusade',
    text: 'Our convoys are being sunk and Europe is in chains. Congress is ready to vote for war.',
    cond: (g) => free(g, 'GER') && war(g, 'ENG', 'GER') && !war(g, 'USA', 'GER'),
    options: [
      { label: 'Join the Allies and declare war on Germany', fx: (g) => {
        const usa = T(g, 'USA');
        const allies = g.s.factions.findIndex((f) => f.name === 'Allies');
        if (allies >= 0 && g.s.nations[usa].faction < 0) g.joinFaction(usa, allies);
        declare(g, 'USA', 'GER');
      } },
      { label: 'Not yet', fx: () => {} },
    ],
  },
  {
    id: 'soviet_japan', from: [1945, 8, 8], until: [1948, 1, 1], who: 'SOV', title: 'August Storm',
    text: 'The war in Europe is over. Our allies ask us to turn on Japan, and Manchuria is there for the taking.',
    cond: (g) => free(g, 'JAP') && !war(g, 'SOV', 'JAP') && !atWarAny(g.s, T(g, 'SOV')),
    options: [
      { label: 'Declare war on Japan', fx: (g) => declare(g, 'SOV', 'JAP') },
      { label: 'Stay at peace', fx: () => {} },
    ],
  },
];

export function checkEvents(g: Game) {
  const s = g.s;
  for (const ev of EVENTS) {
    if (s.firedEvents.includes(ev.id)) continue;
    const from = hourOf(...ev.from);
    if (s.hour < from) continue;
    if (ev.until && s.hour > hourOf(...ev.until)) {
      s.firedEvents.push(ev.id);
      continue;
    }
    const who = T(g, ev.who);
    if (who < 0 || !s.nations[who].alive || s.nations[who].capitulated) continue;
    if (!ev.cond(g)) continue;
    s.firedEvents.push(ev.id);
    if (who === s.player) {
      pending.set(ev.id, ev.options);
      s.pendingEvents.push({ id: ev.id, title: ev.title, text: ev.text, options: ev.options.map((o) => o.label), nation: who });
    } else ev.options[0].fx(g);
  }
  // nations at war that stalemate for years agree to peace (AI only, not world-war participants)
  if (s.hour % (DAY * 30) === 0) {
    for (let a = 0; a < s.nations.length; a++) for (const b of enemiesOf(s, a)) {
      if (a > b || a === s.player || b === s.player) continue;
      const start = s.war[a][b];
      if (s.hour - start > DAY * 365 * 3 && s.nations[a].surrender < 0.1 && s.nations[b].surrender < 0.1 &&
        !s.nations[a].major && !s.nations[b].major && s.nations[a].faction < 0 && s.nations[b].faction < 0 &&
        s.nations[a].overlord < 0 && s.nations[b].overlord < 0) g.makePeace(a, b);
    }
  }
}

export function resolveEvent(g: Game, id: string, option: number) {
  const s = g.s;
  const k = s.pendingEvents.findIndex((e) => e.id === id);
  if (k < 0) return;
  s.pendingEvents.splice(k, 1);
  const opts = pending.get(id) ?? EVENTS.find((e) => e.id === id)?.options;
  pending.delete(id);
  opts?.[option]?.fx(g);
}

/** Options of pending events are closures; after loading a save, events still waiting fall back to their definition. */
export function restorePending(g: Game) {
  g.s.pendingEvents = g.s.pendingEvents.filter((e) => EVENTS.some((d) => d.id === e.id));
}
