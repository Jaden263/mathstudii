# Meridian 1936

An original grand strategy game set from 1936 to 1948, played on a 3D globe and built for phones.
Lead any of 77 nations through the decade: build industry, research technology, raise and command
armies, justify wars, form alliances, and watch history unfold through events.

This is a standalone web app (a PWA) in its own folder; it shares nothing with the MathStudii app
in the parent folder.

## What is in it

- **3D globe** with NASA Blue Marble satellite imagery and relief shading, real coastlines, rivers
  and 1936 borders, an atmosphere, and borders computed per pixel so they stay sharp at every zoom.
  The camera tilts toward the horizon when you zoom in.
- **2,410 provinces** built from Natural Earth data, each with terrain, population, victory points,
  factories, infrastructure, forts, oil and steel.
- **Divisions as tabletop miniatures** (rifle, mountain, motor, armor, militia, troop ships), with
  movement arrows, battle highlights, encirclement and retreat.
- **Simulation**: hourly movement and combat (terrain, rivers, straits, landings, forts, entrenchment,
  air superiority, armor and piercing, winter); daily economy (civilian and arms works, production lines
  with efficiency, construction, oil, steel, fuel and trade), supply networks from depots and ports,
  manpower, research (about 40 technologies), laws, national programs, war support, stability and
  world tension.
- **Diplomacy**: war justification, declarations, guarantees, alliances (found, invite, join, leave),
  peace deals, capitulation, annexation and liberation.
- **Historical events** from the Rhineland to the Pacific war; AI nations follow history, you choose.
- **AI** for every nation: economy, research, production, construction, front lines, attacks and
  naval landings. Your own divisions can be handed to the AI per division or for the whole army, and
  ministers can manage your production, research and construction.
- **Mobile UI**: touch controls (drag, pinch, tap, hold to multi-select), bottom-sheet panels, map
  modes (political, terrain, supply, alliances), autosave every month, save and load, and offline play
  after the first visit.

## Run it

```bash
cd game
npm install
npm run dev        # development server, reachable from a phone on the same network
npm run build      # production build in game/dist (relative paths: host it anywhere)
npm run simtest    # runs the world with every nation under AI control and prints yearly stats
```

To play on a phone, open the hosted build in the browser and use "Add to Home Screen": it then
starts full screen and works offline. It needs WebGL 2, which every current phone browser supports.

## Rebuilding the map

`public/data` is generated and checked in. To rebuild it, put the raw public-domain inputs in a
folder (for example `../tmp-raw`):

- `countries50.geojson`: written by `node tools/topo2geo.mjs ../tmp-raw/countries50.geojson`
  from the `world-atlas` package (Natural Earth 1:50m countries)
- `places10.geojson`, `rivers50.geojson`: Natural Earth 1:10m populated places and 1:50m rivers
- `earth-blue-marble.jpg` (4096x2048) and `earth-topology.png` (2048x1024): NASA imagery

then run `python3 tools/build-map.py ../tmp-raw public/data` (needs numpy, scipy and Pillow).

## Credits and licences

- Satellite imagery and elevation: NASA Blue Marble (public domain).
- Borders, places and rivers: [Natural Earth](https://www.naturalearthdata.com/) (public domain).
- 3D rendering: [three.js](https://threejs.org/) (MIT).

Meridian 1936 is an original game. Its rules, numbers, technologies, events and text were written
for it. It is not affiliated with or endorsed by any publisher of other strategy games.
