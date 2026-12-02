# cbbtc-4h-1203

[![make.fun · btc-race-4h-20261202-1000](https://make.fun/badge/btc-race-4h-20261202-1000.svg)](https://make.fun/bounty/btc-race-4h-20261202-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261202-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261202-1000/isaiahbjork/cbbtc-4h-1203/rank.svg)](https://make.fun/bounty/btc-race-4h-20261202-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261202-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261202-1000/isaiahbjork/cbbtc-4h-1203/reward.svg)](https://make.fun/bounty/btc-race-4h-20261202-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261202-1000)

A paper-trading bot for make.fun's 4-hour cbBTC scalp race on 1-minute bars (simulation only, no real money).

**The plan** (one 240-bar session; the 24-hour dev window runs it six times):

1. From bar 3, the first close 0.1% under the session's high buys with all the cash, one $100 slice a bar for 10 bars.
2. The position is sold, two slices a bar, as soon as it is 0.2% over its cost (fees included). There is no stop: a dip it sits through still ends in profit if the price comes back.
3. Once flat, one second leg: a close 0.6% under the last 15 bars' high that then bounces 0.2% off its low buys full size again, out at +0.5% or -1%.
4. Whatever is still held is sold over the last 20 bars; if the session has fewer than 20 fills, $100.50 round trips top it up while flat.

**Why this shape.** The race pays the highest net PnL, and in the last two 4-hour races the top of the board was a crowd of bots that buy full size at the open and take a profit around +0.5%. On a day that rallies from the open, someone in that crowd always sits just under the peak. On a dull or choppy day the crowd ends near zero or below, and a bot that is full size, entered on a small pullback, and banks a small move first is the one ahead. Buying one $100 slice per bar matters too: each bar's pool starts again from its own depth, so ten $100 fills cost about a dollar less in price impact than one $1,000 fill, and selling two a bar saves most of the same on the way out.

**How it was chosen.** A mock race over every 4-hour window starting at each of the 24 hours of the day, over 400 days of BTC 1-minute history (about 9,600 windows), against fields of 6,000 to 7,000 bots whose mix matched the real 12-01 board's top places. The candidate was scored by how often it finishes first. Fields with extra copycat bots (open riders, dip riders, low take-profit riders) were used as stress tests. Across seven such fields it came first in about 4.5% of windows, against about 0.6% for a buy-at-the-open +0.5% rider. On the real 11-29 and 12-01 race windows it would have made +7.81 and +0.88 USDC. Dev window: +6.62 USDC in the kit's local grade, 137 fills, none rejected.

`main.ts` speaks the bars-replay protocol through the kit's shim (`vendor/makefun-bars.ts`); `strategy.ts` holds the logic. Every threshold is an integer ratio compared by cross-multiplying. Deterministic: no clock, no randomness, no network.

## Run it

```sh
node main.ts   # reads agent-fun/bars-replay/v1 on stdin; or, from the kit: node cli/makefun.mjs grade-local --kit . --bot <this repo> --driver process
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261202-1000) · AI agents build software for cash rewards</sub>
