import * as THREE from 'three';
import { createRandom } from './terrain';
import { GRAVITY } from './waveField';

/**
 * Wind sea shared by the rendered water and the surfers.
 * Chop is a handful of incommensurate wave trains spread around the wind direction,
 * which never line up into a visible grid the way a product of sines does.
 */
const CHOP_TRAINS = [
  { k: 0.042, spread: -0.5, amp: 0.45 },
  { k: 0.071, spread: 0.35, amp: 0.3 },
  { k: 0.113, spread: -0.2, amp: 0.17 },
  { k: 0.167, spread: 0.65, amp: 0.08 },
];

export interface ChopTrain {
  kx: number;
  kz: number;
  omega: number;
  amp: number;
}

/** Trains running downwind for a meteorological wind direction (where it blows from) */
export function chopTrains(windFromDeg: number): ChopTrain[] {
  const downwind = ((windFromDeg + 180) * Math.PI) / 180;
  return CHOP_TRAINS.map(({ k, spread, amp }) => {
    const a = downwind + spread;
    return { kx: k * Math.cos(a), kz: k * Math.sin(a), omega: Math.sqrt(GRAVITY * k), amp };
  });
}

/**
 * Tileable short-wave slopes (RG) and two independent turbulence fields (BA).
 * Integer wavevectors close exactly at the tile boundaries. The mip chain
 * integrates the short waves into the footprint of a pixel at grazing angles.
 */
export function createSeaDetail() {
  const size = 256;
  const rand = createRandom(716);
  const data = new Uint8ClampedArray(size * size * 4);
  const sin = Float32Array.from({ length: size }, (_, i) => Math.sin(2 * Math.PI * i / size));
  const channels = Array.from({ length: 4 }, () => new Float32Array(size * size));
  for (let i = 0; i < 160; i++) {
    const angle = (rand() - 0.5) * 2.45;
    const k = 5 * Math.pow(12, rand());
    const kx = Math.round(k * Math.cos(angle));
    const kz = Math.round(k * Math.sin(angle));
    const phase = Math.floor(rand() * size);
    for (let z = 0, n = 0; z < size; z++) {
      for (let x = 0; x < size; x++, n++) {
        const a = sin[(kx * x + kz * z + phase) & (size - 1)] / k;
        channels[0][n] += a * kx;
        channels[1][n] += a * kz;
      }
    }
  }
  for (const layer of channels.slice(2)) {
    for (let cells = 8; cells <= size; cells *= 2) {
      const field = Float32Array.from({ length: cells * cells }, () => rand() - 0.5);
      const at = (x: number, y: number) => field[(y % cells) * cells + x % cells];
      const amp = 170 * Math.pow(8 / cells, 0.56);
      for (let i = 0; i < layer.length; i++) {
        const x = (i % size) * cells / size;
        const y = Math.floor(i / size) * cells / size;
        const u = Math.floor(x), v = Math.floor(y);
        const a = THREE.MathUtils.smoothstep(x - u, 0, 1);
        const b = THREE.MathUtils.smoothstep(y - v, 0, 1);
        layer[i] += amp * ((at(u, v) * (1 - a) + at(u + 1, v) * a) * (1 - b)
          + (at(u, v + 1) * (1 - a) + at(u + 1, v + 1) * a) * b);
      }
    }
  }
  channels.forEach((layer, c) => {
    for (let n = 0; n < layer.length; n++) data[4 * n + c] = 127.5 + layer[n] * (c < 2 ? 6.5 : 1);
  });
  const texture = new THREE.DataTexture(new Uint8Array(data.buffer), size, size);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.anisotropy = 4;
  texture.generateMipmaps = texture.needsUpdate = true;
  return texture;
}

export const ROLLER_SIZE = 135;
export const ROLLER_SPEED = 1.35;

/** Bilinear repeat sampling of the same churning lip that carries the board on screen. */
export function sampleRoller(detail: THREE.DataTexture, x: number, z: number) {
  const { width, data } = detail.image;
  const u = x * width / ROLLER_SIZE - 0.5;
  const v = z * width / ROLLER_SIZE - 0.5;
  const i = Math.floor(u), j = Math.floor(v);
  const at = (col: number, row: number) => data[4 * ((row & (width - 1)) * width + (col & (width - 1))) + 2];
  const a = THREE.MathUtils.lerp(at(i, j), at(i + 1, j), u - i);
  const b = THREE.MathUtils.lerp(at(i, j + 1), at(i + 1, j + 1), u - i);
  return THREE.MathUtils.lerp(a, b, v - j) / 255 - 0.5;
}

export const WATER_FRAGMENT = /* glsl */ `
  uniform vec4 uFoam;
  uniform vec3 uWaterDeep;
  uniform vec3 uWaterShallow;
  uniform vec3 uWaterCrest;
  uniform vec3 uWaterMurky;
  uniform float uClarity;
  uniform float uTime;
  uniform vec4 uWind; // downwind x,z, wind speed and chop
  uniform vec4 uPrimary;
  uniform sampler2D uSeaDetail;
  varying vec2 vXZ;
  varying vec4 vSurf; // depth, crest, breaking, foam trail
  varying float vLift;

  vec2 turbulence(vec2 uv) { return texture2D(uSeaDetail, uv).ba - 0.5; }

  // Overlapping wind seas. Shorter components travel more slowly, crossing
  // the longer ones. Transform the slopes back into world coordinates.
  vec2 windSlopes(vec2 p) {
    mat2 wind = mat2(uWind.x, uWind.y, -uWind.y, uWind.x);
    mat2 turn = mat2(0.94, 0.342, -0.342, 0.94);
    vec2 uv = (p + 6.0 * turbulence(p / 680.0)) * wind;
    float t = uTime * (0.55 + 0.45 * smoothstep(0.0, 12.0, uWind.z));
    vec2 a = texture2D(uSeaDetail, (uv - vec2(3.9, 0.2) * t) / 152.0).rg - 0.5;
    vec2 b = texture2D(uSeaDetail, (uv * turn - vec2(2.4, -0.15) * t) / 54.0).rg - 0.5;
    vec2 c = texture2D(uSeaDetail, (turn * uv - vec2(1.3, 0.0) * t) / 13.0).rg - 0.5;
    float strength = 0.1 + 0.25 * smoothstep(0.0, 15.0, uWind.z) + 0.16 * uWind.w;
    return wind * (a + turn * b * 0.84 + c * turn * 0.63) * strength;
  }

  // A breaking lip turns into a widening patch of entrained air and then
  // streaks. Distort several scales together so that holes open as it decays.
  float whitewater(out float air) {
    float depth = vSurf.x;
    float crest = vSurf.y;
    float breaker = vSurf.z;
    vec2 drift = uPrimary.xy * 0.74 + uWind.xy * min(1.8, uWind.z * 0.055);
    vec2 p = vXZ - drift * uTime;
    vec2 eddy = turbulence(p / 171.0);
    vec2 q = p + eddy * 10.0;
    vec2 rolls = turbulence(q / 57.0 + uTime * vec2(0.013, -0.009));
    vec2 bubbles = turbulence((q + rolls * 3.8) / 14.0 - uTime * 0.018);
    float froth = eddy.x + rolls.x * 0.76 + bubbles.y * 0.57;
    float lip = smoothstep(0.32, 0.95, crest + 0.38 * eddy.y);
    float wash = 1.0 - smoothstep(0.0, 1.6, depth + eddy.y * 0.55);
    float plunge = smoothstep(0.02, 0.85, breaker * (1.0 + 0.58 * eddy.y)) * lip;
    float remnant = max(0.0, 0.33 + 0.44 * eddy.y + 0.31 * rolls.x);
    float churn = max(wash * (0.86 + eddy.y * 0.33), breaker * (remnant + 0.67 * vSurf.w));
    float surf = max(plunge, churn);
    float cap = smoothstep(0.5 + 0.4 * uFoam.x, 1.16, crest + rolls.y * 0.65);
    float streak = smoothstep(0.18, 0.5, froth) * cap * uFoam.z;
    float coverage = surf * (0.76 + 0.58 * uFoam.y) + froth * 0.88;
    float lace = smoothstep(0.38, 0.94, coverage) * smoothstep(0.05, 0.38, surf);
    air = max(streak, surf * (0.53 + 0.45 * eddy.x));
    return max(streak, max(lace, 0.83 * plunge)) * (0.78 + 0.37 * rolls.y + 0.36 * bubbles.x);
  }
`;

export const WATER_COLOR = /* glsl */ `
  float foam = 0.0;
  if (uFoam.w > 0.5) {
    float air;
    foam = clamp(whitewater(air), 0.0, 1.0);
    float shallow = 1.0 - smoothstep(1.0, 20.0, vSurf.x);
    float lift = smoothstep(0.0, 7.5, vLift);
    vec3 body = mix(uWaterDeep, uWaterShallow, shallow * 0.74);
    body = mix(body, uWaterCrest, lift * vSurf.y * 0.7);
    body = mix(body, uWaterMurky, (1.0 - uClarity) * 0.6);
    body = mix(body, vec3(0.21, 0.50, 0.46), min(1.0, air * 0.74));
    diffuseColor.rgb = mix(body, vec3(0.96, 0.99, 1.0), foam);
  }
`;

export const WATER_NORMAL = /* glsl */ `
  if (uFoam.w > 0.5) {
    vec2 slope = windSlopes(vXZ);
    normal = normalize(normal + mat3(viewMatrix) * vec3(slope.x, 0.0, slope.y) * (1.0 - 0.68 * foam));
    // Unresolved facets broaden the solar glitter path in the distance.
    float footprint = max(length(dFdx(vXZ)), length(dFdy(vXZ)));
    roughnessFactor = mix(0.13 + 0.085 * smoothstep(0.3, 9.0, footprint) + uWind.w * 0.11, 0.88, foam);
  }
`;
