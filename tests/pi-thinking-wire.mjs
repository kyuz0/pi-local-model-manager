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
} finally {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
