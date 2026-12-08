import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { probe } from '../scripts/discover-local-models.mjs';
import { reconcile } from '../scripts/sync-local-models.mjs';
import { initializeModels } from '../scripts/initialize-models.mjs';

const endpoint = 'http://local-model.internal:8080';
const served = { id: 'deepseek-v4.1-flash-strix', owned_by: 'vllm', max_model_len: 262144 };
const levels = { off: 'none', minimal: null, low: 'low', medium: null, high: 'high', xhigh: 'xhigh', max: 'max' };
const fixture = (models = [served], props) => ({ fetchImpl: async url => {
  if (url.endsWith('/v1/models')) return Response.json({ data: models });
  if (url.endsWith('/props') && props) return Response.json(props);
  return new Response(null, { status: 404 });
} });
const selected = result => Object.values(result.config.providers)[0].models[0];
const empty = () => ({ version: 1, entries: {} });

test('vLLM DeepSeek V4.1 Flash uses explicit family defaults when metadata is absent', async () => {
  const report = await probe(endpoint, fixture());
  const m = report.models[0];
  assert.equal(m.thinkingProfile, 'vllm-deepseek41');
  assert.equal(m.imageSupport, true);
  assert.equal(m.contextWindow, 262144);
  assert.match(m.imageSupportEvidence, /family default.*unverified/);
  const result = reconcile({}, empty(), [report]);
  assert.deepEqual(selected(result).thinkingLevelMap, levels);
  assert.deepEqual(selected(result).input, ['text', 'image']);
  assert.equal(selected(result).maxTokens, 32768);
  assert.equal(selected(result).compat.thinkingFormat, 'chat-template');
  assert.deepEqual(selected(result).compat.chatTemplateKwargs, {
    enable_thinking: { $var: 'thinking.enabled' }, reasoning_effort: { $var: 'thinking.effort', omitWhenOff: true },
  });
  assert(result.warnings.some(w => /vision configuration is unverified/.test(w.reason)));
});

test('vLLM fallback requires the exact engine and bounded model family', async () => {
  for (const id of ['deepseek-ai/DeepSeek-V4.1-Flash-1017', 'DeepSeek V4.1 Flash']) {
    assert.equal((await probe(endpoint, fixture([{ ...served, id }]))).models[0].thinkingProfile, 'vllm-deepseek41');
  }
  for (const model of [
    { ...served, owned_by: 'unknown' }, { ...served, id: 'DeepSeek-V4-Flash' },
    { ...served, id: 'DeepSeek-V4.10-Flash' }, { ...served, id: 'DeepSeek-V4.1-Flashy' },
    { ...served, id: 'alias' },
  ]) {
    const m = (await probe(endpoint, fixture([model]))).models[0];
    assert.equal(m.thinkingProfile, null);
    assert.equal(m.imageSupport, null);
  }
});

test('advertised vision takes priority and router defaults stay model-specific', async () => {
  for (const props of [{ modalities: { vision: false } }, undefined]) {
    const m = (await probe(endpoint, fixture([{ ...served, architecture: { input_modalities: ['text'] } }], props))).models[0];
    assert.equal(m.imageSupport, false);
    assert.equal(m.imageSupportWarning, null);
  }
  const r = await probe(endpoint, fixture([served, { ...served, id: 'other' }], { modalities: { vision: false } }));
  assert.deepEqual(r.models.map(m => m.imageSupport), [true, null]);
});

test('refresh upgrades managed defaults while preserving custom thinking and exact overrides', async () => {
  const report = await probe(endpoint, fixture());
  const old = reconcile({}, empty(), [{ ...report, models: report.models.map(m => ({ ...m, imageSupport: null, thinkingProfile: null })) }]);
  const updated = reconcile(old.config, old.manifest, [report]);
  assert.deepEqual(selected(updated).thinkingLevelMap, levels);
  assert.deepEqual(selected(updated).input, ['text', 'image']);
  assert.equal(reconcile(updated.config, updated.manifest, [report]).changes.length, 0);
  const disabled = reconcile(updated.config, updated.manifest, [report], {
    thinkingOverrides: [{ endpoint, model: served.id, profile: 'disabled' }],
  });
  assert.equal(selected(disabled).reasoning, false);
  const custom = { providers: { manual: { baseUrl: `${endpoint}/v1`, models: [{ id: served.id, reasoning: false }] } } };
  assert.equal(selected(reconcile(custom, empty(), [report], { adoptLocal: true })).reasoning, false);
});

test('fresh sandbox catalogue discovers vLLM through its existing gateway routes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'vllm-startup-'));
  try {
    const gateway = 'http://127.0.0.1:19431/r/local-{port}';
    await writeFile(join(root, 'local-pi-models.json'), JSON.stringify({ host: 'local-model.internal', ports: '8080', gateway }));
    await initializeModels(root, { log: () => {}, scanModels: async (targets, options) => {
      assert.deepEqual(targets, [endpoint]);
      return [await probe(endpoint, { ...options, ...fixture() })];
    } });
    const config = JSON.parse(await readFile(join(root, 'models.json'), 'utf8'));
    const provider = Object.values(config.providers)[0];
    assert.equal(provider.baseUrl, 'http://127.0.0.1:19431/r/local-8080/v1');
    assert.deepEqual(provider.models[0].thinkingLevelMap, levels);
    assert.deepEqual(provider.models[0].input, ['text', 'image']);
  } finally { await rm(root, { recursive: true, force: true }); }
});
