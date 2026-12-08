-- relay.nvim: ship selections into a running Claude Code or Pi session.
-- Local checkout while it is developed; skipped on machines that do not have it.
local dir = vim.fn.expand("~/dev/nvim-plugins/relay.nvim")

return {
  {
    dir = dir,
    name = "relay.nvim",
    main = "relay",
    cond = vim.uv.fs_stat(dir) ~= nil,
    event = "VeryLazy",
    opts = {},
  },
}
