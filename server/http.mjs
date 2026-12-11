import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AssistantError, MAX_QUESTION_LENGTH } from './ai-manager.mjs';

const publicRoot = fileURLToPath(new URL('../dist/', import.meta.url));
const mimeTypes = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml',
  '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp'
};
const allowedFields = new Set(['question', 'locale', 'conversationId']);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function json(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}

async function readQuestion(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) {
    throw new AssistantError('invalid_question', 415);
  }
  const maxBytes = 8192;
  if (Number(request.headers['content-length']) > maxBytes) throw new AssistantError('invalid_question', 413);
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw new AssistantError('invalid_question', 413);
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new AssistantError('invalid_question', 400);
  }
  if (!body || typeof body.question !== 'string' || Object.keys(body).some(key => !allowedFields.has(key))) {
    throw new AssistantError('invalid_question', 400);
  }
  const question = body.question.trim();
  if (!question || question.length > MAX_QUESTION_LENGTH ||
    (body.conversationId !== undefined && (typeof body.conversationId !== 'string' || !uuid.test(body.conversationId)))) {
    throw new AssistantError('invalid_question', 400);
  }
  const locale = typeof body.locale === 'string' && /^[a-z]{2,8}(?:-[a-z0-9]{1,8}){0,3}$/i.test(body.locale)
    ? body.locale : undefined;
  return { question, locale, conversationId: body.conversationId };
}

function requireRateLimit(rates, customerId) {
  const now = Date.now();
  for (const [id, bucket] of rates) {
    if (bucket.until <= now) rates.delete(id);
  }
  let bucket = rates.get(customerId);
  if (!bucket) {
    bucket = { count: 0, until: now + 60_000 };
    rates.set(customerId, bucket);
  }
  if (bucket.count >= 12) throw new AssistantError('assistant_busy', 429);
  bucket.count++;
}

async function serveStorefront(request, response, pathname) {
  if (!['GET', 'HEAD'].includes(request.method)) return json(response, 405, { error: 'method_not_allowed' });
  const segments = decodeURIComponent(pathname).split('/').filter(Boolean);
  if (segments.some(segment => segment.startsWith('.') || segment.includes('\\'))) {
    return json(response, 404, { error: 'not_found' });
  }
  const filename = join(publicRoot, ...(segments.length ? segments : ['index.html']));
  const type = mimeTypes[extname(filename)];
  const info = type ? await stat(filename).catch(() => null) : null;
  if (!info?.isFile()) return json(response, 404, { error: 'not_found' });
  response.writeHead(200, { 'Content-Type': type, 'Content-Length': info.size });
  if (request.method === 'HEAD') return response.end();
  createReadStream(filename).on('error', () => response.destroy()).pipe(response);
}

export function createShopServer({ assistant, verifyCustomer }) {
  const rates = new Map();
  return createServer({ requestTimeout: 10_000 }, async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    try {
      const { pathname } = new URL(request.url, 'http://localhost');
      if (pathname !== '/api/assistant') return await serveStorefront(request, response, pathname);
      if (request.method !== 'POST') {
        response.setHeader('Allow', 'POST');
        return json(response, 405, { error: 'method_not_allowed' });
      }
      const token = /^Bearer ([^\s]+)$/i.exec(request.headers.authorization ?? '')?.[1];
      if (!token) throw new AssistantError('sign_in_required', 401);
      const customerId = await verifyCustomer(token);
      if (!customerId) throw new AssistantError('sign_in_required', 401);
      const input = await readQuestion(request);
      requireRateLimit(rates, customerId);
      const result = await assistant.answer({ ...input, customerId });
      return json(response, 200, result);
    } catch (error) {
      request.resume();
      if (error instanceof AssistantError) return json(response, error.status, { error: error.code });
      if (error instanceof URIError) return json(response, 400, { error: 'invalid_request' });
      return json(response, 503, { error: 'assistant_unavailable' });
    }
  });
}
