import { runAction } from "./github/action.js";
process.exitCode = await runAction({
    env: process.env,
    stdout: (text) => process.stdout.write(text),
    fetchPage: fetch,
    now: new Date(),
});
