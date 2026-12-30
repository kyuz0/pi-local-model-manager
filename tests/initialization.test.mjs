import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,readFile,writeFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initializeModels } from '../scripts/initialize-models.mjs';
import { probe } from '../scripts/discover-local-models.mjs';
const endpoint='http://local-model.internal:8000';
const report={endpoint,status:'model-list',models:[{id:'local-test',contextWindow:8192,imageSupport:false}]};
async function setup(run) { const root=await mkdtemp(join(tmpdir(),'initial-models-'));try{await run(root);}finally{await rm(root,{recursive:true,force:true});} }
test('initial catalogue is written without loading Pi or selecting a model',async()=>setup(async root=>{
 const result=await initializeModels(root,{scanModels:async()=>[report],log:()=>{}});
 assert.deepEqual(result.models,['local-test']);
 const config=JSON.parse(await readFile(join(root,'models.json'),'utf8'));
 assert(Object.values(config.providers).some(p=>p.models[0].contextWindow===8192));
}));
test('fresh Gufo Inkling startup enables all supported efforts with vision and the server context', async () => setup(async root => {
 const discovered = await probe(endpoint, { fetchImpl: async url => Response.json(url.endsWith('/props') ? {
   default_generation_settings: { n_ctx: 262144 }, modalities: { vision: true },
 } : { data: [{ id: 'Inkling-2-Mini', owned_by: 'gufo', context_length: 262144, architecture: { input_modalities: ['text', 'image'] } }] }) });
 await initializeModels(root, { scanModels: async () => [discovered], log: () => {} });
 const config = JSON.parse(await readFile(join(root, 'models.json'), 'utf8'));
 const model = Object.values(config.providers)[0].models[0];
 assert.equal(model.reasoning, true);
 assert.deepEqual(model.thinkingLevelMap, { off: 'none', minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' });
 assert.equal(model.contextWindow, 262144);
 assert.equal(model.maxTokens, 32768);
 assert.deepEqual(model.input, ['text', 'image']);
}));
test('unreachable server fails clearly and preserves unrelated providers',async()=>setup(async root=>{
 const config={providers:{remote:{baseUrl:'https://example.test/v1',models:[{id:'keep'}]}}};
 await writeFile(join(root,'models.json'),JSON.stringify(config));
 await assert.rejects(initializeModels(root,{scanModels:async()=>[{endpoint,status:'probe-error',models:[]}],log:()=>{}}),/No usable local model/);
 assert.deepEqual(JSON.parse(await readFile(join(root,'models.json'),'utf8')),config);
}));
test('fresh Gufo Qwen4 startup exposes Off, Low, High and XHigh through the configured gateway', async () => setup(async root => {
 const gateway = 'http://127.0.0.1:19431/r/local-{port}';
 await writeFile(join(root, 'local-pi-models.json'), JSON.stringify({ host: 'local-model.internal', ports: '8000', gateway }));
 await initializeModels(root, { scanModels: async (targets, options) => {
   assert.deepEqual(targets, [endpoint]);
   return [await probe(endpoint, { ...options, fetchImpl: async url => Response.json(url.endsWith('/props') ? {
     default_generation_settings: { n_ctx: 1048576 }, modalities: { vision: true },
   } : { data: [{ id: 'Qwen4-35B-A3B', owned_by: 'gufo', context_length: 1048576, architecture: { input_modalities: ['text', 'image'] } }] }) })];
 }, log: () => {} });
 const config = JSON.parse(await readFile(join(root, 'models.json'), 'utf8'));
 const provider = Object.values(config.providers)[0];
 assert.equal(provider.baseUrl, 'http://127.0.0.1:19431/r/local-8000/v1');
 const model = provider.models[0];
 assert.equal(model.reasoning, true);
 assert.deepEqual(model.thinkingLevelMap, { off: 'none', minimal: null, low: 'low', medium: null, high: 'high', xhigh: 'xhigh', max: null });
 assert.equal(model.contextWindow, 1048576);
 assert.deepEqual(model.input, ['text', 'image']);
}));
test('fresh Gufo DeepSeek V4.1 Flash startup exposes Off, Low, High and Max through the configured gateway', async () => setup(async root => {
 const gateway = 'http://127.0.0.1:19431/r/local-{port}';
 await writeFile(join(root, 'local-pi-models.json'), JSON.stringify({ host: 'local-model.internal', ports: '8000', gateway }));
 await initializeModels(root, { scanModels: async (targets, options) => {
   assert.deepEqual(targets, [endpoint]);
   return [await probe(endpoint, { ...options, fetchImpl: async url => Response.json(url.endsWith('/props') ? {} : { data: [{ id: 'deepseek-v4.1-flash-gufo', owned_by: 'gufo', context_length: 1048576, architecture: { input_modalities: ['text', 'image'] } }] }) })];
 }, log: () => {} });
 const config = JSON.parse(await readFile(join(root, 'models.json'), 'utf8'));
 const provider = Object.values(config.providers)[0];
 assert.equal(provider.baseUrl, 'http://127.0.0.1:19431/r/local-8000/v1');
 const model = provider.models[0];
 assert.equal(model.reasoning, true);
 assert.equal(model.compat.thinkingFormat, 'openai');
 assert.equal(model.compat.supportsReasoningEffort, true);
 assert.deepEqual(model.thinkingLevelMap, { off: 'none', minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: 'max' });
 assert.equal(model.contextWindow, 1048576);
 assert.deepEqual(model.input, ['text', 'image']);
}));
test('unknown context cannot produce a supposedly ready fresh catalogue',async()=>setup(async root=>{
 await assert.rejects(initializeModels(root,{scanModels:async()=>[{...report,models:[{id:'unknown',contextWindow:null}]}],log:()=>{}}),/context limit/);
}));

test('a gateway moves an existing discovered model without changing its provider identity', async () => setup(async root => {
  await initializeModels(root, { scanModels: async () => [report], log: () => {} });
  const file = join(root, 'models.json');
  const original = JSON.parse(await readFile(file, 'utf8'));
  const gateway = 'http://127.0.0.1:19431/r/local-{port}';
  await writeFile(join(root, 'local-pi-models.json'), JSON.stringify({host:'local-model.internal', ports:'8000-8001', gateway}));
  const result = await initializeModels(root, { scanModels: async (targets, options) => {
    assert.deepEqual(targets, [endpoint, 'http://local-model.internal:8001']);
    assert.equal(options.gateway, gateway);
    return [{ ...report, gateway }, { endpoint: targets[1], gateway, status:'http-error', httpStatus:401, models:[] }];
  }, log: () => {} });
  assert.deepEqual(result.models, ['local-test']);
  assert(result.warnings.some(warning => warning.endpoint.endsWith(':8001') && warning.reason.includes('API key')));
  const updated = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual(Object.keys(updated.providers), Object.keys(original.providers));
  const provider = Object.values(updated.providers)[0];
  assert.equal(provider.baseUrl, 'http://127.0.0.1:19431/r/local-8000/v1');
  assert.equal(provider.apiKey, 'not-needed');
}));
test('preview does not create models.json and does not require a ready server',async()=>setup(async root=>{
 await initializeModels(root,{preview:true,scanModels:async()=>[{endpoint,status:'probe-error',models:[]}],log:()=>{}});
 await assert.rejects(readFile(join(root,'models.json')), {code:'ENOENT'});
}));

test('fresh large-context catalogue gets a 32K output allowance', async () => setup(async root => {
  await initializeModels(root, { scanModels: async () => [{ ...report, models: [{ id: 'local-large', contextWindow: 67840, imageSupport: false }] }], log: () => {} });
  const config = JSON.parse(await readFile(join(root, 'models.json'), 'utf8'));
  assert.equal(Object.values(config.providers)[0].models[0].maxTokens, 32768);
}));

for (const model of [
  { id: 'mistral-5-nano', owned_by: 'xenithium', max_model_len: 327680,
    reasoning_efforts: ['low', 'high', 'max'], default_reasoning_effort: 'high' },
  { id: 'NemoChonk-Nano-95B-A7B-Preview', owned_by: 'gufo', context_length: 500000 },
]) {
  test(model.owned_by + ' Nano startup keeps vision and offers Low, High and Max through the gateway', async () => setup(async root => {
    const gateway = 'http://127.0.0.1:19431/r/local-{port}';
    await writeFile(join(root, 'local-pi-models.json'), JSON.stringify({ host: 'local-model.internal', ports: '8000', gateway }));
    await initializeModels(root, { scanModels: async (targets, options) => [await probe(targets[0], {
      ...options, fetchImpl: async url => url.endsWith('/props') ? new Response(null, { status: 404 }) : Response.json({ data: [{
        ...model,
        architecture: { input_modalities: ['text', 'image'] },
      }] }),
    })], log: () => {} });
    const [p] = Object.values(JSON.parse(await readFile(join(root, 'models.json'), 'utf8')).providers);
    assert.equal(p.baseUrl, 'http://127.0.0.1:19431/r/local-8000/v1');
    const [m] = p.models;
    assert.equal(m.contextWindow, model.context_length ?? model.max_model_len);
    assert.deepEqual(m.input, ['text', 'image']);
    assert.equal(m.reasoning, true);
    assert.deepEqual(m.thinkingLevelMap, { off: null, minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: 'max' });
    assert.equal(m.compat.supportsReasoningEffort, true);
  }));
}

test('launcher initialization reconciles saved ports even when the new model already exists', async () => setup(async root => {
 const scanModels = async targets => targets.map(endpoint => ({ ...report, endpoint }));
 for (const ports of ['8000,8001', '8001']) {
   await writeFile(join(root, 'local-pi-models.json'), JSON.stringify({ host: 'local-model.internal', ports }));
   await initializeModels(root, { scanModels, log: () => {} });
   const { providers } = JSON.parse(await readFile(join(root, 'models.json')));
   assert.deepEqual(Object.values(providers).map(p => p.baseUrl), ports.split(',').map(p => 'http://local-model.internal:' + p + '/v1'));
 }
}));

test('B-Line Qwen4 startup retains long context, vision and advertised reasoning through the gateway', async () => setup(async root => {
  const gateway = 'http://127.0.0.1:19431/r/local-{port}';
  await writeFile(join(root, 'local-pi-models.json'), JSON.stringify({ host: 'local-model.internal', ports: '8000', gateway }));
  await initializeModels(root, { scanModels: async (targets, options) => [await probe(targets[0], {
    ...options, fetchImpl: async url => url.endsWith('/props') ? new Response(null, { status: 404 }) : Response.json({ data: [{
      id: 'qwen4-35b-a3b', owned_by: 'xenithium', max_model_len: 1048576,
      reasoning_efforts: ['off', 'low', 'high', 'xhigh'], default_reasoning_effort: 'high',
      architecture: { input_modalities: ['text', 'image', 'video'] },
    }] }),
  })], log: () => {} });
  const [p] = Object.values(JSON.parse(await readFile(join(root, 'models.json'), 'utf8')).providers);
  assert.equal(p.baseUrl, 'http://127.0.0.1:19431/r/local-8000/v1');
  const [m] = p.models;
  assert.equal(m.contextWindow, 1048576);
  assert.deepEqual(m.input, ['text', 'image']);
  assert.equal(m.reasoning, true);
  assert.deepEqual(Object.values(m.thinkingLevelMap).filter(Boolean), ['off', 'low', 'high', 'xhigh']);
}));
