import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { buildServer } from '../server.js';
import { buildSocialServer } from '../social-server.js';
import { vi } from 'vitest';
import type { Lang } from '#core/lang.js';
import { domainServer, MCP_SERVER_IDS, readToolManifest, type McpServerId } from '../lib/package-root.js';

/**
 * 실제 서버를 InMemoryTransport 로 부팅해 client 를 넘겨주고, 끝나면 정리한다.
 * 부트/해제 의식을 테스트마다 복사하지 말고 이 헬퍼를 쓸 것 — SDK 업그레이드로
 * connect/close 프로토콜이 바뀌면 여기 한 곳만 고치면 된다.
 */
export async function withClient<T>(
  fn: (client: Client) => Promise<T>,
  options: { env?: NodeJS.ProcessEnv; lang?: Lang; server?: 'main' | 'social' } = {},
): Promise<T> {
  // 도구 설명 언어는 기본 한국어(원문)로 고정한다 — 그러지 않으면 실행 머신의 로캘(CI 러너는 영어)에 따라
  // tools/list 설명이 바뀐다. 영어 모드는 tool-text-en.test.ts 가 따로 검증한다.
  // 소셜 도구는 별도 서버(social-server.ts)가 등록한다 — 그 도구를 부르는 테스트는 server: 'social' 을 준다.
  const { server: which = 'main', ...buildOptions } = options;
  const server = (which === 'social' ? buildSocialServer : buildServer)('0.0.0-test', { lang: 'ko', ...buildOptions });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'boot-smoke-test', version: '0.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    return await fn(client);
  } finally {
    await client.close();
    await server.close();
  }
}

/**
 * 두 서버(앱 운영 · 소셜)를 차례로 띄워 같은 검사를 한다. manifest 전체에 걸친 규칙(스키마 · 설명 · annotations ·
 * 파라미터 검증)은 서버와 무관하므로, 도구 목록을 훑는 테스트는 한 서버만 보지 말고 이것을 쓴다.
 */
export async function withEachServer(
  fn: (client: Client, server: McpServerId) => Promise<void>,
  options: { env?: NodeJS.ProcessEnv; lang?: Lang } = {},
): Promise<void> {
  for (const id of MCP_SERVER_IDS) await withClient((client) => fn(client, id), { ...options, server: id });
}

/** 두 서버의 tools/list 를 합친 것. */
export async function listAllTools(options: { env?: NodeJS.ProcessEnv; lang?: Lang } = {}) {
  const tools: Awaited<ReturnType<Client['listTools']>>['tools'] = [];
  await withEachServer(async (client) => { tools.push(...(await client.listTools()).tools); }, options);
  return tools;
}

/** 도구를 등록하는 서버 — tool-manifest.json 도메인의 `"server"` (생략 = main). 모르는 이름이면 main. */
export function serverOf(toolName: string): McpServerId {
  const entry = Object.values(readToolManifest().domains).find((d) => d.tools.includes(toolName));
  return entry ? domainServer(entry) : 'main';
}

/**
 * 재시도 백오프를 **실제로 기다리지 않고** 프라미스를 끝낸다.
 *
 * lib/http.ts 가 일시적 실패(429/5xx/네트워크)를 재시도하므로, 실패 경로를 검증하는
 * 테스트는 그대로 두면 매번 1~2초씩 진짜로 잠든다. 여기서는 타이머만 가짜로 돌린다.
 *
 * 주의: 실패 응답은 `mockResolvedValueOnce` 가 아니라 `mockResolvedValue` 로 줘야 한다 —
 * 재시도가 mock 을 소진하면 두 번째 시도가 undefined 를 받는다.
 */
export async function withoutBackoff<T>(run: () => Promise<T>): Promise<T> {
  vi.useFakeTimers();
  try {
    const guarded = run().then(
      (value) => ({ ok: true as const, value }),
      (error) => ({ ok: false as const, error }),
    );
    await vi.runAllTimersAsync();
    const settled = await guarded;
    if (settled.ok) return settled.value;
    throw settled.error;
  } finally {
    vi.useRealTimers();
  }
}

/**
 * 모킹한 fetch 가 받은 App Store Connect JSON:API 요청 본문 — 테스트가 되읽는 모양.
 *
 * 단건 쓰기(`data` 가 객체)와 관계 교체(`data` 가 ref 배열)가 둘 다 온다. 테스트는 배열
 * 쪽을 `toEqual` 로만 비교하므로 객체 모양으로 선언해 둔다 (값을 꺼내 쓰는 쪽이 객체다).
 */
export interface JsonApiRequestBody {
  data: {
    type?: string;
    id?: string;
    attributes: Record<string, unknown>;
    relationships: Record<string, { data: { type: string; id: string } }>;
  };
}
