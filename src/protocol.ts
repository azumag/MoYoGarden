import { hexGridDistance } from "./hex-grid.js";

export const RESOURCE_KINDS = ["wood", "stone", "food", "water", "parts"] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];

export const TERRAIN_KINDS = ["plain", "forest", "hill", "water"] as const;
export type TerrainKind = (typeof TERRAIN_KINDS)[number];

export const STRUCTURE_TYPES = ["camp", "storehouse", "market", "workshop", "well"] as const;
export type StructureType = (typeof STRUCTURE_TYPES)[number];

export const AGENT_ROLES = [
  "builder",
  "woodcutter",
  "miner",
  "forager",
  "scout",
  "trader",
] as const;
export type AgentRole = (typeof AGENT_ROLES)[number];

export interface GridPosition {
  x: number;
  y: number;
}

export type Inventory = Record<ResourceKind, number>;

export interface ResourceDeposit {
  kind: ResourceKind;
  amount: number;
  maxAmount: number;
}

export interface Tile {
  x: number;
  y: number;
  terrain: TerrainKind;
  elevation?: number;
  bedrockElevation?: number;
  soilThickness?: number;
  soilMoisture?: number;
  soilMoistureOverflow?: number;
  groundwaterStorage?: number;
  surfaceWater?: number;
  flowTo?: GridPosition;
  drainage?: number;
  erosionPressure?: number;
  resource?: ResourceDeposit;
}

export interface Faction {
  id: string;
  name: string;
  color: string;
  resources: Inventory;
  credits: number;
  // Optional monotonic counter for lineage-born display names. It keeps issued
  // names from being reused after a death without a schemaVersion bump; legacy
  // saves omit it and seed it once from the live population and names.
  birthSequence?: number;
}

export interface AgentTaskBase {
  source: "autonomy" | "external";
  issuedAtTick: number;
  expiresAtTick?: number;
}

export interface MoveTask extends AgentTaskBase {
  type: "move";
  target: GridPosition;
}

export interface GatherTask extends AgentTaskBase {
  type: "gather";
  resource: ResourceKind;
  target?: GridPosition;
}

export interface BuildTask extends AgentTaskBase {
  type: "build";
  structureType: StructureType;
  target?: GridPosition;
  structureId?: string;
  settlementPreviousRegionId?: string;
}

export interface DepositTask extends AgentTaskBase {
  type: "deposit";
  structureId?: string;
}

export interface TradeTask extends AgentTaskBase {
  type: "trade";
  targetAgentId: string;
  offer: Inventory;
  request: Inventory;
  // Source-local hints used only while an autonomous trader approaches a known
  // neighboring owner. They are optional for persisted-state compatibility and
  // are stripped/re-resolved whenever ownership crosses a region boundary.
  routeRegionId?: string;
  routeTarget?: GridPosition;
  // Bounded allowance for routed handoffs whose immediate destination is not
  // the final counterparty owner. Multi-hop routes set this explicitly and each
  // target-absent attach decrements it. Direct one-hop trades still get the
  // legacy single stale-owner retry when this optional field is absent.
  handoffRetryBudget?: number;
}

export type AgentTask = MoveTask | GatherTask | BuildTask | DepositTask | TradeTask;

export type AgentLifeStage = "infant" | "juvenile" | "adult" | "elder";
export type ReproductiveRole = "gestational" | "partner";

export interface AgentHeritableTraits {
  // Multipliers stay close to 1 so inheritance can shape long-term population
  // differences without overwhelming food, role, or settlement constraints.
  vitality: number;
  carryingCapacity: number;
}

export interface AgentPregnancy {
  partnerId: string;
  conceivedAtTick: number;
  dueAtTick: number;
  // Snapshot the partner side of inheritance at conception so a later region
  // handoff or death cannot erase biological causality before birth.
  partnerTraits?: AgentHeritableTraits;
  // The same conception-time snapshot covers the partner side of the child's
  // lineage: generation for max()+1 derivation and the partner's parents for
  // grandparent recording. Absent on pregnancies persisted before lineage.
  partnerGeneration?: number;
  partnerParents?: [string, string];
}

export interface AgentSocialMemory {
  agentId: string;
  familiarity: number;
  lastInteractionTick: number;
}

export interface AgentLineage {
  // Biological generation: 0 for founders and persisted residents that predate
  // lineage; lineage-born agents get max(parent generations) + 1 at birth.
  generation: number;
  // Bounded biological-grandparent identities (at most 4), stored in
  // world-global form, deduplicated and sorted so the record is fixed at
  // birth and stays stable across ownership handoffs and ancestor death.
  grandparents: string[];
}

export interface Agent {
  id: string;
  name: string;
  factionId: string;
  role: AgentRole;
  position: GridPosition;
  hp: number;
  energy: number;
  capacity: number;
  inventory: Inventory;
  autonomy: boolean;
  goal: string;
  status: string;
  // Optional demographic state keeps persisted schemaVersion=1 worlds readable.
  // Existing residents without these fields are treated as adult founders.
  birthTick?: number;
  lifeStage?: AgentLifeStage;
  reproductiveRole?: ReproductiveRole;
  // Optional for schemaVersion=1 compatibility. Founders without the field use
  // neutral 1.0 multipliers; lineage-born agents receive bounded inherited values.
  heritableTraits?: AgentHeritableTraits;
  parents?: [string, string];
  // Optional bounded lineage record. Written once at birth and carried across
  // handoff; absent on founders and persisted residents that predate it.
  lineage?: AgentLineage;
  pregnancy?: AgentPregnancy;
  lastBirthTick?: number;
  // Bounded low-level relationship memory survives event-log truncation while
  // keeping old schemaVersion=1 residents readable when the field is absent.
  socialMemory?: AgentSocialMemory[];
  settlementMigrationOriginRegionId?: string;
  // Optional bounded family-migration goal. It carries only a region identity,
  // never a source-local coordinate or structure ID, so ownership handoff can
  // safely preserve it across intermediate regions without a schema bump.
  settlementFamilyTargetRegionId?: string;
  // Fractional surface water gathered but not yet consolidated into the integer
  // inventory. Same pattern as the well's waterAccumulator: fractional water in
  // transit here still counts toward the world water balance. Optional for
  // schemaVersion=1 compatibility (absent means zero).
  waterAccumulator?: number;
  task?: AgentTask;
}

export interface Structure {
  id: string;
  factionId: string;
  type: StructureType;
  position: GridPosition;
  status: "building" | "active";
  progress: number;
  requiredProgress: number;
  storage: Inventory;
  // Fractional drawn water not yet consolidated into the integer inventory.
  // Kept outside `storage` so the inventory integer contract is preserved while
  // groundwater draw rates stay continuous; water in transit here still counts
  // toward the world water balance (it is neither ground nor inventory).
  waterAccumulator?: number;
}

export type EventKind =
  | "world_started"
  | "command_accepted"
  | "command_rejected"
  | "resource_gathered"
  | "resource_depleted"
  | "resources_deposited"
  | "construction_started"
  | "construction_progress"
  | "construction_completed"
  | "trade_completed"
  | "trade_failed"
  | "agent_moved"
  | "agent_conversation"
  | "agent_died"
  | "pregnancy_lost"
  | "autonomy_changed"
  | "goal_changed";

export type AgentDeathCause = "natural_lifespan" | "basal_food_deficit" | "basal_water_deficit" | "starvation";

// Pregnancy loss is recorded on the gestational parent rather than on a fetus
// agent (none exists before birth). `outcome` is the classification entry point;
// only a gestational parent's death terminates gestation today.
export type PregnancyLossOutcome = "gestational_parent_died";

export interface WorldEvent {
  id: string;
  tick: number;
  kind: EventKind;
  message: string;
  agentId?: string;
  factionId?: string;
  position?: GridPosition;
  data?: Record<string, unknown>;
}

export interface WorldState {
  schemaVersion: 1;
  worldId: string;
  regionId: string;
  revision: number;
  tick: number;
  seed: number;
  rngState: number;
  width: number;
  height: number;
  tiles: Tile[];
  factions: Faction[];
  agents: Agent[];
  structures: Structure[];
  events: WorldEvent[];
  processedCommandIds: string[];
}

export interface PublicAgent {
  id: string;
  name: string;
  factionId: string;
  role: AgentRole;
  position: GridPosition;
  hp: number;
  status: string;
  autonomy: boolean;
  goal: string;
}

export interface Perception {
  tick: number;
  revision: number;
  regionId: string;
  radius: number;
  self: Agent;
  faction: Faction;
  visibleTiles: Tile[];
  visibleAgents: PublicAgent[];
  visibleStructures: Structure[];
  recentEvents: WorldEvent[];
  rules: {
    passableTerrain: TerrainKind[];
    inventoryCapacity: number;
    commandTypes: CommandType[];
  };
}

export const COMMAND_TYPES = [
  "move",
  "gather",
  "build",
  "deposit",
  "trade",
  "set_autonomy",
  "set_goal",
  "clear_task",
] as const;
export type CommandType = (typeof COMMAND_TYPES)[number];

export interface CommandBase {
  id: string;
  agentId: string;
  submittedAtTick: number;
  type: CommandType;
}

export interface MoveCommand extends CommandBase {
  type: "move";
  target: GridPosition;
}

export interface GatherCommand extends CommandBase {
  type: "gather";
  resource: ResourceKind;
  target?: GridPosition;
}

export interface BuildCommand extends CommandBase {
  type: "build";
  structureType: StructureType;
  target: GridPosition;
}

export interface DepositCommand extends CommandBase {
  type: "deposit";
  structureId?: string;
}

export interface TradeCommand extends CommandBase {
  type: "trade";
  targetAgentId: string;
  offer: Inventory;
  request: Inventory;
}

export interface SetAutonomyCommand extends CommandBase {
  type: "set_autonomy";
  enabled: boolean;
}

export interface SetGoalCommand extends CommandBase {
  type: "set_goal";
  goal: string;
}

export interface ClearTaskCommand extends CommandBase {
  type: "clear_task";
}

export type WorldCommand =
  | MoveCommand
  | GatherCommand
  | BuildCommand
  | DepositCommand
  | TradeCommand
  | SetAutonomyCommand
  | SetGoalCommand
  | ClearTaskCommand;

export interface CommandReceipt {
  accepted: boolean;
  commandId: string;
  tick: number;
  reason?: string;
}

export interface SimulationConfig {
  eventLimit: number;
  commandHistoryLimit: number;
  resourceRegrowthInterval: number;
  externalTaskTtl: number;
  /** Optional test/runtime hook for Phase 4 uplift rate derivation; non-persistent. */
  upliftRateAt?: (state: any, tile: any) => number;
}

export const DEFAULT_SIMULATION_CONFIG: SimulationConfig = {
  eventLimit: 300,
  commandHistoryLimit: 1_000,
  resourceRegrowthInterval: 30,
  externalTaskTtl: 120,
};

// Per-building-type capacities. `work` is the total construction progress a
// structure needs; `workCapacity` is how much of that progress a single
// structure can absorb per tick, so a crew larger than its work capacity
// stacks on one hex without finishing the building any faster. `storageCapacity`
// is the physical resource space the finished structure provides.
export const BUILD_RECIPES: Record<
  StructureType,
  {
    cost: Inventory;
    work: number;
    workCapacity: number;
    storageCapacity: number;
    // #24: 住宅容量。active 建物が提供する収容人口。妊娠は勢力人口が
    // 住宅容量に達すると停止する（出生そのものは止めない）。
    housingCapacity: number;
    // #24: サービス容量。建物を同時に利用できる BOT 数の目安で、
    // deposit スループットと目的地リバランスの混雑判定をタイプ別にする。
    serviceCapacity: number;
  }
> = {
  camp: {
    cost: { wood: 8, stone: 4, food: 0, water: 0 , parts: 0 },
    work: 6,
    workCapacity: 2,
    storageCapacity: 120,
    housingCapacity: 12,
    serviceCapacity: 6,
  },
  storehouse: {
    cost: { wood: 14, stone: 8, food: 0, water: 0 , parts: 0 },
    work: 9,
    workCapacity: 3,
    storageCapacity: 500,
    housingCapacity: 2,
    serviceCapacity: 4,
  },
  market: {
    cost: { wood: 12, stone: 10, food: 4, water: 0 , parts: 0 },
    work: 11,
    workCapacity: 3,
    storageCapacity: 250,
    housingCapacity: 4,
    serviceCapacity: 5,
  },
  workshop: {
    cost: { wood: 10, stone: 14, food: 2, water: 0 , parts: 0 },
    work: 13,
    workCapacity: 4,
    storageCapacity: 200,
    housingCapacity: 2,
    serviceCapacity: 3,
  },
  well: {
    cost: { wood: 6, stone: 10, food: 0, water: 0 , parts: 0 },
    work: 8,
    workCapacity: 2,
    storageCapacity: 300,
    housingCapacity: 0,
    serviceCapacity: 2,
  },
};

export function emptyInventory(): Inventory {
  const inventory = {} as Record<ResourceKind, number>;
  for (const kind of RESOURCE_KINDS) inventory[kind] = 0;
  return inventory;
}

export function inventoryTotal(inventory: Inventory): number {
  return RESOURCE_KINDS.reduce((sum, kind) => sum + (inventory[kind] ?? 0), 0);
}

export function cloneInventory(inventory: Inventory): Inventory {
  const clone = {} as Record<ResourceKind, number>;
  for (const kind of RESOURCE_KINDS) clone[kind] = inventory[kind] ?? 0;
  return clone;
}

export function publicAgent(agent: Agent): PublicAgent {
  return {
    id: agent.id,
    name: agent.name,
    factionId: agent.factionId,
    role: agent.role,
    position: { ...agent.position },
    hp: agent.hp,
    status: agent.status,
    autonomy: agent.autonomy,
    goal: agent.goal,
  };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

function parsePosition(value: unknown, field: string): GridPosition {
  if (!isRecord(value) || !isInteger(value.x) || !isInteger(value.y)) {
    throw new Error(`${field} must be an object with integer x and y`);
  }
  return { x: value.x, y: value.y };
}

function parseInventory(value: unknown, field: string): Inventory {
  if (!isRecord(value)) {
    throw new Error(`${field} must be an object`);
  }
  const inventory = emptyInventory();
  for (const kind of RESOURCE_KINDS) {
    const amount = value[kind] ?? 0;
    if (!isInteger(amount) || amount < 0) {
      throw new Error(`${field}.${kind} must be a non-negative integer`);
    }
    inventory[kind] = amount;
  }
  return inventory;
}

function enumValue<T extends readonly string[]>(
  values: T,
  value: unknown,
  field: string,
): T[number] {
  if (typeof value !== "string" || !values.includes(value)) {
    throw new Error(`${field} must be one of: ${values.join(", ")}`);
  }
  return value as T[number];
}

export function parseCommand(
  agentId: string,
  raw: unknown,
  tick: number,
  generatedId: string,
): WorldCommand {
  if (!isRecord(raw)) {
    throw new Error("command body must be a JSON object");
  }

  const type = enumValue(COMMAND_TYPES, raw.type, "type");
  const id =
    typeof raw.id === "string" && raw.id.trim().length > 0
      ? raw.id.trim().slice(0, 120)
      : generatedId;
  const base = { id, agentId, submittedAtTick: tick };

  switch (type) {
    case "move":
      return { ...base, type, target: parsePosition(raw.target, "target") };
    case "gather": {
      const resource = enumValue(RESOURCE_KINDS, raw.resource, "resource");
      // Water is a storable/tradable resource but has no gatherable source yet:
      // deposits only ever generate as wood/stone/food, and surface-water or
      // well collection is follow-up work. Accepting the command would queue a
      // task that can only die as "no water known", so reject it at the boundary.
      if (resource === "water") {
        throw new Error("water cannot be gathered yet");
      }
      if (raw.target === undefined) {
        return { ...base, type, resource };
      }
      return {
        ...base,
        type,
        resource,
        target: parsePosition(raw.target, "target"),
      };
    }
    case "build":
      return {
        ...base,
        type,
        structureType: enumValue(STRUCTURE_TYPES, raw.structureType, "structureType"),
        target: parsePosition(raw.target, "target"),
      };
    case "deposit":
      return typeof raw.structureId === "string"
        ? { ...base, type, structureId: raw.structureId }
        : { ...base, type };
    case "trade":
      if (typeof raw.targetAgentId !== "string" || raw.targetAgentId.length === 0) {
        throw new Error("targetAgentId must be a non-empty string");
      }
      return {
        ...base,
        type,
        targetAgentId: raw.targetAgentId,
        offer: parseInventory(raw.offer, "offer"),
        request: parseInventory(raw.request, "request"),
      };
    case "set_autonomy":
      if (typeof raw.enabled !== "boolean") {
        throw new Error("enabled must be a boolean");
      }
      return { ...base, type, enabled: raw.enabled };
    case "set_goal":
      if (typeof raw.goal !== "string" || raw.goal.trim().length === 0) {
        throw new Error("goal must be a non-empty string");
      }
      return { ...base, type, goal: raw.goal.trim().slice(0, 240) };
    case "clear_task":
      return { ...base, type };
  }
}

export function positionKey(position: GridPosition): string {
  return `${position.x},${position.y}`;
}

export function samePosition(a: GridPosition, b: GridPosition): boolean {
  return a.x === b.x && a.y === b.y;
}

/** @deprecated The local grid is axial hex now; retained as a compatibility name. */
export function manhattanDistance(a: GridPosition, b: GridPosition): number {
  return hexGridDistance(a, b);
}
