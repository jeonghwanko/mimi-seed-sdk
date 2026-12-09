import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';

/**
 * appstore_update_localization 이 App Store 로 보내는 본문 — 도구 호출부터 PATCH 까지 실제 레지스트라를 거친다.
 *
 * 회귀(2026-12): 이 핸들러는 `({ localizationId, ...fields })` 로 받아 남은 인자를 전부 `attributes` 로 보낸다.
 * 레지스트라가 주입한 `confirm` 이 핸들러까지 넘어오던 시절, `confirm: true` 호출은 Apple 이
 * 409 `[ENTITY_ERROR.ATTRIBUTE.UNKNOWN] 'confirm' is not an attribute on the resource 'appStoreVersionLocalizations'`
 * 로 거부했다 — dry-run 은 통과하고 실제 실행만 실패했다. 가드 단위 규칙은 tool-registrar.test.ts 가 본다.
 */

const h = vi.hoisted(() => ({
  getAuthHeaders: vi.fn(),
  // 네트워크 경계 전체 — 실제 ~/.mimi-seed/appstore.json 이 있는 기기에서도 Apple 로 나가지 않는다.
  fetchWithTimeout: vi.fn(),
}));

vi.mock('../appstore/auth.js', () => ({ getAuthHeaders: h.getAuthHeaders }));

vi.mock('../lib/http.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../lib/http.js')>(),
  fetchWithTimeout: h.fetchWithTimeout,
}));

import { readToolManifest } from '../lib/package-root.js';
import { CONFIRM_PREVIEW_MARKER, createToolRegistrar } from '../lib/tool-registrar.js';
import { resolveToolsets } from '../lib/toolsets.js';
import { registerVersionLocalizationTools } from '../registers/appstore/metadata.js';

const PATCH_URL = 'https://api.appstoreconnect.apple.com/v1/appStoreVersionLocalizations/loc-1';

describe('appstore_update_localization — App Store 로 보내는 속성', () => {
  let server: McpServer;
  let client: Client;

  async function callTool(args: Record<string, unknown>) {
    return CallToolResultSchema.parse(await client.callTool({ name: 'appstore_update_localization', arguments: args }));
  }

  /** PATCH 요청의 JSON 본문들 — 다른 호출과 섞여도 메서드로 고른다. */
  const patches = () =>
    h.fetchWithTimeout.mock.calls
      .filter(([, init]) => (init as RequestInit | undefined)?.method === 'PATCH')
      .map(([url, init]) => ({ url: String(url), body: JSON.parse(String((init as RequestInit).body)) }));

  beforeEach(async () => {
    vi.resetAllMocks();
    h.getAuthHeaders.mockResolvedValue({ Authorization: 'Bearer test-token' });
    h.fetchWithTimeout.mockImplementation(
      async () =>
        new Response(JSON.stringify({ data: { id: 'loc-1', type: 'appStoreVersionLocalizations', attributes: {} } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    const manifest = readToolManifest();
    server = new McpServer({ name: 'appstore-localization-test', version: '0.0.0' });
    registerVersionLocalizationTools(
      createToolRegistrar(server, {
        manifest,
        toolsets: resolveToolsets({ MIMI_SEED_TOOLSETS: 'appstore' }, manifest),
        // 승인 대화상자가 없는 클라이언트 — confirm: true 만으로 실행되는 기본(auto) 경로. 나머지는 vitest.config.ts 의
        // 테스트 환경(실행 기록 임시 폴더 · 사용 통계 끔)을 그대로 쓴다 — 빈 env 를 주면 그 보호가 빠진다.
        env: { ...process.env, MIMI_SEED_APPROVAL: 'auto' },
      }),
    );
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'appstore-localization-test', version: '0.0.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  });

  afterEach(async () => {
    await client.close();
    await server.close();
  });

  it('confirm 없이는 아무것도 보내지 않는다 (레지스트라 가드 대상)', async () => {
    const result = await callTool({ localizationId: 'loc-1', promotionalText: '새 소식' });

    expect(JSON.stringify(result.content)).toContain(CONFIRM_PREVIEW_MARKER);
    expect(h.fetchWithTimeout).not.toHaveBeenCalled();
  });

  it('confirm: true 호출은 지정한 필드만 attributes 로 보낸다 — confirm 은 App Store 속성이 아니다', async () => {
    const result = await callTool({
      localizationId: 'loc-1',
      promotionalText: '새 소식',
      keywords: 'merge,forge',
      confirm: true,
    });

    expect(result.isError).toBeFalsy();
    const sent = patches();
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe(PATCH_URL);
    expect(sent[0].body).toEqual({
      data: {
        type: 'appStoreVersionLocalizations',
        id: 'loc-1',
        attributes: { promotionalText: '새 소식', keywords: 'merge,forge' },
      },
    });
  });

  it('confirm 만 있고 수정할 필드가 없으면 API 를 부르지 않고 거부한다 — confirm 을 필드로 세지 않는다', async () => {
    const result = await callTool({ localizationId: 'loc-1', confirm: true });

    expect(result.isError).toBe(true);
    expect(patches()).toHaveLength(0);
  });
});
