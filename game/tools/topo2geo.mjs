// Converts the Natural Earth 1:50m countries TopoJSON (world-atlas, public domain data) to GeoJSON for build-map.py.
import { readFileSync, writeFileSync } from 'node:fs';
import { feature } from 'topojson-client';
const topo = JSON.parse(readFileSync(new URL('../node_modules/world-atlas/countries-50m.json', import.meta.url)));
const fc = feature(topo, topo.objects.countries);
writeFileSync(process.argv[2], JSON.stringify(fc));
console.log('countries', fc.features.length);
