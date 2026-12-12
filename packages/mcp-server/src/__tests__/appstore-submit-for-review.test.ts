import { beforeEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({
  getAuthHeaders: vi.fn(),
}));

vi.mock('../appstore/auth.js', () => ({
  getAuthHeaders: auth.getAuthHeaders,
  getAppStoreCredentials: vi.fn(),
  generateToken: vi.fn(),
}));

import { buildSubmitForReviewPreview, cancelVersionReview, listReviewSubmissions, submitVersionForReview } from '../appstore/tools.js';

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  auth.getAuthHeaders.mockResolvedValue({ Authorization: 'Bearer test-token' });
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const VERSION_ID = 'ver-1';
const APP_ID = 'app-1';

/** getVersionAppAndPlatform 이 참조하는 appStoreVersions GET 을 흉내낸다. */
function versionMetaResponse() {
  return jsonResponse({
    data: {
      id: VERSION_ID,
      type: 'appStoreVersions',
      attributes: { platform: 'IOS' },
      relationships: { app: { data: { type: 'apps', id: APP_ID } } },
    },
  });
}

describe('buildSubmitForReviewPreview', () => {
  const buildRef = { type: 'builds', id: 'build-1' };
  const build = { ...buildRef, attributes: { version: '123', processingState: 'VALID' } };
  const localeRef = { type: 'appStoreVersionLocalizations', id: 'locale-1' };
  const locale = { ...localeRef, attributes: { locale: 'ko', whatsNew: 'Updated'.repeat(40) } };

  function previewResponse(localizationTotal: number | undefined, included: unknown[], limit?: number) {
    return {
      data: {
        id: VERSION_ID,
        type: 'appStoreVersions',
        attributes: { platform: 'IOS', versionString: '1.2.3', appStoreState: 'PREPARE_FOR_SUBMISSION' },
        relationships: {
          app: { data: { type: 'apps', id: APP_ID } },
          build: { data: buildRef },
          appStoreVersionLocalizations: { data: [localeRef], meta: { paging: { total: localizationTotal, limit } } },
        },
      },
      included,
    };
  }

  it('대상·빌드·노트가 포함되어 있으면 요청 한 번으로 미리보기를 만든다', async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
      jsonResponse(previewResponse(1, [build, locale, { ...build, id: 'another' }])));
    vi.stubGlobal('fetch', fetchMock);

    await expect(buildSubmitForReviewPreview(VERSION_ID)).resolves.toMatchObject({
      versionId: VERSION_ID, appId: APP_ID, platform: 'IOS', versionString: '1.2.3',
      attachedBuild: { id: 'build-1', buildNumber: '123', processingState: 'VALID' },
      whatsNewByLocale: [{ locale: 'ko', length: 280, excerpt: `${locale.attributes.whatsNew.slice(0, 200)}…` }],
    });
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(new URL(url).searchParams.get('include')).toBe('app,build,appStoreVersionLocalizations');
    expect(init.method).toBe('GET');
  });

  it('포함 빌드가 없고 로케일이 잘렸으면 해당 버전의 상세 조회로 보완한다', async () => {
    const second = { ...locale, id: 'locale-2', attributes: { locale: 'en-US', whatsNew: 'Notes' } };
    const fetchMock = vi.fn(async (url: string) => {
      const path = new URL(url).pathname;
      if (path.endsWith('/build')) return jsonResponse({ data: build });
      if (path.endsWith('/appStoreVersionLocalizations')) return jsonResponse({ data: [locale, second] });
      return jsonResponse(previewResponse(2, [locale]));
    });
    vi.stubGlobal('fetch', fetchMock);

    const preview = await buildSubmitForReviewPreview(VERSION_ID);
    expect(preview.attachedBuild?.id).toBe('build-1');
    expect(preview.whatsNewByLocale.map(({ locale }) => locale)).toEqual(['ko', 'en-US']);
    expect(fetchMock.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
      '/v1/appStoreVersions/ver-1', '/v1/appStoreVersions/ver-1/build', '/v1/appStoreVersions/ver-1/appStoreVersionLocalizations',
    ]);
  });

  it('상세 조회가 다른 빌드를 반환하면 확정용 미리보기를 만들지 않는다', async () => {
    const fetchMock = vi.fn(async (url: string) => new URL(url).pathname.endsWith('/build')
      ? jsonResponse({ data: { ...build, id: 'another' } })
      : jsonResponse(previewResponse(1, [locale])));
    vi.stubGlobal('fetch', fetchMock);
    await expect(buildSubmitForReviewPreview(VERSION_ID)).rejects.toThrow(/일치하지 않습니다/);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('빌드 상세에 버전 번호나 처리 상태가 없으면 확인용 미리보기를 중단한다', async () => {
    const fetchMock = vi.fn(async (url: string) => new URL(url).pathname.endsWith('/build')
      ? jsonResponse({ data: { ...buildRef, attributes: { version: '123' } } })
      : jsonResponse(previewResponse(1, [locale])));
    vi.stubGlobal('fetch', fetchMock);
    await expect(buildSubmitForReviewPreview(VERSION_ID)).rejects.toThrow(/processingState/);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('보완 조회의 다음 페이지까지 확인하고 원래 관계의 로케일을 유지한다', async () => {
    const second = { ...locale, id: 'locale-2', attributes: { locale: 'en-US', whatsNew: 'Second page' } };
    const endpoint = '/v1/appStoreVersions/ver-1/appStoreVersionLocalizations';
    const fetchMock = vi.fn(async (value: string) => {
      const url = new URL(value);
      if (url.pathname !== endpoint) {
        // Apple may apply a smaller effective limit even if the request specifies 50.
        return jsonResponse(previewResponse(undefined, [build, locale], 1));
      }
      if (url.searchParams.has('cursor')) return jsonResponse({ data: [second] });
      return jsonResponse({ data: [locale], links: { next: '?cursor=next-page' }, meta: { paging: { total: 2 } } });
    });
    vi.stubGlobal('fetch', fetchMock);
    const preview = await buildSubmitForReviewPreview(VERSION_ID);
    expect(preview.whatsNewByLocale.map(({ locale }) => locale)).toEqual(['ko', 'en-US']);
    expect(fetchMock.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(['/v1/appStoreVersions/ver-1', endpoint, endpoint]);
  });

  it('보완 조회가 버전에 연결된 로케일을 누락하면 미리보기를 중단한다', async () => {
    const fetchMock = vi.fn(async (url: string) => new URL(url).pathname.endsWith('/appStoreVersionLocalizations')
      ? jsonResponse({ data: [{ ...locale, id: 'replacement' }] })
      : jsonResponse(previewResponse(1, [build])));
    vi.stubGlobal('fetch', fetchMock);
    await expect(buildSubmitForReviewPreview(VERSION_ID)).rejects.toThrow(/로케일 연결과 상세 조회 결과가 일치하지 않습니다/);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    'https://example.com/v1/appStoreVersions/ver-1/appStoreVersionLocalizations?cursor=next-page',
    '/v1/appStoreVersions/other/appStoreVersionLocalizations?cursor=next-page',
  ])('보완 조회 페이지가 다른 리소스를 가리키면 따라가지 않는다 (%s)', async (next) => {
    const fetchMock = vi.fn(async (url: string) => new URL(url).pathname.endsWith('/appStoreVersionLocalizations')
      ? jsonResponse({ data: [locale], links: { next } })
      : jsonResponse(previewResponse(2, [build, locale])));
    vi.stubGlobal('fetch', fetchMock);
    await expect(buildSubmitForReviewPreview(VERSION_ID)).rejects.toThrow(/다음 페이지 링크/);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('submitVersionForReview', () => {
  it('열린 묶음이 없으면 새로 만들어 제출한다', async () => {
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const value = String(url);
      const method = init?.method ?? 'GET';
      if (value.includes('/appStoreVersions/') && method === 'GET') return versionMetaResponse();
      if (value.includes('/reviewSubmissions?') && method === 'GET') return jsonResponse({ data: [] });
      if (value.endsWith('/reviewSubmissions') && method === 'POST') {
        return jsonResponse({ data: { id: 'sub-new' } }, 201);
      }
      if (value.endsWith('/reviewSubmissionItems') && method === 'POST') {
        return jsonResponse({ data: { id: 'item-1' } }, 201);
      }
      if (value.endsWith('/reviewSubmissions/sub-new') && method === 'PATCH') {
        return jsonResponse({ data: { attributes: { state: 'WAITING_FOR_REVIEW' } } });
      }
      throw new Error(`unexpected request: ${method} ${value}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await submitVersionForReview(VERSION_ID);

    expect(result).toMatchObject({
      submissionId: 'sub-new',
      reusedSubmission: false,
      itemAttached: true,
      recoveredFromStaleSubmission: false,
      state: 'WAITING_FOR_REVIEW',
    });
  });

  it('열린 묶음이 항목 추가를 진짜로 받아주면 재사용한다', async () => {
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const value = String(url);
      const method = init?.method ?? 'GET';
      if (value.includes('/appStoreVersions/') && method === 'GET') return versionMetaResponse();
      if (value.includes('/reviewSubmissions?') && method === 'GET') {
        return jsonResponse({ data: [{ id: 'sub-open' }] });
      }
      if (value.includes('/reviewSubmissions/sub-open/items?') && method === 'GET') {
        return jsonResponse({ data: [] }); // 아직 이 버전은 안 붙어있음
      }
      if (value.endsWith('/reviewSubmissionItems') && method === 'POST') {
        return jsonResponse({ data: { id: 'item-1' } }, 201);
      }
      if (value.endsWith('/reviewSubmissions/sub-open') && method === 'PATCH') {
        return jsonResponse({ data: { attributes: { state: 'WAITING_FOR_REVIEW' } } });
      }
      throw new Error(`unexpected request: ${method} ${value}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await submitVersionForReview(VERSION_ID);

    expect(result).toMatchObject({
      submissionId: 'sub-open',
      reusedSubmission: true,
      itemAttached: true,
      recoveredFromStaleSubmission: false,
    });
  });

  // 실측 재현: findOpenReviewSubmission 이 고른 WAITING_FOR_REVIEW 묶음이 실제로는
  // 이미 심사 큐를 타서 항목 추가를 거부한다(409 STATE_ERROR.ENTITY_STATE_INVALID).
  // API 의 state 필드만 보고는 이걸 미리 알 수 없다 — 시도해보고 실패하면 새 묶음으로
  // 넘어가야 한다.
  it('재사용하려던 묶음이 항목 추가를 거부하면 새 묶음을 만들어 재시도한다', async () => {
    let postAttempts = 0;
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const value = decodeURIComponent(String(url));
      const method = init?.method ?? 'GET';
      if (value.includes('/appStoreVersions/') && method === 'GET') return versionMetaResponse();
      if (value.includes('/reviewSubmissions?') && method === 'GET') {
        // 서버는 필터에 맞는 것만 준다 — 넓은(open) 필터에만 stale 묶음이 걸린다.
        // UNRESOLVED_ISSUES 단독(해제 스캔)·READY_FOR_REVIEW 단독(초안 조회)엔 없음.
        const broadFilter = value.includes('WAITING_FOR_REVIEW');
        return jsonResponse({ data: broadFilter ? [{ id: 'sub-stale' }] : [] });
      }
      if (value.includes('/reviewSubmissions/sub-stale/items?') && method === 'GET') {
        return jsonResponse({ data: [] });
      }
      if (value.endsWith('/reviewSubmissionItems') && method === 'POST') {
        postAttempts += 1;
        if (postAttempts === 1) {
          return new Response(JSON.stringify({
            errors: [{
              code: 'STATE_ERROR.ENTITY_STATE_INVALID',
              detail: 'reviewSubmission state does not allow adding more items.',
            }],
          }), { status: 409, headers: { 'Content-Type': 'application/json' } });
        }
        return jsonResponse({ data: { id: 'item-2' } }, 201);
      }
      if (value.endsWith('/reviewSubmissions') && method === 'POST') {
        return jsonResponse({ data: { id: 'sub-fresh' } }, 201);
      }
      if (value.endsWith('/reviewSubmissions/sub-fresh') && method === 'PATCH') {
        return jsonResponse({ data: { attributes: { state: 'WAITING_FOR_REVIEW' } } });
      }
      throw new Error(`unexpected request: ${method} ${value}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await submitVersionForReview(VERSION_ID);

    expect(result).toMatchObject({
      submissionId: 'sub-fresh',
      reusedSubmission: false,
      itemAttached: true,
      recoveredFromStaleSubmission: true,
    });
    expect(postAttempts).toBe(2);
  });

  // 2026-07-24 실측 (실앱 2.0.4 재제출): 새 묶음을 만들어도 attach 가
  // "appStoreVersions ... is not in valid state" 로 거부됐다. 진범은 거절된 옛 묶음
  // (UNRESOLVED_ISSUES)이 이 버전을 REJECTED 항목으로 물고 있던 것 — 그 항목을
  // removed=true 로 풀어야만 attach 가 뚫린다.
  it('옛 묶음(UNRESOLVED_ISSUES)이 버전을 물고 있으면 항목을 해제하고 재시도한다', async () => {
    let postAttempts = 0;
    let createAttempts = 0;
    let releasedItemPatch: unknown = null;
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const value = decodeURIComponent(String(url));
      const method = init?.method ?? 'GET';
      if (value.includes('/appStoreVersions/') && method === 'GET') return versionMetaResponse();
      if (value.includes('/reviewSubmissions?') && method === 'GET') {
        // 열린 묶음 없음. 해제 스캔(UNRESOLVED_ISSUES 단독 필터)에만 옛 묶음이 걸린다.
        const staleScan = value.includes('UNRESOLVED_ISSUES') && !value.includes('WAITING_FOR_REVIEW');
        return jsonResponse({ data: staleScan ? [{ id: 'sub-old' }] : [] });
      }
      if (value.includes('/reviewSubmissions/sub-old/items?') && method === 'GET') {
        return jsonResponse({
          data: [{
            id: 'item-old',
            attributes: { state: 'REJECTED' },
            relationships: { appStoreVersion: { data: { id: VERSION_ID } } },
          }],
        });
      }
      if (value.includes('/reviewSubmissionItems/item-old') && method === 'PATCH') {
        releasedItemPatch = JSON.parse(String(init?.body));
        return jsonResponse({ data: { attributes: { state: 'REMOVED', removed: true } } });
      }
      if (value.endsWith('/reviewSubmissionItems') && method === 'POST') {
        postAttempts += 1;
        if (postAttempts === 1) {
          return new Response(JSON.stringify({
            errors: [{
              code: 'STATE_ERROR.ENTITY_STATE_INVALID',
              detail: "appStoreVersions with id '888' is not in valid state.",
            }],
          }), { status: 409, headers: { 'Content-Type': 'application/json' } });
        }
        return jsonResponse({ data: { id: 'item-2' } }, 201);
      }
      if (value.endsWith('/reviewSubmissions') && method === 'POST') {
        createAttempts += 1;
        return jsonResponse({ data: { id: `sub-fresh-${createAttempts}` } }, 201);
      }
      if (value.includes('/reviewSubmissions/sub-fresh-') && method === 'PATCH') {
        return jsonResponse({ data: { attributes: { state: 'WAITING_FOR_REVIEW' } } });
      }
      throw new Error(`unexpected request: ${method} ${value}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await submitVersionForReview(VERSION_ID);

    expect(result).toMatchObject({
      itemAttached: true,
      recoveredFromStaleSubmission: true,
      state: 'WAITING_FOR_REVIEW',
    });
    expect(postAttempts).toBe(2);
    expect(releasedItemPatch).toEqual({
      data: {
        type: 'reviewSubmissionItems',
        id: 'item-old',
        attributes: { removed: true },
      },
    });
  });

  it('항목 추가가 409 여도 STATE_ERROR 가 아니면 그대로 던진다 (다른 원인을 stale 로 오인하지 않는다)', async () => {
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const value = String(url);
      const method = init?.method ?? 'GET';
      if (value.includes('/appStoreVersions/') && method === 'GET') return versionMetaResponse();
      if (value.includes('/reviewSubmissions?') && method === 'GET') {
        return jsonResponse({ data: [{ id: 'sub-open' }] });
      }
      if (value.includes('/reviewSubmissions/sub-open/items?') && method === 'GET') {
        return jsonResponse({ data: [] });
      }
      if (value.endsWith('/reviewSubmissionItems') && method === 'POST') {
        return new Response(JSON.stringify({
          errors: [{ code: 'ENTITY_ERROR.RELATIONSHIP.INVALID', detail: 'something else' }],
        }), { status: 409, headers: { 'Content-Type': 'application/json' } });
      }
      throw new Error(`unexpected request: ${method} ${value}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(submitVersionForReview(VERSION_ID)).rejects.toThrow(/ENTITY_ERROR\.RELATIONSHIP\.INVALID/);
  });

  it('이미 이 버전이 붙어 있는 묶음은 재부착 없이 그대로 제출한다', async () => {
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const value = String(url);
      const method = init?.method ?? 'GET';
      if (value.includes('/appStoreVersions/') && method === 'GET') return versionMetaResponse();
      if (value.includes('/reviewSubmissions?') && method === 'GET') {
        return jsonResponse({ data: [{ id: 'sub-open' }] });
      }
      if (value.includes('/reviewSubmissions/sub-open/items?') && method === 'GET') {
        return jsonResponse({
          data: [{ id: 'item-existing', relationships: { appStoreVersion: { data: { id: VERSION_ID } } } }],
        });
      }
      if (value.endsWith('/reviewSubmissions/sub-open') && method === 'PATCH') {
        return jsonResponse({ data: { attributes: { state: 'WAITING_FOR_REVIEW' } } });
      }
      throw new Error(`unexpected request: ${method} ${value}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await submitVersionForReview(VERSION_ID);

    expect(result).toMatchObject({ submissionId: 'sub-open', itemAttached: false });
    expect(fetchMock.mock.calls.some(([, i]) => i?.method === 'POST' && String(i))).toBeDefined();
    const itemPosts = fetchMock.mock.calls.filter(
      ([u, i]) => i?.method === 'POST' && String(u).endsWith('/reviewSubmissionItems'),
    );
    expect(itemPosts).toHaveLength(0);
  });

  it('첫 묶음이 아닌 기존 버전 항목을 찾아 재부착을 건너뛴다', async () => {
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const value = String(url);
      const method = init?.method ?? 'GET';
      if (value.includes('/appStoreVersions/') && method === 'GET') return versionMetaResponse();
      if (value.includes('/reviewSubmissions?') && method === 'GET') {
        return jsonResponse({ data: [
          { id: 'sub-other', attributes: { state: 'READY_FOR_REVIEW' } },
          { id: 'sub-existing', attributes: { state: 'WAITING_FOR_REVIEW' }, relationships: {
            appStoreVersionForReview: { data: { type: 'appStoreVersions', id: VERSION_ID } },
          } },
        ] });
      }
      if (value.includes('/reviewSubmissions/sub-other/items?') && method === 'GET') {
        return jsonResponse({ data: [] });
      }
      if (value.includes('/reviewSubmissions/sub-existing/items?') && method === 'GET') {
        return jsonResponse({ data: [{ id: 'item-existing', type: 'reviewSubmissionItems', relationships: {
          appStoreVersion: { data: { type: 'appStoreVersions', id: VERSION_ID } },
        } }] });
      }
      if (value.endsWith('/reviewSubmissions/sub-existing') && method === 'PATCH') {
        return jsonResponse({ data: { attributes: { state: 'WAITING_FOR_REVIEW' } } });
      }
      throw new Error(`unexpected request: ${method} ${value}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await submitVersionForReview(VERSION_ID);
    expect(result).toMatchObject({ submissionId: 'sub-existing', reusedSubmission: true, itemAttached: false });
    expect(fetchMock.mock.calls.filter(([url, init]) =>
      init?.method === 'POST' && String(url).endsWith('/reviewSubmissionItems'))).toHaveLength(0);
  });

  it('기존 심사 목록 응답에 data 배열이 없으면 스토어를 변경하지 않는다', async () => {
    const fetchMock = vi.fn(async (url: string | URL, _init?: RequestInit) => {
      const value = String(url);
      if (value.includes('/appStoreVersions/')) return versionMetaResponse();
      if (value.includes('/reviewSubmissions?')) return jsonResponse({ meta: {} });
      throw new Error(`unexpected request: ${value}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(submitVersionForReview(VERSION_ID)).rejects.toThrow(/data 배열/);
    expect(fetchMock.mock.calls.every(([, init]) => !init?.method || init.method === 'GET')).toBe(true);
  });

  it('기존 항목 조회 실패를 빈 목록으로 취급하지 않고 제출을 중단한다', async () => {
    const fetchMock = vi.fn(async (url: string | URL, _init?: RequestInit) => {
      const value = String(url);
      if (value.includes('/appStoreVersions/')) return versionMetaResponse();
      if (value.includes('/reviewSubmissions?')) return jsonResponse({ data: [{ id: 'sub-open' }] });
      if (value.includes('/reviewSubmissions/sub-open/items?')) return jsonResponse({
        errors: [{ code: 'PARAMETER_ERROR.INVALID', detail: 'Invalid include' }],
      }, 400);
      throw new Error(`unexpected request: ${value}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(submitVersionForReview(VERSION_ID)).rejects.toThrow(/Invalid include/);
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0);
  });

  it('다른 버전이 들어 있는 묶음을 제출하지 않는다', async () => {
    const fetchMock = vi.fn(async (url: string | URL, _init?: RequestInit) => {
      const value = String(url);
      if (value.includes('/appStoreVersions/')) return versionMetaResponse();
      if (value.includes('/reviewSubmissions?')) return jsonResponse({ data: [{
        id: 'sub-other', attributes: { state: 'READY_FOR_REVIEW' },
        relationships: { appStoreVersionForReview: { data: { type: 'appStoreVersions', id: 'ver-other' } } },
      }] });
      if (value.includes('/reviewSubmissions/sub-other/items?')) return jsonResponse({ data: [{
        id: 'item-other', relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: 'ver-other' } } },
      }] });
      throw new Error(`unexpected request: ${value}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(submitVersionForReview(VERSION_ID)).rejects.toThrow(/무관한 reviewSubmission/);
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST' || init?.method === 'PATCH')).toHaveLength(0);
  });

  it('묶음의 appStoreVersionForReview 관계로 이미 제출된 버전을 인식한다', async () => {
    const fetchMock = vi.fn(async (url: string | URL, _init?: RequestInit) => {
      const value = String(url);
      if (value.includes('/appStoreVersions/')) return versionMetaResponse();
      if (value.includes('/reviewSubmissions?')) return jsonResponse({ data: [{
        id: 'sub-existing', attributes: { state: 'WAITING_FOR_REVIEW' },
        relationships: { appStoreVersionForReview: { data: { type: 'appStoreVersions', id: VERSION_ID } } },
      }] });
      if (value.includes('/reviewSubmissions/sub-existing/items?')) return jsonResponse({ data: [] });
      throw new Error(`unexpected request: ${value}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await submitVersionForReview(VERSION_ID);
    expect(result).toMatchObject({ submissionId: 'sub-existing', itemAttached: false, state: 'WAITING_FOR_REVIEW' });
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST' || init?.method === 'PATCH')).toHaveLength(0);
  });

  it('거절된 옛 묶음에 이미 붙은 버전을 해제한 뒤 새 묶음에 한 번만 추가한다', async () => {
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const value = decodeURIComponent(String(url));
      const method = init?.method ?? 'GET';
      if (value.includes('/appStoreVersions/') && method === 'GET') return versionMetaResponse();
      if (value.includes('/reviewSubmissions?') && method === 'GET') {
        if (value.includes('WAITING_FOR_REVIEW')) {
          return jsonResponse({ data: [{ id: 'sub-stale', attributes: { state: 'UNRESOLVED_ISSUES' } }] });
        }
        if (value.includes('READY_FOR_REVIEW')) {
          return jsonResponse({ data: [{ id: 'sub-unrelated' }, { id: 'sub-empty' }] });
        }
        return jsonResponse({ data: [{ id: 'sub-stale' }] });
      }
      if (value.includes('/reviewSubmissions/sub-stale/items?') && method === 'GET') {
        return jsonResponse({ data: [{ id: 'item-stale', relationships: {
          appStoreVersion: { data: { type: 'appStoreVersions', id: VERSION_ID } },
        } }] });
      }
      if (value.includes('/reviewSubmissions/sub-unrelated/items?') && method === 'GET') {
        return jsonResponse({ data: [{ id: 'item-unrelated', relationships: {
          appStoreVersion: { data: { type: 'appStoreVersions', id: 'ver-other' } },
        } }] });
      }
      if (value.includes('/reviewSubmissions/sub-empty/items?') && method === 'GET') {
        return jsonResponse({ data: [] });
      }
      if (value.endsWith('/reviewSubmissionItems/item-stale') && method === 'PATCH') {
        return jsonResponse({ data: { attributes: { removed: true } } });
      }
      if (value.endsWith('/reviewSubmissionItems') && method === 'POST') return jsonResponse({ data: { id: 'item-new' } }, 201);
      if (value.endsWith('/reviewSubmissions/sub-empty') && method === 'PATCH') {
        return jsonResponse({ data: { attributes: { state: 'WAITING_FOR_REVIEW' } } });
      }
      throw new Error(`unexpected request: ${method} ${value}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await submitVersionForReview(VERSION_ID);
    expect(result).toMatchObject({ submissionId: 'sub-empty', recoveredFromStaleSubmission: true, itemAttached: true });
    const calls = fetchMock.mock.calls;
    const removalIndex = calls.findIndex(([url, init]) =>
      init?.method === 'PATCH' && String(url).endsWith('/reviewSubmissionItems/item-stale'));
    const attachIndex = calls.findIndex(([url, init]) =>
      init?.method === 'POST' && String(url).endsWith('/reviewSubmissionItems'));
    expect(removalIndex).toBeGreaterThanOrEqual(0);
    expect(attachIndex).toBeGreaterThan(removalIndex);
    expect(calls.filter(([url, init]) =>
      init?.method === 'POST' && String(url).endsWith('/reviewSubmissionItems'))).toHaveLength(1);
    expect(calls.some(([url, init]) => init?.method === 'PATCH' && String(url).endsWith('/reviewSubmissions/sub-unrelated'))).toBe(false);
  });
});

describe('listReviewSubmissions', () => {
  it('실제 항목 관계명으로 버전과 상품을 표시한다', async () => {
    const fetchMock = vi.fn(async (url: string | URL) => {
      const value = String(url);
      if (value.includes('/reviewSubmissions?')) return jsonResponse({ data: [{ id: 'sub-1' }] });
      if (value.includes('/reviewSubmissions/sub-1/items?')) return jsonResponse({
        data: [
          { id: 'item-version', relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: VERSION_ID } } } },
          { id: 'item-product', relationships: { inAppPurchaseVersion: { data: { type: 'inAppPurchaseVersions', id: 'iap-version-1' } } } },
        ],
        included: [{ type: 'appStoreVersions', id: VERSION_ID, attributes: { versionString: '1.0' } }],
      });
      throw new Error(`unexpected request: ${value}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await listReviewSubmissions({ appId: APP_ID });
    expect(result.submissions[0]?.items).toMatchObject([
      { id: 'item-version', targetType: 'appStoreVersions', targetId: VERSION_ID, versionString: '1.0' },
      { id: 'item-product', targetType: 'inAppPurchaseVersions', targetId: 'iap-version-1' },
    ]);
    const itemUrl = new URL(String(fetchMock.mock.calls[1]?.[0]));
    expect(itemUrl.searchParams.get('include')).toContain('inAppPurchaseVersion');
    expect(itemUrl.searchParams.has('fields[inAppPurchases]')).toBe(false);
  });

  it('항목 조회 오류를 그대로 전달한다', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL) => {
      const value = String(url);
      if (value.includes('/reviewSubmissions?')) return jsonResponse({ data: [{ id: 'sub-1' }] });
      return jsonResponse({ errors: [{ code: 'PARAMETER_ERROR.INVALID', detail: 'Invalid include' }] }, 400);
    }));
    await expect(listReviewSubmissions({ appId: APP_ID })).rejects.toThrow(/Invalid include/);
  });
});

describe('cancelVersionReview', () => {
  const waiting = (id: string, versionId?: string) => ({
    id, attributes: { state: 'WAITING_FOR_REVIEW' },
    relationships: { appStoreVersionForReview: { data: versionId ? { id: versionId } : null } },
  });

  function mockQueue(queue: unknown, items: unknown = { data: [] }) {
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname.includes('/appStoreVersions/')) return versionMetaResponse();
      if (pathname.endsWith('/reviewSubmissions')) {
        expect(searchParams.get('filter[state]')).toBe('WAITING_FOR_REVIEW');
        return jsonResponse(queue);
      }
      if (pathname.endsWith('/items')) return jsonResponse(items);
      if (init?.method === 'PATCH') return jsonResponse({ data: { attributes: { state: 'CANCELING' } } });
      throw new Error(`unexpected request: ${pathname}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    return () => fetchMock.mock.calls.filter(([, init]) => init?.method === 'PATCH');
  }

  it.each(['submission', 'item'])('%s 관계에서 지정한 버전을 찾아 그 묶음만 철회한다', async (source) => {
    const direct = source === 'submission';
    const patches = mockQueue({
      data: [waiting('other', 'other-version'), waiting('target', direct ? VERSION_ID : undefined)],
    }, { data: direct ? [] : [{ id: 'item', relationships: { appStoreVersion: { data: { id: VERSION_ID } } } }] });
    await expect(cancelVersionReview(VERSION_ID)).resolves.toMatchObject({
      submissionId: 'target', previousState: 'WAITING_FOR_REVIEW', newState: 'CANCELING', versionId: VERSION_ID,
    });
    expect(patches()).toHaveLength(1);
    const [[url, init]] = patches();
    expect(String(url)).toMatch(/\/reviewSubmissions\/target$/);
    expect(JSON.parse(String(init?.body))).toEqual({
      data: { type: 'reviewSubmissions', id: 'target', attributes: { canceled: true } },
    });
  });

  it('이미 해제된 버전 항목은 철회 근거로 쓰지 않는다', async () => {
    const patches = mockQueue({ data: [waiting('old')] }, {
      data: [{ id: 'old-item', attributes: { state: 'REMOVED' }, relationships: { appStoreVersion: { data: { id: VERSION_ID } } } }],
    });
    await expect(cancelVersionReview(VERSION_ID)).rejects.toThrow(/WAITING_FOR_REVIEW/);
    expect(patches()).toHaveLength(0);
  });

  it.each([
    ['다른 버전', { data: [waiting('other', 'other-version')] }],
    ['연결 없음', { data: [waiting('empty')] }],
    ['복수 후보', { data: [waiting('one', VERSION_ID), waiting('two', VERSION_ID)] }],
    ['목록 일부', { data: [waiting('one', VERSION_ID)], links: { next: 'next' } }],
    ['전체 건수 불일치', { data: [waiting('one', VERSION_ID)], meta: { paging: { total: 2 } } }],
    ['심사 중', { data: [{ ...waiting('one', VERSION_ID), attributes: { state: 'IN_REVIEW' } }] }],
  ] as const)('%s이면 철회 요청을 보내지 않는다', async (_, queue) => {
    const patches = mockQueue(queue);
    await expect(cancelVersionReview(VERSION_ID)).rejects.toThrow();
    expect(patches()).toHaveLength(0);
  });
});

describe('재제출 전 거절된 항목 확인', () => {
  const target = { id: 'stale-item', relationships: { appStoreVersion: { data: { id: VERSION_ID } } } };

  it('항목 추가가 거부된 뒤 이전 제출 조회가 실패하면 다른 묶음을 만들지 않는다', async () => {
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname.includes('/appStoreVersions/')) return versionMetaResponse();
      if (pathname.endsWith('/reviewSubmissions') && init?.method === 'GET') {
        if (searchParams.get('filter[state]') === 'UNRESOLVED_ISSUES') {
          return jsonResponse({ errors: [{ code: 'PARAMETER_ERROR.INVALID', detail: 'Cannot read submissions' }] }, 400);
        }
        return jsonResponse({ data: [{ id: 'draft', attributes: { state: 'READY_FOR_REVIEW' } }] });
      }
      if (pathname.endsWith('/draft/items')) return jsonResponse({ data: [] });
      if (pathname.endsWith('/reviewSubmissionItems')) {
        return jsonResponse({ errors: [{ code: 'STATE_ERROR.INVALID', detail: 'Cannot attach' }] }, 409);
      }
      throw new Error(`unexpected request: ${pathname}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    await expect(submitVersionForReview(VERSION_ID)).rejects.toThrow(/Cannot read submissions/);
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method !== 'GET')).toHaveLength(1);
  });

  it('서버가 항목 해제를 거부하면 재제출하지 않는다', async () => {
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const path = new URL(url).pathname;
      if (path.includes('/appStoreVersions/')) return versionMetaResponse();
      if (path.endsWith('/reviewSubmissions') && init?.method === 'GET') {
        return jsonResponse({ data: [{ id: 'old', attributes: { state: 'UNRESOLVED_ISSUES' } }] });
      }
      if (path.endsWith('/old/items')) return jsonResponse({ data: [target] });
      if (path.endsWith('/reviewSubmissionItems/stale-item')) {
        return jsonResponse({ data: { id: 'stale-item', attributes: { removed: false } } });
      }
      throw new Error(`unexpected request: ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    await expect(submitVersionForReview(VERSION_ID)).rejects.toThrow(/stale-item/);
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method !== 'GET')).toHaveLength(1);
  });

  it.each([
    ['항목 누락', {}],
    ['다음 커서 존재', { data: [target], meta: { paging: { nextCursor: 'more' } } }],
    ['항목 일부', { data: [target], links: { next: 'next' } }],
  ])('%s이면 다른 묶음의 항목도 해제하지 않는다', async (_, incomplete) => {
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const path = new URL(url).pathname;
      if (path.includes('/appStoreVersions/')) return versionMetaResponse();
      if (path.endsWith('/reviewSubmissions') && init?.method === 'GET') {
        const staleOnly = new URL(url).searchParams.get('filter[state]') === 'UNRESOLVED_ISSUES';
        const one = { id: 'one', attributes: { state: 'UNRESOLVED_ISSUES' } };
        return jsonResponse({ data: staleOnly ? [one, { id: 'two', attributes: one.attributes }] : [one] });
      }
      if (path.endsWith('/one/items')) return jsonResponse({ data: [target] });
      if (path.endsWith('/two/items')) return jsonResponse(incomplete);
      throw new Error(`unexpected request: ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    await expect(submitVersionForReview(VERSION_ID)).rejects.toThrow(/data 배열|여러 페이지/);
    expect(fetchMock.mock.calls.every(([, init]) => init?.method === 'GET')).toBe(true);
  });
});
