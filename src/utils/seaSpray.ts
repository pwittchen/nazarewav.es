import * as THREE from 'three';
import { createRandom, surveyedHeight } from './terrain';

/**
 * Jittered emission sites on the shelf. Each site has its own clock. Looking
 * back at the surface at the instant of emission lets a plume separate from
 * its crest without a particle history buffer or any per-frame CPU uploads.
 */
export function spraySites() {
  const rand = createRandom(2741);
  const positions: number[] = [];
  for (let x = -650; x < 1220; x += 3) {
    for (let z = -1150; z < 320; z += 2.5) {
      const px = x + rand() * 3, pz = z + rand() * 2.5;
      const depth = -surveyedHeight(px, pz);
      if (depth > 0.35 && depth < 36) positions.push(px, rand(), pz);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  return geo;
}

export const SPRAY_VERTEX = /* glsl */ `
  uniform vec4 uWind;
  uniform float uViewHeight;
  varying float vAlpha;
  varying vec2 vOffset;

  void main() {
    float seed = position.y;
    float life = 1.25 + 1.8 * fract(seed * 71.4);
    float t = fract(uTime / life + seed);
    float age = t * life;
    vec2 p = position.xz;
    vec4 surf;
    float y = oceanHeight(p, age, surf);
    float energy = smoothstep(0.5, 7.5, y);
    float lip = smoothstep(0.52, 0.96, surf.y) * smoothstep(0.04, 0.72, surf.z);
    float edge = min(min(p.x + 650.0, 1220.0 - p.x), min(p.y + 1150.0, 320.0 - p.y));
    float opacity = lip * smoothstep(0.24, 1.45, y) * smoothstep(0.0, 185.0, edge);
    if (opacity < 0.01) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      gl_PointSize = 1.0;
      return;
    }
    // Initially thrown up and forward, then carried by the wind. Fine
    // droplets settle slowly as the turbulent plume expands and thins.
    float speed = sqrt(9.81 * max(0.0, y));
    float lift = speed * (0.32 + 0.56 * fract(139.4 * seed));
    float gust = 0.4 + 0.5 * fract(33.7 * seed);
    p += uPrimary.xy * speed * (1.0 - exp(-1.5 * age)) * 0.65;
    p += uWind.xy * uWind.z * gust * (age + exp(-age) - 1.0);
    y += lift * age / (1.0 + 0.5 * age) - 1.28 * age * age;
    vec4 mv = modelViewMatrix * vec4(p.x, y, p.y, 1.0);
    float size = (3.4 + 5.3 * energy) * (0.65 + 1.6 * t) * (0.78 + 0.5 * gust);
    gl_PointSize = clamp(size * uViewHeight * 0.5 * projectionMatrix[1][1] / max(1.0, -mv.z), 1.0, 160.0);
    gl_Position = projectionMatrix * mv;
    vOffset = vec2(seed, t * 0.09);
    vAlpha = opacity * smoothstep(0.0, 0.1, t) * pow(1.0 - t, 1.65)
      * (0.48 + 0.32 * uFoam.y) * (1.0 - smoothstep(850.0, 2150.0, -mv.z));
  }
`;

export const SPRAY_FRAGMENT = /* glsl */ `
  uniform sampler2D uSeaDetail;
  uniform vec3 uSprayLight;
  varying float vAlpha;
  varying vec2 vOffset;

  void main() {
    vec2 uv = gl_PointCoord - 0.5;
    float density = texture2D(uSeaDetail, uv * 0.42 + vOffset).a;
    float rim = max(0.0, 1.0 - 4.0 * dot(uv, uv));
    gl_FragColor = vec4(uSprayLight, rim * rim * vAlpha * smoothstep(0.04, 0.76, density));
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;
