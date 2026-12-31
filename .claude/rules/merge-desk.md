# A finished pull request

This is for the session that I talk to, never for a subagent. It holds where `command -v merge-desk` finds something, and for the
repositories of mine that `merge-desk` knows. Everywhere else leave it out.

When a pull request is **finished** (written, tested, reviewed, findings fixed, pushed), do not ask me in the session whether to
merge it. Hand it over, and I am asked in Telegram:

1. `merge-desk ready <repo>#<number> --by <claude|pi|agy> --review "<text>"`, in its worktree. When it refuses, fix what it says.
   - Not before the review is done: I take the mark for your word that it can be merged.
   - `--review` says how thorough the review was and what became of the findings, in at most 120 characters, such as "7 reviewers:
     23 found, 22 fixed, 1 deferred; fix reviewed, 0 found". Say it as it was: "not reviewed, one line in a README" is fine.
   - It prints what I will read. When Loom could not say, or says that changes are not reviewed, look into that first: commit or
     remove what is loose, or run the Fix Review that `branch-review` asks for. Then run it again.
   - I read the pull request's description in the same message, so begin it with what the change does and why.
   - `--accept-failures "<reason>"` only when every failed check fails for a reason outside the change, such as billing.
   - After another push it has to be run again. When something turns up after all: `merge-desk hold <repo>#<number> <reason>`.
   - In a public repository everybody can read the reasons and the text about the review.
2. `merge-desk wait <repo>#<number>` in the background. End your turn, and go on when it ends:
   - Claude Code: the Monitor tool with the longest timeout. When that runs out, start it again, up to eight times.
     After that tell me that nobody waits for the answer any more.
   - pi: the `monitor` tool.
   - agy: a background command.

   It says `… is merged as <commit>`: clean up, and go on with what waited for it. Or it says `… is not merged:` and why: fix what
   you can, push, and start at 1. After a no, stop and ask me what to change. When it ends with neither (exit code 2), nothing is
   known: tell me what it says, and take it for no answer.

Never merge it yourself, unless I tell you to in the session.
