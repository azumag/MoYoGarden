import assert from "node:assert/strict";
import test from "node:test";
import { simulate } from "../dist-ts/src/simulation.js";
import { createInitialWorld } from "../dist-ts/src/world.js";

function baseWorld() {
  const state = createInitialWorld({ seed: 777, width: 16, height: 12 });
  for (const tile of state.tiles) {
    if (tile.terrain === "water") continue;
    tile.terrain = "plain";
    tile.resource = { kind: "food", amount: 1, maxAmount: 1 };
  }
  state.events = [];
  state.processedCommandIds = [];
  return state;
}

function addTraderPair(state, index) {
  const factionId = state.factions[0].id;
  const seller = {
    ...structuredClone(state.agents[0]),
    id: `seller-${String(index).padStart(2, "0")}`,
    factionId,
    position: { x: 8, y: 6 },
    autonomy: false,
    energy: 100,
    inventory: { wood: 10, stone: 0, food: 0, water: 0 },
  };
  const buyer = {
    ...structuredClone(state.agents[0]),
    id: `buyer-${String(index).padStart(2, "0")}`,
    factionId,
    position: { x: 8, y: 6 },
    autonomy: false,
    energy: 100,
    inventory: { wood: 0, stone: 10, food: 0, water: 0 },
  };
  delete buyer.task;
  seller.task = {
    source: "external",
    issuedAtTick: state.tick,
    type: "trade",
    targetAgentId: buyer.id,
    offer: { wood: 4, stone: 0, food: 0, water: 0 },
    request: { wood: 0, stone: 4, food: 0, water: 0 },
  };
  state.agents.push(seller, buyer);
  return { seller, buyer };
}

function addMarket(state, overrides = {}) {
  const market = {
    id: "market-1",
    factionId: state.factions[0].id,
    type: "market",
    position: { x: 9, y: 6 },
    status: "active",
    progress: 11,
    requiredProgress: 11,
    storage: { wood: 20, stone: 20, food: 0, water: 0 },
    ...overrides,
  };
  state.structures.push(market);
  return market;
}

function prepare(state) {
  // Only the trader pairs should act; remove the initial population.
  state.agents = state.agents.filter((agent) => agent.id.startsWith("seller-") || agent.id.startsWith("buyer-"));
  return state;
}

test("a trade inside the market service radius pays the receiver a bonus from market stock", () => {
  const state = baseWorld();
  const { seller, buyer } = addTraderPair(state, 0);
  const market = addMarket(state);
  prepare(state);
  const next = simulate(state).state;
  const sold = next.agents.find((agent) => agent.id === seller.id);
  const bought = next.agents.find((agent) => agent.id === buyer.id);
  assert.equal(bought.inventory.wood, 4 + 1);
  assert.equal(sold.inventory.stone, 4 + 1);
  const after = next.structures.find((structure) => structure.id === market.id);
  assert.equal(after.storage.wood, 20 - 1);
  assert.equal(after.storage.stone, 20 - 1);
  const completed = next.events.find((event) => event.kind === "trade_completed");
  assert.ok(completed);
  assert.equal(completed.data.marketBonus.marketId, market.id);
  assert.equal(completed.data.marketBonus.bonus.wood, 1);
  assert.equal(completed.data.marketBonus.bonus.stone, 1);
});

test("trades beyond the market service capacity settle without a bonus", () => {
  const state = baseWorld();
  const pairs = [];
  for (let index = 0; index < 6; index += 1) pairs.push(addTraderPair(state, index));
  addMarket(state);
  prepare(state);
  const next = simulate(state).state;
  // Agents act in id order: seller-00..seller-05. market serviceCapacity is 5,
  // so the first five trades are serviced and the sixth is not.
  for (let index = 0; index < 6; index += 1) {
    const bought = next.agents.find((agent) => agent.id === pairs[index].buyer.id);
    assert.equal(bought.inventory.wood, index < 5 ? 5 : 4, `pair ${index}`);
  }
  const completedEvents = next.events.filter((event) => event.kind === "trade_completed");
  assert.equal(completedEvents.filter((event) => event.data.marketBonus !== undefined).length, 5);
});

test("an empty market stocks nothing and the trade settles without a bonus", () => {
  const state = baseWorld();
  const { seller, buyer } = addTraderPair(state, 0);
  addMarket(state, { storage: { wood: 0, stone: 0, food: 0, water: 0 } });
  prepare(state);
  const next = simulate(state).state;
  const bought = next.agents.find((agent) => agent.id === buyer.id);
  const sold = next.agents.find((agent) => agent.id === seller.id);
  assert.equal(bought.inventory.wood, 4);
  assert.equal(sold.inventory.stone, 4);
  const completed = next.events.find((event) => event.kind === "trade_completed");
  assert.equal(completed.data.marketBonus, undefined);
});

test("a trade outside the market service radius gets no bonus", () => {
  const state = baseWorld();
  const { buyer } = addTraderPair(state, 0);
  addMarket(state, { position: { x: 2, y: 5 } });
  prepare(state);
  const next = simulate(state).state;
  const bought = next.agents.find((agent) => agent.id === buyer.id);
  assert.equal(bought.inventory.wood, 4);
});

test("a market of another faction services no trade", () => {
  const state = baseWorld();
  const { buyer } = addTraderPair(state, 0);
  const market = addMarket(state, { factionId: "faction-that-does-not-exist" });
  prepare(state);
  const next = simulate(state).state;
  const bought = next.agents.find((agent) => agent.id === buyer.id);
  assert.equal(bought.inventory.wood, 4);
  const after = next.structures.find((structure) => structure.id === market.id);
  assert.equal(after.storage.wood, 20);
});
