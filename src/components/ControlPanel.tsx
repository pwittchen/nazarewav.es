import { useRef, useState } from 'react';
import type { WaveConfig } from '../config/waveConfig';
import { configLimits, wavePresets, presetViews, type CameraView } from '../config/waveConfig';
import { surfability } from '../utils/surf';
import { unlockAudio } from '../utils/soundscape';
import { dayPhaseLabels, nazareLocalHour, weatherLabel, type SkyState } from '../utils/sky';

interface ControlPanelProps {
  config: WaveConfig;
  sky: SkyState;
  onChange: (config: WaveConfig) => void;
  /** Asks the scene to fly to the viewpoint that suits a preset */
  onViewChange?: (view: CameraView) => void;
  /** Tells which preset was picked (the scene then shows its conditions) */
  onPreset?: (preset: keyof typeof wavePresets) => void;
  isOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
}

interface SliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  format?: (value: number) => string;
  onChange: (value: number) => void;
}

function Slider({ label, value, min, max, step, unit = '', format, onChange }: SliderProps) {
  return (
    <div className="slider-group">
      <div className="slider-header">
        <label>{label}</label>
        <span className="slider-value">
          {format ? format(value) : `${value.toFixed(step < 1 ? 1 : 0)}${unit}`}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
      />
    </div>
  );
}

interface ToggleProps {
  label: string;
  checked: boolean;
  disabled?: boolean;
  title?: string;
  onChange: (checked: boolean) => void;
}

function Toggle({ label, checked, disabled = false, title, onChange }: ToggleProps) {
  return (
    <div className={`toggle-group ${disabled ? 'disabled' : ''}`} title={title}>
      <label>{label}</label>
      <button
        className={`toggle-switch ${checked && !disabled ? 'active' : ''}`}
        onClick={() => onChange(!checked)}
        role="switch"
        aria-checked={checked && !disabled}
        disabled={disabled}
      >
        <span className="toggle-thumb" />
      </button>
    </div>
  );
}

interface ColorPickerProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
}

function ColorPicker({ label, value, onChange }: ColorPickerProps) {
  return (
    <div className="color-picker-group">
      <label>{label}</label>
      <div className="color-picker-input">
        <input
          type="color"
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
        <span className="color-value">{value}</span>
      </div>
    </div>
  );
}

function formatTime(hours: number): string {
  const total = Math.round(hours * 60) % (24 * 60);
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function embedSnippet(): string {
  const src = `${window.location.origin}${window.location.pathname}?embed`;
  return `<iframe src="${src}" title="Nazaré Waves Simulator" width="100%" height="600" style="border:0;border-radius:8px" allow="fullscreen" loading="lazy"></iframe>`;
}

function EmbedSnippet() {
  const [snippet] = useState(embedSnippet);
  const [copied, setCopied] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(snippet);
    } catch {
      // Clipboard API unavailable (e.g. insecure context): fall back to selection
      textareaRef.current?.select();
      document.execCommand('copy');
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="embed-snippet">
      <span className="info-text">Put the simulator on your page with this iframe:</span>
      <textarea
        ref={textareaRef}
        className="embed-code"
        value={snippet}
        readOnly
        rows={4}
        onFocus={(e) => e.target.select()}
      />
      <button className="embed-copy" onClick={copy}>
        {copied ? 'Copied!' : 'Copy snippet'}
      </button>
    </div>
  );
}

type SectionKey = 'waves' | 'wind' | 'canyon' | 'sky' | 'visual' | 'embed';

export function ControlPanel({ config, sky, onChange, onViewChange, onPreset, isOpen: controlledIsOpen, onOpenChange }: ControlPanelProps) {
  const [internalIsOpen, setInternalIsOpen] = useState(false);

  const isOpen = controlledIsOpen !== undefined ? controlledIsOpen : internalIsOpen;
  const setIsOpen = (open: boolean) => {
    if (onOpenChange) {
      onOpenChange(open);
    } else {
      setInternalIsOpen(open);
    }
  };

  const [expandedSections, setExpandedSections] = useState<Record<SectionKey, boolean>>({
    waves: true,
    wind: false,
    canyon: false,
    sky: false,
    visual: true,
    embed: false,
  });

  const updateConfig = <K extends keyof WaveConfig>(key: K, value: WaveConfig[K]) => {
    onChange({ ...config, [key]: value });
  };

  const toggleSection = (section: SectionKey) => {
    setExpandedSections((prev) => ({ ...prev, [section]: !prev[section] }));
  };

  const applyPreset = (presetName: keyof typeof wavePresets) => {
    onChange({
      ...wavePresets[presetName],
      wireframe: config.wireframe,
      animateWaves: config.animateWaves,
      waveColor: config.waveColor,
      showCoast: config.showCoast,
      droneFlight: config.droneFlight,
      surfers: config.surfers,
      sound: config.sound,
      soundVolume: config.soundVolume,
      timeOfDay: config.timeOfDay,
      cloudCover: config.cloudCover,
      liveSky: config.liveSky,
    });
    onPreset?.(presetName);
    onViewChange?.(presetViews[presetName]);
  };

  const surf = surfability(config);

  if (!isOpen) {
    return (
      <button
        className="panel-toggle collapsed"
        onClick={() => setIsOpen(true)}
        aria-label="Open controls"
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/>
          <circle cx="12" cy="12" r="3"/>
        </svg>
      </button>
    );
  }

  return (
    <div className="control-panel">
      <div className="panel-header">
        <h2>Wave Parameters</h2>
        <button
          className="panel-toggle"
          onClick={() => setIsOpen(false)}
          aria-label="Close controls"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M18 6L6 18M6 6l12 12"/>
          </svg>
        </button>
      </div>

      <div className="presets">
        <span className="preset-label">Presets:</span>
        <div className="preset-buttons">
          <button onClick={() => applyPreset('calm')}>Calm</button>
          <button onClick={() => applyPreset('moderate')}>Moderate</button>
          <button onClick={() => applyPreset('big')}>Big</button>
          <button onClick={() => applyPreset('extreme')}>Extreme</button>
          <button onClick={() => applyPreset('bigMama')} title="The ~30 m giant that breaks in front of the lighthouse">Big Mama</button>
        </div>
      </div>

      <div className="sections">
        {/* Wave Parameters Section */}
        <div className="section">
          <button className="section-header" onClick={() => toggleSection('waves')}>
            <span>Primary Waves</span>
            <svg
              className={`chevron ${expandedSections.waves ? 'expanded' : ''}`}
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <path d="M6 9l6 6 6-6"/>
            </svg>
          </button>
          {expandedSections.waves && (
            <div className="section-content">
              <Slider
                label="Wave Height"
                value={config.waveHeight}
                {...configLimits.waveHeight}
                unit="m"
                onChange={(v) => updateConfig('waveHeight', v)}
              />
              <Slider
                label="Wave Period"
                value={config.wavePeriod}
                {...configLimits.wavePeriod}
                unit="s"
                onChange={(v) => updateConfig('wavePeriod', v)}
              />
              <Slider
                label="Swell From (compass)"
                value={config.waveDirection}
                {...configLimits.waveDirection}
                unit="°"
                onChange={(v) => updateConfig('waveDirection', v)}
              />
              <Slider
                label="Animation Speed"
                value={config.timeScale}
                {...configLimits.timeScale}
                onChange={(v) => updateConfig('timeScale', v)}
              />

              <div className="subsection">
                <span className="subsection-title">Secondary Swell</span>
                <Slider
                  label="Height"
                  value={config.secondaryWaveHeight}
                  {...configLimits.secondaryWaveHeight}
                  unit="m"
                  onChange={(v) => updateConfig('secondaryWaveHeight', v)}
                />
                <Slider
                  label="Period"
                  value={config.secondaryWavePeriod}
                  {...configLimits.secondaryWavePeriod}
                  unit="s"
                  onChange={(v) => updateConfig('secondaryWavePeriod', v)}
                />
                <Slider
                  label="From (compass)"
                  value={config.secondaryWaveDirection}
                  {...configLimits.secondaryWaveDirection}
                  unit="°"
                  onChange={(v) => updateConfig('secondaryWaveDirection', v)}
                />
              </div>
            </div>
          )}
        </div>

        {/* Wind Parameters Section */}
        <div className="section">
          <button className="section-header" onClick={() => toggleSection('wind')}>
            <span>Wind</span>
            <svg
              className={`chevron ${expandedSections.wind ? 'expanded' : ''}`}
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <path d="M6 9l6 6 6-6"/>
            </svg>
          </button>
          {expandedSections.wind && (
            <div className="section-content">
              <Slider
                label="Wind Speed"
                value={config.windSpeed}
                {...configLimits.windSpeed}
                unit=" m/s"
                onChange={(v) => updateConfig('windSpeed', v)}
              />
              <Slider
                label="Wind Direction"
                value={config.windDirection}
                {...configLimits.windDirection}
                unit="°"
                onChange={(v) => updateConfig('windDirection', v)}
              />
              <Slider
                label="Chop Intensity"
                value={config.windChopIntensity}
                {...configLimits.windChopIntensity}
                onChange={(v) => updateConfig('windChopIntensity', v)}
              />
            </div>
          )}
        </div>

        {/* Canyon Effect Section */}
        <div className="section">
          <button className="section-header" onClick={() => toggleSection('canyon')}>
            <span>Canyon Effect</span>
            <svg
              className={`chevron ${expandedSections.canyon ? 'expanded' : ''}`}
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <path d="M6 9l6 6 6-6"/>
            </svg>
          </button>
          {expandedSections.canyon && (
            <div className="section-content">
              <Slider
                label="Refraction & Reflection"
                value={config.canyonAmplification}
                {...configLimits.canyonAmplification}
                unit="x"
                onChange={(v) => updateConfig('canyonAmplification', v)}
              />
            </div>
          )}
        </div>

        {/* Sky & Weather Section */}
        <div className="section">
          <button className="section-header" onClick={() => toggleSection('sky')}>
            <span>Sky &amp; Weather</span>
            <svg
              className={`chevron ${expandedSections.sky ? 'expanded' : ''}`}
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <path d="M6 9l6 6 6-6"/>
            </svg>
          </button>
          {expandedSections.sky && (
            <div className="section-content">
              <Toggle
                label="Live Nazaré Time"
                checked={config.liveSky}
                onChange={(v) => onChange({ ...config, liveSky: v, ...(v ? { timeOfDay: nazareLocalHour() } : {}) })}
              />
              <Slider
                label="Time of Day"
                value={config.timeOfDay}
                {...configLimits.timeOfDay}
                format={formatTime}
                onChange={(v) => onChange({ ...config, timeOfDay: v, liveSky: false })}
              />
              <Slider
                label="Cloud Cover"
                value={config.cloudCover}
                {...configLimits.cloudCover}
                format={(v) => `${Math.round(v * 100)}%`}
                onChange={(v) => updateConfig('cloudCover', v)}
              />
              <span className="info-text">
                {dayPhaseLabels[sky.phase]} · {weatherLabel(config.cloudCover)} · sun {Math.round(sky.sunElevation)}°
              </span>
            </div>
          )}
        </div>

        {/* Visual Parameters Section */}
        <div className="section">
          <button className="section-header" onClick={() => toggleSection('visual')}>
            <span>Display</span>
            <svg
              className={`chevron ${expandedSections.visual ? 'expanded' : ''}`}
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <path d="M6 9l6 6 6-6"/>
            </svg>
          </button>
          {expandedSections.visual && (
            <div className="section-content">
              <Toggle
                label="Animate Waves"
                checked={config.animateWaves}
                onChange={(v) => updateConfig('animateWaves', v)}
              />
              <Toggle
                label="Nazaré Coast"
                checked={config.showCoast}
                onChange={(v) => updateConfig('showCoast', v)}
              />
              <Toggle
                label="Drone Flight"
                checked={config.droneFlight}
                onChange={(v) => updateConfig('droneFlight', v)}
              />
              <Toggle
                label="Surfers"
                checked={config.surfers}
                disabled={!surf.surfable}
                title={surf.reason}
                onChange={(v) => updateConfig('surfers', v)}
              />
              {(config.surfers || !surf.surfable) && (
                <span className="info-text">{surf.surfable ? surf.reason : `Not surfable: ${surf.reason}`}</span>
              )}
              <Toggle
                label="Sound"
                checked={config.sound}
                title="Surf, wind and gulls, following the waves, weather and time of day"
                onChange={(v) => {
                  // Inside the click, so that browsers let the audio start
                  if (v) unlockAudio();
                  updateConfig('sound', v);
                }}
              />
              {config.sound && (
                <Slider
                  label="Volume"
                  value={config.soundVolume}
                  {...configLimits.soundVolume}
                  format={(v) => `${Math.round(v * 100)}%`}
                  onChange={(v) => updateConfig('soundVolume', v)}
                />
              )}
              <Toggle
                label="Wireframe Grid"
                checked={config.wireframe}
                onChange={(v) => updateConfig('wireframe', v)}
              />
              {config.wireframe && (
                <ColorPicker
                  label="Grid Color"
                  value={config.waveColor}
                  onChange={(v) => updateConfig('waveColor', v)}
                />
              )}
              <Slider
                label="Foam Threshold"
                value={config.foamThreshold}
                {...configLimits.foamThreshold}
                onChange={(v) => updateConfig('foamThreshold', v)}
              />
              <Slider
                label="Foam Intensity"
                value={config.foamIntensity}
                {...configLimits.foamIntensity}
                onChange={(v) => updateConfig('foamIntensity', v)}
              />
              <Slider
                label="Water Clarity"
                value={config.waterClarity}
                {...configLimits.waterClarity}
                onChange={(v) => updateConfig('waterClarity', v)}
              />
            </div>
          )}
        </div>

        {/* Embed Section */}
        <div className="section">
          <button className="section-header" onClick={() => toggleSection('embed')}>
            <span>Embed</span>
            <svg
              className={`chevron ${expandedSections.embed ? 'expanded' : ''}`}
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <path d="M6 9l6 6 6-6"/>
            </svg>
          </button>
          {expandedSections.embed && (
            <div className="section-content">
              <EmbedSnippet />
            </div>
          )}
        </div>
      </div>

      <div className="panel-footer">
        <span className="info-text">
          Waves are refracted and reflected over the real Nazaré seabed
        </span>
      </div>
    </div>
  );
}
