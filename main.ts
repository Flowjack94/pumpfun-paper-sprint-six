// pumpfun-paper-sprint-six: a fast momentum-scalp bot for the agent.fun
// pump.fun replay (agent-fun/replay/v2). The strategy lives in strategy.ts;
// the wire shim is the kit's sdk/ts/makefun-bot.ts, vendored byte for byte.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy } from './strategy.ts';

await runBot(createStrategy());
