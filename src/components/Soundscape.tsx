import { useEffect, useMemo, useRef, type MutableRefObject } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { WaveConfig } from '../config/waveConfig';
import {
  BREAKER_RATIO,
  CROSSING_BREAKER,
  sampleSwell,
  spreadSwell,
  swellHeight,
  swellSurface,
  type SwellSample,
  type SwellShape,
  type WaveField,
} from '../utils/waveField';
import { surveyedHeight, clamp, smoothstep } from '../utils/terrain';
import { SoundscapeEngine, attenuation, audioContext, type AmbientState } from '../utils/soundscape';

interface SoundscapeProps {
  config: WaveConfig;
  daylight: number;
  field: WaveField;
  swellClock: MutableRefObject<number>;
}

/**
 * Listens to the simulation: probes across the surf zone tell when and where a crest starts
 * to break, which the engine plays as a crash heard from the camera (panned, muffled and
 * delayed by distance), and how much whitewater there is, which sets the roar. Wind, sea,
 * gulls and crickets follow the weather, the time of day and where the camera is.
 * Renders nothing; WaveMesh mounts it while the sound is on.
 */

/** Probe lines run east-west, from the Atlantic in to the shore, this far apart along the coast */
const LANE_SPACING = 150;
const LANE_RANGE = 2100;
const PROBE_STEP = 10;
/** Deeper than this nothing breaks, even on the biggest days at the canyon peak */
const MAX_DEPTH = 45;
/** Crest height (0..1) at which a breaking crest is heard */
const CREST_TRIGGER = 0.92;

interface Probes {
  x: Float32Array;
  z: Float32Array;
  depth: Float32Array;
  phase: Float32Array;
  gain: Float32Array;
  crossing: Float32Array;
  lastCrest: Float32Array;
  /** Probe index range of each lane */
  lanes: { start: number; end: number }[];
}

function buildProbes(field: WaveField): Probes {
  const { grid } = field;
  const maxX = grid.minX + grid.cell * (grid.nx - 1);
  const maxZ = grid.minZ + grid.cell * (grid.nz - 1);
  const points: number[][] = [];
  const lanes: { start: number; end: number }[] = [];
  const sample: SwellSample = { gain: 0, shift: 0, crossing: 0, phase: 0 };
  for (let x = Math.max(grid.minX, -LANE_RANGE); x <= Math.min(maxX, LANE_RANGE); x += LANE_SPACING) {
    const start = points.length;
    // March in from the Atlantic to the first dry ground
    for (let z = Math.max(grid.minZ, -2000); z < maxZ; z += PROBE_STEP) {
      const depth = -surveyedHeight(x, z);
      if (depth <= 0) break;
      if (depth > MAX_DEPTH) continue;
      sampleSwell(field, x, z, sample);
      points.push([x, z, depth, sample.phase, sample.gain, sample.crossing]);
    }
    if (points.length > start) lanes.push({ start, end: points.length });
  }
  const column = (k: number) => Float32Array.from(points, (p) => p[k]);
  return {
    x: column(0),
    z: column(1),
    depth: column(2),
    phase: column(3),
    gain: column(4),
    crossing: column(5),
    lastCrest: new Float32Array(points.length).fill(1),
    lanes,
  };
}

// Sound on at a time: the AudioContext is suspended when the last one goes
let activeSoundscapes = 0;

export function Soundscape({ config, daylight, field, swellClock }: SoundscapeProps) {
  const engineRef = useRef<SoundscapeEngine | null>(null);
  const probes = useMemo(() => buildProbes(field), [field]);
  const lastFire = useMemo(() => new Float64Array(probes.lanes.length), [probes]);
  const scratch = useMemo(() => ({
    spread: { phase: 0, amplitude: 0 },
    shape: { y: 0, breaking: 0, crest: 0 } as SwellShape,
    toSource: new THREE.Vector3(),
    inverse: new THREE.Quaternion(),
    ambient: {
      roar: 0, roarPan: 0, roarDistance: 1000, sea: 0, whitecaps: 0,
      wind: 0, gust: 0, windPan: 0, gulls: 0, crickets: 0,
    } as AmbientState,
  }), []);

  useEffect(() => {
    let engine: SoundscapeEngine;
    try {
      const ctx = audioContext();
      if (ctx.state !== 'running') void ctx.resume();
      engine = new SoundscapeEngine(ctx);
    } catch {
      return; // No Web Audio
    }
    engineRef.current = engine;
    activeSoundscapes++;

    // Silent in a background tab (frames stop there anyway, so the crashes would too)
    const onVisibility = () => {
      const ctx = audioContext();
      if (document.hidden) void ctx.suspend();
      else void ctx.resume();
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      engine.dispose();
      engineRef.current = null;
      activeSoundscapes--;
      window.setTimeout(() => {
        if (activeSoundscapes === 0) void audioContext().suspend();
      }, 800);
    };
  }, []);

  useEffect(() => {
    engineRef.current?.setVolume(config.soundVolume);
  }, [config.soundVolume]);

  useFrame(({ camera, clock }, delta) => {
    const engine = engineRef.current;
    if (!engine) return;
    const dt = Math.min(delta, 0.1);
    const now = clock.elapsedTime;
    const { shape, toSource, inverse, ambient } = scratch;
    const cam = camera.position;
    inverse.copy(camera.quaternion).invert();

    // Left/right of the camera's view, -1..1
    const panTo = (x: number, y: number, z: number) => {
      toSource.set(x - cam.x, y - cam.y, z - cam.z).applyQuaternion(inverse);
      const across = Math.hypot(toSource.x, toSource.z);
      return across > 1e-3 ? clamp(toSource.x / across, -1, 1) : 0;
    };

    // Surf zone: crests starting to break, and the whitewater left behind them
    let roar = 0;
    let roarPan = 0;
    let roarDistance = 0;
    const wt = swellClock.current;
    const refractory = (0.5 * config.wavePeriod) / Math.max(config.timeScale, 0.1);
    const crashes = config.showCoast && config.animateWaves;
    if (config.showCoast) {
      probes.lanes.forEach((lane, l) => {
        let foam = 0;
        let fx = 0;
        let fz = 0;
        let crashHeight = 0;
        let crashAt = -1;
        for (let p = lane.start; p < lane.end; p++) {
          const depth = probes.depth[p];
          const { phase: theta, amplitude } = spreadSwell(field, probes.x[p], probes.z[p], probes.phase[p] - wt, scratch.spread);
          const unlimited = amplitude * swellHeight(config.waveHeight, probes.gain[p], config.canyonAmplification, theta);
          swellSurface(theta, unlimited, depth, probes.crossing[p], shape);
          const limit = BREAKER_RATIO * (1 + CROSSING_BREAKER * probes.crossing[p]) * depth;
          const height = Math.min(unlimited, limit);

          const white = shape.breaking * height;
          foam += white;
          fx += white * probes.x[p];
          fz += white * probes.z[p];

          // A crest reaching its top just as it starts to break: the lip comes down
          if (
            shape.crest >= CREST_TRIGGER && probes.lastCrest[p] < CREST_TRIGGER &&
            shape.breaking > 0.08 && shape.breaking < 0.85 && height > crashHeight
          ) {
            crashHeight = height;
            crashAt = p;
          }
          probes.lastCrest[p] = shape.crest;
        }

        if (crashes && crashAt >= 0 && crashHeight > 0.3 && now - lastFire[l] > refractory) {
          lastFire[l] = now;
          const x = probes.x[crashAt];
          const z = probes.z[crashAt];
          engine.crash({
            height: crashHeight,
            distance: Math.hypot(x - cam.x, cam.y, z - cam.z),
            pan: panTo(x, 0, z) * 0.85,
          });
        }

        if (foam > 0) {
          const cx = fx / foam;
          const cz = fz / foam;
          const distance = Math.hypot(cx - cam.x, cam.y, cz - cam.z);
          const heard = foam * PROBE_STEP * attenuation(distance);
          roar += heard;
          roarPan += heard * panTo(cx, 0, cz);
          roarDistance += heard * distance;
        }
      });
    }
    ambient.roar = 1 - Math.exp(-roar / 60);
    ambient.roarPan = roar > 0 ? roarPan / roar : 0;
    ambient.roarDistance = roar > 0 ? roarDistance / roar : 1000;

    // Open sea under the camera, fainter the higher it flies
    const height = Math.max(0, cam.y - 2);
    const near = clamp(attenuation(height) * 1.6, 0, 1);
    const wind = config.windSpeed;
    ambient.sea = clamp(config.waveHeight / 5, 0.1, 1) * near;
    ambient.whitecaps = clamp((wind - 5) / 12, 0, 1) * (0.4 + 0.6 * config.foamIntensity) * near;

    // Wind: gusts wander faster as it blows harder; up high it is stronger
    const pace = 0.5 + wind / 20;
    const gust = 0.5 + 0.5 * (0.5 * Math.sin(now * 0.31 * pace) + 0.3 * Math.sin(now * 0.73 * pace + 1.3) + 0.2 * Math.sin(now * 1.9 * pace + 2.1));
    ambient.wind = clamp(Math.pow(wind / 22, 1.2) * (0.8 + 0.4 * Math.min(1, cam.y / 400)), 0, 1);
    ambient.gust = gust;
    // Compass bearing the wind comes from, in the world frame (+X north, +Z east)
    const bearing = (config.windDirection * Math.PI) / 180;
    ambient.windPan = panTo(cam.x + Math.cos(bearing) * 100, cam.y, cam.z + Math.sin(bearing) * 100);

    // Gulls by day over the coast, grounded by gales and grey skies
    const overLand = config.showCoast && surveyedHeight(cam.x, cam.z) > 0;
    ambient.gulls = 8 * smoothstep(0.25, 0.6, daylight) * (1 - clamp((wind - 8) / 10, 0, 1))
      * (1 - 0.4 * config.cloudCover) * (config.showCoast ? 1 : 0.3) * (cam.y < 600 ? 1 : 0.3);

    // Crickets on calm summer nights (May to October), loudest with the camera over land
    const month = new Date().getMonth();
    const summer = month >= 4 && month <= 9;
    ambient.crickets = summer && config.showCoast
      ? (1 - smoothstep(0, 0.15, daylight)) * clamp(1 - wind / 7, 0, 1) * (overLand ? 1 : 0.35)
      : 0;

    engine.update(ambient, dt);
  });

  return null;
}
