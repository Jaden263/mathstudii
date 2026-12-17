// GLSL for the globe: satellite imagery, relief shading, political overlay and borders computed per
// pixel from the province raster (so borders stay sharp and one screen pixel wide at every zoom),
// ocean glint, and an atmosphere halo.

export const globeVertex = /* glsl */ `
varying vec3 vObj;
varying vec3 vWorld;
void main() {
  vObj = position;
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}
`;

export const globeFragment = /* glsl */ `
precision highp float;
precision highp int;

uniform sampler2D uDay;
uniform sampler2D uRelief;
uniform sampler2D uIds;
uniform sampler2D uProv;
uniform sampler2D uPal;
uniform vec3 uSun;
uniform vec3 uCam;
uniform float uTime;
uniform float uAlt;      // camera altitude above the surface, in globe radii
uniform int uMode;       // 0 political, 1 terrain, 2 supply
uniform float uOverlay;  // strength of the political colours
uniform vec2 uIdSize;    // province raster size
uniform int uProvW;      // width of the province data texture

varying vec3 vObj;
varying vec3 vWorld;

const float PI = 3.14159265358979;

int idAt(vec2 u) {
  int W = int(uIdSize.x), H = int(uIdSize.y);
  ivec2 tc = ivec2(floor(u * uIdSize));
  if (tc.x < 0) tc.x += W;
  if (tc.x >= W) tc.x -= W;
  tc.y = clamp(tc.y, 0, H - 1);
  vec2 rg = texelFetch(uIds, tc, 0).rg;
  return int(rg.r * 255.0 + 0.5) + int(rg.g * 255.0 + 0.5) * 256;
}

vec4 provData(int id) {
  return texelFetch(uProv, ivec2(id - (id / uProvW) * uProvW, id / uProvW), 0);
}

int ownerOf(int id) {
  if (id == 0) return -1;
  return int(provData(id).r * 255.0 + 0.5);
}

vec3 palette(int i) {
  vec3 c = texelFetch(uPal, ivec2(i, 0), 0).rgb;
  return pow(c, vec3(2.2));
}

// alpha of a palette entry scales its tint (0 = show the bare satellite image)
float paletteTint(int i) {
  return texelFetch(uPal, ivec2(i, 0), 0).a;
}

void main() {
  vec3 n = normalize(vObj);
  float lat = asin(clamp(n.y, -1.0, 1.0));
  float lon = atan(-n.z, n.x);
  vec2 uv = vec2(lon / (2.0 * PI) + 0.5, 0.5 - lat / PI);

  // seam-free derivatives for mip-mapped lookups
  vec2 dx = dFdx(uv), dy = dFdy(uv);
  vec2 uvB = vec2(fract(uv.x + 0.5), uv.y);
  vec2 dxB = dFdx(uvB), dyB = dFdy(uvB);
  if (dot(dxB, dxB) + dot(dyB, dyB) < dot(dx, dx) + dot(dy, dy)) { dx = dxB; dy = dyB; }

  vec3 day = textureGrad(uDay, uv, dx, dy).rgb;

  // relief: a normal from the elevation map, exaggerated
  vec2 rs = vec2(1.0 / 2048.0, 1.0 / 1024.0);
  float hE = textureGrad(uRelief, uv + vec2(rs.x, 0.0), dx, dy).r;
  float hW = textureGrad(uRelief, uv - vec2(rs.x, 0.0), dx, dy).r;
  float hN = textureGrad(uRelief, uv - vec2(0.0, rs.y), dx, dy).r;
  float hS = textureGrad(uRelief, uv + vec2(0.0, rs.y), dx, dy).r;
  vec3 east = normalize(vec3(-sin(lon), 0.0, -cos(lon)));
  vec3 north = normalize(cross(n, east));
  vec3 nb = normalize(n - (east * (hE - hW) + north * (hN - hS)) * 2.4);

  int id = idAt(uv);
  bool land = id != 0;
  vec4 pd = land ? provData(id) : vec4(0.0);
  int own = land ? int(pd.r * 255.0 + 0.5) : -1;
  int ctl = land ? int(pd.g * 255.0 + 0.5) : -1;
  int flags = land ? int(pd.b * 255.0 + 0.5) : 0;

  // Blue Marble is a true-colour image and reads dark on a phone: lift the land a little
  if (land) day = day * 1.3 + vec3(0.006, 0.005, 0.003);
  float lum = dot(day, vec3(0.299, 0.587, 0.114));
  vec3 col = day;
  if (land && uMode != 1) {
    vec3 pc;
    float k = uOverlay;
    if (uMode == 2) {
      // supply: alpha 0 means "not relevant here"
      float sup = (pd.a * 255.0 - 1.0) / 254.0;
      pc = pow(mix(vec3(0.85, 0.18, 0.12), vec3(0.25, 0.85, 0.35), clamp(sup, 0.0, 1.0)), vec3(2.2));
      if (pd.a < 0.5 / 255.0) k = 0.0;
    } else {
      pc = palette(own);
      k *= paletteTint(own);
    }
    vec3 tinted = pc * (0.42 + 2.3 * lum);
    col = mix(day, tinted, k);
    // occupied land: stripes in the occupier's colour, fixed to the screen so they stay crisp
    if (ctl != own && uMode == 0) {
      float s = step(0.55, fract((gl_FragCoord.x + gl_FragCoord.y) / 10.0));
      vec3 oc = palette(ctl) * (0.42 + 2.3 * lum);
      col = mix(col, mix(day, oc, min(1.0, uOverlay + 0.2) * max(0.5, paletteTint(ctl))), s);
    }
  }

  // borders, sampled one screen pixel away in each direction
  int iE = idAt(uv + dx), iW = idAt(uv - dx), iN = idAt(uv - dy), iS = idAt(uv + dy);
  bool provEdge = land && (iE != id || iS != id);
  int oE = ownerOf(iE), oW = ownerOf(iW), oN = ownerOf(iN), oS = ownerOf(iS);
  bool nationEdge = land && ((iE != 0 && oE != own) || (iW != 0 && oW != own) || (iN != 0 && oN != own) || (iS != 0 && oS != own));
  bool coast = land && (iE == 0 || iW == 0 || iN == 0 || iS == 0);
  bool seaCoast = !land && (iE != 0 || iW != 0 || iN != 0 || iS != 0);

  float provFade = clamp((1.1 - uAlt) / 0.7, 0.0, 1.0);
  if (provEdge && !nationEdge && !coast) col = mix(col, col * 0.35, 0.6 * provFade);
  if (nationEdge) col = mix(col, vec3(0.015, 0.015, 0.02), 0.9);
  if (coast) col = col * 0.55;

  // selection and highlights
  float pulse = 0.5 + 0.5 * sin(uTime * 4.0);
  if ((flags & 2) != 0) col = mix(col, vec3(0.5, 0.9, 1.0) * 0.6, 0.35);
  if ((flags & 4) != 0) col = mix(col, vec3(1.0, 0.25, 0.15), 0.18 + 0.22 * pulse);
  if ((flags & 1) != 0) {
    col = mix(col, vec3(1.0, 0.9, 0.55), 0.18 + 0.1 * pulse);
    if (provEdge || iW != id || iN != id) col = vec3(1.0, 0.86, 0.35);
  }

  // lighting
  vec3 L = normalize(uSun);
  vec3 V = normalize(uCam - vWorld);
  vec3 lit;
  if (land) {
    float diff = max(dot(nb, L), 0.0);
    lit = col * (0.34 + 0.95 * diff);
  } else {
    float diff = max(dot(n, L), 0.0);
    vec3 H = normalize(L + V);
    float spec = pow(max(dot(n, H), 0.0), 90.0) * 0.5;
    float fres = pow(1.0 - max(dot(n, V), 0.0), 4.0);
    vec3 sea = col * 1.25 + vec3(0.004, 0.01, 0.02);
    if (seaCoast) sea = mix(sea, vec3(0.16, 0.24, 0.3), 0.5);
    lit = sea * (0.4 + 0.9 * diff) + vec3(1.0, 0.95, 0.85) * spec * diff + vec3(0.1, 0.2, 0.38) * fres * 0.7;
  }
  // haze towards the limb
  float rim = pow(1.0 - max(dot(n, V), 0.0), 3.0);
  lit = mix(lit, vec3(0.3, 0.5, 0.95) * 0.7, rim * 0.45);

  gl_FragColor = vec4(lit, 1.0);
  #include <colorspace_fragment>
}
`;

export const atmoVertex = /* glsl */ `
varying vec3 vN;
varying vec3 vW;
void main() {
  vN = normalize(mat3(modelMatrix) * normal);
  vec4 w = modelMatrix * vec4(position, 1.0);
  vW = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}
`;

// Rendered on the back faces of a slightly larger sphere: brightest at the planet's limb.
export const atmoFragment = /* glsl */ `
uniform vec3 uCam;
uniform float uEdge;
varying vec3 vN;
varying vec3 vW;
void main() {
  vec3 V = normalize(uCam - vW);
  float x = clamp(-dot(vN, V) / uEdge, 0.0, 1.0);
  float glow = pow(x, 2.6);
  vec3 c = vec3(0.35, 0.6, 1.0) * glow * 1.3;
  gl_FragColor = vec4(c, glow);
  #include <colorspace_fragment>
}
`;
