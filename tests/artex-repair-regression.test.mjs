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
 * Runs under the enrolled manifest check:
 *   node --test --test-reporter=junit \
 *     --test-reporter-destination=.loom/completion-reports/artex-repair-regression.xml \
 *     tests/artex-repair-regression.test.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { BlockList, isIP } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(repoRoot, "scripts/artex/build-artex-image.sh");
const DEPLOYMENT = path.join(repoRoot, "k8s/argocd-homelab/artex/deployment.yaml");
const WORKFLOW = path.join(repoRoot, ".github/workflows/build-artex-image.yml");
const SECRETS = path.join(repoRoot, "k8s/argocd-homelab/artex/secrets.enc.yaml");
const PG_HBA = path.join(repoRoot, "k8s/argocd-homelab/artex/pg_hba.conf");
const KUSTOMIZATION = path.join(repoRoot, "k8s/argocd-homelab/artex/kustomization.yaml");

/** One fixture git repo at tag v0.7.0; returns its absolute path. */
function makeFixture() {
  const dir = mkdtempSync(path.join(tmpdir(), "artex-fixture-"));
  const run = (args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  run(["init", "--quiet"]);
  run(["config", "user.email", "repair-test@example.invalid"]);
  run(["config", "user.name", "repair-test"]);
  writeFileSync(path.join(dir, "README.md"), "# fixture\n");
  run(["add", "README.md"]);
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

test("deployment pins the artex image by digest, not by mutable tag", () => {
  const text = readFileSync(DEPLOYMENT, "utf8");
  const refs = [...text.matchAll(/image:\s*(ghcr\.io\/peterstorm\/artex\S*)/g)].map((m) => m[1]);
  assert.ok(refs.length > 0, "the deployment must reference the artex image at least once");
  for (const ref of refs) {
    assert.match(
      ref,
      /^ghcr\.io\/peterstorm\/artex@sha256:[0-9a-f]{64}$/,
      `artex image reference must be a digest pin: ${ref}`,
    );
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
