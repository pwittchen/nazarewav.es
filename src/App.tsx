import { useState, useEffect, useMemo, useRef } from 'react';
import { Scene } from './components/Scene';
import { ControlPanel } from './components/ControlPanel';
import { ForecastPanel } from './components/ForecastPanel';
import { ScenarioBadge, SCENARIO_FIELDS, type Scenario } from './components/ScenarioBadge';
import { useWaveField } from './components/useWaveField';
import { defaultWaveConfig, viewForConditions, wavePresets } from './config/waveConfig';
import type { WaveConfig, CameraView } from './config/waveConfig';
import {
  fetchForecastData,
  findNearestForecast,
  applyForecastToConfig,
  type ForecastEntry,
} from './utils/forecast';
import { bigMamaSpot, biggestWave } from './utils/waveField';
import { computeSky, nazareLocalHour } from './utils/sky';
import './App.css';

const SITE_URL = 'https://nazarewav.es';

// Embedded via the iframe snippet (or framed in any other way)
const isEmbedded = (() => {
  if (new URLSearchParams(window.location.search).has('embed')) return true;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
})();

function App() {
  const [config, setConfig] = useState<WaveConfig>(defaultWaveConfig);
  // A new object each time, so that picking the same view again still flies back to it
  const [view, setView] = useState<{ name: CameraView }>({ name: 'shore' });
  const [scenario, setScenario] = useState<Scenario>({ kind: 'live' });
  const [forecastEntries, setForecastEntries] = useState<ForecastEntry[]>([]);

  // The swell solved over the seabed, shared by the scene and the Big Mama readout
  const field = useWaveField(config.waveDirection, config.wavePeriod);
  const bigMama = useMemo(
    () => bigMamaSpot(field, config.waveHeight, config.canyonAmplification),
    [field, config.waveHeight, config.canyonAmplification]
  );
  const bigMamaHeight = bigMama ? biggestWave(config.waveHeight, bigMama, config.canyonAmplification) : null;
  const [isMobile, setIsMobile] = useState(() => window.innerWidth < 640);
  // On mobile and in embeds the panels start closed and only one can be open at a time
  const panelsControlled = isMobile || isEmbedded;
  const [controlPanelOpen, setControlPanelOpen] = useState(false);
  const [forecastPanelOpen, setForecastPanelOpen] = useState(false);

  useEffect(() => {
    const handleResize = () => setIsMobile(window.innerWidth < 640);
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const sky = useMemo(
    () => computeSky(config.timeOfDay, config.cloudCover),
    [config.timeOfDay, config.cloudCover]
  );
  const theme = sky.isNight ? 'dark' : 'light';

  // UI theme follows the time of day (CSS variable switching)
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  // In live mode the sky tracks the current time in Nazaré
  useEffect(() => {
    if (!config.liveSky) return;
    const tick = () => setConfig(current => ({ ...current, timeOfDay: nazareLocalHour() }));
    tick();
    const interval = window.setInterval(tick, 60_000);
    return () => window.clearInterval(interval);
  }, [config.liveSky]);

  // On startup, fetch forecast and apply the nearest entry to current time
  useEffect(() => {
    fetchForecastData().then(result => {
      setForecastEntries(result.entries);
      const nearest = findNearestForecast(result.entries);
      if (nearest) {
        setConfig(current => applyForecastToConfig(current, nearest));
        setScenario({ kind: 'live', entry: nearest });
      }
    });
  }, []);

  // Fly to the viewpoint that suits the new conditions, unless the camera was sent there already
  const lastView = useRef<CameraView>('shore');
  const requestView = (name: CameraView, force = false) => {
    if (!force && name === lastView.current) return;
    lastView.current = name;
    setView({ name });
  };

  // A forecast hour picked in the panel (or "now"): applied to the scene, sky included
  const applyForecast = (entry: ForecastEntry, live: boolean) => {
    const next = {
      ...applyForecastToConfig(config, entry),
      ...(live ? { liveSky: true, timeOfDay: nazareLocalHour() } : { liveSky: false, timeOfDay: entry.hour }),
    };
    setConfig(next);
    setScenario(live ? { kind: 'live', entry } : { kind: 'forecast', entry });
    requestView(viewForConditions(next));
    // On a phone the panel covers the scene: close it so the change is seen
    if (isMobile) setForecastPanelOpen(false);
  };

  const backToNow = () => {
    const nearest = findNearestForecast(forecastEntries);
    if (nearest) {
      applyForecast(nearest, true);
    } else {
      setConfig(current => ({ ...current, liveSky: true }));
      setScenario({ kind: 'live' });
    }
  };

  // Changes made in the control panel: touching the swell or wind makes the scene custom
  const handleControlChange = (next: WaveConfig) => {
    if (SCENARIO_FIELDS.some(key => next[key] !== config[key]) && scenario.kind !== 'custom') {
      setScenario({ kind: 'custom' });
    }
    setConfig(next);
  };

  const presetNames: Record<keyof typeof wavePresets, string> = {
    calm: 'Calm',
    moderate: 'Moderate',
    big: 'Big',
    extreme: 'Extreme',
    bigMama: 'Big Mama',
  };

  const handleControlPanelOpenChange = (open: boolean) => {
    setControlPanelOpen(open);
    if (open) setForecastPanelOpen(false);
  };

  const handleForecastPanelOpenChange = (open: boolean) => {
    setForecastPanelOpen(open);
    if (open) setControlPanelOpen(false);
  };

  return (
    <div className="app">
      <header className="app-header">
        <h1>Nazaré Waves</h1>
        <span className="subtitle">Wave Simulator</span>
      </header>

      <main className="app-main">
        <Scene config={config} sky={sky} view={view} field={field} bigMama={bigMama} />
        <ScenarioBadge
          scenario={scenario}
          config={config}
          bigMamaHeight={bigMamaHeight}
          onBackToNow={backToNow}
        />
        <ForecastPanel
          scenario={scenario}
          bigMamaHeight={bigMamaHeight}
          onApply={applyForecast}
          {...(panelsControlled ? { isOpen: forecastPanelOpen, onOpenChange: handleForecastPanelOpenChange } : {})}
        />
        {!(isMobile && forecastPanelOpen) && (
          <ControlPanel
            config={config}
            sky={sky}
            onChange={handleControlChange}
            onViewChange={(name) => requestView(name, true)}
            onPreset={(name) => setScenario({ kind: 'custom', preset: presetNames[name] })}
            {...(panelsControlled ? { isOpen: controlPanelOpen, onOpenChange: handleControlPanelOpenChange } : {})}
          />
        )}
      </main>

      <span className="data-credit">
        Map data ©{' '}
        <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>
        {' '}contributors · Seabed:{' '}
        <a href="https://emodnet.ec.europa.eu/en/bathymetry" target="_blank" rel="noopener noreferrer">EMODnet</a>
      </span>

      {isEmbedded ? (
        <a
          href={SITE_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="source-link site-link"
        >
          <span>Open full simulator at <strong>nazarewav.es</strong></span>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M7 17L17 7M8 7h9v9"/>
          </svg>
        </a>
      ) : (
        <a
          href="https://github.com/pwittchen/nazare-waves"
          target="_blank"
          rel="noopener noreferrer"
          className="source-link"
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
            <path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0024 12c0-6.63-5.37-12-12-12z" />
          </svg>
          <span>Source</span>
        </a>
      )}
    </div>
  );
}

export default App;
