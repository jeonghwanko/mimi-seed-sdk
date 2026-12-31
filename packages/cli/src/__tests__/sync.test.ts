import { afterEach, describe, expect, it, vi } from 'vitest';
import { printCommandHelp, printHelp } from '../help.js';
import { MCP_BINS } from '../mcp-bin.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('sync CLI', () => {
  it.each(['ko','en'])('%s 도움말에서 세 명령과 승인 조건을 안내한다', (lang) => {
    vi.stubEnv('MIMI_SEED_LANG', lang);
    const out = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    expect(printCommandHelp('sync')).toBe(true);
    const help = String(out.mock.calls[0][0]);
    for (const action of ['pull','diff','apply']) expect(help).toContain('mimi-seed sync ' + action);
    expect(help).toContain('--approve <sha256> --yes');
    expect(help).toContain(lang === 'ko' ? 'docs/sync.ko.md' : 'docs/sync.md');
    out.mockClear();
    printHelp();
    expect(String(out.mock.calls[0][0])).toContain('mimi-seed sync');
    expect(MCP_BINS).toContain('mimi-seed-sync');
  });
});
