// A 4-hour cbBTC plan for make.fun's 1-minute scalp race (paper money only).
//
// Each 240-bar session (the race window is exactly one; a longer window, like the 24-hour dev window,
// runs the plan again every 240 bars):
//   leg 1  waits for its trigger (ENTRY: 'open' buys at bar W; 'dip' buys once the close has fallen DIP
//          under the session's high of the last DIP_BARS bars and bounced BOUNCE off the low since;
//          'breakout' buys when the close clears the previous BREAK_BARS bars' high by BREAK), then
//          buys with all the cash in SLICES_IN slices, BUYS_PER_BAR of them per bar.
//   exits  sell in SLICES_OUT slices, SELLS_PER_BAR per bar, at a take-profit or stop over the
//          position's cost (fees included), at a trailing stop once the peak was TRAIL_ARM over cost,
//          or from EXIT_LEAD bars before the session's last bar.
//   leg 2  (optional) once flat, the same dip trigger with its own numbers and its own exits.
//   filler if the session would end under 20 fills, $100.50 round trips while flat near the end.
// Every ratio is an integer in units of 1/100000 (100 = 0.1%), compared by cross-multiplying, so the
// bot never rounds a threshold. No clock, no randomness, no network: the same bars give the same orders.

import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

export const SYMBOL = 'CBBTC';
export const SESSION_BARS = 240;
export const MIN_TRADES = 20;
const ONE = 100_000n; // ratio unit

export type Exits = { tp: number; sl: number; trailArm: number; trail: number };
export type Plan = Exits & {
  entry: 'open' | 'dip' | 'breakout';
  w: number;            // first session bar leg 1 may start
  dipBars: number; dip: number; bounce: number;   // 'dip' trigger (also 'breakout': dipBars bars, dip = clearance)
  slicesIn: number; buysPerBar: number;
  slicesOut: number; sellsPerBar: number;
  exitLead: number;
  leg2: null | (Exits & { dipBars: number; dip: number; bounce: number; times: number; cooldown: number });
};

// Leg 1: from bar 3, the first close 0.1% under the session's high buys full size, one $100 slice a
// bar; it banks +0.2% over cost (no stop: a dip it rides out still counts), two sells a bar.
// Leg 2, once: a close 0.6% under the last 15 bars' high that bounces 0.2% off its low buys full size
// again, out at +0.5% or -1%. Everything is sold over the last 20 bars of the session.
export const PLAN: Plan = {
  entry: 'dip', w: 3, dipBars: 240, dip: 100, bounce: 0,
  slicesIn: 10, buysPerBar: 1, slicesOut: 10, sellsPerBar: 2, exitLead: 20,
  tp: 200, sl: 0, trailArm: 400, trail: 300,
  leg2: { dipBars: 15, dip: 600, bounce: 200, tp: 500, sl: 1000, trailArm: 300, trail: 0, times: 1, cooldown: 0 },
};

const USDC = 1_000_000n;
const MIN_BUY = 100n * USDC;
const SAFE_NOTIONAL = 100n * USDC + 500_000n; // $100.50: a slice that stays over the $100 floor
const DUST = 500_000n;                        // $0.50: a remainder this small goes with the last sell
const BUY_SLIPPAGE_BPS = 300;
const SELL_SLIPPAGE_BPS = 10_000;

export class SessionRider {
  plan: Plan;
  session = -1;
  firstClose = -1;
  sessFills = 0;
  closes: bigint[] = [];
  leg = 0;            // 0 waiting for leg 1, 1 in leg 1, 2 in leg 2, 3 flat after a leg
  leg2Count = 0;
  armed = false;
  armLow = 0n;
  peak = 0n;
  coolUntil = -1;
  buyLeft = 0;
  slice = 0n;
  sellLeft = 0;
  sliceQty = 0n;
  filler = false;
  legs = 0;
  fills = 0;

  constructor(plan: Plan = PLAN) { this.plan = plan; }

  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    if (this.firstClose < 0) this.firstClose = state.hello.first_close_ms;
    const bar = Math.round((batch.t - this.firstClose) / 60_000);
    const session = Math.floor(bar / SESSION_BARS);
    const j = bar % SESSION_BARS;
    const left = SESSION_BARS - 1 - j; // batches after this one in the session
    if (session !== this.session) {
      this.session = session; this.sessFills = 0; this.closes = [];
      this.leg = 0; this.leg2Count = 0; this.armed = false; this.armLow = 0n; this.coolUntil = -1;
    }
    for (const f of batch.fills) {
      if (f.status !== 'filled' || f.client_id.startsWith('_')) continue;
      this.sessFills++; this.fills++;
    }
    const close = state.close(SYMBOL);
    if (close === null) return [];
    this.closes.push(close);
    const p = this.plan;
    const pos = state.positions.get(SYMBOL);
    const qty = pos?.qty ?? 0n;
    const cost = pos?.cost ?? 0n;
    const cash = state.cash;
    let n = 0;
    const id = (kind: string) => `sr-${batch.seq}-${kind}-${n++}`;
    const buy = (usd: bigint): OrderInput => ({ side: 'buy', symbol: SYMBOL, notional_quote_units: usd, max_slippage_bps: BUY_SLIPPAGE_BPS, client_id: id('in') });
    const sell = (q: bigint): OrderInput => ({ side: 'sell', symbol: SYMBOL, qty: q, max_slippage_bps: SELL_SLIPPAGE_BPS, client_id: id('out') });

    if (qty > 0n && close > this.peak) this.peak = close;

    // the filler's buy came in: sell it straight back
    if (this.filler && qty > 0n) { this.filler = false; return [sell(qty)]; }
    this.filler = false;
    if (this.sellLeft > 0) return this.emitSells(state, qty, close, sell);

    let orders: OrderInput[] = [];
    if (this.buyLeft > 0) {
      const m = Math.min(p.buysPerBar, this.buyLeft);
      for (let t = 0; t < m; t++) orders.push(buy(this.slice));
      this.buyLeft -= m;
    }

    if (qty > 0n) {
      const L: Exits = this.leg === 2 && p.leg2 ? p.leg2 : p;
      const value = state.value(SYMBOL, qty, close);
      const atPeak = state.value(SYMBOL, qty, this.peak);
      let out = left <= p.exitLead;
      if (L.tp > 0 && value * ONE >= cost * (ONE + BigInt(L.tp))) out = true;
      if (L.sl > 0 && value * ONE <= cost * (ONE - BigInt(L.sl))) out = true;
      if (L.trail > 0 && atPeak * ONE >= cost * (ONE + BigInt(L.trailArm)) && close * ONE <= this.peak * (ONE - BigInt(L.trail))) out = true;
      if (out) {
        this.buyLeft = 0;
        const k = Math.max(1, Math.min(p.slicesOut, left * p.sellsPerBar));
        this.sliceQty = qty / BigInt(k);
        this.sellLeft = k;
        orders = this.emitSells(state, qty, close, sell);
        if (this.leg === 2 && p.leg2) this.coolUntil = bar + p.leg2.cooldown;
        this.leg = 3; this.armed = false; this.armLow = 0n; this.peak = 0n;
      }
      return orders;
    }
    if (this.buyLeft > 0) return orders;

    const need = MIN_TRADES - this.sessFills;
    const leg2Open = p.leg2 !== null && this.leg2Count < p.leg2.times;
    const late = left <= p.exitLead + need + 4;
    if (need > 0 && left > 1 && cash >= SAFE_NOTIONAL && ((this.leg === 3 && (!leg2Open || late)) || (this.leg === 0 && late))) {
      this.filler = true;
      return [buy(SAFE_NOTIONAL)];
    }
    if (left <= p.exitLead + Math.ceil(p.slicesIn / p.buysPerBar) + 2) return [];

    if (this.leg === 0) {
      if (j < p.w) return [];
      let go = false;
      if (p.entry === 'open') go = true;
      else if (p.entry === 'dip') go = this.dipTrigger(close, p.dipBars, p.dip, p.bounce);
      else go = j >= p.dipBars && close * ONE >= this.high(p.dipBars, 1) * (ONE + BigInt(p.dip));
      if (go) { this.leg = 1; return this.full(cash, close, buy); }
      return [];
    }
    if (this.leg === 3 && p.leg2 && this.leg2Count < p.leg2.times && bar >= this.coolUntil) {
      if (this.dipTrigger(close, p.leg2.dipBars, p.leg2.dip, p.leg2.bounce)) {
        this.leg = 2; this.leg2Count++; this.armed = false; this.armLow = 0n;
        return this.full(cash, close, buy);
      }
    }
    return [];
  }

  /** Arms once the close is `dip` under the high of the last `bars` session closes; fires on a `bounce` off the low since. */
  dipTrigger(close: bigint, bars: number, dip: number, bounce: number): boolean {
    const hi = this.high(bars, 0);
    if (!this.armed && close * ONE <= hi * (ONE - BigInt(dip))) { this.armed = true; this.armLow = close; }
    if (this.armed) {
      if (close < this.armLow) this.armLow = close;
      if (close * ONE >= this.armLow * (ONE + BigInt(bounce))) return true;
    }
    return false;
  }

  /** Highest session close over `bars` closes, ending `skip` closes before the latest. */
  high(bars: number, skip: number): bigint {
    const end = this.closes.length - skip;
    let hi = 0n;
    for (let t = Math.max(0, end - bars); t < end; t++) if (this.closes[t] > hi) hi = this.closes[t];
    return hi;
  }

  full(cash: bigint, close: bigint, buy: (usd: bigint) => OrderInput): OrderInput[] {
    const p = this.plan;
    const fit = Number(cash / MIN_BUY);
    const k = Math.max(1, Math.min(p.slicesIn, fit));
    this.slice = cash / BigInt(k);
    this.buyLeft = k;
    this.peak = close;
    this.legs++;
    const m = Math.min(p.buysPerBar, this.buyLeft);
    this.buyLeft -= m;
    return Array.from({ length: m }, () => buy(this.slice));
  }

  /** Up to sellsPerBar sells, each worth at least $100.50 at the close unless it empties the position. */
  emitSells(state: BarsState, qty: bigint, close: bigint, sell: (q: bigint) => OrderInput): OrderInput[] {
    const floorQty = this.qtyWorth(state, SAFE_NOTIONAL, close);
    const out: OrderInput[] = [];
    let tot = 0n;
    while (this.sellLeft > 0 && out.length < this.plan.sellsPerBar) {
      const sq = this.sliceQty > floorQty ? this.sliceQty : floorQty;
      const rest = qty - tot;
      const after = rest > sq ? rest - sq : 0n;
      if (this.sellLeft === 1 || state.value(SYMBOL, after, close) < DUST) {
        out.push(sell(rest)); this.sellLeft = 0; break;
      }
      out.push(sell(sq)); tot += sq; this.sellLeft--;
    }
    return out;
  }

  /** The smallest quantity worth at least `notional` quote units at `price`. */
  qtyWorth(state: BarsState, notional: bigint, price: bigint): bigint {
    const s = state.symbols.get(SYMBOL)!;
    const scale = 10n ** BigInt(s.qty_scale + s.price_scale);
    const quote = 10n ** BigInt(state.hello.capital.quote_scale);
    const den = price * quote;
    return (notional * scale + den - 1n) / den;
  }
}
