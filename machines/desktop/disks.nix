{ lib, ... }:
# Disks by serial: with two NVMe drives the kernel's nvme0/nvme1 numbering is not fixed, so a
# /dev/nvmeXn1 path here could make a reinstall format the wrong drive.
let
  mainDisk = "/dev/disk/by-id/nvme-Samsung_SSD_9100_PRO_2TB_S7YFNJ0Y405618P"; # M.2_1, CPU Gen5 x4
  secondDisk = "/dev/disk/by-id/nvme-Samsung_SSD_9100_PRO_2TB_S7YFNJ0L400473A"; # M.2_4, chipset Gen4 x4
in
{
  disko.devices = {
    # The second NVMe (2026-11-28) in M.2_4: PCIe 4.0 x4 behind the chipset's own 4.0 x4 uplink,
    # never M.2_2, which takes lanes from the second GPU (both GPUs still report x8). Measured with
    # fio O_DIRECT on this filesystem: 6.99 GB/s sequential 1 MiB reads, 1.70M 4 KiB random-read
    # IOPS, 6.77 GB/s writes.
    #
    # It holds ds4-native's Store replicas (copies of an Expert store, read beside the original so
    # the two drives' bandwidth adds up; ds4-native serving.md, Store replicas) and other bulk model
    # files. XFS, not ZFS: every reader is ds4-native's O_DIRECT io_uring at 4 KiB-aligned offsets,
    # which XFS serves straight from the drive, while ZFS would read whole records and the ARC would
    # cache bytes the engine already holds in its own RAM tier. Nothing here is the only copy (each
    # replica is a copy of a store on rpool, compared byte for byte when made), so ZFS's checksums
    # and snapshots buy nothing here. nofail: a missing drive costs the replicas, never the boot (the
    # ds4-native launchers then serve their store alone: inference_default_replicas).
    #
    # x-systemd.before=docker.service: nofail drops the mount's ordering before local-fs.target, so
    # without this Docker could restart an unless-stopped ds4-native container (which bind-mounts its
    # replica directory from here) before the drive is mounted, and the container would fail to start.
    # Ordering only: a missing drive delays Docker by the device timeout, it does not stop it.
    disk.nvme2 = {
      type = "disk";
      device = secondDisk;
      content = {
        type = "gpt";
        partitions.data = {
          size = "100%";
          content = {
            type = "filesystem";
            format = "xfs";
            extraArgs = [ "-L" "nvme2" "-s" "size=4096" ];
            mountpoint = "/models/nvme2";
            mountOptions = [ "noatime" "nofail" "x-systemd.before=docker.service" ];
          };
        };
      };
    };

    disk.main = {
      type = "disk";
      device = mainDisk;
      content = {
        type = "gpt";
        partitions = {
          ESP = {
            size = "1G";
            type = "EF00";
            content = {
              type = "filesystem";
              format = "vfat";
              mountpoint = "/boot";
              mountOptions = [ "umask=0077" ];
            };
          };
          zfs = {
            size = "100%";
            content = {
              type = "zfs";
              pool = "rpool";
            };
          };
        };
      };
    };

    zpool.rpool = {
      type = "zpool";
      rootFsOptions = {
        compression = "zstd";
        atime = "off";
        xattr = "sa";
        acltype = "posixacl";
        "com.sun:auto-snapshot" = "false";
        mountpoint = "none";
      };
      options.ashift = "12";

      datasets = {
        root = {
          type = "zfs_fs";
          mountpoint = "/";
          options.mountpoint = "legacy";
        };
        nix = {
          type = "zfs_fs";
          mountpoint = "/nix";
          options.mountpoint = "legacy";
        };
        home = {
          type = "zfs_fs";
          mountpoint = "/home";
          options.mountpoint = "legacy";
        };
        docker = {
          type = "zfs_fs";
          mountpoint = "/var/lib/docker";
          options = {
            mountpoint = "legacy";
            recordsize = "128K";
          };
        };
        # Model weights. Pre-compressed safetensors, read sequentially in ~1 MiB
        # chunks at load, never rewritten — so large records and no compression.
        models = {
          type = "zfs_fs";
          mountpoint = "/models";
          options = {
            mountpoint = "legacy";
            compression = "off";
            recordsize = "1M";
          };
        };

        # vLLM JIT cache: compiled kernels, CUDA graphs, /container-tmp. Many
        # small-to-medium text and object files that compress well, which is the
        # opposite of what the parent dataset is tuned for — a cold cache costs
        # ~20 minutes of compilation at startup, so it is worth keeping and worth
        # storing properly.
        "models/vllm-cache" = {
          type = "zfs_fs";
          mountpoint = "/models/vllm-cache";
          options = {
            mountpoint = "legacy";
            compression = "zstd";
            recordsize = "128K";
          };
        };

        # Native filesystem L2 KV offload tier introduced in r31 and restart-qualified
        # again by Infernal Invocation r18 (NATIVE_L2_PATH / NATIVE_L2_GB). FP8 KV blocks
        # are incompressible and written and read in large chunks. The quota is the point — NATIVE_L2_GB is a promise the runtime
        # makes about a directory, with nothing stopping it from filling the pool
        # underneath the 155 GiB checkpoint and /nix. Keep the two in step:
        # raising NATIVE_L2_GB past 512 means raising this quota first.
        "models/native-l2" = {
          type = "zfs_fs";
          mountpoint = "/models/native-l2";
          options = {
            mountpoint = "legacy";
            compression = "off";
            recordsize = "1M";
            quota = "512G";
          };
        };

        # DeepSeek-V4.1-Flash-1017 served by Project Maya (EXL3 3.5 bpw + the
        # Engram tables, its checkout and pack). Maya keeps the experts that do
        # not fit in VRAM in pinned RAM / the page cache and reads the rest from
        # the SSD on demand. ARC would cache the same bytes a second time out of
        # a 96 GB machine, so the dataset keeps only metadata in ARC.
        "models/ds41" = {
          type = "zfs_fs";
          mountpoint = "/models/ds41";
          options = {
            mountpoint = "legacy";
            compression = "off";
            recordsize = "1M";
            primarycache = "metadata";
          };
        };

        # DeepSeek's two Engram tables (203 GB), symlinked into the model folder.
        # The engine reads ~1 KB rows at random, 48 a token: under the parent's
        # 1M records with no data caching every row cost a 1 MB read (480 GB of
        # NVMe for a 6K-token prompt). Small records and a normal ARC instead.
        # Write these files with plain read/write (curl, dd): `cp` block-clones
        # on OpenZFS 2.4 and keeps the source's 1M blocks.
        "models/ds41/engram" = {
          type = "zfs_fs";
          mountpoint = "/models/ds41/engram";
          options = {
            mountpoint = "legacy";
            compression = "off";
            recordsize = "16K";
            primarycache = "all";
          };
        };

        # The DeepSeek-V4.1-Flash-1214 TrellisMX Flare package (360 GiB,
        # scripts/inference/deepseek/ds41-1214-trellismx). Flare reads its
        # Engram tables from disk at random, ~48 rows a token, like the engine
        # above: under the parent's 1M records with no data caching that capped
        # decode at ~148 tok/s (2026-12-16: the pool at 6.4K reads/s, 6.1 GB/s;
        # the card's 251-270 on the same core). Block size is per file, fixed
        # when it is written: the weights Flare loads once at start were
        # written at 1M, the eight engram-*.safetensors at this 16K, all with
        # plain read/write (dd), never `cp` (block clone keeps the source's
        # blocks). A file the downloader rewrites later takes 16K.
        "models/ds41/trellismx-1214" = {
          type = "zfs_fs";
          mountpoint = "/models/ds41/trellismx-1214";
          options = {
            mountpoint = "legacy";
            compression = "off";
            recordsize = "16K";
            primarycache = "all";
          };
        };

        # Local Inference Lab's 1214 TrellisMX 2.65 bpw v7 package (376 GiB, gb202-tp2-pool;
        # 2026-12-18). Its Engram tables were block-cloned from trellismx-1214's verified
        # files (identical sha256, so they keep that dataset's 16K records), the rest
        # downloaded. Created and filled by hand before this declaration (PR #81: declaring
        # a dataset that does not exist yet put an unmountable entry in fstab). Its snapshot
        # @duo-seed-2026-12-19 is the origin of warmind-1214-duo below: `zfs promote` that
        # dataset before destroying this one.
        "models/ds41/trellismx-1214-265" = {
          type = "zfs_fs";
          mountpoint = "/models/ds41/trellismx-1214-265";
          options = {
            mountpoint = "legacy";
            compression = "off";
            recordsize = "16K";
            primarycache = "all";
          };
        };

        # jcartu's WARMIND-1214 TrellisMX 2.65 bpw DUO package (the `duo` / `duo-warmind`
        # primaries; scripts/inference/deepseek/ds41-1214-duo). A ZFS clone of
        # trellismx-1214-265@duo-seed-2026-12-19: the 361 GiB of weight shards are
        # byte-identical, the 13 GiB that differs was downloaded, and all 156 files were
        # then hashed against jcartu's published sha256 (2026-12-19).
        "models/ds41/warmind-1214-duo" = {
          type = "zfs_fs";
          mountpoint = "/models/ds41/warmind-1214-duo";
          options = {
            mountpoint = "legacy";
            compression = "off";
            recordsize = "16K";
            primarycache = "all";
          };
        };
      };
    };
  };
}
