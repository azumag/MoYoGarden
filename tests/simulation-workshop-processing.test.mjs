import assert from "node:assert/strict";
import test from "node:test";
import { simulate } from "../dist-ts/src/simulation.js";
import { createInitialWorld } from "../dist-ts/src/world.js";

function baseWorld() {
  const state = createInitialWorld({ seed: 909, width: 16, height: 12 });
  for (const tile of state.tiles) {
    if (tile.terrain === "water") continue;
    tile.terrain = "plain";
    tile.resource = { kind: "food", amount: 1, maxAmount: 1 };
  }
  state.events = [];
  state.processedCommandIds = [];
  state.agents = [];
  return state;
}

function addWorkshop(state, storage, overrides = {}) {
  const workshop = {
    id: "workshop-1",
    factionId: state.factions[0].id,
    type: "workshop",
    position: { x: 8, y: 6 },
    status: "active",
    progress: 13,
    requiredProgress: 13,
    storage,
    ...overrides,
  };
  state.structures.push(workshop);
  return workshop;
}

test("an active workshop converts up to serviceCapacity batches per tick", () => {
  const state = baseWorld();
  addWorkshop(state, { wood: 8, stone: 8, food: 0, water: 0, parts: 0 });
  const next = simulate(state).state;
  const workshop = next.structures.find((structure) => structure.id === "workshop-1");
  // serviceCapacity 3 batches: 3x (2 wood + 2 stone) -> 3x 4 parts
  assert.equal(workshop.storage.wood, 8 - 6);
  assert.equal(workshop.storage.stone, 8 - 6);
  assert.equal(workshop.storage.parts, 12);
});

test("conversion stops when raw stock runs short", () => {
  const state = baseWorld();
  addWorkshop(state, { wood: 3, stone: 8, food: 0, water: 0, parts: 0 });
  const next = simulate(state).state;
  const workshop = next.structures.find((structure) => structure.id === "workshop-1");
  assert.equal(workshop.storage.wood, 3 - 2);
  assert.equal(workshop.storage.stone, 8 - 2);
  assert.equal(workshop.storage.parts, 4);
});

test("a workshop still under construction does not convert", () => {
  const state = baseWorld();
  addWorkshop(state, { wood: 8, stone: 8, food: 0, water: 0, parts: 0 }, { status: "building" });
  const next = simulate(state).state;
  const workshop = next.structures.find((structure) => structure.id === "workshop-1");
  assert.equal(workshop.storage.wood, 8);
  assert.equal(workshop.storage.parts, 0);
});

test("construction pays parts to cover a wood deficit but never substitutes sufficient raw stock", () => {
  const state = baseWorld();
  const faction = state.factions[0];
  // camp cost: wood 8, stone 4. Faction holds wood 6 + parts 3 -> deficit 2
  // covered by 2 parts, 1 part left over.
  faction.resources = { wood: 6, stone: 10, food: 0, water: 0, parts: 3 };
  addWorkshop(state, { wood: 0, stone: 0, food: 0, water: 0, parts: 0 });
  const builder = structuredClone(state.factions[0] && {
    id: "builder-1",
  });
  void builder;
  const agent = {
    ...structuredClone(createInitialWorld({ seed: 909, width: 16, height: 12 }).agents[0]),
    id: "builder-1",
    factionId: faction.id,
    position: { x: 4, y: 4 },
    autonomy: false,
    energy: 100,
    inventory: { wood: 0, stone: 0, food: 0, water: 0, parts: 0 },
  };
  delete agent.task;
  agent.task = {
    source: "external",
    issuedAtTick: state.tick,
    type: "build",
    structureType: "camp",
    target: { x: 4, y: 4 },
  };
  state.agents = [agent];
  const next = simulate(state).state;
  const started = next.events.find((event) => event.kind === "construction_started");
  assert.ok(started, "construction should start with parts coverage");
  const after = next.factions.find((entry) => entry.id === faction.id);
  // wood: 6 - 6 = 0 (adjusted cost 6 after 2 parts coverage), stone 10 - 4 = 6,
  // parts: 3 - 2 = 1
  assert.equal(after.resources.wood, 0);
  assert.equal(after.resources.stone, 6);
  assert.equal(after.resources.parts, 1);
});

test("construction with sufficient raw stock never touches parts", () => {
  const state = baseWorld();
  const faction = state.factions[0];
  faction.resources = { wood: 20, stone: 10, food: 0, water: 0, parts: 3 };
  addWorkshop(state, { wood: 0, stone: 0, food: 0, water: 0, parts: 0 });
  const agent = {
    ...structuredClone(createInitialWorld({ seed: 909, width: 16, height: 12 }).agents[0]),
    id: "builder-1",
    factionId: faction.id,
    position: { x: 4, y: 4 },
    autonomy: false,
    energy: 100,
    inventory: { wood: 0, stone: 0, food: 0, water: 0, parts: 0 },
  };
  delete agent.task;
  agent.task = {
    source: "external",
    issuedAtTick: state.tick,
    type: "build",
    structureType: "camp",
    target: { x: 4, y: 4 },
  };
  state.agents = [agent];
  const next = simulate(state).state;
  const after = next.factions.find((entry) => entry.id === faction.id);
  assert.equal(after.resources.wood, 20 - 8);
  assert.equal(after.resources.parts, 3);
});

test("construction fails when even parts cannot cover the deficit", () => {
  const state = baseWorld();
  const faction = state.factions[0];
  faction.resources = { wood: 0, stone: 0, food: 0, water: 0, parts: 1 };
  addWorkshop(state, { wood: 0, stone: 0, food: 0, water: 0, parts: 0 });
  const agent = {
    ...structuredClone(createInitialWorld({ seed: 909, width: 16, height: 12 }).agents[0]),
    id: "builder-1",
    factionId: faction.id,
    position: { x: 4, y: 4 },
    autonomy: false,
    energy: 100,
    inventory: { wood: 0, stone: 0, food: 0, water: 0, parts: 0 },
  };
  delete agent.task;
  agent.task = {
    source: "external",
    issuedAtTick: state.tick,
    type: "build",
    structureType: "camp",
    target: { x: 4, y: 4 },
  };
  state.agents = [agent];
  const next = simulate(state).state;
  const started = next.events.find((event) => event.kind === "construction_started");
  assert.equal(started, undefined);
});
