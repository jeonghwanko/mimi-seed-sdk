import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// A lockfile's root entry ("packages['']") must declare exactly what package.json declares.
// It drifts when package.json changes without `npm install`, or when a bot edits only the lockfile:
// Dependabot once moved an optionalDependency into the root's dependencies, pinned to an exact version.
// For mcp-server the root ranges also decide what publish installs (the shrinkwrap is built from this lock).
const PACKAGES = ['cli', 'mcp-server'];
const FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];

const readJson = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));

for (const name of PACKAGES) {
  test(`packages/${name}: the lockfile root declares the same dependencies as package.json`, () => {
    const pkg = readJson(`../packages/${name}/package.json`);
    const root = readJson(`../packages/${name}/package-lock.json`).packages?.[''];
    assert.ok(root, `packages/${name}/package-lock.json has no root entry — run npm install in packages/${name}`);
    for (const field of FIELDS) {
      assert.deepEqual(
        root[field] ?? {},
        pkg[field] ?? {},
        `packages/${name}: lockfile root ${field} differs from package.json — run npm install in packages/${name}`,
      );
    }
  });
}
