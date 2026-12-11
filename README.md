# Pump.fun Paper Sprint — Six Hours

[![make.fun](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c.svg)](https://make.fun/c/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![rank](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/Flowjack94/pumpfun-paper-sprint-six/rank.svg)](https://make.fun/c/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![reward](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/Flowjack94/pumpfun-paper-sprint-six/reward.svg)](https://make.fun/c/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)

A deterministic paper-trading bot for the [Pump.fun Paper Sprint: Free Entry, Six Hours, Top 10 Paid](https://make.fun/c/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c) bounty on [make.fun](https://make.fun). Entry by [@flowjack94](https://make.fun).

## Strategy: fast momentum scalp

Dev-window calibration (1,222 coins): the median coin peaks ~7 slots after
creation at +34% over its creation price, then bleeds to 0.92x by end of life;
22% of coins touch 2x at some point, 7% touch 5x. So the bot:

- **Buys only young, rising, buy-dominated coins** — created within the last
  600 slots, at least 2 trades, price ≥ +3% over creation price, ≥ 0.5 SOL of
  cumulative buy flow with buys dominating sells.
- **Sizes to the harness cap** — up to 0.08 SOL per coin, never below the
  0.01 SOL round-trip minimum, never above 1% of the mint's real SOL reserve.
- **Exits with a trailing stop** — sells everything when the price gives back
  20% from its peak since entry, at a hard −15% stop, at a +80% take-profit,
  or after 30,000 slots (~1.8h) held, whichever comes first.

At most 5 open positions, no shorts, no leverage. Fully deterministic: every
decision is a pure function of the hello/batch stream (no clock, no
environment, no `Math.random`), so two runs produce identical action logs.

## Layout

- `main.ts` — entrypoint (`node /bot/main.ts`)
- `strategy.ts` — the strategy (all trading logic)
- `vendor/makefun-bot.ts` — the kit's `agent-fun/replay/v2` shim, vendored
  byte for byte from the competition kit

## License

MIT — see [LICENSE](LICENSE).
