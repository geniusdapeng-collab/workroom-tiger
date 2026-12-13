"use strict";

// Pure projection. No transport, no script execution and no writes to either ledger.
// The host passes its existing model and structured-decision checks as one predicate.
(() => {
  const list = value => Array.isArray(value) ? value : [];
  const own = (obj, key) => obj && Object.hasOwn(obj, key) ? obj[key] : undefined;
  const positive = n => Number.isFinite(n) && n > 0;
  const integer = n => Number.isSafeInteger(n) && n > 0;
  const symbol = v => typeof v === 'string' && /^[A-Z0-9][A-Z0-9.^=-]{0,19}$/.test(v);
  const text = (v, max = 2000) => typeof v === 'string' && v.length <= max
    && !/[\u0000-\u001f\u007f<>\u202a-\u202e\u2066-\u2069]/u.test(v) ? v.trim() : '';
  const label = node => text(node?.textContent?.trim().replace(/\s+/gu, ' '), 250);
  const blank = value => ['', '-', '—'].includes(value);
  const bool = v => typeof v === 'boolean' ? v : null;
  const groupLabel = v => blank(v) ? '未标注' : v.replace(/产业链$/u, '') || '未标注';

  function calendarDay(day) {
    if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) || day.startsWith('0000-')) return false;
    const date = new Date(day + 'T00:00:00Z');
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day;
  }

  function session(day) {
    if (!calendarDay(day)) return false;
    const weekday = new Date(day + 'T00:00:00Z').getUTCDay();
    return weekday > 0 && weekday < 6;
  }

  function stamp(v) {
    return typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(v)
      && calendarDay(v.slice(0, 10)) && Number.isFinite(Date.parse(v));
  }

  function directory(code) {
    const [name, industry] = list(own(window.tigerStockDirectory, code));
    return {name: text(name, 120) || code, industry: text(industry, 120) || '未标注'};
  }

  function periodOf(record, qualify) {
    if (typeof qualify !== 'function' || ![2, 3].includes(record?.schemaVersion)
        || record.executionMode !== 'paper' || record.status !== 'completed' || record.modelMode !== 'enabled'
        || !integer(record.sequence) || !stamp(record.asOf) || !text(record.runId, 128)
        || !Array.isArray(record.executionDecisions) || !Array.isArray(record.decisions)
        || record.executionDecisions.length !== record.decisions.length || !qualify(record)) return null;
    const {sequence, runId, asOf, universeSize} = record;
    const seen = new Set();
    const stocks = [];
    for (const item of record.executionDecisions) {
      const code = item?.symbol;
      const quote = item?.market_evidence?.[0];
      const decision = record.decisions.find(row => row?.symbol === code);
      if (!symbol(code) || seen.has(code) || !['watch', 'buy'].includes(item.action)
          || decision?.runId !== runId || item.action !== decision.action || item.target_weight !== decision.targetWeight
          || quote?.symbol !== code || !positive(quote.close) || !session(quote.as_of)
          || (record.schemaVersion === 3 && record.dataAsOf !== quote.as_of)) return null;
      seen.add(code);
      stocks.push({
        code, ...directory(code), group: '未标注', key: null, action: item.action, close: quote.close,
        marketDate: quote.as_of, summary: text(item.action_summary), why: text(item.why_this),
        now: text(item.why_now), condition: text(item.entry_condition), invalidation: text(item.invalidation),
        risk: text(item.risk_note), validFor: text(item.valid_for), targetWeight: item.target_weight,
        entryPrice: item.entry_price, stopPrice: item.stop_price, shares: item.shares,
        riskUsd: item.risk_usd, timeStopDays: item.time_stop_days, sourceCount: list(item.sources).length,
      });
    }
    // V2 may carry a timestamp or a different last bar for each security.
    const dates = new Set(stocks.map(stock => stock.marketDate));
    const marketDate = session(record.dataAsOf) ? record.dataAsOf : dates.size === 1 ? stocks[0].marketDate : null;
    return {sequence, runId, asOf, marketDate, universeSize, stocks, pool: [], chains: [], reportStatus: 'missing'};
  }

  function addEvents(periods, history) {
    const events = new Map();
    const accepted = new Map();
    for (const period of periods) {
      for (const stock of period.stocks) {
        const {code, marketDate, action} = stock;
        if (!events.has(code)) {
          events.set(code, []);
          accepted.set(code, new Map(list(own(history.appearances, code)).map(row => [row?.runId, row])));
        }
        const {sequence, runId, asOf} = period;
        const row = accepted.get(code).get(runId);
        stock.publishedAt = row?.sequence === sequence && row.asOf === asOf && row.marketDate === marketDate
          && row.action === action && stamp(row.publishedAt) ? row.publishedAt : null;
        stock.appearances = events.get(code);
        stock.appearances.push({sequence, runId, asOf, marketDate, action, publishedAt: stock.publishedAt});
      }
    }
    return events;
  }

  function addPrices(periods, history) {
    const events = addEvents(periods, history);
    const prices = new Map(Array.from(events.keys(), code => [code, new Map()]));
    const end = session(history.asOf) ? history.asOf : null;
    const available = date => end !== null && session(date) && date <= end;
    const sessions = new Set(list(history.sessions).filter(available));
    const ordered = [...sessions].sort();
    const valid = day => available(day) && (!ordered.length || day < ordered[0] || sessions.has(day));
    const slots = new Set(ordered);
    function addSeries(code, values) {
      if (!prices.has(code) || !values || typeof values !== 'object' || Array.isArray(values)) return;
      for (const [day, close] of Object.entries(values)) {
        if (valid(day) && positive(close)) prices.get(code).set(day, close);
      }
    }
    for (const day of Object.keys(history.cohorts || {}).filter(available).sort()) {
      const group = history.cohorts[day];
      for (const date of [...list(group?.backward), ...list(group?.forward)]) if (valid(date)) slots.add(date);
      for (const [code, values] of Object.entries(group?.stocks || {})) addSeries(code, values);
    }
    // The current quote series takes precedence over overlapping stored windows.
    // Never mix a frozen decision close with a re-adjusted quote to compute a return.
    for (const code of events.keys()) addSeries(code, own(history.series, code));
    if (!ordered.length && end) slots.add(end);
    const calendar = [...slots].sort();
    const timelines = new Map();
    for (const [code, rows] of events) {
      const values = prices.get(code);
      const observed = [...values.keys(), ...rows.map(row => row.marketDate)].sort();
      const points = [...new Set([...observed, ...calendar.filter(day => day >= observed[0])])].sort()
        .map(date => ({date, close: values.get(date) ?? null}));
      timelines.set(code, points);
    }
    for (const period of periods) {
      for (const stock of period.stocks) {
        stock.points = timelines.get(stock.code);
        const values = prices.get(stock.code);
        const day = stock.marketDate;
        const cohort = own(history.cohorts, day);
        const select = (dates, forward) => {
          // Never count sparse stock bars as consecutive exchange sessions.
          const span = [...new Set([...dates.filter(valid), day])].sort();
          const window = forward ? span.filter(d => d >= day).slice(0, 6) : span.filter(d => d <= day).slice(-6);
          return window.map(date => ({date, close: values.get(date) ?? null}));
        };
        const anchored = slots.has(day) && ordered.length;
        stock.before = select(anchored ? calendar : list(cohort?.backward), false);
        stock.after = select(anchored ? calendar : list(cohort?.forward), true);
      }
    }
  }

  // The server appends two JSON literals after verifying the report bytes.
  // Parse the literals as data only. Never evaluate the report or copy its markup.
  function identity(doc) {
    const scripts = doc.querySelectorAll('body > script');
    const sections = doc.querySelectorAll('main > #tab-daily');
    if (scripts.length !== 1 || sections.length !== 1) return null;
    const source = scripts[0].textContent;
    const marker = '\nconst dailyHistory=';
    const start = source.indexOf(marker);
    const end = source.indexOf(';const dailySession=');
    if (start < 0 || start !== source.lastIndexOf(marker) || end <= start
        || end !== source.lastIndexOf(';const dailySession=')) return null;
    const date = source.slice(end).match(/^;const dailySession="(\d{4}-\d{2}-\d{2})";/);
    const {runId} = JSON.parse(source.slice(start + marker.length, end));
    const header = label(doc.querySelector('main > p:first-child'));
    const dates = header.match(/^报告日期（北京） (\d{4}-\d{2}-\d{2}) · 行情收盘日（纽约） (\d{4}-\d{2}-\d{2})$/u);
    if (!date || !dates || date[1] !== dates[2] || !session(date[1]) || !calendarDay(dates[1])
        || !/^run-[0-9a-f]{32}$/.test(runId)) return null;
    return {runId, day: date[1], generated: dates[1], section: sections[0]};
  }

  // Resolve by column labels rather than assuming a fixed position for optional gates.
  function tableRows(tables, columns) {
    let rows = null;
    for (const table of tables) {
      const [first, ...body] = Array.from(table.rows);
      if (!first) continue;
      const headers = Array.from(first.cells, label);
      if (!columns.every(col => headers.includes(col))) continue;
      if (rows || new Set(headers).size !== headers.length) throw new Error('Ambiguous report table');
      const indices = columns.map(col => headers.indexOf(col));
      rows = body.map(row => {
        if (row.cells.length !== headers.length) throw new Error('Incomplete report row');
        return indices.map(index => row.cells[index]);
      });
    }
    return rows;
  }

  function gate(raw) {
    const match = /^(通过|拒绝|未知|不适用)(?:（([A-Za-z0-9_.、:-]+)）)?$/u.exec(raw);
    if (!match) throw new Error('Unrecognized gate');
    return {ok: match[1] === '通过' ? true : match[1] === '拒绝' ? false : null, reason: match[2] || ''};
  }

  function decimal(raw) {
    if (blank(raw)) return null;
    if (!/^\d+(?:\.\d+)?$/.test(raw) || !Number.isFinite(Number(raw))) throw new Error('Invalid number');
    return Number(raw);
  }

  function reportFields(section) {
    const tables = Array.from(section.querySelectorAll('table'));
    const scan = tableRows(tables, ['股票', '行情可用', '基础硬筛', 'A/B/C 形态', '逐股数值资格', '模型动作']);
    const ratings = tableRows(tables, ['标的', '日K收盘价', '关键位', '所属赛道']);
    const cycles = tableRows(tables, ['产业链', '景气', '阶段', '领涨环节', '轮动', '热区']);
    if (!scan && !ratings && !cycles) throw new Error('No recognized data table');
    const pool = (scan || []).map(row => {
      const [title, quote, hard, shape, numeric, action] = row.map(label);
      const [code, name, industry] = title.split(/\s*·\s*/u);
      const base = gate(hard), setup = gate(shape), risk = gate(numeric);
      return {code, name, industry, quote: gate(quote).ok, ok: base.ok, reason: base.reason,
        setup: setup.ok, setupReason: setup.reason, riskReason: risk.reason,
        block: risk.reason.split('、').includes('market_block'),
        action: blank(action) ? null : action, watch: action === 'watch'};
    });
    const stocks = (ratings || []).map(([title, close, key, group]) => ({
      code: label(title.querySelector('b')).split(' · ')[0], close: decimal(label(close)),
      group: label(group), key: decimal(label(key)) || null,
    }));
    const chains = (cycles || []).map(row => {
      const [name, score, phase, leader, rotation, hot] = row.map(label);
      return {name, score: decimal(score), phase, leader, rotation, hot: hot === '🔥'};
    });
    return {pool, stocks, chains};
  }

  // All checks precede enrichment, so a bad row cannot partially alter a period.
  function enrich(period, fields) {
    const picks = new Map(period.stocks.map(stock => [stock.code, stock]));
    const metadata = new Map();
    const universe = new Map();
    const chainNames = new Set();
    if (![fields?.pool, fields?.stocks, fields?.chains].every(Array.isArray)) return false;
    for (const row of fields.stocks) {
      if (!symbol(row?.code) || metadata.has(row.code) || !(row.key === null || positive(row.key))) return false;
      const pick = picks.get(row.code);
      if (pick && positive(row.close) && Math.abs(pick.close - row.close) > 0.005001) return false;
      metadata.set(row.code, {key: row.key, group: groupLabel(text(row.group, 100))});
    }
    if (fields.pool.length && fields.pool.length !== period.universeSize) return false;
    for (const row of fields.pool) {
      const code = row?.code;
      if (!symbol(code) || universe.has(code) || row.action !== (picks.get(code)?.action ?? null)
          || row.watch !== (row.action === 'watch') || typeof row.block !== 'boolean'
          || row.block !== text(row.riskReason).split('、').includes('market_block')) return false;
      const fallback = directory(code);
      universe.set(code, {
        code, name: text(row.name, 120) || fallback.name, industry: text(row.industry, 120) || fallback.industry,
        ...metadata.get(code) || {key: null, group: '未标注'},
        ok: bool(row.ok), quote: bool(row.quote), setup: bool(row.setup),
        reason: text(row.reason), setupReason: text(row.setupReason), riskReason: text(row.riskReason),
        block: row.block, watch: row.watch, action: row.action,
      });
    }
    if (universe.size && period.stocks.some(stock => !universe.has(stock.code))) return false;
    const chains = [];
    for (const row of fields.chains) {
      const name = text(row?.name, 100);
      if (!name || chainNames.has(name) || typeof row.hot !== 'boolean'
          || !(row.score === null || (Number.isFinite(row.score) && row.score >= 0 && row.score <= 10))) return false;
      chainNames.add(name);
      chains.push({name, score: row.score, phase: text(row.phase, 40), leader: text(row.leader, 40),
        rotation: text(row.rotation, 200), hot: row.hot});
    }
    for (const stock of period.stocks) {
      const candidate = universe.get(stock.code);
      if (candidate) Object.assign(stock, {name: candidate.name, industry: candidate.industry});
      if (metadata.has(stock.code)) Object.assign(stock, metadata.get(stock.code));
    }
    period.pool = [...universe.values()];
    period.chains = chains;
    return true;
  }

  function attach(period, record, doc) {
    if (!doc && record.atlas == null) return 'missing';
    try {
      if (!doc) return enrich(period, record.atlas) ? 'verified' : 'invalid';
      const binding = identity(doc);
      if (!binding) return 'invalid';
      const day = new Date(Date.parse(period.asOf) + 8 * 3600000).toISOString().slice(0, 10);
      if (record.schemaVersion !== 3 || binding.runId !== period.runId
          || binding.day !== period.marketDate || day !== binding.generated) return 'mismatch';
      return enrich(period, reportFields(binding.section)) ? 'verified' : 'invalid';
    } catch (error) {
      // Inaccessible frames, damaged JSON and changed report layouts all leave
      // the authenticated dashboard intact. Do not log raw document content.
      return error?.name === 'SecurityError' ? 'missing' : 'invalid';
    }
  }

  function build(dashboard, documents, qualify) {
    const current = dashboard?.research?.latest;
    const periods = [];
    const seen = new Set();
    const sequences = new Set();
    const byRun = typeof documents?.get === 'function';
    for (const record of [current, ...list(dashboard?.research?.history)]) {
      if (!record || seen.has(record.runId) || sequences.has(record.sequence)) continue;
      seen.add(record.runId);
      sequences.add(record.sequence);
      const period = periodOf(record, qualify);
      if (!period) continue;
      const doc = byRun ? documents.get(period.runId) : record === current ? documents : null;
      period.reportStatus = attach(period, record, doc);
      periods.push(period);
    }
    periods.sort((a, b) => b.sequence - a.sequence);
    addPrices(periods, dashboard?.recommendationHistory || {});
    const latest = periods.find(item => item.runId === current?.runId) || null;
    return {latest, periods, stocks: latest?.stocks || [], pool: latest?.pool || [],
      chains: latest?.chains || [], reportStatus: latest?.reportStatus || 'missing'};
  }

  window.TigerAtlasData = Object.freeze({build});
})();
