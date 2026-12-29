#!/usr/bin/env bash
# A trial of the whole node in a local VM: this working tree's system and apps, the chatbot's real image,
# and stand-ins for the database, Let's Encrypt and GitHub (./vm.nix). It needs /dev/kvm, docker, 6 GB of memory,
# the internet (the charts' images) and ten to twenty minutes. No real key is used.
#
#   tests/scaleway-trial/run.sh up IMAGE   seal, boot, and wait until the chatbot answers over HTTPS
#   tests/scaleway-trial/run.sh ready      wait for that again, if "up" gave up
#   tests/scaleway-trial/run.sh egress     what each pod can and cannot connect to
#   tests/scaleway-trial/run.sh rollout    a changed setting rolls the server, and no request fails
#   tests/scaleway-trial/run.sh release IMAGE    another version, newer or older: its migrations run, it replaces the
#                                                one that runs, and no request fails
#   tests/scaleway-trial/run.sh reboot     the site comes back by itself
#   tests/scaleway-trial/run.sh ssh ...    a command on the node (or a shell)
#   tests/scaleway-trial/run.sh down       stop it; its files stay in $TRIAL until you delete them
# shellcheck disable=SC2094,SC2329 # sops only takes the rules for that name; wait_for calls the functions
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
export TRIAL="${TRIAL:-${XDG_CACHE_HOME:-$HOME/.cache}/scaleway-trial}"
APP=k8s/argocd-scaleway/chatbot
HOST=chat.dotslash.dev
DATABASE=172.16.32.7
NODE=$(sed -n 's/.*"node_address": "\(.*\)".*/\1/p' "$ROOT/machines/scaleway/network.json")
work=$TRIAL/work
fail() { printf 'FAIL: %s\n' "$1" >&2; exit 1; }
[ -n "$NODE" ] || fail "machines/scaleway/network.json names no node_address"
say() { printf '%s %s\n' "$(date +%T)" "$1"; }

node() { # sshd starts a command without /etc/profile, so without the setting kubectl needs
  ssh -q -p 2222 -i "$TRIAL/ssh" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ConnectTimeout=5 \
    -o ServerAliveInterval=10 root@127.0.0.1 "export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; ${*:-exec bash -l}"
}
# From the other machine on the private network, which is where a visitor stands.
visitor() { node ip netns exec outside curl -sk --max-time 10 --resolve "$HOST:443:$NODE" "$@"; }
# wait_for SECONDS WHAT COMMAND...
wait_for() {
  local until=$((SECONDS + $1)) what=$2 last; shift 2
  until last=$("$@" 2>&1); do
    [ $SECONDS -lt $until ] || fail "gave up waiting: $what"$'\n'"the last answer was: ${last:-nothing}"
    if [ -e "$TRIAL/pid" ] && ! kill -0 "$(cat "$TRIAL/pid")" 2>/dev/null; then tail -n 20 "$TRIAL/console.log" >&2; fail "the VM stopped"; fi
    sleep 3
  done
  say "$what"
}
is() { [ "$2" = "$1" ] || { printf '%s\n' "$2"; return 1; }; } # is WANTED GOT: or say what it is
answers() { is 200 "$(visitor -o /dev/null -w "'%{http_code}'" "https://$HOST$1")"; }
synced() { is Synced/Healthy "$(node kubectl -n argocd get application "$1" -o "jsonpath={.status.sync.status}/{.status.health.status}")"; }
push() { git -C "$work" add -A && git -C "$work" commit -qm "$1" && git -C "$work" push -q origin HEAD:main; }

prepare() {
  local image=$1 tool
  for tool in age-keygen sops jq yq openssl docker ssh-keygen git; do command -v "$tool" >/dev/null || fail "needs $tool on PATH (nix shell nixpkgs#age nixpkgs#sops nixpkgs#jq nixpkgs#yq-go nixpkgs#openssl)"; done
  [ ! -e "$TRIAL" ] || fail "$TRIAL is there already: delete it first, or set TRIAL to a new directory"
  mkdir -p "$TRIAL/tls" "$TRIAL/bin"; chmod 700 "$TRIAL"
  age-keygen -pq=false -o "$TRIAL/age.txt"
  ssh-keygen -q -t ed25519 -N '' -f "$TRIAL/ssh"
  (
    cd "$TRIAL/tls"
    openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj /CN=trial-ca -keyout ca.key -out ca.crt
    openssl req -newkey rsa:2048 -nodes -subj /CN=trial -keyout server.key -out server.csr
    openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -days 30 -out server.crt -extfile <(echo "subjectAltName=IP:$DATABASE")
  )

  # This working tree as a repository of its own, without the real secrets: the script that seals those seals the
  # trial's here, to the trial's key.
  mkdir "$work"
  (cd "$ROOT" && git ls-files -z --cached --others --exclude-standard k8s/argocd-scaleway scripts ":!$APP/secrets.enc.yaml" | tar --null -T - -c) | tar -x -C "$work"
  git init -q --bare -b main "$TRIAL/repo.git"; git -C "$work" init -q -b main
  git -C "$work" config user.name trial; git -C "$work" config user.email trial@localhost
  git -C "$work" remote add origin "$TRIAL/repo.git"
  printf 'creation_rules:\n  - path_regex: .*\\.yaml$\n    key_groups:\n    - age:\n      - %s\n' "$(age-keygen -y "$TRIAL/age.txt")" >"$work/.sops.yaml"
  export SOPS_AGE_KEY_FILE="$TRIAL/age.txt"
  mkdir -p "$work/secrets/hosts/scaleway"
  (cd "$work" && printf '{"chatbot_password": "p@ss/w:rd#1"}' | sops --encrypt --input-type json --output-type yaml \
    --filename-override secrets/hosts/scaleway/postgres.yaml /dev/stdin >secrets/hosts/scaleway/postgres.yaml)
  (cd "$work" && printf '{"project_id": "7f3a1c52-0000-4000-8000-000000000001"}' | sops --encrypt --input-type json --output-type yaml \
    --filename-override secrets/hosts/scaleway/scw.yaml /dev/stdin >secrets/hosts/scaleway/scw.yaml)
  ln -s "$ROOT/tests/fixtures/fake-chatbot-tools.sh" "$TRIAL/bin/curl"
  printf 'sk-ant-fixture-claude-0001\n9b2d4e60-0000-4000-8000-000000000002\nghp_fixtureGithub0001\noperator@example.test\n' \
    | CURL="$TRIAL/bin/curl" TERRAFORM="$ROOT/tests/fixtures/fake-scaleway-terraform.sh" FAKE_CA="$(cat "$TRIAL/tls/ca.crt")" \
      FAKE_ARGV=/dev/null FAKE_SENT=/dev/null sh "$work/scripts/seal-scaleway-chatbot.sh"
  # Two things cannot be the real ones: where the certificate comes from, and an image that is in no registry.
  yq -i ".spec.acme.server = \"https://$DATABASE:14000/dir\" | .spec.acme.skipTLSVerify = true" "$work/$APP/issuer.yaml"
  yq -i '.images[0] |= (del(.digest) | .newTag = "trial")' "$work/$APP/kustomization.yaml"
  push "trial"
  docker tag "$image" ghcr.io/peterstorm/chatbot:trial
  docker save ghcr.io/peterstorm/chatbot:trial -o "$TRIAL/image.tar"
}

boot() {
  local vm
  vm=$(nix build --no-link --print-out-paths --impure --expr \
    "import $ROOT/tests/scaleway-trial/vm.nix (builtins.getFlake \"git+file://$ROOT\").nixosConfigurations.scaleway")
  NIX_DISK_IMAGE="$TRIAL/disk.qcow2" nice -n 10 "$vm"/bin/run-*-vm </dev/null >"$TRIAL/console.log" 2>&1 &
  echo $! >"$TRIAL/pid"
}

up() {
  prepare "${1:?which image?}"
  say "prepared"
  boot
  ready
}

ready() {
  wait_for 600 "the node answers ssh" node true
  wait_for 1200 "Redis: synced and healthy" synced redis # the first start pulls every image
  wait_for 900 "the chatbot: synced and healthy" synced chatbot
  wait_for 180 "a certificate was issued" node "kubectl -n chatbot wait --for=condition=Ready certificate/chatbot-tls --timeout=2s"
  wait_for 60 "/health answers 200 over HTTPS" answers /health
  local issuer path
  issuer=$(visitor -v -o /dev/null "https://$HOST/health" 2>&1 | grep 'issuer:') || fail "no certificate was shown"
  case $issuer in *Pebble*) say "it is served with that certificate" ;; *) fail "it is served with another certificate: $issuer" ;; esac
  for path in /widget/chatbot.js /admin/; do answers "$path" || fail "$path does not answer 200"; done
  say "the widget and the admin panel are served"
}

probe() { # probe NAMESPACE LABELS TARGET...: "yes" or "no" for each, from a new pod with these labels
  local namespace=$1 labels=$2; shift 2
  node kubectl -n "$namespace" run "probe-$RANDOM" --rm -i --quiet --restart=Never --pod-running-timeout=5m --image=ghcr.io/peterstorm/chatbot:trial \
    --image-pull-policy=Never --labels="$labels" --command -- bun - "$HOST" "$@" <<'JS'
import { connect } from 'node:net';
const [host, ...targets] = process.argv.slice(2);
// Cilium's proxy accepts every connection to the site and refuses the request (403), so there a request is made.
const site = (url) => fetch(url, { headers: { Host: host }, tls: { rejectUnauthorized: false, serverName: host }, signal: AbortSignal.timeout(5000) })
  .then((response) => (response.status === 200 ? 'yes' : 'no'), () => 'no');
const reaches = (target) => target.startsWith('https:') ? site(target) : new Promise((resolve) => {
  const at = target.lastIndexOf(':');
  const socket = connect({ host: target.slice(0, at), port: Number(target.slice(at + 1)) });
  const done = (answer) => { socket.destroy(); resolve(answer); };
  setTimeout(() => done('no'), 5000);
  socket.once('connect', () => done('yes'));
  socket.once('error', () => done('no'));
});
await Bun.sleep(3000); // Cilium has to learn the new pod's labels first
const answers = await Promise.all(targets.map(reaches));
targets.forEach((target, i) => console.log(answers[i], target));
process.exit(0);
JS
}
# From a pod with the labels of each kind of pod in the namespace. First from a pod elsewhere, which must
# reach everything: otherwise "cannot connect" would say nothing about the policies.
egress() {
  local server=("$DATABASE:5432" redis.redis.svc:6379 api.anthropic.com:443 example.com:80 198.51.99.9:80 198.51.99.9:443)
  local all=(
    "${server[@]}"
    "$DATABASE:80" "$DATABASE:8080" 169.254.42.42:80 10.9.9.9:80 192.168.77.7:80 198.51.99.9:8080
    argo-cd-argocd-server.argocd.svc:80 cert-manager-webhook.cert-manager.svc:443 kubernetes.default.svc:443
    "$NODE:6443" "$NODE:10250" "$NODE:22" "https://$NODE/health" 10.0.2.15:22
  )
  expect() { # expect WHO NAMESPACE LABELS TARGET...: it reaches these and no other
    local who=$1 namespace=$2 labels=$3 got; shift 3
    got=$(probe "$namespace" "$labels" "${all[@]}")
    [ "$(grep -cE '^(yes|no) ' <<<"$got")" -eq ${#all[@]} ] || fail "$who: the probe did not finish"$'\n'"$got"
    diff <(printf '%s\n' "$@" | sed '/^$/d' | sort) <(sed -n 's/^yes //p' <<<"$got" | sort) || fail "$who reaches something else than expected (> is what it reached)"
    say "$who reaches $# of ${#all[@]}, as it should"
  }
  local elsewhere=() t; for t in "${all[@]}"; do [ "$t" = redis.redis.svc:6379 ] || elsewhere+=("$t"); done # Redis has its own policy
  # Retried: after a reboot the site answers before the last of these servers is up.
  wait_for 300 "a pod in another namespace reaches ${#elsewhere[@]} of ${#all[@]}, as it should" expect "a pod in another namespace" default app=chatbot "${elsewhere[@]}"
  expect "the server" chatbot app=chatbot "${server[@]}"
  expect "the migrations" chatbot app=chatbot-migrate "$DATABASE:5432"
  expect "the knowledge update" chatbot app=chatbot-knowledge "$DATABASE:5432" api.anthropic.com:443 198.51.99.9:443
  expect "any other pod of the namespace" chatbot app=other
}

# under_load COMMAND...: visitors keep asking for the widget while it runs, and none may be refused. What goes wrong
# in a rollout takes a fraction of a second.
under_load() {
  local bad load log=$TRIAL/load.log
  trap 'node rm -f /run/load; wait' EXIT # also when the command fails
  node touch /run/load # it runs for as long as this file is there: killing ssh would leave it running
  node "ip netns exec outside sh -c 'for i in 1 2 3 4; do while [ -e /run/load ]; do curl -sk -o /dev/null -w \"%{http_code}\n\" --max-time 10 --resolve $HOST:443:$NODE https://$HOST/widget/chatbot.js; sleep 0.05; done & done; wait'" >"$log" &
  load=$!
  "$@"
  sleep 3; node rm /run/load; wait "$load"; trap - EXIT
  bad=$(grep -vc '^200$' "$log" || true)
  [ "$(wc -l <"$log")" -gt 200 ] || fail "too few requests to say anything"
  [ "$bad" -eq 0 ] || fail "$bad of $(wc -l <"$log") requests failed meanwhile: $(sort "$log" | uniq -c | tr '\n' ' ')"
  say "$(wc -l <"$log") requests meanwhile, none failed"
}
refresh() { node kubectl -n argocd annotate application chatbot argocd.argoproj.io/refresh=normal --overwrite >/dev/null; }
server() { node kubectl -n chatbot get pods -l app=chatbot -o name; }

rollout() { under_load three_rollouts; }
three_rollouts() {
  local before after round
  replaced() { after=$(server) && [ -n "$after" ] && [ "$after" != "$before" ] && [ "$(wc -l <<<"$after")" -eq 1 ]; }
  for round in 1 2 3; do
    before=$(server)
    sed -i "s/^CHAT_DAILY_COST_ALERT_USD=.*/CHAT_DAILY_COST_ALERT_USD=0.4$RANDOM/" "$work/$APP/settings.env"
    push "another warning level"
    refresh
    wait_for 600 "the new server has replaced the old one ($round of 3)" replaced
  done
}

release() { # the runbook's steps 6 to 8, for a newer image or an older one
  local image=${1:?which image?} tag
  tag=trial-$(docker image inspect "$image" --format '{{.Id}}' | cut -d: -f2 | cut -c1-12) || fail "no image $image"
  docker tag "$image" "ghcr.io/peterstorm/chatbot:$tag"
  docker save "ghcr.io/peterstorm/chatbot:$tag" -o "$TRIAL/$tag.tar"
  node k3s ctr images import "/trial/$tag.tar" >/dev/null
  rm "$TRIAL/$tag.tar"
  under_load deploy "$tag"
}
deploy() {
  local tag=$1
  runs() { # one server and it is the new one; otherwise what stands in the way
    local pods; pods=$(node "kubectl -n chatbot get pods -l 'app in (chatbot, chatbot-migrate)' --no-headers -o custom-columns=:.metadata.name,:.spec.containers[0].image,:.status.phase,:.status.containerStatuses[0].ready,:.status.containerStatuses[0].restartCount")
    [ "$(grep -v '^chatbot-migrate' <<<"$pods" | awk '{print $2, $3, $4}')" = "ghcr.io/peterstorm/chatbot:$tag Running true" ] || { printf '%s\n' "$pods"; return 1; }
  }
  yq -i ".images[0].newTag = \"$tag\"" "$work/$APP/kustomization.yaml"
  push "$tag"
  refresh
  wait_for "${RELEASE_WAIT:-600}" "$tag has replaced the other version" runs
  wait_for 120 "the chatbot: synced and healthy" synced chatbot
}

reboot() {
  local boot; boot=$(node cat /proc/sys/kernel/random/boot_id)
  node systemctl reboot || true
  another() { local now; now=$(node cat /proc/sys/kernel/random/boot_id) && [ "$now" != "$boot" ]; }
  wait_for 600 "the node is up again" another
  wait_for 900 "/health answers 200 over HTTPS" answers /health
}

down() {
  local pid; pid=$(cat "$TRIAL/pid" 2>/dev/null) || fail "no trial in $TRIAL"
  if grep -qaF "$TRIAL" "/proc/$pid/environ" 2>/dev/null; then # still ours, not a later process with its number
    kill "$pid"; while kill -0 "$pid" 2>/dev/null; do sleep 0.5; done
  fi
  say "stopped; its files are in $TRIAL"
}

command=${1:-}; [ $# -eq 0 ] || shift
case $command in
  up | ready | egress | rollout | release | reboot | down) "$command" "$@" ;;
  ssh) node "$@" ;;
  *) sed -n '2,14s/^# \{0,1\}//p' "$0"; exit 2 ;;
esac
