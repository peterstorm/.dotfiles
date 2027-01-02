#!/usr/bin/env bun
// ─── notes-mcp: Streamable HTTP MCP server for Peter's Obsidian vault ────────
//
// Runs as a homelab systemd user service bound strictly to 127.0.0.1:8788 and
// published through the homelab-k8s cloudflared tunnel (which runs with
// hostNetwork: true) at https://notes-mcp.peterstorm.io/mcp.
//
// Secrets are injected via systemd EnvironmentFile from a sops-nix template:
//   NOTES_MCP_OWNER_PASSWORD      - passphrase for /oauth/authorize consent screen
//   NOTES_MCP_STATIC_TOKEN        - optional 256-bit Bearer token for CLI/scripts
//   NOTES_MCP_OAUTH_CLIENT_ID     - optional pre-registered static OAuth client ID
//   NOTES_MCP_OAUTH_CLIENT_SECRET - optional pre-registered static OAuth client secret
//   NOTES_MCP_OAUTH_REDIRECT_URIS - optional comma-separated redirect URIs for static client

import { homedir } from 'node:os';
import { join } from 'node:path';
import { createOAuthProvider } from './oauth.ts';
import { createApp } from './server.ts';
import { createVault } from './vault.ts';

const log = (entry: Record<string, unknown>): void => {
  process.stdout.write(`${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`);
};

const requiredEnv = (name: string): string => {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is not set`);
  return value;
};

const main = (): void => {
  const home = homedir();
  const host = process.env.NOTES_MCP_HOST?.trim() || '127.0.0.1';
  if (host !== '127.0.0.1' && host !== '::1' && host !== 'localhost') {
    throw new Error(`Refusing to bind notes-mcp to non-loopback address ${JSON.stringify(host)}`);
  }
  const port = Number(process.env.NOTES_MCP_PORT?.trim() || '8788');
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid NOTES_MCP_PORT: ${process.env.NOTES_MCP_PORT}`);
  }

  const issuer = process.env.NOTES_MCP_ISSUER?.trim() || 'https://notes-mcp.peterstorm.io';
  const vaultDir = process.env.NOTES_MCP_VAULT_DIR?.trim() || join(home, 'dev/notes/remotevault');
  const stateDir = process.env.NOTES_MCP_STATE_DIR?.trim() || join(home, '.local/state/notes-mcp');
  const ownerPassword = requiredEnv('NOTES_MCP_OWNER_PASSWORD');
  if (ownerPassword.length < 12) {
    throw new Error('NOTES_MCP_OWNER_PASSWORD must be at least 12 characters');
  }
  const staticToken = process.env.NOTES_MCP_STATIC_TOKEN?.trim() || undefined;

  const staticClientId = process.env.NOTES_MCP_OAUTH_CLIENT_ID?.trim() || '';
  const staticClientSecret = process.env.NOTES_MCP_OAUTH_CLIENT_SECRET?.trim() || '';
  if ((staticClientId === '') !== (staticClientSecret === '')) {
    throw new Error('NOTES_MCP_OAUTH_CLIENT_ID and NOTES_MCP_OAUTH_CLIENT_SECRET must either both be set or both be omitted');
  }
  const staticRedirectUris = (
    process.env.NOTES_MCP_OAUTH_REDIRECT_URIS?.trim() || 'https://vertexaisearch.cloud.google.com/oauth-redirect'
  )
    .split(',')
    .map((u) => u.trim())
    .filter((u) => u !== '');

  const vault = createVault(vaultDir);
  const oauth = createOAuthProvider({
    issuer,
    stateDir,
    ownerPassword,
    staticToken,
    ...(staticClientId !== ''
      ? {
          staticClient: {
            clientId: staticClientId,
            clientSecret: staticClientSecret,
            redirectUris: staticRedirectUris,
            clientName: 'Gemini',
          },
        }
      : {}),
  });

  const handler = createApp({ vault, oauth, log });
  const server = Bun.serve({
    hostname: host,
    port,
    fetch: (req, srv) => handler(req, srv.requestIP(req)?.address ?? '127.0.0.1'),
  });

  log({ event: 'started', host: server.hostname, port: server.port, issuer, vaultDir });

  const shutdown = (signal: string): void => {
    log({ event: 'stopping', signal });
    server.stop(true);
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
};

if (import.meta.main) {
  try {
    main();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`[notes-mcp] fatal: ${message}\n`);
    process.exit(1);
  }
}
