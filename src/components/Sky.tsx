import { useMemo, useEffect, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { Environment } from '@react-three/drei';
import * as THREE from 'three';
import { createRandom } from '../utils/terrain';
import { MOON_DIRECTION, type SkyState } from '../utils/sky';

interface SkyProps {
  sky: SkyState;
  windDirection: number;
  windSpeed: number;
}

const DOME_RADIUS = 12000;

// A small repeating noise volume. Hardware trilinear filtering keeps the
// density continuous as the view ray moves through the layer.
function createCloudVolume() {
  const size = 64;
  const rand = createRandom(1851);
  const bytes = Uint8Array.from({ length: size ** 3 }, () => rand() * 256);
  const volume = new THREE.Data3DTexture(bytes, size, size, size);
  volume.format = THREE.RedFormat;
  volume.wrapS = volume.wrapT = volume.wrapR = THREE.RepeatWrapping;
  volume.magFilter = THREE.LinearFilter;
  volume.minFilter = THREE.LinearMipmapLinearFilter;
  volume.generateMipmaps = true;
  volume.needsUpdate = true;
  return volume;
}

const skyVertexShader = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const skyFragmentShader = /* glsl */ `
  uniform highp sampler3D uCloudVolume;
  uniform vec3 uZenith;
  uniform vec3 uHorizon;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform float uSunVisibility;
  uniform float uCloudCover;
  uniform vec3 uCloudLit;
  uniform vec3 uCloudShade;
  uniform vec2 uCloudOffset;
  uniform float uStars;
  uniform vec3 uMoonDir;
  uniform float uMoon;
  varying vec3 vDir;

  float hash(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float cloudNoise(vec3 p) {
    return texture(uCloudVolume, p / 64.0).r;
  }

  float cloudMass(vec3 p) {
    return 0.49 * cloudNoise(p) + 0.25 * cloudNoise(p.zxy * 2.13)
      + 0.14 * cloudNoise(p.yzx * 4.67) + 0.08 * cloudNoise(p * 10.1)
      + 0.04 * cloudNoise(p.zxy * 24.9);
  }

  // Integrate front to back between the cloud base and top. One sample
  // towards the light estimates the shadow cast by the adjacent column.
  vec4 cloudLayer(vec3 ray, float sun) {
    float h = max(0.0, ray.y);
    vec2 projected = ray.xz / sqrt(h * h + 0.003);
    vec4 result = vec4(0.0);
    float threshold = mix(0.82, 0.265, pow(uCloudCover, 0.58));
    vec3 lightStep = uSunDir * 0.46;
    for (int i = 0; i < 10; ++i) {
      float t = (float(i) + 0.5) * 0.1;
      vec3 p = vec3(projected.x, 1.0, projected.y) * (1.55 + 0.21 * t);
      p.xz += uCloudOffset;
      p.y = 5.2 + t * 0.92;
      float edge = threshold + 0.15 * pow(abs(t * 2.0 - 1.0), 3.0);
      float n = cloudMass(p) + 0.06 * (cloudNoise(p * 38.0) - 0.5);
      float density = smoothstep(edge - 0.045, edge + 0.12, n);
      if (density > 0.0) {
        float shade = 0.68 * cloudNoise(p + lightStep) + 0.32 * cloudNoise((p + lightStep).zxy * 2.13);
        float light = clamp(0.58 + 2.6 * (n - shade) + 0.34 * t - 0.51 * density, 0.0, 1.0);
        vec3 color = mix(uCloudShade, uCloudLit, light);
        color += uSunColor * pow(sun, 16.0) * (1.0 - density) * 0.62 * uSunVisibility;
        float alpha = (1.0 - result.a) * density * 0.61;
        result += vec4(color, 1.0) * alpha;
      }
    }
    return result * smoothstep(0.0, 0.105, h) * smoothstep(0.0, 0.09, uCloudCover);
  }

  void main() {
    vec3 dir = normalize(vDir);
    float h = dir.y;

    float elevation = clamp(h, 0.0, 1.0);
    vec3 col = mix(uHorizon, uZenith, 1.0 - exp(-3.65 * elevation));
    float sd = max(dot(dir, uSunDir), 0.0);
    float halo = pow(sd, 9.0) * 0.23 + pow(sd, 115.0) * 0.52 + pow(sd, 1600.0) * 0.75;
    col += uSunColor * halo * uSunVisibility * smoothstep(-0.02, 0.085, h);
    // Airglow above the town, and a soft, sub-degree disc in daylight.
    col += vec3(0.064, 0.028, 0.009) * uStars * pow(max(0.0, dot(dir, normalize(vec3(-0.7, 0.0, 0.72)))), 5.0) * exp(-12.0 * abs(h));
    float disc = 1.0 - smoothstep(0.0039, 0.0058, length(dir - uSunDir));
    col = mix(col, uSunColor * 3.0, disc * uSunVisibility);

    if (uMoon > 0.0 && h > 0.0) {
      float radius = length(dir - uMoonDir);
      vec3 moonlight = vec3(0.72, 0.84, 1.0) * uMoon;
      col += moonlight * (0.22 * exp(-12.0 * radius) + 0.72 * exp(-94.0 * radius));
      col += moonlight * 3.2 * (1.0 - smoothstep(0.0040, 0.0052, radius));
    }

    if (uStars > 0.0 && h > 0.0) {
      vec2 uv = vec2(atan(dir.z, dir.x) * 165.0, h * 165.0);
      vec2 cell = floor(uv);
      vec2 offset = 0.2 + 0.6 * vec2(hash(cell), hash(cell + 71.2));
      float star = pow(hash(cell + 17.0), 32.0) * exp(-90.0 * dot(fract(uv) - offset, fract(uv) - offset));
      col += vec3(star) * uStars * smoothstep(0.035, 0.25, h);
    }

    if (uCloudCover > 0.0 && h > 0.0) {
      // High, wind-sheared wisps above the lower layer.
      vec2 high = dir.xz / (h + 0.08) * vec2(1.35, 4.15) - uCloudOffset * 0.32;
      float veil = smoothstep(0.45, 0.78, cloudMass(vec3(high, 17.2)));
      col = mix(col, uCloudLit, veil * 0.24 * smoothstep(0.0, 0.3, uCloudCover) * smoothstep(0.0, 0.16, h));
      vec4 cloud = cloudLayer(dir, sd);
      col = col * (1.0 - cloud.a) + cloud.rgb;
    }

    // Sky keys are already display-referred, like the scene fog.
    gl_FragColor = vec4(col, 1.0);
    #include <colorspace_fragment>
  }
`;

/**
 * Procedural sky dome: day/twilight gradient, sun, drifting clouds and stars.
 * The same material is rendered into the environment map, so the water reflects the sky.
 */
export function Sky({ sky, windDirection, windSpeed }: SkyProps) {
  const domeRef = useRef<THREE.Mesh>(null);

  const material = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      uCloudVolume: { value: createCloudVolume() },
      uZenith: { value: new THREE.Color() },
      uHorizon: { value: new THREE.Color() },
      uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uSunColor: { value: new THREE.Color() },
      uSunVisibility: { value: 0 },
      uCloudCover: { value: 0 },
      uCloudLit: { value: new THREE.Color() },
      uCloudShade: { value: new THREE.Color() },
      uCloudOffset: { value: new THREE.Vector2() },
      uStars: { value: 0 },
      uMoonDir: { value: MOON_DIRECTION },
      uMoon: { value: 0 },
    },
    vertexShader: skyVertexShader,
    fragmentShader: skyFragmentShader,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
  }), []);

  useEffect(() => () => {
    material.uniforms.uCloudVolume.value.dispose();
    material.dispose();
  }, [material]);

  useEffect(() => {
    const u = material.uniforms;
    u.uZenith.value.copy(sky.zenithColor);
    u.uHorizon.value.copy(sky.horizonColor);
    u.uSunDir.value.copy(sky.sunDirection);
    u.uSunColor.value.copy(sky.sunColor);
    u.uSunVisibility.value = sky.sunVisibility;
    u.uCloudCover.value = sky.cloudCover;
    u.uCloudLit.value.copy(sky.cloudLitColor);
    u.uCloudShade.value.copy(sky.cloudShadeColor);
    u.uStars.value = sky.starVisibility;
    u.uMoon.value = sky.moonIntensity;
  }, [material, sky]);

  useFrame(({ camera }, delta) => {
    // Clouds drift downwind (wind direction is where it blows from)
    const dir = THREE.MathUtils.degToRad(windDirection);
    const drift = delta * (0.004 + windSpeed * 0.0006);
    material.uniforms.uCloudOffset.value.x += Math.cos(dir) * drift;
    material.uniforms.uCloudOffset.value.y += Math.sin(dir) * drift;
    domeRef.current?.position.copy(camera.position);
  });

  return (
    <>
      <mesh ref={domeRef} material={material} renderOrder={-1000} frustumCulled={false}>
        <sphereGeometry args={[DOME_RADIUS, 48, 24]} />
      </mesh>
      <Environment frames={Infinity} resolution={64} environmentIntensity={sky.environmentIntensity}>
        <mesh material={material}>
          <sphereGeometry args={[100, 32, 16]} />
        </mesh>
      </Environment>
    </>
  );
}
