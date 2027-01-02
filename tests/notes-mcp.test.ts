import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOAuthProvider, isAllowedRedirectUri, parseScopes, sha256Base64Url } from '../scripts/notes-mcp/oauth.ts';
import { createApp } from '../scripts/notes-mcp/server.ts';
import { createVault, normalizeVaultPath, parseFrontmatter } from '../scripts/notes-mcp/vault.ts';

const ISSUER = 'https://notes-mcp.peterstorm.io';
const OWNER_PW = 'correct-horse-battery-staple-99';
const STATIC_TOKEN = 'static-bearer-token-high-entropy-value-123456';
const ENTERPRISE_REDIRECT = 'https://vertexaisearch.cloud.google.com/oauth-redirect';

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const parseJson = async (res: Response): Promise<Record<string, unknown>> => {
  const raw: unknown = await res.json();
  if (!isRecord(raw)) throw new Error('expected JSON object response');
  return raw;
};

type AppFn = ReturnType<typeof createApp>;

const postMcp = (app: AppFn, token: string | null, body: unknown, extraHeaders: Record<string, string> = {}) =>
  app(
    new Request(`${ISSUER}/mcp`, {
      method: 'POST',
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        'Content-Type': 'application/json',
        ...extraHeaders,
      },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  );

const postForm = (app: AppFn, path: string, form: Record<string, string>, extraHeaders: Record<string, string> = {}) =>
  app(
    new Request(`${ISSUER}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...extraHeaders },
      body: new URLSearchParams(form).toString(),
    }),
  );

const approveAndMintToken = async (
  app: AppFn,
  opts: { clientId: string; clientSecret?: string; redirectUri: string; scope?: string; usePkce?: boolean },
): Promise<{ accessToken: string; refreshToken: string }> => {
  const verifier = 'v'.repeat(64);
  const challenge = sha256Base64Url(verifier);
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: opts.clientId,
    redirect_uri: opts.redirectUri,
    state: 'st-helper',
    ...(opts.scope ? { scope: opts.scope } : {}),
    ...(opts.usePkce !== false ? { code_challenge: challenge, code_challenge_method: 'S256' } : {}),
    resource: `${ISSUER}/mcp`,
  });
  const getRes = await app(new Request(`${ISSUER}/oauth/authorize?${query.toString()}`));
  expect(getRes.status).toBe(200);
  const csrfCookie = (getRes.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  const html = await getRes.text();
  const csrfToken = html.match(/name="csrf_token" value="([^"]+)"/)?.[1] ?? '';

  const approveRes = await postForm(
    app,
    '/oauth/authorize',
    {
      csrf_token: csrfToken,
      client_id: opts.clientId,
      redirect_uri: opts.redirectUri,
      response_type: 'code',
      scope: opts.scope ?? 'notes:read notes:write',
      state: 'st-helper',
      ...(opts.usePkce !== false ? { code_challenge: challenge, code_challenge_method: 'S256' } : {}),
      resource: `${ISSUER}/mcp`,
      action: 'approve',
      password: OWNER_PW,
    },
    { Cookie: csrfCookie },
  );
  expect(approveRes.status).toBe(302);
  const code = new URL(approveRes.headers.get('location') ?? '').searchParams.get('code') ?? '';

  const tokRes = await postForm(
    app,
    '/oauth/token',
    {
      grant_type: 'authorization_code',
      client_id: opts.clientId,
      ...(opts.clientSecret ? { client_secret: opts.clientSecret } : {}),
      redirect_uri: opts.redirectUri,
      code,
      ...(opts.usePkce !== false ? { code_verifier: verifier } : {}),
    },
  );
  expect(tokRes.status).toBe(200);
  const tokBody = await parseJson(tokRes);
  return { accessToken: String(tokBody.access_token), refreshToken: String(tokBody.refresh_token) };
};

describe('vault path validation & frontmatter parsing', () => {
  test('accepts clean relative markdown and folder paths', () => {
    expect(normalizeVaultPath('homelab/MOC.md', { requireMarkdown: true })).toEqual({ ok: true, value: 'homelab/MOC.md' });
    expect(normalizeVaultPath('inbox/', { allowEmpty: true })).toEqual({ ok: true, value: 'inbox' });
    expect(normalizeVaultPath('', { allowEmpty: true })).toEqual({ ok: true, value: '' });
    expect(normalizeVaultPath('', { allowEmpty: true, requireMarkdown: true }).ok).toBe(false);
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
      expect(normalizeVaultPath(p, { requireMarkdown: true }).ok).toBe(false);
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
    symlinkSync(join(outsideDir, 'nonexistent.md'), join(vaultDir, 'homelab/dangling.md'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test('blocks symlinks (including dangling symlinks) across read, write, update, move, delete, search, and list', () => {
    const vault = createVault(vaultDir);

    expect(vault.readNote({ path: 'homelab/escape.md' }).ok).toBe(false);
    expect(vault.readNote({ path: 'escape-dir/secret.md' }).ok).toBe(false);
    expect(vault.createNote({ path: 'escape-dir/pwn.md', content: 'x' }).ok).toBe(false);
    expect(vault.createNote({ path: 'homelab/dangling.md', content: 'x' }).ok).toBe(false);
    expect(vault.updateNote({ path: 'homelab/escape.md', append: 'x' }).ok).toBe(false);
    expect(vault.moveNote({ fromPath: 'homelab/k3s.md', toPath: 'homelab/dangling.md', overwrite: true }).ok).toBe(false);
    expect(vault.moveNote({ fromPath: 'homelab/escape.md', toPath: 'homelab/copied.md' }).ok).toBe(false);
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

  test('returns typed VaultError without throwing when a path traverses an existing regular file', () => {
    const vault = createVault(vaultDir);

    const readUnderFile = vault.readNote({ path: 'homelab/k3s.md/child.md' });
    expect(readUnderFile).toEqual({
      ok: false,
      error: { code: 'INVALID_PATH', message: 'Path traverses non-directory ancestor: homelab/k3s.md/child.md' },
    });
    expect(vault.createNote({ path: 'homelab/k3s.md/child.md', content: 'x' }).ok).toBe(false);
    expect(vault.listNotes({ folder: 'homelab/k3s.md/sub' }).ok).toBe(false);
    expect(vault.searchNotes({ folder: 'homelab/k3s.md/sub', query: 'k3s' }).ok).toBe(false);

    // Batch read must isolate the bad path and still return valid sibling notes
    const batch = vault.readNotesBatch({ paths: ['homelab/k3s.md', 'homelab/k3s.md/child.md'] });
    expect(batch.ok).toBe(true);
    if (batch.ok) {
      expect(batch.value[0]?.ok).toBe(true);
      expect(batch.value[1]?.ok).toBe(false);
    }
  });

  test('updateNote single-match find/replace preserves literal dollar sequences ($$, $&, $`, $\')', () => {
    const vault = createVault(vaultDir);
    const created = vault.createNote({ path: 'math.md', content: 'Formula: PLACEHOLDER\nEnd.\n' });
    expect(created.ok).toBe(true);

    const updated = vault.updateNote({
      path: 'math.md',
      find: 'PLACEHOLDER',
      replace: "$$E = mc^2$$ and $& and $` and $'",
    });
    expect(updated.ok).toBe(true);
    if (updated.ok) expect(updated.value.replacements).toBe(1);

    const read = vault.readNote({ path: 'math.md' });
    expect(read.ok).toBe(true);
    if (read.ok) {
      expect(read.value.content).toBe("Formula: $$E = mc^2$$ and $& and $` and $'\nEnd.\n");
    }
  });

  test('supports full CRUD, targeted edits, append, batch read, search, and overview', () => {
    const vault = createVault(vaultDir);

    const ov = vault.overview(10);
    expect(ov.ok).toBe(true);
    if (ov.ok) {
      expect(ov.value.totalNotes).toBe(2);
      expect(ov.value.indexContent).toContain('Vault Index');
    }

    const created = vault.createNote({ path: 'inbox/2027-01-02-idea.md', content: '# Idea\nfoo bar foo\n' });
    expect(created.ok).toBe(true);
    expect(vault.createNote({ path: 'inbox/2027-01-02-idea.md', content: 'dup' }).ok).toBe(false);

    // Ambiguous match refused without replaceAll
    expect(vault.updateNote({ path: 'inbox/2027-01-02-idea.md', find: 'foo', replace: 'baz' }).ok).toBe(false);

    const repAll = vault.updateNote({
      path: 'inbox/2027-01-02-idea.md',
      find: 'foo',
      replace: 'baz',
      replaceAll: true,
    });
    expect(repAll.ok).toBe(true);
    if (repAll.ok) expect(repAll.value.replacements).toBe(2);

    expect(vault.updateNote({ path: 'inbox/2027-01-02-idea.md', append: '## Next\nShip it #shipping\n' }).ok).toBe(true);

    const sliced = vault.readNote({ path: 'inbox/2027-01-02-idea.md', startLine: 2, endLine: 3 });
    expect(sliced.ok).toBe(true);
    if (sliced.ok) expect(sliced.value.content).toBe('baz bar baz\n## Next');

    const byTag = vault.searchNotes({ tag: '#k8s' });
    expect(byTag.ok).toBe(true);
    if (byTag.ok) expect(byTag.value.hits.map((h) => h.path)).toEqual(['homelab/k3s.md']);

    const byInlineTag = vault.searchNotes({ tag: 'shipping', query: 'ship' });
    expect(byInlineTag.ok).toBe(true);
    if (byInlineTag.ok) expect(byInlineTag.value.hits.map((h) => h.path)).toEqual(['inbox/2027-01-02-idea.md']);

    const byRegex = vault.searchNotes({ query: 'cilium\\s+and', regex: true });
    expect(byRegex.ok).toBe(true);
    if (byRegex.ok) expect(byRegex.value.hits.map((h) => h.path)).toEqual(['homelab/k3s.md']);

    const batch = vault.readNotesBatch({ paths: ['homelab/k3s.md', 'missing.md', '../escape.md'] });
    expect(batch.ok).toBe(true);
    if (batch.ok) {
      expect(batch.value[0]?.ok).toBe(true);
      expect(batch.value[1]?.ok).toBe(false);
      expect(batch.value[2]?.ok).toBe(false);
    }

    // Move collision guard + overwrite + self-move error
    expect(vault.moveNote({ fromPath: 'inbox/2027-01-02-idea.md', toPath: 'inbox/2027-01-02-idea.md' }).ok).toBe(false);
    expect(vault.moveNote({ fromPath: 'inbox/2027-01-02-idea.md', toPath: 'homelab/k3s.md' }).ok).toBe(false);
    const moved = vault.moveNote({ fromPath: 'inbox/2027-01-02-idea.md', toPath: 'projects/shipped.md' });
    expect(moved.ok).toBe(true);
    expect(existsSync(join(vaultDir, 'projects/shipped.md'))).toBe(true);
    expect(existsSync(join(vaultDir, 'inbox/2027-01-02-idea.md'))).toBe(false);

    expect(vault.deleteNote({ path: 'projects/shipped.md' }).ok).toBe(true);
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
        redirectUris: [ENTERPRISE_REDIRECT],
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
    writeFileSync(join(vaultDir, '100% rule.md'), '# Percent Note\nWorks!\n');
    clockMs = 1_800_000_000_000;
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test('redirect URI and scope validators enforce strict allow-lists', () => {
    expect(isAllowedRedirectUri(ENTERPRISE_REDIRECT)).toBe(true);
    expect(isAllowedRedirectUri('http://127.0.0.1:8080/callback')).toBe(true);
    expect(isAllowedRedirectUri('http://localhost:3000/cb')).toBe(true);
    expect(isAllowedRedirectUri('http://evil.example/cb')).toBe(false);
    expect(isAllowedRedirectUri('javascript:alert(1)')).toBe(false);
    expect(isAllowedRedirectUri('https://ok.example/cb#frag')).toBe(false);

    expect(parseScopes(undefined)).toEqual({ ok: true, value: ['notes:read', 'notes:write'] });
    expect(parseScopes('notes:read')).toEqual({ ok: true, value: ['notes:read'] });
    expect(parseScopes('notes:readonly').ok).toBe(false);
  });

  test('full MCP OAuth 2.1 DCR + PKCE flow, token persistence, refresh rotation, and revocation', async () => {
    const app = makeTestApp();

    // 0. Health check
    expect((await app(new Request(`${ISSUER}/healthz`))).status).toBe(200);

    // 1. Unauthenticated /mcp returns 401 with RFC 9728 WWW-Authenticate
    const unauth = await postMcp(app, null, { jsonrpc: '2.0', id: 1, method: 'ping' });
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get('www-authenticate')).toContain(
      `resource_metadata="${ISSUER}/.well-known/oauth-protected-resource"`,
    );

    // 2. Discovery metadata endpoints
    const prm = await parseJson(await app(new Request(`${ISSUER}/.well-known/oauth-protected-resource`)));
    expect(prm.resource).toBe(`${ISSUER}/mcp`);
    expect(prm.authorization_servers).toEqual([ISSUER]);
    expect((await app(new Request(`${ISSUER}/.well-known/oauth-protected-resource/mcp`))).status).toBe(200);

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
    const clientId = String((await parseJson(dcrRes)).client_id);

    // 5. Authorize rejects unregistered redirect_uri and unsupported scopes with 400 (never redirects)
    const verifier = 'a'.repeat(64);
    const challenge = sha256Base64Url(verifier);
    expect(
      (
        await app(
          new Request(
            `${ISSUER}/oauth/authorize?response_type=code&client_id=${clientId}&redirect_uri=https://evil.example/cb&code_challenge=${challenge}&code_challenge_method=S256`,
          ),
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await app(
          new Request(
            `${ISSUER}/oauth/authorize?response_type=code&client_id=${clientId}&redirect_uri=${encodeURIComponent(redirectUri)}&scope=bogus&code_challenge=${challenge}&code_challenge_method=S256`,
          ),
        )
      ).status,
    ).toBe(400);

    // 6. GET /oauth/authorize returns consent HTML with Approve button first in DOM + CSRF cookie + same-origin Referrer-Policy
    const authzGet = await app(
      new Request(
        `${ISSUER}/oauth/authorize?response_type=code&client_id=${clientId}&redirect_uri=${encodeURIComponent(redirectUri)}&state=st123&code_challenge=${challenge}&code_challenge_method=S256&resource=${encodeURIComponent(`${ISSUER}/mcp`)}`,
      ),
    );
    expect(authzGet.status).toBe(200);
    expect(authzGet.headers.get('referrer-policy')).toBe('same-origin');
    const csrfCookie = (authzGet.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const html = await authzGet.text();
    expect(html.indexOf('value="approve"')).toBeLessThan(html.indexOf('value="deny"'));
    const csrfToken = html.match(/name="csrf_token" value="([^"]+)"/)?.[1] ?? '';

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

    // 7. POST without CSRF cookie rejected (403); explicit third-party Origin rejected (403)
    expect((await postForm(app, '/oauth/authorize', { ...formBase, action: 'approve', password: OWNER_PW })).status).toBe(
      403,
    );
    expect(
      (
        await postForm(
          app,
          '/oauth/authorize',
          { ...formBase, action: 'approve', password: OWNER_PW },
          { Cookie: csrfCookie, Origin: 'https://evil.example' },
        )
      ).status,
    ).toBe(403);

    // 8. POST with valid CSRF + owner password succeeds even when browser sends Origin: null
    const approved = await postForm(
      app,
      '/oauth/authorize',
      { ...formBase, action: 'approve', password: OWNER_PW },
      { Cookie: csrfCookie, Origin: 'null' },
    );
    expect(approved.status).toBe(302);
    const loc = new URL(approved.headers.get('location') ?? '');
    expect(loc.origin + loc.pathname).toBe(redirectUri);
    expect(loc.searchParams.get('state')).toBe('st123');
    const code = loc.searchParams.get('code') ?? '';

    // 9. Exchange code for access + refresh tokens with valid PKCE verifier
    const tokRes = await postForm(app, '/oauth/token', {
      grant_type: 'authorization_code',
      client_id: clientId,
      redirect_uri: redirectUri,
      code,
      code_verifier: verifier,
    });
    expect(tokRes.status).toBe(200);
    const tokens = await parseJson(tokRes);
    const accessToken = String(tokens.access_token);
    const refreshToken = String(tokens.refresh_token);

    // 10. Replaying the authorization code fails
    expect(
      (
        await postForm(app, '/oauth/token', {
          grant_type: 'authorization_code',
          client_id: clientId,
          redirect_uri: redirectUri,
          code,
          code_verifier: verifier,
        })
      ).status,
    ).toBe(400);

    // 11. Persisted oauth-state.json NEVER stores plaintext tokens
    const stateJson = readFileSync(join(stateDir, 'oauth-state.json'), 'utf8');
    expect(stateJson).not.toContain(accessToken);
    expect(stateJson).not.toContain(refreshToken);

    // 12. Fresh app instance (simulating restart) still accepts persisted access token
    const restartedApp = makeTestApp();
    const initRes = await postMcp(restartedApp, accessToken, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'gemini', version: '1' } },
    });
    expect(initRes.status).toBe(200);
    expect(initRes.headers.get('mcp-session-id')).toBeTruthy();

    // Notification returns 202
    expect((await postMcp(restartedApp, accessToken, { jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(
      202,
    );

    // tools/list returns all 9 tools
    const listTools = await parseJson(await postMcp(restartedApp, accessToken, { jsonrpc: '2.0', id: 2, method: 'tools/list' }));
    const toolsList = isRecord(listTools.result) && Array.isArray(listTools.result.tools) ? listTools.result.tools : [];
    expect(toolsList.length).toBe(9);

    // tools/call create_note & read_note
    const callCreate = await parseJson(
      await postMcp(restartedApp, accessToken, {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'create_note', arguments: { path: 'inbox/from-gemini.md', content: '# From Gemini\nHi!\n' } },
      }),
    );
    expect(isRecord(callCreate.result) && callCreate.result.isError).toBeUndefined();
    const callRead = await parseJson(
      await postMcp(restartedApp, accessToken, {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'read_note', arguments: { path: 'inbox/from-gemini.md' } },
      }),
    );
    expect(JSON.stringify(callRead.result)).toContain('From Gemini');

    // resources/list encodes '%' in URIs so resources/read round-trips cleanly
    const resList = await parseJson(
      await postMcp(restartedApp, accessToken, { jsonrpc: '2.0', id: 5, method: 'resources/list' }),
    );
    const listStr = JSON.stringify(resList.result);
    expect(listStr).toContain('vault://100%25%20rule.md');
    const readEncoded = await parseJson(
      await postMcp(restartedApp, accessToken, {
        jsonrpc: '2.0',
        id: 6,
        method: 'resources/read',
        params: { uri: 'vault://100%25%20rule.md' },
      }),
    );
    expect(JSON.stringify(readEncoded.result)).toContain('Percent Note');

    // 13. Refresh token rotation
    const refreshedRes = await postForm(restartedApp, '/oauth/token', {
      grant_type: 'refresh_token',
      client_id: clientId,
      refresh_token: refreshToken,
    });
    expect(refreshedRes.status).toBe(200);
    const newAccess = String((await parseJson(refreshedRes)).access_token);
    expect(newAccess).not.toBe(accessToken);

    // Old refresh token is invalidated
    expect(
      (
        await postForm(restartedApp, '/oauth/token', {
          grant_type: 'refresh_token',
          client_id: clientId,
          refresh_token: refreshToken,
        })
      ).status,
    ).toBe(400);

    // 14. Revocation rejects malformed JSON and missing token with 400 (never silent 200)
    const badRevokeJson = await restartedApp(
      new Request(`${ISSUER}/oauth/revoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{malformed',
      }),
    );
    expect(badRevokeJson.status).toBe(400);
    expect((await postForm(restartedApp, '/oauth/revoke', {})).status).toBe(400);

    // Valid revocation immediately invalidates the new access token
    expect((await postForm(restartedApp, '/oauth/revoke', { token: newAccess })).status).toBe(200);
    const afterRevoke = await postMcp(restartedApp, newAccess, { jsonrpc: '2.0', id: 7, method: 'ping' });
    expect(afterRevoke.status).toBe(401);
    expect(afterRevoke.headers.get('www-authenticate')).toContain('error="invalid_token"');
  });

  test('enforces both notes:read and notes:write scopes independently across tools and resources', async () => {
    const app = makeTestApp();

    // Token with ONLY notes:write must NOT read notes or list resources
    const writeOnly = await approveAndMintToken(app, {
      clientId: 'gemini-enterprise',
      clientSecret: 'enterprise-secret-value-xyz',
      redirectUri: ENTERPRISE_REDIRECT,
      scope: 'notes:write',
    });

    const readToolDenied = await parseJson(
      await postMcp(app, writeOnly.accessToken, {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'read_note', arguments: { path: 'hello.md' } },
      }),
    );
    expect(isRecord(readToolDenied.result) && readToolDenied.result.isError).toBe(true);
    expect(JSON.stringify(readToolDenied.result)).toContain('notes:read');

    const resListDenied = await parseJson(
      await postMcp(app, writeOnly.accessToken, { jsonrpc: '2.0', id: 2, method: 'resources/list' }),
    );
    expect(isRecord(resListDenied.error) && resListDenied.error.code).toBe(-32001);

    const resReadDenied = await parseJson(
      await postMcp(app, writeOnly.accessToken, {
        jsonrpc: '2.0',
        id: 3,
        method: 'resources/read',
        params: { uri: 'vault://hello.md' },
      }),
    );
    expect(isRecord(resReadDenied.error) && resReadDenied.error.code).toBe(-32001);

    // Token with ONLY notes:read can read, must NOT write
    const readOnly = await approveAndMintToken(app, {
      clientId: 'gemini-enterprise',
      clientSecret: 'enterprise-secret-value-xyz',
      redirectUri: ENTERPRISE_REDIRECT,
      scope: 'notes:read',
    });

    const readToolAllowed = await parseJson(
      await postMcp(app, readOnly.accessToken, {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'read_note', arguments: { path: 'hello.md' } },
      }),
    );
    expect(isRecord(readToolAllowed.result) && readToolAllowed.result.isError).toBeUndefined();

    const writeToolDenied = await parseJson(
      await postMcp(app, readOnly.accessToken, {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'create_note', arguments: { path: 'blocked.md', content: 'nope' } },
      }),
    );
    expect(isRecord(writeToolDenied.result) && writeToolDenied.result.isError).toBe(true);
    expect(JSON.stringify(writeToolDenied.result)).toContain('notes:write');
  });

  test('brute-force lockout, recovery after 15m, Origin guard, HTTP guards, and static Bearer token', async () => {
    const app = makeTestApp();

    // Untrusted browser Origin (including Origin: null) blocked on /mcp (403); trusted Origin + static Bearer works (200)
    expect(
      (
        await postMcp(
          app,
          STATIC_TOKEN,
          { jsonrpc: '2.0', id: 1, method: 'ping' },
          { Origin: 'https://evil.example' },
        )
      ).status,
    ).toBe(403);
    expect(
      (await postMcp(app, STATIC_TOKEN, { jsonrpc: '2.0', id: 1, method: 'ping' }, { Origin: 'null' })).status,
    ).toBe(403);

    const staticOk = await postMcp(
      app,
      STATIC_TOKEN,
      { jsonrpc: '2.0', id: 1, method: 'ping' },
      { Origin: 'https://gemini.google.com' },
    );
    expect(staticOk.status).toBe(200);
    expect(staticOk.headers.get('access-control-allow-origin')).toBe('https://gemini.google.com');

    // Non-object tool arguments rejected with -32602; malformed JSON rejected with -32700
    const badArgs = await parseJson(
      await postMcp(app, STATIC_TOKEN, {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'list_notes', arguments: 'not-an-object' },
      }),
    );
    expect(isRecord(badArgs.error) && badArgs.error.code).toBe(-32602);
    expect((await postMcp(app, STATIC_TOKEN, '{not-json')).status).toBe(400);

    // HTTP method & preflight guards
    expect((await app(new Request(`${ISSUER}/mcp`, { method: 'OPTIONS', headers: { Origin: 'https://gemini.google.com' } }))).status).toBe(204);
    expect((await app(new Request(`${ISSUER}/mcp`, { method: 'GET', headers: { Authorization: `Bearer ${STATIC_TOKEN}` } }))).status).toBe(405);
    expect((await app(new Request(`${ISSUER}/mcp`, { method: 'DELETE', headers: { Authorization: `Bearer ${STATIC_TOKEN}` } }))).status).toBe(204);

    // Brute-force lockout after 5 bad passwords on pre-registered client
    const authUrl = `${ISSUER}/oauth/authorize?response_type=code&client_id=gemini-enterprise&redirect_uri=${encodeURIComponent(ENTERPRISE_REDIRECT)}`;
    const getPage = await app(new Request(authUrl));
    let csrfCookie = (getPage.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    let csrfToken = (await getPage.text()).match(/name="csrf_token" value="([^"]+)"/)?.[1] ?? '';

    for (let i = 0; i < 5; i += 1) {
      const attempt = await postForm(
        app,
        '/oauth/authorize',
        {
          csrf_token: csrfToken,
          client_id: 'gemini-enterprise',
          redirect_uri: ENTERPRISE_REDIRECT,
          response_type: 'code',
          scope: 'notes:read notes:write',
          action: 'approve',
          password: 'wrong-password',
        },
        { Cookie: csrfCookie },
      );
      expect(attempt.status).toBe(401);
      csrfCookie = (attempt.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
      csrfToken = (await attempt.text()).match(/name="csrf_token" value="([^"]+)"/)?.[1] ?? '';
    }

    // 6th attempt locked out (429) even with correct password
    expect(
      (
        await postForm(
          app,
          '/oauth/authorize',
          {
            csrf_token: csrfToken,
            client_id: 'gemini-enterprise',
            redirect_uri: ENTERPRISE_REDIRECT,
            response_type: 'code',
            scope: 'notes:read notes:write',
            action: 'approve',
            password: OWNER_PW,
          },
          { Cookie: csrfCookie },
        )
      ).status,
    ).toBe(429);

    // After 16 minutes, lockout clears and valid password succeeds
    clockMs += 16 * 60 * 1000;
    const recovered = await postForm(
      app,
      '/oauth/authorize',
      {
        csrf_token: csrfToken,
        client_id: 'gemini-enterprise',
        redirect_uri: ENTERPRISE_REDIRECT,
        response_type: 'code',
        scope: 'notes:read notes:write',
        action: 'approve',
        password: OWNER_PW,
      },
      { Cookie: csrfCookie },
    );
    expect(recovered.status).toBe(302);
  });
});
