// Divisions as tabletop miniatures (instanced meshes), movement arrows and on-map labels.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Globe } from './globe.ts';

export type FigureKind = 'inf' | 'mtn' | 'mot' | 'arm' | 'gar' | 'ship';
const KINDS: FigureKind[] = ['inf', 'mtn', 'mot', 'arm', 'gar', 'ship'];

export interface Stack {
  key: string;
  nation: number;
  pos: THREE.Vector3; // unit vector on the globe
  heading: THREE.Vector3 | null; // direction of travel (unit vector of the destination)
  kind: FigureKind;
  count: number;
  str: number; // 0..1 average
  org: number; // 0..1 average
  divIds: number[];
  mine: boolean;
  enemy: boolean;
  combat: boolean;
  selected: boolean;
}

// ------------------------------------------------------------------ geometry

function paint(g: THREE.BufferGeometry, shade: number): THREE.BufferGeometry {
  const g2 = g.index ? g.toNonIndexed() : g;
  const n = g2.attributes.position.count;
  const c = new Float32Array(n * 3).fill(shade);
  g2.setAttribute('color', new THREE.BufferAttribute(c, 3));
  if (g2.attributes.uv) g2.deleteAttribute('uv');
  return g2;
}

function at(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  g.rotateX(rx);
  g.rotateY(ry);
  g.rotateZ(rz);
  g.translate(x, y, z);
  return g;
}

function soldier(pack: boolean, scale = 1): THREE.BufferGeometry {
  const parts = [
    paint(at(new THREE.BoxGeometry(0.34, 0.5, 0.2), 0, 0.42, 0), 0.82), // legs
    paint(at(new THREE.BoxGeometry(0.42, 0.48, 0.26), 0, 0.88, 0), 0.95), // torso
    paint(at(new THREE.SphereGeometry(0.15, 10, 8), 0, 1.25, 0), 0.92), // head
    paint(at(new THREE.SphereGeometry(0.19, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2), 0, 1.3, 0), 0.7), // helmet
    paint(at(new THREE.BoxGeometry(0.06, 0.85, 0.06), 0.27, 1.0, 0.1, 0.35, 0, 0), 0.25), // rifle
  ];
  if (pack) {
    parts.push(paint(at(new THREE.BoxGeometry(0.34, 0.42, 0.2), 0, 0.92, -0.22), 0.6));
    parts.push(paint(at(new THREE.ConeGeometry(0.2, 0.22, 10), 0, 1.5, 0), 0.75));
  }
  const g = mergeGeometries(parts)!;
  g.scale(scale, scale, scale);
  return g;
}

function truck(): THREE.BufferGeometry {
  const parts = [
    paint(at(new THREE.BoxGeometry(0.5, 0.42, 0.62), 0, 0.42, 0.42), 0.95), // cab
    paint(at(new THREE.BoxGeometry(0.58, 0.12, 1.05), 0, 0.3, -0.38), 0.8), // bed
    paint(at(new THREE.CylinderGeometry(0.3, 0.3, 1.0, 12, 1, false, 0, Math.PI), 0, 0.42, -0.38, Math.PI / 2, 0, Math.PI / 2), 0.9), // canvas
    paint(at(new THREE.BoxGeometry(0.42, 0.18, 0.04), 0, 0.5, 0.74), 0.3), // windscreen
  ];
  for (const z of [0.5, -0.15, -0.65]) for (const x of [-0.3, 0.3]) {
    parts.push(paint(at(new THREE.CylinderGeometry(0.15, 0.15, 0.12, 12), x, 0.15, z, 0, 0, Math.PI / 2), 0.18));
  }
  const g = mergeGeometries(parts)!;
  g.scale(1.15, 1.15, 1.15);
  return g;
}

function tank(): THREE.BufferGeometry {
  const parts = [
    paint(at(new THREE.BoxGeometry(0.72, 0.28, 1.25), 0, 0.3, 0), 0.92), // hull
    paint(at(new THREE.BoxGeometry(0.22, 0.26, 1.35), -0.42, 0.18, 0), 0.22), // tracks
    paint(at(new THREE.BoxGeometry(0.22, 0.26, 1.35), 0.42, 0.18, 0), 0.22),
    paint(at(new THREE.CylinderGeometry(0.3, 0.34, 0.24, 14), 0, 0.56, -0.08), 0.98), // turret
    paint(at(new THREE.CylinderGeometry(0.05, 0.05, 0.85, 8), 0, 0.58, 0.45, Math.PI / 2, 0, 0), 0.4), // gun
    paint(at(new THREE.CylinderGeometry(0.08, 0.08, 0.08, 8), 0, 0.72, -0.12), 0.6), // hatch
  ];
  const g = mergeGeometries(parts)!;
  g.scale(1.1, 1.1, 1.1);
  return g;
}

function ship(): THREE.BufferGeometry {
  const s = new THREE.Shape();
  s.moveTo(0, 0.95);
  s.quadraticCurveTo(0.34, 0.35, 0.3, -0.75);
  s.lineTo(-0.3, -0.75);
  s.quadraticCurveTo(-0.34, 0.35, 0, 0.95);
  const hull = new THREE.ExtrudeGeometry(s, { depth: 0.24, bevelEnabled: false });
  hull.rotateX(-Math.PI / 2);
  hull.translate(0, 0.02, 0);
  const parts = [
    paint(hull, 0.9),
    paint(at(new THREE.BoxGeometry(0.3, 0.26, 0.5), 0, 0.37, -0.1), 0.98), // superstructure
    paint(at(new THREE.CylinderGeometry(0.07, 0.08, 0.32, 10), 0, 0.6, -0.15), 0.3), // funnel
    paint(at(new THREE.CylinderGeometry(0.12, 0.12, 0.1, 10), 0, 0.3, 0.42), 0.7), // gun turret
  ];
  const g = mergeGeometries(parts)!;
  g.scale(1.2, 1.2, 1.2);
  return g;
}

function figure(kind: FigureKind): THREE.BufferGeometry {
  switch (kind) {
    case 'inf': return soldier(false);
    case 'mtn': return soldier(true);
    case 'gar': return soldier(false, 0.82);
    case 'mot': return truck();
    case 'arm': return tank();
    case 'ship': return ship();
  }
}

// ------------------------------------------------------------------ layer

const MAX = 4096;

export class UnitLayer {
  globe: Globe;
  group = new THREE.Group();
  bases: THREE.InstancedMesh;
  rings: THREE.InstancedMesh;
  figures = new Map<FigureKind, THREE.InstancedMesh>();
  stacks: Stack[] = [];
  colors: THREE.Color[] = [];
  paths: THREE.Mesh;
  labelRoot: HTMLElement;
  labelPool: HTMLDivElement[] = [];
  screen: { x: number; y: number; vis: boolean }[] = [];
  scale = 0.01;
  private tmp = new THREE.Object3D();
  private tmpC = new THREE.Color();

  constructor(globe: Globe, labelRoot: HTMLElement) {
    this.globe = globe;
    this.labelRoot = labelRoot;
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.05 });
    const baseGeo = mergeGeometries([
      paint(new THREE.CylinderGeometry(0.78, 0.86, 0.14, 28).translate(0, 0.07, 0), 1.0),
      paint(new THREE.CylinderGeometry(0.62, 0.62, 0.02, 28).translate(0, 0.15, 0), 0.55),
    ])!;
    this.bases = new THREE.InstancedMesh(baseGeo, mat, MAX);
    this.bases.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.bases.frustumCulled = false;
    this.bases.count = 0;
    this.group.add(this.bases);
    for (const k of KINDS) {
      const m = new THREE.InstancedMesh(figure(k), mat, MAX);
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.frustumCulled = false;
      m.count = 0;
      this.figures.set(k, m);
      this.group.add(m);
    }
    const ringGeo = new THREE.RingGeometry(0.95, 1.25, 32);
    ringGeo.rotateX(-Math.PI / 2);
    this.rings = new THREE.InstancedMesh(ringGeo, new THREE.MeshBasicMaterial({ color: 0xffd257, transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false }), 512);
    this.rings.frustumCulled = false;
    this.rings.count = 0;
    this.group.add(this.rings);

    this.paths = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.9, depthWrite: false, side: THREE.DoubleSide }));
    this.paths.frustumCulled = false;
    this.paths.renderOrder = 2;
    this.group.add(this.paths);
    globe.scene.add(this.group);
  }

  setColors(hex: string[]) {
    this.colors = hex.map((h) => new THREE.Color(h));
  }

  setStacks(stacks: Stack[]) {
    this.stacks = stacks;
    this.layout();
  }

  /** Places all miniatures; called when stacks change or the zoom changes the scale. */
  layout() {
    const s = unitScale(this.globe.view.alt);
    this.scale = s;
    const counts = new Map<FigureKind, number>();
    for (const k of KINDS) counts.set(k, 0);
    let nb = 0, nr = 0;
    const t = this.tmp;
    const up = new THREE.Vector3(), fwd = new THREE.Vector3(), q = new THREE.Quaternion(), m = new THREE.Matrix4();
    const Y = new THREE.Vector3(0, 1, 0);
    for (const st of this.stacks) {
      if (nb >= MAX) break;
      up.copy(st.pos).normalize();
      // facing: travel direction, else north
      if (st.heading) fwd.copy(st.heading).sub(up.clone().multiplyScalar(st.heading.dot(up)));
      else fwd.copy(Y).sub(up.clone().multiplyScalar(up.y));
      if (fwd.lengthSq() < 1e-10) fwd.set(1, 0, 0);
      fwd.normalize();
      const right = new THREE.Vector3().crossVectors(up, fwd).normalize();
      m.makeBasis(right, up, fwd);
      q.setFromRotationMatrix(m);
      const sz = s * (st.mine ? 1.08 : 1) * (0.85 + 0.15 * Math.min(1, st.count / 4));
      t.position.copy(up).multiplyScalar(1.0008);
      t.quaternion.copy(q);
      t.scale.setScalar(sz);
      t.updateMatrix();
      const col = this.colors[st.nation] ?? this.tmpC.set(0x888888);
      this.bases.setMatrixAt(nb, t.matrix);
      this.bases.setColorAt(nb, this.tmpC.copy(col).multiplyScalar(0.8));
      nb++;
      const fm = this.figures.get(st.kind)!;
      const k = counts.get(st.kind)!;
      t.position.copy(up).multiplyScalar(1.0008 + sz * 0.15);
      t.updateMatrix();
      fm.setMatrixAt(k, t.matrix);
      fm.setColorAt(k, this.tmpC.copy(col).lerp(new THREE.Color(1, 1, 1), 0.3));
      counts.set(st.kind, k + 1);
      if (st.selected && nr < 512) {
        t.position.copy(up).multiplyScalar(1.0009);
        t.scale.setScalar(sz * (1 + 0.08 * Math.sin(this.globe.time * 5)));
        t.updateMatrix();
        this.rings.setMatrixAt(nr++, t.matrix);
      }
    }
    this.bases.count = nb;
    this.bases.instanceMatrix.needsUpdate = true;
    if (this.bases.instanceColor) this.bases.instanceColor.needsUpdate = true;
    for (const k of KINDS) {
      const fm = this.figures.get(k)!;
      fm.count = counts.get(k)!;
      fm.instanceMatrix.needsUpdate = true;
      if (fm.instanceColor) fm.instanceColor.needsUpdate = true;
    }
    this.rings.count = nr;
    this.rings.instanceMatrix.needsUpdate = true;
  }

  /** Movement arrows: each path is a list of unit vectors; red segments end in enemy land. */
  setPaths(paths: { pts: THREE.Vector3[]; hostile: boolean[] }[]) {
    const pos: number[] = [], col: number[] = [];
    const w = this.scale * 0.32;
    const lift = 1.0012;
    const green = [0.45, 1.0, 0.5], red = [1.0, 0.35, 0.25];
    for (const p of paths) {
      // densify along great circles
      const pts: THREE.Vector3[] = [], hos: boolean[] = [];
      for (let i = 0; i + 1 < p.pts.length; i++) {
        const a = p.pts[i], b = p.pts[i + 1];
        const ang = a.angleTo(b);
        const n = Math.max(1, Math.ceil(ang / 0.004));
        for (let k = 0; k < n; k++) {
          pts.push(slerp(a, b, k / n));
          hos.push(p.hostile[i]);
        }
      }
      if (p.pts.length) {
        pts.push(p.pts[p.pts.length - 1].clone());
        hos.push(p.hostile[p.hostile.length - 1] ?? false);
      }
      if (pts.length < 2) continue;
      const side = new THREE.Vector3();
      for (let i = 0; i + 1 < pts.length; i++) {
        const a = pts[i].clone().normalize(), b = pts[i + 1].clone().normalize();
        const isLast = i + 2 === pts.length;
        side.crossVectors(a, b.clone().sub(a)).normalize().multiplyScalar(w / 2);
        const bb = isLast ? a.clone().lerp(b, 0.0001) : b;
        const c = hos[i] ? red : green;
        const v = [
          a.clone().add(side), a.clone().sub(side), bb.clone().add(side),
          a.clone().sub(side), bb.clone().sub(side), bb.clone().add(side),
        ];
        if (!isLast) for (const x of v) {
          x.normalize().multiplyScalar(lift);
          pos.push(x.x, x.y, x.z);
          col.push(c[0], c[1], c[2]);
        } else {
          // arrow head
          const dir = b.clone().sub(a).normalize();
          const tip = b.clone().normalize();
          const back = tip.clone().addScaledVector(dir, -w * 2.4);
          const s2 = side.clone().multiplyScalar(2.6);
          for (const x of [back.clone().add(s2), back.clone().sub(s2), tip]) {
            x.normalize().multiplyScalar(lift);
            pos.push(x.x, x.y, x.z);
            col.push(c[0], c[1], c[2]);
          }
          // and the stem up to the head
          const v2 = [a.clone().add(side), a.clone().sub(side), back.clone().add(side), a.clone().sub(side), back.clone().sub(side), back.clone().add(side)];
          for (const x of v2) {
            x.normalize().multiplyScalar(lift);
            pos.push(x.x, x.y, x.z);
            col.push(c[0], c[1], c[2]);
          }
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    this.paths.geometry.dispose();
    this.paths.geometry = g;
  }

  /** Nearest stack to a screen point (CSS px), optionally filtered. */
  pickStack(x: number, y: number, filter: (s: Stack) => boolean, radius = 30): Stack | null {
    let best: Stack | null = null, bd = radius;
    const r = this.globe.canvas.getBoundingClientRect();
    for (let i = 0; i < this.stacks.length; i++) {
      const st = this.stacks[i];
      const sc = this.screen[i];
      if (!sc || !sc.vis || !filter(st)) continue;
      const d = Math.hypot(sc.x + r.left - x, sc.y + r.top - y);
      if (d < bd) {
        bd = d;
        best = st;
      }
    }
    return best;
  }

  /** Projects stacks to the screen and places the count labels. */
  updateLabels() {
    const alt = this.globe.view.alt;
    const showAll = alt < 0.42, showMine = alt < 1.1;
    const s = this.scale;
    let used = 0;
    const tmpV = new THREE.Vector3();
    for (let i = 0; i < this.stacks.length; i++) {
      const st = this.stacks[i];
      const sc = this.screen[i] ?? (this.screen[i] = { x: 0, y: 0, vis: false });
      tmpV.copy(st.pos).normalize().multiplyScalar(1 + s * 2.1);
      this.globe.project(tmpV, sc);
      if (!sc.vis || used >= 140) continue;
      if (!(showAll || (showMine && st.mine) || st.selected || (st.combat && alt < 0.8))) continue;
      let el = this.labelPool[used];
      if (!el) {
        el = document.createElement('div');
        el.className = 'ulabel';
        el.innerHTML = '<b></b><i><u></u></i>';
        this.labelRoot.appendChild(el);
        this.labelPool[used] = el;
      }
      used++;
      el.style.display = '';
      el.style.transform = `translate(${sc.x.toFixed(1)}px, ${sc.y.toFixed(1)}px) translate(-50%, -100%)`;
      const cls = 'ulabel' + (st.mine ? ' mine' : st.enemy ? ' enemy' : '') + (st.selected ? ' sel' : '') + (st.combat ? ' fight' : '');
      if (el.className !== cls) el.className = cls;
      const b = el.firstChild as HTMLElement;
      const txt = String(st.count);
      if (b.textContent !== txt) b.textContent = txt;
      const u = (el.lastChild as HTMLElement).firstChild as HTMLElement;
      const wv = `${Math.round(st.org * 100)}%`;
      if (u.style.width !== wv) u.style.width = wv;
      const c = this.colors[st.nation];
      if (c) {
        const bg = `#${c.getHexString()}`;
        if (b.dataset.c !== bg) {
          b.dataset.c = bg;
          b.style.background = bg;
          b.style.color = c.r * 0.3 + c.g * 0.59 + c.b * 0.11 > 0.55 ? '#111' : '#fff';
        }
      }
    }
    for (let k = used; k < this.labelPool.length; k++) {
      if (this.labelPool[k].style.display !== 'none') this.labelPool[k].style.display = 'none';
    }
  }
}

/** Size of a miniature in globe radii for a camera altitude. */
export function unitScale(alt: number): number {
  return Math.min(0.0062, (0.03 * alt) / (1 + 2.2 * alt));
}

export function slerp(a: THREE.Vector3, b: THREE.Vector3, t: number): THREE.Vector3 {
  const an = a.clone().normalize(), bn = b.clone().normalize();
  const d = Math.max(-1, Math.min(1, an.dot(bn)));
  const om = Math.acos(d);
  if (om < 1e-6) return an;
  const so = Math.sin(om);
  return an.multiplyScalar(Math.sin((1 - t) * om) / so).add(bn.multiplyScalar(Math.sin(t * om) / so));
}

// ------------------------------------------------------------------ map text

export interface MapLabel {
  text: string;
  pos: THREE.Vector3;
  kind: 'nation' | 'city' | 'capital';
  size: number; // nation: provinces; city: victory points
  minAlt: number;
  maxAlt: number;
}

export class MapText {
  globe: Globe;
  root: HTMLElement;
  labels: MapLabel[] = [];
  pool: HTMLDivElement[] = [];
  private sc = { x: 0, y: 0, vis: false };

  constructor(globe: Globe, root: HTMLElement) {
    this.globe = globe;
    this.root = root;
  }

  setLabels(l: MapLabel[]) {
    this.labels = l;
  }

  update() {
    const alt = this.globe.view.alt;
    const boxes: [number, number, number, number][] = [];
    let used = 0;
    const W = this.globe.cssW, H = this.globe.cssH;
    for (const l of this.labels) {
      if (alt < l.minAlt || alt > l.maxAlt) continue;
      this.globe.project(l.pos, this.sc);
      if (!this.sc.vis) continue;
      // fade labels near the limb
      const cam = this.globe.camera.position;
      const facing = l.pos.clone().normalize().dot(cam.clone().sub(l.pos).normalize());
      if (facing < 0.25) continue;
      let fs: number;
      if (l.kind === 'nation') fs = Math.max(10, Math.min(30, (5 + Math.sqrt(l.size) * 2.2) * (0.55 / Math.max(0.35, alt))));
      else fs = l.kind === 'capital' ? 12.5 : 11;
      const w = l.text.length * fs * (l.kind === 'nation' ? 0.78 : 0.6) + 8, h = fs * 1.4;
      const x0 = this.sc.x - w / 2, y0 = this.sc.y - h / 2;
      if (x0 < -w * 0.3 || x0 + w > W + w * 0.3 || y0 < 0 || y0 > H) continue;
      if (boxes.some((b) => x0 < b[2] && x0 + w > b[0] && y0 < b[3] && y0 + h > b[1])) continue;
      boxes.push([x0, y0, x0 + w, y0 + h]);
      let el = this.pool[used];
      if (!el) {
        el = document.createElement('div');
        this.root.appendChild(el);
        this.pool[used] = el;
      }
      used++;
      const cls = 'mlabel ' + l.kind;
      if (el.className !== cls) el.className = cls;
      if (el.textContent !== l.text) el.textContent = l.text;
      el.style.display = '';
      el.style.fontSize = `${fs.toFixed(1)}px`;
      el.style.opacity = String(Math.min(1, (facing - 0.25) * 4).toFixed(2));
      el.style.transform = `translate(${this.sc.x.toFixed(1)}px, ${this.sc.y.toFixed(1)}px) translate(-50%, -50%)`;
      if (used >= 70) break;
    }
    for (let k = used; k < this.pool.length; k++) if (this.pool[k].style.display !== 'none') this.pool[k].style.display = 'none';
  }
}
