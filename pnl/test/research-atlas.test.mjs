import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildResearch, syncResearch } from '../sync-research.mjs';
import { digest, validateResearch } from '../lib/schema.mjs';
import { publicResearch } from '../lib/projection.mjs';
import { createPnlServer } from '../server.mjs';
import { publishRecord } from '../publish.mjs';
import { MODEL_PROFILE, instructionFixture, modelFixture, modelResearchFixture } from './model-fixture.mjs';

// Synthetic protocol artifacts only. Nothing here runs a research worker.
const runId = 'run-' + 'c'.repeat(32);
const day = '2026-01-03';
const resultName = 'work/reports/result_20260103.json';
const privateValue = 'PRIVATE-FIXTURE-DO-NOT-EXPORT';
const gate = (status, ...reasons) => ({ status, reasons });
const counts = (passed, rejected, unknown, not_applicable, overlapping_reasons = {}) =>
  ({ passed, rejected, unknown, not_applicable, denominator: passed + rejected + unknown, overlapping_reasons });

async function fixture(t, change = null) {
  const stateRoot = await mkdtemp(join(tmpdir(), 'pnl-atlas-'));
  t.after(() => rm(stateRoot, { recursive: true, force: true }));
  const root = join(stateRoot, 'runs', runId);
  await mkdir(join(root, 'work/reports'), { recursive: true });
  const request = { schema_version: 'tiger.agent-request/v1', profile: MODEL_PROFILE, paper_account: 'public-usd',
    idempotency_key: 'atlas-fixture-request' };
  const gates = {
    market_data: counts(2, 0, 1, 0, { no_data: 1 }),
    hard_filter: counts(2, 0, 1, 0, { no_data: 1 }),
    entry_setup: counts(1, 1, 0, 1, { no_entry_setup: 1 }),
    numeric_risk: counts(1, 1, 0, 1, { market_block: 1 }),
  };
  const contract = 'tiger.research-audit.v1';
  const rows = [
    { ticker: 'AAPL', model_action: 'watch', security_id: privateValue, gates: {
      market_data: gate('passed'), hard_filter: gate('passed'),
      entry_setup: gate('rejected', 'no_entry_setup'), numeric_risk: gate('rejected', 'market_block') } },
    { ticker: 'AMD', model_action: 'buy', gates: {
      market_data: gate('passed'), hard_filter: gate('passed'), entry_setup: gate('passed'), numeric_risk: gate('passed') } },
    { ticker: 'MSFT', model_action: null, gates: {
      market_data: gate('unknown', 'no_data'), hard_filter: gate('unknown', 'no_data'),
      entry_setup: gate('not_applicable'), numeric_risk: gate('not_applicable') } },
  ];
  const freshness = { benchmark_last_bar: '2026-01-02' };
  const scan_stats = { universe_size: rows.length, passed: 2, selected: 2 };
  const summary = {
    model: modelFixture(), execution_decisions: [instructionFixture(), instructionFixture({ symbol: 'AMD', action: 'buy' })],
    action_summary: 'Test only', picks: [{ ticker: 'AMD' }],
    watchlist: [{ ticker: 'AAPL', chain_id: '', price: 100, key_level: 0, evidence: [privateValue] },
      { ticker: 'AMD', chain_id: 'semis', price: 100, key_level: 99.25 }],
    cash_usd: 100000, equity_usd: 100000, market_value_usd: 0, pending: [], positions: [],
    as_of: { market_date: day, market_timezone: 'America/New_York', admitted_at_utc: '2026-01-03T17:00:00Z',
      benchmark_last_bar: freshness.benchmark_last_bar, freshness },
    disclosures: { synthetic: false, execution_mode: 'paper', model_mode: 'enabled', model_required: true,
      scan_stats, research_audit: { contract, funnel: gates } },
  };
  const result = structuredClone({
    trade_date: day, picks: summary.picks, watchlist: summary.watchlist,
    chains: [{ chain_id: 'semis', name: '半导体产业链', ics: 7.1, stage: '扩张',
      leading_link: 'midstream', rotation_signal: '中游领涨·主升确认', hot: true, links: privateValue }],
    raw: { synthetic: false, model: summary.model, execution_decisions: summary.execution_decisions,
      action_summary: summary.action_summary, scan_stats, run_id: runId, freshness, accounting: privateValue,
      research_audit: { contract, funnel: { universe_size: rows.length, gates, rows } } },
  });
  if (change) change(result, summary);
  async function save(path, schema, value) {
    const json = JSON.stringify(value);
    await writeFile(join(root, path), json);
    return { path, schema, bytes: Buffer.byteLength(json), sha256: digest(json) };
  }
  const resultRef = await save(resultName, 'application/json', result);
  const requestRef = await save('request.json', request.schema_version, request);
  const sealed = { schema: 'tiger.receipt.v1', run_id: runId, profile: MODEL_PROFILE,
    paper_account: 'public-usd', status: 'completed', sealed_at_utc: '2026-01-03T21:00:00Z',
    summary, artifacts: [resultRef] };
  const receiptRef = await save('receipt.json', sealed.schema, sealed);
  const envelope = operation => ({ schema_version: 'tiger.agent-result/v1', operation, operation_ok: true,
    run_id: runId, status: 'completed', execution_mode: 'paper', data: {},
    summary: operation === 'receipt' ? summary : null, limitations: [], error: null,
    evidence_refs: structuredClone([receiptRef, requestRef, resultRef]),
    verification: { ok: true, receipt_sha256: receiptRef.sha256, evidence_count: 3, checks: ['test-only'] } });
  const input = { receipt: envelope('receipt'), verification: envelope('verify'), stateRoot,
    profile: MODEL_PROFILE, idempotencyKey: 'test-atlas-publication' };
  return { input, file: join(root, resultName), result };
}

test('audited report produces a minimal map, preserving unknown gates and suppressing private fields', async t => {
  const { input } = await fixture(t, result => { result.raw.trace = 'x'.repeat(1_048_576); });
  const { record } = await buildResearch(input);
  assert.deepEqual(record.atlas.stocks, [
    { code: 'AAPL', group: '未标注', key: null }, { code: 'AMD', group: '半导体产业链', key: 99.25 },
  ]);
  assert.deepEqual(record.atlas.chains, [
    { name: '半导体产业链', score: 7.1, phase: '扩张', leader: '中游', rotation: '中游领涨·主升确认', hot: true },
  ]);
  assert.deepEqual(record.atlas.pool[0], { code: 'AAPL', ok: true, block: true, watch: true, setup: false,
    action: 'watch', quote: true, reason: '', setupReason: 'no_entry_setup', riskReason: 'market_block' });
  assert.equal(record.atlas.pool[2].quote, null);
  assert.equal(record.atlas.pool[2].ok, null);
  assert.equal(record.atlas.pool[2].action, null);
  assert.equal(JSON.stringify(record).includes(privateValue), false);
  assert.deepEqual(record.executionDecisions, input.receipt.summary.execution_decisions);
  const extra = structuredClone(record);
  for (const key of ['pool', 'chains', 'stocks']) extra.atlas[key][0].private = privateValue;
  assert.deepEqual(publicResearch({ record: extra }).atlas, record.atlas);
});

test('missing or conflicting references, modified bytes and redirected paths fail closed', async t => {
  const { input, file, result } = await fixture(t);
  for (const operation of ['receipt', 'verification']) {
    const copy = structuredClone(input);
    const refs = copy[operation].evidence_refs;
    const ref = refs.pop();
    await assert.rejects(buildResearch(copy), { code: 'EVIDENCE_MISSING' });
    refs.push(ref, ref);
    await assert.rejects(buildResearch(copy), { code: 'EVIDENCE_MISSING' });
    refs.pop();
    ref.sha256 = 'f'.repeat(64);
    await assert.rejects(buildResearch(copy), { code: 'EVIDENCE_INVALID' });
  }
  await rename(file, file + '.copy');
  await assert.rejects(buildResearch(input), { code: 'EVIDENCE_MISSING' });
  await symlink(file + '.copy', file);
  await assert.rejects(buildResearch(input), { code: 'EVIDENCE_INVALID' });
  await unlink(file);
  await writeFile(file, JSON.stringify(result).replace('99.25', '99.26'));
  await assert.rejects(buildResearch(input), { code: 'EVIDENCE_HASH_MISMATCH' });
});

test('even rehashed JSON must match the sealed day, model, scan totals, actions and frozen prices', async t => {
  for (const change of [
    result => { result.trade_date = '2026-01-02'; },
    result => { result.raw.run_id = 'run-' + 'd'.repeat(32); },
    result => { result.raw.freshness.benchmark_last_bar = '2025-12-31'; },
    result => { result.raw.model.call_count++; },
    result => { result.raw.execution_decisions[0].why_now = 'different'; },
    result => { result.raw.research_audit.funnel.rows.pop(); },
    result => { result.raw.research_audit.funnel.rows[0].gates.hard_filter.status = 'unknown'; },
    (result, summary) => { result.watchlist[0].price = summary.watchlist[0].price = 101; },
  ]) {
    const { input } = await fixture(t, change);
    await assert.rejects(buildResearch(input), { code: 'EVIDENCE_INVALID' });
  }
});

test('legacy runs never open a result and the old v2 wire shape is unmodified', async t => {
  const { input, file } = await fixture(t, (_, summary) => { delete summary.disclosures.research_audit; });
  await unlink(file);
  const { record } = await buildResearch(input);
  assert.equal(Object.hasOwn(record, 'atlas'), false);
  assert.equal(Object.hasOwn(publicResearch({ record }), 'atlas'), false);
  validateResearch(modelResearchFixture({ executionDecisions: [], universeSize: 0, atlas: { pool: [], stocks: [], chains: [] } }));
});

test('a retry cannot submit an edited but otherwise valid map under the original receipt', async t => {
  const { input } = await fixture(t);
  const env = {
    TIGER_AGENT_PYTHON: '/test-only/python', TIGER_AGENT_PERMISSION: 'paper',
    TIGER_AGENT_STATE_ROOT: input.stateRoot, TIGER_PNL_SYNC_STATE_DIR: join(input.stateRoot, 'sync'),
    TIGER_PNL_WRITE_TOKEN: 'ATLAS-LOCAL-TEST-ONLY-NOT-A-CREDENTIAL',
  };
  const invoke = async operation => {
    if (operation === 'doctor') return { operation_ok: true, status: 'ready', data: { access_mode: 'paper' } };
    if (operation === 'describe') return { operation_ok: true, data: { access_mode: 'paper', profile: {
      profile: MODEL_PROFILE, execution: { model_mode: 'enabled' }, model_contract: modelFixture() } } };
    if (operation === 'status') return { run_id: runId, operation_ok: true, status: 'completed' };
    if (operation === 'receipt') return input.receipt;
    if (operation === 'verify') return input.verification;
    assert.fail('Import must never submit a new run');
  };
  const options = { env, date: day, runId };
  const pending = await syncResearch(options, { invoke, publish: async () => { throw new TypeError('offline'); } });
  assert.equal(pending.phase, 'verified');
  const file = join(env.TIGER_PNL_SYNC_STATE_DIR, MODEL_PROFILE + '-' + day + '.json');
  const saved = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(saved.evidence.payloadHash, digest(saved.payload));
  saved.payload.atlas.stocks[1].key++;
  await writeFile(file, JSON.stringify(saved));
  const unexpected = async () => assert.fail('An altered checkpoint must fail before any external operation');
  await assert.rejects(syncResearch(options, { invoke: unexpected, publish: unexpected }), { code: 'SYNC_STATE_CONFLICT' });
});

test('public schema rejects unsupported data, inconsistent membership, unsafe labels and out-of-range numbers', async t => {
  const { input } = await fixture(t);
  const { record } = await buildResearch(input);
  for (const edit of [
    a => { a.pool.pop(); }, a => { a.pool[2].code = 'AAPL'; }, a => { a.pool[0].action = 'buy'; },
    a => { a.pool[0].watch = false; }, a => { a.pool[0].block = false; }, a => { a.pool[0].quote = 1; },
    a => { a.pool[0].reason = '<script>'; }, a => { a.chains[0].name = '\u202etest'; },
    a => { a.chains[0].score = 10.01; }, a => { a.chains[0].rotation = 'https://example.com'; },
    a => { a.stocks[0].key = -1; }, a => { a.stocks[0].code = 'AMD'; }, a => { a.stocks.pop(); },
    a => { a.stocks[0].group = '未核验'; }, a => { a.pool[0].secret = privateValue; },
    a => { a.stocks[0].evidence = []; }, a => { a.chains[0].links = {}; }, a => { a.account = {}; },
  ]) {
    const copy = structuredClone(record);
    edit(copy.atlas);
    assert.throws(() => validateResearch(copy), { status: 422 });
  }
  const limit = structuredClone(record);
  limit.atlas.chains[0].score = 10;
  validateResearch(limit);
});

test('HTTP protects the write, serializes concurrent retries and preserves the map through ledger reload', async t => {
  const { input } = await fixture(t);
  const { record } = await buildResearch(input);
  const token = 'TEST-ONLY-ATLAS-WRITER-NOT-A-CREDENTIAL';
  const options = { dataDir: join(input.stateRoot, 'local-ledger'), token };
  const app = await createPnlServer(options);
  try {
    await new Promise((ok, fail) => { app.server.once('error', fail); app.server.listen(0, '127.0.0.1', ok); });
    const baseUrl = 'http://127.0.0.1:' + app.server.address().port;
    assert.equal((await fetch(baseUrl + '/api/v1/research', { method: 'POST', body: JSON.stringify(record) })).status, 401);
    const publish = value => publishRecord({ baseUrl, token, record: value, research: true, allowLocalHttp: true });
    const written = await Promise.all([publish(record), publish(record)]);
    assert.equal(written[0].hash, written[1].hash);
    const modified = structuredClone(record);
    modified.atlas.stocks[1].key++;
    await assert.rejects(publish(modified), { status: 409 });
    const view = await (await fetch(baseUrl + '/api/public/dashboard')).json();
    assert.equal(view.research.history.length, 1);
    assert.deepEqual(view.research.latest.atlas, record.atlas);
    assert.deepEqual(view.research.history[0].atlas, record.atlas);
    assert.equal(view.latest, null);
    assert.equal(JSON.stringify(view).includes(privateValue), false);
  } finally { await app.close(); }
  const recovered = await createPnlServer(options);
  try {
    assert.equal(recovered.researchLedger.entries.length, 1);
    assert.deepEqual(recovered.researchLedger.entries[0].record.atlas, record.atlas);
    assert.equal(recovered.ledger.entries.length, 0);
  } finally { await recovered.close(); }
});
