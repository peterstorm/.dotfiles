#!/usr/bin/env bash
# A trial of the whole node in a local VM: this working tree's system and apps, the chatbot's real image,
# and stand-ins for the database, Let's Encrypt and GitHub (./vm.nix). It needs /dev/kvm, docker, 6 GB of memory,
# the internet (the charts' images) and ten to twenty minutes. No real key is used.
#
#   tests/scaleway-trial/run.sh up IMAGE   seal, boot, and wait until the chatbot answers over HTTPS
#   tests/scaleway-trial/run.sh ready      wait for that again, if "up" gave up
#   tests/scaleway-trial/run.sh egress     what each pod can and cannot connect to
#   tests/scaleway-trial/run.sh rollout    a changed setting rolls the server, and no request fails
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
work=$TRIAL/work
fail() { printf 'FAIL: %s\n' "$1" >&2; exit 1; }
say() { printf '%s %s\n' "$(date +%T)" "$1"; }

node() { # sshd starts a command without /etc/profile, so without the setting kubectl needs
  ssh -q -p 2222 -i "$TRIAL/ssh" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ConnectTimeout=5 \
    -o ServerAliveInterval=10 root@127.0.0.1 "export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; ${*:-exec bash -l}"
}
# From the other machine on the private network, which is where a visitor stands.
visitor() { node ip netns exec outside curl -sk --max-time 10 --resolve "$HOST:443:172.16.32.10" "$@"; }
# wait_for SECONDS WHAT COMMAND...
wait_for() {
  local until=$((SECONDS + $1)) what=$2; shift 2
  until "$@" >/dev/null 2>&1; do
    [ $SECONDS -lt $until ] || fail "gave up waiting: $what"
    if [ -e "$TRIAL/pid" ] && ! kill -0 "$(cat "$TRIAL/pid")" 2>/dev/null; then tail -n 20 "$TRIAL/console.log" >&2; fail "the VM stopped"; fi
    sleep 3
  done
  say "$what"
}
answers() { [ "$(visitor -o /dev/null -w "'%{http_code}'" "https://$HOST$1")" = 200 ]; }
synced() { [ "$(node kubectl -n argocd get application "$1" -o "jsonpath={.status.sync.status}/{.status.health.status}")" = Synced/Healthy ]; }
push() { git -C "$work" add -A && git -C "$work" commit -qm "$1" && git -C "$work" push -q origin HEAD:main; }

prepare() {
  local image=$1 tool
  for tool in age-keygen sops jq yq openssl docker ssh-keygen git; do command -v "$tool" >/dev/null || fail "needs $tool on PATH (nix shell nixpkgs#age nixpkgs#sops nixpkgs#jq nixpkgs#yq-go nixpkgs#openssl)"; done
  [ ! -e "$TRIAL" ] || fail "$TRIAL is there already: delete it first, or set TRIAL to a new directory"
  mkdir -p "$TRIAL/tls" "$TRIAL/bin"; chmod 700 "$TRIAL"
  age-keygen -pq=false -o "$TRIAL/age.txt" 2>/dev/null
  ssh-keygen -q -t ed25519 -N '' -f "$TRIAL/ssh"
  (
    cd "$TRIAL/tls"
    openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj /CN=trial-ca -keyout ca.key -out ca.crt
    openssl req -newkey rsa:2048 -nodes -subj /CN=trial -keyout server.key -out server.csr
    openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -days 30 -out server.crt -extfile <(echo "subjectAltName=IP:$DATABASE")
  ) 2>/dev/null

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
  ln -s "$ROOT/tests/fixtures/fake-chatbot-tools.sh" "$TRIAL/bin/curl"
  printf 'sk-ant-fixture-claude-0001\nre_fixture_resend_0001\nghp_fixtureGithub0001\n' \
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
    --image-pull-policy=Never --labels="$labels" --command -- bun - "$@" <<'JS'
import { connect } from 'node:net';
// Cilium's proxy accepts every connection to the site and refuses the request (403), so there a request is made.
const site = (url) => fetch(url, { headers: { Host: 'chat.dotslash.dev' }, tls: { rejectUnauthorized: false, serverName: 'chat.dotslash.dev' }, signal: AbortSignal.timeout(5000) })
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
const targets = process.argv.slice(2);
const answers = await Promise.all(targets.map(reaches));
targets.forEach((target, i) => console.log(answers[i], target));
process.exit(0);
JS
}
# From a pod with the labels of each kind of pod in the namespace. First from a pod elsewhere, which must
# reach everything: otherwise "cannot connect" would say nothing about the policies.
egress() {
  local all=(
    "$DATABASE:5432" redis.redis.svc:6379 api.anthropic.com:443 example.com:80 198.51.99.9:80 198.51.99.9:443
    "$DATABASE:80" "$DATABASE:8080" 169.254.42.42:80 10.9.9.9:80 192.168.77.7:80 198.51.99.9:8080
    argo-cd-argocd-server.argocd.svc:80 cert-manager-webhook.cert-manager.svc:443 kubernetes.default.svc:443
    172.16.32.10:6443 172.16.32.10:10250 172.16.32.10:22 https://172.16.32.10/health 10.0.2.15:22
  )
  expect() { # expect WHO NAMESPACE LABELS TARGET...: it reaches these and no other
    local who=$1 namespace=$2 labels=$3 got; shift 3
    got=$(probe "$namespace" "$labels" "${all[@]}")
    [ "$(grep -cE '^(yes|no) ' <<<"$got")" -eq ${#all[@]} ] || fail "$who: the probe did not finish"$'\n'"$got"
    diff <(printf '%s\n' "$@" | sed '/^$/d' | sort) <(sed -n 's/^yes //p' <<<"$got" | sort) || fail "$who reaches something else than expected (> is what it reached)"
    say "$who reaches $# of ${#all[@]}, as it should"
  }
  local elsewhere=() t; for t in "${all[@]}"; do [ "$t" = redis.redis.svc:6379 ] || elsewhere+=("$t"); done # Redis has its own policy
  expect "a pod in another namespace" default app=chatbot "${elsewhere[@]}"
  expect "the server" chatbot app=chatbot "${all[@]:0:6}"
  expect "the migrations" chatbot app=chatbot-migrate "$DATABASE:5432"
  expect "any other pod of the namespace" chatbot app=other
}

rollout() { # three times, each under load: what goes wrong takes a fraction of a second
  local before after bad load round log=$TRIAL/rollout.log
  node touch /run/load # it runs for as long as this file is there: killing ssh would leave it running
  node "ip netns exec outside sh -c 'for i in 1 2 3 4; do while [ -e /run/load ]; do curl -sk -o /dev/null -w \"%{http_code}\n\" --max-time 10 --resolve $HOST:443:172.16.32.10 https://$HOST/widget/chatbot.js; sleep 0.05; done & done; wait'" >"$log" &
  load=$!
  replaced() { after=$(node kubectl -n chatbot get pods -l app=chatbot -o name) && [ -n "$after" ] && [ "$after" != "$before" ] && [ "$(wc -l <<<"$after")" -eq 1 ]; }
  for round in 1 2 3; do
    before=$(node kubectl -n chatbot get pods -l app=chatbot -o name)
    sed -i "s/^CHAT_DAILY_COST_ALERT_USD=.*/CHAT_DAILY_COST_ALERT_USD=0.4$RANDOM/" "$work/$APP/settings.env"
    push "another warning level"
    node kubectl -n argocd annotate application chatbot argocd.argoproj.io/refresh=normal --overwrite >/dev/null
    wait_for 600 "the new server has replaced the old one ($round of 3)" replaced
  done
  sleep 3; node rm /run/load; wait "$load"
  bad=$(grep -vc '^200$' "$log" || true)
  [ "$(wc -l <"$log")" -gt 200 ] || fail "too few requests to say anything"
  [ "$bad" -eq 0 ] || fail "$bad of $(wc -l <"$log") requests failed during the rollouts: $(sort "$log" | uniq -c | tr '\n' ' ')"
  say "$(wc -l <"$log") requests during them, none failed"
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
  up | ready | egress | rollout | reboot | down) "$command" "$@" ;;
  ssh) node "$@" ;;
  *) sed -n '2,13s/^# \{0,1\}//p' "$0"; exit 2 ;;
esac
