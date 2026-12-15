import { useMemo, useEffect, useLayoutEffect, type MutableRefObject } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { WaveConfig } from '../config/waveConfig';
import { createShoreMapData, OCEAN_BOUNDS, SHORE_MAP_SEABED_RANGE } from '../utils/terrain';
import { SIDE_BANDS, BAND_SCALE, BREAKER_RATIO, CROSSING_BREAKER, GRAVITY, SET_LENGTH, SET_CYCLE, SET_PEAKS, SET_LULL, type SeabedGrid, type WaveField } from '../utils/waveField';
import { chopTrains, ROLLER_SIZE, ROLLER_SPEED, WATER_FRAGMENT, WATER_COLOR, WATER_NORMAL } from '../utils/waterShader';
import { spraySites, SPRAY_VERTEX, SPRAY_FRAGMENT } from '../utils/seaSpray';
import { waterPalette, type SkyState } from '../utils/sky';

interface FarOceanProps {
  config: WaveConfig;
  sky: SkyState;
  detail: THREE.DataTexture;
  gridColor: string; // Wireframe color, already adjusted for the time of day
  timeRef: MutableRefObject<number>;
  swellClock: MutableRefObject<number>; // omega * t of the primary swell, kept by WaveMesh
  field: WaveField;
}

const OCEAN_SIZE = OCEAN_BOUNDS.size;
const SHORE_MAP_RESOLUTION = 1024;

// Continuous grid, dense across the canyon peak and the beach break, then
// progressively coarser all the way to the horizon. No overlapping patches.
function oceanGrid(coast: boolean, wireframe: boolean) {
  if (wireframe && coast) {
    // At kilometre range a denser wireframe becomes a solid block.
    return new THREE.PlaneGeometry(OCEAN_SIZE, OCEAN_SIZE, 480, 480).rotateX(-Math.PI / 2);
  }
  function axis(start: number, end: number, step: number) {
    const values: number[] = [];
    for (let x = start; x <= end; x += step) values.push(x);
    for (let d = step; d < (wireframe ? 1200 : 18000); d = d * 1.061 + step) {
      values.unshift(start - d);
      values.push(end + d);
    }
    return values;
  }
  // Keep the 300 m inspection grid at 1.5 m spacing, but continue past
  // its boundary so orbiting outside it never reveals an empty foreground.
  const xs = wireframe ? axis(-150, 150, 1.5) : axis(-600, 800, 4);
  const zs = wireframe ? xs : axis(-800, 350, 2.5);
  const geo = new THREE.PlaneGeometry(1, 1, xs.length - 1, zs.length - 1);
  const pos = geo.attributes.position;
  for (let n = 0; n < pos.count; n++) pos.setXYZ(n, xs[n % xs.length], 0, zs[Math.floor(n / xs.length)]);
  return geo;
}

function halfFloatTexture(data: Uint16Array, nx: number, nz: number, format: THREE.PixelFormat) {
  const texture = new THREE.DataTexture(data, nx, nz, format, THREE.HalfFloatType);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

/** Half-float RGBA texture of the solved field: R = phase, G = gain, BA = reflection (crossRe, crossIm) */
function createFieldTexture({ grid, phase, gain, crossRe, crossIm }: WaveField) {
  const { nx, nz } = grid;
  const data = new Uint16Array(nx * nz * 4);
  const half = THREE.DataUtils.toHalfFloat;
  for (let n = 0; n < nx * nz; n++) {
    data[n * 4] = half(phase[n]);
    data[n * 4 + 1] = half(gain[n]);
    data[n * 4 + 2] = half(crossRe[n]);
    data[n * 4 + 3] = half(crossIm[n]);
  }
  return halfFloatTexture(data, nx, nz, THREE.RGBAFormat);
}

/** Half-float texture of the depth on the field's grid / 100 */
function createDepthTexture({ nx, nz, heights }: SeabedGrid) {
  const data = new Uint16Array(nx * nz);
  for (let n = 0; n < nx * nz; n++) data[n] = THREE.DataUtils.toHalfFloat(-heights[n] / 100);
  return halfFloatTexture(data, nx, nz, THREE.RedFormat);
}

export function FarOcean({ config, sky, detail, gridColor, timeRef, swellClock, field }: FarOceanProps) {
  const geometry = useMemo(() => oceanGrid(config.showCoast, config.wireframe), [config.showCoast, config.wireframe]);
  useEffect(() => () => geometry.dispose(), [geometry]);

  const shoreMap = useMemo(() => {
    const texture = new THREE.DataTexture(
      createShoreMapData(SHORE_MAP_RESOLUTION),
      SHORE_MAP_RESOLUTION,
      SHORE_MAP_RESOLUTION,
      THREE.RGBAFormat
    );
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearFilter;
    texture.wrapS = THREE.ClampToEdgeWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.needsUpdate = true;
    return texture;
  }, []);

  const depthMap = useMemo(() => createDepthTexture(field.grid), [field.grid]);
  useEffect(() => () => depthMap.dispose(), [depthMap]);

  const uniforms = useMemo(() => ({
    uTime: { value: 0 },
    uViewHeight: { value: 0 },
    uSprayLight: { value: new THREE.Color() },
    uCoast: { value: true },
    uWind: { value: new THREE.Vector4() },
    uSeaDetail: { value: detail },
    uPrimary: { value: new THREE.Vector4() },    // dirX, dirZ, k0, wrapped omega * t
    uSecondary: { value: new THREE.Vector4() },  // kx, kz, omega, omega * t
    uAmplitudes: { value: new THREE.Vector4() }, // primary height, secondary height, chop, refraction strength
    uChopK: { value: [new THREE.Vector4(), new THREE.Vector4()] },     // (kx, kz) of the trains in pairs
    uChopW: { value: new THREE.Vector4() },      // omega
    uChopA: { value: new THREE.Vector4() },      // relative amplitude
    uFoam: { value: new THREE.Vector4() },       // threshold, intensity, whitecaps, enabled
    uField: { value: null as THREE.DataTexture | null },
    uFieldDepth: { value: depthMap },
    uFieldBounds: { value: new THREE.Vector4(field.grid.minX, field.grid.minZ, 1 / (field.grid.nx * field.grid.cell), 1 / (field.grid.nz * field.grid.cell)) },
    uShoreMap: { value: shoreMap },
    uShoreBounds: { value: new THREE.Vector3(OCEAN_BOUNDS.minX, OCEAN_BOUNDS.minZ, OCEAN_BOUNDS.size) },
    uSeabedRange: { value: new THREE.Vector2(SHORE_MAP_SEABED_RANGE.min, SHORE_MAP_SEABED_RANGE.max) },
    uWaterDeep: { value: waterPalette.deep },
    uWaterShallow: { value: waterPalette.shallow },
    uWaterCrest: { value: waterPalette.crest },
    uWaterMurky: { value: waterPalette.murky },
    uClarity: { value: 1 },
  }), [shoreMap, depthMap, field.grid, detail]);

  // New texture for each solved swell
  useLayoutEffect(() => {
    const texture = createFieldTexture(field);
    uniforms.uField.value = texture;
    return () => texture.dispose();
  }, [field, uniforms]);

  const waveFunctions = useMemo(() => /* glsl */ `
    uniform bool uCoast;
    uniform sampler2D uSeaDetail;
    uniform float uTime;
    uniform vec4 uPrimary;
    uniform vec4 uSecondary;
    uniform vec4 uAmplitudes;
    uniform vec4 uChopK[2];
    uniform vec4 uChopW;
    uniform vec4 uChopA;
    uniform vec4 uFoam;
    uniform sampler2D uField;
    uniform sampler2D uFieldDepth;
    uniform vec4 uFieldBounds;
    uniform sampler2D uShoreMap;
    uniform vec3 uShoreBounds;
    uniform vec2 uSeabedRange;
    const float BREAKER_RATIO = ${BREAKER_RATIO.toFixed(3)};
    const float CROSSING_BREAKER = ${CROSSING_BREAKER.toFixed(3)};
    const float SET_LENGTH = ${SET_LENGTH.toFixed(1)};
    const float SET_CYCLE = ${SET_CYCLE.toFixed(1)};
    const float SET_LULL = ${SET_LULL.toFixed(4)};
    const float SET_PEAKS[${SET_CYCLE}] = float[${SET_CYCLE}](${SET_PEAKS.map((p) => p.toFixed(4)).join(', ')});

    // Mirrors setEnvelope() of utils/waveField.ts
    float setEnvelope(float theta) {
      float u = theta / (6.28318531 * SET_LENGTH) + 0.5;
      float n = floor(u);
      float b = sin(3.14159265 * (u - n));
      return SET_LULL + (SET_PEAKS[int(mod(n, SET_CYCLE))] - SET_LULL) * b * b;
    }

    // Mirrors crossedSwell, spreadSwell, swellHeight and swellSurface in waveField.ts.
    float oceanHeight(vec2 p, float age, out vec4 surf) {
      float radius = max(abs(p.x), abs(p.y));
      surf = vec4(1000.0, 0.0, 0.0, 0.0);
      if (radius >= ${(OCEAN_SIZE / 2).toFixed(1)}) return 0.0;
      float time = uTime - age;
      vec2 fieldUv = (p - uFieldBounds.xy) * uFieldBounds.zw + 0.5 * uFieldBounds.zw * ${field.grid.cell.toFixed(1)};
      vec4 f = texture(uField, fieldUv);
      vec4 shore = texture(uShoreMap, (p - uShoreBounds.xy) / uShoreBounds.z);
      float seabed = mix(uSeabedRange.x, uSeabedRange.y, shore.g);
      // Values at the bottom of the fine map's range = deep water, use the coarse grid there
      float depth = shore.g < 0.01 ? max(50.0, texture(uFieldDepth, fieldUv).r * 100.0) : -seabed;
      if (!uCoast) {
        f = vec4(0.0, 1.0, 0.0, 0.0);
        depth = 1000.0;
      }

      // Mirrors crossedSwell(): incident and reflected swell as one wave
      float crossRe = 1.0 + f.b;
      float crossMag2 = f.b * f.b + f.a * f.a;
      float gain = f.g * sqrt((crossRe * crossRe + f.a * f.a) / (1.0 + crossMag2));
      float crossing = sqrt(crossMag2);

      float theta = uPrimary.z * dot(uPrimary.xy, p) + f.r + atan(f.a, crossRe) - uPrimary.w + age * sqrt(${GRAVITY} * uPrimary.z);
      float across = dot(vec2(uPrimary.y, -uPrimary.x), p) * min(uPrimary.z, 0.035);
      vec2 group = vec2(1.0, 0.0);
      ${SIDE_BANDS.map(({ slope, cycles, weight }) => `{
        float angle = across * ${slope} + theta * (${cycles.toFixed(1)} / (SET_CYCLE * SET_LENGTH));
        group += ${weight} * vec2(cos(angle), sin(angle));
      }`).join('\n')}
      theta += atan(group.y, group.x);
      float focus = max(0.0, 1.0 + (gain - 1.0) * uAmplitudes.w);
      float unlimited = length(group) * ${BAND_SCALE} * uAmplitudes.x * focus * setEnvelope(theta);
      float limit = BREAKER_RATIO * (1.0 + CROSSING_BREAKER * crossing) * max(depth, 0.0);
      float ratio = limit > 0.0 ? unlimited / limit : 8.0;
      float height = unlimited / pow(1.0 + ratio * ratio * ratio * ratio, 0.25);
      float shoal = smoothstep(0.45, 1.0, ratio);
      float crest = pow(0.5 + 0.5 * sin(theta - shoal * cos(theta) + 0.56 * shoal * (1.0 - sin(theta))), 1.0 + 4.5 * shoal);
      float breaking = clamp((ratio - 0.85) / 0.45, 0.0, 1.0);
      float swell = depth <= 0.0 ? 0.0 : height * 0.5 * (2.0 * crest - 1.0 + 0.45 * shoal);

      float shelter = clamp(depth / 10.0, 0.0, 1.0);
      float secondary = uAmplitudes.y * 0.5 * shelter * sin(dot(uSecondary.xy, p) - uSecondary.w + age * uSecondary.z);
      float chop = (uChopA.x * sin(dot(uChopK[0].xy, p) - uChopW.x * time)
        + uChopA.y * sin(dot(uChopK[0].zw, p) - uChopW.y * time)
        + uChopA.z * sin(dot(uChopK[1].xy, p) - uChopW.z * time)
        + uChopA.w * sin(dot(uChopK[1].zw, p) - uChopW.w * time)) * uAmplitudes.z * shelter;
      float edge = 1.0 - smoothstep(1750.0, ${(OCEAN_SIZE / 2).toFixed(1)}, radius);
      // Time since the crest passed, with a smooth onset on its front.
      float lag = mod(1.57079633 - theta + 0.42, 6.28318531) - 0.42;
      float trail = smoothstep(-0.42, 0.04, lag) * exp(-max(lag, 0.0) * 0.64);
      surf = vec4(mix(1000.0, depth, edge), crest * edge, breaking * edge, trail);

      // Turbulent relief on collapsing crests, shoaling into a thin
      // moving sheet of water across the intertidal strip.
      vec2 uv = (p - uPrimary.xy * time * ${ROLLER_SPEED}) / ${ROLLER_SIZE.toFixed(1)};
      float roller = textureLod(uSeaDetail, uv, 0.0).b - 0.5;
      float lip = roller * min(3.2, 0.37 * height) * crest * shoal * smoothstep(0.0, 0.6, depth);
      float swash = (0.25 + 0.22 * sin(theta) + roller * 0.27)
        * (1.0 - smoothstep(0.0, 1.4, depth)) * smoothstep(-0.6, 0.0, depth);
      return edge * (swell + secondary + chop + lip + swash);
    }
  `, [field.grid.cell]);

  const material = useMemo(() => {
    const mat = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide });
    mat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>
          varying vec2 vXZ;
          varying vec4 vSurf;
          varying float vLift;
          ${waveFunctions}`)
        .replace('#include <beginnormal_vertex>', `
          vXZ = position.xz;
          vec4 unused;
          float waveY = oceanHeight(vXZ, 0.0, vSurf);
          vLift = waveY;
          float dx = oceanHeight(vXZ + vec2(1.5, 0.0), 0.0, unused) - waveY;
          float dz = oceanHeight(vXZ + vec2(0.0, 1.5), 0.0, unused) - waveY;
          vec3 objectNormal = normalize(vec3(-dx, 1.5, -dz));
        `)
        .replace('#include <begin_vertex>', 'vec3 transformed = vec3(position.x, waveY, position.z);');

      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${WATER_FRAGMENT}`)
        .replace('#include <color_fragment>', WATER_COLOR)
        .replace('#include <normal_fragment_maps>', WATER_NORMAL)
        .replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>
          if (uFoam.w > 0.5) {
            // Air/water F0 for IOR 1.333. Mask grazing sky rays by the wind sea.
            material.specularColor = vec3(0.0204);
            material.specularF90 = mix(0.44, 0.08, foam);
            // Bound derivative spikes in nearly edge-on crest triangles.
            material.roughness = roughnessFactor + min(geometryRoughness, 0.06);
          }`);
    };
    mat.customProgramCacheKey = () => 'nazare-ocean';
    return mat;
  }, [uniforms, waveFunctions]);

  useEffect(() => () => material.dispose(), [material]);
  useEffect(() => () => shoreMap.dispose(), [shoreMap]);

  useLayoutEffect(() => {
    material.wireframe = config.wireframe;
    material.color.set(config.wireframe ? gridColor : '#ffffff');
    material.emissive.set(config.wireframe ? gridColor : '#000000');
    material.emissiveIntensity = config.wireframe ? 0.2 : 0;
  }, [material, config.wireframe, gridColor]);

  const sites = useMemo(spraySites, []);
  const spray = useMemo(() => new THREE.ShaderMaterial({
    uniforms,
    vertexShader: waveFunctions + SPRAY_VERTEX,
    fragmentShader: SPRAY_FRAGMENT,
    transparent: true,
    depthWrite: false,
  }), [waveFunctions, uniforms]);
  useEffect(() => () => sites.dispose(), [sites]);
  useEffect(() => () => spray.dispose(), [spray]);

  const trains = useMemo(() => chopTrains(config.windDirection), [config.windDirection]);
  useFrame(({ gl }) => {
    uniforms.uViewHeight.value = gl.domElement.height;
    uniforms.uSprayLight.value.copy(sky.cloudLitColor).lerp(sky.skyLightColor, 0.21)
      .multiplyScalar(0.75 + 0.53 * sky.daylight);
    const time = timeRef.current;
    const secondaryOmega = (2 * Math.PI) / config.secondaryWavePeriod;
    const secondaryK = (secondaryOmega * secondaryOmega) / GRAVITY;
    const secondaryAngle = ((270 - config.secondaryWaveDirection) * Math.PI) / 180;

    uniforms.uTime.value = time;
    uniforms.uCoast.value = config.showCoast;
    const wind = THREE.MathUtils.degToRad(config.windDirection + 180);
    uniforms.uWind.value.set(Math.cos(wind), Math.sin(wind), config.windSpeed, config.windChopIntensity);
    uniforms.uPrimary.value.set(field.dirX, field.dirZ, field.k0, swellClock.current);
    uniforms.uSecondary.value.set(
      secondaryK * Math.sin(secondaryAngle),
      secondaryK * Math.cos(secondaryAngle),
      secondaryOmega,
      secondaryOmega * time
    );
    uniforms.uAmplitudes.value.set(
      config.waveHeight,
      config.secondaryWaveHeight,
      config.windChopIntensity * (1 + config.windSpeed / 20) * 0.9,
      config.canyonAmplification
    );
    uniforms.uChopK.value[0].set(trains[0].kx, trains[0].kz, trains[1].kx, trains[1].kz);
    uniforms.uChopK.value[1].set(trains[2].kx, trains[2].kz, trains[3].kx, trains[3].kz);
    uniforms.uChopW.value.set(trains[0].omega, trains[1].omega, trains[2].omega, trains[3].omega);
    uniforms.uChopA.value.set(trains[0].amp, trains[1].amp, trains[2].amp, trains[3].amp);
    const whitecaps = config.foamIntensity * Math.min(1, Math.max(0, (config.windSpeed - 6) / 12));
    uniforms.uFoam.value.set(config.foamThreshold, config.foamIntensity, whitecaps, config.wireframe ? 0 : 1);
    uniforms.uClarity.value = config.waterClarity;
  });

  return (
    <>
      <mesh receiveShadow geometry={geometry} material={material} frustumCulled={false} />
      {config.showCoast && !config.wireframe && (
        <points geometry={sites} material={spray} frustumCulled={false} />
      )}
    </>
  );
}
