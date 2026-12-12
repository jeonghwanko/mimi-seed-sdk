import { createHash } from 'node:crypto';

/**
 * 사용자가 거절한 **같은 호출**(도구 + 인자)은 이 시간 동안 대화상자 없이 거부한다. 인젝션된 에이전트가 같은 요청을
 * 반복해 사용자가 지쳐 승인하게 만드는 것(approval fatigue)을 막는다. 인자를 바꾼 호출은 다시 묻는다.
 *
 * "거절"은 대화상자를 **본** 사용자의 답이다 — `decline`, 또는 체크하지 않은 채 확인(`accept` + `approve: false`).
 * (Claude Code 의 `decline` 은 사용자가 설정한 Elicitation 훅이 막았을 때도 온다 — 그것도 사용자 쪽 결정이라 거절로 친다.)
 * `cancel` 은 다르다: 사용자가 Esc 로 닫았을 수도 있지만, 클라이언트가 대화상자를 **띄우지 못했을 때도** 이 값이 온다
 * (form elicitation 을 선언해 놓고 화면에 그리지 못하는 클라이언트 — Claude Code 는 대화상자를 못 띄운 모든 경로의
 * 기본 답이 `cancel` 이다). 그래서 같은 호출의 첫 `cancel` 은 쿨다운을 걸지 않고 "대화상자가 안 보였을 수 있다"고
 * 알린다. 쿨다운 창 안에서 같은 호출이 **다시** `cancel` 되면 그때 쿨다운을 건다 — 피로 공격도 호출당 두 번에서 멈춘다.
 * 시간 초과·중단·오류는 거절이 아니라 아예 제외한다.
 */
export const DECLINE_COOLDOWN_MS = 5 * 60 * 1000;

/**
 * 클라이언트가 보낸 문자열을 로그·결과 한 줄에 넣을 수 있게 — 제어 문자(Cc), 서식 문자(Cf: 방향 제어 · 폭 없는 문자),
 * 줄·문단 구분자(Zl · Zp)는 공백으로 바꾸고 — 단어가 붙지 않게 —, 짝 없는 서로게이트(Cs)와 보이지 않는 문자
 * (서식 Cf · 기본 무시 문자: 방향 제어 · 폭 없는 문자 · 한글 채움 문자 · 변이 선택자)는 지운다 — 공백으로 바꾸면
 * ❤️ 같은 이모지 시퀀스가 "❤ " 로 갈라진다. 코드 포인트 단위로 200개에서 자른다 (서로게이트 쌍을 가르지 않게).
 * 아주 긴 입력도 앞부분만 본다 — 401 UTF-16 단위면 온전한 코드 포인트가 늘 200개 이상이다.
 */
const BREAK_CHAR = /[\p{Cc}\p{Zl}\p{Zp}]/u;
const HIDDEN_CHAR = /[\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}]/u;
export const ONE_LINE_MAX = 200;
export const oneLine = (text: string) =>
  Array.from(text.slice(0, ONE_LINE_MAX * 2 + 1))
    .slice(0, ONE_LINE_MAX)
    .map((ch) => (BREAK_CHAR.test(ch) ? ' ' : HIDDEN_CHAR.test(ch) ? '' : ch))
    .join('');

/** 승인이 묶이는 호출의 정체 — 도구 이름 + 인자 전체. 인자가 하나라도 바뀌면 다른 호출이다. */
export const callKey = (name: string, args: Record<string, unknown>) =>
  createHash('sha256').update(name).update('\0').update(JSON.stringify(args)).digest('hex');

export interface ApprovalCall {
  name: string;
  title: string;
  /** 실행 인자 원본 — 쿨다운 키에만 쓴다 (화면에는 argLines). */
  args: Record<string, unknown>;
  /** 비밀을 가리고 이스케이프한 인자 줄 (tool-registrar 의 approvalArgLines). */
  argLines: string[];
  /** 어떤 값의 가운데를 생략했는가. */
  truncated: boolean;
}
