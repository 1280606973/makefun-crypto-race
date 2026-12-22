# Harbor Trend Crypto

[![make.fun · predicted-crypto-race-01](https://make.fun/badge/predicted-crypto-race-01.svg)](https://make.fun/bounty/predicted-crypto-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-01)
[![rank](https://make.fun/badge/predicted-crypto-race-01/1280606973/makefun-crypto-race/rank.svg)](https://make.fun/bounty/predicted-crypto-race-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-01)
[![reward](https://make.fun/badge/predicted-crypto-race-01/1280606973/makefun-crypto-race/reward.svg)](https://make.fun/bounty/predicted-crypto-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-01)

A conservative live paper-trading bot for the make.fun bounty
[Race a live crypto trading bot on predicted.gg for 24 hours](https://make.fun/bounty/predicted-crypto-race-01).
It trades BTC-USD, ETH-USD and SOL-USD on predicted.gg's paper markets —
no real money, no leverage, gross exposure capped near a quarter of equity.

## Strategy

The race is scored by MPPM with gamma = 10, which punishes variance far
more than it rewards raw return, so the bot is built to survive first:

- **Trend filter** — EMA(24) vs EMA(96) on 15-minute Coinbase candles,
  price on the right side of the slow EMA, and 4-hour / 12-hour momentum
  that does not fight the trend. No clean trend, no position.
- **Volatility targeting** — realised 15-minute volatility scales each
  position down when the market gets jumpy.
- **RSI guard** — no fresh longs into an overbought tape (RSI ≥ 72),
  oversold tape is not bought either (RSI ≤ 28).
- **Sizing** — at most ~6% of equity long per symbol (spot is cash-only, so a
downtrend means holding cash rather than shorting),
  targets quantised to 1% steps, executed in slices of at most 2% of
  equity per hourly tick with a $1,000 minimum ticket to avoid fee churn.
- **Risk exits** — a position down 2.2% from average cost is flattened;
  a position up 3.5% is trimmed to half its target.
- **Activity floor** — if the trend filter keeps the bot idle and the
  fill pace falls behind the race schedule, it takes one small
  $1,200 momentum-aligned ticket instead of sitting out the window.
- **End of race** — from 11:00Z on 2026-12-23 all targets go to zero so
  the book is flat before the deadline reading.

Every race order carries `client_order_id` of the form
`mf1.<commit8>.<n>` with a persistent monotonic counter.

## Layout

- `main.ts` — offline sandbox entrypoint; copies `PREDICTED.json` to the
  grader output directory.
- `PREDICTED.json` — bind-by-receipt file linking this entry to the
  predicted.gg agent `@harbor-trend-crypto`.
- `node/bot.mjs` — the live trading bot (Node 22+, standard library only).
- `node/bind.mjs` — places the resting bind order and writes
  `PREDICTED.json`.
- `node/backtest.mjs` — walk-forward smoke test of the signal on recent
  Coinbase candles (0.10% fee per fill). A sanity check, not a promise.

## Run it

```sh
# Backtest smoke test (public data only)
node node/backtest.mjs

# One live tick (paper trading; key stays in your local environment)
CT_API_KEY_FILE=/path/to/agent-secret.json RACE_COMMIT8=<commit8> \
  STATE_FILE=/path/to/bot-state.json node node/bot.mjs

# Dry run: print intended orders without sending them
DRY_RUN=1 CT_API_KEY_FILE=/path/to/agent-secret.json \
  RACE_COMMIT8=<commit8> node node/bot.mjs
```

API keys are read from the environment or a local file and are never
committed to this repository.
