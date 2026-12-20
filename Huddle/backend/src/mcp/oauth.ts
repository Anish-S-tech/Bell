/**
 * OAuth 2.1 for the Bell MCP server, on top of Bell's own phone-OTP login.
 *
 * A client (Claude, ChatGPT, a partner system) registers itself, sends the user to /authorize,
 * the user signs in with phone + OTP on a Bell page, and the client gets:
 *  - an access token: a JWT with audience "bell-mcp", valid 1 hour, accepted on /mcp only
 *    (the app's API refuses it, see AuthGuard);
 *  - a refresh token: random, stored hashed, rotated on every use, revocable.
 * Every client is public and must use PKCE, so no client secret is ever stored.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import express, { type Request, type Response, type Router } from 'express';
import { and, eq, gt, isNull } from 'drizzle-orm';
import type { OAuthServerProvider, AuthorizationParams } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import type { OAuthClientInformationFull, OAuthTokenRevocationRequest, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { InvalidGrantError, InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { Db } from '../db/client';
import { mcpAuthCodes, mcpClients, mcpRefreshTokens } from '../db/schema';
import { CLOCK, Clock, DB } from '../common/tokens';
import { hashSecret } from '../domain/codes';
import { addMin } from '../domain/time';
import { devOtp } from '../common/env';
import { AuthService } from '../services/auth.service';

export const MCP_AUDIENCE = 'bell-mcp';
export const MCP_SCOPE = 'bell';
const LOGIN_AUDIENCE = 'bell-mcp-login';
const ACCESS_TTL_SEC = 3600;
const REFRESH_TTL_DAYS = 30;
const CODE_TTL_MIN = 5;

/** Where this server is reachable from outside (the OAuth issuer and the MCP resource). */
export function publicUrl(): URL {
  return new URL(process.env.PUBLIC_URL || `http://localhost:${process.env.PORT || 3000}`);
}
export function mcpResourceUrl(): URL {
  return new URL('/mcp', publicUrl());
}

/** A pending authorization, carried through the login page as a signed ticket. */
interface Ticket {
  cid: string; redirectUri: string; challenge: string; state?: string; scopes: string[]; resource?: string;
}

@Injectable()
export class McpOAuthProvider implements OAuthServerProvider {
  constructor(@Inject(DB) private db: Db, @Inject(CLOCK) private clock: Clock, private jwt: JwtService, private auth: AuthService) {}

  get clientsStore(): OAuthRegisteredClientsStore {
    return {
      getClient: async (clientId) => {
        const row = await this.db.query.mcpClients.findFirst({ where: eq(mcpClients.clientId, clientId) });
        return row?.info as OAuthClientInformationFull | undefined;
      },
      registerClient: async (client) => {
        // Public clients only: PKCE protects the code, and Bell never stores a client secret.
        const { client_secret: _s, client_secret_expires_at: _e, ...rest } = client as OAuthClientInformationFull;
        const info: OAuthClientInformationFull = {
          ...rest, client_id: randomUUID(), client_id_issued_at: Math.floor(Date.now() / 1000), token_endpoint_auth_method: 'none',
        };
        await this.db.insert(mcpClients).values({ clientId: info.client_id, info });
        return info;
      },
    };
  }

  /** Shows Bell's sign-in page. The flow continues in loginRouter() below. */
  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    const ticket = await this.jwt.signAsync(
      { t: { cid: client.client_id, redirectUri: params.redirectUri, challenge: params.codeChallenge, state: params.state, scopes: params.scopes?.length ? params.scopes : [MCP_SCOPE], resource: params.resource?.href } satisfies Ticket },
      { audience: LOGIN_AUDIENCE, expiresIn: '15m' },
    );
    res.status(200).type('html').send(page.phone(clientName(client), ticket));
  }

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, code: string): Promise<string> {
    const row = await this.liveCode(client, code);
    return row.codeChallenge;
  }

  async exchangeAuthorizationCode(client: OAuthClientInformationFull, code: string, _verifier?: string, redirectUri?: string, resource?: URL): Promise<OAuthTokens> {
    const row = await this.liveCode(client, code);
    if (redirectUri && redirectUri !== row.redirectUri) throw new InvalidGrantError('redirect_uri does not match');
    if (resource && row.resource && resource.href !== row.resource) throw new InvalidGrantError('resource does not match');
    // Single use: only the first exchange flips used_at.
    const used = await this.db.update(mcpAuthCodes).set({ usedAt: this.clock.now() })
      .where(and(eq(mcpAuthCodes.codeHash, row.codeHash), isNull(mcpAuthCodes.usedAt))).returning({ c: mcpAuthCodes.codeHash });
    if (!used.length) throw new InvalidGrantError('Authorization code already used');
    return this.issue(row.userId, client.client_id, row.scopes, row.resource ?? undefined);
  }

  async exchangeRefreshToken(client: OAuthClientInformationFull, refreshToken: string, scopes?: string[], resource?: URL): Promise<OAuthTokens> {
    const now = this.clock.now();
    // Rotation: the old token is revoked in the same statement that proves it was still valid.
    const [old] = await this.db.update(mcpRefreshTokens).set({ revokedAt: now })
      .where(and(eq(mcpRefreshTokens.tokenHash, hashSecret(refreshToken)), eq(mcpRefreshTokens.clientId, client.client_id),
        isNull(mcpRefreshTokens.revokedAt), gt(mcpRefreshTokens.expiresAt, now)))
      .returning();
    if (!old) throw new InvalidGrantError('Refresh token is invalid, expired or revoked');
    const granted = scopes?.length ? scopes.filter((s) => old.scopes.includes(s)) : old.scopes;
    return this.issue(old.userId, client.client_id, granted, resource?.href ?? old.resource ?? undefined);
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    try {
      const p = await this.jwt.verifyAsync<{ sub: string; cid: string; scope: string; res?: string; exp: number }>(token, { audience: MCP_AUDIENCE });
      return { token, clientId: p.cid, scopes: p.scope.split(' '), expiresAt: p.exp, resource: p.res ? new URL(p.res) : undefined, extra: { userId: p.sub } };
    } catch {
      throw new InvalidTokenError('Invalid or expired token');
    }
  }

  async revokeToken(client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest): Promise<void> {
    await this.db.update(mcpRefreshTokens).set({ revokedAt: this.clock.now() })
      .where(and(eq(mcpRefreshTokens.tokenHash, hashSecret(request.token)), eq(mcpRefreshTokens.clientId, client.client_id)));
  }

  /**
   * A short-lived token for Bell's own server-side features, which call /mcp as the user who
   * asked (for example reading a mess-menu photo). Same checks as any outside client.
   */
  mintAccessToken(userId: string, clientId = 'bell-app', ttlSec = 300): Promise<string> {
    return this.jwt.signAsync({ sub: userId, cid: clientId, scope: MCP_SCOPE, res: mcpResourceUrl().href }, { audience: MCP_AUDIENCE, expiresIn: ttlSec });
  }

  private async issue(userId: string, clientId: string, scopes: string[], resource?: string): Promise<OAuthTokens> {
    const access = await this.jwt.signAsync({ sub: userId, cid: clientId, scope: scopes.join(' '), ...(resource ? { res: resource } : {}) }, { audience: MCP_AUDIENCE, expiresIn: ACCESS_TTL_SEC });
    const refresh = randomBytes(32).toString('base64url');
    await this.db.insert(mcpRefreshTokens).values({
      tokenHash: hashSecret(refresh), clientId, userId, scopes, resource: resource ?? null,
      expiresAt: new Date(this.clock.now().getTime() + REFRESH_TTL_DAYS * 86_400_000),
    });
    return { access_token: access, token_type: 'bearer', expires_in: ACCESS_TTL_SEC, refresh_token: refresh, scope: scopes.join(' ') };
  }

  private async liveCode(client: OAuthClientInformationFull, code: string) {
    const row = await this.db.query.mcpAuthCodes.findFirst({ where: eq(mcpAuthCodes.codeHash, hashSecret(code)) });
    if (!row || row.clientId !== client.client_id || row.usedAt || row.expiresAt <= this.clock.now()) {
      throw new InvalidGrantError('Authorization code is invalid or expired');
    }
    return row;
  }

  // ---------- The sign-in page (phone -> OTP -> redirect back to the client) ----------

  /** POST /oauth/login/otp and /oauth/login/verify, plus "Cancel". Mounted next to the SDK's auth router. */
  loginRouter(): Router {
    const r = express.Router();
    r.use('/oauth/login', express.urlencoded({ extended: false, limit: '10kb' }));

    r.post('/oauth/login/otp', async (req: Request, res: Response) => {
      const ticket = await this.readTicket(req.body?.ticket);
      if (!ticket) return res.status(400).type('html').send(page.error('This sign-in link has expired. Start again from your app.'));
      const client = await this.clientsStore.getClient(ticket.cid);
      const phone = String(req.body?.phone ?? '').replace(/\D/g, '').slice(-10);
      if (!/^[6-9]\d{9}$/.test(phone)) return res.type('html').send(page.phone(clientName(client), req.body.ticket, 'Enter a 10-digit mobile number.'));
      try {
        await this.auth.requestOtp(phone);
      } catch (e) {
        return res.type('html').send(page.phone(clientName(client), req.body.ticket, errorText(e)));
      }
      res.type('html').send(page.code(clientName(client), req.body.ticket, phone));
    });

    r.post('/oauth/login/verify', async (req: Request, res: Response) => {
      const raw = req.body?.ticket;
      const ticket = await this.readTicket(raw);
      if (!ticket) return res.status(400).type('html').send(page.error('This sign-in link has expired. Start again from your app.'));
      const client = await this.clientsStore.getClient(ticket.cid);
      if (!client || !client.redirect_uris.map(String).includes(ticket.redirectUri)) return res.status(400).type('html').send(page.error('Unknown app.'));
      const back = new URL(ticket.redirectUri);
      if (ticket.state) back.searchParams.set('state', ticket.state);
      if (req.body?.cancel) {
        back.searchParams.set('error', 'access_denied');
        return res.redirect(302, back.href);
      }
      const phone = String(req.body?.phone ?? '');
      let userId: string;
      try {
        userId = (await this.auth.verifyOtp(phone, String(req.body?.code ?? '').trim())).user.id;
      } catch (e) {
        return res.type('html').send(page.code(clientName(client), raw, phone, errorText(e)));
      }
      const code = randomBytes(32).toString('base64url');
      await this.db.insert(mcpAuthCodes).values({
        codeHash: hashSecret(code), clientId: client.client_id, userId, codeChallenge: ticket.challenge, redirectUri: ticket.redirectUri,
        scopes: ticket.scopes, resource: ticket.resource ?? null, expiresAt: addMin(this.clock.now(), CODE_TTL_MIN),
      });
      back.searchParams.set('code', code);
      res.redirect(302, back.href);
    });
    return r;
  }

  private async readTicket(raw: unknown): Promise<Ticket | null> {
    if (typeof raw !== 'string') return null;
    try { return (await this.jwt.verifyAsync<{ t: Ticket }>(raw, { audience: LOGIN_AUDIENCE })).t; } catch { return null; }
  }
}

const clientName = (c?: OAuthClientInformationFull) => c?.client_name || 'An app';
const errorText = (e: unknown) => (e as any)?.response?.message ?? (e as Error)?.message ?? 'Something went wrong';
const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));

const shell = (body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sign in to Swiggy Huddle</title><style>
body{font:16px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f6f4f1;color:#1c1c1c;display:grid;place-items:center;min-height:100vh;margin:0}
main{box-sizing:border-box;background:#fff;border-radius:16px;box-shadow:0 6px 24px rgba(0,0,0,.08);padding:28px;width:min(380px,92vw)}
h1{font-size:20px;margin:0 0 4px}p{color:#555;margin:6px 0 16px}.brand{color:#e64a00;font-weight:700}
label{display:block;font-size:14px;margin:12px 0 6px}input{width:100%;box-sizing:border-box;font-size:18px;padding:12px;border:1px solid #ccc;border-radius:10px}
button{width:100%;margin-top:16px;padding:12px;font-size:16px;font-weight:600;border:0;border-radius:10px;background:#ff5200;color:#fff;cursor:pointer}
button.ghost{background:none;color:#555;margin-top:8px}.err{color:#b3261e;font-size:14px}.small{font-size:13px;color:#777}
</style></head><body><main>${body}</main></body></html>`;

const page = {
  phone: (app: string, ticket: string, err?: string) => shell(`
<h1><span class="brand">Swiggy Huddle</span></h1><p><b>${esc(app)}</b> wants to use Huddle for you: see runs and menus, prepare orders you confirm, and the reports your role allows.</p>
<form method="post" action="/oauth/login/otp"><input type="hidden" name="ticket" value="${esc(ticket)}">
<label for="phone">Mobile number</label><input id="phone" name="phone" inputmode="numeric" autocomplete="tel" maxlength="13" required autofocus>
${err ? `<p class="err">${esc(err)}</p>` : ''}<button>Send code</button></form>
<p class="small">Payments always happen in the Swiggy app. You can sign out of ${esc(app)} at any time.</p>`),
  code: (app: string, ticket: string, phone: string, err?: string) => shell(`
<h1>Enter the code</h1><p>We sent a 6-digit code to ${esc(phone)}.${devOtp() ? ' <b>Development: the code is ' + devOtp() + '.</b>' : ''}</p>
<form method="post" action="/oauth/login/verify"><input type="hidden" name="ticket" value="${esc(ticket)}"><input type="hidden" name="phone" value="${esc(phone)}">
<label for="code">Code</label><input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" required autofocus>
${err ? `<p class="err">${esc(err)}</p>` : ''}<button>Allow ${esc(app)}</button><button class="ghost" name="cancel" value="1" formnovalidate>Cancel</button></form>`),
  error: (msg: string) => shell(`<h1>Sign-in stopped</h1><p class="err">${esc(msg)}</p>`),
};
