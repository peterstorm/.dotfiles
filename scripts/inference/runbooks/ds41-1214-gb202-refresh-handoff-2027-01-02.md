# Handoff: deepseek primary to the 2027-01-02 gb202 core (rev 7101e159)

Branch `feat/ds41-1214-gb202-refresh` (pins, manifest, contract test, Pi catalog name). Not merged.

## State (2027-01-02)
- Package `local-inference-lab/DeepSeek-V4.1-Flash-1214-BVT4.1-HYB-E4M3-2.54bpw-QAD-FLARE@7101e1599a3fcf79fecd4937279029969d0b24b8`
  (core `gb202-tp1+tp2-202701020447`; kernel stability refresh: flashinfer#1006, #1014, recipes#959).
- Downloaded and verified on desktop: `download-ds41-1214-trellismx.sh --verify` -> `PACKAGE OK` (139 files, 396201550740 bytes).
  Desktop worktree: `~/.dotfiles-ds41-repin` (same branch). Engram files hard-linked from the old `deployments/gb202-tp2-dcp2/`.
- Repo: deployment is now `gb202-tp2` (publisher's unified layout; card says 100 % VRAM-resident, DCP=2, 8,475,904 KV tokens).
  `tests/ds41-1214-trellismx-contract.sh` passes.
- The live `ds41-1214-flash-trellismx-tp2` container still runs the OLD revision (75f397ea, `gb202-tp2-dcp2`).

## Left to do
1. Cut over: stop the old container, run `scripts/inference/deepseek/ds41-1214-trellismx/switch-ds41-1214-trellismx.sh`
   (or run-...sh) from this branch. The model is down ~1 min while it loads.
2. Read the Flare boot log: confirm DCP=2 is on and KV tokens are ~8.48M. If not, roll back (old package files are still
   under `deployments/gb202-tp2-dcp2/`; re-pin to 75f397ea from main).
3. Coherence check at M=1,2,4,6 and a C=16+ burst; watch Flare logs for "prepared model reported device error".
4. Update `runbooks/ds41-1214-trellismx-flare-runbook-2026-12-16.md` (it still describes 75f397ea / 104 files / gb202-tp2-dcp2),
   and `pi/README.md` line ~208 (gb202-tp2-dcp2, 8.55M+ KV) with the boot numbers.
5. After a quiet day or two, consider retiring `pi/extensions/device-recovery.ts` (separate PR).
6. Free space later: delete the old `deployments/gb202-tp2-dcp2/` and old-layout weights only after the cutover is confirmed.
