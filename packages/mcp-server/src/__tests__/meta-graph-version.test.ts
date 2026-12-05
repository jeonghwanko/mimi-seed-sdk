import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GRAPH_VERSION, FACEBOOK_GRAPH, INSTAGRAM_GRAPH, FACEBOOK_OAUTH_DIALOG } from '../lib/meta-graph.js';

const srcRoot = fileURLToPath(new URL('../', import.meta.url));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return name === '__tests__' ? [] : sourceFiles(full);
    return full.endsWith('.ts') ? [full] : [];
  });
}

// Meta retires Graph versions on a schedule. A version written into a call site is a version nobody bumps.
describe('Meta Graph API version', () => {
  it('lives only in lib/meta-graph.ts', () => {
    const versioned = /(graph\.facebook\.com|graph\.instagram\.com|www\.facebook\.com)\/v\d+\.\d+/;
    const offenders = sourceFiles(srcRoot)
      .filter((file) => !file.endsWith(path.join('lib', 'meta-graph.ts')))
      .filter((file) => versioned.test(readFileSync(file, 'utf8')))
      .map((file) => path.relative(srcRoot, file));
    expect(offenders).toEqual([]);
  });

  it('every base URL carries the one version', () => {
    expect(GRAPH_VERSION).toMatch(/^v\d+\.0$/);
    for (const base of [FACEBOOK_GRAPH, INSTAGRAM_GRAPH, FACEBOOK_OAUTH_DIALOG]) {
      expect(base).toContain(`/${GRAPH_VERSION}`);
    }
  });
});
