import assert from "node:assert/strict";
import test from "node:test";
import { simulate } from "../dist-ts/src/simulation.js";
import { createInitialWorld } from "../dist-ts/src/world.js";

// #25 slice 3: 地表水採取。水タイルに隣接する陸タイルから fractional に汲み、
// agent.waterAccumulator に蓄えて整数へ consolidate する。保存則は厳密。

function fixture(seed = 8601) {
  const state = createInitialWorld({ seed, width: 16, height: 12 });
  for (const tile of state.tiles) {
    if (tile.terrain !== "water") tile.terrain = "plain";
    delete tile.resource;
    delete tile.surfaceWater;
  }
  state.structures = [];
  state.events = [];
  return state;
}

function waterEdge(state, waterPos, standPos, surfaceWater = 0.05) {
  const water = state.tiles[waterPos.y * state.width + waterPos.x];
  water.terrain = "water";
  water.surfaceWater = surfaceWater;
  const stand = state.tiles[standPos.y * state.width + standPos.x];
  stand.terrain = "plain";
  delete stand.resource;
  return { water, stand };
}

function waterGatherer(state, position) {
  const worker = state.agents.find((agent) => agent.role === "forager") ?? state.agents[0];
  worker.position = { ...position };
  worker.energy = 100;
  worker.inventory = { wood: 0, stone: 0, food: 0, water: 0 };
  worker.autonomy = false;
  delete worker.waterAccumulator;
  worker.task = {
    source: "autonomy",
    issuedAtTick: state.tick,
    type: "gather",
    resource: "water",
    target: { ...position },
  };
  state.agents = [worker];
  return worker;
}

test("fractional surface water draw accumulates without entering integer inventory", () => {
  const state = fixture();
  // stand (7,5) に隣接する (8,5) を水タイル化
  waterEdge(state, { x: 8, y: 5 }, { x: 7, y: 5 }, 0.05);
  const worker = waterGatherer(state, { x: 7, y: 5 });

  const next = simulate(state).state;
  const after = next.agents.find((agent) => agent.id === worker.id);
  const waterAfter = next.tiles[5 * next.width + 8];

  assert.equal(after.inventory.water, 0, "cap 0.05 の水源からの1回の汲み取りは整数にならない");
  assert.ok((after.waterAccumulator ?? 0) > 0, "fractional は accumulator に残る");
  assert.ok(waterAfter.surfaceWater < 0.05, "水源は汲んだ分だけ減る");
  // 保存則: 水源の減少量 == accumulator の増加量（整数 inventory 0）
  const drawn = 0.05 - waterAfter.surfaceWater;
  assert.ok(Math.abs(drawn - after.waterAccumulator) < 1e-9, "conservation exact: source decrease == accumulator");
});

test("repeated draws consolidate whole units into integer inventory with exact conservation", () => {
  const state = fixture();
  waterEdge(state, { x: 8, y: 5 }, { x: 7, y: 5 }, 3.0);
  const worker = waterGatherer(state, { x: 7, y: 5 });
  worker.capacity = 5;

  let current = state;
  for (let i = 0; i < 3; i += 1) current = simulate(current).state;

  const after = current.agents.find((agent) => agent.id === worker.id);
  const waterAfter = current.tiles[5 * current.width + 8];
  const carried = (after.inventory.water ?? 0) + (after.waterAccumulator ?? 0);
  const drawn = 3.0 - waterAfter.surfaceWater;
  assert.ok(Math.abs(drawn - carried) < 1e-9, `conservation exact over repeated draws: drawn ${drawn} vs carried ${carried}`);
  assert.ok(after.inventory.water >= 1, "十分な水量があれば整数へ consolidate される");
  assert.ok((after.waterAccumulator ?? 0) < 1, "accumulator は常に 1 未満に正規化される");
});

test("inventory capacity bounds consolidation and overflow stays fractional", () => {
  const state = fixture();
  waterEdge(state, { x: 8, y: 5 }, { x: 7, y: 5 }, 3.0);
  const worker = waterGatherer(state, { x: 7, y: 5 });
  worker.capacity = 1; // 整数1つ分しか持てない

  let current = state;
  for (let i = 0; i < 2; i += 1) current = simulate(current).state;

  const after = current.agents.find((agent) => agent.id === worker.id);
  assert.ok(after.inventory.water <= 1, "inventory は capacity を超えない");
  const carried = (after.inventory.water ?? 0) + (after.waterAccumulator ?? 0);
  const waterAfter = current.tiles[5 * current.width + 8];
  const drawn = 3.0 - waterAfter.surfaceWater;
  assert.ok(Math.abs(drawn - carried) < 1e-9, "capacity 制限下でも保存則は成立");
});

test("water gather task ends when adjacent surface water is exhausted", () => {
  const state = fixture();
  waterEdge(state, { x: 8, y: 5 }, { x: 7, y: 5 }, 0.02);
  const worker = waterGatherer(state, { x: 7, y: 5 });

  let current = state;
  for (let i = 0; i < 3; i += 1) current = simulate(current).state;
  const after = current.agents.find((agent) => agent.id === worker.id);
  // 0.02 は 1-2 回で汲み尽くし、target 再探索でも他に水源がないため終了する
  const waterAfter = current.tiles[5 * current.width + 8];
  assert.ok((waterAfter.surfaceWater ?? 0) < 0.02, "水源は消費される");
  assert.ok(after.task === undefined || after.task.type !== "gather" || after.status.includes("depleted") || after.status.includes("no water"), "水源枯渇で採取は終了する");
});

test("water-scarce faction autonomously assigns surface water gathering", () => {
  const state = fixture(8602);
  waterEdge(state, { x: 8, y: 5 }, { x: 7, y: 5 }, 1.0);
  const faction = state.factions[0];
  // 貯水ゼロの勢力
  faction.resources.water = 0;
  const agent = state.agents.find((candidate) => candidate.factionId === faction.id);
  assert.ok(agent);
  agent.position = { x: 7, y: 5 };
  agent.energy = 100;
  agent.autonomy = true;
  agent.inventory = { wood: 0, stone: 0, food: 0, water: 0 };
  delete agent.task;
  // 他の自律判断を排除するため残りの勢力メンバーは遠くに退避
  for (const other of state.agents) {
    if (other.id !== agent.id) {
      other.position = { x: 0, y: 0 };
      delete other.task;
    }
  }

  const next = simulate(state).state;
  const after = next.agents.find((candidate) => candidate.id === agent.id);
  assert.ok(after);
  // 自律 gather water が発行されるか、既に採取行動中
  const waterAssigned =
    (after.task?.type === "gather" && after.task.resource === "water") ||
    after.status.includes("gathering water") ||
    (after.waterAccumulator ?? 0) > 0 ||
    (after.inventory.water ?? 0) > 0;
  assert.ok(waterAssigned, `water-scarce faction should gather surface water (status: ${after.status})`);
});

test("water-abundant faction does not assign surface water gathering", () => {
  const state = fixture(8603);
  waterEdge(state, { x: 8, y: 5 }, { x: 7, y: 5 }, 1.0);
  const faction = state.factions[0];
  state.structures.push({
    id: "abundant-store",
    factionId: faction.id,
    type: "camp",
    position: { x: 3, y: 3 },
    status: "active",
    progress: 6,
    requiredProgress: 6,
    storage: { wood: 0, stone: 0, food: 0, water: 100 },
  });
  const agent = state.agents.find((candidate) => candidate.factionId === faction.id);
  assert.ok(agent);
  agent.position = { x: 7, y: 5 };
  agent.energy = 100;
  agent.autonomy = true;
  agent.inventory = { wood: 0, stone: 0, food: 0, water: 0 };
  delete agent.task;

  const next = simulate(state).state;
  const after = next.agents.find((candidate) => candidate.id === agent.id);
  assert.ok(after);
  assert.notEqual(after.task?.resource, "water", "貯水が十分なら地表水採取は発行されない");
});
