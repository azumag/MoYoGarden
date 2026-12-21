import test from "node:test";
import assert from "node:assert/strict";

import { createInitialWorld } from "../dist-ts/src/world.js";
import { settlementFamilyAdmissionHeadroom } from "../dist-ts/src/settlement-migration.js";

// Well storage is reserved for drawn water. Capacity accounting that feeds
// "can this faction receive cargo" decisions must not count well headroom,
// or expedition/admission logic overestimates unload capacity (Devin Review
// #105 round 3).
test("well headroom does not count toward settler admission storage", () => {
  const state = createInitialWorld({ seed: 6603, width: 24, height: 16 });
  const faction = state.factions[0];
  const cx = Math.floor((state.width - 1) / 2);
  const cy = Math.floor((state.height - 1) / 2);
  for (const tile of state.tiles) {
    if (tile.terrain !== "water") tile.terrain = "plain";
  }
  // One camp (required for admission) plus a completely empty well.
  state.structures = [
    {
      id: "adm-camp", factionId: faction.id, type: "camp",
      position: { x: cx, y: cy }, status: "active", progress: 6, requiredProgress: 6,
      storage: { wood: 0, stone: 0, food: 0, water: 0 },
    },
    {
      id: "adm-well", factionId: faction.id, type: "well",
      position: { x: cx + 1, y: cy }, status: "active", progress: 8, requiredProgress: 8,
      storage: { wood: 0, stone: 0, food: 0, water: 0 },
    },
  ];
  // Fill the camp entirely so only the well has free capacity.
  const camp = state.structures[0];
  camp.storage.wood = 120;
  faction.resources.wood = 120;
  faction.resources.food = 50;
  camp.storage.food = 0;
  // camp storageCapacity is 120 (full); the well has 300 free but must not count.
  const headroom = settlementFamilyAdmissionHeadroom(state, faction.id);
  assert.equal(headroom, 0, "well-only free capacity must not admit settler families");
});
