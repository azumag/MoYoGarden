import assert from "node:assert/strict";
import test from "node:test";
import { isHexGridCell } from "../dist-ts/src/hex-grid.js";
import {
  BASEFLOW_PROPAGATION_STEPS,
  BASEFLOW_SOURCE_THRESHOLD,
  observeWaterSecurityMap,
  waterSecurityAt,
  wetlandAt,
} from "../dist-ts/src/landform-observation.js";
import {
  getTileGlobalPosition,
  soilMoistureCapacityFrom,
  updateTileHydrology,
} from "../dist-ts/src/simulation.js";
import { createInitialWorld, inBounds } from "../dist-ts/src/world.js";
import { derivePorosity, sampleWorldConditions } from "../dist-ts/src/world-scale.js";

function landTiles(state) { return state.tiles.filter((t) => t.terrain !== "water" && inBounds(state, t)); }
function clamp01(v) { return Math.max(0, Math.min(1, v)); }

function makePlainWorld(seed = 424242) {
  const state = createInitialWorld({ seed, width: 24, height: 16, regionId: "garden-1" });
  for (const t of state.tiles) {
    if (!isHexGridCell(state, t)) continue;
    t.terrain = "plain";
    delete t.resource;
  }
  updateTileHydrology(state);
  for (const t of landTiles(state)) {
    t.groundwaterStorage = 0;
    t.soilMoisture = 0;
  }
  return state;
}

function soilCapacityOf(state, t) {
  const { globalX, globalY } = getTileGlobalPosition(state, t);
  const conditions = sampleWorldConditions(state.seed, globalX, globalY);
  const porosity = derivePorosity(state.seed, globalX, globalY, conditions.elevation);
  return soilMoistureCapacityFrom(porosity, t.soilThickness ?? 0.01);
}

function groundwaterMaxOf(state, t) {
  const { globalX, globalY } = getTileGlobalPosition(state, t);
  const conditions = sampleWorldConditions(state.seed, globalX, globalY);
  const porosity = derivePorosity(state.seed, globalX, globalY, conditions.elevation);
  const surface = t.elevation ?? 0;
  const bedrock = Math.max(0, t.bedrockElevation ?? 0);
  return Math.max(0, porosity * Math.max(0, surface - bedrock));
}

test("waterSecurity observation is deterministic, pure, and non-mutating (rngState unchanged)", () => {
  const state = makePlainWorld(6101);
  for (const t of landTiles(state)) { t.groundwaterStorage = 0.01; t.soilMoisture = 0.01; }
  const before = structuredClone(state);
  const rngBefore = state.rngState;
  const a = observeWaterSecurityMap(state);
  const b = observeWaterSecurityMap(state);
  assert.equal(state.rngState, rngBefore);
  assert.deepEqual(state, before);
  assert.deepEqual([...a.entries()].sort(), [...b.entries()].sort());
});

test("waterSecurity components: fills track capacity ratios, security is the equal-weight mean", () => {
  const state = makePlainWorld(6102);
  const t = landTiles(state).find((x) => isHexGridCell(state, x) && x.flowTo !== undefined) ?? landTiles(state)[0];
  assert.ok(t);
  const cap = soilCapacityOf(state, t);
  const maxGw = groundwaterMaxOf(state, t);
  assert.ok(cap > 0 && maxGw > 1e-6);
  // zero everything first: no spring-fed anywhere
  const dry = waterSecurityAt(state, t);
  assert.equal(dry.soilMoistureFill, 0);
  assert.equal(dry.groundwaterFill, 0);
  assert.equal(dry.baseflowProximity, 0);
  assert.equal(dry.security, 0);
  // half-fill soil only
  t.soilMoisture = cap * 0.5;
  const half = waterSecurityAt(state, t);
  assert.ok(Math.abs(half.soilMoistureFill - 0.5) < 1e-6);
  assert.equal(half.groundwaterFill, 0);
  assert.ok(Math.abs(half.security - (0.5 + 0 + half.baseflowProximity) / 3) < 1e-9);
  // over-capacity soil clamps to 1
  t.soilMoisture = cap * 3;
  const over = waterSecurityAt(state, t);
  assert.equal(over.soilMoistureFill, 1);
  // groundwater fill ratio
  t.groundwaterStorage = maxGw * 0.5;
  const gw = waterSecurityAt(state, t);
  assert.ok(Math.abs(gw.groundwaterFill - 0.5) < 1e-6);
});

test("waterSecurity baseflowProximity: 1 at source, decaying downstream, 0 when not spring-fed", () => {
  const state = makePlainWorld(6103);
  const chain = [];
  for (let i = 0; i < BASEFLOW_PROPAGATION_STEPS + 3; i++) {
    const c = state.tiles.find((x) => x.x === 5 + i && x.y === 6 && isHexGridCell(state, x));
    if (c) chain.push(c);
  }
  assert.ok(chain.length >= BASEFLOW_PROPAGATION_STEPS + 2, `chain too short: ${chain.length}`);
  for (let i = 0; i < chain.length - 1; i++) chain[i].flowTo = { x: chain[i + 1].x, y: chain[i + 1].y };
  const src = chain[0];
  const maxGw = groundwaterMaxOf(state, src);
  src.groundwaterStorage = maxGw * (BASEFLOW_SOURCE_THRESHOLD + 0.05);
  const srcObs = waterSecurityAt(state, src);
  assert.equal(srcObs.baseflowProximity, 1);
  const step1 = waterSecurityAt(state, chain[1]);
  const expected1 = clamp01((BASEFLOW_PROPAGATION_STEPS + 1 - 1) / (BASEFLOW_PROPAGATION_STEPS + 1));
  assert.ok(Math.abs(step1.baseflowProximity - expected1) < 1e-9, `step1 ${step1.baseflowProximity} vs ${expected1}`);
  assert.ok(step1.baseflowProximity < 1 && step1.baseflowProximity > 0);
  // monotonic decay along the chain
  let prev = 2;
  for (let i = 0; i <= BASEFLOW_PROPAGATION_STEPS; i++) {
    const p = waterSecurityAt(state, chain[i]).baseflowProximity;
    assert.ok(p < prev, `not monotonic at step ${i}: ${p} !< ${prev}`);
    prev = p;
  }
  // beyond propagation: not spring-fed
  const beyond = waterSecurityAt(state, chain[BASEFLOW_PROPAGATION_STEPS + 1]);
  assert.equal(beyond.baseflowProximity, 0);
  // unrelated tile: 0
  const unrelated = landTiles(state).find((x) => !chain.includes(x));
  if (unrelated) assert.equal(waterSecurityAt(state, unrelated).baseflowProximity, 0);
});

test("wetlandAt: requires both near-capacity groundwater and saturated soil", () => {
  const state = makePlainWorld(6104);
  const t = landTiles(state).find((x) => isHexGridCell(state, x) && x.flowTo !== undefined) ?? landTiles(state)[0];
  assert.ok(t);
  const cap = soilCapacityOf(state, t);
  const maxGw = groundwaterMaxOf(state, t);
  assert.ok(maxGw > 1e-6);
  // neither
  let w = wetlandAt(state, t);
  assert.equal(w.wetland, false);
  assert.equal(w.nearCapacityGroundwater, false);
  assert.equal(w.saturatedSoil, false);
  // groundwater only
  t.groundwaterStorage = maxGw * (BASEFLOW_SOURCE_THRESHOLD + 0.02);
  w = wetlandAt(state, t);
  assert.equal(w.nearCapacityGroundwater, true);
  assert.equal(w.saturatedSoil, false);
  assert.equal(w.wetland, false);
  // both
  t.soilMoisture = cap * (BASEFLOW_SOURCE_THRESHOLD + 0.02);
  w = wetlandAt(state, t);
  assert.equal(w.nearCapacityGroundwater, true);
  assert.equal(w.saturatedSoil, true);
  assert.equal(w.wetland, true);
  // soil only
  t.groundwaterStorage = maxGw * 0.3;
  w = wetlandAt(state, t);
  assert.equal(w.wetland, false);
  assert.equal(w.saturatedSoil, true);
  assert.equal(w.nearCapacityGroundwater, false);
});

test("water tiles are excluded from both observations", () => {
  const state = makePlainWorld(6105);
  const water = state.tiles.find((x) => x.terrain === "water");
  if (!water) return; // plain world may have no water; vacuous pass
  const ws = waterSecurityAt(state, water);
  assert.deepEqual(ws, { security: 0, soilMoistureFill: 0, groundwaterFill: 0, baseflowProximity: 0 });
  const wl = wetlandAt(state, water);
  assert.equal(wl.wetland, false);
  assert.equal(wl.groundwaterFill, 0);
});
