import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { backupLedger } from '../backup.mjs';
import { ResearchLedger } from '../lib/ledger.mjs';
import { publicResearch } from '../lib/projection.mjs';
import { canonical, digest } from '../lib/schema.mjs';
import { modelResearchFixture } from './model-fixture.mjs';

const current = 'DeepSeek-V4.1-Flash-1214';
const previous = 'DeepSeek-V4.1-Flash-1017';

function research(version, id, release) {
  const record = modelResearchFixture({
    asOf: '2026-01-0' + id + 'T21:00:00Z',
    runId: 'run-' + String(id).repeat(32),
    idempotencyKey: 'release-fixture-' + id,
    schemaVersion: version,
  });
  record.model.release = release;
  return record;
}

test('v2 preserves sealed 1017 history but accepts only 1214 for new research', async t => {
  const version = 2;
  const root = await mkdtemp(join(tmpdir(), 'tiger-pnl-release-'));
  const dataDir = join(root, 'ledger');
  const directory = join(dataDir, 'research');
  let ledger;
  t.after(async () => {
    try { await ledger?.close(); }
    finally { await rm(root, { recursive: true, force: true }); }
  });

  const former = research(version, 3, previous);
  const body = { sequence: 1, acceptedAt: former.asOf, previousHash: '0'.repeat(64),
    payloadHash: digest(former), record: former };
  const original = canonical({ ...body, hash: digest(body) }) + '\n';
  const file = join(directory, 'records', '000000000001.json');
  await mkdir(join(dataDir, 'records'), { recursive: true });
  await mkdir(join(directory, 'records'), { recursive: true });
  await writeFile(file, original);

  ledger = await ResearchLedger.open(directory);
  const replay = await ledger.append(former);
  assert.equal(replay.replayed, true);
  assert.equal(replay.hash, digest(body));
  await assert.rejects(ledger.append(research(version, 3, current)), { code: 'IDEMPOTENCY_CONFLICT' });
  for (const release of [previous, 'DeepSeek-V5.1-Flash-2027', 'deepseek-flash', current + ' ']) {
    await assert.rejects(ledger.append(research(version, 4, release)), { status: 422, code: 'MODEL_REQUIRED' });
  }
  const next = research(version, 4, current);
  const [accepted, duplicate] = await Promise.all([ledger.append(next), ledger.append(next)]);
  assert.equal(accepted.sequence, 2);
  assert.equal(accepted.previousHash, replay.hash);
  assert.equal(duplicate.replayed, true);
  assert.equal(duplicate.hash, accepted.hash);
  await ledger.close();
  ledger = await ResearchLedger.open(directory);
  assert.deepEqual(ledger.entries.map(row => publicResearch(row).model.release), [previous, current]);
  assert.equal((await ledger.append(former)).hash, replay.hash);
  assert.equal(await readFile(file, 'utf8'), original);

  const destination = join(root, 'backup');
  const summary = await backupLedger({ dataDir, destination });
  assert.deepEqual(summary.research, { files: 2, headHash: accepted.hash });
  assert.equal(await readFile(join(destination, 'research', 'records', '000000000001.json'), 'utf8'), original);
});
