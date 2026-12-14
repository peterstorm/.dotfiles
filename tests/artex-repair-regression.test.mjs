/**
 * Repair-regression check for the ARTEX audit-bond delivery
 * (review run artex-commits-review-1).
 *
 * Group `group.artex-clean-worktree-guard` (finding silent-failure-hunter-1):
 * the build script's clean-worktree assert must treat a FAILED git status
 * probe as a loud refusal, never as "clean" (the old `-z ""` inversion).
 * Historical RED: case 3 exits 0 silently against the pre-fix script.
 *
 * Group `group.artex-image-digest-pin` (finding architecture-tech-lead-1):
 * the deployment's artex image reference must pin the digest, so a GHCR
 * re-push of the mutable tag cannot silently replace the audited build.
 * Historical RED: case 4 fails against the pre-fix tag reference.
 *
 * Group `group.artex-audited-identity` (v0.7.0 upgrade, 2026-11-24): the
 * audited tag+sha is written ONLY in the build script; the workflow carries
 * no copy of it, so a version bump cannot leave a stale identity behind.
 *
 * Group `group.artex-secret-key-from-sops` (v0.7.0 upgrade): the at-rest
 * encryption key comes from the sops secret, never from the artex-data PVC
 * that the rollback path deletes.
 *
 * Group `group.artex-pg-loopback-auth` (v0.7.1 audit, 2026-12-14): the
 * postgres sidecar's pg_hba is ours, not initdb's. initdb writes `host …
 * 127.0.0.1/32 trust`; the panel shares the pod's loopback, so any agent
 * process there got a password-less superuser session. The first rule
 * matching the panel's real connection (TCP, the user/db the deployment
 * creates) must demand scram-sha-256, every TCP rule must too, and the file
 * must be the one postgres loads (hba_file), so a PGDATA re-init on the
 * rollback path cannot bring initdb's trust back. The pod also mounts no
 * service-account token: an agent shell has no use for a k8s API credential.
 * Historical RED: all four cases fail against the initdb-default manifests.
 *
 * Group `group.artex-sandbox-base-pin` (v0.7.1 upgrade): the sandbox images'
 * undigested `FROM debian:bookworm-slim` is bound to the one digest the
 * audited Dockerfile pins; zero or several digests refuse the build.
 *
 * Group `group.artex-sandbox-topology` (v0.7.1 upgrade, topology A): the
 * panel runs agent commands through artex-runner, a loopback-only native
 * sidecar; only the runner and the image puller mount the docker socket;
 * every ghcr image is a digest pin of one of the four audited images; the
 * runner's host roots are the data volume's fixed host directory; homelab's
 * Docker address pools (evaluated NixOS config) hold at least 256 per-task
 * networks clear of k3s and the LAN — the runner keeps one per task.
 *
 * Group `group.artex-sandbox-images` (v0.7.1 upgrade): the init container
 * that makes the worker and egress-proxy images present in the host daemon.
 * Its core (ref, credential and pull-stream parsing) is tested as pure
 * functions; its shell against a fake daemon on a real unix socket.
 *
 * Runs under the enrolled manifest check:
 *   node --test --test-reporter=junit \
 *     --test-reporter-destination=.loom/completion-reports/artex-repair-regression.xml \
 *     tests/artex-repair-regression.test.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import { BlockList, isIP } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseYamlSubset } from "./lib/yaml-subset.mjs";
import {
  dockerOverSocket,
  ensureImage,
  parseImageRef,
  parseRegistryAuth,
  pullStreamOutcome,
  run as runSandboxImages,
} from "../k8s/argocd-homelab/artex/sandbox-images.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(repoRoot, "scripts/artex/build-artex-image.sh");
const DEPLOYMENT = path.join(repoRoot, "k8s/argocd-homelab/artex/deployment.yaml");
const WORKFLOW = path.join(repoRoot, ".github/workflows/build-artex-image.yml");
const SECRETS = path.join(repoRoot, "k8s/argocd-homelab/artex/secrets.enc.yaml");
const PG_HBA = path.join(repoRoot, "k8s/argocd-homelab/artex/pg_hba.conf");
const KUSTOMIZATION = path.join(repoRoot, "k8s/argocd-homelab/artex/kustomization.yaml");
const SANDBOX_IMAGES = path.join(repoRoot, "k8s/argocd-homelab/artex/sandbox-images.mjs");

const digestOf = (seed) => `sha256:${seed.repeat(64).slice(0, 64)}`;
const PINNED_BASE = `debian:bookworm-slim@${digestOf("ab")}`;

/** One fixture git repo at tag v0.7.0 holding `files` (default: a
 *  Dockerfile with one pinned debian base); returns its absolute path. */
function makeFixture(files = { Dockerfile: `FROM ${PINNED_BASE} AS tools\n` }) {
  const dir = mkdtempSync(path.join(tmpdir(), "artex-fixture-"));
  const run = (args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  run(["init", "--quiet"]);
  run(["config", "user.email", "repair-test@example.invalid"]);
  run(["config", "user.name", "repair-test"]);
  writeFileSync(path.join(dir, "README.md"), "# fixture\n");
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text);
  run(["add", "."]);
  run(["commit", "--quiet", "-m", "fixture"]);
  run(["tag", "v0.7.0"]);
  return dir;
}

/** Run the script's provenance assert block only (no docker), in a fixture. */
function runAssert(src) {
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: src, encoding: "utf8" }).trim();
  return spawnSync("bash", [SCRIPT], {
    encoding: "utf8",
    env: {
      ...process.env,
      ARTX_SRC: src,
      ARTX_ASSERT_ONLY: "1",
      ARTX_EXPECTED_TAG: "v0.7.0",
      ARTX_EXPECTED_SHA: head,
    },
  });
}

test("provenance assert block passes a clean audited-tag worktree", () => {
  const dir = makeFixture();
  try {
    const r = runAssert(dir);
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    assert.match(r.stdout, /provenance: .* = the audited checkout/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("provenance assert block refuses a dirty worktree by name", () => {
  const dir = makeFixture();
  try {
    writeFileSync(path.join(dir, "README.md"), "# fixture, edited\n");
    const r = runAssert(dir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /FAIL: .* has uncommitted changes/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("provenance assert block refuses when the git status probe fails (corrupt index)", () => {
  const dir = makeFixture();
  try {
    // Precondition of the fixture: tag+sha probes succeed while status cannot run.
    execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" });
    writeFileSync(path.join(dir, ".git", "index"), "not-a-real-index-file\n");
    const status = spawnSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf8" });
    assert.notEqual(status.status, 0, "fixture precondition: git status must fail on a corrupt index");
    const r = runAssert(dir);
    assert.equal(r.status, 1, `a failed cleanliness probe must refuse the build (stderr: ${r.stderr})`);
    assert.match(r.stderr, /FAIL: cannot verify .* is clean: git status failed/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- the deployment, parsed -------------------------------------------------

/** The artex pod spec, parsed from deployment.yaml. */
function loadPodSpec() {
  const parsed = parseYamlSubset(readFileSync(DEPLOYMENT, "utf8"));
  assert.ok(parsed.ok, `deployment.yaml must parse: ${parsed.error}`);
  return parsed.value.spec.template.spec;
}

/** Every container of the pod, init containers first, by name. */
function containersByName(pod) {
  const all = [...(pod.initContainers ?? []), ...(pod.containers ?? [])];
  return new Map(all.map((c) => [c.name, c]));
}

/** One container, which must exist. */
function containerOf(pod, name) {
  const c = containersByName(pod).get(name);
  assert.ok(c, `the pod must have a ${name} container`);
  return c;
}

/** A container's env as name → { value } | { secret: "name/key" }. */
function envOf(container) {
  return new Map(
    (container.env ?? []).map((e) => [
      e.name,
      e.valueFrom?.secretKeyRef
        ? { secret: `${e.valueFrom.secretKeyRef.name}/${e.valueFrom.secretKeyRef.key}` }
        : { value: e.value },
    ]),
  );
}

/** A plain env value, which must be set and literal. */
function envValue(container, name) {
  const entry = envOf(container).get(name);
  assert.ok(entry && "value" in entry, `${container.name} must set ${name} to a literal value`);
  return entry.value;
}

const volumeOf = (pod, name) => {
  const v = (pod.volumes ?? []).find((vol) => vol.name === name);
  assert.ok(v, `the pod must have a volume named ${name}`);
  return v;
};

const AUDITED_IMAGES = ["artex", "artex-runner", "artex-worker", "artex-egress-proxy"];
const GHCR_PIN = /^ghcr\.io\/peterstorm\/(artex(?:-runner|-worker|-egress-proxy)?)@sha256:[0-9a-f]{64}$/;

test("every ghcr image in the deployment is a digest pin of one of the four audited images", () => {
  const text = readFileSync(DEPLOYMENT, "utf8");
  // Every mention, in image: fields AND in env values that name an image for
  // the runner: a tag ref anywhere would let a re-push swap what runs.
  const refs = [...text.matchAll(/ghcr\.io\/peterstorm\/\S+/g)].map((m) => m[0]);
  for (const ref of refs) assert.match(ref, GHCR_PIN, `ghcr image reference must be a digest pin: ${ref}`);
  const named = new Set(refs.map((ref) => ref.match(GHCR_PIN)[1]));
  assert.deepEqual([...named].sort(), [...AUDITED_IMAGES].sort(), "the deployment must pin all four audited images");
  // One build: one digest per image wherever it is named.
  for (const image of AUDITED_IMAGES) {
    const pins = new Set(refs.filter((ref) => ref.match(GHCR_PIN)[1] === image));
    assert.equal(pins.size, 1, `${image} must be pinned to one digest everywhere: ${[...pins].join(", ")}`);
  }
});

test("the audited identity lives only in the build script, not in the workflow", () => {
  const script = readFileSync(SCRIPT, "utf8");
  const tag = script.match(/^TAG="\$\{ARTX_EXPECTED_TAG:-(v\d+\.\d+\.\d+)\}"$/m);
  const sha = script.match(/^FULL="\$\{ARTX_EXPECTED_SHA:-([0-9a-f]{40})\}"$/m);
  assert.ok(tag && sha, "the build script must pin a release tag and a full 40-hex sha");
  const workflow = readFileSync(WORKFLOW, "utf8");
  assert.ok(!workflow.includes(tag[1]), `workflow must not repeat the audited tag ${tag[1]}`);
  assert.ok(!workflow.includes(sha[1].slice(0, 8)), `workflow must not repeat the audited sha ${sha[1].slice(0, 8)}`);
  assert.match(workflow, /bash scripts\/artex\/build-artex-image\.sh/);
});

test("ARTEX_SECRET_KEY comes from the sops secret, not the artex-data volume", () => {
  const text = readFileSync(DEPLOYMENT, "utf8");
  assert.match(
    text,
    /- name: ARTEX_SECRET_KEY\n\s+valueFrom:\n\s+secretKeyRef:\n\s+name: artex-secrets\n\s+key: secret-key\n/,
    "ARTEX_SECRET_KEY must be wired from artex-secrets/secret-key",
  );
  // The encrypted file names its keys in clear: the key must exist there.
  assert.match(readFileSync(SECRETS, "utf8"), /^\s+secret-key: ENC\[/m);
});

// --- pg_hba: parsed, then evaluated with postgres's first-match rule --------

const ok = (value) => ({ ok: true, value });
const err = (error) => ({ ok: false, error });

const TCP_TYPES = new Set(["host", "hostssl", "hostnossl", "hostgssenc", "hostnogssenc"]);
// The panel's DSN says sslmode=disable and uses no GSS, so only these match it.
const PLAIN_TCP_TYPES = new Set(["host", "hostnossl", "hostnogssenc"]);

/** An address field: `all`, or a CIDR held as a BlockList. Hostnames and
 *  separate-mask forms are refused, not guessed at. */
function parseAddress(field) {
  if (field === "all") return ok({ kind: "all" });
  const cidr = field.match(/^(.+)\/(\d{1,3})$/);
  const family = cidr ? isIP(cidr[1]) : 0;
  if (family === 0) return err(`address ${field} is neither all nor a CIDR`);
  const list = new BlockList();
  try {
    list.addSubnet(cidr[1], Number(cidr[2]), family === 6 ? "ipv6" : "ipv4");
  } catch (e) {
    return err(`address ${field}: ${e.message}`);
  }
  return ok({ kind: "cidr", list });
}

/** pg_hba.conf text → every rule, or every line that is not a rule this guard
 *  can evaluate. An unparsable line fails the guard; it is never skipped. */
function parsePgHba(text) {
  const rules = [];
  const errors = [];
  text.split("\n").forEach((raw, index) => {
    const line = raw.replace(/#.*/, "").trim();
    if (line === "") return;
    const f = line.split(/\s+/);
    const where = `line ${index + 1} (${line})`;
    if (f[0] === "local" && f.length >= 4) {
      rules.push({ type: "local", databases: f[1].split(","), users: f[2].split(","), method: f[3] });
    } else if (TCP_TYPES.has(f[0]) && f.length >= 5) {
      const address = parseAddress(f[3]);
      if (address.ok) {
        rules.push({ type: f[0], databases: f[1].split(","), users: f[2].split(","), address: address.value, method: f[4] });
      } else {
        errors.push(`${where}: ${address.error}`);
      }
    } else {
      errors.push(`${where}: not a local or TCP rule with all its fields`);
    }
  });
  return errors.length > 0 ? err(errors) : ok(rules);
}

const namesMatch = (names, name) => names.includes("all") || names.includes(name);

/** The rule postgres applies to a plain TCP connection: the first that matches. */
function firstTcpRule(rules, { database, user, address }) {
  const family = isIP(address) === 6 ? "ipv6" : "ipv4";
  return rules.find(
    (r) =>
      PLAIN_TCP_TYPES.has(r.type) &&
      namesMatch(r.databases, database) &&
      namesMatch(r.users, user) &&
      (r.address.kind === "all" || r.address.list.check(address, family)),
  );
}

function loadPgHbaRules() {
  const parsed = parsePgHba(readFileSync(PG_HBA, "utf8"));
  assert.ok(parsed.ok, `pg_hba.conf must parse completely: ${parsed.ok ? "" : parsed.error.join("; ")}`);
  return parsed.value;
}

/** The text of one container entry of the deployment, by name. */
function containerBlock(deployment, name) {
  const block = deployment.match(new RegExp(`\\n {8}- name: ${name}\\n[\\s\\S]*?(?=\\n {8}- name: |\\n {6}volumes:)`));
  assert.ok(block, `the deployment must have a ${name} container`);
  return block[0];
}

test("the panel's loopback session to postgres must authenticate with scram-sha-256", () => {
  const deployment = readFileSync(DEPLOYMENT, "utf8");
  const user = deployment.match(/- name: POSTGRES_USER\n\s+value: (\S+)/)?.[1];
  const database = deployment.match(/- name: POSTGRES_DB\n\s+value: (\S+)/)?.[1];
  assert.ok(user && database, "the deployment must name POSTGRES_USER and POSTGRES_DB");
  const rules = loadPgHbaRules();
  for (const address of ["127.0.0.1", "::1"]) {
    const rule = firstTcpRule(rules, { database, user, address });
    assert.ok(rule, `some rule must admit ${user}@${database} from ${address}, or the panel cannot connect`);
    assert.equal(rule.method, "scram-sha-256", `the first rule for ${user}@${database} from ${address} must demand a password`);
  }
});

test("no TCP rule in the sidecar's pg_hba accepts a connection without scram-sha-256", () => {
  const weak = loadPgHbaRules().filter((r) => TCP_TYPES.has(r.type) && r.method !== "scram-sha-256");
  assert.deepEqual(weak.map((r) => `${r.type} ${r.method}`), [], "every TCP rule must use scram-sha-256");
});

test("postgres loads the repo's pg_hba from the generated ConfigMap, not initdb's", () => {
  assert.match(
    readFileSync(KUSTOMIZATION, "utf8"),
    /configMapGenerator:\n\s+- name: artex-pg-hba\n\s+files:\n\s+- pg_hba\.conf\n/,
    "kustomize must generate ConfigMap artex-pg-hba from pg_hba.conf",
  );
  const deployment = readFileSync(DEPLOYMENT, "utf8");
  const postgres = containerBlock(deployment, "postgres");
  const hbaFile = postgres.match(/args: \["-c", "hba_file=(\/\S+)\/pg_hba\.conf"\]/)?.[1];
  assert.ok(hbaFile, "the postgres container must start with -c hba_file=<dir>/pg_hba.conf");
  const mount = postgres.match(new RegExp(`- name: (\\S+)\\n\\s+mountPath: ${hbaFile}\\n\\s+readOnly: true(?:\\n|$)`));
  assert.ok(mount, `${hbaFile} must be a read-only volume mount in the postgres container`);
  assert.match(
    deployment,
    new RegExp(`\\n {8}- name: ${mount[1]}\\n\\s+configMap:\\n\\s+name: artex-pg-hba\\n`),
    `volume ${mount[1]} must be ConfigMap artex-pg-hba`,
  );
});

test("the artex pod mounts no service-account token", () => {
  assert.match(
    readFileSync(DEPLOYMENT, "utf8"),
    /\n {4}spec:\n(?: {6}.*\n|\s*\n)*? {6}automountServiceAccountToken: false\n/,
    "the pod spec must set automountServiceAccountToken: false",
  );
});

// --- group.artex-sandbox-base-pin ---------------------------------------------

test("the sandbox base pin is the one debian digest the audited Dockerfile pins", () => {
  const dir = makeFixture({
    Dockerfile: `FROM ${PINNED_BASE} AS tools\nFROM python:3.12-slim@${digestOf("cd")}\n`,
    "Dockerfile.worker": "FROM debian:bookworm-slim\n",
  });
  try {
    const r = runAssert(dir);
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    assert.match(r.stdout, new RegExp(`^base pin: ${PINNED_BASE} `, "m"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

for (const [label, files, found] of [
  ["no digest", { Dockerfile: "FROM debian:bookworm-slim\n" }, 0],
  ["two digests", { Dockerfile: `FROM ${PINNED_BASE}\n`, "Dockerfile.runner": `FROM debian:bookworm-slim@${digestOf("ef")}\n` }, 2],
]) {
  test(`the build refuses an audited checkout whose Dockerfiles pin debian with ${label}`, () => {
    const dir = makeFixture(files);
    try {
      const r = runAssert(dir);
      assert.equal(r.status, 1, `stdout: ${r.stdout}`);
      assert.match(r.stderr, new RegExp(`FAIL: the audited Dockerfiles must pin debian:bookworm-slim to exactly one digest \\(found ${found}\\)`));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

// --- group.artex-sandbox-topology ---------------------------------------------

test("the panel runs agent commands through the runner sidecar on loopback", () => {
  const pod = loadPodSpec();
  const panel = containerOf(pod, "artex");
  const runner = containerOf(pod, "runner");
  assert.ok((pod.initContainers ?? []).includes(runner), "the runner must be an init container (native sidecar)");
  assert.equal(runner.restartPolicy, "Always", "the runner must be a native sidecar: restartPolicy Always");
  assert.ok(runner.startupProbe, "the runner must have a startup probe, so the panel starts after it is healthy");

  assert.equal(envValue(panel, "ARTEX_SANDBOX"), "required");
  const url = new URL(envValue(panel, "ARTEX_RUNNER_URL"));
  assert.equal(url.hostname, "127.0.0.1", "the panel must reach the runner on loopback");
  assert.equal(envValue(runner, "ARTEX_RUNNER_ADDR"), `127.0.0.1:${url.port}`, "the runner must listen on loopback only, on the panel's port");

  for (const c of [panel, runner]) {
    assert.deepEqual(envOf(c).get("ARTEX_RUNNER_TOKEN"), { secret: "artex-secrets/runner-token" }, `${c.name}'s runner token must come from sops`);
  }
  assert.match(readFileSync(SECRETS, "utf8"), /^\s+runner-token: ENC\[/m, "secrets.enc.yaml must carry runner-token");
});

test("only the runner and the image puller mount the docker socket", () => {
  const pod = loadPodSpec();
  const socketVolumes = (pod.volumes ?? []).filter((v) => v.hostPath?.path === "/var/run/docker.sock");
  assert.equal(socketVolumes.length, 1, "exactly one volume may be the docker socket");
  assert.equal(socketVolumes[0].hostPath.type, "Socket");
  const holders = [...containersByName(pod).values()]
    .filter((c) => (c.volumeMounts ?? []).some((m) => m.name === socketVolumes[0].name))
    .map((c) => c.name)
    .sort();
  assert.deepEqual(holders, ["runner", "sandbox-images"], "the panel and postgres must never mount the docker socket");
});

test("the runner's host roots are the data volume's fixed host directory", () => {
  const pod = loadPodSpec();
  const data = volumeOf(pod, "data");
  assert.equal(data.hostPath?.type, "Directory", "the data volume must be a hostPath of type Directory (a missing migration fails the pod)");
  const hostDir = data.hostPath.path;
  const runner = containerOf(pod, "runner");
  const panel = containerOf(pod, "artex");
  const panelData = (panel.volumeMounts ?? []).find((m) => m.name === "data" && m.subPath === undefined);
  assert.ok(panelData, "the panel must mount the whole data volume");

  for (const [own, host, sub] of [
    ["ARTEX_WORKSPACE_ROOT", "ARTEX_HOST_WORKSPACE_ROOT", "tasks"],
    ["ARTEX_AUDIT_ROOT", "ARTEX_HOST_AUDIT_ROOT", "egress-audit"],
  ]) {
    const ownPath = envValue(runner, own);
    assert.equal(envValue(runner, host), `${hostDir}/${sub}`, `${host} must be the data volume's ${sub}/`);
    const mount = (runner.volumeMounts ?? []).find((m) => m.mountPath === ownPath);
    assert.deepEqual(
      mount && { name: mount.name, subPath: mount.subPath },
      { name: "data", subPath: sub },
      `the runner's ${own} (${ownPath}) must be the data volume's ${sub}/`,
    );
    assert.equal(ownPath, `${panelData.mountPath}/${sub}`, `the panel must see ${sub}/ where the runner does`);
  }
});

test("the image puller and the runner name the same worker and proxy images, the puller on the panel image", () => {
  const pod = loadPodSpec();
  const puller = containerOf(pod, "sandbox-images");
  const runner = containerOf(pod, "runner");
  assert.equal(pod.initContainers[0], puller, "the puller must be the first init container, before the runner");
  for (const name of ["ARTEX_WORKER_IMAGE", "ARTEX_EGRESS_PROXY_IMAGE"]) {
    assert.ok(parseImageRef(envValue(runner, name)).ok, `the runner's ${name} must be a digest-pinned GHCR image`);
    assert.equal(envValue(puller, name), envValue(runner, name), `the puller's ${name} must be the runner's`);
  }
  // node runs on the panel image, whose toolbox gate checks node.
  assert.equal(puller.image, containerOf(pod, "artex").image, "the puller must run on the panel image");

  const script = (puller.volumeMounts ?? []).find((m) => m.name === "sandbox-images");
  assert.ok(script?.readOnly, "the script must be a read-only mount");
  assert.deepEqual(puller.command, ["node", `${script.mountPath}/sandbox-images.mjs`]);
  assert.equal(volumeOf(pod, "sandbox-images").configMap?.name, "artex-sandbox-images");
  assert.match(
    readFileSync(KUSTOMIZATION, "utf8"),
    /\n\s+- name: artex-sandbox-images\n\s+files:\n\s+- sandbox-images\.mjs\n/,
    "kustomize must generate ConfigMap artex-sandbox-images from sandbox-images.mjs",
  );

  const auth = (puller.volumeMounts ?? []).find((m) => m.name === "ghcr-auth");
  assert.ok(auth?.readOnly, "the GHCR credential must be a read-only mount");
  assert.equal(envValue(puller, "GHCR_DOCKER_CONFIG"), `${auth.mountPath}/config.json`);
  assert.deepEqual(volumeOf(pod, "ghcr-auth").secret, {
    secretName: "ghcr-pull-secret",
    items: [{ key: ".dockerconfigjson", path: "config.json" }],
  });
});

/** A CIDR as { list, network, prefix }, or an error. */
function parseCidr(raw) {
  const m = typeof raw === "string" ? raw.match(/^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/) : null;
  if (!m || isIP(m[1]) !== 4 || Number(m[2]) > 32) return err(`not an IPv4 CIDR: ${JSON.stringify(raw)}`);
  const list = new BlockList();
  list.addSubnet(m[1], Number(m[2]), "ipv4");
  return ok({ list, network: m[1], prefix: Number(m[2]) });
}

// Ranges a task network must never shadow on this host: k3s pods and
// services (Cilium routes them via cilium_host) and the LAN.
const HOST_RESERVED = ["10.42.0.0/16", "10.43.0.0/16", "192.168.0.0/24"];

test("homelab's docker address pools hold the sandbox's per-task networks, clear of k3s and the LAN", () => {
  // The evaluated NixOS config, not the .nix text: what the host would apply.
  const out = spawnSync(
    "nix",
    ["eval", "--json", ".#nixosConfigurations.homelab.config.virtualisation.docker.daemon.settings"],
    { cwd: repoRoot, encoding: "utf8" },
  );
  assert.equal(out.status, 0, `nix eval failed: ${out.stderr}`);
  const settings = JSON.parse(out.stdout);
  assert.equal(settings["live-restore"], true, "live-restore keeps containers running across the daemon restart");
  const pools = settings["default-address-pools"];
  assert.ok(Array.isArray(pools) && pools.length > 0, "homelab must set default-address-pools");
  let capacity = 0;
  for (const pool of pools) {
    const base = parseCidr(pool.base);
    assert.ok(base.ok, base.error);
    assert.ok(Number.isInteger(pool.size) && pool.size >= base.value.prefix && pool.size <= 28, `pool size /${pool.size} must fit ${pool.base} and hold a task's containers`);
    capacity += 2 ** (pool.size - base.value.prefix);
    for (const reserved of HOST_RESERVED.map((r) => parseCidr(r).value)) {
      const overlaps = base.value.list.check(reserved.network, "ipv4") || reserved.list.check(base.value.network, "ipv4");
      assert.ok(!overlaps, `pool ${pool.base} must not overlap ${reserved.network}/${reserved.prefix}`);
    }
  }
  assert.ok(capacity >= 256, `the pools must hold at least 256 task networks (have ${capacity})`);
});

// --- group.artex-sandbox-images: the core -------------------------------------

test("parseImageRef accepts our digest-pinned GHCR images and keeps their parts", () => {
  for (let i = 0; i < 200; i++) {
    const name = `artex-${randomBytes(4).toString("hex")}`;
    const digest = `sha256:${randomBytes(32).toString("hex")}`;
    const ref = `ghcr.io/peterstorm/${name}@${digest}`;
    assert.deepEqual(parseImageRef(ref), { ok: true, value: { ref, repository: `ghcr.io/peterstorm/${name}`, digest } });
  }
});

test("parseImageRef refuses tags, foreign registries and namespaces, and short digests", () => {
  const digest = digestOf("0f");
  for (const raw of [
    "ghcr.io/peterstorm/artex-worker:sha-6479ed70",
    `docker.io/peterstorm/artex-worker@${digest}`,
    `ghcr.io/someone/artex-worker@${digest}`,
    `ghcr.io/peterstorm/postgres@${digest}`,
    `ghcr.io/peterstorm/artex-worker@${digest.slice(0, -1)}`,
    `ghcr.io/peterstorm/artex-worker@${digest} `,
    undefined,
    "",
  ]) {
    assert.equal(parseImageRef(raw).ok, false, `must refuse ${JSON.stringify(raw)}`);
  }
});

const dockerConfig = (entry) => JSON.stringify({ auths: { "ghcr.io": entry } });

test("parseRegistryAuth reads the GHCR credential from explicit fields or the auth field", () => {
  const expected = { ok: true, value: { username: "u", password: "p:w", serveraddress: "ghcr.io" } };
  assert.deepEqual(parseRegistryAuth(dockerConfig({ username: "u", password: "p:w" })), expected);
  assert.deepEqual(parseRegistryAuth(dockerConfig({ auth: Buffer.from("u:p:w").toString("base64") })), expected);
});

test("parseRegistryAuth refuses a config without a usable GHCR credential", () => {
  for (const [text, why] of [
    ["not json", /not JSON/],
    [JSON.stringify({ auths: { "docker.io": { username: "u", password: "p" } } }), /no auths entry for ghcr\.io/],
    [dockerConfig({ username: "u" }), /no username and password/],
    [dockerConfig({ username: "", password: "p" }), /no username and password/],
    [dockerConfig({ auth: Buffer.from("no-colon").toString("base64") }), /no username and password/],
  ]) {
    const r = parseRegistryAuth(text);
    assert.equal(r.ok, false);
    assert.match(r.error, why);
  }
});

test("pullStreamOutcome finds a failure reported inside a 200 pull stream", () => {
  const progress = ['{"status":"Pulling from peterstorm/artex-worker"}', '{"status":"Digest: sha256:x"}'];
  assert.deepEqual(pullStreamOutcome(progress.join("\n") + "\n"), { ok: true, value: undefined });
  assert.deepEqual(
    pullStreamOutcome([...progress, '{"errorDetail":{"message":"denied"},"error":"denied"}'].join("\n")),
    { ok: false, error: "denied" },
  );
  assert.deepEqual(pullStreamOutcome('{"error":"manifest unknown"}'), { ok: false, error: "manifest unknown" });
  const garbled = pullStreamOutcome('{"status":"Pulling"}\n<html>');
  assert.equal(garbled.ok, false);
  assert.match(garbled.error, /unreadable pull progress line/);
});

// --- group.artex-sandbox-images: the shell, against a fake daemon -------------

/** A fake Docker daemon on a unix socket. `held` is the set of refs it holds;
 *  `pullResult(ref)` returns the pull stream text and whether the pull adds
 *  the image. Every request is recorded. */
async function fakeDaemon({ held = [], pullResult = () => ({ stream: '{"status":"done"}\n', adds: true }) } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "artex-daemon-"));
  const socketPath = path.join(dir, "docker.sock");
  const images = new Set(held);
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({ method: req.method, url: req.url, auth: req.headers["x-registry-auth"] });
    const inspect = req.method === "GET" && req.url.match(/^\/images\/(.+)\/json$/);
    if (inspect) {
      const ref = inspect[1];
      if (!images.has(ref)) return res.writeHead(404).end('{"message":"No such image"}');
      return res.writeHead(200).end(JSON.stringify({ RepoDigests: [ref] }));
    }
    if (req.method === "POST" && req.url.startsWith("/images/create?")) {
      const q = new URL(req.url, "http://docker").searchParams;
      const ref = `${q.get("fromImage")}@${q.get("tag")}`;
      const { stream, adds } = pullResult(ref);
      if (adds) images.add(ref);
      return res.writeHead(200).end(stream);
    }
    res.writeHead(500).end("unexpected request");
  });
  await new Promise((resolve) => server.listen(socketPath, resolve));
  return {
    socketPath,
    requests,
    close: () => new Promise((resolve) => server.close(() => (rmSync(dir, { recursive: true, force: true }), resolve()))),
  };
}

const WORKER = parseImageRef(`ghcr.io/peterstorm/artex-worker@${digestOf("1a")}`).value;
const PROXY = parseImageRef(`ghcr.io/peterstorm/artex-egress-proxy@${digestOf("2b")}`).value;
const AUTH = { username: "u", password: "p", serveraddress: "ghcr.io" };

test("ensureImage pulls an absent image by digest with the credential, then sees it", async () => {
  const daemon = await fakeDaemon();
  try {
    const r = await ensureImage(dockerOverSocket(daemon.socketPath), AUTH, WORKER);
    assert.deepEqual(r, { ok: true, value: "pulled" });
    const pull = daemon.requests.find((q) => q.method === "POST");
    const q = new URL(pull.url, "http://docker").searchParams;
    assert.deepEqual([q.get("fromImage"), q.get("tag")], [WORKER.repository, WORKER.digest]);
    assert.deepEqual(JSON.parse(Buffer.from(pull.auth, "base64url").toString("utf8")), AUTH);
    assert.deepEqual(daemon.requests.map((x) => x.method), ["GET", "POST", "GET"]);
  } finally {
    await daemon.close();
  }
});

test("ensureImage leaves an image the daemon already holds alone", async () => {
  const daemon = await fakeDaemon({ held: [WORKER.ref] });
  try {
    assert.deepEqual(await ensureImage(dockerOverSocket(daemon.socketPath), AUTH, WORKER), { ok: true, value: "present" });
    assert.deepEqual(daemon.requests.map((x) => x.method), ["GET"], "no pull for a present image");
  } finally {
    await daemon.close();
  }
});

test("ensureImage fails on an in-stream pull error and on an image still absent after the pull", async () => {
  const denied = await fakeDaemon({ pullResult: () => ({ stream: '{"error":"denied"}\n', adds: false }) });
  try {
    const r = await ensureImage(dockerOverSocket(denied.socketPath), AUTH, WORKER);
    assert.equal(r.ok, false);
    assert.match(r.error, /pull ghcr\.io\/peterstorm\/artex-worker@sha256:(?:1a)+: denied/);
  } finally {
    await denied.close();
  }
  const vanished = await fakeDaemon({ pullResult: () => ({ stream: '{"status":"done"}\n', adds: false }) });
  try {
    const r = await ensureImage(dockerOverSocket(vanished.socketPath), AUTH, WORKER);
    assert.equal(r.ok, false);
    assert.match(r.error, /does not hold that digest/);
  } finally {
    await vanished.close();
  }
});

test("run refuses a tag ref before it touches the daemon", async () => {
  const daemon = await fakeDaemon();
  try {
    const r = await runSandboxImages({
      env: { ARTEX_WORKER_IMAGE: "ghcr.io/peterstorm/artex-worker:latest", ARTEX_EGRESS_PROXY_IMAGE: PROXY.ref, GHCR_DOCKER_CONFIG: "/x" },
      readFile: () => assert.fail("must not read the credential for a refused ref"),
      docker: dockerOverSocket(daemon.socketPath),
      log: () => {},
    });
    assert.equal(r.ok, false);
    assert.match(r.error, /not a digest-pinned/);
    assert.equal(daemon.requests.length, 0);
  } finally {
    await daemon.close();
  }
});

/** Run sandbox-images.mjs as the init container does: node on a symlink to
 *  it (a ConfigMap mount), with `env`; resolves { code, stdout, stderr }. */
function runEntry(env) {
  const dir = mkdtempSync(path.join(tmpdir(), "artex-entry-"));
  const link = path.join(dir, "sandbox-images.mjs");
  symlinkSync(SANDBOX_IMAGES, link);
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [link], { env: { PATH: process.env.PATH, ...env } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => {
      rmSync(dir, { recursive: true, force: true });
      resolve({ code, stdout, stderr });
    });
  });
}

test("the entry point runs through a ConfigMap-style symlink: pulls, then exits 0", async () => {
  const daemon = await fakeDaemon({ held: [PROXY.ref] });
  const cfgDir = mkdtempSync(path.join(tmpdir(), "artex-ghcr-"));
  const cfg = path.join(cfgDir, "config.json");
  writeFileSync(cfg, dockerConfig({ username: "u", password: "p" }));
  try {
    const r = await runEntry({
      ARTEX_WORKER_IMAGE: WORKER.ref,
      ARTEX_EGRESS_PROXY_IMAGE: PROXY.ref,
      GHCR_DOCKER_CONFIG: cfg,
      DOCKER_SOCK: daemon.socketPath,
    });
    assert.equal(r.code, 0, `stderr: ${r.stderr}`);
    assert.equal(r.stdout, `[sandbox-images] pulled: ${WORKER.ref}\n[sandbox-images] present: ${PROXY.ref}\n`);
  } finally {
    await daemon.close();
    rmSync(cfgDir, { recursive: true, force: true });
  }
});

test("the entry point fails the init container closed on a missing credential", async () => {
  const r = await runEntry({
    ARTEX_WORKER_IMAGE: WORKER.ref,
    ARTEX_EGRESS_PROXY_IMAGE: PROXY.ref,
    GHCR_DOCKER_CONFIG: path.join(tmpdir(), "artex-no-such-config.json"),
    DOCKER_SOCK: path.join(tmpdir(), "artex-no-such.sock"),
  });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /\[sandbox-images\] FAIL: cannot read the GHCR docker config/);
});
