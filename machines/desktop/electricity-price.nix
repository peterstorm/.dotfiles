# Danish electricity prices on the stats page, and a Telegram warning before expensive hours.
#
# scripts/inference/shared/electricity-price.py runs inside vllm-stats-record (every 15 minutes; see
# default.nix), before the page render. It calls Energi Data Service only when a day it needs is
# missing: history back to the first power reading, today, and tomorrow from 13:00 (when Nord Pool's
# day-ahead prices are out), retrying every 30 minutes until they are. Everything else is local.
#
# The full price is spot (DK2) + Radius Elnet's household tariff (Nettarif C, DT_C_01) + Energinet's
# transmission and system tariffs + elafgift + the supplier's markup, plus 25% VAT. Altid Energi has no
# per-kWh markup; its subscription is a fixed monthly fee, so it is not a price per kWh.
#
# Messages go through reclaw's Telegram bot (roles/reclaw) to its authorized user. The bot token is
# sealed for the desktop in secrets/hosts/desktop/telegram.yaml, copied from the homelab's
# reclaw.yaml without ever being written out (see secrets/README.md). The template renders an
# EnvironmentFile only root can read, so the token is neither in the store nor in the unit.
{ util, ... }:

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

  systemd.services.vllm-stats-record.environment = {
    ELPRICE_AREA = "DK2";
    ELPRICE_GRID_OWNER = "Radius Elnet A/S";
    ELPRICE_GRID_CODE = "DT_C_01";
    ELPRICE_SUPPLIER = "Altid Energi";
    ELPRICE_MARKUP = "0";
    ELPRICE_FACTOR = "1.5";
    ELPRICE_LEAD_MINUTES = "30";
    # reclaw's authorized user (roles/reclaw AUTHORIZED_USER_IDS): the bot only talks to this chat.
    TELEGRAM_CHAT_ID = "5061662914";
  };
}
