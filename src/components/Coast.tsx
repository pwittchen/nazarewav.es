import { useMemo, useEffect } from 'react';
import * as THREE from 'three';
import type { WaveConfig } from '../config/waveConfig';
import {
  TERRAIN_BOUNDS,
  FORT_POSITION,
  fbm,
  SANCTUARY,
  ERMIDA,
  SURFACE,
  terrainHeight,
  surfaceAt,
  createRandom,
} from '../utils/terrain';
import { regionGrid } from '../utils/geodata';
import { createTerrainMaterial } from '../utils/terrainMaterial';
import { createInstancedMesh, disposeObject, type InstanceSpec } from '../utils/instancing';
import { Lighthouse } from './Lighthouse';
import { Town } from './Town';
import { Funicular } from './Funicular';

interface CoastProps {
  config: WaveConfig;
  night: boolean;
}

const TERRAIN_SPACING = 5; // Meters between terrain vertices, half the baked grid (heights are sampled bicubic)
const OUTER_STEP = 1;      // Outer hills use every cell of the 30 m regional grid

function createTerrainGeometry() {
  const { minX, maxX, minZ, maxZ } = TERRAIN_BOUNDS;
  // Keep the 5 m grid inland, with extra rows through the narrow crags.
  function axis(min: number, max: number, start: number, end: number) {
    const values: number[] = [];
    for (let p = min; p <= max;) {
      values.push(p);
      if (p >= start && p < end) p += TERRAIN_SPACING / 4;
      else if (p < start - 950 || p >= end + 950) p += TERRAIN_SPACING * 2;
      else p += TERRAIN_SPACING;
    }
    return values;
  }
  const xs = axis(minX, maxX, -420, -210);
  const zs = axis(minZ, maxZ, 50, 490);
  const geo = new THREE.PlaneGeometry(1, 1, xs.length - 1, zs.length - 1);
  geo.deleteAttribute('uv');
  const position = geo.attributes.position;
  for (let i = 0; i < position.count; i++) {
    const x = xs[i % xs.length], z = zs[Math.floor(i / xs.length)];
    position.setXYZ(i, x, terrainHeight(x, z), z);
  }
  geo.computeVertexNormals();
  return geo;
}

/** Hills around the detailed terrain, so that the land runs on into the haze */
function createOuterHills() {
  const { minX, minZ, cell, nx, nz, heights } = regionGrid;
  const b = TERRAIN_BOUNDS;
  const step = OUTER_STEP;
  const positions: number[] = [];
  const indices: number[] = [];
  const columns = Math.floor((nx - 1) / step) + 1;
  const rows = Math.floor((nz - 1) / step) + 1;
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < columns; i++) {
      const h = heights[j * step * nx + i * step];
      positions.push(minX + i * step * cell, h - 1, minZ + j * step * cell);
    }
  }
  const quad = step * cell;
  for (let j = 0; j + 1 < rows; j++) {
    for (let i = 0; i + 1 < columns; i++) {
      const x = minX + i * quad;
      const z = minZ + j * quad;
      const inner = x >= b.minX + quad && x + quad <= b.maxX - quad && z >= b.minZ + quad && z + quad <= b.maxZ - quad;
      const a = j * columns + i;
      const land = Math.max(positions[a * 3 + 1], positions[(a + 1) * 3 + 1], positions[(a + columns) * 3 + 1], positions[(a + columns + 1) * 3 + 1]);
      if (inner || land < -0.5) continue;
      indices.push(a, a + columns, a + 1, a + 1, a + columns, a + columns + 1); // Counter-clockwise from above
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Armour stones along the harbour moles mapped in OSM */
function createRocks() {
  const rand = createRandom(2013);
  const rocks: InstanceSpec[] = [];
  const dark = new THREE.Color('#4e4840');
  const light = new THREE.Color('#857b6c');
  const { minX, maxX, minZ, maxZ } = TERRAIN_BOUNDS;
  for (let x = Math.max(minX, -3300); x < Math.min(maxX, -1500); x += 5) {
    for (let z = Math.max(minZ, 500); z < Math.min(maxZ, 1500); z += 5) {
      if (!(surfaceAt(x, z) & SURFACE.rock)) continue;
      const size = 1.8 + rand() * 2;
      const rx = x + (rand() - 0.5) * 6;
      const rz = z + (rand() - 0.5) * 6;
      rocks.push({
        position: new THREE.Vector3(rx, terrainHeight(rx, rz) - size * 0.2, rz),
        rotationY: 0,
        tilt: new THREE.Euler(rand() * Math.PI, rand() * Math.PI, rand() * Math.PI),
        scale: new THREE.Vector3(size, size * 0.8, size),
        color: dark.clone().lerp(light, 0.4 + rand() * 0.6),
      });
    }
  }
  const geo = new THREE.DodecahedronGeometry(1, 0);
  return createInstancedMesh(geo, new THREE.MeshStandardMaterial({ roughness: 0.9, flatShading: true }), rocks);
}

/** Fractured ledges and fallen limestone on the two flanks of the fort. */
function createTalus() {
  const rand = createRandom(1302);
  const dark = new THREE.Color('#38362f');
  const dry = new THREE.Color('#a88e72');
  const blocks: InstanceSpec[] = [];
  for (let i = 0; i < 5100; i++) {
    const x = -410 + rand() * 200;
    const z = 55 + rand() * 440;
    const y = terrainHeight(x, z);
    if (y < -2.5 || y > 16 || Math.hypot(x - FORT_POSITION.x, z - FORT_POSITION.z) < 27) continue;
    const relief = Math.abs(terrainHeight(x + 2, z) - terrainHeight(x - 2, z))
      + Math.abs(terrainHeight(x, z + 2) - terrainHeight(x, z - 2));
    if (relief < 1.1 && (y > 5 || fbm(x * 0.07, z * 0.07) < 0.1)) continue;
    const size = 0.44 + 3.25 * rand() ** 3;
    blocks.push({
      position: new THREE.Vector3(x, y - size * 0.24, z),
      tilt: new THREE.Euler(rand() * 0.48 - 0.24, rand() * 3, rand() * 0.5 - 0.25),
      rotationY: 0,
      scale: new THREE.Vector3(size * 1.3, size * (0.34 + rand() * 0.54), size),
      color: dark.clone().lerp(dry, Math.min(1, 0.08 + Math.max(0, y) * 0.033 + rand() * 0.23)),
    });
  }
  const geo = new THREE.DodecahedronGeometry(1, 0);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const r = 1 + 0.24 * Math.sin(x * 18 + y * 7 - z * 3);
    pos.setXYZ(i, r * x, Math.min(0.65, y * r), z * r);
  }
  return createInstancedMesh(geo, new THREE.MeshStandardMaterial({ roughness: 0.88, flatShading: true }), blocks);
}

/** Low, windswept scrub with taller stands of pine on mapped forest land. */
function createScrub() {
  const rand = createRandom(815);
  const bushes: InstanceSpec[] = [];
  const dark = new THREE.Color('#243121');
  const pale = new THREE.Color('#838143');
  for (let i = 0; i < 39000; i++) {
    const x = -620 + rand() * 2500;
    const z = 240 + rand() * 1220;
    const surface = surfaceAt(x, z);
    const cls = surface & SURFACE.classMask;
    if (surface & (SURFACE.road | SURFACE.rock) || (cls !== SURFACE.none && cls !== SURFACE.forest)) continue;
    const pine = cls === SURFACE.forest;
    if (!pine && fbm(x * 0.016, z * 0.016, 4) + 0.32 * rand() < 0.22) continue;
    const y = terrainHeight(x, z);
    if (y < 6 || (x < -180 && z < 475)) continue;
    const size = (pine ? 3.2 : 0.85) * (0.65 + 1.25 * rand());
    const height = size * (pine ? 1.22 : 0.61);
    bushes.push({
      position: new THREE.Vector3(x, y + height * (pine ? 0.49 : 0.05), z),
      rotationY: rand() * Math.PI * 2,
      scale: new THREE.Vector3(size, height, size * (0.72 + rand() * 0.52)),
      color: dark.clone().lerp(pale, rand() * (pine ? 0.32 : 0.83)),
    });
  }
  const geo = new THREE.IcosahedronGeometry(1, 0);
  const pos = geo.attributes.position;
  const color = new THREE.Color();
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    color.setScalar(0.65 + 0.42 * y).toArray(colors, i * 3);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return createInstancedMesh(geo, new THREE.MeshStandardMaterial({ roughness: 1, vertexColors: true }), bushes);
}

function gableRoofGeometry(width: number, height: number, length: number) {
  const shape = new THREE.Shape([
    new THREE.Vector2(-width / 2, 0),
    new THREE.Vector2(width / 2, 0),
    new THREE.Vector2(0, height),
  ]);
  const geo = new THREE.ExtrudeGeometry(shape, { depth: length, bevelEnabled: false });
  geo.translate(0, 0, -length / 2);
  return geo;
}

const whitewash = { color: '#f4f1ea', roughness: 0.85 };
const stoneTrim = { color: '#c9bc9a', roughness: 0.9 };
const terracotta = { color: '#a84d2b', roughness: 0.8 };

/** Santuário de Nossa Senhora da Nazaré - baroque church with twin bell towers */
function Sanctuary() {
  const y = terrainHeight(SANCTUARY.x, SANCTUARY.z) - 1;
  const naveRoof = useMemo(() => gableRoofGeometry(13, 4, 26), []);
  const pediment = useMemo(() => gableRoofGeometry(11, 3.5, 0.8), []);

  return (
    <group position={[SANCTUARY.x, y, SANCTUARY.z]} rotation={[0, Math.PI + 0.04, 0]}>
      {/* Facade (local -Z) faces east onto the Largo */}
      {/* Nave */}
      <mesh position={[0, 7, 1]}>
        <boxGeometry args={[12, 14, 26]} />
        <meshStandardMaterial {...whitewash} />
      </mesh>
      <mesh geometry={naveRoof} position={[0, 14, 1]}>
        <meshStandardMaterial {...terracotta} />
      </mesh>
      {/* Facade pediment */}
      <mesh geometry={pediment} position={[0, 14, -12]}>
        <meshStandardMaterial {...whitewash} />
      </mesh>
      {/* Twin bell towers */}
      {[-7.5, 7.5].map((tx) => (
        <group key={tx} position={[tx, 0, -10.5]}>
          <mesh position={[0, 10, 0]}>
            <boxGeometry args={[4.5, 20, 4.5]} />
            <meshStandardMaterial {...whitewash} />
          </mesh>
          <mesh position={[0, 20.4, 0]}>
            <boxGeometry args={[5.2, 0.8, 5.2]} />
            <meshStandardMaterial {...stoneTrim} />
          </mesh>
          <mesh position={[0, 22.5, 0]}>
            <boxGeometry args={[3.4, 3.4, 3.4]} />
            <meshStandardMaterial {...whitewash} />
          </mesh>
          <mesh position={[0, 25.6, 0]} rotation={[0, Math.PI / 4, 0]}>
            <coneGeometry args={[2.6, 2.8, 4]} />
            <meshStandardMaterial {...terracotta} flatShading />
          </mesh>
        </group>
      ))}
      {/* Stone corner pilasters and portal */}
      {[-5.8, 5.8].map((px) => (
        <mesh key={px} position={[px, 7, -12.1]}>
          <boxGeometry args={[0.8, 14, 0.6]} />
          <meshStandardMaterial {...stoneTrim} />
        </mesh>
      ))}
      <mesh position={[0, 3, -12.2]}>
        <boxGeometry args={[3, 6, 0.4]} />
        <meshStandardMaterial color="#5b4636" roughness={0.9} />
      </mesh>
    </group>
  );
}

/** Ermida da Memória - tiny chapel perched on the cliff edge */
function Ermida() {
  const y = terrainHeight(ERMIDA.x, ERMIDA.z) - 0.5;
  return (
    <group position={[ERMIDA.x, y, ERMIDA.z]} rotation={[0, 0.3, 0]}>
      <mesh position={[0, 3, 0]}>
        <boxGeometry args={[5, 6, 5]} />
        <meshStandardMaterial {...whitewash} />
      </mesh>
      <mesh position={[0, 7, 0]} rotation={[0, Math.PI / 4, 0]}>
        <coneGeometry args={[3.8, 2.4, 4]} />
        <meshStandardMaterial {...terracotta} flatShading />
      </mesh>
    </group>
  );
}

export function Coast({ config, night }: CoastProps) {
  const terrainGeometry = useMemo(() => createTerrainGeometry(), []);
  const outerHills = useMemo(() => createOuterHills(), []);
  const rocks = useMemo(() => createRocks(), []);
  const talus = useMemo(createTalus, []);
  const scrub = useMemo(createScrub, []);
  const terrainMaterial = useMemo(() => createTerrainMaterial(), []);

  useEffect(() => () => {
    terrainGeometry.dispose();
    outerHills.dispose();
    terrainMaterial.dispose();
    disposeObject(rocks);
    disposeObject(talus);
    disposeObject(scrub);
  }, [terrainGeometry, outerHills, terrainMaterial, rocks, talus, scrub]);

  // In wireframe mode the seabed is clipped away so it doesn't clutter the grid
  const clippingPlanes = useMemo(
    () => (config.wireframe ? [new THREE.Plane(new THREE.Vector3(0, 1, 0), 1.5)] : []),
    [config.wireframe]
  );
  useEffect(() => {
    terrainMaterial.clippingPlanes = clippingPlanes;
  }, [terrainMaterial, clippingPlanes]);

  return (
    <group>
      <mesh castShadow receiveShadow geometry={terrainGeometry} material={terrainMaterial} />
      <mesh geometry={outerHills} material={terrainMaterial} />
      <primitive object={rocks} />
      <primitive object={talus} castShadow receiveShadow />
      <primitive object={scrub} castShadow receiveShadow />
      <Sanctuary />
      <Ermida />
      <Town night={night} />
      <Funicular night={night} />
      <Lighthouse night={night} />
    </group>
  );
}
