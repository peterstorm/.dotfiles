# A Telegram message when a unit fails, sent through reclaw's bot to reclaw's authorized user. A unit opts in:
#
#   systemd.services.<name>.onFailure = [ "failure-alert@%n.service" ];
#
# The message carries the host, the unit and the last lines of the unit's journal, so opt in only units whose
# output holds no secret (router-state-check prints none: a PSK reads "matches" or "differs"). The bot token
# reaches curl on stdin (`-K -`), never argv. If Telegram refuses, this unit fails too, with Telegram's reason,
# in `systemctl --failed`.
{ config, lib, pkgs, util, ... }:

let
  # A bot's private chat with a user has the user's id: reclaw's first authorized user.
  chatId = lib.head (lib.splitString "," config.systemd.user.services.reclaw.environment.AUTHORIZED_USER_IDS);
  host = config.networking.hostName;
  send = pkgs.writeShellApplication {
    name = "failure-alert";
    runtimeInputs = [ pkgs.coreutils pkgs.curl pkgs.jq pkgs.systemd ];
    text = ''
      unit="$1"
      journal=$(journalctl -u "$unit" -n 25 --no-pager -o cat 2>&1) || journal="(journalctl failed: $journal)"
      text=$(printf '%s: %s failed\n\n%s' "${host}" "$unit" "$journal" | head -c 3900)
      reply=$(printf 'url = "https://api.telegram.org/bot%s/sendMessage"\n' "$TELEGRAM_TOKEN" \
        | curl -sS --max-time 20 -K - --data-urlencode "chat_id=${chatId}" --data-urlencode "text=$text")
      if ! jq -e '.ok == true' <<<"$reply" >/dev/null; then
        echo "telegram refused the alert: $(jq -c '{error_code, description}' <<<"$reply" 2>/dev/null || echo "$reply" | head -c 200)" >&2
        exit 1
      fi
    '';
  };
in
(util.sops.mkSecretsAndTemplatesConfig
  [ ] # the token is reclaw's secret, declared in roles/reclaw
  [
    ({ config }: {
      name = "failure-alert-env";
      content = "TELEGRAM_TOKEN=${config.sops.placeholder."reclaw-telegram-token"}\n";
      owner = "root";
      group = "root";
      mode = "0400";
    })
  ]
  {
    systemd.services."failure-alert@" = {
      description = "Telegram alert: %i failed";
      serviceConfig = {
        Type = "oneshot";
        EnvironmentFile = config.sops.templates."failure-alert-env".path;
        ExecStart = "${send}/bin/failure-alert %i";
      };
    };
  }
) { inherit config lib; }
