import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  ghTriggerWorkflow,
  ghPollRun,
  glTriggerPipeline,
  glPollPipeline,
  type CiProviderConfig,
} from '../ci-providers.js';

const ghCfg: CiProviderConfig = {
  provider: 'github',
  token: 'ghp_example',
  owner: 'octo',
  repo: 'app',
};

const glCfg: CiProviderConfig = {
  provider: 'gitlab',
  token: 'glpat-example',
  owner: 'group',
  repo: 'app',
};

// 인자 없는 vi.fn() 은 반환형이 void 로 추론돼, Promise 를 돌려주는 구현을 넣으면
// no-misused-promises 가 정당하게 걸린다. fetch 시그니처로 타입을 준다.
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

/** mock 된 fetch 호출의 요청 본문. init.body 는 BodyInit 유니온이라 좁혀서 읽는다. */
function requestBody(call: Parameters<typeof fetch>): unknown {
  const body = call[1]?.body;
  if (typeof body !== 'string') throw new Error('요청 본문이 문자열이 아닙니다.');
  return JSON.parse(body);
}

beforeEach(() => {
  fetchMock = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function jsonResp(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function noContent(): Response {
  return new Response(null, { status: 204 });
}

// ── ghTriggerWorkflow ──

describe('ghTriggerWorkflow', () => {
  const enterprise = { ...ghCfg, host: 'https://github.example.com' };
  beforeEach(() => {
    // 워크플로 등록 대기는 가상 시간으로 진행하고 요청 순서는 그대로 검증한다.
    vi.useFakeTimers();
    vi.setTimerTickMode('nextTimerAsync');
  });

  it('GitHub가 반환한 실행 ID를 사용하고 다른 실행을 조회하지 않는다', async () => {
    const url = 'https://github.com/example/app/actions/runs/42';
    fetchMock.mockResolvedValueOnce(jsonResp({ workflow_run_id: 42, html_url: url }))
      .mockResolvedValueOnce(jsonResp({ workflow_runs: [{ id: 99, html_url: 'other', created_at: new Date().toISOString() }] }));
    await expect(ghTriggerWorkflow(ghCfg, 'deploy.yml', 'main')).resolves.toEqual({ runId: 42, url });
    expect(requestBody(fetchMock.mock.calls[0])).toMatchObject({ return_run_details: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([null, { workflow_run_id: -1, html_url: 'invalid' }, { workflow_run_id: 42 }])(
    'GitHub가 실행 정보를 확인해 주지 않으면 재요청하지 않는다 (%j)', async body => {
      fetchMock.mockResolvedValueOnce(body ? jsonResp(body) : noContent());
      await expect(ghTriggerWorkflow(ghCfg, 'deploy.yml', 'main')).resolves.toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it('Enterprise에서 다른 브랜치의 동시 실행은 선택하지 않는다', async () => {
    const run = { id: 42, html_url: 'https://ci.example.com/run/42', created_at: new Date().toISOString(), head_branch: 'other' };
    fetchMock.mockResolvedValueOnce(noContent()).mockResolvedValueOnce(jsonResp({ workflow_runs: [run] }));
    await expect(ghTriggerWorkflow(enterprise, 'deploy.yml', 'main')).resolves.toBeNull();
  });

  it('returns runId + url after Enterprise dispatch', async () => {
    fetchMock
      .mockResolvedValueOnce(noContent())
      .mockResolvedValueOnce(
        jsonResp({
          workflow_runs: [
            {
              id: 42,
              html_url: 'https://gh/run/42',
              created_at: new Date().toISOString(),
            },
          ],
        }),
      );
    const result = await ghTriggerWorkflow(enterprise, 'deploy.yml', 'main');
    expect(result).toEqual({ runId: 42, url: 'https://gh/run/42' });
  });

  it('filters runs by startTime — does not pick pre-existing run', async () => {
    fetchMock
      .mockResolvedValueOnce(noContent())
      .mockResolvedValueOnce(
        jsonResp({
          workflow_runs: [
            // 잘못된 레코드는 타임스탬프가 맞아도 선택하지 않는다.
            { id: 'invalid', html_url: 'malformed', created_at: new Date(Date.now() + 5000).toISOString() },
            // 다른 사람이 먼저 트리거한 run
            { id: 999, html_url: 'old', created_at: '2020-01-01T00:00:00Z' },
            // 우리 트리거 (now+5초로 가정)
            {
              id: 100,
              html_url: 'new',
              created_at: new Date(Date.now() + 5000).toISOString(),
            },
          ],
        }),
      );
    const result = await ghTriggerWorkflow(enterprise, 'deploy.yml', 'main');
    expect(result?.runId).toBe(100);
  });

  it('returns null when the runs response has no usable run', async () => {
    fetchMock
      .mockResolvedValueOnce(noContent())
      .mockResolvedValueOnce(jsonResp({ workflow_runs: [{ id: 1, html_url: 'run' }, null] }));
    await expect(ghTriggerWorkflow(enterprise, 'deploy.yml', 'main')).resolves.toBeNull();
  });

  it.each(['stale', 'multiple', 'push'] as const)('이번 요청의 실행을 구분할 수 없으면 중단한다 (%s)', async scenario => {
    const run = { id: 42, html_url: 'https://ci.example.com/run/42', created_at: new Date().toISOString() };
    const runs = scenario === 'stale' ? [{ ...run, created_at: '2020-01-01T00:00:00Z' }]
      : scenario === 'push' ? [{ ...run, event: 'push' }] : [run, { ...run, id: 43 }];
    fetchMock.mockResolvedValueOnce(noContent()).mockResolvedValueOnce(jsonResp({ workflow_runs: runs }));
    await expect(ghTriggerWorkflow(enterprise, 'deploy.yml', 'main')).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('초 단위로 기록된 같은 시각의 실행은 후보에 포함한다', async () => {
    vi.setSystemTime(new Date('2026-01-01T12:00:00.456Z'));
    const run = { id: 42, html_url: 'https://ci.example.com/run/42', created_at: '2026-01-01T12:00:00Z',
      event: 'workflow_dispatch' };
    fetchMock.mockResolvedValueOnce(noContent()).mockResolvedValueOnce(jsonResp({ workflow_runs: [run] }));
    await expect(ghTriggerWorkflow(enterprise, 'deploy.yml', 'main')).resolves.toEqual({ runId: 42, url: run.html_url });
  });

  it('throws on non-2xx dispatch', async () => {
    fetchMock.mockResolvedValueOnce(new Response('Bad', { status: 401 }));
    await expect(ghTriggerWorkflow(ghCfg, 'deploy.yml', 'main')).rejects.toThrow(/401/);
  });

  it('returns null when runs lookup fails (non-2xx)', async () => {
    fetchMock
      .mockResolvedValueOnce(noContent())
      .mockResolvedValueOnce(new Response('err', { status: 500 }));
    const result = await ghTriggerWorkflow(enterprise, 'deploy.yml', 'main');
    expect(result).toBeNull();
  });

  it('passes inputs in dispatch body', async () => {
    fetchMock
      .mockResolvedValueOnce(noContent())
      .mockResolvedValueOnce(jsonResp({ workflow_runs: [] }));
    await ghTriggerWorkflow(enterprise, 'deploy.yml', 'release', { ENV: 'prod' });
    const body = requestBody(fetchMock.mock.calls[0]);
    expect(body).toEqual({ ref: 'release', inputs: { ENV: 'prod' } });
  });

  it('uses Enterprise base URL when host given', async () => {
    fetchMock
      .mockResolvedValueOnce(noContent())
      .mockResolvedValueOnce(jsonResp({ workflow_runs: [] }));
    await ghTriggerWorkflow(
      enterprise,
      'deploy.yml',
      'main',
    );
    expect(fetchMock.mock.calls[0][0]).toContain('https://github.example.com/api/v3/');
  });
});

// ── ghPollRun ──

describe('ghPollRun', () => {
  it('returns success when conclusion=success', async () => {
    fetchMock.mockResolvedValueOnce(jsonResp({ status: 'completed', conclusion: 'success' }));
    const result = await ghPollRun(ghCfg, 1, undefined, 60_000, 0);
    expect(result).toBe('success');
  });

  it.each(['failure', 'timed_out'])('GitHub에서 확정한 %s는 실패로 반환한다', async conclusion => {
    fetchMock.mockResolvedValueOnce(jsonResp({ status: 'completed', conclusion }));
    const result = await ghPollRun(ghCfg, 1, undefined, 60_000, 0);
    expect(result).toBe('failure');
  });

  it.each([null, 'unexpected'])('완료 응답의 결론이 %s이면 실패로 단정하지 않는다', async conclusion => {
    fetchMock.mockResolvedValueOnce(jsonResp({ status: 'completed', conclusion }));
    expect(await ghPollRun(ghCfg, 1, undefined, 60_000, 0)).toBe('unknown');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('returns cancelled when conclusion=cancelled', async () => {
    fetchMock.mockResolvedValueOnce(jsonResp({ status: 'completed', conclusion: 'cancelled' }));
    const result = await ghPollRun(ghCfg, 1, undefined, 60_000, 0);
    expect(result).toBe('cancelled');
  });

  it('returns timeout when run never completes within timeoutMs', async () => {
    // Response is single-read; use a factory so each fetch gets a fresh body
    fetchMock.mockImplementation(() => Promise.resolve(jsonResp({ status: 'in_progress', conclusion: null })));
    const result = await ghPollRun(ghCfg, 1, undefined, 50, 10);
    expect(result).toBe('timeout');
  });

  it('does NOT double-count errors (HTTP 500 → +1, not +2)', async () => {
    // 2번의 HTTP 500 → 카운트 2 (3 미만이므로 throw 안 됨) → 그 후 success
    fetchMock
      .mockResolvedValueOnce(new Response('err', { status: 500 }))
      .mockResolvedValueOnce(new Response('err', { status: 500 }))
      .mockResolvedValueOnce(jsonResp({ status: 'completed', conclusion: 'success' }));
    const result = await ghPollRun(ghCfg, 1, undefined, 5000, 0);
    expect(result).toBe('success');
  });

  it('throws on 3 consecutive errors', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response('err', { status: 500 }))
      .mockResolvedValueOnce(new Response('err', { status: 500 }))
      .mockResolvedValueOnce(new Response('err', { status: 500 }));
    await expect(ghPollRun(ghCfg, 1, undefined, 5000, 0)).rejects.toThrow(/GitHub API/);
  });

  it('throws on 3 consecutive fetch exceptions', async () => {
    fetchMock.mockRejectedValue(new Error('network down'));
    await expect(ghPollRun(ghCfg, 1, undefined, 5000, 0)).rejects.toThrow(/GitHub API/);
  });

  it('resets error counter after a successful response', async () => {
    // 2회 실패 → 1회 성공 (카운터 리셋) → 2회 더 실패 → 1회 성공 → completed
    // 만약 리셋 안 되면 4번째 요청에서 throw
    fetchMock
      .mockResolvedValueOnce(new Response('err', { status: 500 }))
      .mockResolvedValueOnce(new Response('err', { status: 500 }))
      .mockResolvedValueOnce(jsonResp({ status: 'in_progress', conclusion: null }))
      .mockResolvedValueOnce(new Response('err', { status: 500 }))
      .mockResolvedValueOnce(new Response('err', { status: 500 }))
      .mockResolvedValueOnce(jsonResp({ status: 'completed', conclusion: 'success' }));
    const result = await ghPollRun(ghCfg, 1, undefined, 60_000, 0);
    expect(result).toBe('success');
  });

  it('calls onTick with status on each poll', async () => {
    const ticks: string[] = [];
    fetchMock
      .mockResolvedValueOnce(jsonResp({ status: 'queued', conclusion: null }))
      .mockResolvedValueOnce(jsonResp({ status: 'in_progress', conclusion: null }))
      .mockResolvedValueOnce(jsonResp({ status: 'completed', conclusion: 'success' }));
    await ghPollRun(ghCfg, 1, (s) => ticks.push(s), 5000, 0);
    expect(ticks).toEqual(['queued', 'in_progress', 'completed']);
  });
});

// ── glTriggerPipeline ──

describe('glTriggerPipeline', () => {
  it('returns pipelineId + url', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResp({ id: 7, web_url: 'https://gl/p/7' }),
    );
    const result = await glTriggerPipeline(glCfg, 'main');
    expect(result).toEqual({ pipelineId: 7, url: 'https://gl/p/7' });
  });

  it('encodes variables in GitLab body format', async () => {
    fetchMock.mockResolvedValueOnce(jsonResp({ id: 1, web_url: 'x' }));
    await glTriggerPipeline(glCfg, 'main', { A: '1', B: '2' });
    const body = requestBody(fetchMock.mock.calls[0]) as { variables: unknown };
    expect(body.variables).toEqual([
      { key: 'A', value: '1' },
      { key: 'B', value: '2' },
    ]);
  });
});

// ── glPollPipeline ──

describe('glPollPipeline', () => {
  it.each([
    ['success', 'success'],
    ['failed', 'failure'],
    ['canceled', 'cancelled'],
    ['skipped', 'cancelled'],
  ] as const)('GitLab status %s → %s', async (raw, expected) => {
    fetchMock.mockResolvedValueOnce(jsonResp({ status: raw }));
    const result = await glPollPipeline(glCfg, 1, undefined, 5000, 0);
    expect(result).toBe(expected);
  });

  it('keeps polling on non-final statuses', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResp({ status: 'pending' }))
      .mockResolvedValueOnce(jsonResp({ status: 'running' }))
      .mockResolvedValueOnce(jsonResp({ status: 'success' }));
    const result = await glPollPipeline(glCfg, 1, undefined, 60_000, 0);
    expect(result).toBe('success');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does NOT double-count HTTP errors', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response('err', { status: 500 }))
      .mockResolvedValueOnce(new Response('err', { status: 500 }))
      .mockResolvedValueOnce(jsonResp({ status: 'success' }));
    const result = await glPollPipeline(glCfg, 1, undefined, 5000, 0);
    expect(result).toBe('success');
  });
});
