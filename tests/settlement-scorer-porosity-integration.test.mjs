import assert from "node:assert/strict";
import test from "node:test";
import { isHexGridCell } from "../dist-ts/src/hex-grid.js";
import { settlementTilePorosity } from "../dist-ts/src/settlement-migration.js";
import { getTileGlobalPosition, updateTileHydrology } from "../dist-ts/src/simulation.js";
import { createInitialWorld, inBounds } from "../dist-ts/src/world.js";
import { derivePorosity, sampleWorldConditions } from "../dist-ts/src/world-scale.js";

function makeWorld(seed = 424242) {
  const state = createInitialWorld({ seed, width: 24, height: 16, regionId: "garden-1" });
  updateTileHydrology(state);
  return state;
}

// The backlog integration invariant: the settlement scorer must resolve the SAME
// porosity the hydrology accessors use for the same tile, not the old fixed 0.3.
test("settlementTilePorosity matches hydrology derivePorosity for the same global coords", () => {
  const state = makeWorld(7701);
  const geo = { seed: state.seed, width: state.width, height: state.height };
  let checked = 0;
  for (const tile of state.tiles) {
    if (tile.terrain === "water" || !inBounds(state, tile) || !isHexGridCell(state, tile)) continue;
    const resolved = settlementTilePorosity(geo, state.regionId, { x: tile.x, y: tile.y });
    const { globalX, globalY } = getTileGlobalPosition(state, tile);
    const conditions = sampleWorldConditions(state.seed, globalX, globalY);
    const expected = derivePorosity(state.seed, globalX, globalY, conditions.elevation);
    assert.equal(resolved, expected, `mismatch at ${tile.x},${tile.y}`);
    checked += 1;
    if (checked >= 25) break;
  }
  assert.ok(checked > 0);
});

// Real porosity is not the old fixed approximation in general: across a sample of
// tiles the derived value must actually vary (or the integration would be vacuous).
test("derived porosity is not constant 0.3 across sampled tiles", () => {
  const state = makeWorld(7702);
  const geo = { seed: state.seed, width: state.width, height: state.height };
  const values = new Set();
  for (const tile of state.tiles) {
    if (tile.terrain === "water" || !inBounds(state, tile) || !isHexGridCell(state, tile)) continue;
    values.add(settlementTilePorosity(geo, state.regionId, { x: tile.x, y: tile.y }));
  }
  assert.ok(values.size > 1, "porosity did not vary across tiles");
  assert.ok(![...values].every((v) => v === 0.3), "porosity is still the fixed approximation");
});

test("settlementTilePorosity is deterministic and pure", () => {
  const state = makeWorld(7703);
  const geo = { seed: state.seed, width: state.width, height: state.height };
  const tile = state.tiles.find((t) => t.terrain !== "water" && inBounds(state, t) && isHexGridCell(state, t));
  assert.ok(tile);
  const before = structuredClone(state);
  const a = settlementTilePorosity(geo, state.regionId, { x: tile.x, y: tile.y });
  const b = settlementTilePorosity(geo, state.regionId, { x: tile.x, y: tile.y });
  assert.equal(a, b);
  assert.deepEqual(state, before);
});
