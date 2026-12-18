/** The OpenRouter adapter against a local fake: request shape, fallbacks, and error mapping. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_MODELS, aiConfigured, configuredModels, openRouterModel, type ChatRequest } from '../../src/ai/ai.service';

let server: Server;
let reply: { status: number; body: unknown } = { status: 200, body: {} };
let received: { headers: Record<string, unknown>; body: any } | null = null;
const env = { ...process.env };

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      received = { headers: req.headers, body: JSON.parse(raw) };
      res.writeHead(reply.status, { 'Content-Type': 'application/json' }).end(JSON.stringify(reply.body));
    });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
});
afterAll(() => { server.close(); process.env = env; });
beforeEach(() => {
  process.env = { ...env, OPENROUTER_API_KEY: 'test-key', OPENROUTER_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, AI_ENABLED: 'true' };
  delete process.env.OPENROUTER_MODELS;
  received = null;
});

const req: ChatRequest = {
  models: DEFAULT_MODELS,
  messages: [{ role: 'user', content: 'hi' }],
  tools: [{ type: 'function', function: { name: 'preview_mess_menu', description: 'x', parameters: { type: 'object' } } }],
  max_tokens: 100,
};

describe('OpenRouter model', () => {
  it('is off without a key, or when AI_ENABLED=false', () => {
    delete process.env.OPENROUTER_API_KEY;
    expect(aiConfigured()).toBe(false);
    expect(openRouterModel()).toBeNull();
    process.env.OPENROUTER_API_KEY = 'k';
    process.env.AI_ENABLED = 'false';
    expect(aiConfigured()).toBe(false);
  });

  it('uses three free models by default, and at most three from OPENROUTER_MODELS', () => {
    expect(configuredModels()).toEqual(DEFAULT_MODELS);
    expect(DEFAULT_MODELS).toHaveLength(3);
    process.env.OPENROUTER_MODELS = 'a:free, b:free ,c:free,d:free';
    expect(configuredModels()).toEqual(['a:free', 'b:free', 'c:free']);
  });

  it('sends the primary model, both fallbacks and the tools, and returns who answered', async () => {
    reply = { status: 200, body: { model: DEFAULT_MODELS[1], choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] } };
    const r = await openRouterModel()!.chat(req);
    expect(r.model).toBe(DEFAULT_MODELS[1]);
    expect(received!.headers.authorization).toBe('Bearer test-key');
    expect(received!.body).toMatchObject({ model: DEFAULT_MODELS[0], models: DEFAULT_MODELS, tool_choice: 'auto', max_tokens: 100, provider: { require_parameters: true } });
    expect(received!.body.tools[0].function.name).toBe('preview_mess_menu');
  });

  it('turns a rate limit into a friendly 503', async () => {
    reply = { status: 429, body: { error: { code: 429, message: 'Rate limit exceeded: free-models-per-day' } } };
    await expect(openRouterModel()!.chat(req)).rejects.toMatchObject({ status: 503, response: { code: 'ai_busy' } });
  });

  it('explains the free-model privacy setting', async () => {
    reply = { status: 404, body: { error: { code: 404, message: 'No endpoints found matching your data policy (Free model training)' } } };
    await expect(openRouterModel()!.chat(req)).rejects.toMatchObject({ status: 503, response: { code: 'ai_unavailable', message: expect.stringContaining('privacy') } });
  });

  it('treats an error inside a 200 as a failure', async () => {
    reply = { status: 200, body: { error: { code: 502, message: 'Provider returned error' } } };
    await expect(openRouterModel()!.chat(req)).rejects.toMatchObject({ status: 503, response: { code: 'ai_busy' } });
  });
});
