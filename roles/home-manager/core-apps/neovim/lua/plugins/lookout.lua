-- lookout.nvim: open PRs shown on the code you are in, and PR reviews in a tab (`:Review`), via gh.
-- `dev = true`: the checkout at ~/dev/nvim-plugins/lookout.nvim where one exists, otherwise
-- cloned from GitHub (see `dev` in config/lazy.lua).
return {
  {
    "peterstorm/lookout.nvim",
    dev = true,
    main = "lookout",
    event = "VeryLazy",
    opts = {},
  },
}
