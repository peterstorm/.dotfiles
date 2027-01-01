// ─── Google Drive adapter: OAuth refresh, folder and file calls ────────────────
//
// Every reply is wire data: JSON of unknown shape, checked before use. Infrastructure
// failures throw; the shell lets them end the run (exit non-zero) rather than swallow them.

export type DriveCreds = Readonly<{ clientId: string; clientSecret: string; refreshToken: string }>;

export type DriveFile = Readonly<{ id: string; name: string; mimeType: string }>;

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

const asFileList = (raw: unknown): DriveFile[] => {
  if (!isRecord(raw) || !Array.isArray(raw.files)) throw new Error('drive: no file list in the reply');
  return raw.files.map(asFile);
};

/** `q` strings: backslash and quote are the only escapes Drive's query grammar has. */
const q = (value: string): string => value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

const escapeQuery = (value: string): string => encodeURIComponent(value);

const FOLDER_MIME = 'application/vnd.google-apps.folder';
const DOC_MIME = 'application/vnd.google-apps.document';
export const MARKDOWN_MIME = 'text/markdown';

export const makeDrive = (creds: DriveCreds) => {
  let accessToken: string | null = null;
  let expiresAt = 0;

  const refresh = async (): Promise<string> => {
    const response = await fetch('https://oauth2.googleapis.com/token', {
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
    try {
      body = await response.json();
    } catch {
      // unread-failure: token error body not json
    }
    if (!response.ok || !isRecord(body) || typeof body.access_token !== 'string') {
      const reason =
        isRecord(body) && typeof body.error_description === 'string'
          ? body.error_description
          : `HTTP ${response.status}`;
      throw new Error(`drive auth: ${reason}`);
    }
    accessToken = body.access_token;
    expiresAt = Date.now() + (typeof body.expires_in === 'number' ? body.expires_in : 3600) * 1000;
    return accessToken;
  };

  const token = async (): Promise<string> =>
    accessToken !== null && Date.now() < expiresAt - 60_000 ? accessToken : refresh();

  /** One authenticated request; a 401 from an expired token refreshes once and repeats. */
  const request = async (path: string, init: RequestInit = {}, retry = true): Promise<Response> => {
    const headers = new Headers(init.headers);
    headers.set('authorization', `Bearer ${await token()}`);
    const response = await fetch(`https://www.googleapis.com${path}`, { ...init, headers });
    if (response.status === 401 && retry) {
      await refresh();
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
      const body = await json('list', await request(`/drive/v3/files?${params}`));
      files.push(...asFileList(body));
      const next = isRecord(body) && typeof body.nextPageToken === 'string' ? body.nextPageToken : undefined;
      pageToken = next;
    } while (pageToken !== undefined);
    return files;
  };

  const findFolder = async (name: string, parentId: string): Promise<string | null> => {
    const params = new URLSearchParams({
      q: `name = '${q(name)}' and mimeType = '${FOLDER_MIME}' and trashed = false and '${q(parentId)}' in parents`,
      fields: 'files(id)',
      pageSize: '1',
    });
    const body = await json('findFolder', await request(`/drive/v3/files?${params}`));
    if (!isRecord(body) || !Array.isArray(body.files)) throw new Error('drive findFolder: no file list');
    const first = body.files[0];
    return isRecord(first) && typeof first.id === 'string' ? first.id : null;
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

  /** The folder's id, created if it does not exist yet: crash-safe twice over. */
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
    if (!response.ok) throw await failure('replaceContent', response);
    await response.body?.cancel();
  };

  /** Move a file between Drive folders. */
  const moveFile = async (id: string, fromParentId: string, toParentId: string): Promise<void> => {
    const params = new URLSearchParams({ addParents: toParentId, removeParents: fromParentId, fields: 'id' });
    const response = await request(`/drive/v3/files/${encodeURIComponent(id)}?${params}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    if (!response.ok) throw await failure('move', response);
    await response.body?.cancel();
  };

  /** Put a file in the Drive trash. Deleting a mirror note must never destroy data outright. */
  const trashFile = async (id: string): Promise<void> => {
    const response = await request(`/drive/v3/files/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ trashed: true }),
    });
    if (!response.ok) throw await failure('trash', response);
    await response.body?.cancel();
  };

  /** The text of a Google Doc. Markdown if Drive exports it, else plain text. */
  const exportDoc = async (id: string): Promise<string> => {
    const attempt = async (mime: string): Promise<Response> =>
      request(`/drive/v3/files/${encodeURIComponent(id)}/export?mimeType=${escapeQuery(mime)}`);
    let response = await attempt(MARKDOWN_MIME);
    if (response.status === 400) response = await attempt('text/plain');
    if (!response.ok) throw await failure('export', response);
    return response.text();
  };

  /** The bytes of a non-Google file as UTF-8 text. */
  const downloadText = async (id: string): Promise<string> => {
    const response = await request(`/drive/v3/files/${encodeURIComponent(id)}?alt=media`);
    if (!response.ok) throw await failure('download', response);
    return response.text();
  };

  return {
    listFolder,
    findFolder,
    createFolder,
    ensureFolder,
    createMarkdown,
    replaceContent,
    moveFile,
    trashFile,
    exportDoc,
    downloadText,
    isFolder: (file: DriveFile): boolean => file.mimeType === FOLDER_MIME,
    isDoc: (file: DriveFile): boolean => file.mimeType === DOC_MIME,
  };
};

export type Drive = ReturnType<typeof makeDrive>;
