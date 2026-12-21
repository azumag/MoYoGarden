import {
  HEX_GRID_STEPS,
  hexGridNeighbors,
  isHexGridCell,
  nearestHexGridCell,
} from "./hex-grid.js";
import {
  AGENT_ROLES,
  type Agent,
  type AgentRole,
  emptyInventory,
  type Faction,
  type GridPosition,
  type Perception,
  publicAgent,
  type ResourceKind,
  type Structure,
  type Tile,
  type WorldEvent,
  type WorldState,
  manhattanDistance,
  positionKey,
} from "./protocol.js";
import { createRandom } from "./prng.js";
import { regionGlobalCellOrigin } from "./region-topology.js";
import { derivePorosity } from "./world-scale.js";

export interface WorldOptions {
  seed?: number;
  width?: number;
  height?: number;
  worldId?: string;
  regionId?: string;
}

const DEFAULT_WIDTH = 32;
const DEFAULT_HEIGHT = 20;

const FACTION_DEFINITIONS = [
  {
    id: "ember",
    name: "Ember Union",
    color: "#ef6c45",
    spawn: { x: 4, y: 4 },
    agentNames: ["Aki", "Beryl", "Cinder", "Dawn"],
  },
  {
    id: "azure",
    name: "Azure Compact",
    color: "#4f86e8",
    spawn: { x: 27, y: 4 },
    agentNames: ["Iris", "Juno", "Kite", "Lumen"],
  },
  {
    id: "verdant",
    name: "Verdant League",
    color: "#53a968",
    spawn: { x: 16, y: 15 },
    agentNames: ["Moss", "Nori", "Olive", "Pine"],
  },
] as const;

const ROLE_ORDER: readonly AgentRole[] = [
  "builder",
  "woodcutter",
  "miner",
  "forager",
];

const ELEVATION_WATER_RADIUS = 5;
// #25 D-scale (owner decision 2026-12-22): 土壌カラム厚の地形スケールを引き上げ、
// 帯水層の孔隙容量が勢力の水需要に対して成立する次元へ持って行く。
// 0.06 -> 0.96 (16x): 低地のカラム厚は ~0.4 になり孔隙容量は従来の約8倍。
const SOIL_THICKNESS_MAX = 0.96;

function soilThicknessFromElevation(elevation: number): number {
  if (elevation <= 0) return 0;
  const normalized = Math.max(0, Math.min(1, elevation));
  const soil = SOIL_THICKNESS_MAX * (1 - normalized);
  return Math.max(0, Math.min(SOIL_THICKNESS_MAX, soil));
}

function seededUnit(seed: number, salt: number): number {
  let value = (seed ^ salt) >>> 0;
  value = Math.imul(value ^ (value >>> 16), 0x45d9f3b);
  value = Math.imul(value ^ (value >>> 16), 0x45d9f3b);
  value = (value ^ (value >>> 16)) >>> 0;
  return value / 0xffff_ffff;
}

export function splitTileTerrainLayers(tile: Tile): void {
  if (tile.terrain === "water") {
    if (tile.elevation === undefined || !Number.isFinite(tile.elevation)) {
      tile.elevation = 0;
    }
    tile.bedrockElevation = 0;
    tile.soilThickness = 0;
    tile.elevation = 0;
    return;
  }

  const elevation = Number.isFinite(tile.elevation ?? Number.NaN) ? tile.elevation ?? 0 : 0;
  // #25 D-scale: カラム厚を elevation でクランプしない。地形スケール引き上げ後は
  // 土壌柱が標高データム(0)より深くまで伸び bedrockElevation は負になりうる。
  // 水文の head 計算は負の基準面をそのまま扱える（#25 Phase 2 corrected）。
  const soilThickness = soilThicknessFromElevation(elevation);
  const bedrockElevation = elevation - soilThickness;
  tile.bedrockElevation = bedrockElevation;
  tile.soilThickness = soilThickness;
  // Keep elevation as the surface elevation (compat alias); preserve original value without reassigning
  if (tile.elevation !== elevation) {
    tile.elevation = elevation;
  }
}

export function ensureTileTerrainLayers(
  state: Pick<WorldState, "width" | "height" | "tiles">,
): void {
  for (const tile of state.tiles) {
    if (tile.terrain === "water") {
      if (tile.groundwaterStorage === undefined) tile.groundwaterStorage = 0;
      if (
        tile.elevation === 0 &&
        tile.bedrockElevation === 0 &&
        tile.soilThickness === 0
      ) {
        continue;
      }
      splitTileTerrainLayers(tile);
      tile.groundwaterStorage = 0;
      continue;
    }
    if (!inBounds(state, tile)) continue;
    // #25 D-scale: undefined の groundwaterStorage をここで 0 埋めしない。
    // 帯水層の初期化は seed と孔隙率を参照できる updateTileSoilMoisture 側の
    // スピンアップ（成熟地形の初期充填）に委ねる。負値のクランプだけはここで行う。
    if (tile.groundwaterStorage !== undefined && tile.groundwaterStorage < 0) {
      tile.groundwaterStorage = 0;
    }
    const hasLayers =
      Number.isFinite(tile.bedrockElevation ?? Number.NaN) &&
      Number.isFinite(tile.soilThickness ?? Number.NaN);
    if (hasLayers) {
      const bedrock = tile.bedrockElevation ?? 0;
      const soil = Math.max(0, tile.soilThickness ?? 0);
      const elevation = Number.isFinite(tile.elevation ?? Number.NaN) ? (tile.elevation as number) : bedrock + soil;
      if (Math.abs(bedrock + soil - elevation) <= 1e-12) {
        // Consistent: touch nothing (preserve bitwise elevation)
        continue;
      }
      // Phase 2: external surface edits are absorbed by soil (bedrock fixed as lower bound).
      tile.bedrockElevation = bedrock;
      tile.soilThickness = Math.max(0, elevation - bedrock);
      // Do not rewrite elevation
      continue;
    }
    splitTileTerrainLayers(tile);
  }
}

export function ensureTileElevations(
  state: Pick<WorldState, "seed" | "width" | "height" | "tiles">,
): void {
  const activeTiles = state.tiles.filter((tile) => inBounds(state, tile));
  if (activeTiles.every((tile) => Number.isFinite(tile.elevation ?? Number.NaN))) return;

  const waterTiles = activeTiles.filter((tile) => tile.terrain === "water");
  const phaseX = seededUnit(state.seed, 0x1f123bb5) * Math.PI * 2;
  const phaseY = seededUnit(state.seed, 0x5a17c9e3) * Math.PI * 2;
  const phaseDiagonal = seededUnit(state.seed, 0x7139a2d1) * Math.PI * 2;

  for (const tile of activeTiles) {
    if (tile.terrain === "water") {
      tile.elevation = 0;
      continue;
    }

    let nearestWater = ELEVATION_WATER_RADIUS;
    for (const water of waterTiles) {
      nearestWater = Math.min(nearestWater, manhattanDistance(tile, water));
      if (nearestWater <= 1) break;
    }

    const nx = (tile.x + 0.5) / Math.max(1, state.width);
    const ny = (tile.y + 0.5) / Math.max(1, state.height);
    const broad = (
      Math.sin(nx * Math.PI * 2 + phaseX) +
      Math.cos(ny * Math.PI * 2 + phaseY)
    ) * 0.5;
    const diagonal = Math.sin((nx + ny) * Math.PI * 3 + phaseDiagonal);
    const waterRise = Math.min(1, nearestWater / ELEVATION_WATER_RADIUS);
    const elevation = 0.3 + broad * 0.13 + diagonal * 0.07 + waterRise * 0.22;
    tile.elevation = Math.max(0.03, Math.min(0.95, elevation));
  }
}

export function tileIndex(state: Pick<WorldState, "width">, x: number, y: number): number {
  return y * state.width + x;
}

function inStorageBounds(
  state: Pick<WorldState, "width" | "height">,
  position: GridPosition,
): boolean {
  return Number.isInteger(position.x)
    && Number.isInteger(position.y)
    && position.x >= 0
    && position.y >= 0
    && position.x < state.width
    && position.y < state.height;
}

export function inBounds(
  state: Pick<WorldState, "width" | "height">,
  position: GridPosition,
): boolean {
  return isHexGridCell(state, position);
}

export function getTile(
  state: Pick<WorldState, "width" | "height" | "tiles">,
  position: GridPosition,
): Tile | undefined {
  if (!inBounds(state, position)) return undefined;
  return state.tiles[tileIndex(state, position.x, position.y)];
}

export function isPassableTile(tile: Tile | undefined): boolean {
  return tile !== undefined && tile.terrain !== "water";
}

export function isPassable(
  state: Pick<WorldState, "width" | "height" | "tiles">,
  position: GridPosition,
): boolean {
  return isPassableTile(getTile(state, position));
}

export function getAgent(state: WorldState, agentId: string): Agent | undefined {
  return state.agents.find((agent) => agent.id === agentId);
}

export function getFaction(state: WorldState, factionId: string): Faction | undefined {
  return state.factions.find((faction) => faction.id === factionId);
}

export function getStructure(state: WorldState, structureId: string): Structure | undefined {
  return state.structures.find((structure) => structure.id === structureId);
}

export function activeFactionStructures(state: WorldState, factionId: string): Structure[] {
  return state.structures.filter(
    (structure) => structure.factionId === factionId && structure.status === "active",
  );
}

export function nearestFactionStructure(
  state: WorldState,
  factionId: string,
  position: GridPosition,
): Structure | undefined {
  return activeFactionStructures(state, factionId)
    .sort((a, b) => {
      const distance =
        manhattanDistance(a.position, position) - manhattanDistance(b.position, position);
      return distance || a.id.localeCompare(b.id);
    })[0];
}

function createTile(x: number, y: number, random: ReturnType<typeof createRandom>): Tile {
  const terrainRoll = random.next();
  if (terrainRoll < 0.08) {
    return { x, y, terrain: "water" };
  }
  if (terrainRoll < 0.33) {
    const maxAmount = random.int(20, 38);
    return {
      x,
      y,
      terrain: "forest",
      resource: { kind: "wood", amount: maxAmount, maxAmount },
    };
  }
  if (terrainRoll < 0.5) {
    const maxAmount = random.int(18, 34);
    return {
      x,
      y,
      terrain: "hill",
      resource: { kind: "stone", amount: maxAmount, maxAmount },
    };
  }

  if (random.next() < 0.34) {
    const maxAmount = random.int(12, 28);
    return {
      x,
      y,
      terrain: "plain",
      resource: { kind: "food", amount: maxAmount, maxAmount },
    };
  }
  return { x, y, terrain: "plain" };
}

function forceTile(
  tiles: Tile[],
  width: number,
  position: GridPosition,
  terrain: Tile["terrain"],
  resource?: ResourceKind,
): void {
  const index = position.y * width + position.x;
  const tile: Tile = { x: position.x, y: position.y, terrain };
  if (resource !== undefined) {
    const amount = 32;
    tile.resource = { kind: resource, amount, maxAmount: amount };
  }
  tiles[index] = tile;
}

function ensureSpawnArea(tiles: Tile[], width: number, height: number, spawn: GridPosition): void {
  const extent = { width, height };
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const position = { x, y };
      if (!isHexGridCell(extent, position) || manhattanDistance(position, spawn) > 2) continue;
      forceTile(tiles, width, position, "plain");
    }
  }
  const resourceSites: ReadonlyArray<{
    step: GridPosition;
    terrain: Tile["terrain"];
    resource: ResourceKind;
  }> = [
    { step: { x: 1, y: 0 }, terrain: "forest", resource: "wood" },
    { step: { x: -1, y: 0 }, terrain: "forest", resource: "wood" },
    { step: { x: 1, y: -1 }, terrain: "hill", resource: "stone" },
    { step: { x: -1, y: 1 }, terrain: "hill", resource: "stone" },
    { step: { x: 0, y: 1 }, terrain: "plain", resource: "food" },
  ];
  for (const site of resourceSites) {
    const position = { x: spawn.x + site.step.x * 2, y: spawn.y + site.step.y * 2 };
    if (isHexGridCell(extent, position)) forceTile(tiles, width, position, site.terrain, site.resource);
  }
}

function spawnPositions(spawn: GridPosition, width: number, height: number): GridPosition[] {
  return [spawn, ...hexGridNeighbors(spawn).filter((position) => isHexGridCell({ width, height }, position))].slice(0, 4);
}

function createAgent(
  factionId: string,
  name: string,
  role: AgentRole,
  position: GridPosition,
): Agent {
  return {
    id: `agent-${factionId}-${role}`,
    name,
    factionId,
    role,
    position,
    hp: 100,
    energy: 100,
    capacity: role === "builder" ? 32 : 24,
    inventory: emptyInventory(),
    autonomy: true,
    goal:
      role === "builder"
        ? "Found a settlement and expand it"
        : `Supply ${role === "woodcutter" ? "wood" : role === "miner" ? "stone" : "food"} to the settlement`,
    status: "idle",
  };
}

export function createInitialWorld(options: WorldOptions = {}): WorldState {
  const seed = options.seed ?? 424_242;
  const width = options.width ?? DEFAULT_WIDTH;
  const height = options.height ?? DEFAULT_HEIGHT;
  if (width < 16 || height < 12) {
    throw new Error("world must be at least 16x12");
  }

  const random = createRandom(seed);
  const tiles: Tile[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!isHexGridCell({ width, height }, { x, y })) {
        tiles.push({ x, y, terrain: "water", elevation: 0 });
      } else {
        tiles.push(createTile(x, y, random));
      }
    }
  }

  const factions: Faction[] = [];
  const agents: Agent[] = [];

  for (const definition of FACTION_DEFINITIONS) {
    const desired = {
      x: Math.min(width - 3, Math.max(2, definition.spawn.x)),
      y: Math.min(height - 3, Math.max(2, definition.spawn.y)),
    };
    const spawn = nearestHexGridCell({ width, height }, desired) ?? desired;
    ensureSpawnArea(tiles, width, height, spawn);
    factions.push({
      id: definition.id,
      name: definition.name,
      color: definition.color,
      resources: emptyInventory(),
      credits: 0,
      // Start the lineage-naming series at the founder count so the first
      // birth keeps the long-standing "<faction> 5" label. The counter only
      // moves forward from here, so a later death cannot free that number.
      birthSequence: ROLE_ORDER.length,
    });

    const positions = spawnPositions(spawn, width, height);
    for (let index = 0; index < ROLE_ORDER.length; index += 1) {
      const role = ROLE_ORDER[index] ?? AGENT_ROLES[0];
      const position = positions[index] ?? spawn;
      const name = definition.agentNames[index] ?? `${definition.name} ${role}`;
      agents.push(createAgent(definition.id, name, role, position));
    }
  }

  ensureTileElevations({ seed, width, height, tiles });
  ensureTileTerrainLayers({ width, height, tiles });

  // #25 D-scale: 成熟地形のスピンアップ。降水場の振動には複数日の乾期があり、
  // 無水初期化だと帯水層が充填するまでの 2-3 日で勢力が渇水死する。世界は
  // エージェント到着以前から存在するという前提で孔隙容量の 7 割を初期充填する。
  // 厚いカラムほど深水・薄いカラムほど浅水になるため、初期の井戸立地は
  // 薄い土壌へ偏る texture が自然に出る。
  const worldRegionId = options.regionId ?? "origin";
  const origin = regionGlobalCellOrigin(worldRegionId, width, height);
  for (const tile of tiles) {
    if (tile.terrain === "water") continue;
    const thickness = Math.max(0, tile.soilThickness ?? 0);
    if (thickness <= 0) {
      tile.groundwaterStorage = 0;
      continue;
    }
    const elevation = tile.elevation ?? 0;
    const porosity = derivePorosity(seed, (origin?.x ?? 0) + tile.x, (origin?.y ?? 0) + tile.y, elevation);
    tile.groundwaterStorage = porosity * thickness * 0.7;
  }

  const initialEvent: WorldEvent = {
    id: "event-0-world-started",
    tick: 0,
    kind: "world_started",
    message: `Region ${options.regionId ?? "origin"} started with ${agents.length} autonomous agents.`,
  };

  return {
    schemaVersion: 1,
    worldId: options.worldId ?? "bot-mmo-demo",
    regionId: options.regionId ?? "origin",
    revision: 0,
    tick: 0,
    seed,
    rngState: random.state(),
    width,
    height,
    tiles,
    factions,
    agents,
    structures: [],
    events: [initialEvent],
    processedCommandIds: [],
  };
}

export function migrateWorldToHexGrid(state: WorldState): number {
  const displacedResources: Array<{
    position: GridPosition;
    resource: NonNullable<Tile["resource"]>;
  }> = [];
  let changed = 0;

  for (const tile of state.tiles) {
    if (isHexGridCell(state, tile)) continue;
    if (tile.resource !== undefined) {
      displacedResources.push({
        position: { x: tile.x, y: tile.y },
        resource: { ...tile.resource },
      });
    }
    if (
      tile.terrain !== "water" ||
      tile.resource !== undefined ||
      tile.flowTo !== undefined ||
      tile.elevation !== 0 ||
      tile.bedrockElevation !== 0 ||
      tile.soilThickness !== 0 ||
      tile.drainage !== 0 ||
      tile.erosionPressure !== 0
    ) changed += 1;
    tile.terrain = "water";
    tile.elevation = 0;
    tile.bedrockElevation = 0;
    tile.soilThickness = 0;
    delete tile.resource;
    delete tile.flowTo;
    tile.drainage = 0;
    tile.erosionPressure = 0;
  }

  for (const displaced of displacedResources) {
    const target = nearestHexGridCell(state, displaced.position, (position) => {
      const tile = state.tiles[tileIndex(state, position.x, position.y)];
      return tile !== undefined
        && tile.terrain !== "water"
        && (tile.resource === undefined || tile.resource.kind === displaced.resource.kind);
    });
    if (target === undefined) continue;
    const tile = state.tiles[tileIndex(state, target.x, target.y)];
    if (tile === undefined) continue;
    if (tile.resource?.kind === displaced.resource.kind) {
      tile.resource.amount += displaced.resource.amount;
      tile.resource.maxAmount += displaced.resource.maxAmount;
    } else {
      tile.resource = { ...displaced.resource };
    }
  }

  const passable = (position: GridPosition) => {
    const tile = state.tiles[tileIndex(state, position.x, position.y)];
    return tile !== undefined && tile.terrain !== "water";
  };
  const relocate = (position: GridPosition, predicate = passable) =>
    nearestHexGridCell(state, position, predicate);

  const occupiedStructures = new Set<string>();
  for (const structure of [...state.structures].sort((a, b) => a.id.localeCompare(b.id))) {
    if (!inBounds(state, structure.position) || !passable(structure.position) || occupiedStructures.has(positionKey(structure.position))) {
      const target = relocate(structure.position, (position) => passable(position) && !occupiedStructures.has(positionKey(position)));
      if (target !== undefined) {
        structure.position = target;
        changed += 1;
      }
    }
    occupiedStructures.add(positionKey(structure.position));
  }

  for (const agent of state.agents) {
    if (!inBounds(state, agent.position) || !passable(agent.position)) {
      const target = relocate(agent.position);
      if (target !== undefined) {
        agent.position = target;
        delete agent.task;
        agent.status = "replanning after hex-grid migration";
        changed += 1;
      }
    } else if (
      agent.task !== undefined &&
      "target" in agent.task &&
      agent.task.target !== undefined &&
      !inBounds(state, agent.task.target)
    ) {
      delete agent.task;
      agent.status = "replanning after hex-grid migration";
      changed += 1;
    }
  }

  for (const tile of state.tiles) {
    if (tile.flowTo !== undefined && !inBounds(state, tile.flowTo)) {
      delete tile.flowTo;
      changed += 1;
    }
  }
  return changed;
}

export function getPerception(state: WorldState, agentId: string, radius = 6): Perception {
  const self = getAgent(state, agentId);
  if (self === undefined) throw new Error(`unknown agent: ${agentId}`);
  const faction = getFaction(state, self.factionId);
  if (faction === undefined) throw new Error(`unknown faction: ${self.factionId}`);
  const safeRadius = Math.max(1, Math.min(12, Math.floor(radius)));

  const visibleTiles = state.tiles.filter(
    (tile) => inBounds(state, tile) && manhattanDistance(tile, self.position) <= safeRadius,
  );
  const visibleTileKeys = new Set(visibleTiles.map((tile) => positionKey(tile)));
  const visibleAgents = state.agents
    .filter((agent) => visibleTileKeys.has(positionKey(agent.position)))
    .map(publicAgent);
  const visibleStructures = state.structures.filter((structure) =>
    visibleTileKeys.has(positionKey(structure.position)),
  );
  const recentEvents = state.events
    .filter((event) => {
      if (event.factionId === self.factionId) return true;
      if (event.position === undefined) return false;
      return visibleTileKeys.has(positionKey(event.position));
    })
    .slice(-30);

  return {
    tick: state.tick,
    revision: state.revision,
    regionId: state.regionId,
    radius: safeRadius,
    self: structuredClone(self),
    faction: structuredClone(faction),
    visibleTiles: structuredClone(visibleTiles),
    visibleAgents: structuredClone(visibleAgents),
    visibleStructures: structuredClone(visibleStructures),
    recentEvents: structuredClone(recentEvents),
    rules: {
      passableTerrain: ["plain", "forest", "hill"],
      inventoryCapacity: self.capacity,
      commandTypes: [
        "move",
        "gather",
        "build",
        "deposit",
        "trade",
        "set_autonomy",
        "set_goal",
        "clear_task",
      ],
    },
  };
}

/**
 * Persistence validation intentionally checks the rectangular storage envelope.
 * Pre-hex production states must remain loadable so the deterministic migration
 * can relocate their entities/resources instead of resetting the whole region.
 * Simulation APIs use `inBounds`, which is strictly hexagonal.
 */
export function validateWorldState(state: WorldState): string[] {
  const errors: string[] = [];
  if (state.tiles.length !== state.width * state.height) {
    errors.push("tile count does not match width * height");
  }
  for (const tile of state.tiles) {
    const elevation = tile.elevation;
    if (
      elevation !== undefined &&
      (!Number.isFinite(elevation) || elevation < 0 || elevation > 1)
    ) {
      errors.push(`invalid tile elevation: ${tile.x},${tile.y}`);
    }
  }
  const ids = new Set<string>();
  for (const agent of state.agents) {
    if (ids.has(agent.id)) errors.push(`duplicate agent id: ${agent.id}`);
    ids.add(agent.id);
    if (!inStorageBounds(state, agent.position)) {
      errors.push(`agent out of storage bounds: ${agent.id}`);
    } else {
      const tile = state.tiles[tileIndex(state, agent.position.x, agent.position.y)];
      if (!isPassableTile(tile)) errors.push(`agent on water: ${agent.id}`);
    }
  }
  for (const structure of state.structures) {
    if (ids.has(structure.id)) errors.push(`duplicate structure id: ${structure.id}`);
    ids.add(structure.id);
    if (!inStorageBounds(state, structure.position)) {
      errors.push(`structure out of storage bounds: ${structure.id}`);
    }
  }
  return errors;
}
