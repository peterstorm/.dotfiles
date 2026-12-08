-- relay.nvim: ship selections into a running Claude Code or Pi session.
-- `dev = true`: the checkout at ~/dev/nvim-plugins/relay.nvim where one exists, otherwise
-- cloned from GitHub (see `dev` in config/lazy.lua). Pi's half is pi/extensions/nvim-relay.
return {
  {
    "peterstorm/relay.nvim",
    dev = true,
    main = "relay",
    event = "VeryLazy",
    opts = {},
  },
}
