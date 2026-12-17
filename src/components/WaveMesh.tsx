import { useRef, useMemo, useEffect, useLayoutEffect } from 'react';
import { useFrame } from '@react-three/fiber';
import { isBigMamaDay, type WaveConfig } from '../config/waveConfig';
import { PEAK, SET_WRAP, swellClockStart, type BreakSpot, type WaveField } from '../utils/waveField';
import { Surfers } from './Surfers';
import { Soundscape } from './Soundscape';
import { surfability } from '../utils/surf';
import { FarOcean } from './FarOcean';
import { createSeaDetail } from '../utils/waterShader';
import { wireframeColor, type SkyState } from '../utils/sky';

interface WaveMeshProps {
  config: WaveConfig;
  sky: SkyState;
  /** The swell solved over the seabed (App solves it, see useWaveField) */
  field: WaveField;
  /** Where the Big Mama breaks for the current sea, see bigMamaSpot() */
  bigMama: BreakSpot | null;
}

export function WaveMesh({ config, sky, field, bigMama }: WaveMeshProps) {
  const { daylight } = sky;
  const timeRef = useRef(0);
  const detail = useMemo(createSeaDetail, []);
  useEffect(() => () => detail.dispose(), [detail]);
  // The sets are timed on the outer peak, or on big days on the Big Mama in front of the
  // lighthouse, so that the biggest set of the cycle reaches it within a set (~3-4 min).
  // Read when a field is solved only: changing the height alone does not restart the sets.
  const anchor = useRef(PEAK);
  anchor.current = isBigMamaDay(config) && bigMama ? bigMama : PEAK;
  // Phase of the swell, omega * t, accumulated so that it stays smooth when the period changes
  const swellClock = useRef(swellClockStart(field, anchor.current));
  useLayoutEffect(() => { swellClock.current = swellClockStart(field, anchor.current); }, [field]);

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
