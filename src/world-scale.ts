import {
  HEX_GRID_DIRECTIONS,
  HEX_GRID_DIRECTION_STEPS,
  HEX_GRID_STEPS,
  hexGridCenter,
  hexGridRadius,
  isHexGridCell,
  type HexGridDirection,
} from "./hex-grid.js";
import type { Tile, WorldState } from "./protocol.js";
import { createRandom } from "./prng.js";
import { ensureTileTerrainLayers, migrateWorldToHexGrid } from "./world.js";

export const TARGET_WORLD_WIDTH = 40;
export const TARGET_WORLD_HEIGHT = 24;

export interface WorldCoordinateSpace {
  worldSeed?: number;
  originX?: number;
  originY?: number;
}

export interface RegionBoundaryEdges {
  /** Hex-edge directions (region-topology/axial vocabulary) that border another region. */
  directions: Partial<Record<HexGridDirection, boolean>>;
}

export interface WorldWind {
  direction: HexGridDirection;
  strength: number;
}

export interface WorldConditions {
  elevation: number;
  moisture: number;
  temperature: number;
  slope: number;
  convergence: number;
  wetness: number;
  soilFertility: number;
  windDirection: HexGridDirection;
  windStrength: number;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function seededUnit(seed: number, salt: number): number {
  let value = (seed ^ salt) >>> 0;
  value = Math.imul(value ^ (value >>> 16), 0x45d9f3b);
  value = Math.imul(value ^ (value >>> 16), 0x45d9f3b);
  value = (value ^ (value >>> 16)) >>> 0;
  return value / 0xffff_ffff;
}

function coordinateSeed(seed: number, x: number, y: number): number {
  const xHash = Math.imul(x + 1, 0x9e3779b1);
  const yHash = Math.imul(y + 1, 0x85ebca6b);
  return (seed ^ xHash ^ yHash ^ 0x27d4eb2d) >>> 0;
}

function smoothstep(value: number): number {
  return value * value * (3 - 2 * value);
}

function lerp(a: number, b: number, amount: number): number {
  return a + (b - a) * amount;
}

/**
 * Produce deterministic micro-scale environmental variation from a coarse
 * global lattice instead of independent per-cell white noise. Interpolation is
 * performed in the shared axial coordinate frame, so neighboring cells and
 * cells on opposite sides of a macro-region seam see one coherent low-level
 * field while still retaining seed-dependent local variation.
 */
export function sampleWorldMicroVariation(
  worldSeed: number,
  globalX: number,
  globalY: number,
  scale = 8,
): number {
  const safeScale = Math.max(2, Math.floor(scale));
  const latticeX = globalX / safeScale;
  const latticeY = globalY / safeScale;
  const x0 = Math.floor(latticeX);
  const y0 = Math.floor(latticeY);
  const tx = smoothstep(latticeX - x0);
  const ty = smoothstep(latticeY - y0);
  // coordinateSeed already folds in worldSeed. Use it as the hashed seed with
  // a fixed domain salt so the shared world seed cannot cancel itself via XOR.
  const sample = (x: number, y: number) =>
    seededUnit(coordinateSeed(worldSeed, x, y), 0x3c6ef372) - 0.5;
  const north = lerp(sample(x0, y0), sample(x0 + 1, y0), tx);
  const south = lerp(sample(x0, y0 + 1), sample(x0 + 1, y0 + 1), tx);
  return lerp(north, south, ty);
}

function elevationAt(worldSeed: number, globalX: number, globalY: number): number {
  const x = globalX + 0.5;
  const y = globalY + 0.5;
  const phaseA = seededUnit(worldSeed, 0x41c64e6d) * Math.PI * 2;
  const phaseB = seededUnit(worldSeed, 0x9e3779b9) * Math.PI * 2;
  const phaseC = seededUnit(worldSeed, 0x7f4a7c15) * Math.PI * 2;
  const broad = (
    Math.sin((x / 28) * Math.PI * 2 + phaseA) +
    Math.cos((y / 24) * Math.PI * 2 + phaseB)
  ) * 0.5;
  const ridge = Math.sin((x / 19 + y / 23) * Math.PI * 2 + phaseC);
  const local = sampleWorldMicroVariation(worldSeed, globalX, globalY);
  return clamp01(0.46 + broad * 0.18 + ridge * 0.1 + local * 0.075);
}

/**
 * Convert a short upwind elevation fetch into a bounded moisture tendency.
 * The nearest cell remains authoritative while farther cells contribute a
 * diminishing signal, so ridges can create a small rain-shadow / uplift effect
 * without introducing a top-down biome or a new persisted climate field.
 */
export function orographicMoistureFromFetch(
  currentElevation: number,
  upwindElevations: readonly number[],
  windStrength: number,
): number {
  const weights = [0.8, 0.15, 0.05] as const;
  let weightedElevation = 0;
  let totalWeight = 0;
  for (let index = 0; index < Math.min(weights.length, upwindElevations.length); index += 1) {
    const elevation = upwindElevations[index];
    if (typeof elevation !== "number" || !Number.isFinite(elevation)) continue;
    const weight = weights[index] ?? 0;
    weightedElevation += elevation * weight;
    totalWeight += weight;
  }
  if (totalWeight <= 0) return 0;
  const profileElevation = weightedElevation / totalWeight;
  return Math.max(
    -0.12,
    Math.min(0.12, (currentElevation - profileElevation) * 0.24 * clamp01(windStrength)),
  );
}

/**
 * Sample a deterministic prevailing wind on the same six-direction axial grid
 * used by movement and halo exchange. The field varies only at broad spatial
 * scales, so adjacent regions share the same low-level wind instead of inventing
 * independent per-region weather categories.
 */
export function sampleWorldWind(
  worldSeed: number,
  globalX: number,
  globalY: number,
): WorldWind {
  const x = globalX + 0.5;
  const y = globalY + 0.5;
  const phase = seededUnit(worldSeed, 0xbb67ae85) * Math.PI * 2;
  const angle =
    phase +
    Math.sin((x / 176 + y / 224) * Math.PI * 2 + phase * 0.43) * 0.78 +
    Math.cos((x / 293 - y / 241) * Math.PI * 2 + phase * 0.71) * 0.31;
  const sector = Math.PI / 3;
  const index = ((Math.round(angle / sector) % HEX_GRID_DIRECTIONS.length) + HEX_GRID_DIRECTIONS.length) %
    HEX_GRID_DIRECTIONS.length;
  const direction = HEX_GRID_DIRECTIONS[index] ?? "east";
  const strength = clamp01(
    0.34 +
    Math.sin((x / 137 - y / 151) * Math.PI * 2 + phase) * 0.18 +
    Math.cos((x / 311 + y / 283) * Math.PI * 2 + phase * 0.37) * 0.12,
  );
  return { direction, strength };
}

/**
 * Convert the low-level water, temperature and land-shape fields into a bounded
 * soil-fertility potential. This is derived rather than persisted: neighboring
 * macro regions therefore agree automatically wherever their global axial cells
 * meet, and fertility cannot drift into a separate top-down biome label.
 *
 * Very wet soil is no longer treated as monotonically better. Once saturation
 * becomes extreme, a bounded aeration penalty represents oxygen-poor roots and
 * waterlogging without inventing a swamp biome or another persisted state.
 */
export function soilFertilityFromConditions(
  wetness: number,
  temperature: number,
  slope: number,
  convergence: number,
): number {
  const temperatureSuitability = clamp01(1 - Math.abs(temperature - 0.58) / 0.58);
  const waterloggingStress = clamp01((wetness - 0.78) / 0.22);
  return clamp01(
    wetness * 0.42 +
    convergence * 0.18 +
    temperatureSuitability * 0.24 +
    (1 - slope) * 0.16 -
    waterloggingStress * 0.18,
  );
}

/**
 * Sample a deterministic low-frequency precipitation field on the same axial
 * coordinate system. The value is a normalized water-depth-per-step estimate
 * (roughly 1e-4 to 1e-3) clamped to [0, precipMax]. It is derived rather than
 * persisted and may include a slow time component from tick.
 */
export function sampleWorldPrecipitation(
  worldSeed: number,
  globalX: number,
  globalY: number,
  time = 0,
  precipMax = 0.012,
): number {
  const x = globalX + 0.5;
  const y = globalY + 0.5;
  const phaseA = seededUnit(worldSeed, 0x4b0f3b9d) * Math.PI * 2;
  const phaseB = seededUnit(worldSeed, 0x7c159e13) * Math.PI * 2;
  const t = time * 0.00037;
  const band = Math.sin((y / 156) * Math.PI * 2 + phaseA + t * 0.31);
  const cell = Math.cos((x / 112 - y / 94) * Math.PI * 2 + phaseB + t * 0.19);
  const local = sampleWorldMicroVariation(worldSeed, globalX, globalY);
  // #25 D-scale: 降水スケールも 10 倍へ。土壌バケツが小さいままでは流入の殆どが
  // 蒸散と流出に逃げて帯水層へ届かない構造だった（recharge 厳密ゼロの実測）。
  const precip = (0.00042 + band * 0.00038 + cell * 0.00026 + local * 0.00018) * 5;
  return Math.max(0, Math.min(precipMax, precip));
}

export const precipitationAt = sampleWorldPrecipitation;

/**
 * Sample low-level environment state on the same axial coordinate system used by
 * movement, perception and hydrology. Slope/convergence use all six equidistant
 * hex neighbors; no square-grid cardinal/diagonal distinction remains.
 */
export function sampleWorldConditions(
  worldSeed: number,
  globalX: number,
  globalY: number,
): WorldConditions {
  const x = globalX + 0.5;
  const y = globalY + 0.5;
  const phaseB = seededUnit(worldSeed, 0x9e3779b9) * Math.PI * 2;
  const phaseTemperature = seededUnit(worldSeed, 0x6a09e667) * Math.PI * 2;
  const elevation = elevationAt(worldSeed, globalX, globalY);
  const local = sampleWorldMicroVariation(worldSeed, globalX, globalY);
  const moistureWave = Math.cos((x / 34 - y / 29) * Math.PI * 2 + phaseB);
  const wind = sampleWorldWind(worldSeed, globalX, globalY);
  const windStep = HEX_GRID_DIRECTION_STEPS[wind.direction];
  const upwindElevations = [1, 2, 3].map((distance) => elevationAt(
    worldSeed,
    globalX - windStep.x * distance,
    globalY - windStep.y * distance,
  ));
  const orographicMoisture = orographicMoistureFromFetch(
    elevation,
    upwindElevations,
    wind.strength,
  );
  const moisture = clamp01(
    0.43 +
    moistureWave * 0.17 +
    (1 - elevation) * 0.31 +
    local * 0.08 +
    orographicMoisture,
  );

  const climateBand = Math.cos((y / 128) * Math.PI * 2 + phaseTemperature * 0.5);
  const continentalWave = Math.sin(
    (x / 96 + y / 132) * Math.PI * 2 + phaseTemperature,
  );
  const temperature = clamp01(
    0.62 + climateBand * 0.16 + continentalWave * 0.07 - elevation * 0.3 + local * 0.04,
  );

  const neighborElevations = HEX_GRID_STEPS.map((step) =>
    elevationAt(worldSeed, globalX + step.x, globalY + step.y),
  );
  const rawSlope = neighborElevations.reduce(
    (maximum, neighbor) => Math.max(maximum, Math.abs(neighbor - elevation)),
    0,
  );
  const slope = clamp01(rawSlope / 0.16);
  const neighborMean = neighborElevations.reduce((sum, value) => sum + value, 0) /
    Math.max(1, neighborElevations.length);
  const convergence = clamp01(0.5 + (neighborMean - elevation) * 6);
  // Warm air and stronger wind both increase evaporative demand. Keep this
  // derived and deliberately weak so it can shape soil/vegetation continuously
  // across macro-region seams without introducing a persisted weather category.
  const evaporativeDrying = clamp01(
    temperature * 0.65 + wind.strength * 0.35,
  ) * 0.055;
  const wetness = clamp01(
    moisture +
      (1 - elevation) * 0.08 +
      (convergence - 0.5) * 0.16 -
      slope * 0.12 -
      evaporativeDrying,
  );
  const soilFertility = soilFertilityFromConditions(
    wetness,
    temperature,
    slope,
    convergence,
  );

  return {
    elevation,
    moisture,
    temperature,
    slope,
    convergence,
    wetness,
    soilFertility,
    windDirection: wind.direction,
    windStrength: wind.strength,
  };
}

/**
 * Preserve the existing four legacy physical-edge flags while measuring their
 * bands on the active axial hex, not on the rectangular storage envelope.
 * The two remaining diagonal hex sides are handled by the newer topology/halo
 * migration path rather than fabricating rectangular edge cells.
 */
export function alignRegionBoundaryElevations(
  state: Pick<WorldState, "width" | "height" | "tiles">,
  worldSeed: number,
  originX: number,
  originY: number,
  edges: RegionBoundaryEdges,
  bandWidth = 4,
): number {
  const dirs = edges.directions ?? {};
  const safeBand = Math.max(1, Math.min(Math.max(state.width, state.height), Math.floor(bandWidth)));
  const center = hexGridCenter(state);
  const radius = hexGridRadius(state);
  let changed = 0;

  for (const tile of state.tiles) {
    if (!isHexGridCell(state, tile) || tile.terrain === "water") continue;
    const q = tile.x - center.x;
    const r = tile.y - center.y;
    const s = -q - r;
    const edgeDistances: number[] = [];
    if (dirs.west) edgeDistances.push(q + radius);
    if (dirs.east) edgeDistances.push(radius - q);
    if (dirs.northWest) edgeDistances.push(r + radius);
    if (dirs.southEast) edgeDistances.push(radius - r);
    if (dirs.northEast) edgeDistances.push(radius - s); // R + q + r
    if (dirs.southWest) edgeDistances.push(s + radius); // R - q - r
    if (edgeDistances.length === 0) continue;

    const distance = Math.min(...edgeDistances);
    if (distance < 0 || distance >= safeBand) continue;

    const target = Math.max(
      0.03,
      sampleWorldConditions(worldSeed, originX + tile.x, originY + tile.y).elevation,
    );
    const current = Number.isFinite(tile.elevation ?? Number.NaN) ? tile.elevation ?? target : target;
    const normalized = safeBand <= 1 ? 0 : Math.min(1, distance / safeBand);
    const smooth = normalized * normalized * (3 - 2 * normalized);
    const weight = 1 - smooth;
    const elevation = distance === 0 ? target : current + (target - current) * weight;
    if (Math.abs(elevation - current) <= 1e-9) continue;
    tile.elevation = elevation;
    // Keep terrain layers consistent with stateful soil (#68): adjust soil, preserve bedrock when present.
    // Applied on all aligned hex edges.
    if (Number.isFinite(tile.bedrockElevation ?? Number.NaN)) {
      const bedrock = Math.max(0, tile.bedrockElevation ?? 0);
      const soil = Math.max(0, elevation - bedrock);
      tile.bedrockElevation = bedrock;
      tile.soilThickness = soil;
      tile.elevation = bedrock + soil;
    } else {
      delete tile.bedrockElevation;
      delete tile.soilThickness;
    }
    changed += 1;
  }

  if (changed > 0) {
    ensureTileTerrainLayers(state);
  }

  return changed;
}

/**
 * Turn the shared low-level soil state into a small carrying-capacity modifier.
 * Fertile cells can sustain modestly more organic biomass while poor or
 * waterlogged soils (already reflected in soilFertility) sustain modestly less.
 * Keeping the range to ±10% makes this a gradual ecological pressure rather
 * than a top-down biome switch, and it requires no persisted schema change.
 */
export function scaleOrganicCarryingCapacity(baseAmount: number, soilFertility: number): number {
  const safeBase = Math.max(1, Math.round(baseAmount));
  const factor = 0.9 + clamp01(soilFertility) * 0.2;
  return Math.max(1, Math.round(safeBase * factor));
}

/**
 * Give woody vegetation and forage slightly different continuous temperature
 * responses while staying on the shared low-level climate field. This is not a
 * biome label: both niches remain broad and overlap heavily, but cooler cells
 * modestly favor wood while warmer cells modestly favor food/forage.
 */
export function organicTemperatureSuitability(
  kind: "wood" | "food",
  temperature: number,
): number {
  const safeTemperature = clamp01(temperature);
  const optimum = kind === "wood" ? 0.54 : 0.62;
  const tolerance = kind === "wood" ? 0.62 : 0.58;
  return clamp01(1 - Math.abs(safeTemperature - optimum) / tolerance);
}

export function derivePermeability(
  worldSeed: number,
  globalX: number,
  globalY: number,
  elevation: number,
  slope: number,
): number {
  const local = sampleWorldMicroVariation(worldSeed, globalX, globalY);
  const base = 0.25 + (1 - elevation) * 0.35 + (1 - slope) * 0.2 + local * 0.1;
  return Math.max(0.05, Math.min(0.95, base));
}

export function derivePorosity(
  worldSeed: number,
  globalX: number,
  globalY: number,
  elevation: number,
): number {
  const local = sampleWorldMicroVariation(worldSeed, globalX, globalY);
  const base = 0.18 + (1 - elevation) * 0.25 + local * 0.08;
  return Math.max(0.08, Math.min(0.45, base));
}

export function deriveHydraulicHead(
  bedrockElevation: number | undefined,
  soilThickness: number | undefined,
  groundwaterStorage: number | undefined,
  effectivePorosity: number,
): number {
  const bedrock = bedrockElevation ?? 0;
  const storage = groundwaterStorage ?? 0;
  const porosity = Math.max(1e-6, effectivePorosity);
  return bedrock + storage / porosity;
}

export function createGlobalTerrainTile(
  localX: number,
  localY: number,
  worldSeed: number,
  originX: number,
  originY: number,
): Tile {
  const globalX = originX + localX;
  const globalY = originY + localY;
  const random = createRandom(coordinateSeed(worldSeed, globalX, globalY));
  const conditions = sampleWorldConditions(worldSeed, globalX, globalY);
  const woodTemperatureSuitability = organicTemperatureSuitability("wood", conditions.temperature);
  const foodTemperatureSuitability = organicTemperatureSuitability("food", conditions.temperature);

  if (conditions.elevation < 0.245) {
    return { x: localX, y: localY, terrain: "water", elevation: 0 };
  }

  if (
    conditions.elevation > 0.665 ||
    (conditions.elevation > 0.54 && conditions.slope > 0.68)
  ) {
    const maxAmount = random.int(18, 34) + Math.round(conditions.slope * 8);
    return {
      x: localX,
      y: localY,
      terrain: "hill",
      elevation: Math.max(0.03, conditions.elevation),
      resource: { kind: "stone", amount: maxAmount, maxAmount },
    };
  }

  if (conditions.wetness > 0.585 && conditions.slope < 0.78) {
    const maxAmount = scaleOrganicCarryingCapacity(
      random.int(18, 28) +
        Math.round(conditions.wetness * 10) +
        Math.round(woodTemperatureSuitability * 4) +
        Math.round((conditions.soilFertility - 0.5) * 8),
      conditions.soilFertility,
    );
    return {
      x: localX,
      y: localY,
      terrain: "forest",
      elevation: Math.max(0.03, conditions.elevation),
      resource: { kind: "wood", amount: maxAmount, maxAmount },
    };
  }

  const tile: Tile = {
    x: localX,
    y: localY,
    terrain: "plain",
    elevation: Math.max(0.03, conditions.elevation),
  };
  const foodChance = clamp01(
    0.1 +
      conditions.wetness * 0.38 +
      conditions.convergence * 0.06 -
      conditions.slope * 0.16 +
      (foodTemperatureSuitability - 0.5) * 0.08 +
      (conditions.soilFertility - 0.5) * 0.1,
  );
  if (random.next() < foodChance) {
    const maxAmount = scaleOrganicCarryingCapacity(
      random.int(12, 24) +
        Math.round(conditions.wetness * 6) +
        Math.round(foodTemperatureSuitability * 4) +
        Math.round((conditions.soilFertility - 0.5) * 6),
      conditions.soilFertility,
    );
    tile.resource = { kind: "food", amount: maxAmount, maxAmount };
  }
  return tile;
}

/**
 * Replace the terrain of a freshly-created region from the shared world seed
 * and global axial cell frame. This is intentionally separate from
 * `ensureWorldExtent`: persisted production regions keep their authored/history
 * state, while never-visited canonical regions can be generated without a
 * region-local terrain seed or a `{0,0}` origin fallback.
 */
export function initializeWorldTerrainFrame(
  state: WorldState,
  worldSeed: number,
  originX: number,
  originY: number,
): void {
  const tiles: Tile[] = [];
  for (let y = 0; y < state.height; y += 1) {
    for (let x = 0; x < state.width; x += 1) {
      tiles.push(
        isHexGridCell(state, { x, y })
          ? createGlobalTerrainTile(x, y, worldSeed, originX, originY)
          : { x, y, terrain: "water", elevation: 0 },
      );
    }
  }
  state.tiles = tiles;
  migrateWorldToHexGrid(state);
  ensureTileTerrainLayers(state);
}

export function ensureWorldExtent(
  state: WorldState,
  targetWidth = TARGET_WORLD_WIDTH,
  targetHeight = TARGET_WORLD_HEIGHT,
  coordinateSpace: WorldCoordinateSpace = {},
): boolean {
  const width = Math.max(state.width, targetWidth);
  const height = Math.max(state.height, targetHeight);
  const extentChanged = width !== state.width || height !== state.height;

  if (extentChanged) {
    const oldWidth = state.width;
    const oldHeight = state.height;
    const oldTiles = state.tiles;
    const tiles: Tile[] = [];
    const worldSeed = coordinateSpace.worldSeed ?? state.seed;
    const originX = Math.trunc(coordinateSpace.originX ?? 0);
    const originY = Math.trunc(coordinateSpace.originY ?? 0);

    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        if (x < oldWidth && y < oldHeight) {
          const existing = oldTiles[y * oldWidth + x];
          if (existing !== undefined) {
            tiles.push(existing);
            continue;
          }
        }
        tiles.push(createGlobalTerrainTile(x, y, worldSeed, originX, originY));
      }
    }

    state.width = width;
    state.height = height;
    state.tiles = tiles;
  }

  const migrated = migrateWorldToHexGrid(state);
  ensureTileTerrainLayers(state);
  return extentChanged || migrated > 0;
}
