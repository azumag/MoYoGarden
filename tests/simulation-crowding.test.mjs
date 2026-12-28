import assert from "node:assert/strict";
import test from "node:test";
import { simulate } from "../dist-ts/src/simulation.js";
import { createInitialWorld } from "../dist-ts/src/world.js";

function plainResourceFixture() {
  const state = createInitialWorld({ seed: 2401, width: 16, height: 12 });
  for (const tile of state.tiles) {
    if (tile.terrain !== "water") tile.terrain = "plain";
    delete tile.resource;
  }
  state.structures = [];
  state.events = [];
  state.processedCommandIds = [];
  return state;
}

test("autonomous gatherer prefers the less crowded resource hex when distance is tied", () => {
  const state = plainResourceFixture();
  const worker = state.agents.find((agent) => agent.role === "woodcutter");
  assert.ok(worker);

  worker.position = { x: 7, y: 5 };
  worker.energy = 100;
  worker.inventory = { wood: 0, stone: 0, food: 0 };
  worker.autonomy = true;
  delete worker.task;

  const crowded = state.tiles.find((tile) => tile.x === 8 && tile.y === 5);
  const open = state.tiles.find((tile) => tile.x === 7 && tile.y === 6);
  assert.ok(crowded);
  assert.ok(open);
  crowded.terrain = "forest";
  crowded.resource = { kind: "wood", amount: 20, maxAmount: 20 };
  open.terrain = "forest";
  open.resource = { kind: "wood", amount: 20, maxAmount: 20 };

  const blockers = state.agents
    .filter((agent) => agent.id !== worker.id)
    .slice(0, 3);
  assert.equal(blockers.length, 3);
  for (const blocker of blockers) {
    blocker.position = { x: crowded.x, y: crowded.y };
    blocker.autonomy = false;
    delete blocker.task;
  }
  state.agents = [worker, ...blockers];

  const next = simulate(state).state;
  const moved = next.agents.find((agent) => agent.id === worker.id);
  assert.ok(moved);
  assert.deepEqual(moved.position, { x: open.x, y: open.y });
  assert.equal(moved.task?.type, "gather");
  assert.deepEqual(moved.task?.target, { x: open.x, y: open.y });
});

test("autonomous gatherer avoids an equally near resource already targeted by another gatherer", () => {
  const state = plainResourceFixture();
  const worker = state.agents.find((agent) => agent.role === "woodcutter");
  const inbound = state.agents.find((agent) => agent.id !== worker?.id);
  assert.ok(worker);
  assert.ok(inbound);

  worker.position = { x: 7, y: 5 };
  worker.energy = 100;
  worker.inventory = { wood: 0, stone: 0, food: 0 };
  worker.autonomy = true;
  delete worker.task;

  const claimed = state.tiles.find((tile) => tile.x === 8 && tile.y === 5);
  const open = state.tiles.find((tile) => tile.x === 7 && tile.y === 6);
  assert.ok(claimed);
  assert.ok(open);
  claimed.terrain = "forest";
  claimed.resource = { kind: "wood", amount: 20, maxAmount: 20 };
  open.terrain = "forest";
  open.resource = { kind: "wood", amount: 20, maxAmount: 20 };

  inbound.position = { x: 6, y: 5 };
  inbound.autonomy = false;
  inbound.task = {
    source: "autonomy",
    issuedAtTick: state.tick,
    type: "gather",
    resource: "wood",
    target: { x: claimed.x, y: claimed.y },
  };
  state.agents = [worker, inbound];

  const next = simulate(state).state;
  const moved = next.agents.find((agent) => agent.id === worker.id);
  assert.ok(moved);
  assert.equal(moved.task?.type, "gather");
  assert.deepEqual(moved.task?.target, { x: open.x, y: open.y });
  assert.deepEqual(moved.position, { x: open.x, y: open.y });
});

test("heavy resource crowding outweighs a one-hex distance advantage", () => {
  const state = plainResourceFixture();
  const worker = state.agents.find((agent) => agent.role === "woodcutter");
  assert.ok(worker);

  worker.position = { x: 7, y: 5 };
  worker.energy = 100;
  worker.inventory = { wood: 0, stone: 0, food: 0 };
  worker.autonomy = true;
  delete worker.task;

  const near = state.tiles.find((tile) => tile.x === 8 && tile.y === 5);
  const far = state.tiles.find((tile) => tile.x === 9 && tile.y === 5);
  assert.ok(near);
  assert.ok(far);
  near.terrain = "forest";
  near.resource = { kind: "wood", amount: 20, maxAmount: 20 };
  far.terrain = "forest";
  far.resource = { kind: "wood", amount: 20, maxAmount: 20 };

  const blockers = state.agents
    .filter((agent) => agent.id !== worker.id)
    .slice(0, 3);
  for (const blocker of blockers) {
    blocker.position = { x: near.x, y: near.y };
    blocker.autonomy = false;
    delete blocker.task;
  }
  state.agents = [worker, ...blockers];

  const next = simulate(state).state;
  const moved = next.agents.find((agent) => agent.id === worker.id);
  assert.ok(moved);
  // Three occupants add 3 * 0.5 = 1.5 hex-equivalents to the near hex, so the
  // empty resource one hex farther (cost 2 vs 2.5) wins. Before #24's
  // cost-based selection this asserted the opposite: distance alone ruled.
  assert.deepEqual(moved.task?.target, { x: far.x, y: far.y });
  // The far hex is two steps away, so after one tick the worker is en route on
  // the intermediate hex rather than arrived.
  assert.deepEqual(moved.position, { x: near.x, y: near.y });
});

test("a single occupant does not repel gatherers from the closest resource", () => {
  const state = plainResourceFixture();
  const worker = state.agents.find((agent) => agent.role === "woodcutter");
  assert.ok(worker);

  worker.position = { x: 7, y: 5 };
  worker.energy = 100;
  worker.inventory = { wood: 0, stone: 0, food: 0 };
  worker.autonomy = true;
  delete worker.task;

  const near = state.tiles.find((tile) => tile.x === 8 && tile.y === 5);
  const far = state.tiles.find((tile) => tile.x === 9 && tile.y === 5);
  assert.ok(near);
  assert.ok(far);
  near.terrain = "forest";
  near.resource = { kind: "wood", amount: 20, maxAmount: 20 };
  far.terrain = "forest";
  far.resource = { kind: "wood", amount: 20, maxAmount: 20 };

  const sharer = state.agents.find((agent) => agent.id !== worker.id);
  assert.ok(sharer);
  sharer.position = { x: near.x, y: near.y };
  sharer.autonomy = false;
  delete sharer.task;
  state.agents = [worker, sharer];

  const next = simulate(state).state;
  const moved = next.agents.find((agent) => agent.id === worker.id);
  assert.ok(moved);
  // One occupant adds only 0.5 hex-equivalents: cost 1.5 still beats the empty
  // alternative at distance 2, so pairs may share the closest resource hex.
  assert.deepEqual(moved.task?.target, { x: near.x, y: near.y });
  assert.deepEqual(moved.position, { x: near.x, y: near.y });
});

test("autonomous deposit prefers the less congested structure when distance is tied", () => {
  const state = plainResourceFixture();
  const worker = state.agents.find((agent) => agent.role === "woodcutter");
  const blocker = state.agents.find((agent) => agent.id !== worker?.id && agent.factionId === worker?.factionId);
  assert.ok(worker);
  assert.ok(blocker);

  worker.position = { x: 7, y: 5 };
  worker.energy = 100;
  worker.inventory = { wood: 6, stone: 0, food: 0 };
  worker.autonomy = true;
  delete worker.task;

  const crowded = {
    id: "a-crowded-store",
    factionId: worker.factionId,
    type: "camp",
    position: { x: 8, y: 5 },
    status: "active",
    progress: 6,
    requiredProgress: 6,
    storage: { wood: 0, stone: 0, food: 0 },
  };
  const open = {
    ...crowded,
    id: "z-open-store",
    position: { x: 7, y: 6 },
    storage: { wood: 0, stone: 0, food: 0 },
  };
  state.structures = [crowded, open];

  blocker.id = "zz-existing-depositor";
  blocker.factionId = worker.factionId;
  blocker.position = { x: 6, y: 5 };
  blocker.autonomy = false;
  blocker.inventory = { wood: 1, stone: 0, food: 0 };
  blocker.task = {
    source: "autonomy",
    issuedAtTick: state.tick,
    type: "deposit",
    structureId: crowded.id,
  };
  for (const other of state.agents) {
    if (other.id === worker.id || other.id === blocker.id) continue;
    other.autonomy = false;
    delete other.task;
  }
  state.agents = [worker, blocker];

  const next = simulate(state).state;
  const moved = next.agents.find((agent) => agent.id === worker.id);
  assert.ok(moved);
  assert.equal(moved.task?.type, "deposit");
  assert.equal(moved.task?.structureId, open.id);
  assert.deepEqual(moved.position, open.position);
});

test("deposit distance remains authoritative over congestion", () => {
  const state = plainResourceFixture();
  const worker = state.agents.find((agent) => agent.role === "woodcutter");
  const blocker = state.agents.find((agent) => agent.id !== worker?.id && agent.factionId === worker?.factionId);
  assert.ok(worker);
  assert.ok(blocker);

  worker.position = { x: 7, y: 5 };
  worker.energy = 100;
  worker.inventory = { wood: 6, stone: 0, food: 0 };
  worker.autonomy = true;
  delete worker.task;

  const near = {
    id: "a-near-store",
    factionId: worker.factionId,
    type: "camp",
    position: { x: 8, y: 5 },
    status: "active",
    progress: 6,
    requiredProgress: 6,
    storage: { wood: 0, stone: 0, food: 0 },
  };
  const far = {
    ...near,
    id: "z-far-store",
    position: { x: 9, y: 5 },
    storage: { wood: 0, stone: 0, food: 0 },
  };
  state.structures = [near, far];

  blocker.id = "zz-existing-depositor";
  blocker.factionId = worker.factionId;
  blocker.position = { x: 6, y: 5 };
  blocker.autonomy = false;
  blocker.inventory = { wood: 1, stone: 0, food: 0 };
  blocker.task = {
    source: "autonomy",
    issuedAtTick: state.tick,
    type: "deposit",
    structureId: near.id,
  };
  state.agents = [worker, blocker];

  const next = simulate(state).state;
  const moved = next.agents.find((agent) => agent.id === worker.id);
  assert.ok(moved);
  assert.equal(moved.task?.type, "deposit");
  assert.equal(moved.task?.structureId, near.id);
  assert.deepEqual(moved.position, near.position);
});


test("autonomous builder prefers the less crowded build hex when distance is tied", () => {
  const state = plainResourceFixture();
  const builder = state.agents.find((agent) => agent.role === "builder");
  assert.ok(builder);

  builder.position = { x: 7, y: 5 };
  builder.energy = 100;
  builder.inventory = { wood: 0, stone: 0, food: 0 };
  builder.autonomy = true;
  delete builder.task;

  const faction = state.factions.find((entry) => entry.id === builder.factionId);
  assert.ok(faction);
  faction.resources = { wood: 100, stone: 100, food: 100 };

  state.structures = [{
    id: "builder-camp",
    factionId: builder.factionId,
    type: "camp",
    position: { ...builder.position },
    status: "active",
    progress: 6,
    requiredProgress: 6,
    storage: { wood: 0, stone: 0, food: 0 },
  }];
  state.structures.push({
    id: "prebuilt-well",
    factionId: builder.factionId,
    type: "well",
    position: { x: 0, y: 0 },
    status: "active",
    progress: 8,
    requiredProgress: 8,
    storage: { wood: 0, stone: 0, food: 0 },
  });


  for (const tile of state.tiles) {
    if (tile.terrain === "water") continue;
    tile.resource = { kind: "food", amount: 1, maxAmount: 1 };
  }
  const crowded = state.tiles.find((tile) => tile.x === 8 && tile.y === 5);
  const open = state.tiles.find((tile) => tile.x === 7 && tile.y === 6);
  assert.ok(crowded);
  assert.ok(open);
  crowded.terrain = "plain";
  open.terrain = "plain";
  delete crowded.resource;
  delete open.resource;

  const blockers = state.agents
    .filter((agent) => agent.id !== builder.id)
    .slice(0, 3);
  assert.equal(blockers.length, 3);
  const otherFaction = state.factions.find((entry) => entry.id !== builder.factionId);
  assert.ok(otherFaction);
  for (const blocker of blockers) {
    blocker.factionId = otherFaction.id;
    blocker.position = { x: crowded.x, y: crowded.y };
    blocker.autonomy = false;
    delete blocker.task;
  }
  state.agents = [builder, ...blockers];

  const next = simulate(state).state;
  const moved = next.agents.find((agent) => agent.id === builder.id);
  assert.ok(moved);
  assert.equal(moved.task?.type, "build");
  assert.equal(moved.task?.structureType, "storehouse");
  assert.deepEqual(moved.task?.target, { x: open.x, y: open.y });
  assert.deepEqual(moved.position, { x: open.x, y: open.y });
});


test("same-cell crowding reduces per-agent gathering throughput", () => {
  const state = plainResourceFixture();
  const worker = state.agents.find((agent) => agent.role === "woodcutter");
  assert.ok(worker);

  const target = state.tiles.find((tile) => tile.x === 7 && tile.y === 5);
  assert.ok(target);
  target.terrain = "forest";
  target.resource = { kind: "wood", amount: 20, maxAmount: 20 };

  worker.position = { x: target.x, y: target.y };
  worker.energy = 100;
  worker.inventory = { wood: 0, stone: 0, food: 0 };
  worker.autonomy = false;
  worker.task = {
    source: "autonomy",
    issuedAtTick: state.tick,
    type: "gather",
    resource: "wood",
    target: { x: target.x, y: target.y },
  };

  const blockers = state.agents
    .filter((agent) => agent.id !== worker.id)
    .slice(0, 2);
  assert.equal(blockers.length, 2);
  for (const blocker of blockers) {
    blocker.position = { x: target.x, y: target.y };
    blocker.autonomy = false;
    delete blocker.task;
  }
  state.agents = [worker, ...blockers];

  const next = simulate(state).state;
  const gathered = next.agents.find((agent) => agent.id === worker.id);
  const remaining = next.tiles.find((tile) => tile.x === target.x && tile.y === target.y);
  assert.ok(gathered);
  assert.ok(remaining?.resource);
  assert.equal(gathered.inventory.wood, 1, "three BOTs on one hex should halve the normal gather rate");
  assert.equal(remaining.resource.amount, 19, "resource conservation should match the reduced gather amount");
});


test("same-cell crowding throttles deposit throughput without losing cargo", () => {
  const state = plainResourceFixture();
  const worker = state.agents.find((agent) => agent.role === "woodcutter");
  assert.ok(worker);
  const faction = state.factions.find((entry) => entry.id === worker.factionId);
  assert.ok(faction);

  // #24: 混雑判定は建物タイプ別サービス容量。storehouse の容量は 4 なので
  // worker + 3 blockers = 4 で混雑（camp 容量 6 では同人数は混雑しない）。
  const store = {
    id: "crowded-store",
    factionId: worker.factionId,
    type: "storehouse",
    position: { x: 7, y: 5 },
    status: "active",
    progress: 9,
    requiredProgress: 9,
    storage: { wood: 0, stone: 0, food: 0 },
  };
  state.structures = [store];
  worker.position = { ...store.position };
  worker.energy = 100;
  worker.inventory = { wood: 6, stone: 0, food: 0 };
  worker.autonomy = false;
  worker.task = {
    source: "autonomy",
    issuedAtTick: state.tick,
    type: "deposit",
    structureId: store.id,
  };

  const blockers = state.agents
    .filter((agent) => agent.id !== worker.id)
    .slice(0, 3);
  assert.equal(blockers.length, 3);
  for (const blocker of blockers) {
    blocker.position = { ...store.position };
    blocker.autonomy = false;
    delete blocker.task;
  }
  state.agents = [worker, ...blockers];
  const factionWoodBefore = faction.resources.wood;

  const next = simulate(state).state;
  const depositor = next.agents.find((agent) => agent.id === worker.id);
  const nextStore = next.structures.find((structure) => structure.id === store.id);
  const nextFaction = next.factions.find((entry) => entry.id === worker.factionId);
  assert.ok(depositor);
  assert.ok(nextStore);
  assert.ok(nextFaction);
  assert.equal(depositor.inventory.wood, 3, "four BOTs on one storehouse service hex should leave half the cargo queued");
  assert.equal(nextStore.storage.wood, 3, "storage must receive exactly the throttled cargo amount");
  assert.equal(nextFaction.resources.wood, factionWoodBefore + 3, "faction accounting must match stored cargo");
  assert.equal(depositor.task?.type, "deposit", "remaining cargo should keep the deposit intent alive");
});

test("uncrowded deposit retains legacy full-throughput behavior", () => {
  const state = plainResourceFixture();
  const worker = state.agents.find((agent) => agent.role === "woodcutter");
  assert.ok(worker);

  const store = {
    id: "open-store",
    factionId: worker.factionId,
    type: "camp",
    position: { x: 7, y: 5 },
    status: "active",
    progress: 6,
    requiredProgress: 6,
    storage: { wood: 0, stone: 0, food: 0 },
  };
  state.structures = [store];
  worker.position = { ...store.position };
  worker.inventory = { wood: 6, stone: 0, food: 0 };
  worker.autonomy = false;
  worker.task = {
    source: "autonomy",
    issuedAtTick: state.tick,
    type: "deposit",
    structureId: store.id,
  };
  state.agents = [worker];

  const next = simulate(state).state;
  const depositor = next.agents.find((agent) => agent.id === worker.id);
  const nextStore = next.structures.find((structure) => structure.id === store.id);
  assert.ok(depositor);
  assert.ok(nextStore);
  assert.equal(depositor.inventory.wood, 0);
  assert.equal(nextStore.storage.wood, 6);
  assert.equal(depositor.task, undefined);
});
