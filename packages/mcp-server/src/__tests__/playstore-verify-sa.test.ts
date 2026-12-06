// playstore_verify_service_account returns its own text instead of throwing, so the friendly 403
// translators never see it. These tests pin its API-stage branches: a disabled API is not reported as a
// missing grant, and both name the service account and its GCP project in the session's language.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const list = vi.fn();
vi.mock('../lib/google-auth-lite.js', () => ({
  newJWT: () => ({ authorize: async () => undefined }),
}));
vi.mock('../playstore/edits.js', () => ({
  publisher: () => ({ monetization: { subscriptions: { list } } }),
}));

const { verifyServiceAccountJson } = await import('../playstore/service-account.js');

const SA = 'play-ci@example-project.iam.gserviceaccount.com';
const json = JSON.stringify({ type: 'service_account', client_email: SA, private_key: 'k', project_id: 'example-project' });
const fail = (status: number, message: string, reason?: string) =>
  Object.assign(new Error('Request failed'), {
    code: status,
    response: { data: { error: { message, errors: reason ? [{ reason }] : [] } } },
  });

beforeEach(() => {
  list.mockReset();
  vi.stubEnv('MIMI_SEED_LANG', 'en');
});

describe('verifyServiceAccountJson API stage', () => {
  it('disabled API -> names the SA and project, shows the activation link, no grant advice', async () => {
    const url = 'https://console.developers.google.com/apis/api/androidpublisher.googleapis.com/overview?project=123';
    list.mockRejectedValue(fail(403, `API has not been used in project 123 before or it is disabled. Enable it by visiting ${url} then retry.`, 'accessNotConfigured'));
    const r = await verifyServiceAccountJson(json, 'com.example.app');
    expect(r.ok).toBe(false);
    const m = (r as { message: string }).message;
    expect(m).toContain(SA);
    expect(m).toContain('example-project');
    expect(m).toContain(url);
    expect(m).not.toContain('View financial data');
    expect(m.match(/GCP project/g)?.length).toBe(1); // project named once, not twice
  });
  it('403 -> names the SA and project and says to invite that email', async () => {
    list.mockRejectedValue(fail(403, 'The caller does not have permission'));
    const m = ((await verifyServiceAccountJson(json, 'com.example.app')) as { message: string }).message;
    expect(m).toContain('The caller does not have permission');
    expect(m).toContain('example-project');
    expect(m).toContain(`invite ${SA}`);
  });
  it('Korean session gets the guidance in Korean, not half English', async () => {
    vi.stubEnv('MIMI_SEED_LANG', 'ko');
    list.mockRejectedValue(fail(403, 'API has not been used in project 123', 'accessNotConfigured'));
    const m = ((await verifyServiceAccountJson(json, 'com.example.app')) as { message: string }).message;
    expect(m).toContain('서비스 계정');
    expect(m).not.toContain('is not enabled in the GCP project');
  });
});
