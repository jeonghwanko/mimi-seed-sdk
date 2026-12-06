import { describe, it, expect } from 'vitest';
import { friendlyGoogleError, extractHttpStatus, authReauthMessage, googleErrorDetail } from '../lib/google-errors.js';
import { friendlyPlayError } from '../playstore/errors.js';
import { describeAuthCaller } from '../lib/auth-caller.js';

describe('extractHttpStatus', () => {
  it('reads e.code (number)', () => {
    expect(extractHttpStatus({ code: 403 })).toBe(403);
  });
  it('reads e.response.status', () => {
    expect(extractHttpStatus({ response: { status: 404 } })).toBe(404);
  });
  it('undefined when absent', () => {
    expect(extractHttpStatus(new Error('boom'))).toBeUndefined();
  });
});

describe('authReauthMessage', () => {
  it('flags invalid_grant', () => {
    expect(authReauthMessage('invalid_grant')).toContain('mimi-seed-auth');
  });
  it('null for unrelated text', () => {
    expect(authReauthMessage('some random error')).toBeNull();
  });
});

describe('googleErrorDetail', () => {
  it('extracts response.data.error.message', () => {
    const e = { response: { data: { error: { message: 'The caller does not have permission' } } } };
    expect(googleErrorDetail(e)).toContain('does not have permission');
  });
  it('extracts errors[].reason', () => {
    const e = { errors: [{ reason: 'insufficientPermissions', message: 'nope' }] };
    expect(googleErrorDetail(e)).toContain('insufficientPermissions');
  });
  it('undefined when no structured detail', () => {
    expect(googleErrorDetail(new Error('forbidden'))).toBeUndefined();
    expect(googleErrorDetail('x')).toBeUndefined();
  });
});

describe('friendlyGoogleError', () => {
  it('invalid_grant -> re-auth guidance', () => {
    const m = friendlyGoogleError(new Error('invalid_grant')).message;
    expect(m).toContain('mimi-seed-auth');
  });
  it('SERVICE_DISABLED -> activation guidance + extracts URL', () => {
    const m = friendlyGoogleError(
      new Error('Cloud Resource Manager API has not been used in project 123 before. Enable it at https://console.cloud.google.com/apis/api/x?project=123 then retry.'),
    ).message;
    expect(m).toContain('비활성화');
    expect(m).toContain('https://console.cloud.google.com/apis/api/x?project=123');
  });
  it('404 -> list_projects pointer', () => {
    expect(friendlyGoogleError({ code: 404, message: 'NOT_FOUND' }).message).toContain('firebase_list_projects');
  });
  it('billing -> billing guidance', () => {
    expect(friendlyGoogleError(new Error('BILLING_DISABLED')).message).toContain('결제');
  });
  it('preserves unknown error', () => {
    const orig = new Error('totally unrelated domain error');
    expect(friendlyGoogleError(orig)).toBe(orig);
  });
  it('ALREADY_EXISTS -> pick-another-id guidance', () => {
    const m = friendlyGoogleError(new Error('ALREADY_EXISTS: project already exists')).message;
    expect(m).toContain('전역에서 유일');
  });
  it('partialFailureNote survives a matched branch (billing)', () => {
    const e = Object.assign(new Error('BILLING_DISABLED'), {
      partialFailureNote: '⚠️ GCP 프로젝트는 이미 생성됐습니다.',
    });
    const m = friendlyGoogleError(e).message;
    expect(m).toContain('이미 생성됐습니다');
    expect(m).toContain('결제');
  });
  it('partialFailureNote survives the unrecognized-error passthrough (no longer returns the same object once a note is attached)', () => {
    const e = Object.assign(new Error('totally unrelated domain error'), {
      partialFailureNote: '⚠️ GCP 프로젝트는 이미 생성됐습니다.',
    });
    const out = friendlyGoogleError(e);
    expect(out).not.toBe(e);
    expect(out.message).toContain('이미 생성됐습니다');
    expect(out.message).toContain('totally unrelated domain error');
  });
});

describe('friendlyPlayError', () => {
  it('403 status -> Play Console permission checklist', () => {
    const m = friendlyPlayError({ code: 403, message: 'forbidden' }).message;
    expect(m).toContain('Users and permissions');
  });
  it('403 with Google detail surfaces the raw reason (not just "grant permission")', () => {
    const e = { code: 403, response: { data: { error: { message: 'Operation not allowed for this app state' } } } };
    const m = friendlyPlayError(e).message;
    expect(m).toContain('Operation not allowed for this app state');
    expect(m).toContain('Users and permissions'); // checklist still present as fallback
  });
  it('404 -> packageName hint includes the package', () => {
    const m = friendlyPlayError({ code: 404, message: 'not found' }, 'com.example.app').message;
    expect(m).toContain('com.example.app');
  });
  it('edit-session conflict -> withEdit guidance', () => {
    const m = friendlyPlayError(new Error('This Edit has been deleted')).message;
    expect(m).toContain('edit');
  });
  it('invalid_grant -> re-auth', () => {
    expect(friendlyPlayError(new Error('invalid_grant')).message).toContain('mimi-seed-auth');
  });
  it('preserves domain error', () => {
    const orig = new Error('production 트랙에 릴리스가 없어');
    expect(friendlyPlayError(orig)).toBe(orig);
  });
});

describe('403 names the caller', () => {
  const SA = 'play-ci@example-project.iam.gserviceaccount.com';
  const denied = { code: 403, response: { data: { error: { message: 'The caller does not have permission' } } } };

  it('Play: default-SA fallback says so, names the email, and points at per-package registration', () => {
    const m = friendlyPlayError(denied, 'com.example.newapp', { kind: 'service-account', email: SA, source: 'default' }).message;
    expect(m).toContain('The caller does not have permission');
    expect(m).toContain(SA);
    expect(m).toContain('com.example.newapp');
    expect(m).toContain('playstore_register_service_account');
    // checklist step 2 names the actual account instead of "the service account email"
    expect(m.split('\n').some((l) => l.startsWith('2.') && l.includes(SA))).toBe(true);
  });
  it('Play: per-package SA is labelled as such, without the fallback hint', () => {
    const m = friendlyPlayError(denied, 'com.example.app', { kind: 'service-account', email: SA, source: 'package' }).message;
    expect(m).toContain(SA);
    expect(m).not.toContain('playstore_register_service_account');
  });
  it('Play: OAuth caller is named', () => {
    const m = friendlyPlayError(denied, 'com.example.app', { kind: 'oauth', email: 'dev@example.com' }).message;
    expect(m).toContain('dev@example.com');
    expect(m).toContain('OAuth');
  });
  it('Play: no caller keeps the old message shape', () => {
    const m = friendlyPlayError(denied, 'com.example.app').message;
    expect(m).toContain('Users and permissions');
    expect(m).not.toContain('OAuth');
  });
  it('Play: a disabled API is not reported as a permission problem', () => {
    const url = 'https://console.developers.google.com/apis/api/androidpublisher.googleapis.com/overview?project=123';
    const e = {
      code: 403,
      message: 'Request failed',
      response: { data: { error: {
        message: `Google Play Android Developer API has not been used in project 123 before or it is disabled. Enable it by visiting ${url} then retry.`,
        errors: [{ reason: 'accessNotConfigured' }],
      } } },
    };
    const m = friendlyPlayError(e, 'com.example.app', { kind: 'service-account', email: SA, source: 'default' }).message;
    expect(m).toContain(url);
    expect(m).toContain(SA);
    expect(m).not.toContain('Users and permissions');
  });
  it('Play: "is disabled" alone (app/product state) stays on the 403 path', () => {
    const e = { code: 403, response: { data: { error: { message: 'This subscription is disabled' } } } };
    expect(friendlyPlayError(e).message).toContain('Users and permissions');
  });
  it('Google: 403 carries the Google reason and the caller, not just "insufficient permissions"', () => {
    const m = friendlyGoogleError(denied, { kind: 'oauth', email: 'dev@example.com' }).message;
    expect(m).toContain('The caller does not have permission');
    expect(m).toContain('dev@example.com');
  });
});

describe('describeAuthCaller', () => {
  it('service-account JWT -> its client email', () => {
    const jwt = { email: 'sa@example-project.iam.gserviceaccount.com', key: 'k', getAccessToken: () => undefined };
    expect(describeAuthCaller(jwt)).toEqual({ kind: 'service-account', email: 'sa@example-project.iam.gserviceaccount.com' });
  });
  it('OAuth client -> email from id_token', () => {
    const payload = Buffer.from(JSON.stringify({ email: 'dev@example.com' })).toString('base64url');
    const oauth = { credentials: { id_token: `h.${payload}.s` }, getAccessToken: () => undefined };
    expect(describeAuthCaller(oauth)).toEqual({ kind: 'oauth', email: 'dev@example.com' });
  });
  it('not an auth client -> undefined', () => {
    expect(describeAuthCaller('com.example.app')).toBeUndefined();
    expect(describeAuthCaller({ packageName: 'x' })).toBeUndefined();
  });
});

describe('review follow-ups', () => {
  const disabledNoUrl = {
    code: 403,
    message: 'Request failed with status code 403',
    response: { data: { error: { message: 'Google Play Developer Reporting API has not been used in project 123', errors: [{ reason: 'accessNotConfigured' }] } } },
  };
  it('Play disabled-API message keeps the Google reason (names the API when no link is present)', () => {
    expect(friendlyPlayError(disabledNoUrl).message).toContain('Google Play Developer Reporting API');
  });
  it('Google disabled-API message keeps the Google reason too', () => {
    expect(friendlyGoogleError(disabledNoUrl).message).toContain('Google Play Developer Reporting API');
  });
  it('Play disabled-API: no service-account advice when the caller is known to be OAuth', () => {
    const sa = friendlyPlayError(disabledNoUrl, 'com.example.app', { kind: 'service-account', email: 'sa@example-project.iam.gserviceaccount.com', source: 'package' }).message;
    const oauth = friendlyPlayError(disabledNoUrl, 'com.example.app', { kind: 'oauth', email: 'dev@example.com' }).message;
    const saOnlyLines = sa.split('\n').filter((l) => !oauth.split('\n').includes(l) && !l.includes('sa@'));
    expect(saOnlyLines.length).toBe(1); // only the "enable it in the SA's GCP project" line differs
  });
  it('a broad "is disabled" in the nested detail alone no longer turns billing into "API disabled"', () => {
    const e = Object.assign(new Error('Request failed with status code 403'), { code: 403, response: { data: { error: { message: 'BILLING_DISABLED: Billing account for project is disabled' } } } });
    const m = friendlyGoogleError(e).message;
    expect(m).not.toContain('API가 비활성화');
  });
});

describe('re-review follow-ups', () => {
  it('a billing message containing "is disabled" gets billing guidance, not "API disabled"', () => {
    const e = Object.assign(new Error('Billing account for project 123 is disabled in state closed'), { code: 403 });
    const m = friendlyGoogleError(e).message;
    expect(m).toContain('결제');
    expect(m).not.toContain('API가 비활성화');
  });
  it('a non-billing "is disabled" still reports a disabled API', () => {
    const m = friendlyGoogleError(new Error('Firebase Management API is disabled')).message;
    expect(m).toContain('API가 비활성화');
  });
});
