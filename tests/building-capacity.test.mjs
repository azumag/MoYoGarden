import assert from "node:assert/strict";
import test from "node:test";
import { BUILD_RECIPES } from "../dist-ts/src/protocol.js";
import { factionHousingCapacity, WorldRuntime } from "../dist-ts/src/runtime.js";
import { simulate } from "../dist-ts/src/simulation.js";
import { createInitialWorld } from "../dist-ts/src/world.js";

function emptyWorld(seed = 7701) {
  const state = createInitialWorld({ seed, width: 16, height: 12 });
  for (const tile of state.tiles) {
    if (tile.terrain !== "water") tile.terrain = "plain";
    delete tile.resource;
  }
  state.structures = [];
  state.events = [];
  return state;
}

function addStructure(state, factionId, type, id, status = "active") {
  const structure = {
    id,
    factionId,
    type,
    position: { x: 7, y: 5 },
    status,
    progress: 1,
    requiredProgress: 1,
    storage: { wood: 0, stone: 0, food: 0, water: 0 },
  };
  state.structures.push(structure);
  return structure;
}

test("housing capacity sums active structures by type and ignores building/other factions", () => {
  const state = emptyWorld();
  const factionId = state.factions[0].id;
  const otherFaction = state.factions[1].id;

  assert.equal(factionHousingCapacity(state, factionId), 0, "no structures means no housing");

  addStructure(state, factionId, "camp", "h-camp");
  assert.equal(
    factionHousingCapacity(state, factionId),
    BUILD_RECIPES.camp.housingCapacity,
  );

  addStructure(state, factionId, "storehouse", "h-store");
  addStructure(state, factionId, "workshop", "h-workshop");
  assert.equal(
    factionHousingCapacity(state, factionId),
    BUILD_RECIPES.camp.housingCapacity +
      BUILD_RECIPES.storehouse.housingCapacity +
      BUILD_RECIPES.workshop.housingCapacity,
    "staff housing of non-residential types stacks",
  );

  // 建設中は容量に数えない
  addStructure(state, factionId, "market", "h-market-building", "building");
  assert.equal(
    factionHousingCapacity(state, factionId),
    BUILD_RECIPES.camp.housingCapacity +
      BUILD_RECIPES.storehouse.housingCapacity +
      BUILD_RECIPES.workshop.housingCapacity,
    "structures under construction must not house anyone yet",
  );

  // 他勢力の建物は数えない
  addStructure(state, otherFaction, "camp", "h-other-camp");
  assert.equal(
    factionHousingCapacity(state, factionId),
    BUILD_RECIPES.camp.housingCapacity +
      BUILD_RECIPES.storehouse.housingCapacity +
      BUILD_RECIPES.workshop.housingCapacity,
  );
  assert.equal(factionHousingCapacity(state, otherFaction), BUILD_RECIPES.camp.housingCapacity);

  // 井戸は住宅容量を持たない
  addStructure(state, factionId, "well", "h-well");
  assert.equal(
    factionHousingCapacity(state, factionId),
    BUILD_RECIPES.camp.housingCapacity +
      BUILD_RECIPES.storehouse.housingCapacity +
      BUILD_RECIPES.workshop.housingCapacity,
    "wells provide no housing",
  );
});

function conceptionFixture(withHousing) {
  const state = emptyWorld(7702);
  const faction = state.factions[0];
  const position = { x: 7, y: 5 };
  const templates = state.agents.filter((agent) => agent.factionId === faction.id);
  assert.ok(templates.length >= 1);
  state.agents = state.agents.filter((agent) => agent.factionId !== faction.id);

  const makeMember = (id, reproductiveRole) => {
    const agent = structuredClone(templates[0]);
    agent.id = id;
    agent.name = id;
    agent.position = { ...position };
    agent.hp = 100;
    agent.energy = 100;
    agent.autonomy = false;
    agent.reproductiveRole = reproductiveRole;
    delete agent.pregnancy;
    delete agent.lastBirthTick;
    delete agent.parents;
    delete agent.lineage;
    delete agent.socialMemory;
    delete agent.task;
    return agent;
  };

  const parent = makeMember("cap-parent", "gestational");
  const partner = makeMember("cap-partner", "partner");
  parent.socialMemory = [{ agentId: partner.id, familiarity: 5, lastInteractionTick: 1 }];
  partner.socialMemory = [{ agentId: parent.id, familiarity: 5, lastInteractionTick: 1 }];
  state.agents.push(parent, partner);

  state.structures = state.structures.filter((entry) => entry.factionId !== faction.id);
  if (withHousing) {
    addStructure(state, faction.id, "camp", "cap-camp");
  }
  faction.resources.food = 100;
  state.tick = 8_639; // 次の tick が POPULATION_REPRODUCTION_INTERVAL の倍数
  return { state, faction, parent, partner };
}

test("conception proceeds when population is below housing capacity", () => {
  const { state, parent, partner } = conceptionFixture(true);
  const next = new WorldRuntime({ state }).tick().state;
  const conceived = next.agents.find((agent) => agent.id === parent.id);
  assert.ok(conceived);
  assert.equal(conceived.pregnancy?.partnerId, partner.id);
});

test("conception is blocked when population reaches housing capacity", () => {
  const { state, parent } = conceptionFixture(false);
  // 住宅なし: 容量 0 に対して人口 2 —— 妊娠は起きない
  assert.equal(factionHousingCapacity(state, state.factions[0].id), 0);
  const next = new WorldRuntime({ state }).tick().state;
  const notConceived = next.agents.find((agent) => agent.id === parent.id);
  assert.ok(notConceived);
  assert.equal(notConceived.pregnancy, undefined, "housing capacity 0 must gate conception");
});

test("conception is blocked exactly at capacity and resumes after housing expansion", () => {
  const { state, faction, parent, partner } = conceptionFixture(true);
  // camp の容量いっぱいまで人口を水増しする
  const capacity = factionHousingCapacity(state, faction.id);
  assert.ok(capacity >= 2);
  const templates = state.agents.filter((agent) => agent.factionId === faction.id);
  let count = state.agents.filter((agent) => agent.factionId === faction.id).length;
  while (count < capacity) {
    const extra = structuredClone(templates[0]);
    extra.id = `cap-extra-${count}`;
    extra.name = extra.id;
    extra.position = { x: 8, y: 6 };
    extra.autonomy = false;
    // 人口水増し用のエクストラは妊娠適格であってはならない（先に受胎すると
    // 1 tick 1件の上限で parent の受胎が起きない）。hp を下げると tick 内で
    // 死亡して人口が減りゲートが外れるため、新生児（未成年）として扱う。
    extra.hp = 100;
    extra.energy = 100;
    extra.birthTick = state.tick;
    delete extra.pregnancy;
    delete extra.socialMemory;
    delete extra.task;
    state.agents.push(extra);
    count += 1;
  }

  const crowded = new WorldRuntime({ state }).tick().state;
  const blocked = crowded.agents.find((agent) => agent.id === parent.id);
  assert.ok(blocked);
  assert.equal(blocked.pregnancy, undefined, "population at capacity must not conceive");

  // 住宅を増やすと妊娠が再開する
  addStructure(crowded, faction.id, "camp", "cap-camp-2");
  crowded.tick = 8_639;
  const expanded = new WorldRuntime({ state: crowded }).tick().state;
  const conceived = expanded.agents.find((agent) => agent.id === parent.id);
  assert.ok(conceived);
  assert.equal(conceived.pregnancy?.partnerId, partner.id, "added housing must reopen conception");
});

test("camp service capacity does not crowd at four simultaneous users where storehouse does", () => {
  // タイプ別サービス容量の差異: camp=6, storehouse=4。
  // 4人同時利用で camp は混雑しない（全量 deposit）、storehouse は混雑する。
  const build = (type) => {
    const state = emptyWorld(7703);
    const worker = state.agents.find((agent) => agent.role === "woodcutter");
    assert.ok(worker);
    const store = {
      id: `svc-${type}`,
      factionId: worker.factionId,
      type,
      position: { x: 7, y: 5 },
      status: "active",
      progress: 1,
      requiredProgress: 1,
      storage: { wood: 0, stone: 0, food: 0, water: 0 },
    };
    state.structures = [store];
    worker.position = { ...store.position };
    worker.energy = 100;
    worker.inventory = { wood: 6, stone: 0, food: 0, water: 0 };
    worker.autonomy = false;
    worker.task = {
      source: "autonomy",
      issuedAtTick: state.tick,
      type: "deposit",
      structureId: store.id,
    };
    const blockers = state.agents.filter((agent) => agent.id !== worker.id).slice(0, 3);
    assert.equal(blockers.length, 3);
    for (const blocker of blockers) {
      blocker.position = { ...store.position };
      blocker.autonomy = false;
      delete blocker.task;
    }
    state.agents = [worker, ...blockers];
    return { state, workerId: worker.id, storeId: store.id };
  };

  const campRun = build("camp");
  const campNext = simulate(campRun.state).state;
  const campDepositor = campNext.agents.find((agent) => agent.id === campRun.workerId);
  assert.equal(
    campDepositor.inventory.wood,
    0,
    "camp capacity 6: four users must not crowd the deposit",
  );

  const storeRun = build("storehouse");
  const storeNext = simulate(storeRun.state).state;
  const storeDepositor = storeNext.agents.find((agent) => agent.id === storeRun.workerId);
  assert.equal(
    storeDepositor.inventory.wood,
    3,
    "storehouse capacity 4: four users crowd the deposit down to the throttled throughput",
  );
});
