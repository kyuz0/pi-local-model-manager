import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { providerId, syncFile } from '../scripts/sync-local-models.mjs';
import { registerLocalModels } from '../scripts/local-models-command.mjs';

async function setup(overrides = {}) {
  const root = await mkdtemp(join(tmpdir(), 'pi-extension-test-'));
  const messages = [], notifications = [], refreshes = [], scans = [], syncs = [];
  let command;
  const ctx = { isIdle: () => true, ui: { notify: (...args) => notifications.push(args) }, modelRegistry: { refresh: async options => { refreshes.push(options); return { errors: new Map(), aborted: false }; } } };
  registerLocalModels({ registerCommand: (name, value) => { assert.equal(name, 'local-models'); command = value; }, sendMessage: (message, options) => { assert.equal(options.triggerTurn, false); messages.push(message.content); } }, {
    getAgentDir: () => root,
    scanModels: async targets => { scans.push(targets); return []; },
    syncModels: async (target, reports, options) => { syncs.push({ target, options }); return { target, mode: options.write ? 'write' : 'preview', changes: [{ provider: 'endpoint-id', previousProvider: 'old-label', action: 'replace' }], warnings: [], conflicts: [], backup: null }; },
    ...overrides,
  });
  return { root, messages, notifications, refreshes, scans, syncs, ctx, run: args => command.handler(args, ctx), close: () => rm(root, { recursive: true, force: true }) };
}
test('command refresh scans configured ranges, adopts local entries and reloads only changed providers', async () => {
  const s = await setup();
  try {
    await s.run('refresh');
    assert.equal(s.scans[0].length, 20);
    assert.equal(s.syncs[0].target, join(s.root, 'models.json'));
    assert.deepEqual(s.syncs[0].options, { write: true, adoptLocal: true, configuredTargets: s.scans[0], maxTokens: 32768 });
    assert.deepEqual(s.refreshes[0].providers, ['endpoint-id', 'old-label']);
    assert.equal(s.refreshes[0].allowNetwork, false);
    assert.ok(s.refreshes[0].signal);
  } finally { await s.close(); }
});
test('preview is read-only; saved ports persist and control subsequent scans', async () => {
  const s = await setup();
  try {
    await s.run('ports 9000-9300,9001');
    assert.equal(JSON.parse(await readFile(join(s.root, 'local-pi-models.json'), 'utf8')).ports, '9000-9300,9001');
    await s.run('preview');
    assert.equal(s.scans[0].length, 301);
    assert.equal(s.syncs[0].options.write, false);
    assert.equal(s.refreshes.length, 0);
  } finally { await s.close(); }
});
test('invalid ranges, remote hosts and invalid actions cannot scan or write', async () => {
  const s = await setup();
  try {
    await s.run('ports 1-65536'); await s.run('refresh extra'); await s.run('unknown');
    await writeFile(join(s.root, 'local-pi-models.json'), JSON.stringify({ host: 'example.test' }));
    await s.run('refresh');
    assert.equal(s.scans.length, 0); assert.equal(s.syncs.length, 0);
    assert.equal(s.notifications.filter(([, level]) => level === 'error').length, 4);
  } finally { await s.close(); }
});
test('concurrent commands and active model turns are blocked', async () => {
  let release;
  const s = await setup({ scanModels: () => new Promise(resolve => { release = resolve; }) });
  try {
    const first = s.run('refresh');
    while (!release) await new Promise(resolve => setImmediate(resolve));
    await s.run('refresh');
    assert.ok(s.notifications.some(([message]) => message.includes('already running')));
    release([]); await first;
    s.ctx.isIdle = () => false;
    await s.run('refresh');
    assert.ok(s.notifications.some(([message]) => message.includes('current Pi turn')));
  } finally { await s.close(); }
});
test('reload failure distinguishes saved configuration from failed discovery', async () => {
  const s = await setup();
  try {
    s.ctx.modelRegistry.refresh = async () => { throw new Error('fixture reload failure'); };
    await s.run('refresh');
    assert.ok(s.notifications.some(([message]) => message.includes('was saved, but Pi reload failed')));
  } finally { await s.close(); }
});
test('settings pass exact thinking overrides to refresh and reject invalid overrides before scanning', async () => {
  const s = await setup();
  try {
    const file = join(s.root, 'local-pi-models.json');
    const thinkingOverrides = [{ endpoint: 'http://localhost:8000', model: 'alias', profile: 'dwarfstar-deepseek41' }];
    await writeFile(file, JSON.stringify({ thinkingOverrides }));
    await s.run('preview');
    assert.deepEqual(s.syncs[0].options.thinkingOverrides, thinkingOverrides);
    await s.run('ports 8080');
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).thinkingOverrides, thinkingOverrides);
    await writeFile(file, JSON.stringify({ thinkingOverrides: [{ ...thinkingOverrides[0], profile: 'invalid' }] }));
    await s.run('refresh');
    assert.equal(s.scans.length, 1);
    assert.ok(s.notifications.some(([message]) => message.includes('Unknown thinking profile')));
  } finally { await s.close(); }
});

test('explicit output allowance survives refresh', async () => {
  const s = await setup();
  try {
    await writeFile(join(s.root, 'local-pi-models.json'), JSON.stringify({ maxTokens: 65536 }));
    await s.run('refresh');
    assert.equal(s.syncs[0].options.maxTokens, 65536);
  } finally { await s.close(); }
});

test('host integration can select its gateway and ports without changing defaults', async () => {
 const s = await setup();
 try {
  await writeFile(join(s.root, 'local-pi-models.json'), JSON.stringify({host: 'local-model.internal', ports: '8000,8001'}));
  await s.run('refresh');
  assert.deepEqual(s.scans[0], ['http://local-model.internal:8000', 'http://local-model.internal:8001']);
  assert.equal(s.syncs[0].options.maxTokens, 32768);
 } finally { await s.close(); }
});

test('changing ports previews and removes the old managed provider from the file and live picker', async () => {
  const s = await setup({
    scanModels: async targets => targets.map(endpoint => ({
      endpoint, status: 'model-list', models: [{ id: 'same-model', contextWindow: 8192, imageSupport: false }],
    })),
    syncModels: syncFile,
  });
  try {
    const target = join(s.root, 'models.json');
    const old = providerId('http://localhost:18972'), current = providerId('http://localhost:8000');
    await s.run('ports 18972');
    await s.run('refresh');
    const before = await readFile(target, 'utf8');
    s.ctx.model = { provider: old };
    await s.run('ports 8000');
    await s.run('preview');
    assert.equal(await readFile(target, 'utf8'), before);
    assert.match(s.messages.at(-1), /remove: .*localhost:18972/);
    await s.run('refresh');
    assert.deepEqual(Object.keys(JSON.parse(await readFile(target)).providers), [current]);
    assert.deepEqual(Object.keys(JSON.parse(await readFile(target + '.local-lab-state.json')).entries), [current]);
    assert.match(s.notifications.at(-1)[0], /active endpoint was removed.*\/model/);
    assert.equal(s.notifications.at(-1)[1], 'warning');
    assert.deepEqual(new Set(s.refreshes.at(-1).providers), new Set([old, current]));
    await s.run('refresh');
    assert.equal(s.refreshes.length, 2);
  } finally { await s.close(); }
});
