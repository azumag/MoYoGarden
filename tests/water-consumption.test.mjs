import test from "node:test";
import assert from "node:assert/strict";

import { createInitialWorld } from "../dist-ts/src/world.js";
import { simulate } from "../dist-ts/src/simulation.js";
import { WorldRuntime } from "../dist-ts/src/runtime.js";
import { applyPopulationMaintenance } from "../dist-ts/src/demography.js";

function noWaterWorld(seed = 3101) {
  const state = createInitialWorld({ seed });
  state.tick = 8_639; // next runtime tick crosses the basal consumption boundary
  for (const agent of state.agents) agent.inventory.water = 0;
  // The initial world has no structures, and stored consumption draws from
  // structure storage — give every faction a stocked camp so food stays secure
  // and only the water deficit applies in these fixtures.
  for (const faction of state.factions) {
    faction.resources.water = 0;
    faction.resources.food = 500;
    state.structures.push({
      id: `fixture-camp-${faction.id}`,
      factionId: faction.id,
      type: "camp",
      position: { x: 3, y: 3 },
      status: "active",
      progress: 6,
      requiredProgress: 6,
      storage: { wood: 0, stone: 0, food: 500, water: 0 },
    });
  }
  return state;
}

test("basal water consumption draws stored water down like food", () => {
  const state = createInitialWorld({ seed: 3102 });
  state.tick = 8_639;
  const faction = state.factions[0];
  // Stock the faction with water in a camp so consumption can draw it.
  const camp = state.structures.find((s) => s.factionId === faction.id && s.type === "camp")
    ?? state.structures.find((s) => s.factionId === faction.id);
  if (camp === undefined) {
    state.structures.push({
      id: "water-store",
      factionId: faction.id,
      type: "camp",
      position: { x: 5, y: 5 },
      status: "active",
      progress: 6,
      requiredProgress: 6,
      storage: { wood: 0, stone: 0, food: 0, water: 0 },
    });
  }
  const store = state.structures.find((s) => s.factionId === faction.id);
  store.storage.water = 50;
  faction.resources.water = 50;
  const before = faction.resources.water;

  const runtime = new WorldRuntime({ state });
  const next = runtime.tick().state;
  const nextFaction = next.factions.find((f) => f.id === faction.id);
  const consumed = before - nextFaction.resources.water;
  assert.ok(consumed > 0, "no water was consumed on the basal cadence");
  const storedAfter = next.structures
    .filter((s) => s.factionId === faction.id)
    .reduce((sum, s) => sum + (s.storage.water ?? 0), 0);
  assert.equal(storedAfter, 50 - consumed, "ledger and stored stock stay consistent");
});

test("water deficit reduces hp and energy, and dehydration can kill", () => {
  const state = noWaterWorld(3103);
  const doomed = state.agents[0];
  doomed.energy = 20;
  doomed.hp = 2;
  delete doomed.task;
  const initialPopulation = state.agents.length;

  const runtime = new WorldRuntime({ state });
  const first = runtime.tick().state;
  const dehydrated = first.agents.find((entry) => entry.id === doomed.id);
  assert.ok(dehydrated);
  assert.equal(dehydrated.hp, 1);
  assert.ok(dehydrated.energy <= 12, `energy should drop by the dehydration cost, got ${dehydrated.energy}`);
  assert.match(dehydrated.status, /dehydrated; basal water deficit/);

  // The basal interval is one compressed day (8,640 ticks); jump directly to
  // the next boundary instead of replaying a full day.
  const aligned = first;
  aligned.tick = 17_279;
  const second = new WorldRuntime({ state: aligned }).tick().state;
  assert.equal(second.agents.some((entry) => entry.id === doomed.id), false);
  assert.equal(second.agents.length, initialPopulation - 1);
  const death = second.events.find((event) => event.kind === "agent_died" && event.agentId === doomed.id);
  assert.ok(death, "death event missing");
  assert.equal(death.data?.cause, "basal_water_deficit");
});

test("food deficit deaths keep their own cause when both deficits exist", () => {
  const state = noWaterWorld(3104);
  for (const agent of state.agents) agent.inventory.food = 0;
  for (const faction of state.factions) {
    faction.resources.food = 0;
    faction.resources.water = 99;
  }
  for (const structure of state.structures) {
    structure.storage.food = 0;
    structure.storage.water = 99;
  }
  const doomed = state.agents[0];
  doomed.hp = 1;
  doomed.energy = 100;
  delete doomed.task;

  const runtime = new WorldRuntime({ state });
  const next = runtime.tick().state;
  const death = next.events.find((event) => event.kind === "agent_died" && event.agentId === doomed.id);
  assert.ok(death, "expected a death");
  assert.equal(death.data?.cause, "basal_food_deficit", "food death must not be misattributed to water");
});

test("recovered hydration clears the dehydrated status", () => {
  const state = createInitialWorld({ seed: 3105 });
  state.tick = 8_640; // direct application must sit on the basal cadence boundary
  const faction = state.factions[0];
  state.structures.push({
    id: "fixture-camp",
    factionId: faction.id,
    type: "camp",
    position: { x: 3, y: 3 },
    status: "active",
    progress: 6,
    requiredProgress: 6,
    storage: { wood: 0, stone: 0, food: 50, water: 50 },
  });
  faction.resources.food = 50;
  faction.resources.water = 50;
  const agent = state.agents[0];
  agent.status = "dehydrated; basal water deficit";
  applyPopulationMaintenance(state);
  assert.equal(agent.status, "recovering from water scarcity");
});

test("autonomous builders plan a well before other buildings", () => {
  const state = createInitialWorld({ seed: 3106 });
  const builder = state.agents.find((a) => a.role === "builder" && a.autonomy);
  assert.ok(builder);
  delete builder.task;
  const faction = state.factions.find((f) => f.id === builder.factionId);
  // Rich enough to afford anything, with a camp already standing.
  faction.resources = { wood: 100, stone: 100, food: 100, water: 0 };
  const builderTile = builder.position;
  state.structures.push({
    id: "fixture-camp",
    factionId: faction.id,
    type: "camp",
    position: { x: builderTile.x + 1, y: builderTile.y },
    status: "active",
    progress: 6,
    requiredProgress: 6,
    storage: { wood: 0, stone: 0, food: 0, water: 0 },
  });
  const runtime = new WorldRuntime({ state });
  const next = runtime.tick().state;
  const planned = next.agents.find((a) => a.id === builder.id);
  assert.equal(planned.task?.type, "build");
  assert.equal(planned.task?.structureType, "well");
});
