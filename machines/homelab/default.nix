{ pkgs, lib, config, ...}:
{
  imports = [ ./network.nix ./docker.nix ./router-state.nix ./failure-alert.nix ./memory-limits.nix ];


  fileSystems."/" =
    { device = "/dev/disk/by-uuid/d49bbbf1-ce0c-43a4-acc6-d34f4cb6ff29";
      fsType = "ext4";
    };

  fileSystems."/boot" =
    { device = "/dev/disk/by-uuid/5DA4-D7A8";
      fsType = "vfat";
    };

  hardware.cpu.amd.updateMicrocode = true;

  # This node has two IPv4s on the same /24 (eno1 192.168.0.28, wlp3s0
  # 192.168.0.29) and k3s advertised both as apiserver endpoints, so the
  # `kubernetes` ClusterIP had a second backend that vanishes whenever WiFi
  # drops — the same failure class as the stale 192.168.1.175 masterlease
  # (see k8s/README.md). Pin the single address the rest of the cluster
  # already resolves and routes to; WiFi stays usable for everything else.
  dotfiles.k3s.nodeAddress = "192.168.0.28";

}

