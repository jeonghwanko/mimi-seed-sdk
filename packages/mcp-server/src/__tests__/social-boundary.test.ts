import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 앱 운영 서버(server.ts)는 소셜 코드를 import 하지 않는다 — 소셜 게시는 별도 서버(social-server.ts,
 * `mimi-seed-social-mcp`)다. register 호출만 빼고 import 가 남거나, 공용 모듈이 소셜 모듈을 끌어오면
 * 메인 서버가 다시 소셜 코드를 싣는다. server.ts 에서 정적 import 를 따라가며 소셜 경로에 닿는지 본다.
 * (도구 설명 번역표 i18n/tools-en/*.ts 는 문자열뿐이라 대상이 아니다.)
 */
const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const SOCIAL_PATHS = [
  'social/',
  'facebook/',
  'instagram/',
  'threads/',
  'tiktok-business/',
  'crosspost/',
  'lib/meta-auth.ts',
  'lib/meta-graph.ts',
  'registers/facebook.ts',
  'registers/instagram.ts',
  'registers/threads.ts',
  'registers/tiktok.ts',
  'registers/crosspost.ts',
  'registers/social-status.ts',
  'social-server.ts',
];

const isSocial = (rel: string) => SOCIAL_PATHS.some((p) => (p.endsWith('/') ? rel.startsWith(p) : rel === p));

/** 정적 import · re-export · 지연 import() 의 상대 경로 (`import type` 은 런타임에 사라지므로 뺀다). */
function relativeImports(file: string): string[] {
  const text = readFileSync(file, 'utf8');
  const specs: string[] = [];
  for (const m of text.matchAll(/^\s*(?:import|export)\s+(?!type\b)[^'"]*?from\s+['"](\.[^'"]+)['"]/gm)) specs.push(m[1]);
  for (const m of text.matchAll(/^\s*import\s+['"](\.[^'"]+)['"]/gm)) specs.push(m[1]);
  // 지연 import 도 결국 같은 프로세스에 싣는다.
  for (const m of text.matchAll(/\bimport\(\s*['"](\.[^'"]+)['"]\s*\)/g)) specs.push(m[1]);
  return specs;
}

function resolveTs(from: string, spec: string): string {
  const base = path.resolve(path.dirname(from), spec);
  const candidates = [base.replace(/\.js$/, '.ts'), `${base}.ts`, path.join(base, 'index.ts')];
  const found = candidates.find((c) => existsSync(c));
  if (!found) throw new Error(`${path.relative(SRC, from)}: cannot resolve ${spec}`);
  return found;
}

/** entry 에서 정적 import 로 닿는 파일 → 처음 닿은 경로. */
function reach(entry: string): Map<string, string[]> {
  const seen = new Map<string, string[]>([[entry, [path.relative(SRC, entry)]]]);
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.shift()!;
    for (const spec of relativeImports(file)) {
      const next = resolveTs(file, spec);
      if (seen.has(next)) continue;
      seen.set(next, [...seen.get(file)!, path.relative(SRC, next).replaceAll('\\', '/')]);
      queue.push(next);
    }
  }
  return seen;
}

describe('social boundary', () => {
  it('server.ts 에서 import (정적 · 지연) 로 소셜 코드에 닿지 않는다', () => {
    const reached = reach(path.join(SRC, 'server.ts'));
    const leaks = [...reached.entries()]
      .map(([file, chain]) => ({ rel: path.relative(SRC, file).replaceAll('\\', '/'), chain }))
      .filter(({ rel }) => isSocial(rel))
      .map(({ chain }) => chain.join(' → '));
    expect(leaks, leaks.join('\n')).toEqual([]);
  });

  it('검사가 실제로 소셜 경로를 잡는다 (social-server.ts 는 닿는다)', () => {
    const reached = [...reach(path.join(SRC, 'social-server.ts')).keys()].map((f) => path.relative(SRC, f).replaceAll('\\', '/'));
    expect(reached.filter(isSocial).length).toBeGreaterThan(5);
    expect(reached).toContain('lib/meta-auth.ts');
  });
});
