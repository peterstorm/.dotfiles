# Keeps interactive work from starving the cluster on this box (30G RAM, 7.5G swap, k3s and its pods included).
{ ... }:
{
  # One tmux pane may use 12G. tmux starts every pane in its own `tmux-spawn-<uuid>.scope`, and this drop-in
  # matches all of them. 2026-12-27: three parallel Loom typechecks (7G each) in one pane filled RAM and swap,
  # and the kernel killed Prometheus and ArgoCD. Same choices as reclaw-agents.slice (roles/reclaw):
  #   - MemoryMax without MemoryHigh: the biggest process dies, the pane is not throttled into a stall;
  #   - OOMPolicy=continue: systemd's default for a scope is `stop`, which ends the whole pane (shell and
  #     Claude session) when the kernel kills one process in it.
  systemd.user.units."tmux-spawn-.scope" = {
    overrideStrategy = "asDropin";
    text = ''
      [Scope]
      MemoryMax=12G
      MemorySwapMax=2G
      OOMPolicy=continue
    '';
  };
}
