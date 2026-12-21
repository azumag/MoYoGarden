import test from "node:test";
import assert from "node:assert/strict";

import { createInitialWorld } from "../dist-ts/src/world.js";
import { simulate } from "../dist-ts/src/simulation.js";

// Wells are water production infrastructure: their storage is reserved for
// drawn water. Depositing wood/stone/food into a well would crowd out water
// production entirely (Devin Review #105).
function fixture() {
  const state = createInitialWorld({ seed: 6601, width: 24, height: 16 });
  for (const tile of state.tiles) {
    if (tile.terrain !== "water") tile.terrain = "plain";
  }
  state.structures = [];
  state.events = [];
  const center = state.tiles.find((tile) => {
    const cx = Math.floor((state.width - 1) / 2);
    const cy = Math.floor((state.height - 1) / 2);
    return tile.x === cx && tile.y === cy;
  });
  center.terrain = "plain";
  const well = {
    id: "dep-well",
    factionId: state.agents[0].factionId,
    type: "well",
    position: { x: center.x, y: center.y },
    status: "active",
    progress: 8,
    requiredProgress: 8,
    storage: { wood: 0, stone: 0, food: 0, water: 0 },
  };
  state.structures.push(well);
  const agent = state.agents[0];
  state.agents = [agent];
  agent.position = { x: center.x, y: center.y };
  agent.energy = 100;
  agent.capacity = 20;
  agent.inventory = { wood: 5, stone: 3, food: 2, water: 4 };
  agent.autonomy = false;
  agent.task = {
    source: "external",
    issuedAtTick: state.tick,
    type: "deposit",
    structureId: well.id,
  };
  return state;
}

test("deposits never move wood, stone, or food into a well", () => {
  const state = fixture();
  const faction = state.factions.find((f) => f.id === state.agents[0].factionId);
  const waterBefore = faction.resources.water ?? 0;
  const next = simulate(state).state;
  const well = next.structures.find((s) => s.id === "dep-well");
  assert.equal(well.storage.wood, 0, "wood must not enter well storage");
  assert.equal(well.storage.stone, 0, "stone must not enter well storage");
  assert.equal(well.storage.food, 0, "food must not enter well storage");
  assert.ok(well.storage.water > 0, "water deposits into wells stay valid");
  const agent = next.agents[0];
  assert.equal(agent.inventory.water, 4 - well.storage.water);
  // the agent keeps the materials the well refused
  assert.ok(agent.inventory.wood > 0 || agent.inventory.stone > 0 || agent.inventory.food > 0);
  const nextFaction = next.factions.find((f) => f.id === faction.id);
  assert.equal((nextFaction.resources.water ?? 0) - waterBefore, well.storage.water, "water ledger mirror holds");
});

test("autonomous deposit candidacy skips wells", () => {
  const state = fixture();
  const agent = state.agents[0];
  agent.inventory = { wood: 8, stone: 0, food: 0, water: 0 };
  agent.autonomy = true;
  delete agent.task;
  // Only a well exists: with wells excluded there is no valid deposit target,
  // so autonomy must not plan a deposit into it.
  const next = simulate(state).state;
  const moved = next.agents[0];
  assert.notEqual(moved.task?.type, "deposit", "autonomy must not deposit into a well");
});
