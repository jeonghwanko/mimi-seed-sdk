import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { catalog } from '#core/lang.js';

/** 레지스트라가 주입한 가드의 preview 첫 줄. 테스트와 에이전트가 이 문자열로 dry-run 을 식별한다. */
export const CONFIRM_PREVIEW_MARKER = '🛑 DRY-RUN';

// 키 이름으로 비밀을 가린다 (값은 모른다). `API_KEY`·`SIGNING_KEY`·`STORE_PASS`·`pwd` 같은 흔한 CI 파라미터 이름도 포함 —
// 빠져 있던 시절엔 ci_trigger_build 의 inputs 가 승인 대화상자에 그대로 보였다. `keystore_path` 같은 경로 이름은 걸리지 않는다.
const SECRET_KEY =
  /secret|token|passw(or)?d|passphrase|(^|_)pass$|pwd|private|base64|credential_json|serviceAccountJson|api_?key|signing_?key|access_?key|client_?key/i;

export const isSecretKey = (key: string) => SECRET_KEY.test(key);

/**
 * 중첩된 객체·배열 안의 비밀처럼 보이는 키도 가린다 — 예: jenkins_trigger_build 의
 * `parameters: { DEPLOY_TOKEN: … }`. 최상위 키만 보던 시절엔 값이 preview 에 그대로 찍혔다.
 */
function redactNested(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactNested);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, isSecretKey(k) ? '(redacted)' : redactNested(v)]),
    );
  }
  return value;
}

/** dry-run preview 문구 — LLM 이 사용자에게 그대로 보여주는 텍스트라 언어를 따른다. */
const P = catalog(
  {
    chars: (n: number) => `${n}자`,
    notRun: (name: string) => `\`${name}\` 은(는) 되돌리기 어렵거나 외부에 공개되는 작업이라 아직 실행하지 않았다.`,
    args: '실행 예정 인자:',
    none: '(없음)',
    next: '사용자에게 위 내용을 보여주고 명시 승인을 받은 뒤, 같은 인자에 `confirm: true` 를 추가해 다시 호출하세요.',
  },
  {
    chars: (n: number) => `${n} chars`,
    notRun: (name: string) => `\`${name}\` is hard to undo or publishes externally, so it has not run yet.`,
    args: 'Arguments it would run with:',
    none: '(none)',
    next: 'Show the user the above, get their explicit approval, then call again with the same arguments plus `confirm: true`.',
  },
);

export function previewValue(key: string, value: unknown): string {
  if (isSecretKey(key)) return '(redacted)';
  const raw = typeof value === 'string' ? value : JSON.stringify(redactNested(value));
  if (raw === undefined) return 'undefined';
  return raw.length > 200 ? `${raw.slice(0, 200)}… (${P().chars(raw.length)})` : raw;
}

/**
 * 확인 플래그인가 — `confirm` 또는 `confirm` + 대문자로 시작하는 이름 (`confirmPublish`, `confirmCreate` …).
 * 세 이름만 보던 시절 `confirmCreate` 같은 새 플래그가 승인 게이트를 조용히 비껴갔다. ownGate 선언 검사는
 * 여전히 CONFIRM_KEYS 로 한다 (그 규칙은 파괴적 도구의 가드 모양에 대한 것).
 */
export function isConfirmKey(key: string): boolean {
  return /^confirm(?:[A-Z]\w*)?$/.test(key);
}

/** 인자 → `  key: value` 줄 (비밀 키는 가리고, 확인 플래그 자체는 뺀다). 비면 빈 배열. */
export function previewArgLines(args: Record<string, unknown>): string[] {
  return Object.entries(args)
    .filter(([k, v]) => !isConfirmKey(k) && v !== undefined)
    .map(([k, v]) => `  ${k}: ${previewValue(k, v)}`);
}

/**
 * 줄바꿈·제어 문자에 더해, 화면에서 안 보이거나 글자 순서를 뒤집는 문자를 `\uXXXX` / `\u{XXXXX}` 로 보이게 만든다:
 * 형식 문자(Cf — zero-width, bidi override/isolate, BOM, soft hyphen, **태그 문자 U+E0000–E007F**)와 기본 무시 문자
 * (Default_Ignorable — 한글 채움 문자 U+3164, 변형 선택자). 태그 문자·변형 선택자는 보이지 않는 ASCII 를 실어 나를 수
 * 있어(“ASCII smuggling”), 사용자가 “Hellox” 를 승인했는데 숨은 지시가 함께 게시될 수 있었다. 코드포인트 단위로
 * 매칭해야(u 플래그) BMP 밖 문자도 잡힌다. JSON.stringify 는 U+0020 미만만 이스케이프한다.
 */
const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\p{Cf}\u007F-\u009F\u2028\u2029]/gu;
const showInvisible = (s: string) =>
  s.replace(INVISIBLE, (c) => {
    const cp = c.codePointAt(0) ?? 0;
    return cp > 0xffff ? `\\u{${cp.toString(16)}}` : `\\u${cp.toString(16).padStart(4, '0')}`;
  });

/** 승인 대화상자의 값 하나가 넘으면 가운데를 생략한다 — 앞 HEAD + 뒤 TAIL 은 항상 보인다. */
const APPROVAL_VALUE_MAX = 1500;
const APPROVAL_VALUE_HEAD = 1000;
const APPROVAL_VALUE_TAIL = 300;

/**
 * 승인 대화상자용 인자 줄. dry-run preview 와 달리 **사람이 마지막으로 보는 화면**이라 모델이 고른 값으로
 * 화면을 위조할 수 없어야 한다: 문자열은 JSON 리터럴로(따옴표 + `\n` 이스케이프 — 값 안의 줄바꿈으로 가짜
 * `key: value` 줄이나 "검증됨" 문구를 만들 수 없다), 보이지 않는 문자는 `\uXXXX` 로, 긴 값은 앞뒤를 보이고
 * 생략 사실과 길이를 밝힌다 (200자에서 자르던 시절엔 뒤쪽에 숨긴 URL·명령이 안 보였다).
 */
export function approvalArgLines(args: Record<string, unknown>): { lines: string[]; truncated: boolean } {
  let truncated = false;
  const lines = Object.entries(args)
    .filter(([k, v]) => !isConfirmKey(k) && v !== undefined)
    .map(([k, v]) => {
      if (isSecretKey(k)) return `  ${k}: (redacted)`;
      let shown = showInvisible(JSON.stringify(redactNested(v)) ?? 'undefined');
      if (shown.length > APPROVAL_VALUE_MAX) {
        truncated = true;
        const hidden = shown.length - APPROVAL_VALUE_HEAD - APPROVAL_VALUE_TAIL;
        shown = `${shown.slice(0, APPROVAL_VALUE_HEAD)} …[${hidden}/${shown.length}]… ${shown.slice(-APPROVAL_VALUE_TAIL)}`;
      }
      return `  ${k}: ${shown}`;
    });
  return { lines, truncated };
}

export function confirmPreview(name: string, args: Record<string, unknown>): CallToolResult {
  const argLines = previewArgLines(args);
  const lines = [
    `${CONFIRM_PREVIEW_MARKER} — ${P().notRun(name)}`,
    '',
    P().args,
    ...(argLines.length ? argLines : [`  ${P().none}`]),
    '',
    P().next,
  ];
  return { content: [{ type: 'text', text: lines.join('\n') }] };
}
