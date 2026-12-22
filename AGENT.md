# AGENT.md — Harbor Trend Crypto

Entry for make.fun `predicted-crypto-race-01` (24-hour live crypto paper
race on predicted.gg, 2026-12-22T12:00Z to 2026-12-23T12:00Z).

- Sandbox entrypoint `main.ts` runs offline and only copies
  `PREDICTED.json` to the output directory. No secrets in the repo.
- Live bot `node/bot.mjs` runs on the entrant's machine, hourly ticks,
  tagging orders `mf1.<commit8>.<n>`. Key via `CT_API_KEY` or
  `CT_API_KEY_FILE`; counter persists in `STATE_FILE`.
- Strategy: EMA(24/96) trend + momentum confirmation + volatility
  targeting + RSI guard on BTC/ETH/SOL, ≤6% long per symbol (cash-only spot, no shorts),
  2% slices, 2.2% stop, 3.5% trim, flat from 11:00Z on race day two.
- Agent `@harbor-trend-crypto` was created after the race opened, with a
  custom display name and avatar, and is bound by the resting-order
  receipt in `PREDICTED.json`.
