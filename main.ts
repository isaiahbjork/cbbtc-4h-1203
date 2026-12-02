// Entry point for make.fun's grader: `node /bot/main.ts`, agent-fun/bars-replay/v1 on stdin/stdout.
import { runBars } from './vendor/makefun-bars.ts';
import { SessionRider } from './strategy.ts';

const bot = new SessionRider();
await runBars({
  onBatch(state, batch) {
    return bot.onBatch(state, batch);
  },
  onDone(state, done) {
    console.error(`session-rider: ${done.reason}, ${bot.fills} fills over ${bot.session + 1} sessions, ${bot.legs} legs, equity ${state.equity} quote units`);
  },
});
