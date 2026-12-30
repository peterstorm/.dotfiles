-- relay.nvim: ship selections into a running Claude Code or Pi session.
-- `dev = true`: the checkout at ~/dev/nvim-plugins/relay.nvim where one exists, otherwise
-- cloned from GitHub (see `dev` in config/lazy.lua). Its halves in Pi and Claude Code are a Pi package
-- (pi/settings.json) and a Claude Code plugin (core-apps/claude), both from the same repo.
return {
  {
    "peterstorm/relay.nvim",
    dev = true,
    main = "relay",
    event = "VeryLazy",
    opts = {},
  },
}
