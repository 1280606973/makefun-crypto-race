// Walk-forward sanity backtest of the live signal on recent Coinbase
// 15-minute candles. Ticks hourly, slices like the live bot, charges
// 0.10% fee per fill. This is a smoke test of the logic, not a promise:
// three days of candles cannot prove a 24-hour race outcome.

import { targetFraction } from './bot.mjs';

const SYMBOLS = ['BTC-USD', 'ETH-USD', 'SOL-USD'];
const FEE = 0.001;

async function candles(symbol) {
  const res = await fetch(`https://api.exchange.coinbase.com/products/${symbol}/candles?granularity=900`, {
    headers: { accept: 'application/json', 'user-agent': 'harbor-trend-crypto/1.0' },
  });
  if (!res.ok) throw new Error(`candles ${symbol}: HTTP ${res.status}`);
  const rows = await res.json();
  return rows.map((r) => ({ t: r[0], close: Number(r[4]) })).reverse();
}

async function main() {
  const series = {};
  for (const symbol of SYMBOLS) series[symbol] = await candles(symbol);
  const length = Math.min(...SYMBOLS.map((s) => series[s].length));
  let equity = 100000;
  let peak = equity;
  let maxDrawdown = 0;
  let fills = 0;
  let fees = 0;
  const holdings = Object.fromEntries(SYMBOLS.map((s) => [s, 0])); // signed USD value

  for (let i = 110; i < length; i += 4) {
    // Mark holdings to this tick's prices first.
    for (const symbol of SYMBOLS) {
      const prev = series[symbol][i - 4].close;
      const now = series[symbol][i].close;
      const gain = holdings[symbol] * (now / prev - 1);
      equity += gain;
      holdings[symbol] += gain;
    }
    for (const symbol of SYMBOLS) {
      const closes = series[symbol].slice(0, i + 1).map((r) => r.close);
      const { target } = targetFraction(closes);
      let delta = target * equity - holdings[symbol];
      const cap = 0.02 * equity;
      if (Math.abs(delta) > cap) delta = Math.sign(delta) * cap;
      const minTicket = target === 0 && holdings[symbol] !== 0 ? 400 : 1000;
      if (Math.abs(delta) < minTicket) continue;
      const fee = Math.abs(delta) * FEE;
      equity -= fee;
      fees += fee;
      holdings[symbol] += delta;
      fills += 1;
    }
    peak = Math.max(peak, equity);
    maxDrawdown = Math.max(maxDrawdown, 1 - equity / peak);
  }

  console.log(JSON.stringify({
    candlesPerSymbol: length,
    hoursSimulated: Math.floor((length - 110) / 4),
    startEquity: 100000,
    endEquity: Math.round(equity),
    returnPct: Number(((equity / 100000 - 1) * 100).toFixed(3)),
    maxDrawdownPct: Number((maxDrawdown * 100).toFixed(3)),
    fills,
    feesUsd: Math.round(fees),
    openHoldingsUsd: Object.fromEntries(Object.entries(holdings).map(([k, v]) => [k, Math.round(v)])),
  }, null, 2));
}

main().catch((err) => { console.error(err.message); process.exit(1); });
