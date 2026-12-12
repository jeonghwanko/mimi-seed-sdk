import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { configDefaults, defineConfig } from 'vitest/config';

// `#core/<path>.js` → packages/core/src/<path>.ts. 런타임(Node)은 package.json "imports" 로
// dist/core 를 보지만, 테스트는 빌드 없이 core **소스**를 봐야 한다 — tsconfig.lint.json 의 paths 와
// 같은 매핑이다(vite 는 paths 를 읽지 않는다). cli 의 vitest.config.ts 도 같은 alias 를 쓴다.
const coreSrc = fileURLToPath(new URL('../core/src/', import.meta.url)).replaceAll('\\', '/');

// 실제 PowerShell 을 띄우는 파일은 서로, 그리고 나머지 워커와 CPU 를 놓고 경쟁하지 않게 한다.
// 제품의 DPAPI 시간 제한은 그대로 검증한다.
const windowsNative = ['credential-envelope', 'credential-store', 'video-media-gen']
  .map((name) => `src/__tests__/${name}.test.ts`);

// 커버리지는 **게이트가 아니라 지도**다. 임계값을 걸지 않는 이유: 숫자를 맞추려고
// 의미 없는 테스트를 쓰게 되고, 이 저장소의 테스트 규약("함정을 테스트한다")과 정면으로
// 어긋난다. 목적은 "어느 모듈이 한 번도 실행되지 않는가"를 보이게 하는 것뿐이다.
//   npm run coverage
export default defineConfig({
  resolve: {
    alias: [{ find: /^#core\/(.+)\.js$/, replacement: `${coreSrc}$1.ts` }],
  },
  test: {
    projects: process.platform === 'win32' ? [
      {
        extends: true,
        test: { name: 'windows-native', include: windowsNative, maxWorkers: 1, sequence: { groupOrder: 1 } },
      },
      {
        extends: true,
        test: { name: 'main', exclude: [...configDefaults.exclude, ...windowsNative], sequence: { groupOrder: 2 } },
      },
    ] : undefined,
    // 기본 5초는 저장소 전체를 읽는 가드(hygiene·ai-model·docs-drift)에 빠듯하다 — 부하 걸린
    // 로컬 머신이나 느린 windows-latest 러너에서 로직과 무관한 타임아웃 실패가 났다. 행(hang) 감지용
    // 상한으로만 쓰므로 넉넉하게 잡는다.
    testTimeout: 30_000,
    // 사람·LLM 에게 보이는 문구는 resolveLang() 을 따른다(MIMI_SEED_LANG > settings.json > 로캘). 기본은 원문인
    // 한국어로 고정한다 — 아니면 실행 머신의 로캘(CI 러너는 영어)에 따라 결과가 바뀐다. 영어 경로는 각 테스트가
    // vi.stubEnv('MIMI_SEED_LANG', 'en') 이나 buildServer({ lang: 'en' }) 로 명시해 검증한다.
    // 쓰기·파괴적 도구를 부르는 테스트가 실제 ~/.mimi-seed/audit 에 기록을 남기지 않게 한다 (lib/audit-log.ts).
    // 텔레그램 승인의 공유 상태(lib/telegram-relay.ts)도 같은 이유로 임시 폴더에 둔다.
    env: {
      MIMI_SEED_LANG: 'ko',
      MIMI_SEED_TELEMETRY: '0',
      MIMI_SEED_AUDIT_DIR: path.join(os.tmpdir(), `mimi-seed-audit-test-${process.pid}`),
      MIMI_SEED_APPROVAL_STATE_DIR: path.join(os.tmpdir(), `mimi-seed-approval-test-${process.pid}`),
    },
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'html'],
      reportsDirectory: './coverage',
      include: ['src/**/*.ts'],
      exclude: ['src/__tests__/**', 'src/**/*.d.ts'],
    },
  },
});
