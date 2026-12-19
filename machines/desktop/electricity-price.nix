# Danish electricity prices on the stats page, and a Telegram warning before expensive hours.
#
# scripts/inference/shared/electricity-price.py runs as its own oneshot, pulled in by every
# vllm-stats-record run (the 15-minute timer in default.nix) and finished before it, so the page always
# draws this tick's prices. Its own unit keeps the Telegram token out of the recorder and page scripts,
# and a failed fetch or send shows as a failed electricity-price.service instead of vanishing behind a
# "-" prefix; Wants (not Requires) means that failure never stops the page render.
#
# It calls Energi Data Service only when a day it needs is missing: history back to the first power
# reading, today, and tomorrow from 13:00 (when Nord Pool's day-ahead prices are out), retrying every
# 30 minutes until they are. Everything else is local.
#
# The full price is spot (DK2) + Radius Elnet's household tariff (Nettarif C, DT_C_01) + Energinet's
# transmission and system tariffs + elafgift + the supplier's markup, plus 25% VAT. Altid Energi has no
# per-kWh markup; its subscription is a fixed monthly fee, so it is not a price per kWh.
#
# Messages go through reclaw's Telegram bot (roles/reclaw) to its authorized user. The bot token is
# sealed for the desktop in secrets/hosts/desktop/telegram.yaml, copied from the homelab's
# reclaw.yaml without ever being written out (see secrets/README.md). The template renders an
# EnvironmentFile only root can read, so the token is neither in the store nor in the unit.
{ config, pkgs, util, ... }:

{
  imports = [
    (util.sops.mkSecretsAndTemplatesConfig
      [
        (util.sops.hostSecret "telegram-token" "telegram.yaml" "telegram_token" { owner = null; group = null; })
      ]
      [
        ({ config }: {
          name = "electricity-alert-env";
          content = ''
            TELEGRAM_TOKEN=${config.sops.placeholder."telegram-token"}
          '';
          owner = "root";
          group = "root";
          mode = "0400";
        })
      ]
      { })
  ];

  systemd.services.electricity-price = {
    description = "Danish electricity prices for the stats page, and Telegram warnings before expensive hours";
    wants = [ "network-online.target" ];
    after = [ "network-online.target" ];
    serviceConfig = {
      Type = "oneshot";
      EnvironmentFile = config.sops.templates."electricity-alert-env".path;
      ExecStart = "${pkgs.python3}/bin/python3 ${../../scripts/inference/shared/electricity-price.py} tick";
    };
    environment = {
      VLLM_STATS_DIR = "/var/lib/vllm-stats";
      ELPRICE_AREA = "DK2";
      ELPRICE_GRID_OWNER = "Radius Elnet A/S";
      ELPRICE_GRID_CODE = "DT_C_01";
      ELPRICE_SUPPLIER = "Altid Energi";
      # https://elselskaber.dk/altid-energi/ (checked 2026-12-18): no per-kWh markup, a tiered monthly fee.
      ELPRICE_SUPPLIER_NOTE = "Its subscription is a fixed monthly fee (18 kr up to 5,000 kWh a year, then 38, 58, 98, 127 and 156 kr by tier), so it is not in these prices.";
      ELPRICE_MARKUP = "0";
      ELPRICE_FACTOR = "1.5";
      ELPRICE_LEAD_MINUTES = "30";
      # reclaw's authorized user (roles/reclaw AUTHORIZED_USER_IDS): the bot only talks to this chat.
      TELEGRAM_CHAT_ID = "5061662914";
    };
  };

  # Every stats run ticks the prices first.
  systemd.services.vllm-stats-record = {
    wants = [ "electricity-price.service" ];
    after = [ "electricity-price.service" ];
  };
}
