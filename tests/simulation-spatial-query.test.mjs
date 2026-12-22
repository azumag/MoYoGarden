import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { simulate } from "../dist-ts/src/simulation.js";
import { createInitialWorld, inBounds } from "../dist-ts/src/world.js";

const sortKeys = (value) => {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = sortKeys(value[key]);
    }
    return out;
  }
  return value;
};
const fingerprint = (value) => createHash("sha256").update(JSON.stringify(sortKeys(value))).digest("hex");

function plainFixture(seed = 24024) {
  const state = createInitialWorld({ seed, width: 40, height: 24 });
  for (const tile of state.tiles) {
    tile.terrain = "plain";
    tile.elevation = 0.5;
    delete tile.bedrockElevation;
    delete tile.soilThickness;
    delete tile.resource;
    delete tile.flowTo;
    tile.drainage = 0;
    tile.erosionPressure = 0;
  }
  state.structures = [];
  state.events = [];
  state.processedCommandIds = [];
  return state;
}

function crowdedRouteFixture(population) {
  const state = plainFixture();
  const cells = state.tiles.filter((tile) => inBounds(state, tile));
  const template = state.agents[0];
  state.agents = Array.from({ length: population }, (_, index) => {
    const agent = structuredClone(template);
    agent.id = index === 0 ? "mover" : `watcher-${String(index).padStart(4, "0")}`;
    agent.name = agent.id;
    const cell = cells[index % cells.length];
    agent.position = index === 0 ? { x: 14, y: 15 } : { x: cell.x, y: cell.y };
    agent.autonomy = false;
    agent.energy = 100;
    delete agent.task;
    return agent;
  });
  state.agents[0].task = {
    type: "move", source: "external", issuedAtTick: 0, target: { x: 25, y: 6 },
  };
  return state;
}

// Updated for #26 Phase 2 + DSH review fixes (soil-stateful semantics, bitwise-stable consistent layers).
// Updated for #25 Phase 5 (surface reconnect): runoff to pending overflow, loss-only drying,
// and flowTo routing to water-tile surfaceWater change water balance state at 12-tick steps.
// rngState progression unchanged. Intentional model change (PR #25 Phase 5).
// Stay below the 120-tick erosion boundary to isolate the routing optimization
// from the separately intentional current-vegetation erosion change.
// Hash updated for #91: Faction.birthSequence (persisted lineage naming counter)
// is part of the state. PRNG progression is intentionally unchanged.
// Hash updated for the water resource kind (#25 backlog): inventories carry a
// water key; rngState progression verified unchanged (3370508769/1241391839).
// Hash and rngState updated for lethal water consumption + autonomous well
// building (#25 backlog slice 2): builders now plan wells before other
// structures, so seeded runs diverge in both state and random progression.
// Intentional model change — wells are observed active within 90 ticks.
// Hash and rngState updated again for building-type/housing capacity (#24):
// conception gating changes long-run demographic trajectories.
// Hash and rngState updated again for surface water gathering (#25 slice 3):
// water-scarce autonomy adds gather tasks and changes trajectories.
// Hash and rngState updated again for the well deposit exclusion (Devin
// Review #105): materials no longer enter well storage, so deposit routing
// and inventory states diverge. Intentional behavior change.
// Hash updated for the parts resource kind (#112-C): inventories carry a
// parts key; rngState progression verified unchanged. No behavioral divergence
// — seeded runs convert nothing within 90 ticks.
test("spatial routing preserves full seeded simulation state and PRNG progression", () => {
  for (const [seed, expectedHash, expectedRng] of [
    [123456, "049a8f78ceb741ea26eb9b9a89d56479691cad1d9b051293ed39ea3988ccb627", 3539253104],
    [271828, "ce07242a185d6b174d3e3ae67d9f907b88acae202bf48b5fe2f43af91f2da839", 1174075549],
  ]) {
    let state = createInitialWorld({ seed, width: 40, height: 24 });
    for (let tick = 0; tick < 90; tick += 1) state = simulate(state).state;
    assert.equal(fingerprint(state), expectedHash);
    assert.equal(state.rngState, expectedRng);
  }
});

test("each route query sees earlier BOT moves in the same tick", () => {
  const initial = plainFixture();
  const template = initial.agents[0];
  initial.agents = ["a-leader", "b-follower"].map((id, index) => ({
    ...structuredClone(template),
    id,
    name: id,
    position: { x: 19, y: 11 },
    autonomy: false,
    task: {
      type: "move", source: "external", issuedAtTick: 0,
      target: index === 0 ? { x: 20, y: 11 } : { x: 21, y: 10 },
    },
  }));
  for (const reversed of [false, true]) {
    const state = structuredClone(initial);
    if (reversed) state.agents.reverse();
    const next = simulate(state).state;
    assert.deepEqual(next.agents.find((agent) => agent.id === "a-leader").position, { x: 20, y: 11 });
    // The leader has just occupied the initially empty east route. A snapshot
    // taken once for the whole tick would incorrectly send the follower there.
    assert.deepEqual(next.agents.find((agent) => agent.id === "b-follower").position, { x: 20, y: 10 });
  }
});

test("800-BOT route matches legacy output with one population scan", (context) => {
  const state = crowdedRouteFixture(800);
  let positionReads = 0;
  const originalClone = globalThis.structuredClone;
  // Instrument only the cloned working state. No production hooks or timing
  // thresholds are needed, and the persisted input remains ordinary plain data.
  const cloneMock = context.mock.method(globalThis, "structuredClone", (...args) => {
    const copy = originalClone(...args);
    for (const agent of copy.agents) {
      let position = agent.position;
      Object.defineProperty(agent, "position", {
        configurable: true,
        enumerable: true,
        get() { positionReads += 1; return position; },
        set(value) { position = value; },
      });
    }
    return copy;
  });
  let next;
  try {
    next = simulate(state).state;
  } finally {
    cloneMock.mock.restore();
  }
  const measuredReads = positionReads;
  const legacyReads = 24803;
  // Hash updated for #25 Phase 5 (surface reconnect): runoff/pending overflow + routing; rngState unchanged.
  // Hash updated for #91: Faction.birthSequence is persisted state; rngState unchanged.
  // Hash updated for the water resource kind (#25 backlog): inventories carry a water key; rngState unchanged.
  // Hash updated for the parts resource kind (#112-C): inventories carry a parts key; rngState unchanged.
  assert.equal(fingerprint(next), "e5bd37d0ebd92e24754ead9d8df1acea4ed31b17c7bf1a4b6020a2740e97405f");
  assert.equal(next.rngState, 3536807351);
  // The existing hex migration reads each position twice before movement;
  // routing should add only one population pass and a few mover-only reads.
  assert.ok(measuredReads <= state.agents.length * 3 + 16, `${measuredReads} position reads`);
  assert.ok(measuredReads < legacyReads / 10, "route must avoid repeated whole-population scans");
  context.diagnostic(`800 BOTs: ${legacyReads} legacy position reads -> ${measuredReads} indexed reads`);
});
