import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOAuthProvider, isAllowedRedirectUri, sha256Base64Url } from '../scripts/notes-mcp/oauth.ts';
import { createApp } from '../scripts/notes-mcp/server.ts';
import { createVault, normalizeVaultPath, parseFrontmatter } from '../scripts/notes-mcp/vault.ts';

const ISSUER = 'https://notes-mcp.peterstorm.io';
const OWNER_PW = 'correct-horse-battery-staple-99';
const STATIC_TOKEN = 'static-bearer-token-high-entropy-value-123456';

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const parseJson = async (res: Response): Promise<Record<string, unknown>> => {
  const raw: unknown = await res.json();
  if (!isRecord(raw)) throw new Error('expected JSON object response');
  return raw;
};

describe('vault path validation & frontmatter parsing', () => {
  test('accepts clean relative markdown and folder paths', () => {
    expect(normalizeVaultPath('homelab/MOC.md', { requireMarkdown: true })).toEqual({ ok: true, value: 'homelab/MOC.md' });
    expect(normalizeVaultPath('inbox/', { allowEmpty: true })).toEqual({ ok: true, value: 'inbox' });
    expect(normalizeVaultPath('', { allowEmpty: true })).toEqual({ ok: true, value: '' });
  });

  test('rejects traversal, hidden segments, absolute paths, backslashes, and non-markdown', () => {
    const bad = [
      '../outside.md',
      'a/../b.md',
      '/etc/passwd.md',
      '.obsidian/app.json',
      '.obsidian/config.md',
      '.git/HEAD.md',
      'sub/.hidden.md',
      'folder\\note.md',
      'note\0.md',
      'note.txt',
      '',
    ];
    for (const p of bad) {
      const res = normalizeVaultPath(p, { requireMarkdown: true });
      expect(res.ok).toBe(false);
    }
  });

  test('parses inline and multiline YAML frontmatter tags, title, and heading fallback', () => {
    const inline = parseFrontmatter('---\ntitle: "My Note"\ndate: 2027-01-02\ntags: [homelab, #mcp]\n---\n\nBody\n');
    expect(inline).toEqual({ title: 'My Note', tags: ['homelab', 'mcp'], date: '2027-01-02' });

    const multiline = parseFrontmatter('---\ntags:\n  - alpha\n  - beta\n---\n\n# Heading Title\n');
    expect(multiline).toEqual({ title: 'Heading Title', tags: ['alpha', 'beta'], date: null });
  });
});

describe('vault operations and symlink containment', () => {
  let root: string;
  let vaultDir: string;
  let outsideDir: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'notes-mcp-vault-'));
    vaultDir = join(root, 'vault');
    outsideDir = join(root, 'outside');
    mkdirSync(join(vaultDir, 'homelab'), { recursive: true });
    mkdirSync(join(vaultDir, '.obsidian'), { recursive: true });
    mkdirSync(outsideDir, { recursive: true });

    writeFileSync(join(vaultDir, '_index.md'), '---\ntitle: Vault Index\n---\n# Index\n');
    writeFileSync(
      join(vaultDir, 'homelab/k3s.md'),
      '---\ntitle: K3s Cluster\ntags: [homelab, k8s]\n---\n# K3s\nRuns Cilium and cloudflared.\nLine 6\n',
    );
    writeFileSync(join(vaultDir, '.obsidian/app.json'), '{"secret":true}');
    writeFileSync(join(outsideDir, 'secret.md'), 'DO NOT LEAK');
    symlinkSync(join(outsideDir, 'secret.md'), join(vaultDir, 'homelab/escape.md'));
    symlinkSync(outsideDir, join(vaultDir, 'escape-dir'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test('blocks symlinks escaping the vault across read, write, search, and list', () => {
    const vault = createVault(vaultDir);

    expect(vault.readNote({ path: 'homelab/escape.md' }).ok).toBe(false);
    expect(vault.readNote({ path: 'escape-dir/secret.md' }).ok).toBe(false);
    expect(vault.createNote({ path: 'escape-dir/pwn.md', content: 'x' }).ok).toBe(false);
    expect(vault.deleteNote({ path: 'homelab/escape.md' }).ok).toBe(false);

    const listed = vault.listNotes({});
    expect(listed.ok).toBe(true);
    if (listed.ok) {
      expect(listed.value.notes.map((n) => n.path)).toEqual(['_index.md', 'homelab/k3s.md']);
      expect(listed.value.folders).toEqual(['homelab']);
    }

    const searched = vault.searchNotes({ query: 'DO NOT LEAK' });
    expect(searched.ok).toBe(true);
    if (searched.ok) expect(searched.value.hits).toHaveLength(0);
  });

  test('supports full CRUD, targeted edits, append, batch read, search, and overview', () => {
    const vault = createVault(vaultDir);

    // Overview
    const ov = vault.overview(10);
    expect(ov.ok).toBe(true);
    if (ov.ok) {
      expect(ov.value.totalNotes).toBe(2);
      expect(ov.value.indexContent).toContain('Vault Index');
    }

    // Create + duplicate guard
    const created = vault.createNote({ path: 'inbox/2027-01-02-idea.md', content: '# Idea\nfoo bar foo\n' });
    expect(created.ok).toBe(true);
    expect(vault.createNote({ path: 'inbox/2027-01-02-idea.md', content: 'dup' }).ok).toBe(false);

    // Targeted update: ambiguous match refused without replaceAll
    const ambig = vault.updateNote({ path: 'inbox/2027-01-02-idea.md', find: 'foo', replace: 'baz' });
    expect(ambig.ok).toBe(false);

    const repAll = vault.updateNote({
      path: 'inbox/2027-01-02-idea.md',
      find: 'foo',
      replace: 'baz',
      replaceAll: true,
    });
    expect(repAll.ok).toBe(true);
    if (repAll.ok) expect(repAll.value.replacements).toBe(2);

    const app = vault.updateNote({ path: 'inbox/2027-01-02-idea.md', append: '## Next\nShip it #shipping\n' });
    expect(app.ok).toBe(true);

    // Line-sliced read
    const sliced = vault.readNote({ path: 'inbox/2027-01-02-idea.md', startLine: 2, endLine: 3 });
    expect(sliced.ok).toBe(true);
    if (sliced.ok) expect(sliced.value.content).toBe('baz bar baz\n## Next');

    // Search by tag & query
    const byTag = vault.searchNotes({ tag: '#k8s' });
    expect(byTag.ok).toBe(true);
    if (byTag.ok) expect(byTag.value.hits.map((h) => h.path)).toEqual(['homelab/k3s.md']);

    const byInlineTag = vault.searchNotes({ tag: 'shipping', query: 'ship' });
    expect(byInlineTag.ok).toBe(true);
    if (byInlineTag.ok) expect(byInlineTag.value.hits.map((h) => h.path)).toEqual(['inbox/2027-01-02-idea.md']);

    // Batch read
    const batch = vault.readNotesBatch({ paths: ['homelab/k3s.md', 'missing.md', '../escape.md'] });
    expect(batch.ok).toBe(true);
    if (batch.ok) {
      expect(batch.value[0]?.ok).toBe(true);
      expect(batch.value[1]?.ok).toBe(false);
      expect(batch.value[2]?.ok).toBe(false);
    }

    // Move & delete
    const moved = vault.moveNote({ fromPath: 'inbox/2027-01-02-idea.md', toPath: 'projects/shipped.md' });
    expect(moved.ok).toBe(true);
    expect(existsSync(join(vaultDir, 'projects/shipped.md'))).toBe(true);
    expect(existsSync(join(vaultDir, 'inbox/2027-01-02-idea.md'))).toBe(false);

    const del = vault.deleteNote({ path: 'projects/shipped.md' });
    expect(del.ok).toBe(true);
    expect(existsSync(join(vaultDir, 'projects/shipped.md'))).toBe(false);
  });
});

describe('OAuth 2.1 + Streamable HTTP MCP end-to-end', () => {
  let root: string;
  let vaultDir: string;
  let stateDir: string;
  let clockMs: number;

  const makeTestApp = () => {
    const vault = createVault(vaultDir);
    const oauth = createOAuthProvider({
      issuer: ISSUER,
      stateDir,
      ownerPassword: OWNER_PW,
      staticToken: STATIC_TOKEN,
      staticClient: {
        clientId: 'gemini-enterprise',
        clientSecret: 'enterprise-secret-value-xyz',
        redirectUris: ['https://vertexaisearch.cloud.google.com/oauth-redirect'],
        clientName: 'Gemini Enterprise',
      },
      now: () => clockMs,
    });
    return createApp({ vault, oauth });
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'notes-mcp-e2e-'));
    vaultDir = join(root, 'vault');
    stateDir = join(root, 'state');
    mkdirSync(vaultDir, { recursive: true });
    writeFileSync(join(vaultDir, '_index.md'), '# Vault Index\n');
    writeFileSync(join(vaultDir, 'hello.md'), '---\ntitle: Hello\ntags: [test]\n---\n# Hello\nWorld\n');
    clockMs = 1_800_000_000_000;
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test('redirect URI validator enforces HTTPS or loopback only', () => {
    expect(isAllowedRedirectUri('https://vertexaisearch.cloud.google.com/oauth-redirect')).toBe(true);
    expect(isAllowedRedirectUri('http://127.0.0.1:8080/callback')).toBe(true);
    expect(isAllowedRedirectUri('http://localhost:3000/cb')).toBe(true);
    expect(isAllowedRedirectUri('http://evil.example/cb')).toBe(false);
    expect(isAllowedRedirectUri('javascript:alert(1)')).toBe(false);
    expect(isAllowedRedirectUri('https://ok.example/cb#frag')).toBe(false);
  });

  test('full MCP OAuth 2.1 DCR + PKCE flow, token persistence, refresh rotation, and revocation', async () => {
    const app = makeTestApp();

    // 0. Health check
    const health = await app(new Request(`${ISSUER}/healthz`));
    expect(health.status).toBe(200);

    // 1. Unauthenticated /mcp returns 401 with RFC 9728 WWW-Authenticate
    const unauth = await app(
      new Request(`${ISSUER}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      }),
    );
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get('www-authenticate')).toContain(
      `resource_metadata="${ISSUER}/.well-known/oauth-protected-resource"`,
    );

    // 2. Discovery metadata endpoints
    const prm = await parseJson(await app(new Request(`${ISSUER}/.well-known/oauth-protected-resource`)));
    expect(prm.resource).toBe(`${ISSUER}/mcp`);
    expect(prm.authorization_servers).toEqual([ISSUER]);

    const prmSub = await app(new Request(`${ISSUER}/.well-known/oauth-protected-resource/mcp`));
    expect(prmSub.status).toBe(200);

    const asm = await parseJson(await app(new Request(`${ISSUER}/.well-known/oauth-authorization-server`)));
    expect(asm.authorization_endpoint).toBe(`${ISSUER}/oauth/authorize`);
    expect(asm.token_endpoint).toBe(`${ISSUER}/oauth/token`);
    expect(asm.registration_endpoint).toBe(`${ISSUER}/oauth/register`);

    // 3. DCR rejects unsafe redirect URI
    const badDcr = await app(
      new Request(`${ISSUER}/oauth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ redirect_uris: ['javascript:alert(1)'] }),
      }),
    );
    expect(badDcr.status).toBe(400);

    // 4. DCR registers public MCP client
    const redirectUri = 'https://gemini.google.com/oauth/callback';
    const dcrRes = await app(
      new Request(`${ISSUER}/oauth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_name: 'Gemini Web',
          redirect_uris: [redirectUri],
          token_endpoint_auth_method: 'none',
        }),
      }),
    );
    expect(dcrRes.status).toBe(201);
    const dcr = await parseJson(dcrRes);
    const clientId = String(dcr.client_id);

    // 5. Authorize rejects unregistered redirect_uri directly with 400 (never redirects)
    const verifier = 'a'.repeat(64);
    const challenge = sha256Base64Url(verifier);
    const badAuthz = await app(
      new Request(
        `${ISSUER}/oauth/authorize?response_type=code&client_id=${clientId}&redirect_uri=https://evil.example/cb&code_challenge=${challenge}&code_challenge_method=S256`,
      ),
    );
    expect(badAuthz.status).toBe(400);

    // 6. GET /oauth/authorize returns consent HTML + CSRF cookie
    const authzGet = await app(
      new Request(
        `${ISSUER}/oauth/authorize?response_type=code&client_id=${clientId}&redirect_uri=${encodeURIComponent(redirectUri)}&state=st123&code_challenge=${challenge}&code_challenge_method=S256&resource=${encodeURIComponent(`${ISSUER}/mcp`)}`,
      ),
    );
    expect(authzGet.status).toBe(200);
    const setCookie = authzGet.headers.get('set-cookie') ?? '';
    const csrfCookie = setCookie.split(';')[0] ?? '';
    const html = await authzGet.text();
    const csrfMatch = html.match(/name="csrf_token" value="([^"]+)"/);
    expect(csrfMatch).not.toBeNull();
    const csrfToken = csrfMatch?.[1] ?? '';

    const formBase = {
      csrf_token: csrfToken,
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'notes:read notes:write',
      state: 'st123',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      resource: `${ISSUER}/mcp`,
    };

    // 7. POST without CSRF cookie rejected (403)
    const noCsrf = await app(
      new Request(`${ISSUER}/oauth/authorize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ ...formBase, action: 'approve', password: OWNER_PW }).toString(),
      }),
    );
    expect(noCsrf.status).toBe(403);

    // 8. POST with valid CSRF + owner password issues authorization code redirect
    const approved = await app(
      new Request(`${ISSUER}/oauth/authorize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: csrfCookie },
        body: new URLSearchParams({ ...formBase, action: 'approve', password: OWNER_PW }).toString(),
      }),
    );
    expect(approved.status).toBe(302);
    const loc = new URL(approved.headers.get('location') ?? '');
    expect(loc.origin + loc.pathname).toBe(redirectUri);
    expect(loc.searchParams.get('state')).toBe('st123');
    const code = loc.searchParams.get('code') ?? '';
    expect(code.length).toBeGreaterThan(20);

    // 9. Exchange code for access + refresh tokens with valid PKCE verifier
    const tokRes = await app(
      new Request(`${ISSUER}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: clientId,
          redirect_uri: redirectUri,
          code,
          code_verifier: verifier,
        }).toString(),
      }),
    );
    expect(tokRes.status).toBe(200);
    const tokens = await parseJson(tokRes);
    const accessToken = String(tokens.access_token);
    const refreshToken = String(tokens.refresh_token);

    // 10. Replaying the authorization code fails
    const replay = await app(
      new Request(`${ISSUER}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: clientId,
          redirect_uri: redirectUri,
          code,
          code_verifier: verifier,
        }).toString(),
      }),
    );
    expect(replay.status).toBe(400);

    // 11. Persisted oauth-state.json NEVER stores plaintext tokens
    const stateJson = readFileSync(join(stateDir, 'oauth-state.json'), 'utf8');
    expect(stateJson).not.toContain(accessToken);
    expect(stateJson).not.toContain(refreshToken);

    // 12. Fresh app instance (simulating restart) still accepts persisted access token
    const restartedApp = makeTestApp();
    const initRes = await restartedApp(
      new Request(`${ISSUER}/mcp`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'gemini', version: '1' } },
        }),
      }),
    );
    expect(initRes.status).toBe(200);
    const sessionId = initRes.headers.get('mcp-session-id');
    expect(sessionId).toBeTruthy();
    const initBody = await parseJson(initRes);
    expect(isRecord(initBody.result) && initBody.result.protocolVersion).toBe('2025-06-18');

    // Notification returns 202
    const notif = await restartedApp(
      new Request(`${ISSUER}/mcp`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      }),
    );
    expect(notif.status).toBe(202);

    // tools/list returns all 9 tools
    const listTools = await parseJson(
      await restartedApp(
        new Request(`${ISSUER}/mcp`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
        }),
      ),
    );
    const toolsList = isRecord(listTools.result) && Array.isArray(listTools.result.tools) ? listTools.result.tools : [];
    expect(toolsList.length).toBe(9);

    // tools/call create_note & read_note
    const callCreate = await parseJson(
      await restartedApp(
        new Request(`${ISSUER}/mcp`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 3,
            method: 'tools/call',
            params: { name: 'create_note', arguments: { path: 'inbox/from-gemini.md', content: '# From Gemini\nHi!\n' } },
          }),
        }),
      ),
    );
    expect(isRecord(callCreate.result) && callCreate.result.isError).toBeUndefined();
    expect(readFileSync(join(vaultDir, 'inbox/from-gemini.md'), 'utf8')).toBe('# From Gemini\nHi!\n');

    // resources/read
    const readRes = await parseJson(
      await restartedApp(
        new Request(`${ISSUER}/mcp`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 4,
            method: 'resources/read',
            params: { uri: 'vault://inbox/from-gemini.md' },
          }),
        }),
      ),
    );
    expect(JSON.stringify(readRes.result)).toContain('From Gemini');

    // 13. Refresh token rotation
    const refreshedRes = await restartedApp(
      new Request(`${ISSUER}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          client_id: clientId,
          refresh_token: refreshToken,
        }).toString(),
      }),
    );
    expect(refreshedRes.status).toBe(200);
    const refreshed = await parseJson(refreshedRes);
    const newAccess = String(refreshed.access_token);
    expect(newAccess).not.toBe(accessToken);

    // Old refresh token is invalidated
    const oldRefreshAgain = await restartedApp(
      new Request(`${ISSUER}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          client_id: clientId,
          refresh_token: refreshToken,
        }).toString(),
      }),
    );
    expect(oldRefreshAgain.status).toBe(400);

    // 14. Revocation immediately invalidates the new access token
    const revokeRes = await restartedApp(
      new Request(`${ISSUER}/oauth/revoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: newAccess }).toString(),
      }),
    );
    expect(revokeRes.status).toBe(200);

    const afterRevoke = await restartedApp(
      new Request(`${ISSUER}/mcp`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${newAccess}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'ping' }),
      }),
    );
    expect(afterRevoke.status).toBe(401);
    expect(afterRevoke.headers.get('www-authenticate')).toContain('error="invalid_token"');
  });

  test('brute-force lockout on /oauth/authorize, Origin guard, and static Bearer token', async () => {
    const app = makeTestApp();

    // Untrusted browser Origin is blocked with 403
    const evilOrigin = await app(
      new Request(`${ISSUER}/mcp`, {
        method: 'POST',
        headers: {
          Origin: 'https://evil.example',
          Authorization: `Bearer ${STATIC_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      }),
    );
    expect(evilOrigin.status).toBe(403);

    // Trusted browser Origin + static Bearer token works
    const staticOk = await app(
      new Request(`${ISSUER}/mcp`, {
        method: 'POST',
        headers: {
          Origin: 'https://gemini.google.com',
          Authorization: `Bearer ${STATIC_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      }),
    );
    expect(staticOk.status).toBe(200);
    expect(staticOk.headers.get('access-control-allow-origin')).toBe('https://gemini.google.com');

    // Brute-force lockout after 5 bad passwords on pre-registered client
    const authUrl = `${ISSUER}/oauth/authorize?response_type=code&client_id=gemini-enterprise&redirect_uri=${encodeURIComponent('https://vertexaisearch.cloud.google.com/oauth-redirect')}`;
    let csrfCookie = '';
    let csrfToken = '';
    const getPage = await app(new Request(authUrl));
    csrfCookie = (getPage.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    csrfToken = (await getPage.text()).match(/name="csrf_token" value="([^"]+)"/)?.[1] ?? '';

    for (let i = 0; i < 5; i += 1) {
      const attempt = await app(
        new Request(`${ISSUER}/oauth/authorize`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: csrfCookie },
          body: new URLSearchParams({
            csrf_token: csrfToken,
            client_id: 'gemini-enterprise',
            redirect_uri: 'https://vertexaisearch.cloud.google.com/oauth-redirect',
            response_type: 'code',
            scope: 'notes:read notes:write',
            action: 'approve',
            password: 'wrong-password',
          }).toString(),
        }),
      );
      expect(attempt.status).toBe(401);
      csrfCookie = (attempt.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
      csrfToken = (await attempt.text()).match(/name="csrf_token" value="([^"]+)"/)?.[1] ?? '';
    }

    // 6th attempt — even with the RIGHT password — is locked out (429)
    const locked = await app(
      new Request(`${ISSUER}/oauth/authorize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: csrfCookie },
        body: new URLSearchParams({
          csrf_token: csrfToken,
          client_id: 'gemini-enterprise',
          redirect_uri: 'https://vertexaisearch.cloud.google.com/oauth-redirect',
          response_type: 'code',
          scope: 'notes:read notes:write',
          action: 'approve',
          password: OWNER_PW,
        }).toString(),
      }),
    );
    expect(locked.status).toBe(429);
  });
});
