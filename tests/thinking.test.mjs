import { test } from 'node:test';
import assert from 'node:assert/strict';
import { probe } from '../scripts/discover-local-models.mjs';
import { thinkingConfig, validateThinkingOverrides } from '../scripts/thinking.mjs';
import { reconcile, providerId } from '../scripts/sync-local-models.mjs';

const endpoint = 'http://localhost:8000';
const state = () => ({ version: 1, entries: {} });
const provider = result => result.config.providers[providerId(endpoint)];
const metadata = (id, owned_by, extra = {}) => ({ id, owned_by, context_length: 262144, supported_parameters: ['reasoning_effort'], architecture: { input_modalities: ['text'] }, ...extra });
async function report(models, props = {}) {
  return probe(endpoint, { fetchImpl: async url => Response.json(url.endsWith('/props') ? props : { data: models }) });
}

test('engine/family defaults expose distinct Qwen3.8 modes and record their assumed provenance', async () => {
  for (const [engine, profile, xhigh] of [['ds4.c', 'dwarfstar-qwen', 'high'], ['gufo', 'gufo-qwen', 'xhigh'], ['llamacpp', 'llama-qwen', 'xhigh']]) {
    const r = await report([metadata('Qwen3.8-Flash-Next-UD-Q4_K_XL', engine)]);
    assert.equal(r.models[0].thinkingProfile, profile);
    assert.match(r.models[0].thinkingEvidence, /family default.*unverified/);
    const result = reconcile({}, state(), [r]);
    const m = provider(result).models[0];
    assert.equal(m.reasoning, true);
    assert.equal(m.thinkingLevelMap.xhigh, xhigh);
    assert.equal(m.thinkingLevelMap.high, null);
    assert.equal(m.compat.thinkingFormat, 'chat-template');
    assert.deepEqual(m.compat.chatTemplateKwargs.enable_thinking, { $var: 'thinking.enabled' });
    assert.deepEqual(result.manifest.entries[providerId(endpoint)].thinking[m.id], { source: 'default', profile });
    assert.match(result.warnings[0].reason, /unverified/);
  }
});

test('DeepSeek defaults use named effort controls and account for engine differences', async () => {
  const cases = [
    ['DeepSeek-V4-Flash-0731-IQ2XXS', 'ds4.c', 'dwarfstar-deepseek-v4', { high: 'high', low: null, max: null }],
    ['DeepSeek-V4-Flash-0731-IQ2XXS', 'gufo', 'gufo-deepseek-v4', { low: 'low', high: 'high', max: 'max' }],
    ['deepseek-v4.1-flash', 'ds4.c', 'dwarfstar-deepseek41', { low: 'low', medium: 'medium', high: 'high', max: 'max' }],
  ];
  for (const [id, engine, expected, levels] of cases) {
    const r = await report([metadata(id, engine)]);
    assert.equal(r.models[0].thinkingProfile, expected);
    const m = provider(reconcile({}, state(), [r])).models[0];
    for (const [level, value] of Object.entries(levels)) assert.equal(m.thinkingLevelMap[level], value);
  }
  assert.equal(thinkingConfig('dwarfstar-deepseek-v4', undefined, 393216).thinkingLevelMap.max, 'max');
  assert.equal((await report([metadata('deepseek-v4.1-flash', 'gufo')])).models[0].thinkingProfile, 'gufo-deepseek41');
});

test('Gufo DeepSeek V4.1 Flash upgrades only generated defaults and matches the exact family', async () => {
  const id = 'deepseek-v4.1-flash-gufo';
  const r = await report([{ id, owned_by: 'gufo', context_length: 1048576,
    architecture: { input_modalities: ['text', 'image'] } }]);
  const old = structuredClone(r);
  old.models[0].thinkingProfile = null;
  const previous = reconcile({}, state(), [old]);
  assert.equal(provider(previous).models[0].reasoning, false);
  const result = reconcile(previous.config, previous.manifest, [r]);
  assert.deepEqual(result.conflicts, []);
  assert.equal(provider(result).models[0].reasoning, true);
  assert.deepEqual(reconcile(result.config, result.manifest, [r]).changes, []);
  const disabled = reconcile(previous.config, previous.manifest, [r], {
    thinkingOverrides: [{ endpoint, model: id, profile: 'disabled' }],
  });
  assert.equal(provider(disabled).models[0].reasoning, false);
  for (const entry of [metadata(id, 'unknown'), metadata('DeepSeek-V4.1-Flashy', 'gufo'),
    metadata('DeepSeek-V4.10-Flash', 'gufo'), metadata('DeepSeek-V4.1-Pro', 'gufo')]) {
    assert.notEqual((await report([entry])).models[0].thinkingProfile, 'gufo-deepseek41');
  }
});

test('Gufo Qwen4 exposes its distinct efforts without borrowing Qwen3.8 modes', async () => {
  for (const id of ['Qwen4-35B-A3B', 'Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf', 'Qwen4 35B A3B']) {
    const r = await report([metadata(id, 'gufo', {
      supported_parameters: undefined, context_length: 1048576,
      architecture: { input_modalities: ['text', 'image'] },
    })]);
    assert.equal(r.models[0].thinkingProfile, 'gufo-qwen4');
    const m = provider(reconcile({}, state(), [r])).models[0];
    assert.equal(m.reasoning, true);
    assert.deepEqual(m.thinkingLevelMap, { off: 'none', minimal: null, low: 'low', medium: null, high: 'high', xhigh: 'xhigh', max: null });
    assert.equal(m.contextWindow, 1048576);
    assert.deepEqual(m.input, ['text', 'image']);
    assert.deepEqual(m.compat.chatTemplateKwargs, {
      enable_thinking: { $var: 'thinking.enabled' }, preserve_thinking: true,
      reasoning_effort: { $var: 'thinking.effort', omitWhenOff: true },
    });
  }
  const alias = await report([metadata('my-alias', 'gufo', { name: 'Qwen4-35B-A3B' })]);
  assert.equal(alias.models[0].thinkingProfile, 'gufo-qwen4');
  for (const [id, engine] of [['Qwen4-35B-A3B', 'unknown'], ['Qwen4-35B-A3B', 'llamacpp'], ['Qwen4-35B-A3B', 'ds4.c'], ['Qwen4-350B-A3B', 'gufo'], ['Qwen4-35B-A3Bother', 'gufo'], ['Qwen40-35B-A3B', 'gufo']]) {
    assert.equal((await report([metadata(id, engine)])).models[0].thinkingProfile, null);
  }
});

test('Qwen4 refresh repairs a managed disabled default while preserving explicit choices', async () => {
  const detected = await report([metadata('Qwen4-35B-A3B', 'gufo', { supported_parameters: undefined })]);
  const old = reconcile({}, state(), [{ ...detected, models: detected.models.map(m => ({ ...m, thinkingProfile: null })) }]);
  assert.equal(provider(old).models[0].reasoning, false);
  const refreshed = reconcile(old.config, old.manifest, [detected]);
  assert.equal(provider(refreshed).models[0].reasoning, true);
  assert.equal(provider(refreshed).models[0].thinkingLevelMap.high, 'high');
  assert.equal(reconcile(refreshed.config, refreshed.manifest, [detected]).changes.length, 0);
  const custom = structuredClone(old.config);
  provider({ config: custom }).models[0].name = 'My custom name';
  const preserved = reconcile(custom, old.manifest, [detected]);
  assert.deepEqual(preserved.config, custom);
  assert.equal(preserved.conflicts.length, 1);
  const overridden = reconcile(old.config, old.manifest, [detected], {
    thinkingOverrides: [{ endpoint, model: 'Qwen4-35B-A3B', profile: 'disabled' }],
  });
  assert.equal(provider(overridden).models[0].reasoning, false);
});

test('Gufo Inkling exposes its named efforts while retaining advertised vision and context', async () => {
  for (const id of ['Inkling-2-Mini', 'inkling2-mini-UD-Q4_K_XL', 'Inkling 2 Mini']) {
    const r = await report([metadata(id, 'gufo', {
      supported_parameters: undefined, architecture: { input_modalities: ['text', 'image'] },
    })], { default_generation_settings: { n_ctx: 262144 } });
    assert.equal(r.models[0].thinkingProfile, 'gufo-inkling2');
    const model = provider(reconcile({}, state(), [r])).models[0];
    assert.equal(model.reasoning, true);
    assert.deepEqual(model.thinkingLevelMap, { off: 'none', minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' });
    assert.deepEqual(model.compat, { supportsReasoningEffort: true, thinkingFormat: 'openai' });
    assert.equal(model.contextWindow, 262144);
    assert.equal(model.maxTokens, 32768);
    assert.deepEqual(model.input, ['text', 'image']);
  }
  for (const [id, engine] of [['Inkling-2-Mini', 'unknown'], ['Inkling-2-Mini', 'llamacpp'], ['Inkling-20-Mini', 'gufo'], ['Inkling-2-Miniature', 'gufo']]) {
    assert.equal((await report([metadata(id, engine)])).models[0].thinkingProfile, null);
  }
  const alias = await report([metadata('alias', 'gufo', { name: 'Inkling-2-Mini' })]);
  assert.equal(alias.models[0].thinkingProfile, 'gufo-inkling2');
});

test('refresh upgrades managed Inkling defaults without replacing explicit user choices', async () => {
  const model = metadata('Inkling-2-Mini', 'gufo', { supported_parameters: undefined });
  const detected = await report([model]);
  const previous = reconcile({}, state(), [{ ...detected, models: detected.models.map(m => ({ ...m, thinkingProfile: null })) }]);
  assert.equal(provider(previous).models[0].reasoning, false);
  const refreshed = reconcile(previous.config, previous.manifest, [detected]);
  assert.equal(provider(refreshed).models[0].reasoning, true);
  assert.equal(refreshed.manifest.entries[providerId(endpoint)].thinking[model.id].profile, 'gufo-inkling2');
  assert.equal(reconcile(refreshed.config, refreshed.manifest, [detected]).changes.length, 0);
  const custom = { providers: { manual: { baseUrl: `${endpoint}/v1`, models: [{ id: model.id, reasoning: false }] } } };
  assert.equal(provider(reconcile(custom, state(), [detected], { adoptLocal: true })).models[0].reasoning, false);
});

test('classic Qwen3 toggles thinking; unknown engines/templates and thinking-only variants stay unknown', async () => {
  const r = await report([metadata('Qwen3-32B-Q4_K_M', 'llamacpp')]);
  assert.equal(r.models[0].thinkingProfile, 'llama-thinking-toggle');
  assert.deepEqual(thinkingConfig(r.models[0].thinkingProfile).compat.chatTemplateKwargs, { enable_thinking: { $var: 'thinking.enabled' } });
  for (const [id, engine] of [['Qwen3.8-Flash-Next', 'unknown'], ['Qwen3-32B-Thinking-2507', 'llamacpp'], ['Qwen3-Coder-Next', 'llamacpp'], ['DeepSeek-R1', 'llamacpp']]) {
    const result = reconcile({}, state(), [await report([metadata(id, engine)])]);
    assert.equal(provider(result).models[0].reasoning, false);
    assert.match(result.warnings[0].reason, /unknown/);
  }
  const router = await report([metadata('Qwen3.8-27B', undefined), metadata('other', undefined)], { chat_template: 'template' });
  assert.equal(router.models[0].thinkingProfile, null, 'generic router props cannot identify every model template');
  const alias = await report([metadata('qwen3.8-flash-next', 'ds4.c', { name: 'DeepSeek-V4.1-Flash' })]);
  assert.equal(alias.models[0].thinkingProfile, 'dwarfstar-deepseek41');
  const display = await report([metadata('deepseek-v4.1-flash', 'ds4.c', { name: 'DeepSeek V4.1 Flash' })]);
  assert.equal(display.models[0].thinkingProfile, 'dwarfstar-deepseek41');
});

test('managed reasoning:false defaults migrate; defaults follow engine changes and remain idempotent', async () => {
  const oldReport = { endpoint, status: 'model-list', models: [{ id: 'Qwen3.8-Flash-Next', contextWindow: 262144, imageSupport: false }] };
  const old = reconcile({}, state(), [oldReport]);
  delete old.manifest.entries[providerId(endpoint)].thinking; // pre-thinking sidecar
  const r = await report([metadata('Qwen3.8-Flash-Next', 'gufo')]);
  const migrated = reconcile(old.config, old.manifest, [r]);
  assert.equal(provider(migrated).models[0].reasoning, true);
  assert.equal(reconcile(migrated.config, migrated.manifest, [r]).changes.length, 0);
  const changed = reconcile(migrated.config, migrated.manifest, [await report([metadata('Qwen3.8-Flash-Next', 'ds4.c')])]);
  assert.equal(provider(changed).models[0].thinkingLevelMap.xhigh, 'high');
  const unknown = reconcile(changed.config, changed.manifest, [oldReport]);
  assert.equal(provider(unknown).models[0].reasoning, false);
  assert.equal(provider(unknown).models[0].thinkingLevelMap, undefined);
});

test('adopted custom model/provider controls survive; exact overrides replace only selected thinking controls', async () => {
  const id = 'Qwen3.8-Flash-Next';
  const r = await report([metadata(id, 'gufo')]);
  for (const custom of [{ reasoning: false }, { reasoning: true, thinkingLevelMap: { off: null, high: 'custom' }, compat: { thinkingFormat: 'openai' } }]) {
    const original = { providers: { manual: { baseUrl: `${endpoint}/v1`, models: [{ id, ...custom, samplingParams: { temperature: 0.6 } }] } } };
    const result = reconcile(original, state(), [r], { adoptLocal: true });
    const m = provider(result).models[0];
    for (const [key, value] of Object.entries(custom)) assert.deepEqual(m[key], value);
    assert.deepEqual(m.samplingParams, { temperature: 0.6 });
    assert.equal(result.manifest.entries[providerId(endpoint)].thinking[id].source, 'preserved');
    const overridden = reconcile(result.config, result.manifest, [r], { thinkingOverrides: [{ endpoint, model: id, profile: 'gufo-qwen', thinkingLevelMap: { off: 'none', high: 'xhigh' } }] });
    assert.equal(provider(overridden).models[0].reasoning, true);
    assert.equal(provider(overridden).models[0].thinkingLevelMap.high, 'xhigh');
    assert.equal(provider(overridden).models[0].thinkingLevelMap.low, null);
    assert.deepEqual(provider(overridden).models[0].samplingParams, { temperature: 0.6 });
  }
  const inherited = { providers: { manual: { baseUrl: `${endpoint}/v1`, compat: { thinkingFormat: 'deepseek', supportsReasoningEffort: true }, models: [{ id, reasoning: true }] } } };
  const result = reconcile(inherited, state(), [r], { adoptLocal: true });
  assert.equal(provider(result).models[0].compat, undefined);
  assert.deepEqual(provider(result).compat, inherited.providers.manual.compat);
  const disabled = reconcile(result.config, result.manifest, [r], { thinkingOverrides: [{ endpoint, model: id, profile: 'disabled' }] });
  assert.equal(provider(disabled).models[0].reasoning, false);
});

test('overrides validate exact loopback identities and reject invalid maps before reconciliation', () => {
  const valid = { endpoint: `${endpoint}/`, model: 'alias', profile: 'gufo-qwen' };
  assert.equal(validateThinkingOverrides([valid])[0].endpoint, endpoint);
  for (const changes of [{ endpoint: 'https://localhost:8000' }, { endpoint: 'http://example.com:8000' }, { endpoint: `${endpoint}/v1` }, { model: '' }, { profile: 'guess' }, { thinkingLevelMap: { low: 25 } }, { thinkingLevelMap: { bogus: 'high' } }, { profile: 'disabled', thinkingLevelMap: { high: 'high' } }]) {
    assert.throws(() => validateThinkingOverrides([{ ...valid, ...changes }]));
  }
  assert.throws(() => validateThinkingOverrides([valid, valid]), /Duplicate/);
});

test('DwarfStar NemoChonk models keep the chat alias separate and upgrade managed defaults', async () => {
  for (const size of ['nano', 'flash']) {
    const models = ['', '-chat', '-reasoner'].map(suffix =>
      metadata('mistral-5-' + size + suffix, 'ds4.c', { name: 'Mistral 5 ' + size }));
    const r = await report(models);
    const old = reconcile({}, state(), [{ ...r, models: r.models.map(m => ({ ...m, thinkingProfile: null })) }]);
    const upgraded = reconcile(old.config, old.manifest, [r]);
    const [base, chat, reasoner] = provider(upgraded).models;
    assert.equal(chat.reasoning, false);
    assert.equal(chat.thinkingLevelMap, undefined);
    for (const m of [base, reasoner]) {
      assert.equal(m.reasoning, true);
      assert.deepEqual(m.thinkingLevelMap, { off: 'none', minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: 'max' });
      assert.equal(m.compat.supportsReasoningEffort, true);
    }
    assert.deepEqual(reconcile(upgraded.config, upgraded.manifest, [r]).changes, []);
    const override = { endpoint, model: base.id, profile: 'disabled' };
    assert.equal(provider(reconcile({}, state(), [r], { thinkingOverrides: [override] })).models[0].reasoning, false);
  }
});

test('Xenithium uses only advertised NemoChonk levels and never offers Off', async () => {
  const nano = metadata('NemoChonk-Nano-95B-A7B', 'xenithium', { supported_parameters: undefined, reasoning_efforts: ['low', 'high'] });
  const r = await report([nano]);
  const m = provider(reconcile({}, state(), [r])).models[0];
  assert.deepEqual(m.thinkingLevelMap, { off: null, minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: null });
  for (const unknown of [
    { ...nano, owned_by: 'other', reasoning_efforts: undefined },
    { ...nano, reasoning_efforts: ['low', false] }, { ...nano, reasoning_efforts: [] },
    metadata('mistral-5-flash', 'ds4.c', { supported_parameters: [] }),
    metadata('mistral-5-nanobot', 'ds4.c'),
  ]) assert.equal((await report([unknown])).models[0].thinkingProfile, null);
});

test('B-Line Qwen4 upgrades managed catalogues using only advertised effort levels', async () => {
  const model = metadata('qwen4-35b-a3b', 'xenithium', {
    supported_parameters: undefined, reasoning_efforts: ['off', 'low', 'high', 'xhigh'],
  });
  const unknown = await report([{ ...model, reasoning_efforts: undefined }]);
  const old = reconcile({}, state(), [unknown]);
  assert.equal(provider(old).models[0].reasoning, false);
  const discovered = await report([model]);
  const next = reconcile(old.config, old.manifest, [discovered]);
  const row = provider(next).models[0];
  assert.equal(row.reasoning, true);
  assert.deepEqual(row.thinkingLevelMap, { off: 'off', minimal: null, low: 'low', medium: null, high: 'high', xhigh: 'xhigh', max: null });
  assert.equal(row.compat.thinkingFormat, 'openai');
  assert.equal(row.compat.supportsReasoningEffort, true);
  assert.deepEqual(next.warnings, []);
  assert.deepEqual(reconcile(next.config, next.manifest, [discovered]).changes, []);
  const override = { endpoint, model: model.id, profile: 'disabled' };
  const custom = reconcile(next.config, next.manifest, [discovered], { thinkingOverrides: [override] });
  assert.equal(provider(custom).models[0].reasoning, false);

  const subset = await report([{ ...model, name: 'Local endpoint', reasoning_efforts: ['high', 'future'] }]);
  assert.deepEqual(subset.models[0].thinkingLevelMap, { off: null, minimal: null, low: null, medium: null, high: 'high', xhigh: null, max: null });
  for (const other of [
    { ...model, owned_by: 'other', reasoning_efforts: undefined },
    ...[[], ['off'], ['low', false], 'high'].map(reasoning_efforts => ({ ...model, reasoning_efforts })),
  ]) assert.equal((await report([other])).models[0].thinkingProfile, null);
});

test('B-Line derives each alias from its own advertised list, even when capabilities change', async () => {
  const first = metadata('desk', 'xenithium', { reasoning_efforts: ['medium', 'low', 'minimal'] });
  const second = metadata('lab', 'xenithium', { reasoning_efforts: ['off', 'max', 'future', 'max'] });
  const current = reconcile({}, state(), [await report([first, second])]);
  const modes = result => Object.fromEntries(provider(result).models.map(m =>
    [m.id, Object.values(m.thinkingLevelMap).filter(Boolean)]));
  assert.deepEqual(modes(current), { desk: ['minimal', 'low', 'medium'], lab: ['off', 'max'] });
  const changed = await report([{ ...first, reasoning_efforts: ['off', 'xhigh'] }, second]);
  assert.deepEqual(modes(reconcile(current.config, current.manifest, [changed])),
    { desk: ['off', 'xhigh'], lab: ['off', 'max'] });
});

test('explicit effort lists work across engines and take priority over family defaults', async () => {
  const nano = metadata('NemoChonk-Nano-95B-A7B-Preview', 'gufo', { supported_parameters: undefined });
  const alias = metadata('desk', 'other', { supported_parameters: undefined });
  const props = { reasoning_efforts: ['max'] };
  for (const model of [alias, nano]) {
    const listed = await report([{ ...model, reasoning_efforts: ['none', 'medium'] }], props);
    const m = provider(reconcile({}, state(), [listed])).models[0];
    assert.deepEqual(m.thinkingLevelMap, { off: 'none', minimal: null, low: null, medium: 'medium', high: null, xhigh: null, max: null });
    assert.equal(m.compat.thinkingFormat, 'openai');
    assert.equal((await report([{ ...model, reasoning_efforts: [] }], props)).models[0].thinkingProfile, null);
    const disabled = { ...model, capabilities: { reasoning: false }, reasoning_efforts: ['low'] };
    assert.equal((await report([disabled])).models[0].thinkingProfile, 'disabled');
  }
  const router = await report([alias, { ...alias, id: 'lab', supported_parameters: ['reasoning_effort'], capabilities: { reasoning_efforts: ['high'] } }], props);
  assert.equal(router.models[0].thinkingProfile, null);
  assert.equal(router.models[1].thinkingLevelMap.high, 'high');
  assert.equal(router.models[1].thinkingLevelMap.max, null);
  assert.equal((await report([alias], props)).models[0].thinkingLevelMap.max, 'max');
  assert.equal((await report([alias], { ...props, model_alias: 'different' })).models[0].thinkingProfile, null);
});

test('Gufo Nano upgrades generated entries and honors explicit overrides', async () => {
  const nano = metadata('NemoChonk-Nano-95B-A7B-Preview', 'gufo', { supported_parameters: undefined });
  const before = await report([{ ...nano, owned_by: 'other' }]);
  assert.equal(before.models[0].thinkingProfile, null);
  const old = reconcile({}, state(), [before]);
  const r = await report([nano]);
  const next = reconcile(old.config, old.manifest, [r]);
  assert.deepEqual(provider(next).models[0].thinkingLevelMap,
    { off: null, minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: 'max' });
  assert.deepEqual(reconcile(next.config, next.manifest, [r]).changes, []);
  const custom = reconcile(next.config, next.manifest, [r], { thinkingOverrides: [{ endpoint, model: nano.id, profile: 'disabled' }] });
  assert.equal(provider(custom).models[0].reasoning, false);
  for (const id of ['NemoChonk-Flash-95B-A7B', 'NemoChonk-Nano-95B-A7B2', 'alias']) {
    assert.equal((await report([{ ...nano, id }])).models[0].thinkingProfile, null);
  }
});
