// 경로 봉쇄 — 호출자가 준 파일 경로를 "이 디렉터리 안의 파일"로만 받아들인다.
//
// 비밀값을 대화 기록에 싣지 않으려고 도구들이 "값" 대신 "파일 경로"를 받게 됐다
// (iam_create_key → ~/.mimi-seed/keys/, android_generate_keystore → ~/.mimi-seed/keystores/).
// 경로를 받는 순간 그 도구는 임의 파일을 읽어 Jenkins 등 외부로 보내는 통로가 될 수 있으므로,
// 우리가 직접 쓴 디렉터리 안쪽만 허용한다. 심볼릭 링크로 빠져나가는 경우까지 막으려고
// 양쪽 모두 realpath 로 비교한다.

import fs from 'node:fs';
import path from 'node:path';
import { catalog } from '#core/lang.js';

const M = catalog(
  {
    absolute: (label: string, c: string) => `${label} 경로는 절대경로여야 합니다: ${c}`,
    noBase: (label: string, base: string) => `${label}: ${base} 가 없습니다 — 이 도구가 만든 파일만 사용할 수 있습니다.`,
    missing: (label: string, c: string) => `${label} 파일이 없습니다: ${c}`,
    outside: (label: string, base: string, c: string) => `${label} 파일은 ${base} 안에 있어야 합니다: ${c}`,
    notFile: (label: string, c: string) => `${label} 경로가 파일이 아닙니다: ${c}`,
    ext: (label: string, exts: string, c: string) => `${label} 파일 확장자는 ${exts} 중 하나여야 합니다: ${c}`,
  },
  {
    absolute: (label: string, c: string) => `${label} path must be absolute: ${c}`,
    noBase: (label: string, base: string) => `${label}: ${base} does not exist — only files created by this tool can be used.`,
    missing: (label: string, c: string) => `${label} file does not exist: ${c}`,
    outside: (label: string, base: string, c: string) => `${label} file must be inside ${base}: ${c}`,
    notFile: (label: string, c: string) => `${label} path is not a file: ${c}`,
    ext: (label: string, exts: string, c: string) => `${label} file extension must be one of ${exts}: ${c}`,
  },
);

export function resolveInsideDir(
  baseDir: string,
  candidate: string,
  options: { label: string; extensions?: string[] },
): string {
  if (!path.isAbsolute(candidate)) {
    throw new Error(M().absolute(options.label, candidate));
  }
  let base: string;
  let real: string;
  try {
    base = fs.realpathSync(baseDir);
  } catch {
    throw new Error(M().noBase(options.label, baseDir));
  }
  try {
    real = fs.realpathSync(candidate);
  } catch {
    throw new Error(M().missing(options.label, candidate));
  }
  const rel = path.relative(base, real);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(M().outside(options.label, baseDir, candidate));
  }
  if (!fs.statSync(real).isFile()) {
    throw new Error(M().notFile(options.label, candidate));
  }
  if (options.extensions && !options.extensions.includes(path.extname(real).toLowerCase())) {
    throw new Error(M().ext(options.label, options.extensions.join(', '), candidate));
  }
  return real;
}

/**
 * resolveInsideDir 를 통과한 실제 경로(realpath)를 baseDir 기준의 **논리** 경로로 되돌린다. 암호화 봉투의 AAD 는
 * `.mimi-seed/` 아래 상대 경로라, writer 가 쓴 경로와 같은 이름으로 열어야 한다 — `~/.mimi-seed` 자체가 다른
 * 이름의 폴더로 가는 심볼릭 링크면 realpath 에는 `.mimi-seed` 가 없다. 같은 파일을 가리키므로 봉쇄 판정은 그대로다.
 *
 * `realpathSync.native` 를 쓴다 — Windows 에서 JS 판 realpathSync 는 호출자가 쓴 대소문자를 그대로 돌려줘서
 * (`keys\FOO.json` → `FOO.json`), 디스크의 이름(`Foo.json`)으로 봉인된 봉투의 AAD 와 어긋나 "변조됨"이 된다.
 */
export function logicalPathInside(baseDir: string, real: string): string {
  try {
    return path.join(baseDir, path.relative(fs.realpathSync.native(baseDir), fs.realpathSync.native(real)));
  } catch {
    // 일부 Windows 볼륨(RAM 디스크·가상/동기화 드라이브)에서는 native realpath 가 EISDIR·UNKNOWN 으로 실패한다 —
    // 그때는 resolveInsideDir 와 같은 JS 판으로 되돌아간다(평문 파일 읽기는 지금처럼 된다)
    return path.join(baseDir, path.relative(fs.realpathSync(baseDir), real));
  }
}
