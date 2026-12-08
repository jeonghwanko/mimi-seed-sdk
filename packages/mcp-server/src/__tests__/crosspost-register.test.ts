import { describe, expect, it, vi } from 'vitest';
import { withClient } from './helpers.js';
import { readPending, writePending } from '../crosspost/ledger.js';

// HOME is isolated: if the schema let the call through, the dry-run would read records under it, not the user's.
const h = await vi.hoisted(async () => {
  const nodeFs = await import('node:fs');
  const nodeOs = await import('node:os');
  const nodePath = await import('node:path');
  return { home: nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), 'mimi-crosspost-home-')) };
});
vi.mock('node:os', async (original) => {
  const actual = await original<typeof import('node:os') & { default: typeof import('node:os') }>();
  return { ...actual, homedir: () => h.home, default: { ...actual.default, homedir: () => h.home } };
});

const call = (args: Record<string, unknown>) =>
  withClient(async (client) => {
    const result = await client.callTool({ name: 'social_publish', arguments: args });
    return { isError: result.isError === true, text: (result.content as Array<{ text?: string }>).map((c) => c.text ?? '').join('\n') };
  }, { server: 'social' });

describe('social_publish — removed requestId', () => {
  it('is rejected with a reason instead of being dropped silently', async () => {
    const { isError, text } = await call({ targets: ['threads'], text: 'Launch', requestId: 'launch-1' });
    expect(isError).toBe(true);
    expect(text).toMatch(/Input validation error/);
    expect(text).toMatch(/requestId 는 더 이상 받지 않습니다.*repost/);
  });

  it('still previews when it is left out', async () => {
    const { text } = await call({ targets: ['threads'], text: 'Launch' });
    expect(text).toMatch(/"mode": "dry-run"/);
  });
});

describe('social_publish — YouTube isolation', () => {
  it('rejects legacy and mixed targets before posting or changing the ledger', async () => {
    const account = 'channel:example';
    const at = '2026-06-01T00:00:00.000Z';
    writePending('youtube', account, { postKey: 'old', state: 'unknown', at, attempt: 'attempt-1' });
    for (const args of [
      { targets: ['threads', 'youtube'] }, { targets: ['youtube'], confirm: true },
      { targets: ['threads'], youtube: {} }, { targets: ['threads'], markPosted: [{ platform: 'youtube', at }] },
    ]) expect((await call({ ...args, text: 'Example' })).isError).toBe(true);
    expect(readPending('youtube', account)).not.toBeNull();
  });
});
