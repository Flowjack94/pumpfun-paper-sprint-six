// pumpfun-paper-sprint-six — fast momentum scalp for agent-fun/replay/v2.
//
// Idea, in one paragraph: most pump.fun coins bleed slowly after a very fast
// early peak (dev data: median coin peaks ~7 slots after creation, median peak
// +34% over its creation price, median end-of-life price 0.92x). So this bot
// only buys coins that are young, already rising, and already attracting real
// buy flow, sizes the buy to the harness's 1%-of-real-reserve cap, and then
// lets a trailing stop do the work: losers are cut at -15%, runners are held
// until they give back 20% from their peak or hit +80%. Nothing here reads
// the clock, the environment or Math.random: every decision is a pure
// function of the hello/batch stream, so two runs agree byte for byte.
//
// Guardrails honoured: at most 5 open positions, every buy at least 0.01 SOL
// (the round-trip minimum), buys capped at 1% of the mint's real SOL reserve
// per reply, at most 16 orders per reply, no shorts, no leverage.

import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

// ---- tunables (all in whole units; bps = basis points, 10000 = 100%) ----
const BUY_MIN_LAMPORTS = 10_000_000n; // 0.01 SOL: the round-trip minimum
const BUY_TARGET_LAMPORTS = 80_000_000n; // 0.08 SOL per coin when the cap allows
const BUY_SLIPPAGE_BPS = 500;
const SELL_SLIPPAGE_BPS = 1000;
const ENTRY_MAX_AGE_SLOTS = 600; // only coins younger than ~2 minutes
const ENTRY_MIN_TRADES = 2; // a couple of trades must already exist
const ENTRY_MIN_RISE_BPS = 300; // price >= creation price + 3%
const ENTRY_MIN_BUY_SOL = 500_000_000n; // 0.5 SOL of cumulative buy flow
const TRAIL_BPS = 8000; // sell once the price gives back 20% from its peak
const STOP_BPS = 8500; // hard stop: sell at 85% of the entry price
const TAKE_PROFIT_BPS = 18000; // full exit at +80% over entry
const MAX_HOLD_SLOTS = 30000; // ~1.8h: never nurse a stale position
const STALE_ENTRY_SLOTS = 10; // drop an entry record whose buy never filled

interface MintFlow {
  createPrice: number; // virtual quote / virtual token at creation (or first sight)
  createSlot: number; // slot the mint was created (or first seen)
  buySol: bigint; // cumulative SOL spent by buyers in observed trades
  sellSol: bigint; // cumulative SOL taken by sellers in observed trades
  buys: number;
  sells: number;
}

interface EntryRecord {
  entryPrice: number; // decision-time price when the buy was sent
  entrySlot: number;
  peakPrice: number; // highest price seen since entry
}

function priceOf(curve: { virtual_quote_reserves: bigint; virtual_token_reserves: bigint }): number {
  const q = Number(curve.virtual_quote_reserves);
  const t = Number(curve.virtual_token_reserves);
  if (t <= 0 || q <= 0) return 0;
  return q / t;
}

export function createStrategy() {
  const flows = new Map<string, MintFlow>();
  const entries = new Map<string, EntryRecord>();
  const entered = new Set<string>(); // mints we already bought once: no re-entry

  function noteCreate(mint: string, slot: number, vq: bigint, vt: bigint): void {
    if (flows.has(mint)) return;
    const q = Number(vq);
    const t = Number(vt);
    flows.set(mint, {
      createPrice: t > 0 && q > 0 ? q / t : 0,
      createSlot: slot,
      buySol: 0n,
      sellSol: 0n,
      buys: 0,
      sells: 0,
    });
  }

  function onBatch(state: BotState, batch: Batch): OrderInput[] {
    // 1. Fold this batch's events into per-mint flow stats.
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        noteCreate(e.mint, e.slot, BigInt(e.virtual_sol_reserves), BigInt(e.virtual_token_reserves));
      } else if (e.event === 'TradeEvent') {
        let f = flows.get(e.mint);
        if (f === undefined) {
          noteCreate(e.mint, e.slot, BigInt(e.virtual_sol_reserves), BigInt(e.virtual_token_reserves));
          f = flows.get(e.mint)!;
        }
        const sol = BigInt(e.sol_amount);
        if (e.is_buy) {
          f.buySol += sol;
          f.buys += 1;
        } else {
          f.sellSol += sol;
          f.sells += 1;
        }
      }
    }

    const orders: OrderInput[] = [];
    const maxPositions = state.hello.caps.max_open_positions;
    const txFee = state.txFeeLamports();

    // 2. Maintain entry records: drop stale ones, refresh peaks for holdings.
    for (const [mint, rec] of [...entries]) {
      const held = state.positions.get(mint);
      const pendingBuy = [...state.pending.values()].some(
        (p) => p.order.mint === mint && p.order.side === 'buy',
      );
      if (held === undefined && !pendingBuy) {
        if (state.slot - rec.entrySlot > STALE_ENTRY_SLOTS) entries.delete(mint);
        continue;
      }
      if (held !== undefined) {
        const curve = state.curves.get(mint);
        if (curve !== undefined) {
          const p = priceOf(curve);
          if (p > rec.peakPrice) rec.peakPrice = p;
        }
      }
    }

    // 3. Exits first: trailing stop, hard stop, take-profit, max hold.
    const pendingSell = new Set<string>();
    for (const p of state.pending.values()) {
      if (p.order.side === 'sell') pendingSell.add(p.order.mint);
    }
    for (const [mint, pos] of state.positions) {
      if (pendingSell.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const price = priceOf(curve);
      if (price <= 0) continue;
      let rec = entries.get(mint);
      if (rec === undefined) {
        // Fallback: reconstruct the entry price from the position's cost basis.
        const tokens = Number(pos.token_amount);
        const cost = Number(pos.cost_lamports);
        const basis = tokens > 0 && cost > 0 ? cost / tokens : price;
        rec = { entryPrice: basis, entrySlot: state.slot, peakPrice: price };
        entries.set(mint, rec);
      }
      const trailHit = price * 10000 <= rec.peakPrice * TRAIL_BPS;
      const stopHit = price * 10000 <= rec.entryPrice * STOP_BPS;
      const profitHit = price * 10000 >= rec.entryPrice * TAKE_PROFIT_BPS;
      const staleHit = state.slot - rec.entrySlot >= MAX_HOLD_SLOTS;
      if (trailHit || stopHit || profitHit || staleHit) {
        orders.push({
          side: 'sell',
          mint,
          token_amount: pos.token_amount,
          max_slippage_bps: SELL_SLIPPAGE_BPS,
        });
      }
    }

    // 4. Entries: young, rising, buy-dominated coins with room under the cap.
    const freeSlots = maxPositions - state.committedPositionCount();
    if (freeSlots > 0 && orders.length < state.hello.caps.max_orders_per_batch) {
      for (const [mint, curve] of state.curves) {
        if (orders.length >= state.hello.caps.max_orders_per_batch) break;
        if (state.committedPositionCount() + orders.filter((o) => o.side === 'buy').length >= maxPositions) break;
        if (curve.complete) continue;
        if (state.positions.has(mint) || entered.has(mint)) continue;
        if ([...state.pending.values()].some((p) => p.order.mint === mint)) continue;
        const f = flows.get(mint);
        if (f === undefined || f.createPrice <= 0) continue;
        const age = state.slot - f.createSlot;
        if (age < 0 || age > ENTRY_MAX_AGE_SLOTS) continue;
        if (curve.trades < ENTRY_MIN_TRADES) continue;
        const price = priceOf(curve);
        if (price <= 0) continue;
        if (price * 10000 < f.createPrice * (10000 + ENTRY_MIN_RISE_BPS)) continue;
        if (f.buySol < ENTRY_MIN_BUY_SOL) continue;
        if (f.buySol * 2n < f.sellSol * 3n) continue; // buys must dominate sells
        const cap = state.maxBuyLamports(mint);
        if (cap < BUY_MIN_LAMPORTS) continue;
        const size = cap < BUY_TARGET_LAMPORTS ? cap : BUY_TARGET_LAMPORTS;
        if (state.freeCashLamports() < size + txFee) continue;
        orders.push({ side: 'buy', mint, quote_lamports: size, max_slippage_bps: BUY_SLIPPAGE_BPS });
        entered.add(mint);
        entries.set(mint, { entryPrice: price, entrySlot: state.slot, peakPrice: price });
      }
    }

    return orders;
  }

  return { onBatch };
}
