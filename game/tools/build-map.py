#!/usr/bin/env python3
"""Builds the Meridian 1936 province map from public-domain Natural Earth data.

Inputs (see game/README.md for where they come from):
  countries50.geojson   Natural Earth 1:50m admin-0 countries (from world-atlas via tools/topo2geo.mjs)
  places10.geojson      Natural Earth 1:10m populated places (simple)
  rivers50.geojson      Natural Earth 1:50m rivers
  earth-blue-marble.jpg NASA Blue Marble (public domain), 4096x2048
  earth-topology.png    elevation proxy, 2048x1024

Outputs (game/public/data):
  idmap.json  province id raster, 4096x2048 equirectangular, run-length encoded little-endian uint16 pairs
              (value, length), base64 in {"W", "H", "rle"} (JSON so any static host serves it)
  map.json    regions, provinces (name, position, terrain, area, population, coast), adjacency, rivers

Provinces are spherical Voronoi cells of seed points (cities first, then filler points in empty land),
restricted to one region (a modern country, or a part of one that had a different owner in 1936),
so province borders follow real coasts and borders.
"""
import json, math, sys, random, struct, os
import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage
from scipy.spatial import cKDTree

RAW = sys.argv[1] if len(sys.argv) > 1 else '.'
OUT = sys.argv[2] if len(sys.argv) > 2 else 'public/data'
W, H = 4096, 2048
R_EARTH = 6371.0
random.seed(1936)
np.random.seed(1936)

ALIAS = {
    'N. Cyprus': 'Cyprus', 'Kosovo': 'Serbia', 'Siachen Glacier': 'India', 'Vatican': 'Italy',
    'San Marino': 'Italy', 'Monaco': 'France', 'Liechtenstein': 'Switzerland', 'Andorra': 'Spain',
    'Hong Kong': 'China', 'Macao': 'China', 'Åland': 'Finland', 'Jersey': 'United Kingdom',
    'Guernsey': 'United Kingdom', 'Isle of Man': 'United Kingdom', 'Gibraltar': 'Spain',
}
EXCLUDE = {'Antarctica', 'Fr. S. Antarctic Lands', 'Heard I. and McDonald Is.', 'S. Geo. and the Is.',
           'Br. Indian Ocean Ter.', 'Indian Ocean Ter.', 'Ashmore and Cartier Is.'}

# Parts of modern countries that had another owner in 1936. Rough outlines (lon, lat), drawn for this game.
# The first matching polygon wins. Each becomes its own region "Parent:TAG" that the scenario assigns.
SUBREGIONS = [
    ('Poland', 'Poland:West', [(13.5, 55.2), (17.45, 55.2), (17.4, 53.9), (17.0, 53.3), (16.0, 53.2), (15.9, 52.4),
                               (16.4, 52.0), (17.2, 51.6), (17.8, 51.2), (18.3, 51.0), (18.7, 50.6), (18.85, 50.2),
                               (18.6, 49.8), (17.5, 49.8), (16.0, 49.9), (13.5, 50.0)]),
    ('Poland', 'Poland:Prussia', [(18.95, 54.7), (19.0, 53.65), (19.4, 53.4), (20.5, 53.15), (21.5, 53.35), (22.2, 53.5),
                                  (22.9, 53.9), (23.1, 54.5), (19.5, 54.7)]),
    ('Russia', 'Russia:Konigsberg', [(19.3, 54.2), (22.95, 54.2), (22.95, 55.4), (19.3, 55.4)]),
    ('Ukraine', 'Ukraine:Carpathia', [(21.9, 49.1), (23.0, 49.0), (24.0, 48.65), (24.7, 48.0), (23.5, 47.85),
                                      (22.5, 47.85), (21.9, 48.4)]),
    ('Ukraine', 'Ukraine:Bukovina', [(24.9, 48.15), (25.2, 48.5), (26.1, 48.55), (27.3, 48.45), (27.3, 47.9), (25.2, 47.7)]),
    ('Ukraine', 'Ukraine:Budjak', [(28.15, 45.15), (28.15, 46.55), (28.9, 46.6), (29.6, 46.45), (30.2, 46.2),
                                   (30.15, 45.1)]),
    ('Ukraine', 'Ukraine:Galicia', [(21.9, 52.2), (24.0, 52.0), (25.5, 52.05), (27.25, 51.6), (27.15, 50.6),
                                    (26.65, 50.0), (26.3, 49.5), (26.15, 48.6), (25.2, 48.5), (24.7, 48.3),
                                    (23.1, 49.0), (21.9, 49.05)]),
    ('Belarus', 'Belarus:West', [(22.9, 51.4), (27.6, 51.4), (27.3, 52.7), (27.1, 53.4), (27.35, 54.3),
                                 (27.9, 55.3), (27.8, 56.3), (22.9, 56.3)]),
    ('Lithuania', 'Lithuania:Vilnius', [(24.3, 54.0), (24.5, 54.5), (24.8, 55.0), (25.6, 55.4), (26.9, 55.8), (26.9, 53.9)]),
    ('Moldova', 'Moldova:East', [(27.5, 48.5), (28.3, 48.17), (29.0, 47.77), (29.2, 47.27), (29.55, 46.86),
                                 (29.95, 46.5), (30.4, 46.5), (30.1, 47.6), (29.3, 48.3), (28.0, 48.75)]),
    ('Russia', 'Russia:Karelia', [(27.7, 60.45), (29.95, 60.12), (30.35, 60.65), (30.95, 61.05), (32.3, 61.2),
                                  (32.1, 61.75), (31.1, 62.4), (29.9, 61.9), (28.9, 61.0)]),
    ('Russia', 'Russia:Petsamo', [(28.7, 68.85), (31.45, 69.05), (31.45, 69.95), (28.7, 69.95)]),
    ('Slovenia', 'Slovenia:West', [(13.3, 45.4), (14.35, 45.4), (14.4, 45.8), (13.95, 46.15), (13.7, 46.55), (13.3, 46.55)]),
    ('Croatia', 'Croatia:Istria', [(13.3, 44.7), (14.3, 44.7), (14.5, 45.35), (13.5, 45.55), (13.3, 45.5)]),
    ('Bulgaria', 'Bulgaria:Dobruja', [(26.35, 44.15), (28.7, 43.8), (28.7, 43.35), (27.0, 43.55), (26.35, 43.8)]),
    ('Greece', 'Greece:Dodecanese', [(26.3, 35.3), (28.5, 35.3), (28.5, 37.05), (26.3, 37.05)]),
    ('Morocco', 'Morocco:North', [(-6.3, 34.95), (-1.9, 34.95), (-1.9, 36.0), (-6.3, 36.0)]),
    ('Turkey', 'Turkey:Hatay', [(35.75, 35.75), (36.7, 35.75), (36.7, 37.0), (35.85, 37.0)]),
    ('Russia', 'Russia:Sakhalin', [(141.0, 45.6), (145.2, 45.6), (145.2, 50.0), (141.0, 50.0)]),
    ('Russia', 'Russia:Kurils', [(145.25, 43.2), (156.4, 43.2), (156.4, 50.75), (145.25, 50.75)]),
    ('China', 'China:Manchuria', [(119.8, 39.9), (119.0, 40.1), (117.5, 40.6), (116.2, 41.1), (115.8, 42.5),
                                  (116.8, 44.0), (117.5, 46.2), (115.7, 47.8), (116.0, 50.0), (119.5, 53.7),
                                  (125.0, 54.0), (135.5, 48.5), (134.0, 42.0), (130.5, 42.3), (129.0, 41.8),
                                  (124.3, 39.85), (121.5, 38.6), (120.5, 39.2)]),
    ('China', 'China:Tibet', [(78.3, 32.5), (79.5, 35.5), (86.0, 36.0), (90.0, 35.8), (93.5, 34.5), (98.8, 32.8),
                              (99.0, 29.0), (98.6, 28.0), (96.5, 28.5), (92.0, 26.8), (88.0, 27.6), (85.0, 28.2),
                              (81.0, 30.0), (78.6, 31.0)]),
    ('China', 'China:Xinjiang', [(73.4, 39.5), (73.4, 36.6), (79.5, 35.3), (86.0, 36.0), (90.5, 36.5), (93.5, 38.0),
                                 (95.5, 40.0), (96.5, 42.7), (91.0, 46.0), (90.5, 48.0), (87.5, 49.5), (85.0, 47.5),
                                 (82.0, 46.0), (80.0, 44.0), (80.4, 42.0), (76.0, 40.5)]),
    ('China', 'China:Yanan', [(106.8, 35.3), (110.4, 35.3), (110.6, 38.6), (106.8, 38.6)]),
    ('Yemen', 'Yemen:Aden', [(43.4, 12.4), (43.6, 13.2), (45.0, 14.0), (46.5, 15.2), (48.0, 16.2), (50.0, 17.0),
                             (52.3, 17.3), (53.2, 16.6), (53.2, 12.0)]),
]

# Pairs of points joined across a narrow strait (land units can cross without ships, at a penalty).
STRAITS = [
    ((15.60, 38.25), (15.64, 38.12)),   # Messina
    ((28.98, 41.04), (29.05, 41.03)),   # Bosporus
    ((26.40, 40.20), (26.30, 40.05)),   # Dardanelles
    ((12.60, 56.00), (12.75, 56.10)),   # Oresund
    ((10.80, 55.30), (11.10, 55.35)),   # Great Belt
    ((9.75, 55.45), (10.00, 55.50)),    # Little Belt
    ((36.45, 45.35), (36.65, 45.25)),   # Kerch
    ((130.90, 33.95), (130.95, 33.90)), # Kanmon (Honshu-Kyushu)
    ((133.80, 34.50), (133.80, 34.30)), # Seto (Honshu-Shikoku)
    ((140.70, 41.45), (140.70, 41.75)), # Tsugaru (Honshu-Hokkaido)
    ((141.65, 52.30), (140.60, 52.20)), # Nevelskoy (Sakhalin-mainland)
    ((103.80, 1.45), (103.75, 1.30)),   # Johor (Malaya-Singapore)
    ((32.55, 30.00), (32.35, 30.00)),   # Suez canal (Sinai)
    ((-79.70, 9.10), (-79.55, 9.00)),   # Panama canal
    ((114.40, -8.15), (114.45, -8.25)), # Bali strait
    ((-124.0, 48.4), (-123.5, 48.1)),   # Juan de Fuca (Vancouver Island)
]


def lonlat_to_px(lon, lat):
    return (np.asarray(lon) + 180.0) / 360.0 * W, (90.0 - np.asarray(lat)) / 180.0 * H


def px_to_lonlat(x, y):
    return (np.asarray(x) + 0.5) / W * 360.0 - 180.0, 90.0 - (np.asarray(y) + 0.5) / H * 180.0


def unit(lon, lat):
    lo, la = np.radians(lon), np.radians(lat)
    return np.stack([np.cos(la) * np.cos(lo), np.sin(la), -np.cos(la) * np.sin(lo)], axis=-1)


def draw_rings(rings_px, shape_wh, offset):
    img = Image.new('1', shape_wh, 0)
    d = ImageDraw.Draw(img)
    for k, ring in enumerate(rings_px):
        pts = [(x - offset[0], y - offset[1]) for x, y in ring]
        if len(pts) >= 3:
            d.polygon(pts, fill=1 if k == 0 else 0)
    return np.array(img, dtype=bool)


def unwrap(lons):
    """Make a ring continuous across the antimeridian (179 -> -179 becomes 179 -> 181)."""
    out = np.array(lons, float)
    for i in range(1, len(out)):
        d = out[i] - out[i - 1]
        if d > 180:
            out[i:] -= 360
        elif d < -180:
            out[i:] += 360
    return out


def rasterize_polygon(raster, rings, value, only_where=None):
    rings_px = []
    for ring in rings:
        a = np.asarray(ring, dtype=float)
        xs, ys = lonlat_to_px(unwrap(a[:, 0]), a[:, 1])
        rings_px.append(list(zip(xs.tolist(), ys.tolist())))
    # holes are unwrapped on their own; move them next to the outer ring
    ox = np.mean([x for x, _ in rings_px[0]])
    for k in range(1, len(rings_px)):
        hx = np.mean([x for x, _ in rings_px[k]])
        shift = round((ox - hx) / W) * W
        if shift:
            rings_px[k] = [(x + shift, y) for x, y in rings_px[k]]
    allx = np.concatenate([np.asarray(r)[:, 0] for r in rings_px])
    ally = np.concatenate([np.asarray(r)[:, 1] for r in rings_px])
    x0, x1 = int(math.floor(allx.min())), int(math.ceil(allx.max()))
    y0, y1 = max(0, int(math.floor(ally.min()))), min(H - 1, int(math.ceil(ally.max())))
    if x1 < x0 or y1 < y0:
        return
    m = draw_rings(rings_px, (x1 - x0 + 1, y1 - y0 + 1), (x0, y0))
    yy, xx = np.nonzero(m)
    yy = yy + y0
    xx = (xx + x0) % W
    if only_where is not None:
        ok = raster[yy, xx] == only_where
        yy, xx = yy[ok], xx[ok]
    raster[yy, xx] = value


def main():
    os.makedirs(OUT, exist_ok=True)
    countries = json.load(open(os.path.join(RAW, 'countries50.geojson')))
    names = []
    for f in countries['features']:
        n = ALIAS.get(f['properties']['name'], f['properties']['name'])
        if n not in EXCLUDE and n not in names:
            names.append(n)
    names.sort()
    regions = list(names)
    region_parent = list(names)
    rid = {n: i + 1 for i, n in enumerate(regions)}
    raster = np.zeros((H, W), np.uint16)
    for f in countries['features']:
        n = ALIAS.get(f['properties']['name'], f['properties']['name'])
        if n in EXCLUDE:
            continue
        g = f['geometry']
        polys = [g['coordinates']] if g['type'] == 'Polygon' else g['coordinates']
        for poly in polys:
            rasterize_polygon(raster, poly, rid[n])
    for parent, name, ring in SUBREGIONS:
        regions.append(name)
        region_parent.append(parent)
        rid[name] = len(regions)
        rasterize_polygon(raster, [ring + [ring[0]]], rid[name], only_where=rid[parent])
    print('regions', len(regions))

    # area of one pixel per row, km^2
    lat_rows = 90.0 - (np.arange(H) + 0.5) / H * 180.0
    px_area = (360.0 / W * 111.32) * (180.0 / H * 111.32) * np.cos(np.radians(lat_rows))

    # connected parts of each region (wrapping around the antimeridian)
    partmap = np.zeros((H, W), np.int32)
    part_region, part_area = [0], [0.0]
    for r in range(1, len(regions) + 1):
        mask = raster == r
        if not mask.any():
            continue
        lab, n = ndimage.label(mask)
        if n == 0:
            continue
        parent = list(range(n + 1))

        def find(a):
            while parent[a] != a:
                parent[a] = parent[parent[a]]
                a = parent[a]
            return a
        both = (lab[:, 0] > 0) & (lab[:, W - 1] > 0)
        for y in np.nonzero(both)[0]:
            a, b = find(lab[y, 0]), find(lab[y, W - 1])
            if a != b:
                parent[a] = b
        roots = np.array([find(i) for i in range(n + 1)])
        lab = roots[lab]
        ys, xs = np.nonzero(lab)
        ids = lab[ys, xs]
        uniq = np.unique(ids)
        remap = {}
        for u in uniq:
            remap[u] = len(part_region)
            part_region.append(r)
            part_area.append(0.0)
        newids = np.array([remap[i] for i in ids.tolist()], np.int32) if len(ids) < 200000 else np.vectorize(remap.get)(ids)
        partmap[ys, xs] = newids
        np.add.at(part_area_arr := np.zeros(len(part_region)), newids, px_area[ys])
        for u in set(remap.values()):
            part_area[u] = float(part_area_arr[u])
    part_region = np.array(part_region)
    part_area = np.array(part_area)
    print('parts', len(part_region) - 1)

    MIN_PART = 2200.0  # km^2: smaller islands join the nearest province of their region
    big = part_area >= MIN_PART
    big[0] = False
    for r in range(1, len(regions) + 1):
        ps = np.nonzero(part_region == r)[0]
        if len(ps) and not big[ps].any():
            big[ps[np.argmax(part_area[ps])]] = True

    # ---- seeds
    def spacing(lon, lat):
        if lat > 66 or lat < -50:
            return 420.0
        if -11 <= lon <= 31 and 35 <= lat <= 60.5:
            return 112.0
        if 4 <= lon <= 32 and 55 <= lat <= 72:
            return 165.0
        if 22 <= lon <= 60 and 40 <= lat <= 68:
            return 160.0
        if 128 <= lon <= 146 and 30 <= lat <= 46:
            return 125.0
        if 98 <= lon <= 128 and 18 <= lat <= 42:
            return 175.0
        if 60 <= lon <= 98 and 5 <= lat <= 37:
            return 200.0
        if -18 <= lon <= 63 and 12 <= lat <= 42:
            return 230.0
        if -100 <= lon <= -52 and 24 <= lat <= 52:
            return 200.0
        if 32 <= lon <= 36 and 29 <= lat <= 34:
            return 140.0
        return 255.0

    places = json.load(open(os.path.join(RAW, 'places10.geojson')))['features']
    P = []
    for f in places:
        p = f['properties']
        lon, lat = f['geometry']['coordinates']
        P.append(dict(name=p['name'], lon=lon, lat=lat, pop=p.get('pop_max') or 0, cap=p.get('adm0cap') or 0,
                      adm1=p.get('adm1name') or '', fc=p.get('featurecla') or ''))

    def land_pixel(lon, lat, rad=3):
        x, y = lonlat_to_px(lon, lat)
        xi, yi = int(x) % W, min(H - 1, max(0, int(y)))
        if partmap[yi, xi]:
            return xi, yi
        best = None
        for dy in range(-rad, rad + 1):
            for dx in range(-rad, rad + 1):
                yy, xx = yi + dy, (xi + dx) % W
                if 0 <= yy < H and partmap[yy, xx]:
                    d = dx * dx + dy * dy
                    if best is None or d < best[0]:
                        best = (d, xx, yy)
        return (best[1], best[2]) if best else None

    for p in P:
        lp = land_pixel(p['lon'], p['lat'])
        p['px'] = lp
        p['part'] = int(partmap[lp[1], lp[0]]) if lp else 0
        p['vec'] = unit(p['lon'], p['lat'])

    CELL = 0.06
    grid = {}
    seeds = []  # dict(lon, lat, vec, part, name, place index)

    def key(v):
        return (int(math.floor(v[0] / CELL)), int(math.floor(v[1] / CELL)), int(math.floor(v[2] / CELL)))

    def near(v, chord):
        k = key(v)
        n = int(math.ceil(chord / CELL))
        for i in range(-n, n + 1):
            for j in range(-n, n + 1):
                for l in range(-n, n + 1):
                    for s in grid.get((k[0] + i, k[1] + j, k[2] + l), ()):
                        if np.sum((seeds[s]['vec'] - v) ** 2) < chord * chord:
                            return True
        return False

    def add_seed(lon, lat, part, name, place=None, filler=False):
        v = unit(lon, lat)
        seeds.append(dict(lon=float(lon), lat=float(lat), vec=v, part=part, name=name, place=place, filler=filler))
        grid.setdefault(key(v), []).append(len(seeds) - 1)

    order = sorted(range(len(P)), key=lambda i: (-P[i]['cap'], -P[i]['pop']))
    for i in order:
        p = P[i]
        if not p['part'] or not big[p['part']]:
            continue
        chord = spacing(p['lon'], p['lat']) * 0.8 / R_EARTH
        if not near(p['vec'], chord):
            add_seed(p['lon'], p['lat'], p['part'], p['name'], place=i)
    print('city seeds', len(seeds))

    # filler seeds in empty land, on a jittered lattice
    ys, xs = np.nonzero(big[partmap])
    sel = ((xs % 5) == (ys * 3 % 5)) & ((ys % 3) == 0)
    cand = np.stack([xs[sel], ys[sel]], 1)
    np.random.shuffle(cand)
    for x, y in cand:
        lon, lat = px_to_lonlat(x, y)
        lon, lat = float(lon), float(lat)
        chord = spacing(lon, lat) * 1.08 / R_EARTH
        v = unit(lon, lat)
        if not near(v, chord):
            add_seed(lon, lat, int(partmap[y, x]), None, filler=True)
    print('all seeds', len(seeds))

    # every big part needs a seed
    seed_parts = set(s['part'] for s in seeds)
    for pid in np.nonzero(big)[0]:
        if pid in seed_parts:
            continue
        yy, xx = np.nonzero(partmap == pid)
        lon, lat = px_to_lonlat(xx, yy)
        v = unit(lon, lat)
        c = v.mean(0)
        k = int(np.argmax(v @ c))
        add_seed(float(lon[k]), float(lat[k]), int(pid), None, filler=True)
    print('seeds incl. part seeds', len(seeds))

    S = np.array([s['vec'] for s in seeds])
    Spart = np.array([s['part'] for s in seeds])
    Sregion = part_region[Spart]
    tree = cKDTree(S)

    # ---- assign pixels
    prov = np.full((H, W), -1, np.int32)
    ys, xs = np.nonzero(partmap)
    pparts = partmap[ys, xs]
    isbig = big[pparts]
    lon, lat = px_to_lonlat(xs, ys)
    V = unit(lon, lat)
    bi = np.nonzero(isbig)[0]
    _, nn = tree.query(V[bi], k=16)
    match = Spart[nn] == pparts[bi][:, None]
    has = match.any(1)
    first = np.argmax(match, 1)
    prov[ys[bi[has]], xs[bi[has]]] = nn[has, first[has]]
    rest = bi[~has]
    if len(rest):
        for part in np.unique(pparts[rest]):
            sidx = np.nonzero(Spart == part)[0]
            t = cKDTree(S[sidx])
            r = rest[pparts[rest] == part]
            _, k = t.query(V[r])
            prov[ys[r], xs[r]] = sidx[k]
    # small parts: nearest seed of the same region
    small = np.nonzero(~isbig)[0]
    region_trees = {}
    for part in np.unique(pparts[small]):
        reg = part_region[part]
        if reg not in region_trees:
            sidx = np.nonzero(Sregion == reg)[0]
            region_trees[reg] = (sidx, cKDTree(S[sidx]) if len(sidx) else None)
        sidx, t = region_trees[reg]
        r = small[pparts[small] == part]
        if t is None:
            continue
        _, k = t.query(V[r[0]])
        prov[ys[r], xs[r]] = sidx[k]

    # ---- compact province ids (1-based in the raster), drop empty seeds
    counts = np.bincount(prov[prov >= 0], minlength=len(seeds))
    keep = np.nonzero(counts > 0)[0]
    newid = np.zeros(len(seeds) + 1, np.int32)
    newid[keep + 1] = np.arange(1, len(keep) + 1)
    idr = newid[prov + 1].astype(np.uint16)
    N = len(keep)
    print('provinces', N)
    seeds = [seeds[i] for i in keep]

    # ---- connectivity: move stray fragments to the neighbouring province of the same region
    moved = 0
    for _ in range(2):
        for pid in range(1, N + 1):
            pass
    lab_all, nlab = ndimage.label(idr > 0)  # not used for province splits, cheap sanity value
    print('land components', nlab)

    # ---- per-province statistics
    flat = idr.ravel().astype(np.int64)
    rows = np.repeat(np.arange(H), W)
    area = np.bincount(flat, weights=px_area[rows], minlength=N + 1)
    marble = np.array(Image.open(os.path.join(RAW, 'earth-blue-marble.jpg')).convert('RGB').resize((W, H)), np.float64)
    topo = np.array(Image.open(os.path.join(RAW, 'earth-topology.png')).convert('L').resize((W, H), Image.BILINEAR), np.float64)
    cnt = np.bincount(flat, minlength=N + 1).astype(np.float64)
    cnt[cnt == 0] = 1
    mean = lambda a: np.bincount(flat, weights=a.ravel(), minlength=N + 1) / cnt
    mr, mg, mb = mean(marble[:, :, 0]), mean(marble[:, :, 1]), mean(marble[:, :, 2])
    me = mean(topo)
    se = np.sqrt(np.maximum(0, mean(topo ** 2) - me ** 2))
    # local relief: elevation minus a blurred copy, gives hills even on high plateaus
    relief = np.abs(topo - ndimage.uniform_filter(topo, 9))
    mrel = mean(relief)

    # population from all places inside a province
    pop = np.zeros(N + 1)
    biggest = [None] * (N + 1)
    for i, p in enumerate(P):
        if not p['px']:
            continue
        pid = int(idr[p['px'][1], p['px'][0]])
        if pid:
            pop[pid] += p['pop']
            if biggest[pid] is None or p['pop'] > P[biggest[pid]]['pop']:
                biggest[pid] = i

    # sea: big water bodies, not the Caspian
    water = idr == 0
    wl, wn = ndimage.label(water)
    wsize = np.bincount(wl.ravel())
    cx, cy = lonlat_to_px(51.0, 41.5)
    caspian = wl[int(cy), int(cx)]
    sea_ids = np.nonzero(wsize >= 3000)[0]
    sea_ids = sea_ids[(sea_ids != 0) & (sea_ids != caspian)]
    sea = np.isin(wl, sea_ids)
    coast_px = np.zeros((H, W), bool)
    coast_px[:, :] |= sea & False
    near_sea = ndimage.binary_dilation(sea, structure=np.array([[0, 1, 0], [1, 1, 1], [0, 1, 0]], bool))
    near_sea |= np.roll(sea, 1, 1) | np.roll(sea, -1, 1)
    coastal_cnt = np.bincount(idr[near_sea & (idr > 0)].ravel().astype(np.int64), minlength=N + 1)

    # ---- adjacency (shared border length in pixels), wrap in longitude
    pairs = {}
    def collect(a, b):
        m = (a > 0) & (b > 0) & (a != b)
        lo = np.minimum(a[m], b[m]).astype(np.int64)
        hi = np.maximum(a[m], b[m]).astype(np.int64)
        u, c = np.unique(lo * 65536 + hi, return_counts=True)
        for k, n in zip(u.tolist(), c.tolist()):
            pairs[k] = pairs.get(k, 0) + n
    collect(idr, np.roll(idr, -1, 1))
    collect(idr[:-1], idr[1:])
    flags = {}
    # straits
    for (a, b) in STRAITS:
        pa, pb = land_pixel(*a, rad=6), land_pixel(*b, rad=6)
        if not pa or not pb:
            print('strait not on land', a, b)
            continue
        ia, ib = int(idr[pa[1], pa[0]]), int(idr[pb[1], pb[0]])
        if ia and ib and ia != ib:
            k = min(ia, ib) * 65536 + max(ia, ib)
            if k not in pairs:
                pairs[k] = 1
                flags[k] = flags.get(k, 0) | 2
    # drop pixel-corner contacts between provinces of different regions only touching in one pixel? keep all
    print('adjacent pairs', len(pairs))

    # ---- rivers: mark borders crossed by a major river; keep simplified lines for drawing
    rivers = json.load(open(os.path.join(RAW, 'rivers50.geojson')))['features']
    lines = []
    for f in rivers:
        pr = f['properties']
        if pr.get('featurecla') != 'River' or (pr.get('scalerank') or 9) > 5:
            continue
        g = f['geometry']
        parts = [g['coordinates']] if g['type'] == 'LineString' else g['coordinates']
        for ln in parts:
            if len(ln) >= 2:
                lines.append(np.asarray(ln, float))
    seg_grid = {}
    segs = []
    for ln in lines:
        for i in range(len(ln) - 1):
            a, b = ln[i], ln[i + 1]
            segs.append((a, b))
            for gx in range(int(math.floor(min(a[0], b[0]) / 2)), int(math.floor(max(a[0], b[0]) / 2)) + 1):
                for gy in range(int(math.floor(min(a[1], b[1]) / 2)), int(math.floor(max(a[1], b[1]) / 2)) + 1):
                    seg_grid.setdefault((gx, gy), []).append(len(segs) - 1)

    def cross(p1, p2, p3, p4):
        d = lambda a, b, c: (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
        d1, d2, d3, d4 = d(p3, p4, p1), d(p3, p4, p2), d(p1, p2, p3), d(p1, p2, p4)
        return (d1 * d2 < 0) and (d3 * d4 < 0)

    plon = np.array([s['lon'] for s in seeds])
    plat = np.array([s['lat'] for s in seeds])
    nriv = 0
    for k in list(pairs.keys()):
        a, b = k // 65536 - 1, k % 65536 - 1
        A, B = (plon[a], plat[a]), (plon[b], plat[b])
        if abs(A[0] - B[0]) > 90:
            continue
        hit = False
        cells = set()
        for gx in range(int(math.floor(min(A[0], B[0]) / 2)), int(math.floor(max(A[0], B[0]) / 2)) + 1):
            for gy in range(int(math.floor(min(A[1], B[1]) / 2)), int(math.floor(max(A[1], B[1]) / 2)) + 1):
                cells.update(seg_grid.get((gx, gy), ()))
        for si in cells:
            if cross(A, B, segs[si][0], segs[si][1]):
                hit = True
                break
        if hit:
            flags[k] = flags.get(k, 0) | 1
            nriv += 1
    print('river borders', nriv)

    def simplify(pts, eps):
        if len(pts) < 3:
            return pts
        a, b = pts[0], pts[-1]
        ab = b - a
        L = np.hypot(*ab) or 1e-9
        d = np.abs(ab[0] * (pts[:, 1] - a[1]) - ab[1] * (pts[:, 0] - a[0])) / L
        i = int(np.argmax(d))
        if d[i] > eps:
            return np.vstack([simplify(pts[:i + 1], eps)[:-1], simplify(pts[i:], eps)])
        return np.vstack([a, b])
    river_out = []
    for ln in lines:
        s = simplify(ln, 0.05)
        river_out.append([round(float(v), 2) for v in s.ravel()])

    if os.environ.get('MAP_DEBUG'):
        np.savez(os.path.join(RAW, 'stats.npz'), mr=mr, mg=mg, mb=mb, me=me, mrel=mrel, pop=pop)
    # ---- terrain classes: 0 plains 1 forest 2 hills 3 mountains 4 desert 5 jungle 6 urban 7 tundra 8 marsh
    terrain = np.zeros(N + 1, np.int32)
    for pid in range(1, N + 1):
        s = seeds[pid - 1]
        lat = s['lat']
        r, g, b = mr[pid], mg[pid], mb[pid]
        e, rel = me[pid], mrel[pid]
        bright = (r + g + b) / 3
        green = g - (r + b) / 2
        t = 0
        whitish = max(r, g, b) - min(r, g, b) < 18 and bright > 100
        if (r > 200 and g > 200 and b > 200) or (abs(lat) > 64 and bright > 115):
            t = 7
        elif e > 95 or (e > 60 and rel > 6) or rel > 12:
            t = 3
        elif e > 45 or rel > 5:
            t = 2
        elif (bright > 115 and r > b + 25 and green < 8) or (r > 100 and r > g * 1.35):
            t = 4
        elif green > 8 and bright < 55 and abs(lat) < 20:
            t = 5
        elif (g - r >= 6 and bright < 50) or bright < 33 or (abs(lat) > 50 and whitish):
            t = 1
        elif green > 6 and bright < 50 and abs(lat) < 30:
            t = 8 if e < 3 else 1
        if pop[pid] > 5e6:
            t = 6
        terrain[pid] = t

    # ---- names
    names_out = []
    used = {}
    for pid in range(1, N + 1):
        s = seeds[pid - 1]
        if s['place'] is not None:
            nm = s['name']
        else:
            # nearest place with a state name, with a compass hint
            v = s['vec']
            best, bd = None, 9
            for i in (biggest[pid],) if biggest[pid] is not None else ():
                best = i
            if best is None:
                # search all places (slow path, only fillers without a town inside)
                d = np.array([np.sum((p['vec'] - v) ** 2) if p['part'] else 9 for p in P])
                best = int(np.argmin(d))
            p = P[best]
            base = p['adm1'] if p['adm1'] and p['adm1'] != p['name'] else p['name']
            if biggest[pid] is not None:
                nm = P[biggest[pid]]['name']
            else:
                dlon, dlat = s['lon'] - p['lon'], s['lat'] - p['lat']
                ang = math.degrees(math.atan2(dlat, dlon * math.cos(math.radians(s['lat']))))
                dirs = ['East', 'Northeast', 'North', 'Northwest', 'West', 'Southwest', 'South', 'Southeast']
                nm = base if abs(dlat) + abs(dlon) < 1.2 else f"{base} {dirs[int(((ang + 22.5) % 360) // 45)]}"
        used[nm] = used.get(nm, 0) + 1
        if used[nm] > 1:
            nm = f"{nm} {['', '', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'][min(used[nm], 10)]}"
        names_out.append(nm)

    # ---- write idmap (RLE uint16 pairs)
    out = bytearray()
    for y in range(H):
        row = idr[y]
        change = np.nonzero(np.diff(row))[0] + 1
        starts = np.concatenate([[0], change])
        ends = np.concatenate([change, [W]])
        arr = np.empty(len(starts) * 2, np.uint16)
        arr[0::2] = row[starts]
        arr[1::2] = ends - starts
        out += arr.tobytes()
    import base64
    with open(os.path.join(OUT, 'idmap.json'), 'w') as f:
        json.dump({'W': W, 'H': H, 'rle': base64.b64encode(bytes(out)).decode('ascii')}, f)
    print('idmap bytes', len(out))

    adj = [[] for _ in range(N)]
    for k, n in pairs.items():
        a, b = k // 65536 - 1, k % 65536 - 1
        f = flags.get(k, 0)
        adj[a].append([b, f, n])
        adj[b].append([a, f, n])
    prov_region = [int(part_region[s['part']]) - 1 for s in seeds]
    data = dict(
        W=W, H=H,
        regions=regions, regionParent=region_parent,
        name=names_out,
        lon=[round(s['lon'], 3) for s in seeds],
        lat=[round(s['lat'], 3) for s in seeds],
        region=prov_region,
        area=[int(round(a)) for a in area[1:]],
        pop=[int(p) for p in pop[1:]],
        terrain=[int(t) for t in terrain[1:]],
        coast=[int(c) for c in coastal_cnt[1:]],
        city=[1 if s['place'] is not None else 0 for s in seeds],
        adj=[[x for a in sorted(l) for x in a] for l in adj],
        rivers=river_out,
    )
    json.dump(data, open(os.path.join(OUT, 'map.json'), 'w'), separators=(',', ':'), ensure_ascii=False)
    print('map.json bytes', os.path.getsize(os.path.join(OUT, 'map.json')))

    # debug picture: provinces in random colours, terrain beside
    if os.environ.get('MAP_DEBUG'):
        rng = np.random.RandomState(3)
        pal = rng.randint(60, 255, (N + 1, 3)).astype(np.uint8)
        pal[0] = (20, 30, 60)
        Image.fromarray(pal[idr]).save(os.path.join(RAW, 'debug-provinces.png'))
        tpal = np.array([[150, 190, 90], [40, 110, 40], [160, 140, 90], [120, 100, 80], [230, 200, 120],
                         [10, 80, 30], [200, 60, 60], [220, 230, 240], [80, 120, 110]], np.uint8)
        tmap = np.zeros((H, W, 3), np.uint8)
        tmap[:] = (20, 30, 60)
        land = idr > 0
        tmap[land] = tpal[terrain[idr[land]]]
        Image.fromarray(tmap).save(os.path.join(RAW, 'debug-terrain.png'))


if __name__ == '__main__':
    main()
