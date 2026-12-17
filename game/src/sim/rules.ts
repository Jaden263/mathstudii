// Game rules: unit types, equipment, technologies, laws and national programs of Meridian 1936.
import type { BuildType, Item, UnitType } from './types.ts';

export interface UnitDef {
  name: string;
  short: string;
  soft: number;
  hard: number;
  def: number;
  brk: number;
  hardness: number; // 0..1, share of enemy fire that must be anti-tank
  armor: number;
  pierce: number;
  speed: number; // km/h on plains with good roads
  org: number;
  manpower: number;
  cost: Partial<Record<Item, number>>;
  days: number; // training time
  fuel: number; // fuel per day of activity
  needs?: string; // technology
}

export const UNITS: Record<UnitType, UnitDef> = {
  inf: { name: 'Rifle Division', short: 'Rifle', soft: 10, hard: 1.5, def: 22, brk: 4, hardness: 0.05, armor: 0, pierce: 5,
    speed: 4, org: 60, manpower: 12000, cost: { arms: 60 }, days: 50, fuel: 0 },
  mtn: { name: 'Mountain Division', short: 'Mountain', soft: 10, hard: 1.5, def: 23, brk: 5, hardness: 0.05, armor: 0, pierce: 5,
    speed: 4, org: 65, manpower: 9000, cost: { arms: 70 }, days: 60, fuel: 0, needs: 'mtn' },
  mot: { name: 'Motor Rifle Division', short: 'Motor', soft: 12, hard: 2.5, def: 20, brk: 8, hardness: 0.15, armor: 0, pierce: 6,
    speed: 11, org: 55, manpower: 12000, cost: { arms: 60, vehicles: 35 }, days: 60, fuel: 2, needs: 'mot1' },
  arm: { name: 'Armored Division', short: 'Armor', soft: 18, hard: 12, def: 12, brk: 32, hardness: 0.7, armor: 25, pierce: 30,
    speed: 9, org: 45, manpower: 11000, cost: { arms: 25, vehicles: 20, tanks: 40 }, days: 75, fuel: 4, needs: 'arm1' },
  gar: { name: 'Militia Brigade', short: 'Militia', soft: 5, hard: 0.5, def: 15, brk: 2, hardness: 0, armor: 0, pierce: 2,
    speed: 3, org: 40, manpower: 5000, cost: { arms: 25 }, days: 30, fuel: 0 },
};

export const ITEM_INFO: Record<Item, { name: string; cost: number; icon: string; needs?: string }> = {
  arms: { name: 'Infantry arms', cost: 0.5, icon: '🔫' },
  vehicles: { name: 'Trucks & halftracks', cost: 1.5, icon: '🚚', needs: 'mot1' },
  tanks: { name: 'Tanks', cost: 3, icon: '🛡️', needs: 'arm1' },
  planes: { name: 'Aircraft', cost: 6, icon: '✈️' },
  ships: { name: 'Warships', cost: 60, icon: '⚓' },
};

export const BUILDS: Record<BuildType, { name: string; cost: number; max: number; icon: string; needs?: string }> = {
  civ: { name: 'Civilian works', cost: 4800, max: 14, icon: '🏭' },
  mil: { name: 'Arms factory', cost: 4000, max: 14, icon: '⚙️' },
  infra: { name: 'Roads & rail', cost: 1200, max: 5, icon: '🛤️' },
  fort: { name: 'Fortifications', cost: 1400, max: 5, icon: '🧱' },
  refinery: { name: 'Synthetic fuel plant', cost: 3500, max: 3, icon: '🛢️', needs: 'synth' },
};
export const MAX_FACTORIES_PER_PROJECT = 10;

export const TERRAIN_MOD = [
  // move, attack (for the attacker), defense bonus (defender)
  { move: 1.0, atk: 1.0, def: 1.0 }, // plains
  { move: 0.75, atk: 0.85, def: 1.15 }, // forest
  { move: 0.7, atk: 0.8, def: 1.25 }, // hills
  { move: 0.5, atk: 0.6, def: 1.5 }, // mountains
  { move: 0.85, atk: 0.95, def: 1.0 }, // desert
  { move: 0.5, atk: 0.7, def: 1.3 }, // jungle
  { move: 0.8, atk: 0.75, def: 1.35 }, // urban
  { move: 0.55, atk: 0.8, def: 1.1 }, // tundra
  { move: 0.5, atk: 0.75, def: 1.2 }, // marsh
];

export interface TechDef {
  id: string;
  name: string;
  cat: 'Infantry' | 'Armor' | 'Air' | 'Naval' | 'Industry' | 'Doctrine' | 'Science';
  year: number;
  days: number;
  req?: string[];
  desc: string;
  fx: Partial<Record<Fx, number>>;
}

export type Fx =
  | 'infAtk' | 'infDef' | 'antiTank' | 'landAtk' | 'mobileAtk' | 'armorLvl' | 'mobileSpeed' | 'entrench' | 'orgRegen'
  | 'manpower' | 'airQuality' | 'bombing' | 'groundSupport' | 'airDefense' | 'navalQuality' | 'invasion' | 'raiding'
  | 'output' | 'construction' | 'research' | 'efficiencyCap' | 'defense' | 'atom' | 'supply' | 'slots';

export const TECHS: TechDef[] = [
  { id: 'inf1', name: 'Improved Service Rifles', cat: 'Infantry', year: 1936, days: 90, desc: 'Better small arms for rifle units.', fx: { infAtk: 0.1, infDef: 0.05 } },
  { id: 'inf2', name: 'Self-loading Rifles', cat: 'Infantry', year: 1939, days: 140, req: ['inf1'], desc: 'Semi-automatic rifles raise infantry firepower.', fx: { infAtk: 0.15, infDef: 0.1 } },
  { id: 'inf3', name: 'Intermediate-cartridge Rifles', cat: 'Infantry', year: 1943, days: 180, req: ['inf2'], desc: 'Light automatic weapons for every squad.', fx: { infAtk: 0.2, infDef: 0.1 } },
  { id: 'at1', name: 'Towed Anti-tank Guns', cat: 'Infantry', year: 1937, days: 100, req: ['inf1'], desc: 'Infantry can fight armor.', fx: { antiTank: 1 } },
  { id: 'at2', name: 'Heavy Anti-tank Guns', cat: 'Infantry', year: 1941, days: 150, req: ['at1'], desc: 'Guns that pierce medium tanks.', fx: { antiTank: 1 } },
  { id: 'art1', name: 'Divisional Artillery', cat: 'Infantry', year: 1936, days: 100, desc: 'Field guns support every attack.', fx: { landAtk: 0.1 } },
  { id: 'art2', name: 'Self-propelled Guns', cat: 'Infantry', year: 1940, days: 150, req: ['art1'], desc: 'Artillery keeps pace with the advance.', fx: { landAtk: 0.1, mobileAtk: 0.05 } },
  { id: 'art3', name: 'Rocket Artillery', cat: 'Infantry', year: 1942, days: 160, req: ['art2'], desc: 'Massed rocket salvoes.', fx: { landAtk: 0.12 } },
  { id: 'mtn', name: 'Alpine Training', cat: 'Infantry', year: 1936, days: 90, desc: 'Unlocks Mountain Divisions.', fx: {} },
  { id: 'mot1', name: 'Motorized Infantry', cat: 'Armor', year: 1936, days: 100, desc: 'Unlocks Motor Rifle Divisions and truck production.', fx: {} },
  { id: 'arm1', name: 'Light Tanks', cat: 'Armor', year: 1936, days: 110, desc: 'Unlocks Armored Divisions and tank production.', fx: { armorLvl: 1 } },
  { id: 'arm2', name: 'Medium Tanks', cat: 'Armor', year: 1939, days: 160, req: ['arm1'], desc: 'Balanced tanks: stronger armor and guns.', fx: { armorLvl: 1 } },
  { id: 'arm3', name: 'Improved Medium Tanks', cat: 'Armor', year: 1942, days: 190, req: ['arm2'], desc: 'Long guns and sloped armor.', fx: { armorLvl: 1 } },
  { id: 'arm4', name: 'Main Battle Tank Prototypes', cat: 'Armor', year: 1945, days: 220, req: ['arm3'], desc: 'The tank of the next decade.', fx: { armorLvl: 1 } },
  { id: 'mot2', name: 'Mechanized Infantry', cat: 'Armor', year: 1940, days: 150, req: ['mot1'], desc: 'Armored carriers: mobile units hit harder.', fx: { mobileAtk: 0.1, mobileSpeed: 0.1 } },
  { id: 'air1', name: 'Monoplane Fighters', cat: 'Air', year: 1936, days: 100, desc: 'Modern fighters.', fx: { airQuality: 0.15 } },
  { id: 'air2', name: 'Fast Interceptors', cat: 'Air', year: 1939, days: 150, req: ['air1'], desc: 'Faster, better-armed fighters.', fx: { airQuality: 0.2 } },
  { id: 'air3', name: 'Jet Engines', cat: 'Air', year: 1944, days: 220, req: ['air2'], desc: 'Jet fighters outclass propeller aircraft.', fx: { airQuality: 0.35 } },
  { id: 'cas', name: 'Dive Bombers', cat: 'Air', year: 1937, days: 110, req: ['air1'], desc: 'Close air support for the front.', fx: { groundSupport: 0.5 } },
  { id: 'bomb1', name: 'Four-engine Bombers', cat: 'Air', year: 1938, days: 140, req: ['air1'], desc: 'Bomb enemy industry from afar.', fx: { bombing: 1 } },
  { id: 'radar0', name: 'Radio Direction Finding', cat: 'Air', year: 1936, days: 90, desc: 'Early warning against air raids.', fx: { airDefense: 0.1 } },
  { id: 'radar', name: 'Radar Networks', cat: 'Air', year: 1939, days: 140, req: ['radar0'], desc: 'Fighters meet bombers before they strike.', fx: { airDefense: 0.25 } },
  { id: 'nav1', name: 'Fleet Destroyers', cat: 'Naval', year: 1936, days: 100, desc: 'Escorts for convoys and landings.', fx: { navalQuality: 0.1 } },
  { id: 'nav2', name: 'Fleet Carriers', cat: 'Naval', year: 1938, days: 160, req: ['nav1'], desc: 'Naval air power.', fx: { navalQuality: 0.25 } },
  { id: 'sub', name: 'Ocean-going Submarines', cat: 'Naval', year: 1937, days: 120, req: ['nav1'], desc: 'Raid enemy trade, cutting imports.', fx: { raiding: 1 } },
  { id: 'amph', name: 'Landing Craft', cat: 'Naval', year: 1940, days: 140, req: ['nav1'], desc: 'Halves the penalty of landing from the sea.', fx: { invasion: 0.5 } },
  { id: 'ind1', name: 'Assembly Lines', cat: 'Industry', year: 1936, days: 110, desc: '+10% factory output.', fx: { output: 0.1 } },
  { id: 'ind2', name: 'Flow Production', cat: 'Industry', year: 1938, days: 150, req: ['ind1'], desc: '+10% factory output, higher line efficiency.', fx: { output: 0.1, efficiencyCap: 0.05 } },
  { id: 'ind3', name: 'Dispersed Industry', cat: 'Industry', year: 1941, days: 180, req: ['ind2'], desc: '+10% output, halves bombing damage.', fx: { output: 0.1 } },
  { id: 'con1', name: 'Construction Engineering', cat: 'Industry', year: 1936, days: 100, desc: '+15% construction speed.', fx: { construction: 0.15 } },
  { id: 'con2', name: 'Prefabricated Building', cat: 'Industry', year: 1939, days: 140, req: ['con1'], desc: '+15% construction speed.', fx: { construction: 0.15 } },
  { id: 'synth', name: 'Synthetic Fuel', cat: 'Industry', year: 1937, days: 120, desc: 'Unlocks synthetic fuel plants.', fx: {} },
  { id: 'logi', name: 'Motor Transport Columns', cat: 'Industry', year: 1938, days: 130, desc: 'Supply reaches further from depots.', fx: { supply: 0.2 } },
  { id: 'comp', name: 'Electronic Computing', cat: 'Science', year: 1940, days: 160, desc: '+10% research speed.', fx: { research: 0.1 } },
  { id: 'lab', name: 'National Laboratories', cat: 'Science', year: 1938, days: 150, desc: 'One more research slot.', fx: { slots: 1 } },
  { id: 'atom1', name: 'Nuclear Physics', cat: 'Science', year: 1942, days: 200, req: ['comp'], desc: 'The road to atomic power.', fx: {} },
  { id: 'atom2', name: 'Atomic Weapon', cat: 'Science', year: 1945, days: 300, req: ['atom1'], desc: 'One atomic strike per 180 days against a city.', fx: { atom: 1 } },
  { id: 'doc_mobile', name: 'Deep Maneuver', cat: 'Doctrine', year: 1936, days: 120, desc: 'Mobile units +15% attack and +10% speed.', fx: { mobileAtk: 0.15, mobileSpeed: 0.1 } },
  { id: 'doc_def', name: 'Defense in Depth', cat: 'Doctrine', year: 1936, days: 120, desc: 'Entrenchment +50%, defense +10%.', fx: { entrench: 0.5, defense: 0.1 } },
  { id: 'doc_mass', name: 'Mass Mobilization', cat: 'Doctrine', year: 1936, days: 120, desc: 'Manpower +20%, faster recovery.', fx: { manpower: 0.2, orgRegen: 0.2 } },
  { id: 'doc_comb', name: 'Combined Arms', cat: 'Doctrine', year: 1940, days: 170, desc: 'All land units +10% attack, air support +25%.', fx: { landAtk: 0.1, groundSupport: 0.25 } },
];
export const TECH_BY_ID: Record<string, TechDef> = Object.fromEntries(TECHS.map((t) => [t.id, t]));

export const ECONOMY_LAWS = [
  { name: 'Peacetime Economy', consumer: 0.35, output: 0.85, ws: 0 },
  { name: 'Rearmament', consumer: 0.25, output: 0.95, ws: 0.15 },
  { name: 'War Economy', consumer: 0.15, output: 1.05, ws: 0.45 },
  { name: 'Total War', consumer: 0.08, output: 1.15, ws: 0.75 },
];
export const DRAFT_LAWS = [
  { name: 'Volunteers', share: 0.015, ws: 0 },
  { name: 'Limited Draft', share: 0.03, ws: 0.15 },
  { name: 'General Draft', share: 0.06, ws: 0.45 },
  { name: 'Total Mobilization', share: 0.1, ws: 0.75 },
];
export const LAW_COST = 120;

export interface DirectiveDef {
  id: string;
  name: string;
  cost: number;
  days: number; // 0 = instant
  desc: string;
  fx?: Partial<Record<Fx, number>>;
}
export const DIRECTIVES: DirectiveDef[] = [
  { id: 'plan', name: 'Industrial Expansion Plan', cost: 100, days: 365, desc: '+20% construction speed for a year.', fx: { construction: 0.2 } },
  { id: 'rearm', name: 'Rearmament Drive', cost: 100, days: 365, desc: '+10% factory output for a year.', fx: { output: 0.1 } },
  { id: 'grants', name: 'Research Grants', cost: 90, days: 365, desc: '+15% research speed for a year.', fx: { research: 0.15 } },
  { id: 'propaganda', name: 'Propaganda Campaign', cost: 75, days: 0, desc: '+12% war support.' },
  { id: 'unity', name: 'National Unity Drive', cost: 75, days: 0, desc: '+10% stability.' },
  { id: 'reserves', name: 'Call Up Reserves', cost: 100, days: 0, desc: 'Manpower +1% of the population; −5% stability.' },
  { id: 'forts', name: 'Fortify the Frontier', cost: 110, days: 0, desc: '+2 fortification levels in up to 12 border provinces.' },
  { id: 'rail', name: 'Rail Expansion', cost: 100, days: 0, desc: '+1 roads & rail in the 15 worst-connected home provinces.' },
  { id: 'mobilize', name: 'Emergency Mobilization', cost: 150, days: 0, desc: 'Raise 4 militia brigades at the capital at once (needs arms).' },
];

export const SPEEDS = [0, 3, 8, 16, 36, 72]; // game hours per real second
