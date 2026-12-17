import { useEffect, useState } from 'react';
import type { WaveConfig } from '../config/waveConfig';
import type { ForecastEntry } from '../utils/forecast';

/** What the scene is showing: the conditions now, a picked forecast hour, or the user's own settings */
export type Scenario =
  | { kind: 'live'; entry?: ForecastEntry }
  | { kind: 'forecast'; entry: ForecastEntry }
  | { kind: 'custom'; preset?: string };

/** The swell and wind fields a forecast sets: changing any of them by hand makes the scene custom */
export const SCENARIO_FIELDS = ['waveHeight', 'wavePeriod', 'waveDirection', 'windSpeed', 'windDirection'] as const;

export function compass(degrees: number) {
  const directions = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return directions[Math.round((((degrees % 360) + 360) % 360) / 45) % 8];
}

export function forecastTimeLabel(entry: ForecastEntry) {
  return `${entry.dayName} ${entry.hour.toString().padStart(2, '0')}:00`;
}

const fmt = (v: number) => (Math.round(v * 10) / 10).toString();

interface ScenarioBadgeProps {
  scenario: Scenario;
  config: WaveConfig;
  /** Crest-to-trough height of the biggest set wave at the Big Mama, null when none breaks there */
  bigMamaHeight: number | null;
  onBackToNow: () => void;
}

/** Always-visible chip telling which conditions the 3D scene is showing */
export function ScenarioBadge({ scenario, config, bigMamaHeight, onBackToNow }: ScenarioBadgeProps) {
  // Pulse briefly whenever the scene switches to other conditions
  const key = scenario.kind === 'custom' ? `custom:${scenario.preset ?? ''}` : `${scenario.kind}:${scenario.entry?.datetime ?? ''}`;
  const [pulse, setPulse] = useState(false);
  useEffect(() => {
    setPulse(true);
    const timer = window.setTimeout(() => setPulse(false), 1200);
    return () => window.clearTimeout(timer);
  }, [key]);

  const swell = `${fmt(config.waveHeight)} m ${Math.round(config.wavePeriod)} s ${compass(config.waveDirection)}`;
  const label =
    scenario.kind === 'live' ? 'Live' : scenario.kind === 'forecast' ? 'Forecast' : 'Custom';
  const when =
    scenario.kind === 'live'
      ? 'now'
      : scenario.kind === 'forecast'
        ? forecastTimeLabel(scenario.entry)
        : scenario.preset ?? 'own settings';
  const bigMama =
    bigMamaHeight !== null
      ? `Biggest set wave at the lighthouse ≈ ${Math.round(bigMamaHeight)} m (crest to trough; offshore Hs ${fmt(config.waveHeight)} m)`
      : 'No wave big enough to break in front of the lighthouse';

  return (
    <div className={`scenario-badge scenario-${scenario.kind}${pulse ? ' pulse' : ''}`} role="status" title={bigMama}>
      <span className="scenario-dot" aria-hidden="true" />
      <span className="scenario-kind">{label}</span>
      <span className="scenario-when">{when}</span>
      <span className="scenario-swell">{swell}</span>
      {bigMamaHeight !== null && (
        <span className="scenario-bigmama">Lighthouse ≈ {Math.round(bigMamaHeight)} m</span>
      )}
      {scenario.kind !== 'live' && (
        <button className="scenario-now" onClick={onBackToNow}>
          Back to now
        </button>
      )}
    </div>
  );
}
