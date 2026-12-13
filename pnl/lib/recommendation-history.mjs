import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const calendarDay = /^\d{4}-\d{2}-\d{2}$/;
const ticker = /^[A-Z][A-Z0-9.-]{0,14}$/;

// Same public Tencent daily quote feed used by the research engine. A quote
// is only consumed after the US regular session has closed.
async function bytes(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error('Quote HTTP ' + response.status);
  return response.arrayBuffer();
}

export async function loadBars(symbol) {
  if (!ticker.test(symbol)) throw new Error('Invalid market symbol');
  const quote = new TextDecoder('gb18030').decode(await bytes('https://qt.gtimg.cn/q=us' + encodeURIComponent(symbol)));
  const native = quote.split('~')[2];
  if (!native || ![symbol, symbol + '.N', symbol + '.OQ', symbol + '.AM'].includes(native)) throw new Error('Unknown listing ' + symbol);
  const address = 'https://web.ifzq.gtimg.cn/appstock/app/usfqkline/get?param=us' + encodeURIComponent(native) + ',day,,,320,qfq';
  const doc = JSON.parse(new TextDecoder().decode(await bytes(address)));
  const listing = doc.data?.['us' + native];
  const series = listing?.qfqday ?? listing?.day;
  if (!Array.isArray(series) || !series.length) throw new Error('Dated closing series unavailable for ' + symbol);
  const closes = {};
  for (const [day, , raw] of series) {
    const value = Number(raw);
    if (calendarDay.test(day) && Number.isFinite(value) && value > 0) closes[day] = value;
  }
  return closes;
}

function cutoff(now) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
    .formatToParts(now).map(p => [p.type, p.value]));
  const today = [parts.year, parts.month, parts.day].join('-');
  return Number(parts.hour) >= 16 ? today : new Date(Date.parse(today + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
}

// Selections are events, not bars. Legacy v2 can have a different
// last trading session per stock. Keep each group and its observed prices
// when upgrading a cache created before the per-run index existed.
export function recordSelections(history, records) {
  for (const record of records) {
    if (![2, 3].includes(record.schemaVersion) || record.status !== 'completed'
        || !Array.isArray(record.executionDecisions)) continue;
    const bySession = new Map();
    for (const pick of record.executionDecisions) {
      const day = pick.market_evidence?.[0]?.as_of ?? record.dataAsOf;
      if (!calendarDay.test(day) || !ticker.test(pick.symbol)) continue;
      if (!bySession.has(day)) bySession.set(day, new Set());
      bySession.get(day).add(pick.symbol);
    }
    for (const [day, picks] of bySession) {
      const group = history.cohorts[day] ??= { runId: record.runId, stocks: {} };
      group.selections ??= {};
      Object.defineProperty(group.selections, record.runId, {
        value: [...picks], enumerable: true, writable: true, configurable: true,
      });
      for (const symbol of picks) group.stocks[symbol] ??= {};
    }
  }
}

export async function refreshHistory(history, records, getBars = loadBars, now = new Date()) {
  recordSelections(history, records);
  if (!Object.keys(history.cohorts).length) return;
  const end = cutoff(now);
  const cached = new Map();
  function quotes(symbol) {
    if (!cached.has(symbol)) cached.set(symbol, getBars(symbol));
    return cached.get(symbol);
  }
  const spy = await quotes('SPY');
  const sessions = Object.keys(spy).filter(d => d <= end).sort();
  if (!sessions.length) throw new Error('No completed benchmark sessions');
  if (history.asOf && history.asOf > sessions.at(-1)) throw new Error('Benchmark data regressed');
  history.asOf = sessions.at(-1);
  // Reuse the exchange calendar request. Never emit incomplete sessions or OHLC payloads.
  const closes = history.benchmark ??= {};
  for (const day of sessions) {
    const close = spy[day]?.close ?? spy[day];
    if (calendarDay.test(day) && Number.isFinite(close) && close > 0) closes[day] = close;
  }
  // The exchange proxy supplies the only dates used to space points.
  // A missing stock bar on a known session leaves a gap in the line.
  history.sessions = [...new Set([...(history.sessions || []), ...sessions])].sort();
  const series = history.series ??= {};
  const wanted = new Map();
  for (const [day, cohort] of Object.entries(history.cohorts)) {
    const following = sessions.filter(d => d >= day);
    const forward = [...new Set([...(cohort.forward || []), ...following])].sort().slice(0, 6);
    const backward = sessions.filter(d => d <= day).slice(-6);
    cohort.forward = forward;
    cohort.backward = [...new Set([...(cohort.backward || []), ...backward])].sort().slice(-6);
    for (const [symbol, observed] of Object.entries(cohort.stocks)) {
      const prices = series[symbol] ??= {};
      const chartDays = [...new Set([...cohort.backward, ...cohort.forward])];
      const missing = following.some(d => !Object.hasOwn(prices, d))
        || chartDays.some(d => !Object.hasOwn(observed, d));
      if (!missing) continue;
      if (!wanted.has(symbol)) wanted.set(symbol, {start: day, charts: []});
      const target = wanted.get(symbol);
      if (day < target.start) target.start = day;
      target.charts.push({observed, chartDays});
    }
  }
  const pending = [...wanted.entries()];
  async function worker() {
    while (pending.length) {
      const [symbol, groups] = pending.shift();
      try {
        const observations = await quotes(symbol);
        const bars = Object.fromEntries(Object.entries(observations).map(([date, row]) => [date, row?.close ?? row]));
        const prices = series[symbol];
        for (const day of sessions) {
          if ((day >= groups.start || Object.hasOwn(prices, day)) && Number.isFinite(bars[day]) && bars[day] > 0) {
            prices[day] = bars[day];
          }
        }
        for (const {observed, chartDays} of groups.charts) {
          for (const day of chartDays) if (Number.isFinite(bars[day]) && bars[day] > 0) observed[day] = bars[day];
        }
      } catch (error) {
        console.warn(JSON.stringify({ event: 'selection_quotes_pending', symbol, reason: error.name }));
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, pending.length) }, worker));
}

export async function openHistory(dataDir) {
  const path = join(dataDir, 'recommendation-history.v1.json');
  let current = { version: 1, asOf: null, cohorts: {} };
  try {
    current = JSON.parse(await readFile(path, 'utf8'));
    if (current.version !== 1 || !current.cohorts) throw new Error('Invalid recommendation history');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  let pending = null;
  return {
    get current() { return current; },
    refresh(records) {
      if (pending) return pending;
      pending = (async () => {
        const updated = structuredClone(current);
        await refreshHistory(updated, records);
        const temporary = path + '.' + randomUUID() + '.tmp';
        await writeFile(temporary, JSON.stringify(updated), { mode: 0o600, flag: 'wx' });
        await rename(temporary, path);
        current = updated;
      })().finally(() => { pending = null; });
      return pending;
    },
  };
}
