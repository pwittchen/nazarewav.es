import { useRef, useMemo, useEffect, useLayoutEffect } from 'react';
import { useFrame } from '@react-three/fiber';
import type { WaveConfig } from '../config/waveConfig';
import { SET_WRAP, swellClockStart } from '../utils/waveField';
import { Surfers } from './Surfers';
import { Soundscape } from './Soundscape';
import { surfability } from '../utils/surf';
import { useWaveField } from './useWaveField';
import { FarOcean } from './FarOcean';
import { createSeaDetail } from '../utils/waterShader';
import { wireframeColor, type SkyState } from '../utils/sky';

interface WaveMeshProps {
  config: WaveConfig;
  sky: SkyState;
}

export function WaveMesh({ config, sky }: WaveMeshProps) {
  const { daylight } = sky;
  const timeRef = useRef(0);
  const detail = useMemo(createSeaDetail, []);
  useEffect(() => () => detail.dispose(), [detail]);
  const field = useWaveField(config.waveDirection, config.wavePeriod);
  // Phase of the swell, omega * t, accumulated so that it stays smooth when the period changes
  const swellClock = useRef(swellClockStart(field));
  useLayoutEffect(() => { swellClock.current = swellClockStart(field); }, [field]);

  useFrame((_, delta) => {
    if (config.animateWaves) {
      const dt = Math.min(delta, 0.1) * config.timeScale;
      timeRef.current += dt;
      // Wrapped at a whole cycle of sets so that the set envelope stays continuous
      swellClock.current = (swellClock.current + field.omega * dt) % SET_WRAP;
    }
  }, -2); // Advance before the surface, riders and sound probes read the clocks.

  const gridColor = useMemo(() => wireframeColor(config.waveColor, daylight), [config.waveColor, daylight]);
  const surf = surfability(config);

  return (
    <>
      <FarOcean config={config} detail={detail} sky={sky} gridColor={gridColor} timeRef={timeRef} swellClock={swellClock} field={field} />
      {config.surfers && surf.surfable && (
        <Surfers config={config} detail={detail} style={surf.style} field={field} timeRef={timeRef} swellClock={swellClock} />
      )}
      {config.sound && <Soundscape config={config} daylight={daylight} field={field} swellClock={swellClock} />}
    </>
  );
}
