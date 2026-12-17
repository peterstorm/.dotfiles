{ pkgs, lib, config, inputs, util, ... }:
let
  # Desired persistent per-GPU power cap in watts, or null to leave the cards at
  # their firmware default.
  #
  # Why 400 (retuned 2026-09-14 from 450 after a live A/B under sustained
  # inference load): capping 450 → 400 dropped both cards 2-3 °C (GPU0 88 → 86,
  # GPU1 74 → 71) with the draw pinned at exactly 400 W and SM clocks mostly
  # recovered after a transient dip — the same workload, ~90 W less heat dumped
  # into an already heat-soaked case. GPU0 was flirting with its ~90 °C
  # boost-throttle point at 450 W; 400 W buys that headroom back for a modest
  # throughput cost (user-accepted). Upstream's sweep
  # (hardware/blackwell-power-limit-sweep.md) measures the 600 W Workstation
  # card holding ~300-305 Gflop/s/W flat across the whole 200-350 W band and
  # peaking only at full 600 W. 450 W is the highest cap the box has sustained
  # cleanly: 2026-08-18 decode tests ran sustained vLLM/Qwen3.8 load at 450 W
  # with no Xid, 61-73 C GPU temps, and ~20-25% more throughput than the
  # 350 W band — so 450 remains the proven fallback.
  #
  # Reliability history (2026-08-16): physical GPU0 (serial 1794425022466,
  # PCI 01:00.0) fell off the bus (Xid 79) three times under Qwen3.8 SGLang
  # load: once at 450 W and twice at 400 W. A Seasonic 1600 W Platinum PSU makes
  # aggregate PSU capacity unlikely, but does not distinguish the card, its
  # connector/cable, the slot/root path, or a TP-rank-0 driver/runtime failure.
  # 350 W was applied as diagnostic mitigation, not a fix, while the logical
  # GPU-order and physical-swap tests ran.
  #
  # Resolution (2026-08-18): 450 W restored as the operational cap after the
  # clean sustained-load window above, with the CPU cooler replacement in flight
  # (the package sat at ~94 C, and a hot CPU/VRM can erode PCIe signal margin —
  # see the triage runbook). Both Xid events at 400 W happened in that hot-CPU
  # window; the cooler swap (Arctic AIO) and the 2026-09-14 fan retune change
  # that thermal calculus, which is why 400 W is being retried. If Xid 79
  # recurs, revert to 450 W here and resume the physical-swap track. See
  # scripts/inference/runbooks/gpu-inference-crash-triage.md.
  #
  # This is a request, not an assertion: the service below clamps it into the
  # range the installed cards actually report. The SKU is confirmed as the
  # 600 W Workstation card, but a 300 W Max-Q would not share a valid range —
  # `nvidia-smi -pl` exits non-zero outside it, which would fail the unit on
  # every boot. Clamping means the same config survives a card swap.
  gpuPowerLimitWatts = 400;

  gpuTelemetryPython = pkgs.python3.withPackages (pythonPackages: [
    pythonPackages.nvidia-ml-py
  ]);

  # --- MediaTek MT7927 / MT6639 (Filogic 380) WiFi 7 + Bluetooth -------------
  #
  # The board's card is PCI 14c3:7927, which mainline does not claim: kernel
  # 6.18.41 ships no such modalias, and linux-firmware has mediatek/mt7925 but
  # nothing for MT6639. Both halves come from cmspam/mt7927-nixos, which builds
  # patched out-of-tree mt76 + bluetooth modules and extracts the firmware from
  # ASUS's Windows driver package.
  #
  # We take its packages but re-do their install layout, because the flake's
  # default does not work on NixOS:
  #
  #   * Modules go in updates/, not extra/. depmod ranks updates/ above kernel/
  #     but does NOT rank extra/ above it, so the flake's extra/ layout loses
  #     every name collision to the in-tree mt76 modules. Verified on the built
  #     tree: modules.dep resolved mt7925e to kernel/…/mt7925e.ko.xz and
  #     modules.alias carried only the in-tree 0717/7925 aliases — no 7927 — so
  #     the card would still not have been claimed.
  #
  #   * The BT RAM code is installed to mediatek/mt7927/ as well as
  #     mediatek/mt6639/. The patched btmtk requests it from the former.
  #
  #   * Each module is debug-stripped and then signed with kmodigest as
  #     installed, the order kbuild's modules_install uses (nixpkgs 2026-11 sets
  #     its cmd_sign to kmodigest). Signing writes the <module>.ko.cer that
  #     aggregateModules merges into modules.cer; without one the system's
  #     module tree fails to build. The fixup strip is off because it would
  #     drop the appended signature (kbuild's own .ko.xz output escapes it).
  #
  # The first two corrections match what other NixOS users of this card converged on.
  mt7927 = inputs.mt7927.packages.${pkgs.stdenv.hostPlatform.system};
  kver = config.boot.kernelPackages.kernel.modDirVersion;

  # Install built modules under updates/<dir>, as { "<subdir>" = [ files ]; }
  # ("" for the directory itself), each stripped and signed in place.
  installSignedModules = dir: layout: old: {
    nativeBuildInputs = (old.nativeBuildInputs or [ ]) ++ [ pkgs.buildPackages.kmodigest ];
    dontStrip = true;
    installPhase = ''
      runHook preInstall
      modDir="$out/lib/modules/${kver}/updates/${dir}"
    '' + lib.concatStrings (lib.mapAttrsToList (sub: files: ''
      install -dm755 "$modDir/${sub}"
      install -m644 ${lib.concatStringsSep " " files} "$modDir/${sub}"
    '') layout) + ''
      find "$out/lib/modules" -name '*.ko' -exec "$STRIP" --strip-debug {} \;
      find "$out/lib/modules" -name '*.ko' -exec kmodigest {} \;
      find "$out/lib/modules" -name '*.ko' | while IFS= read -r module; do
        test -f "$module.cer"
        tail -c 28 "$module" | grep -qF '~Module signature appended~'
      done
      runHook postInstall
    '';
  };

  mt7927Wifi = mt7927.wifi.overrideAttrs (installSignedModules "mt76" {
    "" = [ "mt76.ko" "mt76-connac-lib.ko" "mt792x-lib.ko" ];
    "mt7921" = [ "mt7921/*.ko" ];
    "mt7925" = [ "mt7925/*.ko" ];
  });

  mt7927Bluetooth = mt7927.bluetooth.overrideAttrs (installSignedModules "bluetooth" {
    "" = [ "btusb.ko" "btmtk.ko" ];
  });

  mt7927Firmware = mt7927.firmware.overrideAttrs (_: {
    installPhase = ''
      runHook preInstall
      install -Dm644 firmware/BT_RAM_CODE_MT6639_2_1_hdr.bin \
        "$out/lib/firmware/mediatek/mt7927/BT_RAM_CODE_MT6639_2_1_hdr.bin"
      install -Dm644 firmware/BT_RAM_CODE_MT6639_2_1_hdr.bin \
        "$out/lib/firmware/mediatek/mt6639/BT_RAM_CODE_MT6639_2_1_hdr.bin"
      install -Dm644 firmware/WIFI_MT6639_PATCH_MCU_2_1_hdr.bin \
        "$out/lib/firmware/mediatek/mt7927/WIFI_MT6639_PATCH_MCU_2_1_hdr.bin"
      install -Dm644 firmware/WIFI_RAM_CODE_MT6639_2_1.bin \
        "$out/lib/firmware/mediatek/mt7927/WIFI_RAM_CODE_MT6639_2_1.bin"
      runHook postInstall
    '';
  });
in
{
  imports = [
    inputs.disko.nixosModules.disko
    ./disks.nix
    ./comfyui.nix
    ./blender-previz.nix
    ./shelly-plug.nix
    ./cloudflared-tunnel.nix
    ./wifi.nix
    ./boot-default.nix
  ];

  # MT7927 WiFi + Bluetooth. Deliberately not importing
  # inputs.mt7927.nixosModules.default: it wires the same derivations in with the
  # upstream extra/ layout, which depmod ranks below the in-tree mt76 modules.
  # See the mt7927* definitions at the top of this file.
  hardware.firmware = [ mt7927Firmware ];

  # system-apply.sh evaluates the flake as root, and libgit2 refuses to open a
  # repository owned by a different user (error code 7) unless it is explicitly
  # trusted. The repo is peterstorm-owned by design, so this system-level git
  # config is what lets `sudo nixos-rebuild switch --flake .#` re-evaluate a
  # freshly pulled commit. System-level, not the home-manager user config,
  # because root performs the evaluation.
  programs.git = {
    enable = true;
    config = {
      safe.directory = [ "/home/peterstorm/.dotfiles" ];
    };
  };
  boot.extraModulePackages = [
    mt7927Wifi
    mt7927Bluetooth
  ];
  boot.kernelModules = [
    "mt7925e"
    "btmtk"
    "btusb"
    # Nuvoton NCT6799D super-I/O (fan tachs + PWM). Without this, Linux sees no
    # fan/PWM interfaces at all — only the asus-ec-sensors CPU_Opt tach — and
    # the fan curves are completely invisible. See asus-fan-control below.
    "nct6775"
  ];

  # ASPM on this card is the documented cause of stalled uploads and packet loss.
  services.udev.extraRules = ''
    ACTION=="add", SUBSYSTEM=="pci", \
      ATTR{vendor}=="0x14c3", ATTR{device}=="0x7927", \
      ATTR{link/l1_aspm}="0"
  '';

  # Home-manager IS folded into this system closure: the roles in flake.nix's
  # `hmUsers` are integrated via `home-manager.users` (lib/user.nix), so one
  # atomic `nixos-rebuild switch` applies the home profile (xmonad, nvim,
  # secrets, ...) together with the system — no window where the two layers
  # can disagree. `./hm-apply.sh desktop` is the same command: on NixOS hosts
  # it delegates to `./system-apply.sh`. The standalone
  # `homeManagerConfigurations` outputs cover non-NixOS hosts only (the work
  # Mac; there is no `homeManagerConfigurations.desktop`).

  boot.loader.systemd-boot.enable = true;
  boot.loader.efi.canTouchEfiVariables = true;

  # Two boot entries: the base/default system is headless so the RTX 6000 Pros
  # start empty for inference; the "graphical" specialisation starts SDDM +
  # XMonad on both cards. systemd-boot lists specialisations as their own entries.
  # The unattended default is always the newest generation's headless entry,
  # whatever was applied last: ./boot-default.nix.
  #
  # The desktop stays one command away without rebooting:
  #   systemctl isolate graphical.target    # bring XMonad up
  #   systemctl isolate multi-user.target   # drop it again
  #
  # mkForce is required, not optional: nixpkgs sets
  #   systemd.defaultUnit = mkIf (xserver.autorun || displayManager.enable) "graphical.target"
  # in services/misc/graphical-desktop.nix. That is a normal-priority definition,
  # so a second one here conflicts rather than overrides — and it is also why
  # `services.xserver.autorun = false` does nothing while SDDM is enabled.
  systemd.defaultUnit = lib.mkForce "multi-user.target";

  # Hand the default headless console back to the firmware framebuffer. With
  # modesetting on, nvidia-drm can move the console to another connector partway
  # through boot, which looks like a hang on a two-GPU/eight-output workstation.
  # X is not running in the base profile, so nothing needs KMS.
  hardware.nvidia.modesetting.enable = lib.mkForce false;

  specialisation.graphical.configuration = {
    # Gaming lives only in the graphical closure; the default inference profile
    # and the homelab do not install Steam or its services.
    imports = [ ../../roles/gaming ];

    # Names the active specialisation for system-apply.sh, whose `switch` would
    # otherwise activate the headless base from inside this profile.
    environment.etc."nixos-specialisation".text = "graphical\n";

    # Specialisations inherit the base definitions, including their mkForce
    # priority (50). Priority 40 is intentionally stronger so this opt-in profile
    # can reverse both headless defaults without creating equal-priority conflicts.
    systemd.defaultUnit = lib.mkOverride 40 "graphical.target";
    hardware.nvidia.modesetting.enable = lib.mkOverride 40 true;
  };

  # GPU-to-GPU PCIe P2P for multi-GPU inference (DS4 v8 / vLLM b12x allreduce).
  # RTX 6000 Pro (Blackwell) has no NVLink, so the allreduce path relies on
  # PCIe P2P. Requires "Above 4G Decoding" + "Resizable BAR" ON in BIOS, and
  # "ACS = Disabled" so there is no upstream translation to force P2P around.
  #
  # We use `iommu=pt` (passthrough), NOT `iommu=off`. Both give GPU↔GPU P2P the
  # untranslated path it needs, but they differ for every OTHER device:
  #
  #   * `iommu=off` tears the IOMMU out entirely. That broke the on-board
  #     MediaTek MT7927 WiFi: its firmware download is a DMA transfer, and with
  #     the AMD IOMMU fully off the MCU's replies never landed — dmesg showed
  #     `Message 00000010 timeout` → `Failed to get patch semaphore` →
  #     `hardware init failed`, and the card never came up. The exact same card
  #     worked on Ubuntu, whose only relevant difference was IOMMU left on.
  #   * `iommu=pt` keeps the IOMMU enabled and puts every device in a 1:1
  #     passthrough domain, so WiFi (and everything else) DMAs normally, while
  #     the GPUs still get an untranslated P2P path. This is the alternative the
  #     upstream direct-attach P2P notes record as working
  #     (`amd_iommu=on iommu=pt` with ACS disabled in firmware).
  #
  # The third parameter is unrelated to P2P. zfs_arc_max caps the ARC at 4 GiB;
  # OpenZFS on Linux otherwise takes half of RAM, which is exactly the half this
  # box needs for something else. 16 GiB until 2026-11-21: the GLM-5.3 engine
  # (ds4-native) reads its Expert store with O_DIRECT, which bypasses the ARC,
  # and turns every freed GiB into its pinned RAM tier (1.5 GiB = one more
  # Expert per layer), so the ARC keeps only /nix and metadata. Under `--ipc=host` the vLLM KV offload region
  # is an mmap in the host's /dev/shm, and the model load streams a ~155 GiB
  # checkpoint that is read once per start, sequentially, off a 1M-recordsize
  # dataset — so an unbounded ARC evicts pages that are reused to cache data
  # nobody reads twice. 4 GiB is ample for /nix and metadata.
  # pcie_aspm=off: disable PCIe Active State Power Management. The recurrent
  # failure on this box is Xid 79 "GPU has fallen off the bus" (GPU0, at both
  # 450 W and 400 W caps — see scripts/inference/runbooks/gpu-inference-crash-triage.md).
  # ASPM can drop a marginal PCIe link into a low-power state the GPU does not
  # cleanly resume from, which presents exactly as a bus dropout. Turning it
  # off is a low-risk, well-known Xid 79 mitigation and is orthogonal to the
  # nvidia driver's own powerManagement (already disabled in
  # roles/nvidia-graphics). Note: NVreg_EnableGpuFirmware=0 (a common companion
  # fix elsewhere) is NOT usable here — the Blackwell RTX 6000 Pro runs the
  # open kernel modules, which require GSP firmware, so GSP cannot be disabled.
  # Verify after reboot: `cat /proc/cmdline` shows pcie_aspm=off; then confirm
  # `journalctl -k | grep -i xid` stays clean under sustained load.
  # zfs_vdev_sync_read_max_active=64 (default 10): the per-vdev cap on in-flight
  # sync reads was the ceiling for small random reads — DS4.1 Engram rows are
  # 264 B lookups, 48 per token. fio 4K O_DIRECT randread on the 16K-record
  # engram dataset (2026-10-26): 10 -> 107k IOPS, 32 -> 181k, 64 -> 199k,
  # 128 -> 192k; 18.8 MB expert reads unchanged (10.8 GB/s, 2.3 ms at QD1).
  # The raw partition does ~1M IOPS, so the remaining gap is ZFS per-IO cost.
  boot.kernelParams = [ "iommu=pt" "amd_iommu=on" "zfs.zfs_arc_max=4294967296" "pcie_aspm=off" "zfs.zfs_vdev_sync_read_max_active=64" ];
  boot.extraModprobeConfig = ''
    options nvidia_uvm uvm_disable_hmm=1
    options nvidia NVreg_RegistryDwords="ForceP2P=0x11;RMForceP2PType=1;RMPcieP2PType=2;GrdmaPciTopoCheckOverride=1;EnableResizableBar=1"
  '';

  boot.supportedFilesystems = [ "zfs" ];
  boot.zfs.forceImportRoot = false;
  networking.hostId = "8a3f2c19";

  # Disable WiFi power-save. This is a fixed, mains-powered workstation, and the
  # MediaTek MT7927 drops the link under sustained load (e.g. a 155 GiB model
  # pull) when NetworkManager's default power management is on. Laptops keep the
  # default (battery); this is desktop-only. Wired is still preferable for the
  # big downloads — the onboard 2.5G/10G NICs need no config.
  networking.networkmanager.wifi.powersave = false;

  services.zfs = {
    autoScrub.enable = true;
    trim.enable = true;
  };

  zramSwap = {
    enable = true;
    algorithm = "zstd";
    memoryPercent = 50;
  };

  hardware.cpu.amd.updateMicrocode = true;

  # Escape hatches for a config-less XMonad.
  #
  # The system XMonad recompiles ~/.xmonad/xmonad.hs, which home-manager now
  # installs — but if that recompile ever fails you fall back to stock XMonad,
  # whose bindings are Alt-based rather than the Super-based ones in that file.
  # Stock's two useful bindings are Alt+Shift+Enter (terminal) and Alt+p
  # (launcher), and dmenu was missing, so Alt+p silently did nothing. On a box
  # whose whole purpose is to be reachable, leaving the fallback path broken is
  # not worth the two packages.
  environment.systemPackages = with pkgs; [
    dmenu
    xterm

    # Hardware diagnostics. These are on the installer ISO but were missing from
    # the installed system, which is backwards: this box's whole reason for
    # existing is two GPUs on a specific PCIe topology, and the P2P verification
    # steps in scripts/inference/runbooks/new-desktop-install.md are literally `lspci -PP` and
    # `lspci -vv | grep LnkSta`. Not having pciutils here meant the one machine
    # that needs to answer PCIe questions could not.
    pciutils
    usbutils
    nvme-cli
    dmidecode
    lshw
    smartmontools
    ethtool
  ];

  # The CPU keeps up with host-side rejection sampling and input prep on the
  # decode path (eager, not in the CUDA graphs), which is why this was
  # `performance`. Measured 2026-12-15 on DS4.1-1214 (ds4-native, 700-token
  # replies): performance 112.2 / 114.5 tok/s, powersave + EPP
  # balance_performance 114.0 / 114.9 — no cost, since amd-pstate-epp still
  # boosts at once under load — while idle PECI fell 56 -> 43 °C within 30 s.
  # The heat it saves is what lets the fan curves below stay low.
  powerManagement.cpuFreqGovernor = "powersave";
  systemd.tmpfiles.rules = [
    "w /sys/devices/system/cpu/cpu*/cpufreq/energy_performance_preference - - - - balance_performance"
  ];

  # /var/lib/docker is a ZFS dataset (see disks.nix), and dockerd's driver
  # auto-detection cannot land on overlay2 there: moby's overlay2 init refuses
  # ZFS outright, so it falls through to its `zfs` graphdriver. That driver
  # shells out to the `zfs` binary — and the NixOS module only puts
  # `boot.zfs.package` on dockerd's PATH when storageDriver is *explicitly*
  # "zfs". Leaving this unset is the difference between a working daemon and one
  # that fails to find zfs at startup, on the machine whose entire job is running
  # a 155 GiB container.
  virtualisation.docker.storageDriver = "zfs";

  # nvidia-smi -pl, declaratively, surviving reboots. Only defined when a limit
  # is actually chosen — see gpuPowerLimitWatts at the top of this file.
  # nvidiaPersistenced keeps the driver initialized, so the cap is not lost when
  # the last client detaches.
  #
  # Per GPU rather than globally, and clamped to each card's reported
  # [power.min_limit, power.max_limit], so an unsupported request is corrected
  # and logged instead of failing the unit.
  systemd.services.nvidia-power-limit = lib.mkIf (gpuPowerLimitWatts != null) {
    description = "Persistent power limit for the RTX 6000 Pro cards";
    wantedBy = [ "multi-user.target" ];
    after = [ "nvidia-persistenced.service" ];
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
      ExecStart = lib.getExe (pkgs.writeShellApplication {
        name = "nvidia-power-limit";
        runtimeInputs = [
          config.hardware.nvidia.package.bin
          pkgs.coreutils
        ];
        text = ''
          want=${toString gpuPowerLimitWatts}

          # The driver can still be settling when multi-user.target is reached;
          # persistenced ordering gets us close but is not a readiness contract.
          for _ in $(seq 1 30); do
            if nvidia-smi -L >/dev/null 2>&1; then break; fi
            sleep 1
          done
          if ! nvidia-smi -L >/dev/null 2>&1; then
            echo "nvidia-smi never became ready; leaving power limits alone" >&2
            exit 1
          fi

          for idx in $(nvidia-smi --query-gpu=index --format=csv,noheader); do
            lo=$(nvidia-smi -i "$idx" --query-gpu=power.min_limit \
                   --format=csv,noheader,nounits | tr -d ' ')
            hi=$(nvidia-smi -i "$idx" --query-gpu=power.max_limit \
                   --format=csv,noheader,nounits | tr -d ' ')
            # Reported as e.g. "600.00"; -pl takes whole watts.
            lo=''${lo%%.*}
            hi=''${hi%%.*}

            target=$want
            if [ "$target" -gt "$hi" ]; then
              echo "GPU $idx: requested ''${want}W above max ''${hi}W - clamping"
              target=$hi
            elif [ "$target" -lt "$lo" ]; then
              echo "GPU $idx: requested ''${want}W below min ''${lo}W - clamping"
              target=$lo
            fi

            echo "GPU $idx: setting power limit to ''${target}W (range ''${lo}-''${hi}W)"
            nvidia-smi -i "$idx" -pl "$target"
          done
        '';
      });
    };
  };

  # One-second, per-physical-GPU telemetry for the recurrent Xid 79 diagnosis.
  # Daily CSV files retain the final power/temperature/link samples across a
  # reboot without depending on Prometheus availability or scrape timing.
  systemd.services.gpu-telemetry-record = {
    description = "Record durable per-GPU health telemetry";
    wantedBy = [ "multi-user.target" ];
    wants = [ "nvidia-power-limit.service" ];
    after = [ "nvidia-persistenced.service" "nvidia-power-limit.service" ];
    environment = {
      GPU_TELEMETRY_DIR = "/var/lib/gpu-telemetry";
      GPU_TELEMETRY_INTERVAL = "1";
      GPU_TELEMETRY_SLOW_INTERVAL = "10";
      GPU_TELEMETRY_FSYNC_INTERVAL = "1";
      LD_LIBRARY_PATH = "/run/opengl-driver/lib";
    };
    serviceConfig = {
      Type = "simple";
      ExecStart = "${gpuTelemetryPython}/bin/python3 ${../../scripts/inference/shared/gpu-telemetry-record.py}";
      Restart = "always";
      RestartSec = "3s";
      DynamicUser = true;
      StateDirectory = "gpu-telemetry";
      StateDirectoryMode = "0750";
      UMask = "0027";
      CapabilityBoundingSet = "";
      RestrictAddressFamilies = [ "AF_UNIX" ];
      Nice = 10;
      IOSchedulingClass = "idle";
      NoNewPrivileges = true;
      PrivateTmp = true;
      ProtectHome = true;
      ProtectSystem = "strict";
      ReadWritePaths = [ "/var/lib/gpu-telemetry" ];
    };
  };

  # --- Fan control for the NCT6799D (ProArt X870E-CREATOR) ------------------
  #
  # The board's fan logic lives in a Nuvoton NCT6799D super-I/O chip exposed by
  # the nct6775 driver (binds as `nct6799`). Two hard-won facts shaped this:
  #
  #   * The stock BIOS SmartFan IV profile has a trap: the CPU_FAN curve
  #     references SYSTIN (motherboard temp, ~40 °C) instead of the CPU, so the
  #     CPU cooler idles at ~34 % duty while the package sits at Tjmax.
  #   * SmartFan IV mode (enable=5) is not trustworthy for our curves here:
  #     after a while the chip/EC re-asserts its own duty (~65 %) regardless of
  #     the register values we wrote, and write-back readouts drift. Manual mode
  #     (enable=1) is rock-solid — duty holds exactly until changed.
  #
  # So instead of fighting the chip's engine, this drives the cooler
  # (fan2/CPU_OPT) and the case fan (fan6) in MANUAL mode from userspace: a
  # long-running daemon (no timer unit) re-reads the CPU's PECI temp (temp8)
  # every 20 s, interpolates the curves, and writes the duties.
  # Deterministic, immune to the EC re-asserting registers, and self-healing:
  # every cycle repairs an enable flip-back within seconds and
  # Restart=on-failure recovers from transient sysfs failures.
  #
  # Timer trap (2026-08-18 incident, historical): the first version was a
  # oneshot + 60 s timer. OnUnitActiveSec with RemainAfterExit=true queued
  # no-op start jobs and duties were computed once from the cold boot temp —
  # fans sat at ~35 % while vLLM held the package >80 C; OnUnitActiveSec also
  # proved unreliable at re-arming, so an absolute-OnCalendar timer variant
  # fixed the trigger but kept 60 s granularity, which lagged load spikes by
  # up to a minute (PECI spiked 77 °C while a stale 50 °C duty was applied).
  # Replaced 2026-09 by this daemon: the 20 s loop re-applies duties fast
  # enough to ride out the chip's register re-asserts without a timer unit.
  #
  # Curves (PECI temp → duty 0-255) — retuned 2026-09-15, then eased to the
  # midpoint the same day after the 150/205 step proved too audible: base
  # duties still sit high enough that PECI stays under the release trigger
  # so the emergency valve fires rarely instead of cycling quiet ↔ full
  # tilt (the 2026-09-14 A/Bs live-verified the thermal cost of each step):
  #   * Cooler (pwm2/fan2, CPU_OPT): FLAT duty 130 (~1750 RPM incl. pump;
  #     110 → ~1550 RPM / Tctl 90.6, 150 → ~1950 RPM live-verified — fan
  #     speed is mostly a noise knob at near-zero thermal cost here).
  #   * Case fan (pwm6/fan6): 115 (45 %) @ 25 °C, rising with PECI, hard-
  #     ceilinged at duty 190 (~1560 RPM; 175 → ~1430 and 205 → ~1700
  #     live-verified, at 255 it reads ~2080).
  #   * Case fan (pwm3/fan3, CHA_FAN1): user-rewired during the swap; same
  #     curve, hard-ceilinged at duty 235 (~1440 RPM live-verified; duty
  #     167 → 1125).
  #
  # Case-fan ceiling rationale (live-verified 2026-09): with the stock 255
  # ceiling the case fans ramp to ~2080 RPM under load; the caps hold a
  # flat, quiet speed through the entire realistic load band (PECI 52-85 °C,
  # Tctl up to Tjmax — sustained-load probe held PECI 83-84 °C for 75 s+
  # with the cap flat). Above the caps a proportional guardrail (2026-12-15)
  # raises each fan from its cap toward 255 between PECI 78 and 84 °C (Tctl
  # ~89.5-95.5), so full speed is reached only at the CPU's own throttle
  # point. It replaced a binary release-to-255 at PECI >= 82 (hysteresis to
  # 76), which jumped the fans to full tilt. Heat is kept off that path at the
  # source: the CPU's balance_performance EPP (idle PECI ~43 °C) and the GPUs'
  # 400 W limit.
  #
  # 2026-09-14 hardware change, ear-verified A/B: the air cooler was swapped
  # for an Arctic AIO whose pump + rad fans ride one unified cable plugged
  # into CPU_OPT (fan2), NOT CPU_FAN. CPU_FAN (pwm1/fan1) is now empty — 0 RPM
  # tach, the EC runs the header full-speed (enable=0) and re-asserts that
  # mode, and register writes there never reach a device (a pwm1 duty-80 write
  # held in-register with zero RPM, temp, or sound change). The old pwm1
  # CPU-fan curve was removed with it. On fan2, manual-mode register writes DO
  # drive the device: duty 110 dropped it 2872 → 1560 RPM audibly while Tctl
  # rose only ~3 °C under full GPU load — the cooler is massively
  # overpowered, so this curve is mostly a noise control. Follow-up probes
  # the same day: duty 125 → ~1700 RPM / Tctl 90.0, duty 110 → ~1550 RPM /
  # Tctl 90.6 — fan speed is almost purely a noise knob here, so the curve
  # ran flat at 110 until the 2026-09-15 retune. fan3 (CHA_FAN1) gained a
  # tach in the rewire (user moved
  # a case fan onto it) and joins the daemon; PWM channels 1 (empty) and
  # 4/5/7 (no tach) stay on BIOS/EC defaults; the remaining case fans share
  # fan6's tach or are wired without tach feedback.
  systemd.services.asus-fan-control = {
    # Idle-quiet curves in both profiles (headless too since 2026-12-15): the
    # daemon runs the gentler curves while no GPU is busy and switches to the
    # load-tuned ones as soon as either GPU passes 15 % for a sample, holding
    # them ~60 s after. A burst can start on quiet curves for up to one 20 s
    # loop, harmless here: the cooler's speed costs <1 °C (110 vs 255 duty).
    environment.FAN_AUTO = "1";
    description = "PECI-driven fan duty controller for the NCT6799D (ProArt X870E-CREATOR)";
    wantedBy = [ "multi-user.target" ];
    after = [ "systemd-modules-load.service" ];
    serviceConfig = {
      Type = "simple";
      Restart = "on-failure";
      RestartSec = "10s";
      ExecStart = lib.getExe (pkgs.writeShellApplication {
        name = "asus-fan-control";
        runtimeInputs = [ pkgs.coreutils config.hardware.nvidia.package.bin ];
        text = ''
          # The /sys/class/hwmon index is probe-order dependent; find the
          # nct6799 chip by driver name instead.
          h=""
          for _ in $(seq 1 30); do
            for d in /sys/class/hwmon/hwmon*; do
              if [ -r "$d/name" ] && [ "$(cat "$d/name" 2>/dev/null)" = "nct6799" ]; then
                h=$d; break 2
              fi
            done
            sleep 1
          done
          if [ -z "$h" ]; then
            echo "nct6799 hwmon dir not found; is nct6775 loaded?" >&2
            exit 1
          fi

          set -e
          ed() { printf '%s\n' "$2" > "$h/$1"; }

          # Linear interpolation between (t0,p0) and (t1,p1); temps in millidegrees.
          interp() {
            t=$1; t0=$2; p0=$3; t1=$4; p1=$5
            if [ "$t" -le "$t0" ]; then echo "$p0"; return; fi
            if [ "$t" -ge "$t1" ]; then echo "$p1"; return; fi
            echo $(( p0 + (p1 - p0) * (t - t0) / (t1 - t0) ))
          }

          # Thermal guardrail, proportional (2026-12-15; replaces the binary
          # release-to-255 at PECI >= 82 with 76 °C hysteresis): above PECI
          # 78 °C (Tctl ~89.5) each fan rises from its cap toward 255,
          # reaching it only at PECI 84 °C (Tctl ~95.5). The Arctic's
          # PECI→Tctl offset is ~11.5 °C, so 84 is the CPU's own throttle
          # point: full speed is reached only when the CPU is already holding
          # itself back. A continuous ramp cannot flap, so no hysteresis
          # state is kept.
          guard() {
            interp "$peci" 78000 "$1" 84000 255
          }

          # Auto mode (FAN_AUTO=1, set for both profiles): while no
          # GPU has been busy (>= 15 % util) for ~60 s, run quiet curves
          # instead of the load-tuned ones below. Quiet curves reach the same
          # caps by PECI 72-75 °C, and the proportional 78-84 °C guard above
          # is shared, so CPU-only load (compiles, Steam) still gets full
          # cooling.
          auto=''${FAN_AUTO:-0}
          busy_hold=0
          mode=""

          # Main loop — re-apply every 20 s. Fast enough to repair the
          # chip/EC flipping pwm*_enable back within one cycle.
          while true; do
            peci=$(cat "$h/temp8_input")

            # GPU activity (auto mode only). Hold "busy" for 3 loops after the
            # last busy sample so bursty inference does not flap the curves.
            quiet=0
            if [ "$auto" = "1" ]; then
              umax=$(nvidia-smi --query-gpu=utilization.gpu \
                       --format=csv,noheader,nounits 2>/dev/null \
                     | sort -n | tail -n1 | tr -d ' ' || true)
              if [ "''${umax:-100}" -ge 15 ]; then
                busy_hold=3
              elif [ "$busy_hold" -gt 0 ]; then
                busy_hold=$((busy_hold - 1))
              fi
              if [ "$busy_hold" -eq 0 ]; then quiet=1; fi
              newmode=load; [ "$quiet" -eq 1 ] && newmode=quiet
              if [ "$newmode" != "$mode" ]; then
                echo "fan mode: $newmode (peci=$peci gpu_util=''${umax:-?})"
                mode=$newmode
              fi
            fi

            # Curves flattened 2026-12-15: each fan holds its floor until the
            # CPU is actually working (PECI 50 °C load / 55 °C quiet; idle
            # sits ~43 °C on the balance_performance EPP), ramps to its cap by
            # 70 / 75 °C, and only the guard above the cap passes 78 °C.

            # Cooler (fan2/CPU_OPT): Arctic AIO pump + rad fans on one cable.
            # Load: flat duty 130 (~1750 RPM) — live-verified Tctl 90.6 °C at
            # 110 vs 90.0 at 150/255 under full GPU load, so speed here is
            # mostly a noise knob. Quiet: 90 (~1300 RPM) to 55 °C, 130 by 72.
            d2=130
            if [ "$quiet" -eq 1 ]; then
              d2=$(interp "$peci" 55000 90 72000 130)
            fi
            if [ "$peci" -gt 78000 ]; then d2=$(guard 130); fi
            ed pwm2_enable 1
            ed pwm2 "$d2"

            # Case fan (fan6): cap 190 (~1560 RPM). Load: 115 (45 %) to
            # 50 °C, 190 by 70. Quiet: 85 to 55 °C, 190 by 75.
            d6=$(interp "$peci" 50000 115 70000 190)
            if [ "$quiet" -eq 1 ]; then
              d6=$(interp "$peci" 55000 85 75000 190)
            fi
            if [ "$peci" -gt 78000 ]; then d6=$(guard 190); fi
            ed pwm6_enable 1
            ed pwm6 "$d6"

            # Case fan (fan3/CHA_FAN1): user-rewired during the swap, cap 235
            # (~1440 RPM live-verified), the same shape as fan6.
            d3=$(interp "$peci" 50000 115 70000 235)
            if [ "$quiet" -eq 1 ]; then
              d3=$(interp "$peci" 55000 85 75000 235)
            fi
            if [ "$peci" -gt 78000 ]; then d3=$(guard 235); fi
            ed pwm3_enable 1
            ed pwm3 "$d3"

            sleep 20
          done
        '';
      });
    };
  };

  # (The 60 s timer variant was replaced 2026-09 by the daemon above — the
  # 20 s loop needs no timer unit at all.)

  # --- Native ds4 engine: Prometheus + ledger bridge -----------------------
  #
  # The native DeepSeek stack (ds4n-serve behind Project Maya) exposes its
  # counters on :8000 behind the shared API key, under llama.cpp/Maya names and
  # without a model label. Prometheus scrapes :8000 unauthenticated and the
  # durable recorder needs model-aware cumulative counters, so
  # scripts/inference/shared/ds4-native-metrics.py translates once and serves
  # the result unauthenticated on :8010. It only *reads* Maya's /metrics, live
  # when scraped: one read answers every scrape within FRESH_SECONDS (1 s, under
  # the switchers' 2 s idle-gate spacing), on a threaded server, so concurrent
  # scrapers share a read instead of queueing. It never writes to the engine's
  # stdin, so prefill and decode are not touched. When another runtime owns
  # :8000 (or the engine is stopped) the bridge answers 503 and the recorder
  # skips the interval.
  systemd.services.ds4-native-metrics = {
    description = "Expose the ds4-native engine's counters to Prometheus";
    wantedBy = [ "multi-user.target" ];
    after = [ "network.target" ];
    environment = {
      DS4_NATIVE_SOURCE = "http://127.0.0.1:8000";
      DS4_NATIVE_LISTEN = "0.0.0.0:8010";
      DS4_NATIVE_KEY_FILE = "/home/peterstorm/.config/ds4-flash/api-key";
    };
    serviceConfig = {
      Type = "simple";
      ExecStart = "${pkgs.python3}/bin/python3 ${../../scripts/inference/shared/ds4-native-metrics.py}";
      # Reads the operator's API key; ProtectHome=read-only still permits that.
      User = "peterstorm";
      Restart = "always";
      RestartSec = "5s";
      UMask = "0027";
      CapabilityBoundingSet = "";
      RestrictAddressFamilies = [ "AF_INET" "AF_INET6" ];
      NoNewPrivileges = true;
      PrivateTmp = true;
      ProtectSystem = "strict";
      ProtectHome = "read-only";
    };
  };

  # --- NVIDIA Hyperflare (GLM-5.3 v16): Prometheus + ledger bridge ---------
  #
  # `flare run` serves unauthenticated flare_* counters on :8000/metrics, but
  # with no model label and with prefix-cache reuse outside its prefill
  # counter. scripts/inference/shared/hyperflare-metrics.py translates on
  # demand (no poll loop, no cache: each scrape reads the engine's own
  # exposition plus /v1/models) and serves model-labelled hyperflare:* series
  # on :8011. Read-only; when another runtime owns :8000 it answers 503 and
  # the recorder skips the interval.
  systemd.services.hyperflare-metrics = {
    description = "Expose the Hyperflare engine's counters to Prometheus";
    wantedBy = [ "multi-user.target" ];
    after = [ "network.target" ];
    environment = {
      HYPERFLARE_SOURCE = "http://127.0.0.1:8000";
      HYPERFLARE_LISTEN = "0.0.0.0:8011";
      HYPERFLARE_KEY_FILE = "/home/peterstorm/.config/glm53/api-key";
    };
    serviceConfig = {
      Type = "simple";
      ExecStart = "${pkgs.python3}/bin/python3 ${../../scripts/inference/shared/hyperflare-metrics.py}";
      # Reads the operator's API key for /v1/models; ProtectHome=read-only still permits that.
      User = "peterstorm";
      Restart = "always";
      RestartSec = "5s";
      UMask = "0027";
      CapabilityBoundingSet = "";
      RestrictAddressFamilies = [ "AF_INET" "AF_INET6" ];
      NoNewPrivileges = true;
      PrivateTmp = true;
      ProtectSystem = "strict";
      ProtectHome = "read-only";
    };
  };

  # --- Local inference token ledger + stats page -------------------------------
  #
  # The homelab's Prometheus only keeps 30d of history and dies on cluster
  # wipes (k3s uninstall/reinstall), and inference-engine /metrics counters
  # reset with every container restart or runtime switch. To keep a true lifetime stat, record
  # per-interval token deltas into an append-only CSV on this box's disk
  # (/var/lib/vllm-stats/stats.csv) every 15 minutes, and render a
  # period-scoped stats page from it (tokens, models, energy, cloud-equivalent cost).
  # The CSV survives everything except the disk.
  systemd.services.vllm-stats-record = {
    description = "Append local inference token usage deltas to the durable ledger";
    # These bounds come from the explicit SGLang pre-ledger backfill row and
    # the final aggregate scrape before model-aware recording. Port 8000 served
    # only Qwen through SGLang in this interval, so these rows are attributable
    # facts; older mixed-runtime rows remain Historical aggregate.
    environment.VLLM_METRICS_URLS = "http://127.0.0.1:8000/metrics http://127.0.0.1:8001/metrics http://127.0.0.1:8010/metrics http://127.0.0.1:8011/metrics";
    environment.SHELLY_HOST = "192.168.0.58"; # the workstation's plug; see shelly-plug.nix
    # The page script reads its template, CSS and JS from here (a directory in the store, next to the script).
    environment.VLLM_STATS_PAGE_ASSETS = "${../../scripts/inference/shared/stats-page}";
    environment.VLLM_STATS_LEGACY_ATTRIBUTIONS = builtins.toJSON [
      {
        from_ts = 1786837395;
        through_ts = 1786846530;
        model = "qwen3.8-27b";
        engine = "sglang";
        endpoint = "http://127.0.0.1:8000/metrics";
      }
    ];
    serviceConfig = {
      Type = "oneshot";
      EnvironmentFile = config.sops.templates."shelly-plug-env".path;
      ExecStart = [
        "${pkgs.python3}/bin/python3 ${../../scripts/inference/shared/vllm-stats-record.py}"
        # The leading "-" lets a missing or unreachable plug fail this step without stopping the page render.
        "-${pkgs.python3}/bin/python3 ${../../scripts/inference/shared/vllm-stats-power-record.py}"
        "${pkgs.python3}/bin/python3 ${../../scripts/inference/shared/vllm-stats-page.py} --write"
      ];
    };
  };

  systemd.timers.vllm-stats-record = {
    description = "Run the local inference stats recorder every 15 minutes";
    wantedBy = [ "timers.target" ];
    timerConfig = {
      OnCalendar = "*:0/15";
      Persistent = true;    # catch up after downtime instead of skipping
      RandomizedDelaySec = 45;
    };
  };

  # Serve the token heatmap (and raw stats.csv) over HTTP:8090. Reached as
  # vllm-stats.peterstorm.io, an unproxied A record pointing straight here — so
  # LAN clients and WARP-enrolled devices resolve it, but the internet cannot
  # route to it. Read-only static files, and note there is no auth in front of
  # this: the unroutable address *is* the access control.
  systemd.services.vllm-stats-http = {
    description = "Serve the local inference stats heatmap over HTTP";
    wants = [ "network-online.target" ];
    after = [ "network-online.target" "vllm-stats-record.service" ];
    serviceConfig = {
      ExecStart = "${pkgs.python3}/bin/python3 -m http.server 8090 --bind 0.0.0.0 --directory /var/lib/vllm-stats/heatmap";
      Restart = "on-failure";
      RestartSec = 5;
      # read-only view of the heatmap dir; everything else is locked down
      ProtectSystem = "strict";
      ProtectHome = true;
      PrivateTmp = true;
      ReadOnlyPaths = [ "/var/lib/vllm-stats/heatmap" ];
      NoNewPrivileges = true;
      DynamicUser = true;
    };
    wantedBy = [ "multi-user.target" ];
  };

  # Reachable as `desktop.local` without hunting for an IP.
  #
  # The `wifi` role enables the avahi daemon and mDNS *resolution* for every
  # host. Publishing (announcing this box as `desktop.local`) is opt-in and set
  # here, because this is a fixed headless workstation you only ever reach over
  # SSH — unlike a laptop joining strange networks, which should stay quiet.
  # avahi.openFirewall defaults to true, so UDP 5353 is handled.
  services.avahi.settings = {
    publish = {
      disable-publishing = false;
      publish-addresses = true;
      publish-workstation = true;
    };
    # Only announce on the physical NICs. Without this, avahi also publishes
    # `desktop.local` on docker0 (172.17.0.1) and every transient docker
    # `br-*`/`veth*` bridge this box spins up for the vLLM containers, so a
    # client resolving the name can land on a non-routable address instead of
    # the LAN one. Whitelisting the real interfaces keeps the A record clean.
    server.allow-interfaces = [ "wlp10s0" "enp11s0" "enp12s0" ];
  };

  # Expose the concurrent inference endpoints (Qwen/DeepSeek/GLM on 8000 and
  # Muse on 8001, both --network host), the native engine's metrics bridge
  # (8010), the Hyperflare metrics bridge (8011), and the stats heatmap server
  # (8090). sshd opens 22 itself; the wifi role opens 8081. Merges with those.
  # The bridges are read-only and carry no secrets.
  networking.firewall.allowedTCPPorts = [ 8000 8001 8010 8011 8090 ];
}
