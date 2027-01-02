// ─── MCP OAuth 2.1 Authorization Provider + Bearer Auth ───────────────────────
//
// Implements the MCP Authorization specification (RFC 9728 Protected Resource Metadata,
// RFC 8414 Authorization Server Metadata, RFC 7591 Dynamic Client Registration, OAuth 2.1
// Authorization Code + PKCE S256 [mandatory for public clients, supported for confidential
// clients], RFC 8707 resource binding, rotating refresh tokens, RFC 7009 revocation) plus
// an optional static Bearer token for CLI/scripts.
//
// Security invariants:
// - All access tokens, refresh tokens, auth codes, and dynamic client secrets are stored
//   only as SHA-256 hashes (never plaintext on disk).
// - /oauth/authorize requires the owner passphrase (timing-safe HMAC comparison), a
//   SameSite=Lax HttpOnly CSRF cookie, and strict failed-attempt rate limiting.
// - Unvalidated redirect_uris are never redirected to (400 directly).

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { err, ok, type Result } from './vault.ts';

export const SUPPORTED_SCOPES = ['notes:read', 'notes:write'] as const;
export type Scope = (typeof SUPPORTED_SCOPES)[number];

const ACCESS_TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour
const REFRESH_TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000; // 90 days
const AUTH_CODE_TTL_MS = 2 * 60 * 1000; // 2 minutes
const UNAPPROVED_CLIENT_TTL_MS = 60 * 60 * 1000; // 1 hour
const MAX_DYNAMIC_CLIENTS = 32;
const MAX_ACTIVE_TOKENS = 64;
const MAX_LIMITER_KEYS = 2048;

const AUTH_FAIL_WINDOW_MS = 15 * 60 * 1000;
const AUTH_FAIL_LIMIT = 5;
const DCR_WINDOW_MS = 15 * 60 * 1000;
const DCR_LIMIT = 20;

export type OAuthConfig = Readonly<{
  /** Canonical public origin, e.g. https://notes-mcp.peterstorm.io (no trailing slash). */
  issuer: string;
  /** Directory for persisted OAuth state (hashed tokens + registered clients). */
  stateDir: string;
  /** Owner passphrase required to approve OAuth consent in the browser. */
  ownerPassword: string;
  /** Optional static Bearer token (e.g. for curl / Gemini CLI / direct integrations). */
  staticToken?: string;
  /** Optional pre-registered static confidential client (e.g. for Gemini Enterprise console). */
  staticClient?: Readonly<{
    clientId: string;
    clientSecret: string;
    redirectUris: readonly string[];
    clientName?: string;
  }>;
  /** Clock hook for deterministic tests. */
  now?: () => number;
}>;

type ClientBase = Readonly<{
  clientId: string;
  clientName: string;
  redirectUris: readonly string[];
  createdAt: number;
  lastUsedAt: number;
  approved: boolean;
}>;

export type RegisteredClient =
  | (ClientBase & Readonly<{ tokenEndpointAuthMethod: 'none' }>)
  | (ClientBase &
      Readonly<{
        tokenEndpointAuthMethod: 'client_secret_post' | 'client_secret_basic';
        clientSecretHash: string;
      }>);

type StoredToken = Readonly<{
  tokenHash: string;
  clientId: string;
  scopes: readonly Scope[];
  resource: string;
  expiresAt: number;
}>;

type PersistedOAuthState = Readonly<{
  version: 1;
  clients: readonly RegisteredClient[];
  accessTokens: readonly StoredToken[];
  refreshTokens: readonly StoredToken[];
}>;

type PkceChallenge = Readonly<{ method: 'S256'; challenge: string }>;

type PendingAuthCode = Readonly<{
  codeHash: string;
  clientId: string;
  redirectUri: string;
  pkce: PkceChallenge | null;
  scopes: readonly Scope[];
  resource: string;
  expiresAt: number;
}>;

export type BearerAuthResult =
  | Readonly<{ ok: true; clientId: string; scopes: readonly Scope[]; method: 'oauth' | 'static' }>
  | Readonly<{ ok: false; reason: 'missing' | 'invalid' }>;

export const sha256Hex = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

export const sha256Base64Url = (value: string): string =>
  createHash('sha256').update(value, 'utf8').digest('base64url');

const randomToken = (bytes = 32): string => randomBytes(bytes).toString('base64url');

/** Constant-time equality over fixed-length HMAC digests so input lengths never leak. */
const timingSafeStringEqual = (a: string, b: string): boolean => {
  const key = 'notes-mcp-compare-v1';
  const da = createHmac('sha256', key).update(a, 'utf8').digest();
  const db = createHmac('sha256', key).update(b, 'utf8').digest();
  return timingSafeEqual(da, db);
};

export const escapeHtml = (raw: string): string =>
  raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isStringArray = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((item): item is string => typeof item === 'string');

const isScope = (value: unknown): value is Scope => value === 'notes:read' || value === 'notes:write';

/** Validate a redirect URI per OAuth 2.1: HTTPS or loopback HTTP, no fragments or credentials. */
export const isAllowedRedirectUri = (raw: string): boolean => {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 512) return false;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    // unread-failure: malformed URL is rejected as an invalid redirect URI
    return false;
  }
  if (parsed.hash !== '' || parsed.username !== '' || parsed.password !== '') return false;
  if (parsed.protocol === 'https:') return true;
  if (parsed.protocol === 'http:') {
    return parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]';
  }
  return false;
};

/**
 * Parse requested OAuth scopes. Defaults to full read+write only when omitted or blank;
 * rejects any explicit unrecognized scope token to avoid silently widening privileges.
 */
export const parseScopes = (raw: string | null | undefined): Result<readonly Scope[], string> => {
  if (!raw || raw.trim() === '') return ok([...SUPPORTED_SCOPES]);
  const requested = raw
    .trim()
    .split(/\s+/)
    .filter((s) => s !== '');
  const valid: Scope[] = [];
  for (const token of requested) {
    if (!isScope(token)) return err(`Unsupported scope: ${token}`);
    if (!valid.includes(token)) valid.push(token);
  }
  return ok(valid);
};

const parseStoredClient = (raw: unknown): RegisteredClient | null => {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.clientId !== 'string' ||
    typeof raw.clientName !== 'string' ||
    !isStringArray(raw.redirectUris) ||
    raw.redirectUris.length === 0 ||
    !raw.redirectUris.every((u) => isAllowedRedirectUri(u)) ||
    typeof raw.createdAt !== 'number' ||
    typeof raw.lastUsedAt !== 'number' ||
    typeof raw.approved !== 'boolean'
  ) {
    return null;
  }
  const base: ClientBase = {
    clientId: raw.clientId,
    clientName: raw.clientName,
    redirectUris: [...raw.redirectUris],
    createdAt: raw.createdAt,
    lastUsedAt: raw.lastUsedAt,
    approved: raw.approved,
  };
  if (raw.tokenEndpointAuthMethod === 'none') {
    if (raw.clientSecretHash !== undefined) return null;
    return { ...base, tokenEndpointAuthMethod: 'none' };
  }
  if (raw.tokenEndpointAuthMethod === 'client_secret_post' || raw.tokenEndpointAuthMethod === 'client_secret_basic') {
    if (typeof raw.clientSecretHash !== 'string' || raw.clientSecretHash === '') return null;
    return {
      ...base,
      tokenEndpointAuthMethod: raw.tokenEndpointAuthMethod,
      clientSecretHash: raw.clientSecretHash,
    };
  }
  return null;
};

const parseStoredToken = (raw: unknown): StoredToken | null => {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.tokenHash !== 'string' ||
    typeof raw.clientId !== 'string' ||
    typeof raw.resource !== 'string' ||
    typeof raw.expiresAt !== 'number' ||
    !Array.isArray(raw.scopes) ||
    raw.scopes.length === 0 ||
    !raw.scopes.every((s): s is Scope => isScope(s))
  ) {
    return null;
  }
  return {
    tokenHash: raw.tokenHash,
    clientId: raw.clientId,
    scopes: [...raw.scopes],
    resource: raw.resource,
    expiresAt: raw.expiresAt,
  };
};

const parsePersistedState = (raw: unknown): PersistedOAuthState | null => {
  if (!isRecord(raw) || raw.version !== 1) return null;
  if (!Array.isArray(raw.clients) || !Array.isArray(raw.accessTokens) || !Array.isArray(raw.refreshTokens)) {
    return null;
  }
  const clients: RegisteredClient[] = [];
  for (const item of raw.clients) {
    const parsed = parseStoredClient(item);
    if (!parsed) return null;
    clients.push(parsed);
  }
  const accessTokens: StoredToken[] = [];
  for (const item of raw.accessTokens) {
    const parsed = parseStoredToken(item);
    if (!parsed) return null;
    accessTokens.push(parsed);
  }
  const refreshTokens: StoredToken[] = [];
  for (const item of raw.refreshTokens) {
    const parsed = parseStoredToken(item);
    if (!parsed) return null;
    refreshTokens.push(parsed);
  }
  return { version: 1, clients, accessTokens, refreshTokens };
};

const canonicalIssuer = (raw: string): string => raw.replace(/\/+$/, '');

export const protectedResourceMetadata = (issuerRaw: string): Record<string, unknown> => {
  const issuer = canonicalIssuer(issuerRaw);
  return {
    resource: `${issuer}/mcp`,
    authorization_servers: [issuer],
    bearer_methods_supported: ['header'],
    scopes_supported: [...SUPPORTED_SCOPES],
    resource_name: "Peter's Obsidian Notes",
  };
};

export const authorizationServerMetadata = (issuerRaw: string): Record<string, unknown> => {
  const issuer = canonicalIssuer(issuerRaw);
  return {
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    registration_endpoint: `${issuer}/oauth/register`,
    revocation_endpoint: `${issuer}/oauth/revoke`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    code_challenge_methods_supported: ['S256'],
    scopes_supported: [...SUPPORTED_SCOPES],
  };
};

export const wwwAuthenticateHeader = (issuerRaw: string, error?: 'invalid_token'): string => {
  const issuer = canonicalIssuer(issuerRaw);
  const base = `Bearer resource_metadata="${issuer}/.well-known/oauth-protected-resource"`;
  return error ? `${base}, error="${error}"` : base;
};

/** Bounded sliding-window rate limiter with sweepable expiry so long-running daemons never leak memory. */
class SlidingLimiter {
  private readonly hits = new Map<string, number[]>();

  isLimited(key: string, now: number, windowMs: number, limit: number): boolean {
    const recent = (this.hits.get(key) ?? []).filter((ts) => now - ts < windowMs);
    if (recent.length === 0) this.hits.delete(key);
    else this.hits.set(key, recent);
    return recent.length >= limit;
  }

  record(key: string, now: number, windowMs: number): void {
    if (this.hits.size >= MAX_LIMITER_KEYS) this.prune(now, windowMs);
    if (this.hits.size >= MAX_LIMITER_KEYS && !this.hits.has(key)) {
      const oldestKey = this.hits.keys().next().value;
      if (oldestKey !== undefined) this.hits.delete(oldestKey);
    }
    const recent = (this.hits.get(key) ?? []).filter((ts) => now - ts < windowMs);
    recent.push(now);
    this.hits.set(key, recent);
  }

  prune(now: number, windowMs: number): void {
    for (const [key, timestamps] of this.hits) {
      const recent = timestamps.filter((ts) => now - ts < windowMs);
      if (recent.length === 0) this.hits.delete(key);
      else this.hits.set(key, recent);
    }
  }
}

export type OAuthProvider = Readonly<{
  issuer: string;
  resource: string;
  verifyBearer: (authHeader: string | null) => BearerAuthResult;
  handleProtectedResourceMetadata: () => Response;
  handleAuthorizationServerMetadata: () => Response;
  handleRegister: (req: Request, clientIp: string) => Promise<Response>;
  handleAuthorizeGet: (req: Request) => Response;
  handleAuthorizePost: (req: Request, clientIp: string) => Promise<Response>;
  handleToken: (req: Request) => Promise<Response>;
  handleRevoke: (req: Request) => Promise<Response>;
}>;

const jsonResponse = (body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      Pragma: 'no-cache',
      ...extraHeaders,
    },
  });

const htmlResponse = (html: string, status = 200, extraHeaders: Record<string, string> = {}): Response =>
  new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
      ...extraHeaders,
    },
  });

const parseCookie = (header: string | null, name: string): string | null => {
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
};

type ValidatedAuthRequest = Readonly<{
  client: RegisteredClient;
  redirectUri: string;
  scopes: readonly Scope[];
  state: string;
  pkce: PkceChallenge | null;
  resource: string;
}>;

const renderConsentPage = (req: ValidatedAuthRequest, csrfToken: string, errorMessage?: string): string => {
  const errHtml = errorMessage ? `<p class="error" role="alert">${escapeHtml(errorMessage)}</p>` : '';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Authorize Notes MCP</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; background: #0f1115; color: #e6e8ec; display: grid; place-items: center; min-height: 100vh; margin: 0; padding: 1rem; }
  main { background: #181c23; border: 1px solid #2b3240; border-radius: 12px; max-width: 460px; width: 100%; padding: 1.5rem; box-sizing: border-box; }
  h1 { font-size: 1.2rem; margin: 0 0 0.75rem; }
  dl { background: #11141a; border: 1px solid #252b37; border-radius: 8px; padding: 0.75rem 1rem; font-size: 0.9rem; word-break: break-all; }
  dt { color: #9aa3b2; font-size: 0.78rem; margin-top: 0.5rem; }
  dt:first-child { margin-top: 0; }
  dd { margin: 0.15rem 0 0; font-family: ui-monospace, monospace; }
  label { display: block; margin: 1rem 0 0.35rem; font-size: 0.9rem; }
  input[type=password] { width: 100%; box-sizing: border-box; padding: 0.6rem 0.75rem; border-radius: 8px; border: 1px solid #384152; background: #0f1115; color: #e6e8ec; font-size: 1rem; }
  .actions { display: flex; flex-direction: row-reverse; gap: 0.75rem; margin-top: 1.25rem; }
  button { flex: 1; padding: 0.65rem 1rem; border-radius: 8px; border: 0; font-size: 0.95rem; font-weight: 600; cursor: pointer; }
  button[value=approve] { background: #3b82f6; color: white; }
  button[value=deny] { background: #2b3240; color: #d1d5db; }
  .error { background: #3b1820; border: 1px solid #7f1d1d; color: #fecaca; padding: 0.6rem 0.75rem; border-radius: 8px; font-size: 0.9rem; }
</style>
</head>
<body>
<main>
  <h1>Authorize Obsidian Notes MCP</h1>
  <p>An application is requesting access to your Obsidian vault.</p>
  ${errHtml}
  <dl>
    <dt>Client</dt><dd>${escapeHtml(req.client.clientName)} (${escapeHtml(req.client.clientId)})</dd>
    <dt>Redirect URI</dt><dd>${escapeHtml(req.redirectUri)}</dd>
    <dt>Scopes</dt><dd>${escapeHtml(req.scopes.join(' '))}</dd>
  </dl>
  <form method="POST" action="/oauth/authorize">
    <input type="hidden" name="csrf_token" value="${escapeHtml(csrfToken)}">
    <input type="hidden" name="client_id" value="${escapeHtml(req.client.clientId)}">
    <input type="hidden" name="redirect_uri" value="${escapeHtml(req.redirectUri)}">
    <input type="hidden" name="response_type" value="code">
    <input type="hidden" name="scope" value="${escapeHtml(req.scopes.join(' '))}">
    <input type="hidden" name="state" value="${escapeHtml(req.state)}">
    <input type="hidden" name="code_challenge" value="${escapeHtml(req.pkce?.challenge ?? '')}">
    <input type="hidden" name="code_challenge_method" value="${escapeHtml(req.pkce?.method ?? '')}">
    <input type="hidden" name="resource" value="${escapeHtml(req.resource)}">
    <label for="password">Owner passphrase</label>
    <input id="password" name="password" type="password" autocomplete="current-password" autofocus>
    <div class="actions">
      <button type="submit" name="action" value="approve">Approve</button>
      <button type="submit" name="action" value="deny">Deny</button>
    </div>
  </form>
</main>
</body>
</html>`;
};

const pruneTokenMap = (tokens: Map<string, StoredToken>, t: number): void => {
  for (const [k, v] of tokens) if (v.expiresAt <= t) tokens.delete(k);
  while (tokens.size > MAX_ACTIVE_TOKENS) {
    const oldest = [...tokens.values()].sort((a, b) => a.expiresAt - b.expiresAt)[0];
    if (!oldest) break;
    tokens.delete(oldest.tokenHash);
  }
};

export const createOAuthProvider = (config: OAuthConfig): OAuthProvider => {
  const issuer = canonicalIssuer(config.issuer);
  if (!isAllowedRedirectUri(issuer)) {
    throw new Error(`Invalid OAuth issuer URL: ${JSON.stringify(config.issuer)}`);
  }
  if (config.ownerPassword.length < 12) {
    throw new Error('ownerPassword must be at least 12 characters');
  }
  if (config.staticClient) {
    if (
      config.staticClient.redirectUris.length === 0 ||
      !config.staticClient.redirectUris.every((u) => isAllowedRedirectUri(u))
    ) {
      throw new Error('staticClient.redirectUris must contain only valid HTTPS or loopback HTTP URIs');
    }
  }

  const resource = `${issuer}/mcp`;
  const now = config.now ?? (() => Date.now());
  const statePath = join(config.stateDir, 'oauth-state.json');
  const staticTokenHash = config.staticToken ? sha256Hex(config.staticToken) : null;
  const isHttps = issuer.startsWith('https://');

  const clients = new Map<string, RegisteredClient>();
  const accessTokens = new Map<string, StoredToken>();
  const refreshTokens = new Map<string, StoredToken>();
  const pendingCodes = new Map<string, PendingAuthCode>();

  const authFailLimiter = new SlidingLimiter();
  const dcrLimiter = new SlidingLimiter();

  const staticClientRecord: RegisteredClient | null = config.staticClient
    ? {
        clientId: config.staticClient.clientId,
        clientName: config.staticClient.clientName ?? 'Pre-registered OAuth Client',
        redirectUris: [...config.staticClient.redirectUris],
        tokenEndpointAuthMethod: 'client_secret_post',
        clientSecretHash: sha256Hex(config.staticClient.clientSecret),
        createdAt: 0,
        lastUsedAt: 0,
        approved: true,
      }
    : null;

  const loadState = (): void => {
    if (!existsSync(statePath)) return;
    const raw: unknown = JSON.parse(readFileSync(statePath, 'utf8'));
    const parsed = parsePersistedState(raw);
    if (!parsed) {
      throw new Error(`${statePath} has invalid OAuth state format`);
    }
    const t = now();
    for (const c of parsed.clients) clients.set(c.clientId, c);
    for (const tok of parsed.accessTokens) {
      if (tok.expiresAt > t) accessTokens.set(tok.tokenHash, tok);
    }
    for (const tok of parsed.refreshTokens) {
      if (tok.expiresAt > t) refreshTokens.set(tok.tokenHash, tok);
    }
  };

  const prune = (t: number): void => {
    for (const [k, v] of pendingCodes) if (v.expiresAt <= t) pendingCodes.delete(k);
    pruneTokenMap(accessTokens, t);
    pruneTokenMap(refreshTokens, t);
    for (const [k, c] of clients) {
      if (!c.approved && t - c.createdAt > UNAPPROVED_CLIENT_TTL_MS) clients.delete(k);
    }
    authFailLimiter.prune(t, AUTH_FAIL_WINDOW_MS);
    dcrLimiter.prune(t, DCR_WINDOW_MS);
  };

  const saveState = (): void => {
    prune(now());
    mkdirSync(config.stateDir, { recursive: true, mode: 0o700 });
    const snapshot: PersistedOAuthState = {
      version: 1,
      clients: [...clients.values()],
      accessTokens: [...accessTokens.values()],
      refreshTokens: [...refreshTokens.values()],
    };
    const tmp = `${statePath}.${randomBytes(4).toString('hex')}.tmp`;
    writeFileSync(tmp, JSON.stringify(snapshot, null, 2), { mode: 0o600 });
    renameSync(tmp, statePath);
  };

  loadState();

  const findClient = (clientId: string): RegisteredClient | null => {
    if (staticClientRecord && staticClientRecord.clientId === clientId) return staticClientRecord;
    return clients.get(clientId) ?? null;
  };

  const isValidResource = (raw: string | null): boolean => {
    if (!raw || raw.trim() === '') return true;
    const normalized = raw.trim().replace(/\/+$/, '');
    return normalized === resource || normalized === issuer;
  };

  const validateAuthorizeParams = (
    params: URLSearchParams,
  ): Result<ValidatedAuthRequest, Readonly<{ status: number; message: string }>> => {
    const responseType = params.get('response_type');
    const clientId = params.get('client_id') ?? '';
    const redirectUri = params.get('redirect_uri') ?? '';
    const state = params.get('state') ?? '';
    const codeChallenge = params.get('code_challenge') ?? '';
    const codeChallengeMethod = params.get('code_challenge_method') ?? '';
    const requestedResource = params.get('resource');

    const client = findClient(clientId);
    if (!client) return err({ status: 400, message: 'Unknown OAuth client_id' });
    if (!client.redirectUris.includes(redirectUri)) {
      return err({ status: 400, message: 'redirect_uri does not match registered URIs for this client' });
    }
    if (responseType !== 'code') {
      return err({ status: 400, message: 'Only response_type=code is supported' });
    }
    if (!isValidResource(requestedResource)) {
      return err({ status: 400, message: 'Invalid resource indicator' });
    }

    const scopeRes = parseScopes(params.get('scope'));
    if (!scopeRes.ok) {
      return err({ status: 400, message: scopeRes.error });
    }

    let pkce: PkceChallenge | null = null;
    if (client.tokenEndpointAuthMethod === 'none' && codeChallenge === '') {
      return err({ status: 400, message: 'PKCE code_challenge is required' });
    }
    if (codeChallenge !== '') {
      if (codeChallengeMethod !== 'S256') {
        return err({ status: 400, message: 'Only PKCE code_challenge_method=S256 is supported' });
      }
      if (codeChallenge.length < 43 || codeChallenge.length > 128) {
        return err({ status: 400, message: 'Invalid PKCE code_challenge format' });
      }
      pkce = { method: 'S256', challenge: codeChallenge };
    }

    return ok({
      client,
      redirectUri,
      scopes: scopeRes.value,
      state,
      pkce,
      resource: requestedResource?.trim().replace(/\/+$/, '') || resource,
    });
  };

  const makeCsrfCookie = (token: string, maxAgeSec: number): string =>
    `notes_mcp_csrf=${token}; Path=/oauth/authorize; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${isHttps ? '; Secure' : ''}`;

  const renderConsentResponse = (
    checked: ValidatedAuthRequest,
    status: number,
    errorMessage?: string,
  ): Response => {
    const csrfToken = randomToken(24);
    return htmlResponse(renderConsentPage(checked, csrfToken, errorMessage), status, {
      'Set-Cookie': makeCsrfCookie(csrfToken, 600),
    });
  };

  const issueTokenPair = (
    client: RegisteredClient,
    scopes: readonly Scope[],
    boundResource: string,
    t: number,
  ): Response => {
    const accessToken = randomToken(32);
    const refreshToken = randomToken(32);
    const accessHash = sha256Hex(accessToken);
    const refreshHash = sha256Hex(refreshToken);
    accessTokens.set(accessHash, {
      tokenHash: accessHash,
      clientId: client.clientId,
      scopes,
      resource: boundResource,
      expiresAt: t + ACCESS_TOKEN_TTL_MS,
    });
    refreshTokens.set(refreshHash, {
      tokenHash: refreshHash,
      clientId: client.clientId,
      scopes,
      resource: boundResource,
      expiresAt: t + REFRESH_TOKEN_TTL_MS,
    });
    if (clients.has(client.clientId)) {
      clients.set(client.clientId, { ...client, lastUsedAt: t });
    }
    saveState();

    return jsonResponse({
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: Math.floor(ACCESS_TOKEN_TTL_MS / 1000),
      refresh_token: refreshToken,
      scope: scopes.join(' '),
    });
  };

  const handleRegister = async (req: Request, clientIp: string): Promise<Response> => {
    const t = now();
    if (dcrLimiter.isLimited(clientIp, t, DCR_WINDOW_MS, DCR_LIMIT)) {
      return jsonResponse({ error: 'too_many_requests', error_description: 'Client registration rate limit exceeded' }, 429);
    }
    dcrLimiter.record(clientIp, t, DCR_WINDOW_MS);

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return jsonResponse({ error: 'invalid_client_metadata', error_description: 'Malformed JSON body' }, 400);
    }
    if (!isRecord(body)) {
      return jsonResponse({ error: 'invalid_client_metadata', error_description: 'Body must be a JSON object' }, 400);
    }

    const rawUris = body.redirect_uris;
    if (!isStringArray(rawUris) || rawUris.length === 0 || rawUris.length > 10) {
      return jsonResponse(
        { error: 'invalid_redirect_uri', error_description: 'redirect_uris must be an array of 1 to 10 valid URIs' },
        400,
      );
    }
    const redirectUris: string[] = [];
    for (const u of rawUris) {
      if (!isAllowedRedirectUri(u)) {
        return jsonResponse(
          { error: 'invalid_redirect_uri', error_description: 'All redirect_uris must be HTTPS (or loopback HTTP) without fragments' },
          400,
        );
      }
      redirectUris.push(u);
    }

    const rawAuthMethod = body.token_endpoint_auth_method;
    const rawName = typeof body.client_name === 'string' ? body.client_name.trim().slice(0, 120) : '';
    const clientName = rawName || 'MCP Client';

    let client: RegisteredClient;
    let issuedSecret: string | undefined;
    const clientId = `mcpc_${randomBytes(16).toString('hex')}`;
    const base: ClientBase = {
      clientId,
      clientName,
      redirectUris,
      createdAt: t,
      lastUsedAt: t,
      approved: false,
    };

    if (rawAuthMethod === 'none') {
      client = { ...base, tokenEndpointAuthMethod: 'none' };
    } else if (
      rawAuthMethod === undefined ||
      rawAuthMethod === 'client_secret_basic' ||
      rawAuthMethod === 'client_secret_post'
    ) {
      const authMethod = rawAuthMethod ?? 'client_secret_basic';
      issuedSecret = `mcps_${randomToken(32)}`;
      client = { ...base, tokenEndpointAuthMethod: authMethod, clientSecretHash: sha256Hex(issuedSecret) };
    } else {
      return jsonResponse(
        { error: 'invalid_client_metadata', error_description: 'Unsupported token_endpoint_auth_method' },
        400,
      );
    }

    prune(t);
    while (clients.size >= MAX_DYNAMIC_CLIENTS) {
      const victim = [...clients.values()].sort((a, b) => {
        if (a.approved !== b.approved) return a.approved ? 1 : -1;
        return a.lastUsedAt - b.lastUsedAt;
      })[0];
      if (!victim) break;
      clients.delete(victim.clientId);
    }

    clients.set(clientId, client);
    saveState();

    const responseBody: Record<string, unknown> = {
      client_id: clientId,
      client_name: clientName,
      redirect_uris: redirectUris,
      token_endpoint_auth_method: client.tokenEndpointAuthMethod,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      client_id_issued_at: Math.floor(t / 1000),
    };
    if (issuedSecret) {
      responseBody.client_secret = issuedSecret;
      responseBody.client_secret_expires_at = 0;
    }
    return jsonResponse(responseBody, 201);
  };

  const handleAuthorizeGet = (req: Request): Response => {
    const url = new URL(req.url);
    const checked = validateAuthorizeParams(url.searchParams);
    if (!checked.ok) {
      return htmlResponse(
        `<!doctype html><html><body><h1>Invalid Authorization Request</h1><p>${escapeHtml(checked.error.message)}</p></body></html>`,
        checked.error.status,
      );
    }
    return renderConsentResponse(checked.value, 200);
  };

  const handleAuthorizePost = async (req: Request, clientIp: string): Promise<Response> => {
    const formText = await req.text();
    const params = new URLSearchParams(formText);
    const checkedRes = validateAuthorizeParams(params);
    if (!checkedRes.ok) {
      return htmlResponse(
        `<!doctype html><html><body><h1>Invalid Authorization Request</h1><p>${escapeHtml(checkedRes.error.message)}</p></body></html>`,
        checkedRes.error.status,
      );
    }
    const checked = checkedRes.value;

    const cookieCsrf = parseCookie(req.headers.get('cookie'), 'notes_mcp_csrf');
    const formCsrf = params.get('csrf_token') ?? '';
    if (!cookieCsrf || !formCsrf || !timingSafeStringEqual(cookieCsrf, formCsrf)) {
      return htmlResponse(
        '<!doctype html><html><body><h1>Session Expired</h1><p>CSRF token mismatch. Please restart the connection flow.</p></body></html>',
        403,
      );
    }

    if (params.get('action') === 'deny') {
      const dest = new URL(checked.redirectUri);
      dest.searchParams.set('error', 'access_denied');
      if (checked.state) dest.searchParams.set('state', checked.state);
      return new Response(null, {
        status: 302,
        headers: { Location: dest.toString(), 'Set-Cookie': makeCsrfCookie('', 0) },
      });
    }

    const t = now();
    if (
      authFailLimiter.isLimited('global', t, AUTH_FAIL_WINDOW_MS, AUTH_FAIL_LIMIT) ||
      authFailLimiter.isLimited(clientIp, t, AUTH_FAIL_WINDOW_MS, AUTH_FAIL_LIMIT)
    ) {
      return htmlResponse(
        '<!doctype html><html><body><h1>Too Many Attempts</h1><p>Authorization temporarily locked due to repeated failed attempts. Try again in 15 minutes.</p></body></html>',
        429,
      );
    }

    const submittedPassword = params.get('password') ?? '';
    if (submittedPassword === '' || !timingSafeStringEqual(submittedPassword, config.ownerPassword)) {
      authFailLimiter.record('global', t, AUTH_FAIL_WINDOW_MS);
      authFailLimiter.record(clientIp, t, AUTH_FAIL_WINDOW_MS);
      return renderConsentResponse(checked, 401, 'Invalid passphrase.');
    }

    const existingDynamic = clients.get(checked.client.clientId);
    if (existingDynamic) {
      clients.set(checked.client.clientId, { ...existingDynamic, approved: true, lastUsedAt: t });
      saveState();
    }

    const code = randomToken(32);
    const codeHash = sha256Hex(code);
    pendingCodes.set(codeHash, {
      codeHash,
      clientId: checked.client.clientId,
      redirectUri: checked.redirectUri,
      pkce: checked.pkce,
      scopes: checked.scopes,
      resource: checked.resource,
      expiresAt: t + AUTH_CODE_TTL_MS,
    });

    const dest = new URL(checked.redirectUri);
    dest.searchParams.set('code', code);
    if (checked.state) dest.searchParams.set('state', checked.state);
    return new Response(null, {
      status: 302,
      headers: {
        Location: dest.toString(),
        'Cache-Control': 'no-store',
        'Set-Cookie': makeCsrfCookie('', 0),
      },
    });
  };

  const extractClientCredentials = (
    req: Request,
    params: URLSearchParams,
  ): { clientId: string; clientSecret: string | null } => {
    const auth = req.headers.get('authorization');
    if (auth && auth.toLowerCase().startsWith('basic ')) {
      const decoded = Buffer.from(auth.slice(6).trim(), 'base64').toString('utf8');
      const idx = decoded.indexOf(':');
      if (idx !== -1) {
        try {
          return {
            clientId: decodeURIComponent(decoded.slice(0, idx)),
            clientSecret: decodeURIComponent(decoded.slice(idx + 1)),
          };
        } catch {
          // unread-failure: malformed percent-encoding in Basic header fails client auth below
          return { clientId: '', clientSecret: null };
        }
      }
    }
    return {
      clientId: params.get('client_id') ?? '',
      clientSecret: params.get('client_secret'),
    };
  };

  const authenticateClient = (client: RegisteredClient, clientSecret: string | null): boolean => {
    if (client.tokenEndpointAuthMethod === 'none') return true;
    if (!clientSecret) return false;
    return timingSafeStringEqual(sha256Hex(clientSecret), client.clientSecretHash);
  };

  const parseTokenParams = async (req: Request): Promise<URLSearchParams | null> => {
    const ct = (req.headers.get('content-type') ?? '').toLowerCase();
    const raw = await req.text();
    if (ct.includes('application/json')) {
      try {
        const obj: unknown = JSON.parse(raw);
        if (!isRecord(obj)) return null;
        const p = new URLSearchParams();
        for (const [k, v] of Object.entries(obj)) {
          if (typeof v === 'string') p.set(k, v);
        }
        return p;
      } catch {
        // unread-failure: malformed JSON token body maps to invalid_request
        return null;
      }
    }
    return new URLSearchParams(raw);
  };

  const handleToken = async (req: Request): Promise<Response> => {
    const params = await parseTokenParams(req);
    if (!params) {
      return jsonResponse({ error: 'invalid_request', error_description: 'Malformed request body' }, 400);
    }

    const grantType = params.get('grant_type');
    const { clientId, clientSecret } = extractClientCredentials(req, params);
    const client = findClient(clientId);
    if (!client || !authenticateClient(client, clientSecret)) {
      return jsonResponse({ error: 'invalid_client', error_description: 'Client authentication failed' }, 401);
    }

    const t = now();
    prune(t);

    if (grantType === 'authorization_code') {
      const code = params.get('code') ?? '';
      const redirectUri = params.get('redirect_uri') ?? '';
      const codeVerifier = params.get('code_verifier') ?? '';
      if (code === '') {
        return jsonResponse({ error: 'invalid_request', error_description: 'Missing authorization code' }, 400);
      }
      const codeHash = sha256Hex(code);
      const pending = pendingCodes.get(codeHash);
      pendingCodes.delete(codeHash);
      if (!pending || pending.expiresAt <= t) {
        return jsonResponse({ error: 'invalid_grant', error_description: 'Authorization code is invalid or expired' }, 400);
      }
      if (pending.clientId !== client.clientId || pending.redirectUri !== redirectUri) {
        return jsonResponse({ error: 'invalid_grant', error_description: 'Authorization code binding mismatch' }, 400);
      }
      const reqResource = params.get('resource')?.trim().replace(/\/+$/, '');
      if (reqResource && reqResource !== pending.resource) {
        return jsonResponse({ error: 'invalid_grant', error_description: 'Resource mismatch' }, 400);
      }
      if (pending.pkce !== null) {
        if (codeVerifier.length < 43 || codeVerifier.length > 128) {
          return jsonResponse({ error: 'invalid_grant', error_description: 'Invalid PKCE code_verifier' }, 400);
        }
        const computed = sha256Base64Url(codeVerifier);
        if (!timingSafeStringEqual(computed, pending.pkce.challenge)) {
          return jsonResponse({ error: 'invalid_grant', error_description: 'PKCE verification failed' }, 400);
        }
      }

      return issueTokenPair(client, pending.scopes, pending.resource, t);
    }

    if (grantType === 'refresh_token') {
      const refreshRaw = params.get('refresh_token') ?? '';
      if (refreshRaw === '') {
        return jsonResponse({ error: 'invalid_request', error_description: 'Missing refresh_token' }, 400);
      }
      const oldHash = sha256Hex(refreshRaw);
      const stored = refreshTokens.get(oldHash);
      if (!stored || stored.expiresAt <= t || stored.clientId !== client.clientId) {
        return jsonResponse({ error: 'invalid_grant', error_description: 'Refresh token is invalid or expired' }, 400);
      }

      refreshTokens.delete(oldHash);
      return issueTokenPair(client, stored.scopes, stored.resource, t);
    }

    return jsonResponse({ error: 'unsupported_grant_type', error_description: 'Unsupported grant_type' }, 400);
  };

  const handleRevoke = async (req: Request): Promise<Response> => {
    const params = await parseTokenParams(req);
    if (!params) {
      return jsonResponse({ error: 'invalid_request', error_description: 'Malformed request body' }, 400);
    }
    const token = params.get('token')?.trim() ?? '';
    if (token === '') {
      return jsonResponse({ error: 'invalid_request', error_description: 'Missing required token parameter' }, 400);
    }
    const hash = sha256Hex(token);
    const changed = accessTokens.delete(hash) || refreshTokens.delete(hash);
    if (changed) saveState();
    return new Response(null, { status: 200, headers: { 'Cache-Control': 'no-store' } });
  };

  const verifyBearer = (authHeader: string | null): BearerAuthResult => {
    if (!authHeader) return { ok: false, reason: 'missing' };
    const match = authHeader.match(/^Bearer\s+(\S+)$/i);
    if (!match?.[1]) return { ok: false, reason: 'invalid' };
    const presentedHash = sha256Hex(match[1]);

    if (staticTokenHash && timingSafeStringEqual(presentedHash, staticTokenHash)) {
      return { ok: true, clientId: 'static-bearer', scopes: [...SUPPORTED_SCOPES], method: 'static' };
    }

    const t = now();
    const record = accessTokens.get(presentedHash);
    if (record && record.expiresAt > t && timingSafeStringEqual(presentedHash, record.tokenHash)) {
      return { ok: true, clientId: record.clientId, scopes: record.scopes, method: 'oauth' };
    }

    return { ok: false, reason: 'invalid' };
  };

  return {
    issuer,
    resource,
    verifyBearer,
    handleProtectedResourceMetadata: () => jsonResponse(protectedResourceMetadata(issuer)),
    handleAuthorizationServerMetadata: () => jsonResponse(authorizationServerMetadata(issuer)),
    handleRegister,
    handleAuthorizeGet,
    handleAuthorizePost,
    handleToken,
    handleRevoke,
  };
};
