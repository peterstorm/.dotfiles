// ─── Google Drive adapter: OAuth refresh and the calls behind the DrivePort ────
//
// Every reply is wire data: JSON of unknown shape, checked before use. Infrastructure
// failures throw; the shell lets them end the run (exit non-zero) rather than swallow them.

import { type DriveFile, type DrivePort, type ExportedDoc } from './core.ts';

export type DriveCreds = Readonly<{ clientId: string; clientSecret: string; refreshToken: string }>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const asFile = (raw: unknown): DriveFile => {
  if (
    !isRecord(raw) ||
    typeof raw.id !== 'string' ||
    typeof raw.name !== 'string' ||
    typeof raw.mimeType !== 'string'
  ) {
    throw new Error(`drive: unexpected file shape: ${JSON.stringify(raw).slice(0, 200)}`);
  }
  return { id: raw.id, name: raw.name, mimeType: raw.mimeType };
};

/** One page of a list reply, both fields validated where the reply is read. */
const asFilePage = (raw: unknown): { files: DriveFile[]; nextPageToken: string | undefined } => {
  if (!isRecord(raw) || !Array.isArray(raw.files)) throw new Error('drive: no file list in the reply');
  const next = typeof raw.nextPageToken === 'string' ? raw.nextPageToken : undefined;
  return { files: raw.files.map(asFile), nextPageToken: next };
};

/** `q` strings: backslash and quote are the only escapes Drive's query grammar has. */
const q = (value: string): string => value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

const FOLDER_MIME = 'application/vnd.google-apps.folder';
const MARKDOWN_MIME = 'text/markdown';

export const makeDrive = (creds: DriveCreds, fetchImpl: typeof fetch = fetch): DrivePort => {
  let accessToken: string | null = null;
  let expiresAt = 0;
  let refreshInFlight: Promise<string> | null = null;

  const doRefresh = async (): Promise<string> => {
    const response = await fetchImpl('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        refresh_token: creds.refreshToken,
        grant_type: 'refresh_token',
      }),
    });
    let body: unknown = null;
    let unreadable: string | null = null;
    try {
      body = await response.json();
    } catch (cause) {
      unreadable = `unreadable token reply: ${cause instanceof Error ? cause.message : String(cause)}`;
    }
    if (!response.ok || !isRecord(body) || typeof body.access_token !== 'string') {
      const reason =
        isRecord(body) && typeof body.error_description === 'string'
          ? body.error_description
          : isRecord(body) && typeof body.error === 'string'
            ? body.error
            : unreadable ?? `HTTP ${response.status}`;
      throw new Error(`drive auth: ${reason}`);
    }
    accessToken = body.access_token;
    expiresAt = Date.now() + (typeof body.expires_in === 'number' ? body.expires_in : 3600) * 1000;
    return accessToken;
  };

  /** One token refresh at a time: the upload pool has up to six requests waiting on it. */
  const refresh = (): Promise<string> => {
    if (refreshInFlight !== null) return refreshInFlight;
    const started = doRefresh().finally(() => {
      refreshInFlight = null;
    });
    refreshInFlight = started;
    return started;
  };

  const token = async (): Promise<string> =>
    accessToken !== null && Date.now() < expiresAt - 60_000 ? accessToken : refresh();

  /** One authenticated request; a 401 from an expired token refreshes once and repeats. */
  const request = async (path: string, init: RequestInit = {}, retry = true): Promise<Response> => {
    const headers = new Headers(init.headers);
    const bearer = await token();
    headers.set('authorization', `Bearer ${bearer}`);
    const response = await fetchImpl(`https://www.googleapis.com${path}`, { ...init, headers });
    if (response.status === 401 && retry) {
      await response.body?.cancel();
      // Another request may have rotated the token while this one was in flight.
      if (accessToken === bearer) await refresh();
      return request(path, init, false);
    }
    return response;
  };

  const failure = async (what: string, response: Response): Promise<Error> => {
    let text = '';
    try {
      text = await response.text();
    } catch {
      // unread-failure: error body unreadable stream
    }
    let reason = `HTTP ${response.status}`;
    try {
      const parsed: unknown = JSON.parse(text);
      if (isRecord(parsed) && isRecord(parsed.error) && typeof parsed.error.message === 'string') {
        reason = `${response.status} ${parsed.error.message.slice(0, 200)}`;
      }
    } catch {
      // unread-failure: error body not json
    }
    return new Error(`drive ${what}: ${reason}`);
  };

  const json = async (what: string, response: Response): Promise<unknown> => {
    if (!response.ok) throw await failure(what, response);
    return response.json();
  };

  /** A successful write the caller does not read: drop the body, so the connection can be reused. */
  const expectOk = async (what: string, response: Response): Promise<void> => {
    if (!response.ok) throw await failure(what, response);
    await response.body?.cancel();
  };

  /** Files directly inside [folderId], without trash, across pages. */
  const listFolder = async (folderId: string): Promise<DriveFile[]> => {
    const files: DriveFile[] = [];
    let pageToken: string | undefined;
    do {
      const params = new URLSearchParams({
        q: `'${q(folderId)}' in parents and trashed = false`,
        fields: 'nextPageToken,files(id,name,mimeType)',
        pageSize: '1000',
        ...(pageToken === undefined ? {} : { pageToken }),
      });
      const page = asFilePage(await json('list', await request(`/drive/v3/files?${params}`)));
      files.push(...page.files);
      pageToken = page.nextPageToken;
    } while (pageToken !== undefined);
    return files;
  };

  const findFolder = async (name: string, parentId: string): Promise<string | null> => {
    const params = new URLSearchParams({
      q: `name = '${q(name)}' and mimeType = '${FOLDER_MIME}' and trashed = false and '${q(parentId)}' in parents`,
      fields: 'files(id,name,mimeType)',
      pageSize: '1',
    });
    const page = asFilePage(await json('findFolder', await request(`/drive/v3/files?${params}`)));
    const first = page.files[0];
    return first === undefined ? null : first.id;
  };

  const createFolder = async (name: string, parentId: string): Promise<string> => {
    const body = await json(
      'createFolder',
      await request('/drive/v3/files?fields=id', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parentId] }),
      }),
    );
    if (!isRecord(body) || typeof body.id !== 'string') throw new Error('drive createFolder: no id');
    return body.id;
  };

  /** The folder id: found by name under [parentId] first, so a folder an interrupted run made is reused; created only when absent. */
  const ensureFolder = async (name: string, parentId: string): Promise<string> =>
    (await findFolder(name, parentId)) ?? (await createFolder(name, parentId));

  /** Upload [content] as a new markdown file named [name] inside [parentId]; returns its id. */
  const createMarkdown = async (name: string, parentId: string, content: string): Promise<string> => {
    const boundary = `----notes-drive-${Math.random().toString(16).slice(2)}`;
    const metadata = JSON.stringify({ name, parents: [parentId], mimeType: MARKDOWN_MIME });
    const body = [
      `--${boundary}`,
      'Content-Type: application/json; charset=UTF-8',
      '',
      metadata,
      `--${boundary}`,
      `Content-Type: ${MARKDOWN_MIME}`,
      '',
      content,
      `--${boundary}--`,
      '',
    ].join('\r\n');
    const response = await request('/upload/drive/v3/files?uploadType=multipart&fields=id', {
      method: 'POST',
      headers: { 'content-type': `multipart/related; boundary=${boundary}` },
      body,
    });
    const created = await json('create', response);
    if (!isRecord(created) || typeof created.id !== 'string') throw new Error('drive create: no id');
    return created.id;
  };

  /** Replace the bytes of an existing markdown file, keeping its id (and with it any shared links). */
  const replaceContent = async (id: string, content: string): Promise<void> => {
    const response = await request(`/upload/drive/v3/files/${encodeURIComponent(id)}?uploadType=media`, {
      method: 'PATCH',
      headers: { 'content-type': MARKDOWN_MIME },
      body: content,
    });
    await expectOk('replaceContent', response);
  };

  /** Move a file between Drive folders. */
  const moveFile = async (id: string, fromParentId: string, toParentId: string): Promise<void> => {
    const params = new URLSearchParams({ addParents: toParentId, removeParents: fromParentId, fields: 'id' });
    const response = await request(`/drive/v3/files/${encodeURIComponent(id)}?${params}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    await expectOk('move', response);
  };

  /** Put a file in the Drive trash. Deleting a mirror note must never destroy data outright. */
  const trashFile = async (id: string): Promise<void> => {
    const response = await request(`/drive/v3/files/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ trashed: true }),
    });
    await expectOk('trash', response);
  };

  /** A Google Doc exported for the vault: markdown if Drive exports it, else the text/plain fallback. */
  const exportDoc = async (id: string): Promise<ExportedDoc> => {
    const attempt = async (mime: string): Promise<Response> =>
      request(`/drive/v3/files/${encodeURIComponent(id)}/export?mimeType=${encodeURIComponent(mime)}`);
    let format: ExportedDoc['format'] = 'markdown';
    let response = await attempt(MARKDOWN_MIME);
    if (response.status === 400) {
      await response.body?.cancel();
      format = 'plain';
      response = await attempt('text/plain');
    }
    if (!response.ok) throw await failure('export', response);
    return { format, text: await response.text() };
  };

  /** The bytes of a non-Google file as UTF-8 text. */
  const downloadText = async (id: string): Promise<string> => {
    const response = await request(`/drive/v3/files/${encodeURIComponent(id)}?alt=media`);
    if (!response.ok) throw await failure('download', response);
    return response.text();
  };

  return {
    listFolder,
    ensureFolder,
    createMarkdown,
    replaceContent,
    moveFile,
    trashFile,
    exportDoc,
    downloadText,
  };
};
