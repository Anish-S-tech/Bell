/**
 * AI inside Bell's own screens, built on Bell's MCP server.
 *
 * The first feature: read a photo of the mess menu notice board into the College screen's
 * mess-menu form (SS-3 in the architecture: "the mess menu calendar comes from a weekly photo").
 *
 * How it works, and why through MCP:
 *  1. The server opens an MCP session to its own /mcp as the admin who uploaded the photo
 *     (a short-lived token), so the model gets exactly that admin's permissions and no more.
 *  2. The model reads the photo and may call only read-only tools: preview_mess_menu (cleans the
 *     rows, learns each menu factor from Bell's order history, flags problems) and
 *     menu_factor_hint. It cannot save anything.
 *  3. The admin sees the preview in the form, edits any cell, and taps Save, which goes through
 *     the existing audited PUT /admin/campuses/:id/mess-menu.
 * The model is a free OpenRouter model with two fallbacks (see DEFAULT_MODELS).
 * Without OPENROUTER_API_KEY the feature says so and the form still works by hand.
 */
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { assertCampusAdmin, type Principal } from '../common/auth';
import { bad, unavailable } from '../common/errors';
import { CLOCK, Clock } from '../common/tokens';
import { istDate, isoWeekday } from '../domain/time';

export const AI_MODEL = Symbol('AI_MODEL');
export const MCP_TOKEN_MINTER = Symbol('MCP_TOKEN_MINTER');

// ---- The chat-completions shape OpenRouter speaks (OpenAI-compatible), only what Bell uses ----
export type ChatContent = string | ({ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } })[];
export interface ToolCall { id: string; type: 'function'; function: { name: string; arguments: string } }
export type ChatMessage =
  | { role: 'system' | 'user'; content: ChatContent }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };
export interface ChatTool { type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } }
export interface ChatRequest { models: string[]; messages: ChatMessage[]; tools: ChatTool[]; max_tokens: number }
export interface ChatResponse {
  /** The model that actually answered (the first in `models` that worked). */
  model: string;
  choices: { finish_reason: string | null; message: { content: string | null; tool_calls?: ToolCall[] } }[];
}

/** The one call Bell makes to a model; a test can replace it with a scripted model. */
export interface AiModel { chat(req: ChatRequest): Promise<ChatResponse> }
export interface McpTokenMinter { mintAccessToken(userId: string, clientId?: string, ttlSec?: number): Promise<string> }

/**
 * Free OpenRouter models that read images and call tools, in order: the first one, then two
 * fallbacks. OpenRouter moves to the next on any error (rate limit, downtime, context length,
 * moderation). Override with OPENROUTER_MODELS (comma-separated, at most 3). Keep every entry
 * ":free": a paid fallback that gets used is billed at its price.
 */
export const DEFAULT_MODELS = ['nvidia/nemotron-3.5-super-vl:free', 'google/gemma-4-31b-it:free', 'google/gemma-4-26b-a4b-it:free'];
export function configuredModels(): string[] {
  const list = (process.env.OPENROUTER_MODELS ?? '').split(',').map((m) => m.trim()).filter(Boolean);
  return (list.length ? list : DEFAULT_MODELS).slice(0, 3);
}

const PHOTO_TOOLS = ['preview_mess_menu', 'menu_factor_hint'];
const MAX_TURNS = 5; // free models allow 20 requests a minute and 50 a day (1000 after buying 10 credits)
const MEDIA = ['image/jpeg', 'image/png', 'image/webp'] as const;
type Media = (typeof MEDIA)[number];

export function aiConfigured(): boolean {
  return process.env.AI_ENABLED !== 'false' && !!process.env.OPENROUTER_API_KEY;
}

/** The real model: OpenRouter's chat completions, or null when Bell has no key. */
export function openRouterModel(): AiModel | null {
  if (!aiConfigured()) return null;
  const base = (process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/$/, '');
  const log = new Logger('AI');
  return {
    async chat(req) {
      const res = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        signal: AbortSignal.timeout(90_000),
        headers: {
          Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
          'Content-Type': 'application/json',
          // App attribution on openrouter.ai; no user data.
          'X-Title': 'Swiggy Bell',
          ...(process.env.PUBLIC_URL ? { 'HTTP-Referer': process.env.PUBLIC_URL } : {}),
        },
        body: JSON.stringify({
          model: req.models[0], models: req.models,
          messages: req.messages, tools: req.tools, tool_choice: 'auto', max_tokens: req.max_tokens,
          // Only route to providers that support every parameter sent (tools, images).
          provider: { require_parameters: true },
        }),
      }).catch((e: Error) => { throw unavailable('ai_busy', `The AI service did not answer (${e.name === 'TimeoutError' ? 'timed out' : 'network error'}). Try again, or type the menu in.`); });
      const body = await res.json().catch(() => ({})) as ChatResponse & { error?: { code?: number; message?: string } };
      if (!res.ok || body.error) {
        const msg = body.error?.message ?? res.statusText;
        log.warn(`OpenRouter ${res.status}: ${msg}`);
        if (res.status === 429) throw unavailable('ai_busy', 'The free AI models are busy or out of requests for today. Try again later, or type the menu in.');
        if (/data policy/i.test(msg)) throw unavailable('ai_unavailable', 'The free models need "Enable free endpoints that may train on inputs" turned on in OpenRouter privacy settings.');
        throw unavailable('ai_busy', 'The AI models could not read this right now. Try again, or type the menu in.');
      }
      return body;
    },
  };
}

export interface MenuPhotoResult {
  days: { menuDate: string; meal: string; dishes: string; menuFactor: number; factorSource: string; replaces: { dishes: string; menuFactor: number } | null; warnings: string[] }[];
  problems: string[];
  notes: string;
  /** What the model did over MCP, shown in the app so the admin can see how the form was filled. */
  mcp: { endpoint: string; calls: { tool: string; ok: boolean }[] };
  /** The model(s) that answered, e.g. a fallback when the first was busy. */
  models: string[];
}

@Injectable()
export class AiService {
  private log = new Logger('AI');

  constructor(
    @Optional() @Inject(AI_MODEL) private model: AiModel | null,
    @Inject(MCP_TOKEN_MINTER) private minter: McpTokenMinter,
    @Inject(CLOCK) private clock: Clock,
  ) {}

  /** Where this server's own MCP endpoint is, as seen from inside the process. */
  static selfMcpUrl(): URL {
    return new URL(process.env.MCP_SELF_URL ?? `http://127.0.0.1:${process.env.PORT ?? 3000}/mcp`);
  }

  async readMessMenuPhoto(p: Principal, campus: { id: string; code: string; name: string }, image: { data: string; mediaType: string }, mcpUrl = AiService.selfMcpUrl()): Promise<MenuPhotoResult> {
    assertCampusAdmin(p, campus.id, ['campus_admin']);
    if (!this.model) throw unavailable('ai_unavailable', 'Reading photos is not switched on for this Bell server. Type the menu in instead.');
    if (!MEDIA.includes(image.mediaType as Media)) throw bad('bad_image', 'Send a JPEG, PNG or WebP photo');
    const data = image.data.replace(/^data:[^,]+,/, '');
    if (data.length > 2_800_000) throw bad('image_too_large', 'Photo is too large; send one under 2 MB');

    const token = await this.minter.mintAccessToken(p.id, 'bell-app', 300);
    const mcp = new Client({ name: 'bell-app', version: '1.0.0' });
    await mcp.connect(new StreamableHTTPClientTransport(mcpUrl, { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    const calls: MenuPhotoResult['mcp']['calls'] = [];
    try {
      const listed = (await mcp.listTools()).tools.filter((t) => PHOTO_TOOLS.includes(t.name));
      if (listed.length < PHOTO_TOOLS.length) throw unavailable('ai_unavailable', 'Bell MCP tools for menus are not available to this account');
      const tools: ChatTool[] = listed.map((t) => ({ type: 'function', function: { name: t.name, description: t.description ?? t.name, parameters: t.inputSchema as Record<string, unknown> } }));

      const now = this.clock.now();
      const today = istDate(now);
      const system = [
        `You fill in Bell's mess-menu form for ${campus.name} (campus code ${campus.code}) from a photo of the mess notice board.`,
        `Today is ${today}, a ${['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'][isoWeekday(today)]} (IST).`,
        'Rules:',
        '- Copy dishes exactly as written; never invent or "improve" a dish. Join several dishes with ", ".',
        '- Meals are breakfast, lunch or dinner. Tiffin = breakfast. Leave out snacks and tea.',
        '- If the notice gives dates, use them. If it gives only weekdays, use the next date on or after today for each weekday. Dates are YYYY-MM-DD.',
        `- Call the preview_mess_menu tool once with every day you can read, campus "${campus.code}", and no menu_factor (Bell learns it from order history).`,
        '- If the preview lists problems you can fix from the photo, fix them and call it again. You cannot save; the admin reviews and saves.',
        '- Finish with one or two plain sentences: anything you could not read or were unsure about. No other text.',
      ].join('\n');
      const messages: ChatMessage[] = [
        { role: 'system', content: system },
        { role: 'user', content: [
          { type: 'image_url', image_url: { url: `data:${image.mediaType};base64,${data}` } },
          { type: 'text', text: 'Read this mess menu into the form.' },
        ] },
      ];

      let preview: any = null;
      let notes = '';
      const answeredBy = new Set<string>();
      for (let turn = 0; turn < MAX_TURNS; turn++) {
        const r = await this.model.chat({ models: configuredModels(), messages, tools, max_tokens: 8000 });
        answeredBy.add(r.model);
        const choice = r.choices?.[0];
        if (!choice) break;
        const msg = choice.message;
        const uses = msg.tool_calls ?? [];
        if (msg.content?.trim()) notes = msg.content.trim();
        messages.push({ role: 'assistant', content: msg.content ?? null, ...(uses.length ? { tool_calls: uses } : {}) });
        if (!uses.length || choice.finish_reason === 'length') break;

        for (const u of uses) {
          const name = u.function.name;
          let args: Record<string, unknown>;
          try { args = JSON.parse(u.function.arguments || '{}'); } catch {
            calls.push({ tool: name, ok: false });
            messages.push({ role: 'tool', tool_call_id: u.id, content: 'Error: the arguments were not valid JSON. Send them again as one JSON object.' });
            continue;
          }
          if (!PHOTO_TOOLS.includes(name)) {
            calls.push({ tool: name, ok: false });
            messages.push({ role: 'tool', tool_call_id: u.id, content: 'Error: not available here.' });
            continue;
          }
          const out = await mcp.callTool({ name, arguments: args });
          calls.push({ tool: name, ok: !out.isError });
          if (name === 'preview_mess_menu' && !out.isError && out.structuredContent) preview = out.structuredContent;
          const text = (out.content as { type: string; text?: string }[]).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
          messages.push({ role: 'tool', tool_call_id: u.id, content: (out.isError ? 'Error: ' : '') + (text || '(no output)') });
        }
      }
      if (!preview) throw bad('unreadable', notes || 'No menu could be read from this photo. Try a sharper photo, or type it in.');
      this.log.log(`menu photo for ${campus.code}: ${preview.days.length} days via MCP (${calls.map((c) => c.tool).join(', ')}) by ${[...answeredBy].join(', ')}`);
      return { days: preview.days, problems: preview.problems, notes, mcp: { endpoint: '/mcp', calls }, models: [...answeredBy] };
    } finally {
      await mcp.close().catch(() => undefined);
    }
  }
}
