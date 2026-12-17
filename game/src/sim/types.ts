// Core data types of Meridian 1936. The simulation is plain data so it can be saved as JSON
// and run headless (tools/simtest.ts) without any rendering code.

export const TERRAIN = ['Plains', 'Forest', 'Hills', 'Mountains', 'Desert', 'Jungle', 'Urban', 'Tundra', 'Marsh'] as const;
export type Ideology = 'democratic' | 'fascist' | 'communist' | 'neutral';
export type UnitType = 'inf' | 'mtn' | 'mot' | 'arm' | 'gar';
export type Item = 'arms' | 'vehicles' | 'tanks' | 'planes' | 'ships';
export const ITEMS: Item[] = ['arms', 'vehicles', 'tanks', 'planes', 'ships'];
export type BuildType = 'civ' | 'mil' | 'infra' | 'fort' | 'refinery';

/** Static map: everything that never changes during a game. */
export interface MapData {
  n: number;
  regions: string[];
  regionParent: string[];
  name: string[];
  lon: Float64Array;
  lat: Float64Array;
  vec: Float64Array; // unit vectors, 3 per province (x, y, z) with y = north
  region: Int32Array;
  area: Float64Array; // km^2
  pop: Float64Array; // population of towns (present-day figures, used only as weights)
  terrain: Uint8Array;
  coast: Uint16Array; // coastal pixels; > 0 means the province touches the sea
  city: Uint8Array;
  adj: number[][]; // neighbours
  adjFlag: number[][]; // 1 river crossing, 2 strait
  adjDist: number[][]; // km between centres
  rivers: number[][];
}

export interface ProdLine {
  item: Item;
  factories: number;
  eff: number; // 0.1 .. 1, grows while the line runs
  progress: number; // cost points towards the next item
}

export interface Build {
  type: BuildType;
  prov: number;
  progress: number;
  cost: number;
}

export interface Training {
  type: UnitType;
  prov: number;
  days: number;
  total: number;
}

export interface Nation {
  tag: string;
  name: string;
  color: string;
  ideology: Ideology;
  gov: string; // shown name of the government type
  major: boolean;
  capital: number;
  alive: boolean;
  capitulated: boolean;
  overlord: number; // -1 none
  faction: number; // -1 none
  basePop: number; // millions, 1936
  // economy
  mpPool: number; // available manpower (people)
  mpUsed: number; // drafted so far
  influence: number;
  stability: number; // 0..1
  warSupport: number; // 0..1
  economyLaw: number; // 0..3
  draftLaw: number; // 0..3
  stock: Record<Item, number>;
  fuel: number;
  lines: ProdLine[];
  builds: Build[];
  training: Training[];
  research: { tech: string; progress: number }[];
  techs: string[];
  directives: { id: string; until: number }[];
  wargoals: { target: number; days: number }[];
  guarantees: number[];
  nonAggression: { nation: number; until: number }[];
  truceUntil: number;
  bombDamage: number; // 0..0.4, reduces factory output
  autoTrade: boolean;
  // derived each day (not trusted from saves)
  civTotal: number;
  milTotal: number;
  civFree: number;
  oil: number;
  steel: number;
  oilNeed: number;
  steelNeed: number;
  tradeFactories: number;
  airPower: number;
  navalPower: number;
  surrender: number; // 0..1 progress to capitulation
  surrenderLimit: number;
  casualties: number;
  divCount: number;
  coreCount0: number;
  atomReady: number;
  ai: boolean;
}

export interface Division {
  id: number;
  nation: number;
  type: UnitType;
  name: string;
  prov: number;
  path: number[];
  progress: number; // km towards path[0]
  str: number; // 0..1
  org: number; // 0..maxOrg
  entrench: number; // 0..1.5
  xp: number;
  auto: number; // 0 manual, 1 hold fronts, 2 attack
  sea: null | { from: number; to: number; hours: number; total: number; invade: boolean };
  combat: boolean;
  retreating: boolean;
  lastBattle: number;
}

export interface Faction {
  name: string;
  leader: number;
  color: string;
}

export interface GameEvent {
  id: string;
  title: string;
  text: string;
  options: string[];
  nation: number; // who decides
  data?: Record<string, number>;
}

export interface LogEntry {
  t: number;
  text: string;
  kind: 'war' | 'peace' | 'info' | 'battle' | 'event' | 'tech';
  nations?: number[];
}

export interface GameState {
  version: number;
  hour: number; // hours since 1 Jan 1936 00:00
  seed: number;
  player: number;
  nations: Nation[];
  factions: Faction[];
  war: number[][]; // war[a][b] = hour the war started, or -1
  owner: number[];
  controller: number[];
  core: number[]; // nation that holds this province as home territory (-1 colony/none)
  colony: number[]; // 1 = colonial territory (low manpower, no factories built quickly)
  civ: number[];
  mil: number[];
  infra: number[];
  fort: number[];
  vp: number[];
  ppop: number[]; // population in millions (1936 estimate)
  oilRes: number[];
  steelRes: number[];
  refinery: number[];
  divisions: Division[];
  nextDivId: number;
  tension: number; // 0..100 world tension
  firedEvents: string[];
  pendingEvents: GameEvent[];
  log: LogEntry[];
  gameOver: null | { text: string; won: boolean };
  supplyDay: number;
  stats: { battlesWon: number; provincesTaken: number };
  /** The player's ministers: parts of the economy run by the AI on the player's behalf. */
  assist?: { research: boolean; production: boolean; construction: boolean };
}

export const DAY = 24;
export const START_YEAR = 1936;

export function dateOf(hour: number): Date {
  return new Date(Date.UTC(START_YEAR, 0, 1) + hour * 3600_000);
}

export function hourOf(y: number, m: number, d: number): number {
  return (Date.UTC(y, m - 1, d) - Date.UTC(START_YEAR, 0, 1)) / 3600_000;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function fmtDate(hour: number, withHour = false): string {
  const d = dateOf(hour);
  const s = `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
  return withHour ? `${String(d.getUTCHours()).padStart(2, '0')}:00, ${s}` : s;
}
