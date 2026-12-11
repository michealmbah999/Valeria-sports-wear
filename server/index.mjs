import { AIManager, DEFAULT_DEEPSEEK_MODEL } from './ai-manager.mjs';
import { createCustomerVerifier } from './auth.mjs';
import { createShopServer } from './http.mjs';
import { mockDeepSeekClient } from './mock-deepseek.mjs';
import { shopConfig } from './shop-data.mjs';

const mock = process.argv.includes('--mock');
const model = process.env.DEEPSEEK_MODEL?.trim() || DEFAULT_DEEPSEEK_MODEL;
const apiKey = process.env.DEEPSEEK_API_KEY?.trim();
let client;
if (mock) {
  client = mockDeepSeekClient(model);
} else if (apiKey) {
  // The DeepSeek Node.js quickstart uses the OpenAI SDK against DeepSeek's endpoint.
  const { default: OpenAI } = await import('openai');
  client = new OpenAI({ apiKey, baseURL: 'https://api.deepseek.com', timeout: 12_000, maxRetries: 0 });
}

const server = createShopServer({
  assistant: new AIManager({ client, model, mock }),
  verifyCustomer: createCustomerVerifier(shopConfig.firebase.projectId)
});
const host = mock ? '127.0.0.1' : process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 3000);
server.listen(port, host, () => {
  console.log('Valeria Sports Wears: http://' + host + ':' + server.address().port);
  if (mock) console.log('Assistant is using local mock replies.');
  else if (!apiKey) console.log('Assistant is idle until DEEPSEEK_API_KEY is configured.');
});
