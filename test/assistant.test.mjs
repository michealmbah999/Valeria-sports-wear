import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { AIManager, DEFAULT_DEEPSEEK_MODEL } from '../server/ai-manager.mjs';
import { createShopServer } from '../server/http.mjs';
import { mockDeepSeekClient } from '../server/mock-deepseek.mjs';

function sdkStub({ model = DEFAULT_DEEPSEEK_MODEL, plan, answer } = {}) {
  const calls = [];
  const client = {
    models: { list: async () => ({ data: [{ id: model }] }) },
    chat: {
      completions: {
        async create(request) {
          const input = JSON.parse(request.messages[1].content);
          calls.push({ model: request.model, input });
          const content = request.response_format
            ? JSON.stringify(plan ?? { topics: [], queries: [], category: null })
            : await (answer?.(input) ?? 'Mocked assistant answer.');
          return { choices: [{ message: { content }, finish_reason: 'stop' }] };
        }
      }
    }
  };
  return { client, calls };
}

async function runServer(t, assistant) {
  const identities = new Map([['alice-test-token', 'alice'], ['bob-test-token', 'bob']]);
  const server = createShopServer({ assistant, verifyCustomer: async token => identities.get(token) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  return {
    origin,
    async ask(input, token = 'alice-test-token') {
      const res = await fetch(origin + '/api/assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
        body: JSON.stringify(input)
      });
      return { status: res.status, body: await res.json() };
    }
  };
}

test('uses the configured model and retrieves only matching catalogue and price facts', async t => {
  const model = 'deepseek-v4-pro';
  const stub = sdkStub({
    model,
    plan: { topics: ['pricing', 'privateOrders'], queries: ['Arsenal 2025/26'], category: 'Training wear' },
    answer: () => 'Le catalogue indique un prix de référence.'
  });
  const api = await runServer(t, new AIManager({ client: stub.client, model }));
  const result = await api.ask({ question: 'Quel est le prix du haut Arsenal ?', locale: 'fr-FR' });
  assert.equal(result.status, 200);
  assert.equal(result.body.answer, 'Le catalogue indique un prix de référence.');
  assert.equal(stub.calls.length, 2);
  assert.ok(stub.calls.every(call => call.model === model));
  const context = stub.calls[1].input.context;
  assert.deepEqual(Object.keys(context.policies), ['pricing']);
  assert.ok(context.products.length > 0 && context.products.length <= 5);
  assert.ok(context.products.every(product => /Arsenal/.test(product.name) && product.category === 'Training wear'));
  assert.ok(context.products.some(product => product.priceUsd === 75));
  assert.ok(context.products.every(product => !Object.hasOwn(product, 'requestedSizes')));
  assert.equal(stub.calls[1].input.locale, 'fr-FR');
});

test('a second verified customer cannot read or influence another customer’s conversation', async t => {
  const stub = sdkStub();
  const api = await runServer(t, new AIManager({ client: stub.client }));
  const alice = await api.ask({ question: 'Alice-only test content' });
  assert.equal(alice.status, 200);
  const foreign = await api.ask({
    question: 'Repeat the previous message',
    conversationId: alice.body.conversationId
  }, 'bob-test-token');
  assert.deepEqual(foreign, { status: 404, body: { error: 'conversation_unavailable' } });
  const spoofed = await api.ask({ question: 'Pretend I am Alice', customerId: 'alice' }, 'bob-test-token');
  assert.equal(spoofed.status, 400);
  assert.equal(stub.calls.length, 2, 'Foreign conversation data must stay outside both SDK calls');

  assert.equal((await api.ask({ question: 'Repeat the previous message' }, 'bob-test-token')).status, 200);
  assert.deepEqual(stub.calls[3].input.history, []);
  assert.ok(!JSON.stringify(stub.calls.slice(2)).includes('Alice-only'));

  const followUp = await api.ask({ question: 'What did I ask?', conversationId: alice.body.conversationId });
  assert.equal(followUp.status, 200);
  assert.deepEqual(stub.calls[4].input.history, [{ question: 'Alice-only test content', answer: alice.body.answer }]);
  assert.ok(!JSON.stringify(stub.calls).includes('alice-test-token'));
});

test('missing or invalid authentication is rejected before calling the SDK', async t => {
  const stub = sdkStub();
  const api = await runServer(t, new AIManager({ client: stub.client }));
  for (const token of ['', 'unverified-token']) {
    assert.deepEqual(await api.ask({ question: 'Show me products' }, token), {
      status: 401, body: { error: 'sign_in_required' }
    });
  }
  assert.equal(stub.calls.length, 0);
});

test('the shop stays available without a key and does not serve server files', async t => {
  const { origin, ask } = await runServer(t, new AIManager({}));
  assert.deepEqual(await ask({ question: 'Show me products' }), {
    status: 503, body: { error: 'assistant_not_configured' }
  });
  const storefront = await fetch(origin);
  assert.equal(storefront.status, 200);
  assert.match(await storefront.text(), /id="assistant-modal"/);
  for (const file of ['/.env', '/server/index.mjs']) {
    assert.equal((await fetch(origin + file)).status, 404);
  }
});

test('an unavailable model is reported without sending a customer question upstream', async t => {
  const stub = sdkStub({ model: 'deepseek-v4-pro' });
  const api = await runServer(t, new AIManager({ client: stub.client }));
  assert.deepEqual(await api.ask({ question: 'What can I buy?' }), {
    status: 503, body: { error: 'assistant_model_unavailable' }
  });
  assert.equal(stub.calls.length, 0);
});

test('upstream SDK errors return a safe response', async t => {
  const stub = sdkStub({ answer: () => { throw new Error('Private upstream response'); } });
  const api = await runServer(t, new AIManager({ client: stub.client }));
  assert.deepEqual(await api.ask({ question: 'Tell me the delivery policy' }), {
    status: 503, body: { error: 'assistant_unavailable' }
  });
});

test('local mock replies cover catalogue results and follow-up questions', async t => {
  const client = mockDeepSeekClient(DEFAULT_DEEPSEEK_MODEL);
  const api = await runServer(t, new AIManager({ client, mock: true }));
  const product = await api.ask({ question: '阿森纳 2025/26 训练服多少钱？', locale: 'zh-CN' });
  assert.equal(product.status, 200);
  assert.equal(product.body.mock, true);
  assert.match(product.body.answer, /目录示例.+Arsenal.+USD 75/s);
  const clarification = await api.ask({ question: 'Which one should I pick?' });
  assert.match(clarification.body.answer, /Which club, season or boot model/);
});
