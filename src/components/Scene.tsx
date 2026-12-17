import { Canvas } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import { WaveMesh } from './WaveMesh';
import { Coast } from './Coast';
import { Sky } from './Sky';
import { CameraRig } from './CameraRig';
import { DroneCamera } from './DroneCamera';
import { cameraViews, type WaveConfig, type CameraView } from '../config/waveConfig';
import { MOON_DIRECTION, type SkyState } from '../utils/sky';
import type { BreakSpot, WaveField } from '../utils/waveField';

interface SceneProps {
  config: WaveConfig;
  sky: SkyState;
  view: { name: CameraView };
  field: WaveField;
  bigMama: BreakSpot | null;
}

export function Scene({ config, sky, view, field, bigMama }: SceneProps) {
  const sunPosition = sky.sunDirection.clone().multiplyScalar(3000);

  return (
    <Canvas
      shadows
      camera={{ position: [...cameraViews.shore.position], fov: 31, near: 1, far: 30000 }}
      gl={{ antialias: true, alpha: false }}
      onCreated={({ gl }) => { gl.localClippingEnabled = true; }}
    >
      {/* Sky dome (also the environment reflected by the water) */}
      <color attach="background" args={[sky.horizonColor]} />
      <Sky sky={sky} windDirection={config.windDirection} windSpeed={config.windSpeed} />

      {/* Lighting: sun, moon and sky light, all driven by time of day and clouds */}
      <hemisphereLight color={sky.skyLightColor} groundColor={sky.groundLightColor} intensity={sky.skyLightIntensity} />
      {/* The coast is static. Refresh its shadow map when the light changes. */}
      <directionalLight
        position={sunPosition} intensity={sky.sunIntensity} color={sky.sunColor}
        castShadow={config.showCoast && sky.sunIntensity > 0}
        shadow-autoUpdate={false} onUpdate={(light) => { light.shadow.needsUpdate = true; }}
        shadow-mapSize={[2048, 2048]} shadow-bias={-0.00006} shadow-normalBias={0.85}
        shadow-camera-left={-1350} shadow-camera-right={1350}
        shadow-camera-bottom={-1350} shadow-camera-top={1350}
        shadow-camera-near={100} shadow-camera-far={6000}
      />
      <directionalLight position={MOON_DIRECTION} intensity={sky.moonIntensity} color="#9db0d8" />

      {/* Wave mesh */}
      <WaveMesh config={config} sky={sky} field={field} bigMama={bigMama} />

      {/* Praia do Norte, Sítio cliffs, fort and lighthouse */}
      {config.showCoast && <Coast config={config} night={sky.isNight} />}

      {/* Camera controls */}
      <OrbitControls
        makeDefault
        enableDamping
        dampingFactor={0.05}
        minDistance={30}
        maxDistance={config.showCoast ? 3500 : 250}
        maxPolarAngle={Math.PI / 2.1}
        target={[...cameraViews.shore.target]}
      />

      <CameraRig view={view} paused={config.droneFlight} />
      <DroneCamera active={config.droneFlight} showCoast={config.showCoast} />

      {/* Atmospheric fog */}
      <fog attach="fog" args={!config.showCoast && config.wireframe ? [sky.horizonColor, 150, 400] : [sky.horizonColor, -380, 6250 - 2100 * sky.cloudCover]} />
    </Canvas>
  );
}
