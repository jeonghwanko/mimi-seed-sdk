#!/usr/bin/env node
import { runReleaseAssets } from './release-assets.js';

runReleaseAssets(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Store asset error');
  process.exitCode = 1;
});
