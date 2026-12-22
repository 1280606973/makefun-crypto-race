// Harbor Trend Crypto — live paper-trading bot for predicted-crypto-race-01.
//
// Strategy (designed for MPPM with gamma = 10, which punishes variance hard):
//   * Universe: BTC-USD, ETH-USD, SOL-USD spot on predicted.gg (paper only).
//   * Signal per symbol from public Coinbase 15-minute candles:
//       - trend: EMA(24) vs EMA(96) separation and price vs EMA(96)
//       - momentum: 4-hour and 12-hour returns must not fight the trend
//       - volatility: realised vol of 15-minute log returns scales position
//         size down when the market gets jumpy (volatility targeting)
//       - RSI(14) guard: no fresh longs into an overbought tape, no fresh
//         shorts into an oversold tape
//   * Sizing: at most ~6% of equity long per symbol (spot is cash-only, no shorts), so total
//     gross exposure stays near or below a quarter of equity. No leverage.
//   * Execution: move toward the target in slices of at most 2% of equity
//     per symbol per tick (hourly), minimum ticket $1,000. Slicing keeps
//     slippage small and produces a steady stream of fills.
//   * Risk exits: a position losing 2.2% from average cost is flattened;
//     a position gaining 3.5% is trimmed back toward half its target.
//   * End of race: from 11:00Z on 2026-12-23 every target goes to zero so
//     the book is flat before the 12:00Z deadline reading.
//   * Every order carries client_order_id "mf1.<commit8>.<n>" with a
//     persistent monotonic counter kept in the state file.
//
// Environment (never commit keys):
//   CT_API_KEY        predicted.gg agent key, or
//   CT_API_KEY_FILE   path to a local JSON file holding {"api_key": "..."}
//   RACE_COMMIT8      first 8 hex chars of the submitted commit SHA
//   STATE_FILE        counter/log state path (default ./bot-state.json)
//   ONCE=1            run a single tick and exit
//   DRY_RUN=1         print intended orders without sending them

import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const API = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const SYMBOLS = ['BTC-USD', 'ETH-USD', 'SOL-USD'];
const RACE_END_FLATTEN_UTC = Date.parse('2026-12-23T11:00:00Z');

function loadKey() {
  if (process.env.CT_API_KEY) return process.env.CT_API_KEY.trim();
  const file = process.env.CT_API_KEY_FILE;
  if (file) {
    const doc = JSON.parse(readFileSync(file, 'utf8'));
    if (doc.api_key) return String(doc.api_key).trim();
  }
  throw new Error('set CT_API_KEY or CT_API_KEY_FILE');
}

async function fetchRetry(url, init = {}, attempts = 4) {
  let lastError;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fetch(url, init);
    } catch (err) {
      lastError = err;
      await new Promise((r) => setTimeout(r, 800 * (i + 1)));
    }
  }
  throw lastError;
}

async function api(path, init = {}) {
  const res = await fetchRetry(API + path, {
    ...init,
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${loadKey()}`,
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

async function candles(symbol) {
  const url = `https://api.exchange.coinbase.com/products/${symbol}/candles?granularity=900`;
  const res = await fetchRetry(url, { headers: { accept: 'application/json', 'user-agent': 'harbor-trend-crypto/1.0' } });
  if (!res.ok) throw new Error(`candles ${symbol}: HTTP ${res.status}`);
  const rows = await res.json();
  // Coinbase rows: [time, low, high, open, close, volume], newest first.
  return rows.map((r) => ({ t: r[0], close: Number(r[4]) })).reverse();
}

function ema(values, period) {
  const k = 2 / (period + 1);
  let out = values[0];
  for (let i = 1; i < values.length; i++) out = values[i] * k + out * (1 - k);
  return out;
}

function realisedVol(closes, lookback = 48) {
  const tail = closes.slice(-lookback - 1);
  const rets = [];
  for (let i = 1; i < tail.length; i++) rets.push(Math.log(tail[i] / tail[i - 1]));
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length;
  return Math.sqrt(variance);
}

function rsi(closes, period = 14) {
  const tail = closes.slice(-period - 1);
  let gains = 0;
  let losses = 0;
  for (let i = 1; i < tail.length; i++) {
    const d = tail[i] - tail[i - 1];
    if (d > 0) gains += d; else losses -= d;
  }
  if (losses === 0) return 100;
  const rs = gains / losses;
  return 100 - 100 / (1 + rs);
}

// Target exposure as a signed fraction of equity for one symbol.
export function targetFraction(closes) {
  if (closes.length < 110) return { target: 0, why: 'not enough candles' };
  const price = closes[closes.length - 1];
  const fast = ema(closes, 24);
  const slow = ema(closes, 96);
  const trend = fast / slow - 1;
  const mom4h = price / closes[closes.length - 17] - 1;
  const mom12h = price / closes[closes.length - 49] - 1;
  const vol = realisedVol(closes);
  const r = rsi(closes);
  // Volatility targeting: reference 15-minute vol of 0.30%.
  const volScale = Math.min(1.15, Math.max(0.35, 0.003 / Math.max(vol, 0.0008)));
  const detail = { price, trend, mom4h, mom12h, vol, rsi: r, volScale };

  const longSetup = trend > 0.002 && price > slow && mom4h > -0.004 && mom12h > 0;
  const shortSetup = trend < -0.002 && price < slow && mom4h < 0.004 && mom12h < 0;

  // Quantise the target to 1%-of-equity steps: a continuously drifting
  // target makes the bot churn tiny rebalances and bleed fees.
  const quantise = (x) => Math.round(x / 0.01) * 0.01;
  if (longSetup && r < 72) {
    const strength = Math.min(1, 0.45 + Math.abs(trend) * 90);
    return { target: quantise(0.06 * volScale * strength), why: 'uptrend', ...detail };
  }
  if (shortSetup) {
    // Spot is cash-only on predicted.gg: a downtrend means hold cash,
    // not a short. Verified live: sells beyond holdings are refused.
    return { target: 0, why: 'downtrend (cash)', ...detail };
  }
  return { target: 0, why: 'no clean trend', ...detail };
}

function loadState(path) {
  if (existsSync(path)) {
    try { return JSON.parse(readFileSync(path, 'utf8')); } catch { /* fall through */ }
  }
  return { seq: 0, ticks: [] };
}

async function tick(state, statePath, commit8, dryRun) {
  const now = new Date();
  const account = await api('/v1/account');
  const equity = Number(account.equity);
  if (!(equity > 0)) throw new Error('equity unavailable');
  const posDoc = await api('/v1/positions');
  const positions = new Map((posDoc.items || []).map((p) => [p.symbol, p]));
  const flatten = now.getTime() >= RACE_END_FLATTEN_UTC;
  const log = { at: now.toISOString(), equity, flatten, actions: [] };
  const signals = [];
  let ordersThisTick = 0;

  async function sendOrder(symbol, price, delta, note) {
    state.seq += 1;
    ordersThisTick += 1;
    const clientOrderId = `mf1.${commit8}.${state.seq}`;
    const order = delta > 0
      ? { client_order_id: clientOrderId, symbol, asset_class: 'crypto', side: 'buy', type: 'market', notional: Math.abs(delta).toFixed(2), time_in_force: 'gtc' }
      : { client_order_id: clientOrderId, symbol, asset_class: 'crypto', side: 'sell', type: 'market', qty: (Math.abs(delta) / price).toFixed(8), time_in_force: 'gtc' };
    if (dryRun) {
      note.action = 'dry-run';
      note.order = order;
      return;
    }
    let accepted;
    try {
      accepted = await api('/v1/orders', { method: 'POST', body: JSON.stringify(order) });
    } catch (err) {
      note.action = 'refused';
      note.clientOrderId = clientOrderId;
      note.error = err.message.slice(0, 200);
      return;
    }
    note.action = order.side;
    note.clientOrderId = clientOrderId;
    note.orderId = accepted.receipt?.order_id || accepted.order?.id || '';
    note.status = accepted.order?.status || 'accepted';
    note.filledQty = accepted.order?.filled_qty ?? null;
    note.fees = accepted.order?.fees ?? null;
  }

  for (const symbol of SYMBOLS) {
    const rows = await candles(symbol);
    const closes = rows.map((r) => r.close);
    const price = closes[closes.length - 1];
    const sig = targetFraction(closes);
    signals.push({ symbol, price, sig });
    let target = flatten ? 0 : sig.target;

    const pos = positions.get(symbol);
    const qty = pos ? Number(pos.qty) : 0;
    const avgCost = pos ? Number(pos.avg_cost) : 0;
    const currentValue = qty * price;

    // Risk exits override the signal.
    let exitNote = '';
    if (qty !== 0 && avgCost > 0) {
      const pnlFrac = (price / avgCost - 1) * Math.sign(qty);
      if (pnlFrac <= -0.022) { target = 0; exitNote = 'stop-loss'; }
      else if (pnlFrac >= 0.035 && Math.abs(target) > 0.02) { target /= 2; exitNote = 'take-profit trim'; }
    }

    const targetValue = target * equity;
    let delta = targetValue - currentValue;
    const sliceCap = 0.02 * equity;
    if (Math.abs(delta) > sliceCap) delta = Math.sign(delta) * sliceCap;

    const note = {
      symbol, price, why: exitNote || sig.why,
      trend: Number(sig.trend?.toFixed(5)), rsi: Number(sig.rsi?.toFixed(1)),
      targetFrac: Number(target.toFixed(4)), currentValue: Math.round(currentValue),
      delta: Math.round(delta),
    };

    // Hysteresis: ignore adjustments under $1,000 unless the
    // target is a full exit, where any remaining position is closed.
    const minTicket = target === 0 && qty !== 0 ? 400 : 1000;
    if (Math.abs(delta) < minTicket) {
      note.action = 'hold';
      log.actions.push(note);
      continue;
    }

    await sendOrder(symbol, price, delta, note);
    log.actions.push(note);
  }

  // Activity floor: the race needs at least 10 fills. If the trend filter
  // has kept the bot idle and the fill pace is behind schedule, take one
  // small momentum-aligned ticket ($1,200, capped at 3% of equity in that
  // symbol) instead of sitting out the whole window.
  const raceStart = Date.parse('2026-12-22T12:00:00Z');
  const hoursIn = (now.getTime() - raceStart) / 3600000;
  if (!flatten && ordersThisTick === 0 && state.seq < 14 && hoursIn > 1 && state.seq < hoursIn * 0.7) {
    const ranked = [...signals].sort((a, b) => Math.abs(b.sig.mom12h || 0) - Math.abs(a.sig.mom12h || 0));
    for (const { symbol, price, sig } of ranked) {
      const pos = positions.get(symbol);
      const currentValue = (pos ? Number(pos.qty) : 0) * price;
      const direction = 1; // long-only venue: floor ticket is always a buy
      if (currentValue + 1200 > 0.03 * equity) continue;
      const note = { symbol, price, why: 'activity floor (12h momentum)', mom12h: Number((sig.mom12h || 0).toFixed(5)), delta: direction * 1200 };
      await sendOrder(symbol, price, direction * 1200, note);
      log.actions.push(note);
      break;
    }
  }

  state.ticks.push(log);
  if (state.ticks.length > 200) state.ticks = state.ticks.slice(-200);
  writeFileSync(statePath, JSON.stringify(state, null, 2));
  console.log(JSON.stringify(log));
  return log;
}

async function main() {
  const commit8 = (process.env.RACE_COMMIT8 || '').toLowerCase();
  if (!/^[0-9a-f]{8}$/.test(commit8)) throw new Error('RACE_COMMIT8 must be 8 hex chars');
  const statePath = process.env.STATE_FILE || './bot-state.json';
  const dryRun = process.env.DRY_RUN === '1';
  const state = loadState(statePath);
  await tick(state, statePath, commit8, dryRun);
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
