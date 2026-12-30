// Run with the installed Pi OpenAI provider module to verify its actual wire format.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { probe } from '../scripts/discover-local-models.mjs';
import { reconcile } from '../scripts/sync-local-models.mjs';

if (!process.argv[2]) throw new Error('Supply the installed Pi OpenAI completions provider module path.');
const { streamSimple } = await import(pathToFileURL(resolve(process.argv[2])).href);
const bodies = [];
const server = createServer(async (request, response) => {
  let raw = '';
  for await (const chunk of request) raw += chunk;
  bodies.push(JSON.parse(raw));
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  const chunk = { id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture',
    choices: [{ index: 0, delta: { role: 'assistant', content: 'ok' }, finish_reason: null }] };
  response.write('data: ' + JSON.stringify(chunk) + '\n\n');
  chunk.choices = [{ index: 0, delta: {}, finish_reason: 'stop' }];
  response.end('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
try {
  const endpoint = `http://127.0.0.1:${server.address().port}`;
  const report = await probe(endpoint, { fetchImpl: async url => Response.json(url.endsWith('/props') ? {} : {
    data: [{ id: 'fixture', owned_by: 'lemonade', context_length: 8192, labels: ['chat', 'reasoning'] }],
  }) });
  const { config } = reconcile({}, { version: 1, entries: {} }, [report]);
  const [id, provider] = Object.entries(config.providers)[0];
  const selected = provider.models[0];
  const model = { ...selected, provider: id, api: provider.api, baseUrl: provider.baseUrl,
    compat: { ...provider.compat, ...selected.compat } };
  assert.deepEqual(Object.entries(model.thinkingLevelMap).filter(([, value]) => value !== null).map(([key]) => key), ['off', 'high']);
  for (const reasoning of ['off', 'high']) {
    const stream = streamSimple(model, { messages: [{ role: 'user', content: 'test', timestamp: Date.now() }] },
      { apiKey: 'synthetic-fixture-key', reasoning, maxTokens: 8 });
    const result = await stream.result();
    assert.equal(result.stopReason, 'stop', result.errorMessage);
    assert(result.content.some(part => part.type === 'text' && part.text === 'ok'));
  }
  assert.deepEqual(bodies.map(body => body.enable_thinking), [false, true]);
  assert(bodies.every(body => !('reasoning_effort' in body) && !('chat_template_kwargs' in body)));
  console.log('PASS: installed Pi streamSimple sends Off=false and High=true; no invented effort or template fields.');
  bodies.length = 0;
  const gufoReport = await probe(endpoint, { fetchImpl: async url => Response.json(url.endsWith('/props') ? {} : {
    data: [{ id: 'Qwen4-35B-A3B', owned_by: 'gufo', context_length: 1048576,
      architecture: { input_modalities: ['text', 'image'] } }],
  }) });
  const gufoConfig = reconcile({}, { version: 1, entries: {} }, [gufoReport]).config;
  const gufoProvider = Object.values(gufoConfig.providers)[0];
  const gufoModel = { ...gufoProvider.models[0], provider: id, api: gufoProvider.api,
    baseUrl: gufoProvider.baseUrl, compat: { ...gufoProvider.compat, ...gufoProvider.models[0].compat } };
  assert.deepEqual(Object.entries(gufoModel.thinkingLevelMap).filter(([, value]) => value !== null).map(([key]) => key), ['off', 'low', 'high', 'xhigh']);
  for (const reasoning of ['off', 'low', 'high', 'xhigh']) {
    const result = await streamSimple(gufoModel, {
      messages: [{ role: 'user', content: 'test', timestamp: Date.now() }],
    }, { apiKey: 'synthetic-fixture-key', reasoning, maxTokens: 8 }).result();
    assert.equal(result.stopReason, 'stop', result.errorMessage);
  }
  assert.deepEqual(bodies.map(body => body.chat_template_kwargs), [
    { enable_thinking: false, preserve_thinking: true },
    ...['low', 'high', 'xhigh'].map(reasoning_effort => ({ enable_thinking: true, preserve_thinking: true, reasoning_effort })),
  ]);
  assert(bodies.every(body => !('reasoning_effort' in body)));
  console.log('PASS: installed Pi sends Gufo Qwen4 Off/Low/High/XHigh as the verified template controls.');
  bodies.length = 0;
  const dsReport = await probe(endpoint, { fetchImpl: async url => Response.json(url.endsWith('/props') ? {} : {
    data: [{ id: 'deepseek-v4.1-flash-gufo', owned_by: 'gufo', context_length: 1048576,
      architecture: { input_modalities: ['text', 'image'] } }],
  }) });
  const dsProvider = Object.values(reconcile({}, { version: 1, entries: {} }, [dsReport]).config.providers)[0];
  const dsModel = { ...dsProvider.models[0], provider: id, api: dsProvider.api,
    baseUrl: dsProvider.baseUrl, compat: { ...dsProvider.compat, ...dsProvider.models[0].compat } };
  for (const reasoning of ['off', 'low', 'high', 'max']) {
    const result = await streamSimple(dsModel, {
      messages: [{ role: 'user', content: 'test', timestamp: Date.now() }],
    }, { apiKey: 'synthetic-fixture-key', reasoning, maxTokens: 8 }).result();
    assert.equal(result.stopReason, 'stop', result.errorMessage);
  }
  assert.deepEqual(bodies.map(body => body.reasoning_effort), ['none', 'low', 'high', 'max']);
  assert(bodies.every(body => !('chat_template_kwargs' in body)));
  console.log('PASS: installed Pi sends Gufo DeepSeek V4.1 Flash Off/Low/High/Max as reasoning_effort.');
  bodies.length = 0;
  const nano = await probe(endpoint, { fetchImpl: async url => Response.json(url.endsWith('/props') ? {} : {
    data: [{ id: 'NemoChonk-Nano-95B-A7B-Preview', owned_by: 'gufo', context_length: 500000 },
      { id: 'alias', owned_by: 'other', context_length: 8192, reasoning_efforts: ['low', 'high', 'max'] }],
  }) });
  const local = Object.values(reconcile({}, { version: 1, entries: {} }, [nano]).config.providers)[0];
  assert.equal(local.models.length, 2);
  for (const row of local.models) {
    const selected = { ...row, provider: id, api: local.api, baseUrl: local.baseUrl, compat: { ...local.compat, ...row.compat } };
    for (const reasoning of ['low', 'high', 'max']) {
      const result = await streamSimple(selected, {
        messages: [{ role: 'user', content: 'test', timestamp: Date.now() }],
      }, { apiKey: 'synthetic-fixture-key', reasoning, maxTokens: 8 }).result();
      assert.equal(result.stopReason, 'stop', result.errorMessage);
    }
    assert.deepEqual(bodies.map(body => body.reasoning_effort), ['low', 'high', 'max']);
    assert(bodies.every(body => !('chat_template_kwargs' in body)));
    bodies.length = 0;
  }
  console.log('PASS: installed Pi sends Low/High/Max for Gufo Nano and an advertised alias.');
  const vllmReport = await probe(endpoint, { fetchImpl: async url => url.endsWith('/props')
    ? new Response(null, { status: 404 }) : Response.json({ data: [
      { id: 'deepseek-v4.1-flash-strix', owned_by: 'vllm', max_model_len: 262144 },
    ] }) });
  const vllmProvider = Object.values(reconcile({}, { version: 1, entries: {} }, [vllmReport]).config.providers)[0];
  const vllmModel = { ...vllmProvider.models[0], provider: id, api: vllmProvider.api,
    baseUrl: vllmProvider.baseUrl, compat: { ...vllmProvider.compat, ...vllmProvider.models[0].compat } };
  assert.deepEqual(vllmModel.input, ['text', 'image']);
  for (const reasoning of ['off', 'low', 'high', 'xhigh', 'max']) {
    const result = await streamSimple(vllmModel, {
      messages: [{ role: 'user', content: 'test', timestamp: Date.now() }],
    }, { apiKey: 'synthetic-fixture-key', reasoning, maxTokens: 8 }).result();
    assert.equal(result.stopReason, 'stop', result.errorMessage);
  }
  assert.deepEqual(bodies.map(body => body.chat_template_kwargs), [
    { enable_thinking: false },
    ...['low', 'high', 'xhigh', 'max'].map(reasoning_effort => ({ enable_thinking: true, reasoning_effort })),
  ]);
  assert(bodies.every(body => !('reasoning_effort' in body)));
  console.log('PASS: installed Pi sends vLLM DeepSeek V4.1 Off/Low/High/XHigh/Max as template controls.');
} finally {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
