// ─── HTTP Streamable MCP + OAuth 2.1 router ──────────────────────────────────
//
// Pure Request → Response factory so the entire server (OAuth discovery, DCR,
// consent, PKCE token exchange, Streamable HTTP MCP, origin/size guards) can be
// tested in-process without binding a TCP socket.

import { randomBytes } from 'node:crypto';
import { dispatchMcp } from './mcp.ts';
import { wwwAuthenticateHeader, type OAuthProvider } from './oauth.ts';
import type { Vault } from './vault.ts';

const MAX_OAUTH_BODY_BYTES = 64 * 1024;
const MAX_MCP_BODY_BYTES = 1024 * 1024;

const ALLOWED_BROWSER_ORIGINS = new Set([
  'https://gemini.google.com',
  'https://aistudio.google.com',
  'https://claude.ai',
  'https://chatgpt.com',
]);

export const isAllowedOrigin = (origin: string, issuerOrigin: string): boolean => {
  if (origin === issuerOrigin || ALLOWED_BROWSER_ORIGINS.has(origin)) return true;
  try {
    const parsed = new URL(origin);
    return (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]')
    );
  } catch {
    // unread-failure: malformed Origin header is treated as untrusted
    return false;
  }
};

export type AppDeps = Readonly<{
  vault: Vault;
  oauth: OAuthProvider;
  log?: (entry: Record<string, unknown>) => void;
}>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const withSecurityHeaders = (
  res: Response,
  corsOrigin: string | null,
  referrerPolicy: 'no-referrer' | 'same-origin' = 'no-referrer',
): Response => {
  const headers = new Headers(res.headers);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', referrerPolicy);
  if (corsOrigin) {
    headers.set('Access-Control-Allow-Origin', corsOrigin);
    headers.set('Vary', 'Origin');
  }
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
};

const readTextBounded = async (req: Request, maxBytes: number): Promise<string | null> => {
  const contentLength = req.headers.get('content-length');
  if (contentLength !== null) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) return null;
  }
  const buf = await req.arrayBuffer();
  if (buf.byteLength > maxBytes) return null;
  return new TextDecoder().decode(buf);
};

export const createApp = (deps: AppDeps) => {
  const issuerOrigin = new URL(deps.oauth.issuer).origin;
  const log = deps.log ?? (() => {});

  const forwardOAuthPost = async (
    req: Request,
    event: string,
    clientIp: string,
    corsOrigin: string | null,
    invoke: (cloned: Request) => Promise<Response>,
    referrerPolicy: 'no-referrer' | 'same-origin' = 'no-referrer',
  ): Promise<Response> => {
    const body = await readTextBounded(req, MAX_OAUTH_BODY_BYTES);
    if (body === null) {
      return withSecurityHeaders(new Response('Payload Too Large', { status: 413 }), corsOrigin, referrerPolicy);
    }
    const cloned = new Request(req.url, { method: 'POST', headers: req.headers, body });
    const res = await invoke(cloned);
    log({ event, status: res.status, clientIp });
    return withSecurityHeaders(res, corsOrigin, referrerPolicy);
  };

  return async (req: Request, remoteIp = '127.0.0.1'): Promise<Response> => {
    const url = new URL(req.url);
    const pathname = url.pathname;
    const method = req.method.toUpperCase();
    // Safe only under loopback-only deployment behind Cloudflare Tunnel, which overwrites CF-Connecting-IP.
    const clientIp = req.headers.get('cf-connecting-ip')?.trim() || remoteIp;
    const origin = req.headers.get('origin');
    const isAuthorizeRoute = pathname === '/oauth/authorize';
    const corsOrigin = origin && isAllowedOrigin(origin, issuerOrigin) ? origin : null;
    // Browsers send `Origin: null` on form POSTs from cross-site OAuth popups or privacy-restricted contexts;
    // /oauth/authorize enforces its own SameSite=Lax HttpOnly CSRF cookie + passphrase, while still rejecting
    // explicit third-party origins. All other routes (including /mcp) reject `Origin: null`.
    const originAllowed =
      origin === null ||
      (isAuthorizeRoute ? origin === issuerOrigin || origin === 'null' : corsOrigin !== null);

    if (!originAllowed) {
      log({ event: 'origin_rejected', origin, pathname, clientIp });
      return withSecurityHeaders(new Response('Forbidden origin', { status: 403 }), null);
    }

    try {
      if (method === 'OPTIONS') {
        return withSecurityHeaders(
          new Response(null, {
            status: 204,
            headers: {
              'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
              'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version',
              'Access-Control-Expose-Headers': 'Mcp-Session-Id, WWW-Authenticate',
              'Access-Control-Max-Age': '600',
            },
          }),
          corsOrigin,
        );
      }

      if (pathname === '/healthz' && method === 'GET') {
        return withSecurityHeaders(
          new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
          }),
          corsOrigin,
        );
      }

      if (
        method === 'GET' &&
        (pathname === '/.well-known/oauth-protected-resource' ||
          pathname === '/.well-known/oauth-protected-resource/mcp')
      ) {
        return withSecurityHeaders(deps.oauth.handleProtectedResourceMetadata(), corsOrigin);
      }

      if (
        method === 'GET' &&
        (pathname === '/.well-known/oauth-authorization-server' ||
          pathname === '/.well-known/openid-configuration')
      ) {
        return withSecurityHeaders(deps.oauth.handleAuthorizationServerMetadata(), corsOrigin);
      }

      if (pathname === '/oauth/register' && method === 'POST') {
        return await forwardOAuthPost(req, 'oauth_register', clientIp, corsOrigin, (c) =>
          deps.oauth.handleRegister(c, clientIp),
        );
      }

      if (pathname === '/oauth/authorize') {
        if (method === 'GET') {
          return withSecurityHeaders(deps.oauth.handleAuthorizeGet(req), null, 'same-origin');
        }
        if (method === 'POST') {
          return await forwardOAuthPost(
            req,
            'oauth_authorize',
            clientIp,
            null,
            (c) => deps.oauth.handleAuthorizePost(c, clientIp),
            'same-origin',
          );
        }
        return withSecurityHeaders(
          new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, POST' } }),
          null,
          'same-origin',
        );
      }

      if (pathname === '/oauth/token' && method === 'POST') {
        return await forwardOAuthPost(req, 'oauth_token', clientIp, corsOrigin, (c) => deps.oauth.handleToken(c));
      }

      if (pathname === '/oauth/revoke' && method === 'POST') {
        return await forwardOAuthPost(req, 'oauth_revoke', clientIp, corsOrigin, (c) => deps.oauth.handleRevoke(c));
      }

      if (pathname === '/mcp' || pathname === '/mcp/') {
        const auth = deps.oauth.verifyBearer(req.headers.get('authorization'));
        if (!auth.ok) {
          const challenge = wwwAuthenticateHeader(
            deps.oauth.issuer,
            auth.reason === 'invalid' ? 'invalid_token' : undefined,
          );
          log({ event: 'mcp_unauthorized', reason: auth.reason, clientIp });
          return withSecurityHeaders(
            new Response(JSON.stringify({ error: 'unauthorized' }), {
              status: 401,
              headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'WWW-Authenticate': challenge,
                'Cache-Control': 'no-store',
              },
            }),
            corsOrigin,
          );
        }

        if (method === 'DELETE') {
          return withSecurityHeaders(new Response(null, { status: 204 }), corsOrigin);
        }

        if (method !== 'POST') {
          return withSecurityHeaders(
            new Response('Method Not Allowed', { status: 405, headers: { Allow: 'POST, DELETE' } }),
            corsOrigin,
          );
        }

        const rawText = await readTextBounded(req, MAX_MCP_BODY_BYTES);
        if (rawText === null) {
          return withSecurityHeaders(new Response('Payload Too Large', { status: 413 }), corsOrigin);
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(rawText);
        } catch {
          return withSecurityHeaders(
            new Response(
              JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }),
              { status: 400, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } },
            ),
            corsOrigin,
          );
        }

        const rpcMethod = isRecord(parsed) && typeof parsed.method === 'string' ? parsed.method : undefined;
        const toolName =
          rpcMethod === 'tools/call' && isRecord(parsed) && isRecord(parsed.params) && typeof parsed.params.name === 'string'
            ? parsed.params.name
            : undefined;

        const outcome = dispatchMcp(parsed, { vault: deps.vault, scopes: auth.scopes });
        log({
          event: 'mcp_rpc',
          clientId: auth.clientId,
          authMethod: auth.method,
          rpcMethod,
          ...(toolName ? { toolName } : {}),
          clientIp,
        });

        if (outcome.kind === 'notification') {
          return withSecurityHeaders(new Response(null, { status: 202 }), corsOrigin);
        }

        const headers: Record<string, string> = {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        };
        if (outcome.initialized) {
          headers['Mcp-Session-Id'] = randomBytes(16).toString('hex');
        }

        return withSecurityHeaders(new Response(JSON.stringify(outcome.body), { status: 200, headers }), corsOrigin);
      }

      return withSecurityHeaders(new Response('Not Found', { status: 404 }), corsOrigin);
    } catch (unhandled) {
      const message = unhandled instanceof Error ? unhandled.message : String(unhandled);
      log({ event: 'internal_error', pathname, method, clientIp, error: message });
      if (pathname === '/mcp' || pathname === '/mcp/') {
        return withSecurityHeaders(
          new Response(
            JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32603, message: 'Internal server error' } }),
            { status: 500, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } },
          ),
          corsOrigin,
        );
      }
      return withSecurityHeaders(
        new Response(JSON.stringify({ error: 'server_error', error_description: 'Internal server error' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
        }),
        corsOrigin,
      );
    }
  };
};
