{ ... }:
# One Scaleway block volume (k8s/terraform-scaleway, root_volume), which the instance sees on
# virtio-scsi as /dev/sda. scripts/install-scaleway-node.sh refuses to install unless that is the
# bootstrap image's one and only disk, so a different device name stops it before anything is
# erased. Filesystems mount by partition label afterwards; GRUB still goes to this path on every rebuild.
#
# BIOS boot partition plus ESP: GRUB is installed for both, so the disk boots whichever firmware
# the instance type starts with.
{
  disko.devices.disk.main = {
    type = "disk";
    device = "/dev/sda";
    content = {
      type = "gpt";
      partitions = {
        boot = {
          size = "1M";
          type = "EF02";
        };
        ESP = {
          size = "512M";
          type = "EF00";
          content = {
            type = "filesystem";
            format = "vfat";
            mountpoint = "/boot";
            mountOptions = [ "umask=0077" ];
          };
        };
        root = {
          size = "100%";
          content = {
            type = "filesystem";
            format = "ext4";
            mountpoint = "/";
            mountOptions = [ "noatime" ];
          };
        };
      };
    };
  };
}
