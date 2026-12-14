/**
 * sandbox-images: make the sandbox's per-task images present in the HOST
 * Docker daemon, by digest, before artex-runner starts.
 *
 * Why it exists: artex-runner never pulls. It creates each task's worker and
 * egress-proxy containers from images already in the daemon, and a missing
 * image is a refused task. The images are private GHCR packages, so something
 * holding the GHCR credential has to pull them into the host daemon. This
 * runs as the artex pod's first init container, on the panel image (which
 * ships node), with the docker socket and the namespace's existing
 * ghcr-pull-secret: no host-side copy of the credential, no NixOS unit, and
 * the digests are written once, in deployment.yaml, beside the runner env
 * that names them.
 *
 * Idempotent: an image already present by digest is left alone, so every pod
 * start re-asserts presence (a pruned image comes back). Fail closed: a ref
 * that is not one of our digest-pinned GHCR images, an unreadable credential,
 * a pull error or an image still absent after the pull exits 1, and the pod
 * does not start.
 *
 * Guarded by tests/artex-repair-regression.test.mjs (group.artex-sandbox-images).
 */
import http from "node:http";
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ok = (value) => ({ ok: true, value });
const err = (error) => ({ ok: false, error });

const REGISTRY = "ghcr.io";
const IMAGE_REF = /^(ghcr\.io\/peterstorm\/artex-[a-z0-9-]+)@(sha256:[0-9a-f]{64})$/;

// --- functional core ---------------------------------------------------------

/** An image the runner may launch: one of our GHCR packages, by digest. */
export function parseImageRef(raw) {
  const m = typeof raw === "string" ? raw.match(IMAGE_REF) : null;
  return m
    ? ok({ ref: raw, repository: m[1], digest: m[2] })
    : err(`not a digest-pinned ghcr.io/peterstorm/artex-* image: ${JSON.stringify(raw)}`);
}

/** username/password of one auths entry: explicit fields, else the base64
 *  "user:pass" `auth` field; undefined when neither is complete. */
function credentialOf(entry) {
  if (typeof entry.username === "string" && typeof entry.password === "string") {
    return { username: entry.username, password: entry.password };
  }
  if (typeof entry.auth !== "string") return undefined;
  const decoded = Buffer.from(entry.auth, "base64").toString("utf8");
  const colon = decoded.indexOf(":");
  return colon > 0 ? { username: decoded.slice(0, colon), password: decoded.slice(colon + 1) } : undefined;
}

/** The registry credential from a kubernetes.io/dockerconfigjson document,
 *  in the shape the Engine API's X-Registry-Auth header carries. */
export function parseRegistryAuth(text, registry = REGISTRY) {
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    return err(`docker config is not JSON: ${e.message}`);
  }
  const entry = doc?.auths?.[registry];
  if (entry === null || typeof entry !== "object") return err(`docker config has no auths entry for ${registry}`);
  const credential = credentialOf(entry);
  return credential && credential.username !== "" && credential.password !== ""
    ? ok({ ...credential, serveraddress: registry })
    : err(`the ${registry} entry carries no username and password`);
}

/** X-Registry-Auth: the credential as URL-safe base64 JSON. */
export const registryAuthHeader = (auth) => Buffer.from(JSON.stringify(auth)).toString("base64url");

/** The verdict of /images/create's progress stream. The daemon answers 200 as
 *  soon as the pull starts and reports a failed pull INSIDE the stream, as a
 *  JSON line with `error`/`errorDetail`; an unreadable line is a failure too. */
export function pullStreamOutcome(text) {
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return err(`unreadable pull progress line: ${line.slice(0, 200)}`);
    }
    const failure = message?.errorDetail?.message ?? message?.error;
    if (failure) return err(String(failure));
  }
  return ok(undefined);
}

/** Whether an image-inspect document is the image pinned by `image`. */
export const holdsDigest = (inspect, image) =>
  Array.isArray(inspect?.RepoDigests) && inspect.RepoDigests.includes(image.ref);

// --- imperative shell ----------------------------------------------------------

/** The docker port: one Engine API request over the daemon's unix socket,
 *  answered as { status, body }. */
export const dockerOverSocket = (socketPath) => ({ method, path, headers = {} }) =>
  new Promise((resolve, reject) => {
    const request = http.request({ socketPath, method, path, headers: { Host: "docker", ...headers } }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => resolve({ status: response.statusCode, body: Buffer.concat(chunks).toString("utf8") }));
      response.on("error", reject);
    });
    request.on("error", reject);
    request.end();
  });

/** Whether the daemon holds `image` by its digest. */
async function present(docker, image) {
  const res = await docker({ method: "GET", path: `/images/${image.ref}/json` });
  if (res.status === 404) return ok(false);
  if (res.status !== 200) return err(`inspect ${image.ref}: HTTP ${res.status} ${res.body.slice(0, 200)}`);
  try {
    return ok(holdsDigest(JSON.parse(res.body), image));
  } catch {
    return err(`inspect ${image.ref}: the daemon's answer is not JSON`);
  }
}

/** Present already, or pulled now and then seen by digest: the image's
 *  outcome as "present" | "pulled", or why it is not in the daemon. */
export async function ensureImage(docker, auth, image) {
  const before = await present(docker, image);
  if (!before.ok) return before;
  if (before.value) return ok("present");
  const query = new URLSearchParams({ fromImage: image.repository, tag: image.digest });
  const pull = await docker({
    method: "POST",
    path: `/images/create?${query}`,
    headers: { "X-Registry-Auth": registryAuthHeader(auth) },
  });
  if (pull.status !== 200) return err(`pull ${image.ref}: HTTP ${pull.status} ${pull.body.slice(0, 200)}`);
  const streamed = pullStreamOutcome(pull.body);
  if (!streamed.ok) return err(`pull ${image.ref}: ${streamed.error}`);
  const after = await present(docker, image);
  if (!after.ok) return after;
  return after.value ? ok("pulled") : err(`pull ${image.ref} finished, yet the daemon does not hold that digest`);
}

/** Every configured image ensured, in order; the first failure ends the run. */
export async function run({ env, readFile, docker, log }) {
  const refs = [env.ARTEX_WORKER_IMAGE, env.ARTEX_EGRESS_PROXY_IMAGE].map(parseImageRef);
  const refused = refs.filter((r) => !r.ok).map((r) => r.error);
  if (refused.length > 0) return err(refused.join("; "));
  let configText;
  try {
    configText = readFile(env.GHCR_DOCKER_CONFIG);
  } catch (e) {
    return err(`cannot read the GHCR docker config ${env.GHCR_DOCKER_CONFIG}: ${e.message}`);
  }
  const auth = parseRegistryAuth(configText);
  if (!auth.ok) return auth;
  for (const { value: image } of refs) {
    const outcome = await ensureImage(docker, auth.value, image);
    if (!outcome.ok) return outcome;
    log(`[sandbox-images] ${outcome.value}: ${image.ref}`);
  }
  return ok(undefined);
}

// Entry point. Compared by real path: a ConfigMap mount reaches this file
// through a symlink, and node resolves the main module's symlinks, so a plain
// URL comparison would silently skip the run and exit 0.
const invokedDirectly =
  process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  const result = await run({
    env: process.env,
    readFile: (file) => readFileSync(file, "utf8"),
    docker: dockerOverSocket(process.env.DOCKER_SOCK ?? "/var/run/docker.sock"),
    log: (line) => console.log(line),
  });
  if (!result.ok) {
    console.error(`[sandbox-images] FAIL: ${result.error}`);
    process.exit(1);
  }
}
