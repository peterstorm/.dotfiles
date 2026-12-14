# Docker address pools sized for the ARTEX v0.7.1 sandbox
# (docs/plans/2026-12-14-artex-v0.7.1-upgrade.md).
#
# artex-runner creates one internal network per task (artex-task-<id>) and
# removes it only when the task is deleted; v0.7.1's delete then fails on the
# still-attached worker and leaves it behind (fixed upstream in 7419ae5f,
# unreleased). The default pools carve /16s out of 172.17-31 and /20s out of
# 192.168, which left about 26 networks on this host: fewer than a month of
# tasks, after which every new task fails. /26s from 10.201.0.0/16 give 1024
# (a task network holds two containers and the gateway).
#
# 10.201.0.0/16 is clear of k3s (pods 10.42.0.0/16, services 10.43.0.0/16) and
# the LAN (192.168.0.0/24). Existing networks keep their subnets; live-restore
# (on by default) keeps containers running across the daemon restart this
# change causes. Guarded by tests/artex-repair-regression.test.mjs
# (group.artex-sandbox-topology).
{ ... }:
{
  virtualisation.docker.daemon.settings.default-address-pools = [
    { base = "10.201.0.0/16"; size = 26; }
  ];
}
