# Homelab K8s Deployment

## Prerequisites

- Age key at `/var/lib/sops-nix/keys.txt` on homelab
- SOPS secrets populated, in two files on purpose (see "Secrets and Terraform state" below):
  - `sops secrets/hosts/homelab/cloudflare.yaml`: `api_token` only, Terraform's Cloudflare token
  - `sops secrets/hosts/homelab/cloudflare-ids.yaml`: `zone_id`, `dotslash_zone_id`, `account_id`
- cert-manager's DNS-01 token is not Terraform's: it is sealed in `argocd-homelab/cert-manager` (see
  `argocd-homelab/README.md`)
- Cloudflare tunnel `homelab-k8s` already exists (tunnel ID: `206b7a4a-a658-437d-a98b-c14c6e4cc286`)

## Full Deploy (from scratch)

### 1. Wipe existing cluster (on homelab)

```bash
sudo /usr/local/bin/k3s-uninstall.sh
```

### 2. NixOS rebuild (on homelab)

```bash
cd ~/.dotfiles
git pull
sudo nixos-rebuild switch --flake .#homelab
```

Wait for k3s to start:

```bash
systemctl status k3s
sudo k3s kubectl get nodes  # should show Ready after ~30s
```

### 3. Set kubeconfig (on homelab)

```bash
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
```

Or from local machine:

```bash
scp homelab:/etc/rancher/k3s/k3s.yaml ~/.kube/homelab.yaml
# edit server URL: 127.0.0.1 -> homelab IP
export KUBECONFIG=~/.kube/homelab.yaml
```

### 4. Terraform bootstrap (where kubectl works)

```bash
cd ~/.dotfiles/k8s/terraform-homelab
terraform init
terraform apply -var="cloudflare_tunnel_id=206b7a4a-a658-437d-a98b-c14c6e4cc286"
```

This installs (in order): Cilium → Cilium L2 config → ArgoCD → ApplicationSet → Cloudflare DNS records.

Wait for Cilium + ArgoCD to be ready (~2-3 min).

### 5. Verify

```bash
# Cilium
kubectl get pods -n kube-system -l app.kubernetes.io/name=cilium-agent

# ArgoCD
kubectl get pods -n argocd

# SOPS age key synced to argocd namespace
kubectl get secret sops-age-key -n argocd

# ApplicationSet created
kubectl get applicationset -n argocd

# All apps discovered and syncing
kubectl get applications -n argocd

# Check app health
kubectl get applications -n argocd -o wide
```

### 6. Access ArgoCD

```bash
# Get admin password
kubectl -n argocd get secret argocd-initial-admin-secret -o jsonpath='{.data.password}' | base64 -d && echo

# URL (via cloudflared tunnel)
# https://argocd.peterstorm.io
# user: admin
```

## Secrets and Terraform state

Terraform state is plaintext JSON: `sensitive = true` only masks CLI output, and a data source's
result is persisted whole. So no secret may be read non-ephemerally or declared by Terraform.

- The Cloudflare API token lives alone in `secrets/hosts/homelab/cloudflare.yaml` and is read with
  `ephemeral "sops_file"`, which feeds only the provider's configuration (Terraform >= 1.10, sops
  provider >= 1.3.0). The zone and account ids are in `cloudflare-ids.yaml`, read with an ordinary
  `data "sops_file"`: identifiers may sit in state, a secret may not.
- Terraform never declares a Kubernetes `Secret`. Secrets reach the cluster through ksops (the ArgoCD
  apps; cert-manager's DNS-01 token is `argocd-homelab/cert-manager`). The one exception is the age
  key, which the NixOS unit creates.
- The one residual: Cloudflare generates the Access `client_secret`s, so Terraform has to record them.
  The contract's allow-list names them, and a new one fails it.
- A password goes to a resource only through a write-only `password_wo` (Terraform >= 1.11), never
  `password =` (check 7). The Scaleway stack (`terraform-scaleway/README.md`) is the user.

`tests/terraform-secrets-contract.sh` enforces this, for the homelab stack by default and for the
Scaleway one with `TF_DIR=k8s/terraform-scaleway`, and `tests/terraform-secrets-mutation.sh` proves
it can fail. State is untracked and lives only where Terraform runs, so from anywhere else point the
contract at it: `TF_STATE_DIR=<dir holding terraform.tfstate> STRICT=1 sh tests/terraform-secrets-contract.sh`
(`STRICT=1` makes a check that had to be skipped, say for want of the age key, fail instead of
passing quietly).

From a git worktree there is no state: run `terraform init` once, then pass
`-state=<path to the real terraform.tfstate>` and `-var=cloudflare_tunnel_id=...` on every plan and
apply, or Terraform plans to create everything.

### Rotating the Terraform token

Terraform's own token cannot roll API tokens (it gets 403 on every token-management call, which is
the point of keeping it narrow), so rolling is a dashboard step: **My Profile → API Tokens** (it is a
user token), open it, **Roll**. The old value dies at once and the new one is shown once. Seal it
without it touching argv or a file (`printf` is a shell builtin), then prove it:

```sh
read -rs T && printf 'api_token: %s\n' "$T" \
  | sops --encrypt --input-type yaml --output-type yaml \
      --filename-override secrets/hosts/homelab/cloudflare.yaml /dev/stdin \
  > secrets/hosts/homelab/cloudflare.yaml.new \
  && mv secrets/hosts/homelab/cloudflare.yaml.new secrets/hosts/homelab/cloudflare.yaml
unset T
cd k8s/terraform-homelab && terraform plan -state=<the real terraform.tfstate> -var=cloudflare_tunnel_id=...   # No changes
```

Commit and push, then pull wherever Terraform runs: a checkout still holding the old ciphertext fails
to authenticate to Cloudflare. A rolled token needs nothing cleaned out of state (the contract above
confirms it), only any old state copies deleted if the old value ever reached them.

## Service URLs

Every hostname below is a public DNS name, but they fall into two groups that
differ in *who can route to the answer*. The distinction is the security model,
so it is worth keeping straight.

### Public — proxied tunnel CNAMEs, reachable by anyone

These resolve to Cloudflare anycast and are served over the tunnel. There is no
Cloudflare Access application on this zone, so **these are open to the internet**.
A tunnel is transport, not authorization.

| Service | URL |
|---------|-----|
| Echo Server | https://echo-server.peterstorm.io |
| dotslash.dev | https://dotslash.dev |
| Notes MCP (app-layer OAuth 2.1 + Bearer auth) | https://notes-mcp.peterstorm.io/mcp |

### Private — unproxied A records in RFC1918 space

These resolve to `192.168.0.x`, which nobody on the internet can route to. That
makes the address itself the authorization boundary: no Access policy is needed
because there is no public path to protect. They work from two places —

1. **On the LAN**, directly.
2. **From anywhere, via WARP**, using the `192.168.0.0/24` private network route
   declared in `terraform-homelab/cloudflare/main.tf`. Requires the device to be
   enrolled in the Zero Trust org; enrollment is the gate.

| Service | URL | Host |
|---------|-----|------|
| ArgoCD | https://argocd.peterstorm.io | Cilium ingress `192.168.0.242` |
| Grafana | https://grafana.peterstorm.io | Cilium ingress `192.168.0.242` |
| Sonarr | https://sonarr.peterstorm.io | Cilium ingress `192.168.0.242` |
| Radarr | https://radarr.peterstorm.io | Cilium ingress `192.168.0.242` |
| Prowlarr | https://prowlarr.peterstorm.io | Cilium ingress `192.168.0.242` |
| Overseerr | https://overseerr.peterstorm.io | Cilium ingress `192.168.0.242` |
| Transmission | https://transmission.peterstorm.io | Cilium ingress `192.168.0.242` |
| Chat looks | https://chat-looks.peterstorm.io | Cilium ingress `192.168.0.242` |
| Plex | http://plex.peterstorm.io:32400 | dedicated LB `192.168.0.241` |
| vLLM inference | http://vllm.peterstorm.io:8000 | `desktop` `192.168.0.80` |
| Inference stats heatmap | http://vllm-stats.peterstorm.io:8090 | `desktop` `192.168.0.80` |

### Access-gated — proxied CNAME behind a Cloudflare Access policy

Reachable from anywhere, but only with credentials. Cloudflare's edge rejects
unauthenticated requests before they touch the tunnel.

| Service | Hostname | Origin | Policy |
|---------|----------|--------|--------|
| vLLM inference (TCP) | `vllm-tcp.peterstorm.io` | `tcp://192.168.0.80:8000` | `non_identity` service token |
| `desktop` SSH | `ssh-desktop.peterstorm.io` | `ssh://192.168.0.80:22` | `non_identity` service token (its own, not vllm's) |
| `homelab` SSH | `ssh-homelab.peterstorm.io` | `ssh://192.168.0.28:22` | `non_identity` service token (its own) |

## Reaching the LAN from a machine that cannot route it

### Why layer 3 does not work here

A host running a full-tunnel corporate VPN cannot reach the private group even on
the home network. Cisco Secure Client installs its own `192.168.0.0/24` route on
its `utun` interface — same prefix length as the directly-connected LAN route, so
specificity does not save you and the tunnel wins. `route -n get 192.168.0.28`
returning a `utun` interface is the confirmation.

Adding a second layer-3 tunnel (WARP, Tailscale) does not fix this. It enters the
same routing-table contest, and on a corporate laptop it usually cannot be
installed at all: those clients ship a launch daemon and a system extension, both
of which need admin rights. Check with `id -Gn | grep -q admin`.

The way out is to stop using the routing table. Both options below are userspace
processes — no route, no interface, no privilege — and both work identically
whether you are at home or on the other side of the world.

### Option A — WARP proxy mode (needs admin, gives raw IP)

Best when you have admin and want arbitrary `IP:port`, not one service at a time.

```sh
warp-cli registration new homelab-k8s
warp-cli mode proxy      # SOCKS5 on 127.0.0.1:40000, installs no routes
warp-cli connect
curl --socks5-hostname 127.0.0.1:40000 http://vllm.peterstorm.io:8000/v1/models
export ALL_PROXY=socks5h://127.0.0.1:40000   # OpenAI SDK / httpx honour this
```

The `h` in `socks5h` matters: DNS resolves at the proxy inside Cloudflare, so a
corporate resolver never sees the query and cannot interfere. Proxy mode is
TCP-only — `ping` failing is expected, not a fault.

Two settings are easy to miss and both fail *silently*, as a hang rather than an
error:

- WARP's default Split Tunnel is **Exclude** mode and the stock exclude list
  contains all of RFC1918, `192.168.0.0/16` included. Switch to Include mode with
  only `192.168.0.0/24`, which also keeps WARP from claiming that range on
  foreign networks that happen to use it.
- The device needs an enrollment policy covering it.

Install the **standalone** WARP client, not the App Store "Cloudflare One Agent"
— the latter ships no `warp-cli`.

### Option B — `cloudflared access tcp` (no admin, per service)

The only option on a locked-down machine, and the one the work Mac uses.
`cloudflared` is a plain binary that opens an outbound HTTPS connection and
listens on loopback. Nothing it does requires privilege.

```sh
vllm-forward            # or `vllm-forward 9000` for a different local port
```

It puts desktop's primary on `localhost:8000` (this hostname) and WARMIND, the
`duo-warmind` primary, on `localhost:8002` (over `ssh desktop`, reconnected when it
drops). Pi's catalog there points at both; after editing `pi/models.json`, run
`./hm-apply.sh`, since on a Mac it is generated, not linked.

Then, in another shell, run an OpenAI-compatible client under the `vllm` secret
set: `with-secrets` loads `OPENAI_API_KEY` and `OPENAI_BASE_URL` from sops into
that one process only. Quote anything that expands them, so the child expands
them rather than your shell:

```sh
with-secrets vllm -- sh -c 'curl -H "Authorization: Bearer $OPENAI_API_KEY" "$OPENAI_BASE_URL/models"'
```

`vllm-forward` is defined in `lib/vllm-forward.nix` and installed by the darwin role.
It reads the Access service token from a sops template rather than the
environment, so the credential never reaches shell history or scrollback.

Neither variable is exported into interactive shells (secrets in a shell's
environment are inherited by every process it starts, coding agents included),
so an OpenAI SDK only sees the local endpoint when run under `with-secrets vllm`.

### Two layers of auth, and why both

| Layer | Answers | Protects against |
|-------|---------|------------------|
| Cloudflare Access service token | may you open a TCP connection | the public internet |
| vLLM `--api-key` | may you use the model | leaked service token, anything already on the LAN |

The unroutable-address trick that protects `vllm.peterstorm.io` buys nothing
against a host already inside the LAN. vLLM's own key is what covers that; it
lives at `~/.config/ds4-flash/api-key` on `desktop`, generated by
`scripts/inference/deepseek/run-ds4-infernal-invocation-r18.sh`.

### Setting this up on a new client

1. **Terraform** creates the CNAME, service token, Access application and policy
   (`terraform-homelab/cloudflare/main.tf`). Read the credentials once:
   ```sh
   terraform output -raw vllm_access_client_id
   terraform output -raw vllm_access_client_secret
   ```
2. **sops** — put them plus the vLLM key in the user's secret file:
   ```sh
   sops secrets/users/<user>/cloudflare-access.yaml
   # vllm_client_id / vllm_client_secret / vllm_api_key
   ```
3. **Commit the secret file.** Flakes only see git-tracked files, and sops-nix
   resolves `sopsFile` into the store at *evaluation* time — so an untracked
   secret fails the build with `path ... does not exist` even though it is
   sitting right there on disk.
4. `./hm-apply.sh`, then open a new shell so the exports load.

Rotate the token by tainting `cloudflare_zero_trust_access_service_token.vllm_tcp`
and repeating steps 1–4.

### SSH to `desktop` and `homelab` from the corporate Mac

`ssh desktop` and `ssh homelab` work from the Mac with no LAN route.
`desktop` is what `scripts/inference/switch-primary.sh` (and pi's `/switch`, which
runs it) re-executes on; `homelab` is the k3s node, where `kubectl`, ArgoCD's
cluster and the terraform state live — so once this works, the whole homelab can
be driven from the Mac. Both hosts in `roles/home-manager/core-apps/darwin/default.nix`
use `ssh-<host>.peterstorm.io` with a `ProxyCommand` that runs `cloudflared access
ssh`; the token is read from sops and handed over through `TUNNEL_SERVICE_TOKEN_*`,
never argv. `HostKeyAlias <host>` keeps the known_hosts identity the same whichever
path connects.

Every host has its own service token, because shell access is a bigger prize than
the inference API: a leaked or rotated vLLM token — or another host's — must open
exactly one door, and each can be revoked alone. sshd is the second layer:
`roles/ssh` allows public keys only, so a stolen token still needs a private key.
The Mac's public key must be one each host accepts (`ssh_keys` in the user's
secrets, via `lib/user.nix`).

The host list is one set in three places — `local.ssh_hosts` in
`terraform-homelab/cloudflare/main.tf`, the `ssh-<host>` ingress in
`argocd-homelab/cloudflared/config.yaml`, and `sshHosts` in the darwin role.
`tests/cloudflared-tcp-access-contract.sh` fails when they disagree, and when any
`tcp://` or `ssh://` ingress lacks an Access application for its hostname.

Bring-up order matters, because each step needs the one before it:

1. `terraform apply` in `terraform-homelab` (creates, per host, the CNAME, token,
   policy and Access application) and read the tokens once:
   ```sh
   terraform output -json ssh_access_client_ids
   terraform output -json ssh_access_client_secrets
   ```
2. `sops secrets/users/hansen142/cloudflare-access.yaml` and add
   `ssh_<host>_client_id` / `ssh_<host>_client_secret` for each host; commit the
   file. Do this **before** `hm-apply` — sops-nix fails activation on a missing key.
3. Push. ArgoCD syncs the cloudflared config and **rolls the pod on its own** (see
   "Editing the cloudflared config rolls the pod" below) — no manual restart.
4. `./hm-apply.sh` on the Mac, then `ssh homelab hostname` and `ssh desktop hostname`.

5. **Authorize the Mac's key on each host.** The Access token only opens the tunnel;
   sshd still wants a key it knows. The Mac uses a key made for these hosts alone,
   `~/.ssh/id_ed25519_homelab` (offered with `IdentitiesOnly`, so its general-purpose
   `id_rsa` is never sent). Its public half is the `hansen142-corp-mac` line in
   `authorized_keys.txt`, which every NixOS host reads at rebuild — so each host
   takes it with a rebuild (`./system-apply.sh` on that host). Until then
   `ssh <host>` reaches sshd and answers `Permission denied (publickey)`: the
   tunnel is fine, the key is just not authorized yet. Once `homelab` has it, the
   rest can be driven from the Mac (`ssh homelab 'cd ~/.dotfiles && git pull &&
   ./system-apply.sh'`, the same for `desktop`).

   The private key has no passphrase, so that nobody has to type one for pi's
   `/switch`; add one with `ssh-keygen -p -f ~/.ssh/id_ed25519_homelab` and load it
   into the agent if you would rather.

The first connection to each host prompts to trust its host key; verify it against
`ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` on that host. Make the first
connection from a terminal *before* using `/switch`: pi runs the script without a
tty, so an unanswered host-key prompt fails the switch instead of asking.

### Diagnosing a failed forward

`cloudflared access tcp` collapses every failure into `websocket: bad handshake`,
because the upgrade either returns 101 or it does not. Probe the same hostname
with plain `curl` to turn that one symptom into a readable status code:

```sh
curl -s -o /dev/null -w "%{http_code}\n" https://vllm-tcp.peterstorm.io/

# and with credentials
. ~/.config/sops-nix/secrets/rendered/cf-access-env
curl -s -I -H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" \
        -H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET" \
        https://vllm-tcp.peterstorm.io/
```

| Unauthenticated | With token | Meaning |
|-----------------|------------|---------|
| 403 | 101 / upgrade | working as intended |
| 403 | 403 | token not in the policy, or wrong/stale credentials |
| 403 | **404** | Access fine, but the tunnel has no ingress rule — it fell to the `http_status:404` catch-all. Almost always the ConfigMap reload below |
| 200 | — | **the Access application is not attached; the origin is public** |
| 530 | — | tunnel down; check the cloudflared pod |

A 502 once the rule is live means cloudflared has the route but cannot reach
`192.168.0.80:8000` — `desktop` is off, or vLLM is not listening.

`{"error":"Unauthorized"}` on `localhost:8000` is **vLLM**, not Cloudflare. The
whole path is working and you are missing the `Authorization: Bearer` header.

### Editing the cloudflared config rolls the pod

Edit the ingress list in `argocd-homelab/cloudflared/config.yaml` and push:
ArgoCD syncs and the Deployment rolls by itself.

That is deliberate, and not the default. The Deployment mounts the config with
`subPath`, and Kubernetes never refreshes a `subPath` mount in a running pod; and
ArgoCD's contract ends at "the object in etcd matches git", so a plain edited
ConfigMap showed **Synced and Healthy** while `cloudflared` kept serving the old
ingress list. `kustomization.yaml` therefore builds the ConfigMap with a
`configMapGenerator`: its name carries a hash of the content
(`cloudflared-config-<hash>`) and kustomize rewrites the Deployment's reference to
match, so any edit changes the pod template and triggers a rollout.
`tests/cloudflared-tcp-access-contract.sh` fails if the generator is replaced by a
plain `configmap.yaml`.

```sh
kubectl get cm -n cloudflared | grep cloudflared-config   # one hashed ConfigMap, the current one
kubectl rollout status deployment/cloudflared -n cloudflared
```

Anything else in this repo pairing a hand-written `configmap.yaml` with a
long-lived process that reads it at startup has the original failure mode, and
the same fix.

## Post-wipe bootstrap gotchas

When deploying on a node that previously ran flannel/kube-proxy (or any prior CNI):

1. **Delete old flannel VXLAN interface** before cilium can initialize:
   ```bash
   sudo ip link delete flannel.1
   ```
   Cilium uses VXLAN on port 8472 — if flannel.1 holds it, cilium's datapath fails
   and all pod creation returns 429 (TooManyRequests).

2. **Flush stale kube-proxy iptables** — k3s with `--disable-kube-proxy` doesn't clean
   up old rules from previous installs. These intercept service traffic before cilium's
   BPF can handle it:
   ```bash
   sudo iptables -F && sudo iptables -t nat -F && sudo iptables -t mangle -F
   sudo iptables -X && sudo iptables -t nat -X && sudo iptables -t mangle -X
   ```

3. **Restart k3s** after cleaning up to get a fresh state:
   ```bash
   sudo systemctl restart k3s
   ```

4. **Restart all kube-system pods** after cilium is healthy — pods created before
   cilium's datapath was ready have stale network namespaces:
   ```bash
   kubectl rollout restart daemonset cilium cilium-envoy -n kube-system
   kubectl rollout restart deployment cilium-operator coredns hubble-relay hubble-ui metrics-server -n kube-system
   ```

5. **ArgoCD CRDs from previous install** — if old CRDs exist without Helm labels,
   helm install fails. Either delete them first or adopt with:
   ```bash
   kubectl label crd applications.argoproj.io app.kubernetes.io/managed-by=Helm --overwrite
   kubectl annotate crd applications.argoproj.io meta.helm.sh/release-name=argocd meta.helm.sh/release-namespace=argocd --overwrite
   ```

6. **Kubeconfig** — terraform providers must use `/etc/rancher/k3s/k3s.yaml` directly,
   not a stale copy at `~/.kube/config`. k3s rotates certs on restart.

## Local inference monitoring (desktop)

The `monitoring/` app scrapes both inference endpoints: the active `desktop-vllm` model on `desktop:8000/metrics` and a reserved second concurrent endpoint on `desktop:8001/metrics` (see `monitoring/values.yaml` → `prometheusSpec.additionalScrapeConfigs`). `monitoring/templates/inference-recording-rules.yaml` normalizes engine-specific names into a stable `inference:*` contract. The dashboard `monitoring/dashboard-vllm.json` consumes that contract and is auto-provisioned into Grafana via the sidecar ConfigMap (`monitoring/templates/dashboard-vllm.yaml`, label `grafana_dashboard=1`). Raw vLLM fallbacks preserve pre-normalization history.

- Verify scraping: Grafana → Explore → `up{job="vllm-desktop"}` should contain healthy `desktop:8000` and `desktop:8001` series while the dual profile is running
- Engine counters reset on container restart or runtime switch; Prometheus `rate()`/`increase()` handle process resets while the durable ledger below preserves lifetime totals
- SGLang DSpark adds acceptance length/rate, verification-rate, and Mamba-state panels; those panels are absent rather than zero for runtimes without those features
- Prefix-cache effectiveness is a rolling five-minute, token-weighted ratio derived from SGLang's monotonic `prefill_effective_tokens_total` counters; do not graph its last-interval `cache_hit_rate` gauge. Idle windows remain gaps rather than false 0% misses, and the `calculation="token_weighted_5m"` label excludes incompatible pre-correction gauge history. KV occupancy and prefix-cache effectiveness are separate panels because lower occupancy and higher hit rate are desirable.
- Storage: PVC on `local-path` (thin-provisioned, claim 10Gi) + `retentionSize: 9GiB (B suffix required by CRD regex)` — Prometheus auto-deletes oldest blocks past 9Gi, so it can never fill the node disk; `retention: 30d`
- Check homelab disk has room to grow (run from a machine that has SSH keys for it, e.g. laptop):
  ```bash
  ssh homelab 'df -h / && du -sh /var/lib/rancher/k3s/storage/* 2>/dev/null | sort -h'
  ```
  If free space is < ~15Gi, drop `storage: 10Gi` → `5Gi` and/or `retentionSize: 9GiB (B suffix required by CRD regex)` → `4Gi` in `monitoring/values.yaml`.

### Lifetime token ledger (survives everything)

Prometheus history dies on cluster wipes, so `desktop` keeps its own append-only ledger: `systemd.timers.vllm-stats-record` (`machines/desktop/default.nix`) runs every 15 min, detects the vLLM or SGLang metric schema and `model_name` at both `127.0.0.1:8000/metrics` and `127.0.0.1:8001/metrics`, and appends one logical token/request-delta row per endpoint/model to `/var/lib/vllm-stats/stats.csv`. Rows include the actual observation interval plus prompt and generation served-throughput averages. The self-contained page at `/var/lib/vllm-stats/heatmap/index.html` provides an all-model/per-model selector, comparison table, 24-hour throughput chart, activity calendar, a cloud-cost counterfactual panel (per-month recorded usage priced under selectable hosted reference models — e.g. GPT-5.6 Sol, DeepSeek V4.1 Flash — with an adjustable cache-hit assumption, refreshed on every render), an active-hour rate & electricity panel (clean active-window throughput priced under the same reference models against the measured serving draw and an editable tariff), and durable totals. Historical five-column rows migrate atomically to an honest `Historical aggregate` bucket because their model identity cannot be reconstructed. Per-endpoint/model baselines survive partial outages, and a pending-interval journal commits every model row and its new counter state without loss or duplication. Scripts: `scripts/inference/shared/vllm-stats-record.py`, `scripts/inference/shared/vllm-stats-heatmap.py`.

- Activate on desktop: commit the new `scripts/inference/` files (flake requires tracked files), then `nixos-rebuild switch --flake .#desktop` + `sudo systemctl start vllm-stats-record.timer` (first run only seeds the baseline)
- Serving: `systemd.services.vllm-stats-http` serves the heatmap dir on :8090 (firewall-opened). DNS: `vllm-stats.peterstorm.io` is an unproxied A record → `192.168.0.80` (`terraform-homelab/cloudflare/main.tf`), so it is reachable on the LAN and via WARP but not from the internet. It was formerly a proxied tunnel CNAME, which published the heatmap publicly. LAN: http://192.168.0.80:8090 direct.
- View the stats page: http://vllm-stats.peterstorm.io:8090 (opens on the current month; period and model filters are in the page), or `scp desktop:/var/lib/vllm-stats/heatmap/index.html .` and open it
- Quick re-run: `sudo systemctl start vllm-stats-record.service` (logs to journald)

### Adding another model or runtime

The Grafana contract keys off `model_name` after normalizing runtime-specific metrics. A new model in the **same engine schema** needs nothing. A new engine on the existing exclusive port needs one mapping in `inference-recording-rules.yaml` and `COUNTER_SCHEMAS` in `vllm-stats-record.py`. A **separate concurrent endpoint on a new port** additionally needs the same integration already wired for port 8001:

1. A launch script (mirror `scripts/inference/deepseek/run-ds4-infernal-invocation-r18.sh`, different `PORT` + `SERVED_MODEL_NAME`)
2. Firewall: add the port to `networking.firewall.allowedTCPPorts` in `machines/desktop/default.nix`
3. Ledger: add the URL to `VLLM_METRICS_URLS` (whitespace-separated) in `systemd.services.vllm-stats-record` — per-endpoint baselines means a restart of one container never disturbs the other's accounting; the new endpoint seeds its baseline on the next run
4. Prometheus: add a `- targets: ["192.168.0.80:8001"]` static target in `monitoring/values.yaml` → `additionalScrapeConfigs`
5. Grafana: add the new raw metric family to the model-variable fallback only if its normalized recording rule can be delayed during rollout
6. pi: add a provider/model entry in `pi/models.json`

## Troubleshooting

### In-cluster API calls fail ~1/N of the time (dead ClusterIP backend)

Symptom: `dial tcp 10.43.0.1:443: i/o timeout` from inside pods, intermittently —
ArgoCD syncs fail with "failed to discover server resources for group version
v1", while `curl https://<node-ip>:6443` from the same pod works every time.

```bash
kubectl get endpoints kubernetes -o jsonpath='{.subsets[0].addresses[*].ip}{"\n"}'
kubectl -n kube-system exec ds/cilium -- cilium-dbg bpf lb list | grep 10.43.0.1:443
```

If that list contains an address the node does not have, cilium is load
balancing in-cluster API connections onto a black hole. The cause is the
apiserver's `multi-master` endpoint reconciler, which reads the
`/registry/masterleases/<ip>` registry in kine and **never expires entries**:
a node that has changed its IPv4 address keeps every address it has ever had.
The stale entries survive `systemctl restart k3s` and live on disk, not in the
`kubernetes` object you can see in the API.

Fix — stop k3s, insert a kine tombstone for the dead key, start k3s. Match the
shape real deletes use (`created=0`, `deleted=1`, `create_revision=0`,
`prev_revision` = the latest row id for that key, `lease=0`, `value=NULL`):

```bash
sudo systemctl stop k3s
sudo cp -a /var/lib/rancher/k3s/server/db/state.db{,.bak}
sudo nix run nixpkgs#sqlite -- /var/lib/rancher/k3s/server/db/state.db \
  "SELECT id,name,created,deleted,create_revision,prev_revision,lease FROM kine \
   WHERE name LIKE '/registry/masterleases/%';"
sudo nix run nixpkgs#sqlite -- /var/lib/rancher/k3s/server/db/state.db \
  "INSERT INTO kine (name, created, deleted, create_revision, prev_revision, lease, value) \
   SELECT '/registry/masterleases/<ghost-ip>', 0, 1, 0, id, 0, NULL FROM kine \
   WHERE name='/registry/masterleases/<ghost-ip>' ORDER BY id DESC LIMIT 1;"
sudo systemctl start k3s
```

Removing the ghost from `kube-system/k3s-serving`'s `listener.cattle.io/cn-*`
annotations is also worth doing if the address lingers there; the dynamic
listener keeps old SANs by design, so it will otherwise re-add them.

Preventing the next one: pin the advertise address when the node has more than
one IP on the same link. `homelab` runs WiFi and Ethernet on one /24
(`192.168.0.28` / `192.168.0.29`), and without a pin k3s registers an apiserver
endpoint for each — so the ClusterIP keeps a backend that disappears the moment
WiFi drops. `roles/k3s/default.nix` sets `--node-ip=192.168.0.28` and
`--advertise-address=192.168.0.28`; WiFi stays available for everything else.
Note that `--node-ip` with a single IPv4 also drops the node's IPv6 InternalIP
from `kubectl get node -o wide`.

`--kube-apiserver-arg=endpoint-reconciler-type=lease` does **not** help —
k3s overrides it, and the reconciler keeps reading the registry (verified: a
probe Lease labelled `apiserver.kubernetes.io/identity: kube-apiserver` never
appeared in the endpoints). It was tried and reverted.

### Grafana admin password drifts from the Secret

The grafana subchart renders its admin password with `helper "grafana.password"`,
which uses helm `lookup` to reuse the existing Secret. ArgoCD renders offline,
so `lookup` returns nothing and a fresh `randAlphaNum 40` is generated on every
manifest render. Consequence: `Secret/monitoring-grafana` and the Deployment
(`checksum/secret`) are rewritten on each sync, and the password Grafana
actually hashed at first boot no longer matches the Secret.

To recover access, reset the DB hash to whatever the Secret currently holds:

```bash
P=$(kubectl -n monitoring get secret monitoring-grafana -o jsonpath='{.data.admin-password}' | base64 -d)
kubectl -n monitoring exec deploy/monitoring-grafana -c grafana -- \
  /usr/share/grafana/bin/grafana cli --homepath /usr/share/grafana \
  --config /etc/grafana/grafana.ini admin reset-admin-password "$P"
```

The `--config` flag is required; without it the CLI starts up but silently does
nothing visible. Verify with basic auth (`curl -u admin:$P .../api/user`) rather
than `/api/login`, which rejects even valid credentials in this setup.

The durable fix is a ksops-managed Secret in the `monitoring` namespace plus
`grafana.admin.existingSecret`, which stops the chart rendering one at all.

```bash
# App not syncing
kubectl -n argocd get app <app-name> -o yaml | grep -A5 status

# ksops decryption failing
kubectl -n argocd logs -l app.kubernetes.io/name=argocd-repo-server | grep -i sops

# Cloudflared not connecting
kubectl -n cloudflared logs -l app=cloudflared

# Ingress rule edited in git but a hostname still 404s: the config edit rolls the
# pod on the next ArgoCD sync (see "Editing the cloudflared config rolls the pod"
# above). If it has not, the sync has not happened yet, or the pod is stuck:
kubectl get cm -n cloudflared | grep cloudflared-config
kubectl rollout status deployment/cloudflared -n cloudflared

# Pod stuck
kubectl -n <namespace> describe pod -l app=<app>

# Cilium issues
kubectl -n kube-system exec ds/cilium -- cilium status

# Cilium service routing broken (pods can't reach ClusterIP services)
kubectl exec -n kube-system ds/cilium -- cilium service list  # check for (maintenance) backends
kubectl exec -n kube-system ds/cilium -- cilium-health status  # check endpoint reachability
sudo iptables -t nat -L KUBE-SERVICES | head  # stale kube-proxy rules?

# Cilium VXLAN conflict
kubectl logs -n kube-system ds/cilium | grep "address already in use"  # flannel.1 blocking port 8472
ip link show flannel.1  # if exists, delete it
```

## Architecture

```
terraform-homelab/     # Bootstrap: Cilium, cert-manager, ArgoCD, DNS, ApplicationSet
  helm-cilium/         # Cilium helm release (prefixed to avoid chart name collision)
  helm-cilium-l2/      # Cilium L2 announcement + IP pool
  helm-cert-manager/   # cert-manager helm release
  cert-manager-issuer/ # ClusterIssuer letsencrypt-prod (names the DNS-01 Secret; never holds it)
  argocd/              # ArgoCD helm release
  applicationset/      # Root ApplicationSet (git directory generator)
  cloudflare/          # DNS records via Cloudflare provider
argocd-homelab/        # App manifests (auto-discovered by ApplicationSet)
  cert-manager/        # The DNS-01 token Secret (ksops)
  cloudflared/         # Tunnel ingress (ksops secrets)
  echo-server/         # Smoke test
  plex/                # LoadBalancer 192.168.0.241
  transmission/        # VPN + ksops secrets
  sonarr/              # TV management
  radarr/              # Movie management
  prowlarr/            # Indexer management
  overseerr/           # Request management
  chat-looks/          # Chatbot design gallery (static nginx)
  monitoring/          # kube-prometheus-stack (helm)
```
