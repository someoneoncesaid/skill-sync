#!/usr/bin/env node
import { main, formatError } from "../src/cli.mjs";

main().catch((error) => {
  process.stderr.write(`${formatError(error)}\n`);
  process.exitCode = 1;
});
