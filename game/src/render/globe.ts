// The 3D globe: scene, camera, touch controls, picking and the province overlay textures.
import * as THREE from 'three';
import { globeFragment, globeVertex, atmoFragment, atmoVertex } from './shaders.ts';

export interface View {
  lon: number;
  lat: number;
  alt: number; // altitude above the surface in globe radii (1 = 6371 km)
}

export const MIN_ALT = 0.1;
export const MAX_ALT = 4.2;
const FOV = 42;
const DEG = Math.PI / 180;

export function vecOf(lon: number, lat: number, r = 1): THREE.Vector3 {
  const lo = lon * DEG, la = lat * DEG;
  return new THREE.Vector3(Math.cos(la) * Math.cos(lo) * r, Math.sin(la) * r, -Math.cos(la) * Math.sin(lo) * r);
}

export function lonLatOf(v: THREE.Vector3): [number, number] {
  const n = v.clone().normalize();
  return [Math.atan2(-n.z, n.x) / DEG, Math.asin(Math.max(-1, Math.min(1, n.y))) / DEG];
}

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  const v = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

export class Globe {
  canvas: HTMLCanvasElement;
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera: THREE.PerspectiveCamera;
  uniforms: Record<string, THREE.IUniform>;
  ids: Uint8Array;
  W: number;
  H: number;
  provW = 64;
  provData: Uint8Array;
  provTex: THREE.DataTexture;
  palData = new Uint8Array(256 * 4);
  palTex: THREE.DataTexture;
  sun = new THREE.DirectionalLight(0xfff4e6, 2.4);
  hemi = new THREE.HemisphereLight(0xbcd4ff, 0x30281e, 1.1);
  rivers: THREE.LineSegments | null = null;
  stars: THREE.Points;
  view: View = { lon: 12, lat: 42, alt: 2.6 };
  goal: (View & { speed: number }) | null = null;
  vel = { lon: 0, lat: 0 };
  time = 0;
  autoSpin = 0;
  onTap: ((x: number, y: number) => void) | null = null;
  onLongPress: ((x: number, y: number) => void) | null = null;
  onViewChange: (() => void) | null = null;
  private pointers = new Map<number, { x: number; y: number; x0: number; y0: number; t0: number }>();
  private pinch: { d: number; mx: number; my: number } | null = null;
  private longTimer = 0;
  private moved = false;

  constructor(canvas: HTMLCanvasElement, ids: Uint8Array, W: number, H: number, nProv: number, quality: 'high' | 'low') {
    this.canvas = canvas;
    this.ids = ids;
    this.W = W;
    this.H = H;
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: quality === 'high', powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, quality === 'high' ? 2 : 1.25));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    this.renderer = renderer;
    this.camera = new THREE.PerspectiveCamera(FOV, 1, 0.01, 30);

    const idTex = new THREE.DataTexture(ids, W, H, THREE.RGFormat, THREE.UnsignedByteType);
    idTex.minFilter = idTex.magFilter = THREE.NearestFilter;
    idTex.generateMipmaps = false;
    idTex.needsUpdate = true;

    const rows = Math.ceil((nProv + 2) / this.provW);
    this.provData = new Uint8Array(this.provW * rows * 4);
    this.provTex = new THREE.DataTexture(this.provData, this.provW, rows, THREE.RGBAFormat, THREE.UnsignedByteType);
    this.provTex.minFilter = this.provTex.magFilter = THREE.NearestFilter;
    this.provTex.needsUpdate = true;
    this.palTex = new THREE.DataTexture(this.palData, 256, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
    this.palTex.minFilter = this.palTex.magFilter = THREE.NearestFilter;
    this.palTex.needsUpdate = true;

    const blank = new THREE.DataTexture(new Uint8Array([8, 24, 48, 255]), 1, 1);
    blank.needsUpdate = true;
    this.uniforms = {
      uDay: { value: blank },
      uRelief: { value: blank },
      uIds: { value: idTex },
      uProv: { value: this.provTex },
      uPal: { value: this.palTex },
      uSun: { value: new THREE.Vector3(1, 1, 1) },
      uCam: { value: new THREE.Vector3() },
      uTime: { value: 0 },
      uAlt: { value: 2 },
      uMode: { value: 0 },
      uOverlay: { value: 0.55 },
      uIdSize: { value: new THREE.Vector2(W, H) },
      uProvW: { value: this.provW },
    };
    const seg = quality === 'high' ? 256 : 160;
    const globe = new THREE.Mesh(
      new THREE.SphereGeometry(1, seg, seg / 2),
      new THREE.ShaderMaterial({ uniforms: this.uniforms, vertexShader: globeVertex, fragmentShader: globeFragment }),
    );
    globe.renderOrder = 0;
    this.scene.add(globe);

    const atmo = new THREE.Mesh(
      new THREE.SphereGeometry(1.06, 96, 48),
      new THREE.ShaderMaterial({
        uniforms: { uCam: this.uniforms.uCam, uEdge: { value: Math.sqrt(1.06 * 1.06 - 1) / 1.06 } },
        vertexShader: atmoVertex,
        fragmentShader: atmoFragment,
        side: THREE.BackSide,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    this.scene.add(atmo);

    this.stars = this.makeStars();
    this.scene.add(this.stars);
    this.scene.add(this.sun, this.sun.target, this.hemi);

    this.bindInput();
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  async loadTextures(dayUrl: string, reliefUrl: string) {
    const [day, relief] = await Promise.all([loadTexture(dayUrl), loadTexture(reliefUrl)]);
    day.colorSpace = THREE.SRGBColorSpace;
    day.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    day.wrapS = THREE.RepeatWrapping;
    relief.wrapS = THREE.RepeatWrapping;
    this.uniforms.uDay.value = day;
    this.uniforms.uRelief.value = relief;
  }

  private makeStars(): THREE.Points {
    const n = 2600;
    const pos = new Float32Array(n * 3), col = new Float32Array(n * 3), size = new Float32Array(n);
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < n; i++) {
      const u = rnd() * 2 - 1, a = rnd() * Math.PI * 2;
      const r = Math.sqrt(1 - u * u);
      pos.set([r * Math.cos(a) * 20, u * 20, r * Math.sin(a) * 20], i * 3);
      const t = rnd();
      const b = 0.35 + Math.pow(rnd(), 3) * 0.9;
      col.set([b * (0.8 + 0.2 * t), b * 0.88, b * (1.05 - 0.25 * t)], i * 3);
      size[i] = 1 + Math.pow(rnd(), 6) * 3;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setAttribute('size', new THREE.BufferAttribute(size, 1));
    const mat = new THREE.ShaderMaterial({
      vertexShader: `attribute float size; varying vec3 vC; void main(){ vC = color; vec4 mv = modelViewMatrix * vec4(position,1.0);
        gl_Position = projectionMatrix * mv; gl_PointSize = size * ${Math.min(window.devicePixelRatio || 1, 2).toFixed(1)}; }`,
      fragmentShader: `varying vec3 vC; void main(){ vec2 d = gl_PointCoord - 0.5; float a = smoothstep(0.5, 0.1, length(d));
        gl_FragColor = vec4(vC * a, 1.0); }`,
      vertexColors: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      transparent: true,
    });
    const p = new THREE.Points(g, mat);
    p.renderOrder = -1;
    p.frustumCulled = false;
    return p;
  }

  setRivers(rivers: number[][]) {
    const pts: number[] = [];
    for (const r of rivers) {
      for (let k = 0; k + 3 < r.length; k += 2) {
        const a = vecOf(r[k], r[k + 1], 1.0006), b = vecOf(r[k + 2], r[k + 3], 1.0006);
        pts.push(a.x, a.y, a.z, b.x, b.y, b.z);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const mat = new THREE.LineBasicMaterial({ color: 0x5fa8e0, transparent: true, opacity: 0.0, depthWrite: false });
    this.rivers = new THREE.LineSegments(g, mat);
    this.rivers.renderOrder = 1;
    this.scene.add(this.rivers);
  }

  /** Palette index i gets colour hex. */
  /** Colour per palette index; null leaves that nation's land untinted. */
  setPalette(colors: (string | null)[]) {
    this.palData.fill(0);
    colors.forEach((c, i) => {
      const [r, g, b] = c ? hexToRgb(c) : [128, 128, 128];
      this.palData.set([r, g, b, c ? 255 : 0], i * 4);
    });
    this.palTex.needsUpdate = true;
  }

  /** Province data: owner/controller as palette indices, flags (1 selected, 2 highlight, 4 battle), supply 0..1. */
  setProvinces(owner: ArrayLike<number>, controller: ArrayLike<number>, flags: Uint8Array, supply: Float32Array | null) {
    const d = this.provData;
    for (let p = 0; p < owner.length; p++) {
      const o = (p + 1) * 4;
      d[o] = owner[p] < 0 ? 255 : owner[p];
      d[o + 1] = controller[p] < 0 ? 255 : controller[p];
      d[o + 2] = flags[p];
      d[o + 3] = supply && !Number.isNaN(supply[p]) ? 1 + Math.round(Math.max(0, Math.min(1, supply[p])) * 254) : 0;
    }
    this.provTex.needsUpdate = true;
  }

  setMode(mode: number) {
    this.uniforms.uMode.value = mode;
  }

  provinceAtLonLat(lon: number, lat: number): number {
    let x = Math.floor(((lon / 360) + 0.5) * this.W);
    x = ((x % this.W) + this.W) % this.W;
    const y = Math.max(0, Math.min(this.H - 1, Math.floor((0.5 - lat / 180) * this.H)));
    const o = (y * this.W + x) * 2;
    return this.ids[o] + 256 * this.ids[o + 1] - 1;
  }

  /** Point on the globe under the screen position, or null when the ray misses. */
  rayHit(x: number, y: number): THREE.Vector3 | null {
    const r = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const o = ray.ray.origin, d = ray.ray.direction;
    const b = o.dot(d), c = o.lengthSq() - 1;
    const disc = b * b - c;
    if (disc < 0) return null;
    const t = -b - Math.sqrt(disc);
    if (t < 0) return null;
    return o.clone().addScaledVector(d, t);
  }

  pick(x: number, y: number): { prov: number; lon: number; lat: number } | null {
    const hit = this.rayHit(x, y);
    if (!hit) return null;
    const [lon, lat] = lonLatOf(hit);
    return { prov: this.provinceAtLonLat(lon, lat), lon, lat };
  }

  /** Screen position (CSS pixels) of a world point, and whether it faces the camera. */
  project(v: THREE.Vector3, out: { x: number; y: number; vis: boolean }) {
    const cam = this.camera.position;
    const facing = v.x * (cam.x - v.x) + v.y * (cam.y - v.y) + v.z * (cam.z - v.z);
    const p = v.clone().project(this.camera);
    out.x = (p.x * 0.5 + 0.5) * this.cssW;
    out.y = (-p.y * 0.5 + 0.5) * this.cssH;
    out.vis = facing > 0 && p.z < 1 && out.x > -40 && out.y > -40 && out.x < this.cssW + 40 && out.y < this.cssH + 40;
    return out;
  }

  cssW = 1;
  cssH = 1;
  resize() {
    const w = this.canvas.clientWidth || window.innerWidth, h = this.canvas.clientHeight || window.innerHeight;
    this.cssW = w;
    this.cssH = h;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  flyTo(lon: number, lat: number, alt?: number, speed = 2.5) {
    this.goal = { lon, lat, alt: alt ?? this.view.alt, speed };
    this.vel.lon = this.vel.lat = 0;
  }

  /** Radians of arc per screen pixel at the screen centre. */
  private arcPerPx(): number {
    return (this.view.alt * 2 * Math.tan((FOV * DEG) / 2)) / this.cssH;
  }

  private rotateBy(dxPx: number, dyPx: number) {
    const k = this.arcPerPx() / DEG;
    const c = Math.max(0.2, Math.cos(this.view.lat * DEG));
    this.view.lon -= (dxPx * k) / c;
    this.view.lat = Math.max(-82, Math.min(84, this.view.lat + dyPx * k));
  }

  private zoomAt(factor: number, x: number, y: number) {
    const before = this.view.alt;
    const alt = Math.max(MIN_ALT, Math.min(MAX_ALT, before * factor));
    if (alt === before) return;
    // zoom towards the point under the fingers
    const hit = this.rayHit(x, y);
    this.view.alt = alt;
    if (hit && alt < before) {
      const [lon, lat] = lonLatOf(hit);
      const f = 1 - alt / before;
      let dl = lon - this.view.lon;
      if (dl > 180) dl -= 360;
      if (dl < -180) dl += 360;
      this.view.lon += dl * f;
      this.view.lat += (lat - this.view.lat) * f;
    }
  }

  private bindInput() {
    const el = this.canvas;
    el.style.touchAction = 'none';
    el.addEventListener('pointerdown', (e) => {
      el.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, t0: performance.now() });
      this.goal = null;
      this.vel.lon = this.vel.lat = 0;
      this.autoSpin = 0;
      if (this.pointers.size === 1) {
        this.moved = false;
        clearTimeout(this.longTimer);
        this.longTimer = window.setTimeout(() => {
          if (!this.moved && this.pointers.size === 1) {
            this.moved = true; // do not also fire a tap
            this.onLongPress?.(e.clientX, e.clientY);
          }
        }, 550);
      } else {
        this.moved = true;
        clearTimeout(this.longTimer);
        this.pinch = null;
      }
    });
    el.addEventListener('pointermove', (e) => {
      const p = this.pointers.get(e.pointerId);
      if (!p) return;
      const dx = e.clientX - p.x, dy = e.clientY - p.y;
      if (Math.hypot(e.clientX - p.x0, e.clientY - p.y0) > 8) {
        this.moved = true;
        clearTimeout(this.longTimer);
      }
      if (this.pointers.size === 1) {
        if (this.moved) {
          this.rotateBy(dx, dy);
          const dt = 1 / 60;
          const k = this.arcPerPx() / DEG;
          const c = Math.max(0.2, Math.cos(this.view.lat * DEG));
          this.vel.lon = (-dx * k) / c / dt * 0.6;
          this.vel.lat = (dy * k) / dt * 0.6;
          this.onViewChange?.();
        }
        p.x = e.clientX;
        p.y = e.clientY;
      } else if (this.pointers.size === 2) {
        p.x = e.clientX;
        p.y = e.clientY;
        const [a, b] = [...this.pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        if (this.pinch) {
          this.rotateBy(mx - this.pinch.mx, my - this.pinch.my);
          if (d > 10) this.zoomAt(this.pinch.d / d, mx, my);
          this.onViewChange?.();
        }
        this.pinch = { d, mx, my };
      }
    });
    const up = (e: PointerEvent) => {
      const p = this.pointers.get(e.pointerId);
      if (!p) return;
      this.pointers.delete(e.pointerId);
      clearTimeout(this.longTimer);
      if (this.pointers.size < 2) this.pinch = null;
      if (this.pointers.size === 0 && !this.moved && e.type === 'pointerup' && performance.now() - p.t0 < 600) {
        this.vel.lon = this.vel.lat = 0;
        this.onTap?.(e.clientX, e.clientY);
      }
      if (this.pointers.size > 0) this.moved = true;
      // stale velocity if the finger rested before lifting
      if (performance.now() - p.t0 > 80 && e.type === 'pointerup') {
        /* keep inertia */
      }
    };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.goal = null;
      this.zoomAt(Math.exp(e.deltaY * 0.0015), e.clientX, e.clientY);
      this.onViewChange?.();
    }, { passive: false });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  update(dt: number) {
    this.time += dt;
    const v = this.view;
    if (this.goal) {
      const g = this.goal;
      const k = 1 - Math.exp(-dt * g.speed);
      let dl = g.lon - v.lon;
      if (dl > 180) dl -= 360;
      if (dl < -180) dl += 360;
      v.lon += dl * k;
      v.lat += (g.lat - v.lat) * k;
      v.alt += (g.alt - v.alt) * k;
      if (Math.abs(dl) < 0.01 && Math.abs(g.lat - v.lat) < 0.01 && Math.abs(g.alt - v.alt) < 0.001) this.goal = null;
      this.onViewChange?.();
    } else if (this.pointers.size === 0) {
      if (Math.abs(this.vel.lon) + Math.abs(this.vel.lat) > 0.01) {
        v.lon += this.vel.lon * dt;
        v.lat = Math.max(-82, Math.min(84, v.lat + this.vel.lat * dt));
        const damp = Math.exp(-dt * 4.5);
        this.vel.lon *= damp;
        this.vel.lat *= damp;
        this.onViewChange?.();
      }
      if (this.autoSpin) v.lon += this.autoSpin * dt;
    }
    if (v.lon > 180) v.lon -= 360;
    if (v.lon < -180) v.lon += 360;

    // camera: above the target point, tilted towards the horizon when close
    const T = vecOf(v.lon, v.lat);
    const east = new THREE.Vector3(-Math.sin(v.lon * DEG), 0, -Math.cos(v.lon * DEG));
    const north = new THREE.Vector3().crossVectors(T, east).normalize();
    const tilt = 0.62 * (1 - smooth(0.16, 0.9, v.alt));
    const dir = T.clone().multiplyScalar(Math.cos(tilt)).addScaledVector(north, -Math.sin(tilt));
    const cam = this.camera;
    cam.position.copy(T).addScaledVector(dir, v.alt);
    cam.up.copy(north);
    cam.lookAt(T);
    const dist = cam.position.length();
    cam.near = Math.max(0.004, v.alt * 0.25);
    cam.far = dist + 25;
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    this.stars.position.copy(cam.position);

    // light from over the viewer's left shoulder, so the visible side is always in daylight
    const right = new THREE.Vector3().crossVectors(dir, north).normalize();
    const sunDir = dir.clone().multiplyScalar(0.75).addScaledVector(north, 0.55).addScaledVector(right, -0.45).normalize();
    this.uniforms.uSun.value.copy(sunDir);
    this.sun.position.copy(sunDir).multiplyScalar(10);
    this.uniforms.uCam.value.copy(cam.position);
    this.uniforms.uTime.value = this.time;
    this.uniforms.uAlt.value = v.alt;
    const mode = this.uniforms.uMode.value as number;
    this.uniforms.uOverlay.value = mode === 1 ? 0 : 0.4 + 0.24 * smooth(0.25, 1.6, v.alt);
    if (this.rivers) {
      const m = this.rivers.material as THREE.LineBasicMaterial;
      m.opacity = 0.75 * (1 - smooth(0.35, 1.0, v.alt));
      this.rivers.visible = m.opacity > 0.02;
    }
  }

  render() {
    this.renderer.render(this.scene, this.camera);
  }
}

/** Loads an image as a texture through fetch (works under strict content policies), rows north to south. */
async function loadTexture(url: string): Promise<THREE.Texture> {
  if (typeof createImageBitmap === 'function') {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`${url}: ${res.status}`);
      const bmp = await createImageBitmap(await res.blob(), { imageOrientation: 'none' });
      const t = new THREE.Texture(bmp);
      t.flipY = false;
      t.needsUpdate = true;
      return t;
    } catch (e) {
      console.warn('image bitmap path failed, falling back', e);
    }
  }
  const t = await new THREE.TextureLoader().loadAsync(url);
  t.flipY = false;
  return t;
}

export function smooth(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
