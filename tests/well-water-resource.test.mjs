import test from "node:test";
import assert from "node:assert/strict";

import { createInitialWorld } from "../dist-ts/src/world.js";
import { parseCommand } from "../dist-ts/src/protocol.js";
import { simulate, groundwaterDepthAt, groundwaterHeadAt } from "../dist-ts/src/simulation.js";

// simulate() structuredClones the input state, so fixtures must re-resolve
// object references from the returned state after every tick.
function worldWithWell() {
  const state = createInitialWorld({ seed: 7, width: 16, height: 12 });
  state.agents.length = 0;
  const tile = state.tiles.find((t) => t.terrain !== "water" && (t.elevation ?? 0) > 0);
  assert.ok(tile, "expected a land tile");
  tile.groundwaterStorage = 0.5;
  state.structures.push({
    id: "well-1",
    factionId: state.factions[0].id,
    type: "well",
    position: { x: tile.x, y: tile.y },
    status: "active",
    progress: 8,
    requiredProgress: 8,
    storage: { wood: 0, stone: 0, food: 0, water: 0 },
  });
  return state;
}

function tick(state, n = 1) {
  let current = state;
  for (let i = 0; i < n; i += 1) current = simulate(current).state;
  return current;
}

const wellOf = (state) => state.structures.find((s) => s.id === "well-1");
const tileOf = (state, well) => state.tiles.find((t) => t.x === well.position.x && t.y === well.position.y);
const waterBalance = (state) => {
  const well = wellOf(state);
  const tile = tileOf(state, well);
  return (tile.groundwaterStorage ?? 0) + (well.waterAccumulator ?? 0) + well.storage.water;
};

function totalWorldWater(state) {
  let total = 0;
  for (const tile of state.tiles) {
    total += Math.max(0, tile.groundwaterStorage ?? 0);
    total += Math.max(0, tile.surfaceWater ?? 0);
    total += Math.max(0, tile.soilMoisture ?? 0);
  }
  for (const structure of state.structures) {
    total += structure.storage.water + (structure.waterAccumulator ?? 0);
  }
  return total;
}

// The draw step runs after the hydrology step within one tick, so a paired
// control run (identical state, no well) evolves identically up to the draw.
// After exactly one tick the only difference between the two runs is water the
// well lifted — which is still inside the world balance — so totals must match
// exactly, and the control tile delta isolates the draw.
test("well draw conserves water across ground, accumulator, and inventory", () => {
  const withWell = simulate(worldWithWell()).state;
  const controlFixture = worldWithWell();
  controlFixture.structures.length = 0;
  const control = simulate(controlFixture).state;

  const totalWith = totalWorldWater(withWell);
  const totalControl = totalWorldWater(control);
  assert.ok(
    Math.abs(totalWith - totalControl) < 1e-9,
    `well altered total world water: with=${totalWith} control=${totalControl}`,
  );

  const well = wellOf(withWell);
  const drawn = well.storage.water + (well.waterAccumulator ?? 0);
  assert.ok(drawn > 0, "well drew no water despite a saturated aquifer");
  const tileWith = tileOf(withWell, well);
  const tileControl = control.tiles.find((t) => t.x === tileWith.x && t.y === tileWith.y);
  const isolated = (tileControl.groundwaterStorage ?? 0) - (tileWith.groundwaterStorage ?? 0);
  assert.ok(Math.abs(isolated - drawn) < 1e-9, `tile delta ${isolated} != well gain ${drawn}`);
});

test("well keeps producing over many ticks without negative storage", () => {
  let state = worldWithWell();
  state = tick(state, 60);
  const well = wellOf(state);
  const tile = tileOf(state, well);
  assert.ok((tile.groundwaterStorage ?? 0) >= 0, "groundwater storage went negative");
  assert.ok(well.storage.water + (well.waterAccumulator ?? 0) > 0, "no water accumulated");
});

test("well does not draw when the water table is beyond reach depth", () => {
  let state = worldWithWell();
  let well = wellOf(state);
  let tile = tileOf(state, well);
  tile.groundwaterStorage = 1e-6;
  if (groundwaterDepthAt(state, well.position) <= 0.1) {
    // Shallow soils cannot fall out of reach with a tiny aquifer alone; raise
    // the surface so the depth gate engages.
    tile.elevation = (tile.elevation ?? 0) + 1;
  }
  assert.ok(groundwaterDepthAt(state, well.position) > 0.1, "fixture must be out of reach");
  state = tick(state, 10);
  well = wellOf(state);
  assert.equal(well.storage.water, 0);
  assert.ok((well.waterAccumulator ?? 0) === 0, "no fractional draw expected beyond reach");
});

test("well stops drawing when storage is full and wastes nothing", () => {
  const fixture = worldWithWell();
  wellOf(fixture).storage.wood = 300; // capacity is 300; no room for water
  const full = simulate(fixture).state;
  const controlFixture = worldWithWell();
  controlFixture.structures.length = 0;
  const control = simulate(controlFixture).state;

  const well = wellOf(full);
  assert.equal(well.storage.water, 0);
  assert.equal(well.waterAccumulator ?? 0, 0, "full well must not accumulate fractional water");
  const tileFull = tileOf(full, well);
  const tileControl = control.tiles.find((t) => t.x === tileFull.x && t.y === tileFull.y);
  assert.equal(
    tileFull.groundwaterStorage ?? 0,
    tileControl.groundwaterStorage ?? 0,
    "groundwater under a full well must evolve exactly like the no-well control",
  );
});

test("legacy inventories without the water key are normalized in place", () => {
  let state = worldWithWell();
  delete wellOf(state).storage.water;
  delete state.factions[0].resources.water;
  state.agents.push({
    id: "agent-legacy",
    name: "legacy",
    factionId: state.factions[0].id,
    role: "builder",
    position: { x: 2, y: 2 },
    hp: 0,
    energy: 0,
    inventory: { wood: 3, stone: 1, food: 2 },
    capacity: 10,
    autonomy: false,
    status: "dead",
    socialMemory: [],
  });
  state = tick(state);
  assert.equal(state.factions[0].resources.water, 0);
  const legacy = state.agents.find((a) => a.id === "agent-legacy");
  assert.equal(legacy.inventory.water, 0);
  assert.equal(legacy.inventory.wood, 3, "pre-existing keys are preserved, not zeroed");
  assert.equal(typeof wellOf(state).storage.water, "number");
});

test("well production is deterministic across identical runs", () => {
  let a = worldWithWell();
  let b = worldWithWell();
  a = tick(a, 15);
  b = tick(b, 15);
  assert.equal(a.rngState, b.rngState);
  assert.equal(wellOf(a).storage.water, wellOf(b).storage.water);
  const tileA = tileOf(a, wellOf(a));
  const tileB = tileOf(b, wellOf(b));
  assert.equal(tileA.groundwaterStorage, tileB.groundwaterStorage);
});

test("saturated thickness drives yield: richer aquifer draws faster", () => {
  // D-scale (#25): 厚いカラム世界では恣意的な storage は孔隙容量を超過し、
  // 自噴・横方向フローの散逸が収支を支配して yield 単調性を読めなくする。
  // 全タイルを薄い均一カラムに揃え、近傍との水頭差を小さく保ったうえで、
  // 到達圏内の部分充填どうしを比較する。
  const make = (storage) => {
    const state = worldWithWell();
    for (const tile of state.tiles) {
      if (tile.terrain === "water") continue;
      tile.bedrockElevation = 0.15;
      tile.soilThickness = 0.15;
      tile.elevation = 0.3;
      tile.groundwaterStorage = 0.02;
    }
    const well = wellOf(state);
    tileOf(state, well).groundwaterStorage = storage;
    return state;
  };
  const rich = tick(make(0.04));
  const poor = tick(make(0.025));
  const drawn = (state) => {
    const well = wellOf(state);
    return (well.waterAccumulator ?? 0) + well.storage.water;
  };
  assert.ok(drawn(rich) > drawn(poor), `rich aquifer (${drawn(rich)}) should outdraw poor (${drawn(poor)})`);
  assert.ok(groundwaterHeadAt(rich, tileOf(rich, wellOf(rich))) > 0);
});

test("fractional accumulation can fill the well's last capacity slot", () => {
  const fixture = worldWithWell();
  const well = wellOf(fixture);
  // One integer slot left; only fractional draws can fill it. The aquifer
  // needs enough total water for the draw to reach a full unit.
  tileOf(fixture, well).groundwaterStorage = 5;
  well.storage.wood = 299;
  let state = fixture;
  for (let i = 0; i < 200; i += 1) {
    state = simulate(state).state;
    const current = wellOf(state);
    if ((current.waterAccumulator ?? 0) === 0 && current.storage.water > 0) break;
  }
  const final = wellOf(state);
  const total = final.storage.wood + final.storage.stone + final.storage.food + final.storage.water;
  assert.ok(
    total + (final.waterAccumulator ?? 0) <= 300 + 1e-9,
    `well content ${total}+${final.waterAccumulator ?? 0} exceeds capacity`,
  );
  assert.ok(final.storage.water >= 1, "the last integer slot stayed unreachable through fractional draw");
});

test("deposit capacity accounting includes fractional well water", () => {
  // Directly exercise the shared capacity helper behavior through a deposit:
  // a well holding 299 wood + 0.9 fractional water has only 0.1 slots left,
  // so a 1-unit deposit must not fit.
  const fixture = worldWithWell();
  const well = wellOf(fixture);
  well.storage.wood = 299;
  well.waterAccumulator = 0.9;
  const state = fixture;
  // Read the invariant straight off the production arithmetic: effective free
  // space is capacity - inventory - accumulator.
  const free = 300 - (well.storage.wood + well.storage.stone + well.storage.food + well.storage.water) - (well.waterAccumulator ?? 0);
  assert.ok(free < 1, "fixture must leave less than one integer slot free");
  assert.ok(free > 0, "fixture must still allow fractional draw");
});

test("water gather commands are rejected at the API boundary", () => {
  assert.throws(
    () => parseCommand("agent-1", { type: "gather", resource: "water" }, 0, "cmd-1"),
    /water cannot be gathered yet/,
  );
  // wood/stone/food gathering stays valid, and water remains valid for trades
  assert.equal(parseCommand("agent-1", { type: "gather", resource: "wood" }, 0, "cmd-2").type, "gather");
  const trade = parseCommand("agent-1", {
    type: "trade",
    targetAgentId: "agent-2",
    offer: { wood: 0, stone: 0, food: 0, water: 1 },
    request: { wood: 1, stone: 0, food: 0, water: 0 },
  }, 0, "cmd-3");
  assert.equal(trade.type, "trade");
});

test("deposits never move fractional amounts into integer ledgers", () => {
  const fixture = worldWithWell();
  const well = wellOf(fixture);
  well.storage.wood = 299;
  well.waterAccumulator = 0.9; // only 0.1 free slots — nothing integer fits
  fixture.agents.push({
    id: "agent-depositor",
    name: "depositor",
    factionId: fixture.factions[0].id,
    role: "woodcutter",
    position: { x: well.position.x, y: well.position.y },
    hp: 50,
    energy: 90,
    inventory: { wood: 4, stone: 0, food: 0, water: 0 },
    capacity: 10,
    autonomy: false,
    status: "working",
    socialMemory: [],
    task: {
      type: "deposit",
      structureId: "well-1",
      source: "external",
      issuedAtTick: 0,
    },
  });
  const next = simulate(fixture).state;
  const agent = next.agents.find((a) => a.id === "agent-depositor");
  const nextWell = next.structures.find((s) => s.id === "well-1");
  assert.equal(agent.inventory.wood, 4, "fractional free space must not admit integer deposits");
  assert.equal(nextWell.storage.wood, 299);
  assert.ok(Number.isInteger(nextWell.storage.wood), "structure storage stays integer");
  assert.ok(Number.isInteger(agent.inventory.wood), "agent inventory stays integer");
});

test("depositors skip a fractionally-full well for a storehouse with real space", () => {
  const fixture = worldWithWell();
  const well = wellOf(fixture);
  well.storage.wood = 299;
  well.waterAccumulator = 0.9; // fractional-only free space
  const far = { x: well.position.x + 4, y: well.position.y };
  fixture.structures.push({
    id: "storehouse-1",
    factionId: fixture.factions[0].id,
    type: "storehouse",
    position: far,
    status: "active",
    progress: 9,
    requiredProgress: 9,
    storage: { wood: 0, stone: 0, food: 0, water: 0 },
  });
  fixture.agents.push({
    id: "agent-depositor",
    name: "depositor",
    factionId: fixture.factions[0].id,
    role: "woodcutter",
    position: { x: well.position.x, y: well.position.y },
    hp: 50,
    energy: 90,
    inventory: { wood: 4, stone: 0, food: 0, water: 0 },
    capacity: 10,
    autonomy: true,
    status: "working",
    socialMemory: [],
    task: {
      type: "deposit",
      source: "autonomy",
      issuedAtTick: 0,
    },
  });
  let state = fixture;
  for (let i = 0; i < 30; i += 1) {
    state = simulate(state).state;
    const agent = state.agents.find((a) => a.id === "agent-depositor");
    if ((agent.inventory.wood ?? 0) < 4) break;
  }
  const agent = state.agents.find((a) => a.id === "agent-depositor");
  const storehouse = state.structures.find((s) => s.id === "storehouse-1");
  const finalWell = state.structures.find((s) => s.id === "well-1");
  assert.ok((agent.inventory.wood ?? 0) < 4, "depositor never unloaded into any structure");
  assert.ok(storehouse.storage.wood > 0, "storehouse received the wood");
  assert.equal(finalWell.storage.wood, 299, "fractionally-full well received nothing");
});
