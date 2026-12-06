import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { probe } from '../scripts/discover-local-models.mjs';
import { reconcile, providerId } from '../scripts/sync-local-models.mjs';
import { initializeModels } from '../scripts/initialize-models.mjs';

const endpoint = 'http://localhost:13305';
const empty = () => ({ version: 1, entries: {} });
const chat = extra => ({ id: 'chat', owned_by: 'lemonade', context_length: 131072,
  labels: ['chat', 'vision', 'reasoning', 'tool-calling'], ...extra });
const discover = (models, props = {}) => probe(endpoint, {
  fetchImpl: async url => Response.json(url.endsWith('/props') ? props : { data: models }),
});
const models = result => result.config.providers[providerId(endpoint)].models;

test('Lemonade router retains per-model vision, reasoning and tightest output limits', async () => {
  const report = await discover([
    chat({ max_output_tokens: 60000, max_completion_tokens: 40000, top_provider: { max_completion_tokens: 50000 } }),
    chat({ id: 'text', context_length: 16384, labels: ['chat'], max_output_tokens: 2048 }),
    chat({ id: 'speech', labels: ['transcription'] }),
  ], { modalities: { vision: false }, default_generation_settings: { n_ctx: 2048 } });
  assert.deepEqual(report.models.map(m => m.id), ['chat', 'text']);
  assert.deepEqual(report.models.map(m => m.contextWindow), [131072, 16384]);
  assert.deepEqual(report.models.map(m => m.imageSupport), [true, false]);
  assert.deepEqual(report.models.map(m => m.thinkingSupport), [true, false]);
  assert.deepEqual(report.models.map(m => m.thinkingProfile), ['lemonade-thinking-toggle', 'disabled']);
  assert.deepEqual(report.models.map(m => m.maxCompletionTokensAdvertised), [40000, 2048]);
  assert(report.models.every(m => m.engineHint === 'Lemonade' && m.imageSupportEvidence.includes('labels')));
  assert.equal(report.skippedModels[0].id, 'speech');
  const synced = reconcile({}, empty(), [report], { maxTokens: 100000 });
  assert.deepEqual(models(synced).map(m => m.maxTokens), [40000, 2048]);
  assert.deepEqual(models(synced)[0].input, ['text', 'image']);
  assert.equal(models(synced)[0].reasoning, true);
  assert.deepEqual(models(synced)[0].thinkingLevelMap,
    { off: 'none', minimal: null, low: null, medium: null, high: 'high', xhigh: null, max: null });
  assert.deepEqual(models(synced)[0].compat, { supportsReasoningEffort: false, thinkingFormat: 'qwen' });
  assert(synced.warnings.some(w => w.reason.includes('Off disables thinking')));
});

test('Lemonade capability metadata is scoped and never borrows a router props record', async () => {
  for (const labels of [undefined, [], null, 'vision', ['vision', 1], ['']]) {
    const report = await discover([chat({ labels }), chat({ id: 'speech', labels: ['transcription'] })],
      { modalities: { vision: true }, default_generation_settings: { n_ctx: 2048 } });
    assert.equal(report.models.length, 1);
    assert.equal(report.models[0].imageSupport, null);
    assert.equal(report.models[0].thinkingSupport, null);
    assert.equal(report.models[0].contextWindow, 131072);
  }
  const generic = await discover([{ id: 'generic', labels: ['embeddings', 'vision', 'reasoning'] }]);
  assert.equal(generic.models.length, 1);
  assert.equal(generic.models[0].imageSupport, null);
  const old = await discover([chat({ labels: undefined, architecture: { input_modalities: ['text', 'image'] } })]);
  assert.equal(old.models[0].imageSupport, true);
  for (const value of [0, -1, 1.5, '8192', Number.MAX_SAFE_INTEGER + 1]) {
    const report = await discover([chat({ max_output_tokens: value, max_completion_tokens: value })]);
    assert.equal(report.models[0].maxCompletionTokensAdvertised, null);
  }
});

test('explicit non-chat modes remove only managed entries and keep never-adopted settings', async () => {
  const original = reconcile({}, empty(), [await discover([chat()])]);
  const nonChat = ['transcription', 'embeddings', 'embedding', 'reranking', 'image', 'tts',
    'audio-generation', 'classification', 'classifier', '3d', 'video'];
  const report = await discover(nonChat.map(id => chat({ id, labels: [id] })));
  assert.equal(report.status, 'empty-model-list');
  assert.equal(report.skippedModels.length, nonChat.length);
  const unrelated = { baseUrl: 'https://example.test/v1', models: [{ id: 'keep' }] };
  const config = { providers: { ...original.config.providers, unrelated } };
  const removed = reconcile(config, original.manifest, [report], { adoptLocal: true });
  assert.deepEqual(removed.config.providers, { unrelated });
  for (const status of ['empty-model-list', 'closed']) {
    const retained = reconcile(config, empty(), [{ ...report, status }], { adoptLocal: true });
    assert.deepEqual(retained.config, config);
    assert.equal(Object.keys(retained.manifest.entries).length, 0);
    assert(retained.warnings.some(w => w.reason.includes('was kept')));
  }
});

test('refresh clears stale managed effort maps and preserves exact overrides across missing labels', async () => {
  const gufo = await discover([{ id: 'Inkling-2-Mini', owned_by: 'gufo', context_length: 131072 }]);
  let current = reconcile({}, empty(), [gufo]);
  assert.equal(models(current)[0].reasoning, true);
  for (const labels of [['chat', 'vision', 'reasoning'], undefined, ['chat', 'vision', 'reasoning']]) {
    const report = await discover([chat({ id: 'Inkling-2-Mini', labels })], { chat_template: 'llama-compatible' });
    const enabled = Array.isArray(labels);
    assert.equal(report.models[0].thinkingProfile, enabled ? 'lemonade-thinking-toggle' : null);
    current = reconcile(current.config, current.manifest, [report]);
    assert.equal(models(current)[0].reasoning, enabled);
    assert.equal(models(current)[0].thinkingLevelMap?.high, enabled ? 'high' : undefined);
    assert.equal(models(current)[0].thinkingLevelMap?.max, enabled ? null : undefined);
    assert.equal(models(current)[0].compat?.supportsReasoningEffort, enabled ? false : undefined);
    assert.equal(models(current)[0].compat?.chatTemplateKwargs, undefined);
    const overridden = reconcile(current.config, current.manifest, [report], {
      thinkingOverrides: [{ endpoint, model: 'Inkling-2-Mini', profile: 'openai-effort' }],
    });
    assert.equal(models(overridden)[0].reasoning, true);
    const refreshed = reconcile(overridden.config, overridden.manifest, [report], {
      thinkingOverrides: [{ endpoint, model: 'Inkling-2-Mini', profile: 'openai-effort' }],
    });
    assert.equal(models(refreshed)[0].reasoning, true);
    const cleared = reconcile(refreshed.config, refreshed.manifest, [report]);
    assert.equal(models(cleared)[0].thinkingLevelMap?.high, enabled ? 'high' : undefined);
    assert.equal(models(cleared)[0].compat?.supportsReasoningEffort, enabled ? false : undefined);
  }
});

test('a lower server output cap constrains retained context metadata', async () => {
  const original = reconcile({}, empty(), [await discover([chat()])]);
  for (const [cap, maxTokens, expected] of [[1024, 32768, 1024], [8192, 4096, 4096], [undefined, 4096, 4096]]) {
    const report = await discover([chat({ context_length: undefined, max_output_tokens: cap })]);
    const refreshed = reconcile(original.config, original.manifest, [report], { maxTokens });
    assert.equal(models(refreshed)[0].contextWindow, 131072);
    assert.equal(models(refreshed)[0].maxTokens, expected);
  }
});

test('real HTTP discovery initializes a fresh catalogue and preserves custom settings on non-chat startup', async () => {
  let catalogue = [chat({ max_completion_tokens: 40000 })];
  const requests = [];
  const server = createServer((request, response) => {
    requests.push([request.method, request.url]);
    response.setHeader('content-type', 'application/json');
    if (request.url === '/v1/models') response.end(JSON.stringify({ data: catalogue }));
    else { response.statusCode = 404; response.end('{"error":"No optional props"}'); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const root = await mkdtemp(join(tmpdir(), 'lemonade-models-'));
  try {
    const port = String(server.address().port);
    await writeFile(join(root, 'local-pi-models.json'), JSON.stringify({ host: '127.0.0.1', ports: port, maxTokens: 100000 }));
    const ready = await initializeModels(root, { log: () => {} });
    assert.deepEqual(ready.models, ['chat']);
    const config = JSON.parse(await readFile(join(root, 'models.json'), 'utf8'));
    const model = Object.values(config.providers)[0].models[0];
    assert.deepEqual(model.input, ['text', 'image']);
    assert.equal(model.maxTokens, 40000);
    assert.equal(model.reasoning, true);
    assert.equal(model.compat.thinkingFormat, 'qwen');
    // A catalogue with no chat models must not adopt and delete user settings.
    await rm(join(root, 'models.json.local-lab-state.json'));
    catalogue = [chat({ id: 'speech', labels: ['transcription'] })];
    await assert.rejects(initializeModels(root, { log: () => {} }), { code: 'NO_USABLE_MODEL' });
    assert.deepEqual(JSON.parse(await readFile(join(root, 'models.json'), 'utf8')), config);
    assert(requests.every(([method, path]) => method === 'GET' && ['/v1/models', '/props'].includes(path)));
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  }
});
