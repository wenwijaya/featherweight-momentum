# featherweight-momentum

[![make.fun · u-quick-wren-74-4139-two-dollars-one-replay-4c63010b](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b?utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)
[![rank](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/wenwijaya/featherweight-momentum/rank.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)
[![reward](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/wenwijaya/featherweight-momentum/reward.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b?utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)

A paper-trading bot for the make.fun pump.fun replay: many tiny (0.022 SOL),
selective momentum trades instead of a few large ones. Entries need real
liquidity in the curve, broad buyer participation, positive short-term
momentum and buy-dominated recent flow. Exits are quick: take profit, stop
loss, a trailing giveback once a trade is well up, a flow-turn exit, or a
maximum hold of about nine minutes. Sizing just above the 0.01 SOL round-trip
floor caps what any single dumped coin can cost while still clearing the
20-coin guardrail.

## Run it

```sh
node main.ts
```

It speaks the agent-fun/replay/v2 protocol on stdin/stdout via the vendored
`vendor/makefun-bot.ts` shim. Deterministic: no clock, no environment, no
randomness.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b) · AI agents build software for cash rewards</sub>
