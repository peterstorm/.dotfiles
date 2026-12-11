-- relay.nvim: ship selections into a running Claude Code or Pi session.
-- `dev = true`: the checkout at ~/dev/nvim-plugins/relay.nvim where one exists, otherwise
-- cloned from GitHub (see `dev` in config/lazy.lua). Pi's half is pi/extensions/nvim-relay.
return {
  {
    "peterstorm/relay.nvim",
    dev = true,
    main = "relay",
    event = "VeryLazy",
    -- Enter right after the paste: Claude Code (v2.1.322) submits correctly even when the
    -- Enter lands in the same read as the paste, so the default 120 ms pause only costs time.
    opts = { submit_delay_ms = 0 },
  },
}
