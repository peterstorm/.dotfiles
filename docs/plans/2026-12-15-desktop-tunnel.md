# Desktop's own Cloudflare tunnel — state and Terraform follow-up (2026-12-15)

## Why

The desktop moved off the home LAN (now `192.168.1.98`) and the homelab is powered off. Every
Cloudflare path to the desktop rode the homelab's k8s tunnel (`homelab-k8s`,
`206b7a4a-a658-437d-a98b-c14c6e4cc286`) across the LAN to `192.168.0.80`, so all of them were dead.
Goal: SSH (and the inference ports) from the phone over WARP, wherever the desktop is, without
breaking anything when it returns to the LAN.

## What exists now

| Thing | Where | Managed by |
|---|---|---|
| Tunnel `desktop` = `79ad6bcc-612f-4240-bf9a-2af2b7910143` | Cloudflare account | **CLI** (`cloudflared tunnel create`) |
| Route `192.168.0.80/32` → `desktop`, default vnet `821bfe1c-…`, route id `0d94a6cd-f609-41f2-ad5a-89668d80fb75` | Cloudflare account | **CLI** (`cloudflared tunnel route ip add`) |
| Tunnel credentials | `secrets/hosts/desktop/cloudflared-tunnel.json` (sops) | git |
| `cloudflared` service + `desktop-vip` dummy holding `192.168.0.80/32` | `machines/desktop/cloudflared-tunnel.nix` | NixOS |

The homelab tunnel's `192.168.0.0/24` route is unchanged; the `/32` is more specific and wins for
`.80` only. See the module header for why the dummy interface is safe on the home LAN.

## Follow-up when the homelab is back (Terraform state lives there)

Declare the two CLI-made objects in `k8s/terraform-homelab/cloudflare/main.tf` and import them, so
nothing lives only in the dashboard (same drift the `homelab_lan` route comment describes):

```hcl
resource "cloudflare_zero_trust_tunnel_cloudflared" "desktop" {
  account_id = var.cloudflare_account_id
  name       = "desktop"
  config_src = "local"
}

resource "cloudflare_zero_trust_tunnel_cloudflared_route" "desktop_vip" {
  account_id = var.cloudflare_account_id
  tunnel_id  = cloudflare_zero_trust_tunnel_cloudflared.desktop.id
  network    = "192.168.0.80/32"
  comment    = "desktop — WARP reaches it on any network (machines/desktop/cloudflared-tunnel.nix)"
}
```

```sh
terraform import module.cloudflare.cloudflare_zero_trust_tunnel_cloudflared.desktop <account_id>/79ad6bcc-612f-4240-bf9a-2af2b7910143
terraform import module.cloudflare.cloudflare_zero_trust_tunnel_cloudflared_route.desktop_vip <account_id>/0d94a6cd-f609-41f2-ad5a-89668d80fb75
terraform plan   # expect only the route comment to change
```

Do not let Terraform generate a `tunnel_secret` for the imported tunnel: the secret already lives
in sops, and the secrets plan (2026-12-04) keeps generated secrets out of state where avoidable.

Optional, later: move `ssh-desktop` and `vllm-tcp` ingress (the work Mac's paths) from the homelab
tunnel to this one (`ssh://localhost:22`, `tcp://localhost:8000`) and repoint their CNAMEs, so they
work while the homelab is down too. Keep `tests/cloudflared-tcp-access-contract.sh` green.

## Rollback

Drop `./cloudflared-tunnel.nix` from `machines/desktop/default.nix`, `./system-apply.sh`, then
`cloudflared tunnel route ip delete 192.168.0.80/32` (and `cloudflared tunnel delete desktop` to
retire it entirely). That is exactly the pre-2026-12-15 state.
