// 생성한 upload keystore 보관소 — ~/.mimi-seed/keystores/<앱>-<시각>/.
//
// android_generate_keystore 는 예전에 store/key 비밀번호와 keystore base64 전체를 도구 응답에
// 실었다. 그 값들은 대화 기록·클라이언트 로그에 평문으로 남고, 잃어버리면 앱 서명을 영구히
// 잃는 비밀이다. 이제 keystore 와 비밀번호는 0600 파일로만 존재하고, Jenkins 등록 도구는
// 이 디렉터리 안의 **경로**를 받는다 (jenkins_upload_keystore.keystore_path,
// jenkins_create_credential.secret_file).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeCredentialFile, writeCredentialJson } from '#core/atomic-write.js';
import { readCredentialFileSync } from '#core/credential-read.js';
import { isSealedCredentialFile } from '#core/credential-store.js';
import { catalog } from '#core/lang.js';
import { logicalPathInside, resolveInsideDir } from '../lib/path-containment.js';
import type { GeneratedKeystore } from './keystore.js';

const M = catalog(
  {
    keystoreBoth: 'keystore_base64 와 keystore_path 중 하나만 주세요.',
    keystoreNone: 'keystore_path(권장) 또는 keystore_base64 가 필요합니다.',
    secretBoth: 'secret 과 secret_file 중 하나만 주세요.',
    fieldNeeded: 'secret_file 을 쓰면 secret_field 도 필요합니다.',
    secretNone: 'secret_file + secret_field(권장) 또는 secret 이 필요합니다.',
    secretLabel: '서명 비밀 파일',
    readFailed: (file: string) => `서명 비밀 파일을 읽지 못했습니다: ${file}`,
    fieldMissing: (field: string, file: string) => `서명 비밀 파일에 ${field} 값이 없습니다: ${file}`,
  },
  {
    keystoreBoth: 'Give only one of keystore_base64 and keystore_path.',
    keystoreNone: 'keystore_path (recommended) or keystore_base64 is required.',
    secretBoth: 'Give only one of secret and secret_file.',
    fieldNeeded: 'secret_file also requires secret_field.',
    secretNone: 'secret_file + secret_field (recommended) or secret is required.',
    secretLabel: 'signing secrets file',
    readFailed: (file: string) => `Could not read the signing secrets file: ${file}`,
    fieldMissing: (field: string, file: string) => `The signing secrets file has no ${field} value: ${file}`,
  },
);

export const KEYSTORE_FILE = 'upload.jks';
export const SIGNING_SECRETS_FILE = 'signing.json';
export const SIGNING_SECRET_FIELDS = ['storePassword', 'keyPassword', 'keyAlias'] as const;
export type SigningSecretField = (typeof SIGNING_SECRET_FIELDS)[number];

/** 호출 시점에 계산한다 — 테스트가 홈 디렉터리를 바꿀 수 있어야 한다. */
export function keystoresDir(): string {
  return path.join(os.homedir(), '.mimi-seed', 'keystores');
}

export interface PersistedKeystore {
  dir: string;
  keystorePath: string;
  secretsPath: string;
  keyAlias: string;
  /** signing.json 이 이 컴퓨터의 키로 암호화돼 저장됐는가 — 그러면 폴더 백업만으로는 다른 컴퓨터에서 못 연다 */
  encrypted: boolean;
}

/** keystore 바이너리와 비밀번호 파일을 0600 으로 저장한다. label 은 영숫자·하이픈만 남긴다. */
export function persistGeneratedKeystore(ks: GeneratedKeystore, label: string): PersistedKeystore {
  const safeLabel = label.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'app';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = path.join(keystoresDir(), `${safeLabel}-${stamp}`);
  const keystorePath = path.join(dir, KEYSTORE_FILE);
  const secretsPath = path.join(dir, SIGNING_SECRETS_FILE);
  // 비밀번호부터 쓴다 — 암호화(keychain) 모드에서 키 저장소에 못 닿으면 이 쓰기가 실패하는데, keystore 를 먼저
  // 써 두면 비밀번호를 아무도 모르는 keystore 만 남는다. 이 순서면 실패해도 아무 파일도 남지 않는다.
  writeCredentialJson(secretsPath, {
    keystore: KEYSTORE_FILE,
    keyAlias: ks.keyAlias,
    storePassword: ks.storePassword,
    keyPassword: ks.keyPassword,
    createdAt: new Date().toISOString(),
  });
  writeCredentialFile(keystorePath, Buffer.from(ks.keystoreBase64, 'base64'));
  return { dir, keystorePath, secretsPath, keyAlias: ks.keyAlias, encrypted: isSealedCredentialFile(secretsPath) };
}

/** ~/.mimi-seed/keystores/ 안의 keystore 파일만 base64 로 읽는다. */
export function readKeystoreBase64(filePath: string): string {
  const real = resolveInsideDir(keystoresDir(), filePath, {
    label: 'keystore',
    extensions: ['.jks', '.keystore', '.p12'],
  });
  return fs.readFileSync(real).toString('base64');
}

/** jenkins_upload_keystore 입력 → base64. 직접 값(기존 호환)과 경로 중 정확히 하나. */
export function resolveKeystoreInput(input: { base64?: string; path?: string }): string {
  if (input.base64 && input.path) throw new Error(M().keystoreBoth);
  if (input.path) return readKeystoreBase64(input.path);
  if (input.base64) return input.base64;
  throw new Error(M().keystoreNone);
}

/** jenkins_create_credential 입력 → 비밀값. 직접 값(기존 호환)과 파일+필드 중 정확히 하나. */
export function resolveSecretInput(input: {
  secret?: string;
  secretFile?: string;
  secretField?: SigningSecretField;
}): string {
  if (input.secret !== undefined && input.secretFile) throw new Error(M().secretBoth);
  if (input.secretFile) {
    if (!input.secretField) throw new Error(M().fieldNeeded);
    return readSigningSecret(input.secretFile, input.secretField);
  }
  // 빈 문자열도 값이다 — main 의 `secret: z.string()` 은 ""(예: 비워 둔 플레이스홀더)를 그대로
  // 저장했다. 없음(undefined)과 빈 값을 구분한다.
  if (input.secret !== undefined) return input.secret;
  throw new Error(M().secretNone);
}

/** ~/.mimi-seed/keystores/ 안의 signing.json 에서 한 필드만 꺼낸다. */
export function readSigningSecret(filePath: string, field: SigningSecretField): string {
  const real = resolveInsideDir(keystoresDir(), filePath, { label: M().secretLabel, extensions: ['.json'] });
  let text: string;
  try {
    // 암호화 모드면 봉투다 — core 의 reader 로 연다 (사용자가 손으로 만든 평문 signing.json 도 그대로 읽힌다)
    text = readCredentialFileSync(logicalPathInside(keystoresDir(), real));
  } catch (error) {
    // 잠김·깨짐 이유를 덧붙인다 — reader 의 오류는 경로와 이유만 담는다
    throw new Error(`${M().readFailed(filePath)} — ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // JSON 오류 메시지는 파일 내용 일부를 인용할 수 있다 — 비밀번호가 섞일 수 있어 버린다
    throw new Error(M().readFailed(filePath));
  }
  const value = parsed[field];
  if (typeof value !== 'string' || !value) {
    throw new Error(M().fieldMissing(field, filePath));
  }
  return value;
}
