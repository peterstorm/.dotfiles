{pkgs, config, lib, inputs, ...}:
{

  home.sessionVariables = {
    EDITOR = "nvim";
  };

  programs.ssh = {
    enable = true;
    enableDefaultConfig = false;
    settings = {
      homelab = {
        hostname = "192.168.0.28";
        user = "peterstorm";
      };
      desktop = {
        hostname = "192.168.0.80";
        user = "peterstorm";
      };
    };
  };

  services.ssh-agent.enable = true;

  imports = [
    ./git
    ./tmux
    ./alacritty
    ./starship
    ./neovim
    ./nix-direnv
    ./pi
    ./claude
  ];

  programs.bash = {
    enable = true;
    shellAliases = {
      lock = "i3lock -c 000000";
      sus = "systemctl suspend";
      warpc = "warp-cli connect";
      warpd = "warp-cli disconnect";
      system-apply = "cd /home/peterstorm/.dotfiles && ./system-apply.sh";
      hm-apply = "cd /home/peterstorm/.dotfiles && ./hm-apply.sh";
      # Re-render Loom's Pi agents after pulling Loom. hm-apply does this too,
      # but Loom moves faster than the rebuild cycle.
      # From inside the checkout: the render resolves a TaskGraph from the working directory's repo.
      loom-sync = "(cd ~/dev/claude-plugins/loom && ./scripts/sync-pi-agents.sh)";
      pi-verify = "~/.dotfiles/pi/verify.sh";
    };
  };

  home.packages = with pkgs;[
    jq
    gh
    pavucontrol
    cloudflare-warp
    cachix
    firefox
    google-chrome
    gparted
    element-desktop
    discord
    slack
    vlc
    i3lock
    zoom-us
    obsidian
    docker-compose
    bun
    inputs.llm-agents.packages.${pkgs.stdenv.hostPlatform.system}.claude-code
    # Antigravity CLI (`agy`), not the IDE in overlays/antigravity.nix.
    inputs.llm-agents.packages.${pkgs.stdenv.hostPlatform.system}.antigravity-cli
    inputs.loom-tui.packages.${pkgs.stdenv.hostPlatform.system}.default
  ];

}

