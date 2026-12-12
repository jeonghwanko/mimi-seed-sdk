#!/usr/bin/env node
// mimi-seed-social-auth is both an npm bin and a subcommand loaded by index.ts.
import { runSocialSetup } from './setup-command.js';
import { setupMessages } from './setup-messages.js';
import { createSetupTerminal } from './setup-terminal.js';

const terminal = createSetupTerminal(process.stdin, process.stdout, () => {
  console.log(`\n${setupMessages().cancelled}`);
  terminal.close();
  // A pending OAuth listener might otherwise keep the process alive.
  process.exit(130);
});

try {
  if (!await runSocialSetup(process.argv.slice(2), terminal)) process.exitCode = 1;
} catch (error) {
  console.error(`\n  ❌ ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
} finally {
  terminal.close();
}
