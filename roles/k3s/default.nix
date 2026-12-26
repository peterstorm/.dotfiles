{config, pkgs, lib, ...}:

# A single-node k3s server for Cilium (no flannel, no kube-proxy, no k3s network policy) and
# Argo CD with ksops (the age key synced below). Shared by homelab and scaleway; each machine pins
# its node address with dotfiles.k3s.nodeAddress.
let
  cfg = config.dotfiles.k3s;
in
{
  options.dotfiles.k3s.nodeAddress = lib.mkOption {
    type = lib.types.str;
    example = "192.168.0.28";
    description = ''
      The one IPv4 the node registers and the API server advertises (--node-ip,
      --advertise-address). Cilium's k8sServiceHost must be the same address: scaleway reads it from
      here, the homelab repeats it in k8s/terraform-homelab/helm-cilium. Required: a node with more than one
      address otherwise lets k3s advertise several, and the `kubernetes` ClusterIP gets a backend
      that can vanish (homelab: machines/homelab/default.nix).
    '';
  };

  options.dotfiles.k3s.extraFlags = lib.mkOption {
    type = lib.types.listOf lib.types.str;
    default = [ ];
    description = "More `k3s server` flags for this machine, after the shared ones.";
  };

  config = {
    services.k3s = {
      enable = true;
      role = "server";
      extraFlags = lib.concatStringsSep " " ([
        "--disable servicelb"
        "--disable traefik"
        "--disable-kube-proxy"
        "--write-kubeconfig-mode=644"
        "--flannel-backend=none"
        "--disable-network-policy"
        "--kubelet-arg=eviction-hard=imagefs.available<5%,nodefs.available<5%"
        "--kubelet-arg=eviction-minimum-reclaim=imagefs.available=5%,nodefs.available=5%"
        "--node-ip=${cfg.nodeAddress}"
        "--advertise-address=${cfg.nodeAddress}"
      ] ++ cfg.extraFlags);
    };

    # Cilium manages its own network security via BPF; NixOS iptables firewall
    # conflicts with Cilium's datapath and blocks pod-to-host traffic.
    networking.firewall.enable = lib.mkForce false;

    systemd.services.k3s-sops-age-key-sync = {
      description = "Sync SOPS age key to argocd namespace";
      after = [ "k3s.service" ];
      requires = [ "k3s.service" ];
      wantedBy = [ "multi-user.target" ];
      serviceConfig = {
        Type = "oneshot";
        RemainAfterExit = true;
        Environment = "KUBECONFIG=/etc/rancher/k3s/k3s.yaml";
      };
      path = [ config.services.k3s.package ];
      script = ''
        # wait for argocd namespace
        while ! k3s kubectl get namespace argocd >/dev/null 2>&1; do
          echo "Waiting for argocd namespace..."
          sleep 5
        done

        # create/update sops-age-key secret
        k3s kubectl create secret generic sops-age-key \
          --namespace=argocd \
          --from-file=keys.txt=/var/lib/sops-nix/keys.txt \
          --dry-run=client -o yaml | k3s kubectl apply -f -
      '';
    };
  };
}
