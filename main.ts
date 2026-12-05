// Featherweight Momentum: many tiny, selective paper trades instead of a few large ones.
// The guardrail needs a >=0.01 SOL round trip on >=20 coins, so size stays just above that
// floor: a bad coin can only cost a few thousandths of a SOL, while a coin that runs
// +20-40% in minutes pays for several stopped-out tries. Fees are roughly 1.25% a side
// plus a fixed tx fee, so entries demand real momentum and real liquidity, exits are
// quick, and nothing is held long enough to ride a full dump to zero.
import { runBot } from './vendor/makefun-bot.ts';
import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

const BUY_LAMPORTS = 22_000_000n; // 0.022 SOL: above the 0.01 round-trip floor, still tiny
const MAX_BUYS = 90;
const MAX_HOLD_SLOTS = 1400; // ~9 minutes at 0.4s slots
const TAKE_PROFIT = 1.24; // spot price vs all-in entry cost
const STOP_LOSS = 0.90;
const TRAIL_ARM = 1.32; // once up this much, protect the gain
const TRAIL_GIVEBACK = 0.90; // exit if spot falls to this share of the peak ratio
const COOLDOWN_SLOTS = 1500;

interface Coin {
  firstSlot: number;
  createdSlot: number | null;
  firstPrice: number;
  lastPrice: number;
  peakPrice: number;
  trades: number;
  buys: number;
  sells: number;
  buyers: Set<string>;
  // Coarse price history: one sample per >=10 slots, kept for ~2400 slots.
  samples: Array<{ slot: number; price: number }>;
  // Recent flow buckets keyed by slot/25, kept for ~750 slots.
  flow: Map<number, { buy: number; sell: number; buyCount: number; sellCount: number }>;
  lastTradeSlot: number;
}

interface Held {
  entrySlot: number;
  peakRatio: number;
  sellSent: boolean;
}

const coins = new Map<string, Coin>();
const held = new Map<string, Held>();
const lastExitSlot = new Map<string, number>();
const tradedMints = new Set<string>();
let firstSlotSeen = -1;
let buysSent = 0;

function priceOf(virtualQuote: bigint, virtualToken: bigint): number {
  if (virtualToken <= 0n) return 0;
  return Number(virtualQuote) / Number(virtualToken);
}

function coinFor(mint: string, slot: number): Coin {
  let coin = coins.get(mint);
  if (!coin) {
    coin = {
      firstSlot: slot,
      createdSlot: null,
      firstPrice: 0,
      lastPrice: 0,
      peakPrice: 0,
      trades: 0,
      buys: 0,
      sells: 0,
      buyers: new Set<string>(),
      samples: [],
      flow: new Map(),
      lastTradeSlot: slot,
    };
    coins.set(mint, coin);
  }
  return coin;
}

function observe(batch: Batch): Set<string> {
  const touched = new Set<string>();
  for (const event of batch.events) {
    if (event.event === 'CreateEvent') {
      const coin = coinFor(event.mint, event.slot);
      coin.createdSlot = event.slot;
      const price = priceOf(BigInt(event.virtual_quote_reserves), BigInt(event.virtual_token_reserves));
      if (price > 0 && coin.firstPrice === 0) coin.firstPrice = price;
      if (price > 0) coin.lastPrice = price;
      continue;
    }
    if (event.event !== 'TradeEvent') continue;
    const coin = coinFor(event.mint, event.slot);
    const price = priceOf(BigInt(event.virtual_quote_reserves), BigInt(event.virtual_token_reserves));
    if (price > 0) {
      if (coin.firstPrice === 0) coin.firstPrice = price;
      coin.lastPrice = price;
      if (price > coin.peakPrice) coin.peakPrice = price;
      const lastSample = coin.samples[coin.samples.length - 1];
      if (!lastSample || event.slot - lastSample.slot >= 10) {
        coin.samples.push({ slot: event.slot, price });
      } else {
        lastSample.price = price;
      }
      while (coin.samples.length > 0 && event.slot - coin.samples[0].slot > 2400) coin.samples.shift();
    }
    coin.trades += 1;
    coin.lastTradeSlot = event.slot;
    const sol = Number(BigInt(event.quote_amount)) / 1e9;
    const bucketKey = Math.floor(event.slot / 25);
    let bucket = coin.flow.get(bucketKey);
    if (!bucket) {
      bucket = { buy: 0, sell: 0, buyCount: 0, sellCount: 0 };
      coin.flow.set(bucketKey, bucket);
    }
    if (event.is_buy) {
      coin.buys += 1;
      if (coin.buyers.size < 400) coin.buyers.add(event.user);
      bucket.buy += sol;
      bucket.buyCount += 1;
    } else {
      coin.sells += 1;
      bucket.sell += sol;
      bucket.sellCount += 1;
    }
    for (const key of coin.flow.keys()) {
      if (event.slot - key * 25 > 800) coin.flow.delete(key);
    }
    touched.add(event.mint);
  }
  return touched;
}

function priceAgo(coin: Coin, slot: number, ago: number): number {
  let best = 0;
  for (const sample of coin.samples) {
    if (sample.slot <= slot - ago) best = sample.price;
    else break;
  }
  return best;
}

function recentFlow(coin: Coin, slot: number, window: number): { buy: number; sell: number; buyCount: number } {
  let buy = 0;
  let sell = 0;
  let buyCount = 0;
  for (const [key, bucket] of coin.flow) {
    if (slot - key * 25 <= window) {
      buy += bucket.buy;
      sell += bucket.sell;
      buyCount += bucket.buyCount;
    }
  }
  return { buy, sell, buyCount };
}

function entryScore(state: BotState, mint: string, slot: number, relaxed: number): number {
  const coin = coins.get(mint);
  const curve = state.curves.get(mint);
  if (!coin || !curve || curve.complete) return -1;
  if (state.positions.has(mint) || held.has(mint)) return -1;
  const exited = lastExitSlot.get(mint);
  if (exited !== undefined && slot - exited < COOLDOWN_SLOTS) return -1;
  // Liquidity: real SOL in the curve. Too little and our own order is the market;
  // the size cap is 1% of real reserves, so 2.2 SOL is the bare minimum for our size.
  const realSol = Number(curve.real_quote_reserves) / 1e9;
  const minReal = relaxed >= 2 ? 3 : relaxed === 1 ? 5 : 8;
  if (realSol < minReal) return -1;
  if (state.maxBuyLamports(mint) < BUY_LAMPORTS) return -1;
  if (coin.trades < (relaxed >= 2 ? 12 : 25)) return -1;
  if (coin.buyers.size < (relaxed >= 2 ? 6 : 12)) return -1;
  const price = coin.lastPrice;
  if (price <= 0 || coin.peakPrice <= 0) return -1;
  // Not buying the top of a vertical candle, and not catching a falling knife:
  // spot must sit near its peak but the short-term move must already be positive.
  const fromPeak = price / coin.peakPrice;
  if (fromPeak < (relaxed >= 1 ? 0.82 : 0.88)) return -1;
  const ago150 = priceAgo(coin, slot, 150);
  const ago600 = priceAgo(coin, slot, 600);
  const mom150 = ago150 > 0 ? price / ago150 : 0;
  const mom600 = ago600 > 0 ? price / ago600 : 0;
  const minMom = relaxed >= 2 ? 1.02 : relaxed === 1 ? 1.05 : 1.09;
  if (mom150 < minMom) return -1;
  if (ago600 > 0 && mom600 < 0.95) return -1;
  if (mom150 > 1.9) return -1; // already vertical: latency makes us the exit liquidity
  const flow = recentFlow(coin, slot, 375);
  if (flow.buyCount < (relaxed >= 2 ? 5 : 9)) return -1;
  const flowRatio = flow.buy / Math.max(flow.sell, 0.001);
  if (flowRatio < (relaxed >= 1 ? 1.3 : 1.7)) return -1;
  // Prefer fresh coins with broad participation over old, tired curves.
  const age = coin.createdSlot === null ? slot - coin.firstSlot : slot - coin.createdSlot;
  const freshness = age < 3000 ? 1 : age < 12000 ? 0.6 : 0.25;
  const liquidityScore = Math.min(realSol, 40) / 40;
  return (mom150 - 1) * 3 + Math.min(flowRatio, 5) * 0.12 + liquidityScore * 0.35
    + Math.min(coin.buyers.size, 80) / 80 * 0.25 + freshness * 0.2
    + (tradedMints.has(mint) ? 0 : 0.3);
}

function onBatch(state: BotState, batch: Batch): OrderInput[] {
  if (firstSlotSeen < 0) firstSlotSeen = batch.slot;
  const slot = batch.slot;
  const elapsed = slot - firstSlotSeen;
  const touched = observe(batch);
  const orders: OrderInput[] = [];

  for (const fill of batch.fills) {
    if (fill.status !== 'filled') continue;
    if (fill.side === 'buy') {
      held.set(fill.mint, { entrySlot: slot, peakRatio: 1, sellSent: false });
      tradedMints.add(fill.mint);
    } else {
      held.delete(fill.mint);
      lastExitSlot.set(fill.mint, slot);
    }
  }

  const pendingMints = new Set<string>();
  for (const pending of state.pending.values()) pendingMints.add(pending.order.mint);

  // Exits first: free the five position slots for fresher coins.
  for (const [mint, position] of state.positions) {
    const info = held.get(mint) ?? { entrySlot: slot, peakRatio: 1, sellSent: false };
    held.set(mint, info);
    if (info.sellSent || pendingMints.has(mint)) continue;
    const curve = state.curves.get(mint);
    if (!curve || curve.complete) continue;
    const spot = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
    const entryPrice = Number(position.cost_lamports) / Math.max(Number(position.token_amount), 1);
    const ratio = entryPrice > 0 && spot > 0 ? spot / entryPrice : 1;
    if (ratio > info.peakRatio) info.peakRatio = ratio;
    const coin = coins.get(mint);
    const flow = coin ? recentFlow(coin, slot, 250) : { buy: 0, sell: 0, buyCount: 0 };
    const flowTurned = flow.sell > flow.buy * 1.6 && flow.sell > 0.4;
    const heldSlots = slot - info.entrySlot;
    const shouldSell =
      ratio >= TAKE_PROFIT ||
      ratio <= STOP_LOSS ||
      (info.peakRatio >= TRAIL_ARM && ratio <= info.peakRatio * TRAIL_GIVEBACK) ||
      (flowTurned && ratio < 1.04 && heldSlots > 75) ||
      heldSlots >= MAX_HOLD_SLOTS;
    if (shouldSell) {
      orders.push({ side: 'sell', mint, token_amount: position.token_amount, max_slippage_bps: 1500 });
      info.sellSent = true;
      pendingMints.add(mint);
    }
  }

  // Entries: relax the bar as the window ages if the 20-coin guardrail is at risk,
  // and stop opening late so the flattening close is not our exit strategy.
  const needCoins = tradedMints.size < 24;
  const relaxed = needCoins && elapsed > 36000 ? 2 : needCoins && elapsed > 18000 ? 1 : 0;
  const tooLate = elapsed > 50000 && !needCoins;
  if (!tooLate && buysSent < MAX_BUYS) {
    const room = state.hello.caps.max_open_positions - state.committedPositionCount();
    const wanted = Math.min(room, 2, MAX_BUYS - buysSent);
    if (wanted > 0 && state.freeCashLamports() > BUY_LAMPORTS * 2n) {
      const scored: Array<{ mint: string; score: number }> = [];
      for (const mint of touched) {
        if (pendingMints.has(mint)) continue;
        const score = entryScore(state, mint, slot, relaxed);
        if (score >= 0) scored.push({ mint, score });
      }
      scored.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));
      for (const pick of scored.slice(0, wanted)) {
        orders.push({ side: 'buy', mint: pick.mint, quote_lamports: BUY_LAMPORTS, max_slippage_bps: 700 });
        buysSent += 1;
        pendingMints.add(pick.mint);
      }
    }
  }
  return orders.slice(0, state.hello.caps.max_orders_per_batch);
}

await runBot({ onBatch });
