import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { billingVersionFromPom, checkBillingCompliance, reactNativeIapBundledBilling } from '#core/checks/billing.js';
import { resolveOpenIapBilling } from '../checks/billing-network.js';

const dirs: string[] = [];

async function fixture(files: Record<string, string>): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mimi-billing-'));
  dirs.push(root);
  for (const [name, contents] of Object.entries(files)) {
    const target = path.join(root, name);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, contents);
  }
  return root;
}

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});
describe('Google Play Billing compliance', () => {
  it('Maven POM에서 Billing 전이 의존성만 정확히 읽는다', () => {
    expect(billingVersionFromPom([
      '<project><dependencies>',
      '<dependency><groupId>org.jetbrains.kotlin</groupId><artifactId>kotlin-stdlib</artifactId><version>2.2.0</version></dependency>',
      '<dependency><groupId>com.android.billingclient</groupId><artifactId>billing-ktx</artifactId><version>8.3.0</version></dependency>',
      '</dependencies></project>',
    ].join(''))).toEqual({ module: 'com.android.billingclient:billing-ktx', version: '8.3.0' });
  });

  it('2026-09-04에 Billing 7을 제출 blocker로 판정한다', async () => {
    const root = await fixture({
      'app/build.gradle.kts': 'dependencies { implementation("com.android.billingclient:billing-ktx:7.1.1") }',
    });
    const result = await checkBillingCompliance(root, new Date('2026-09-04T00:00:00Z'));
    expect(result.status).toBe('blocker');
    expect(result.detectedVersions).toEqual(['7.1.1']);
    expect(result.policy.minimumSupportedMajor).toBe(8);
    expect(result.policy.extensionDeadline).toBe('2026-11-01');
    expect(result.upgrade.installCommand).toContain('play-billing-library-version-upgrade');
  });

  it('주석 처리한 Billing 버전과 번들을 제외하고 활성 Gradle 설정만 판정한다', async () => {
    const root = await fixture({
      'gradle/libs.versions.toml': '[libraries]\nold = "com.android.billingclient:billing:7.0.0"\n[bundles]\nlegacy = ["old"]',
      'app/build.gradle': [
        'def versionName = "9.0.0"',
        '// versionName = "6.0.0"',
        '/* implementation "com.android.billingclient:billing:7.1.1" */',
        '// implementation(libs.bundles.legacy)',
        'implementation "com.android.billingclient:billing:$versionName"',
      ].join('\n'),
    });
    const report = await checkBillingCompliance(root, new Date('2026-09-04T00:00:00Z'));
    expect(report.status).toBe('pass');
    expect(report.evidence).toMatchObject([{ source: 'variable', version: '9.0.0' }]);
  });

  it('설치된 IAP의 주석 속 Billing 버전을 실제 의존성으로 쓰지 않는다', async () => {
    const root = await fixture({
      'package.json': JSON.stringify({ dependencies: { 'react-native-iap': '15.2.0' } }),
      'node_modules/react-native-iap/android/build.gradle': [
        '// implementation "com.android.billingclient:billing:9.0.0"',
        'implementation "com.android.billingclient:billing:7.1.1"',
      ].join('\n'),
    });
    const report = await checkBillingCompliance(root, new Date('2026-09-04T00:00:00Z'));
    expect(report.status).toBe('blocker');
    expect(report.detectedVersions).toEqual(['7.1.1']);
  });

  it('최신 버전과 해석할 수 없는 카탈로그 버전이 함께 있으면 통과시키지 않는다', async () => {
    const root = await fixture({
      'gradle/libs.versions.toml': '[libraries]\ndynamic = "com.android.billingclient:billing-ktx:latest.release"',
      'app/build.gradle.kts': 'implementation("com.android.billingclient:billing:9.0.0")\nimplementation(libs.dynamic)',
    });
    const report = await checkBillingCompliance(root, new Date('2026-09-04T00:00:00Z'));
    expect(report.status).toBe('unresolved');
    expect(report.summary).toContain('libs.dynamic');
  });

  it('package.json이 null이어도 Gradle 결제 검사를 진행한다', async () => {
    const root = await fixture({
      'package.json': 'null',
      'app/build.gradle': 'implementation "com.android.billingclient:billing:7.1.1"',
    });
    const report = await checkBillingCompliance(root, new Date('2026-09-04T00:00:00Z'));
    expect(report.status).toBe('blocker');
  });

  it('version catalog alias를 따라 Billing 8을 읽는다', async () => {
    const root = await fixture({
      'gradle/libs.versions.toml': [
        '[versions]',
        'billing = "8.0.0"',
        '[libraries]',
        'play-billing = { module = "com.android.billingclient:billing", version.ref = "billing" }',
      ].join('\n'),
      'app/build.gradle.kts': 'dependencies { implementation(libs.play.billing) }',
    });
    const result = await checkBillingCompliance(root, new Date('2026-09-04T00:00:00Z'));
    expect(result.status).toBe('warning');
    expect(result.detectedVersions).toEqual(['8.0.0']);
    expect(result.evidence.some((row) => row.source === 'version_catalog')).toBe(true);
  });

  it('version catalog bundle 안의 Billing 의존성도 추적한다', async () => {
    const root = await fixture({
      'gradle/libs.versions.toml': [
        '[versions]',
        'billing = "7.1.1"',
        '[libraries]',
        'play-billing = { module = "com.android.billingclient:billing", version.ref = "billing" }',
        'androidx-core = { module = "androidx.core:core", version = "1.0.0" }',
        '[bundles]',
        'commerce = ["play-billing", "androidx-core"]',
      ].join('\n'),
      'app/build.gradle.kts': 'dependencies { implementation(libs.bundles.commerce) }',
    });
    const result = await checkBillingCompliance(root, new Date('2026-09-04T00:00:00Z'));
    expect(result.status).toBe('blocker');
    expect(result.detectedVersions).toEqual(['7.1.1']);
    expect(result.evidence).toContainEqual(expect.objectContaining({
      expression: 'libs.bundles.commerce',
      source: 'version_catalog',
    }));
  });

  it('같은 번들을 반복해서 사용해도 두 Billing 모듈을 한 번씩 기록하고 낮은 버전을 차단한다', async () => {
    const root = await fixture({
      'gradle/libs.versions.toml': [
        '[versions]',
        'legacy = "7.1.1"',
        '[libraries]',
        'base = "com.android.billingclient:billing:9.0.0"',
        'ktx = { module = "com.android.billingclient:billing-ktx", version.ref = "legacy" }',
        '[bundles]',
        'play-store = ["base", "ktx"]',
      ].join('\n'),
      'app/build.gradle.kts': 'dependencies { implementation(libs.bundles.play.store); api(libs.bundles.play.store) }',
    });
    const result = await checkBillingCompliance(root, new Date('2026-09-04T00:00:00Z'));
    expect(result.status).toBe('blocker');
    expect(result.evidence).toMatchObject([
      { module: 'com.android.billingclient:billing', version: '9.0.0', source: 'version_catalog' },
      { module: 'com.android.billingclient:billing-ktx', version: '7.1.1', source: 'version_catalog' },
    ]);
  });

  it('version catalog의 문자열 축약 표기도 추적한다', async () => {
    const root = await fixture({
      'gradle/libs.versions.toml': [
        '[libraries]',
        'play-billing = "com.android.billingclient:billing:7.1.1"',
      ].join('\n'),
      'app/build.gradle.kts': 'dependencies { implementation(libs.play.billing) }',
    });
    const result = await checkBillingCompliance(root, new Date('2026-09-04T00:00:00Z'));
    expect(result.status).toBe('blocker');
    expect(result.detectedVersions).toEqual(['7.1.1']);
  });

  it('react-native-iap의 OpenIAP POM을 따라 Billing 버전을 판정한다', async () => {
    const root = await fixture({
      'package.json': JSON.stringify({ dependencies: { 'react-native-iap': '^15.2.0' } }),
      'node_modules/react-native-iap/openiap-versions.json': JSON.stringify({ google: '2.1.0' }),
      'node_modules/react-native-iap/android/build.gradle': 'implementation "io.github.hyochan.openiap:openiap-google:${googleVersionString}"',
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response([
      '<project><dependencies><dependency>',
      '<groupId>com.android.billingclient</groupId>',
      '<artifactId>billing-ktx</artifactId>',
      '<version>8.3.0</version>',
      '</dependency></dependencies></project>',
    ].join(''))));

    const result = await checkBillingCompliance(root, new Date('2026-09-04T00:00:00Z'), {
      resolveTransitive: resolveOpenIapBilling,
    });
    expect(result.status).toBe('warning');
    expect(result.detectedVersions).toEqual(['8.3.0']);
    expect(result.evidence).toContainEqual(expect.objectContaining({
      source: 'transitive',
      expression: expect.stringContaining('openiap-google:2.1.0'),
    }));
  });

  it('OpenIAP 조회 결과를 우선하고 조회가 실패할 때만 내장 정보를 사용한다', async () => {
    const root = await fixture({
      'package.json': JSON.stringify({ dependencies: { 'react-native-iap': '15.2.0' } }),
      'node_modules/react-native-iap/openiap-versions.json': JSON.stringify({ google: '2.1.0' }),
    });
    const now = new Date('2026-09-04T00:00:00Z');
    const resolveTransitive = vi.fn()
      .mockResolvedValueOnce({ module: 'com.android.billingclient:billing', version: '7.1.1' })
      .mockRejectedValueOnce(new Error('offline'));
    const live = await checkBillingCompliance(root, now, { resolveTransitive });
    const fallback = await checkBillingCompliance(root, now, { resolveTransitive });

    expect(live).toMatchObject({ status: 'blocker', detectedVersions: ['7.1.1'] });
    expect(fallback).toMatchObject({ status: 'warning', detectedVersions: ['8.3.0'] });
    expect(fallback.evidence[0].expression).toContain('embedded Maven metadata fallback');
    expect(resolveTransitive.mock.calls).toEqual([['2.1.0'], ['2.1.0']]);
  });

  it('react-native-iap 조회 실패를 Billing 미사용으로 위장하지 않는다', async () => {
    const root = await fixture({
      'package.json': JSON.stringify({ dependencies: { 'react-native-iap': '^15.2.0' } }),
      'node_modules/react-native-iap/openiap-versions.json': JSON.stringify({ google: '99.0.0' }),
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('missing', { status: 404 })));

    const result = await checkBillingCompliance(root, new Date('2026-09-04T00:00:00Z'), {
      resolveTransitive: resolveOpenIapBilling,
    });
    expect(result.status).toBe('unresolved');
    expect(result.evidence).toContainEqual(expect.objectContaining({ source: 'unresolved' }));
  });

  it('저장소 전용 모드에서는 react-native-iap 판정을 위해 네트워크를 호출하지 않는다', async () => {
    const root = await fixture({
      'package.json': JSON.stringify({ dependencies: { 'react-native-iap': '^15.2.0' } }),
      'node_modules/react-native-iap/openiap-versions.json': JSON.stringify({ google: '2.1.0' }),
      'node_modules/react-native-iap/package.json': JSON.stringify({ version: '15.2.0' }),
    });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const result = await checkBillingCompliance(root, new Date('2026-09-04T00:00:00Z'));

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.status).toBe('warning');
    expect(result.detectedVersions).toEqual(['8.3.0']);
    expect(result.evidence).toContainEqual(expect.objectContaining({
      source: 'transitive',
      expression: expect.stringContaining('react-native-iap 15.2.0'),
    }));
  });

  it('Unity mainTemplate.gradle의 Billing 의존성을 검사한다', async () => {
    const root = await fixture({
      'Assets/Plugins/Android/mainTemplate.gradle': "implementation 'com.android.billingclient:billing:9.0.0'",
    });

    const result = await checkBillingCompliance(root, new Date('2026-09-04T00:00:00Z'));

    expect(result.status).toBe('pass');
    expect(result.detectedVersions).toEqual(['9.0.0']);
    expect(result.evidence).toContainEqual(expect.objectContaining({
      file: 'Assets/Plugins/Android/mainTemplate.gradle',
      source: 'literal',
    }));
  });

  it('react-native-iap를 언급하는 깨진 package.json은 not_used가 아니라 unresolved다', async () => {
    const root = await fixture({
      'package.json': '{ "dependencies": { "react-native-iap": "^12.16.2", } ',
    });
    const result = await checkBillingCompliance(root, new Date('2026-09-04T00:00:00Z'));
    expect(result.status).toBe('unresolved');
    expect(result.evidence).toEqual([expect.objectContaining({ file: 'package.json', source: 'unresolved' })]);
  });

  it('react-native-iap를 언급하지 않는 깨진 package.json은 Billing 근거가 아니다', async () => {
    const root = await fixture({ 'package.json': '{ "dependencies": { "left-pad": "1.0.0", } ' });
    const result = await checkBillingCompliance(root, new Date('2026-09-04T00:00:00Z'));
    expect(result.status).toBe('not_used');
  });

  describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('읽지 못한 경로', () => {
    async function locked<T>(target: string, run: () => Promise<T>): Promise<T> {
      await fs.chmod(target, 0o000);
      try {
        return await run();
      } finally {
        await fs.chmod(target, 0o755);
      }
    }

    it('통과 판정이라도 읽지 못한 폴더가 있으면 unresolved로 낮추고 경로를 싣는다', async () => {
      const root = await fixture({
        'app/build.gradle': 'dependencies { implementation "com.android.billingclient:billing:9.0.0" }',
        'legacy/build.gradle': 'dependencies { implementation "com.android.billingclient:billing:6.0.0" }',
      });
      const result = await locked(path.join(root, 'legacy'), () => checkBillingCompliance(root, new Date('2026-09-04T00:00:00Z')));
      expect(result.status).toBe('unresolved');
      expect(result.unreadPaths).toEqual(['legacy']);
      expect(result.detectedVersions).toEqual(['9.0.0']);
      expect(result.summary).toContain('legacy');
    });

    it('근거가 없어도 읽지 못한 폴더가 있으면 not_used로 단정하지 않는다', async () => {
      const root = await fixture({ 'app/build.gradle': 'dependencies { }', 'secret/build.gradle': 'dependencies { }' });
      const result = await locked(path.join(root, 'secret'), () => checkBillingCompliance(root, new Date('2026-09-04T00:00:00Z')));
      expect(result.status).toBe('unresolved');
      expect(result.unreadPaths).toEqual(['secret']);
    });

    it('읽지 못한 Gradle 파일은 검사 전체를 죽이지 않고 미독 경로로 남긴다', async () => {
      const root = await fixture({
        'app/build.gradle': 'dependencies { implementation "com.android.billingclient:billing:6.0.0" }',
        'lib/build.gradle': 'dependencies { }',
      });
      const result = await locked(path.join(root, 'lib/build.gradle'), () => checkBillingCompliance(root, new Date('2026-09-04T00:00:00Z')));
      // 찾은 근거로 확정된 blocker 는 그대로 blocker 다
      expect(result.status).toBe('blocker');
      expect(result.unreadPaths).toEqual(['lib/build.gradle']);
    });
  });

  it('Billing 의존성이 없으면 not_used로 끝낸다', async () => {
    const root = await fixture({ 'app/build.gradle': 'dependencies { implementation "androidx.core:core:1.0.0" }' });
    const result = await checkBillingCompliance(root, new Date('2026-09-04T00:00:00Z'));
    expect(result.status).toBe('not_used');
  });

  it('사용하지 않는 version catalog 선언만으로 Billing 사용을 오탐하지 않는다', async () => {
    const root = await fixture({
      'gradle/libs.versions.toml': [
        '[versions]',
        'billing = "7.1.1"',
        '[libraries]',
        'play-billing = { group = "com.android.billingclient", name = "billing", version.ref = "billing" }',
      ].join('\n'),
      'app/build.gradle.kts': 'dependencies { implementation(libs.androidx.core) }',
    });
    const result = await checkBillingCompliance(root, new Date('2026-09-04T00:00:00Z'));
    expect(result.status).toBe('not_used');
  });

  it('중첩 빌드마다 가장 가까운 catalog를 사용한다', async () => {
    const root = await fixture({
      'gradle/libs.versions.toml': [
        '[versions]', 'billing = "8.0.0"', '[libraries]',
        'play-billing = { module = "com.android.billingclient:billing", version.ref = "billing" }',
      ].join('\n'),
      'app/build.gradle.kts': 'dependencies { implementation(libs.play.billing) }',
      'examples/gradle/libs.versions.toml': [
        '[versions]', 'billing = "7.1.1"', '[libraries]',
        'play-billing = { module = "com.android.billingclient:billing", version.ref = "billing" }',
      ].join('\n'),
      'examples/app/build.gradle.kts': 'dependencies { implementation(libs.play.billing) }',
    });
    const result = await checkBillingCompliance(root, new Date('2026-09-04T00:00:00Z'));
    expect(result.detectedVersions).toEqual(['7.1.1', '8.0.0']);
    expect(result.status).toBe('blocker');
  });

  it('오래된 여러 major에 각 버전의 실제 연장일을 안내한다', async () => {
    const root = await fixture({
      'app/build.gradle': [
        'implementation "com.android.billingclient:billing:6.2.1"',
        'implementation "com.android.billingclient:billing-ktx:7.1.1"',
      ].join('\n'),
    });
    const result = await checkBillingCompliance(root, new Date('2026-09-04T00:00:00Z'));
    expect(result.actions).toEqual(expect.arrayContaining([
      expect.stringContaining('Billing Library 6: standard deadline 2025-08-31; extension deadline 2025-11-01'),
      expect.stringContaining('Billing Library 7: standard deadline 2026-08-31; extension deadline 2026-11-01'),
    ]));
  });

  // Pre-pilot rehearsal: a Yarn-workspace React Native app (react-native-iap 12.16.2 locked, not installed, scanned
  // with --path) was reported as BILLING_UNRESOLVED although react-native-iap 12.15+ bundles Billing 7 by default.
  describe('react-native-iap → Play Billing (리허설 회귀)', () => {
    it.each([
      ['4.5.9', '2.0.3'], ['4.6.0', '3.0.0'], ['6.0.4', '3.0.3'], ['8.6.7', '4.0.0'], ['12.5.0', '5.0.0'],
      ['12.5.1', '5.1.0'], ['12.10.6', '5.2.1'], ['12.13.0', '6.0.1'], ['12.14.1', '6.1.0'], ['12.15.0', '7.0.0'],
      ['12.16.2', '7.0.0'], ['13.0.4', '7.0.0'], ['14.0.0', '8.0.0'], ['14.5.0', '8.0.0'], ['14.6.0', '8.1.0'],
      ['14.6.3', '8.2.1'], ['15.3.6', '8.3.0'], ['15.4.0', '9.1.0'], ['16.7.2', '9.1.0'],
    ])('검증된 표: react-native-iap %s → Billing %s', (version, billing) => {
      expect(reactNativeIapBundledBilling(version)?.version).toBe(billing);
    });

    it.each(['16.7.3', '17.0.0', '14.0.0-rc.1', '^12.16.2', '3.9.0'])('표 밖의 버전 %s는 추측하지 않는다', (version) => {
      expect(reactNativeIapBundledBilling(version)).toBeNull();
    });

    it('--path 앱의 상위 저장소 yarn.lock이 고정한 12.16.2를 Billing 7 블로커로 판정한다', async () => {
      const root = await fixture({
        '.git/HEAD': 'ref: refs/heads/main\n',
        'package.json': JSON.stringify({ private: true, workspaces: ['packages/*'] }),
        'yarn.lock': [
          '__metadata:', '  version: 8', '',
          '"react-native-iap@npm:^12.16.2":', '  version: 12.16.2', '  resolution: "react-native-iap@npm:12.16.2"', '',
        ].join('\n'),
        'packages/mobile/package.json': JSON.stringify({ dependencies: { 'react-native-iap': '^12.16.2' } }),
        'packages/mobile/android/app/build.gradle': 'apply plugin: "com.android.application"',
      });

      const result = await checkBillingCompliance(path.join(root, 'packages/mobile'), new Date('2026-10-01T00:00:00Z'));

      expect(result.status).toBe('blocker');
      expect(result.detectedVersions).toEqual(['7.0.0']);
      expect(result.evidence).toContainEqual(expect.objectContaining({
        file: 'package.json',
        source: 'transitive',
        wrapper: { name: 'react-native-iap', version: '12.16.2' },
        expression: expect.stringContaining('react-native-iap 12.16.2 from ../../yarn.lock'),
      }));
      expect(result.actions.join(' ')).toContain('upgrade it to 14.0.0 or later (Billing 8.0.0)');
    });

    it.each([
      ['package-lock.json', {
        'package-lock.json': JSON.stringify({
          lockfileVersion: 3,
          packages: { '': {}, 'node_modules/react-native-iap': { version: '15.4.1' } },
        }),
      }, 'pass', '9.1.0'],
      ['pnpm-lock.yaml', {
        'pnpm-lock.yaml': [
          "lockfileVersion: '9.0'", 'importers:', '  .:', '    dependencies:', '      react-native-iap:',
          '        specifier: ^12.4.0', '        version: 12.4.14(react-native@0.76.0)', '',
        ].join('\n'),
      }, 'blocker', '5.0.0'],
    ])('%s가 고정한 버전도 같은 표로 판정한다', async (_name, lock, status, version) => {
      const root = await fixture({
        'package.json': JSON.stringify({ dependencies: { 'react-native-iap': '^12.4.0' } }),
        ...lock,
      });

      const result = await checkBillingCompliance(root, new Date('2026-10-01T00:00:00Z'));

      expect(result.status).toBe(status);
      expect(result.detectedVersions).toEqual([version]);
    });

    it('표에 없는 새 버전은 unresolved로 남기되 무엇이 해석되지 않았는지 보여준다', async () => {
      const root = await fixture({
        'package.json': JSON.stringify({ dependencies: { 'react-native-iap': '^17.0.0' } }),
        'yarn.lock': '"react-native-iap@^17.0.0":\n  version "17.0.0"\n',
      });

      const result = await checkBillingCompliance(root, new Date('2026-10-01T00:00:00Z'));

      expect(result.status).toBe('unresolved');
      expect(result.summary).toContain('react-native-iap 17.0.0 from yarn.lock is not in the embedded');
    });

    it('앱의 ext.playBillingSdkVersion은 12.x 기본값을 대체한다', async () => {
      const root = await fixture({
        'package.json': JSON.stringify({ dependencies: { 'react-native-iap': '12.16.2' } }),
        'android/settings.gradle': 'include ":app"',
        'android/build.gradle': 'buildscript { ext { playBillingSdkVersion = "8.0.0" } }',
      });

      const result = await checkBillingCompliance(root, new Date('2026-10-01T00:00:00Z'));

      expect(result.status).toBe('warning');
      expect(result.evidence).toContainEqual(expect.objectContaining({
        file: 'android/build.gradle',
        version: '8.0.0',
        source: 'variable',
      }));
    });

    // Review regression: the override was taken from the first build.gradle anywhere, comments included.
    it.each([
      ['주석 처리된 override', {
        'android/settings.gradle': 'include ":app"',
        'android/build.gradle': 'buildscript { ext {\n  // playBillingSdkVersion = "8.0.0"\n  /* playBillingSdkVersion = "9.0.0" */\n} }',
      }],
      ['다른 앱의 루트 빌드 스크립트', {
        'other-app/android/settings.gradle': 'include ":app"',
        'other-app/android/build.gradle': 'buildscript { ext { playBillingSdkVersion = "8.0.0" } }',
      }],
      ['settings.gradle 옆이 아닌 모듈 스크립트', {
        'android/app/build.gradle': 'ext { playBillingSdkVersion = "8.0.0" }',
      }],
    ])('%s는 react-native-iap 기본값을 대체하지 않는다', async (_name, files) => {
      const root = await fixture({
        'package.json': JSON.stringify({ workspaces: ['mobile', 'other-app'] }),
        'mobile/package.json': JSON.stringify({ dependencies: { 'react-native-iap': '12.16.2' } }),
        ...Object.fromEntries(Object.entries(files).map(([file, text]) => [file.startsWith('other-app/') ? file : `mobile/${file}`, text])),
      });

      const result = await checkBillingCompliance(root, new Date('2026-10-01T00:00:00Z'));

      expect(result.status).toBe('blocker');
      expect(result.detectedVersions).toEqual(['7.0.0']);
    });

    it.each([
      ['pnpm v5 (importers 없음, inline 버전)', [
        'lockfileVersion: 5.4', '', 'specifiers:', '  react-native-iap: ^12.16.0', '', 'dependencies:',
        '  react-native-iap: 12.16.2_react-native@0.72.0', '', 'packages:', '', '  /react-native-iap/12.16.2_react-native@0.72.0:', '    dev: false', '',
      ]],
      ['pnpm v6 (importers 없음, 중첩 버전)', [
        "lockfileVersion: '6.0'", '', 'dependencies:', '  react-native-iap:', '    specifier: ^12.16.0',
        '    version: 12.16.2(react-native@0.72.0)', '', 'packages:', '',
      ]],
    ])('%s 단일 프로젝트 lockfile을 읽는다', async (_name, lines) => {
      const root = await fixture({
        'package.json': JSON.stringify({ dependencies: { 'react-native-iap': '^12.16.0' } }),
        'pnpm-lock.yaml': lines.join('\n'),
      });

      const result = await checkBillingCompliance(root, new Date('2026-10-01T00:00:00Z'));

      expect(result.status).toBe('blocker');
      expect(result.detectedVersions).toEqual(['7.0.0']);
    });

    // Review regression: an `npm:` alias installs a fork under the react-native-iap name; its version is the fork's.
    it.each([
      ['package-lock.json', 'npm:@example-fork/react-native-iap@^1.2.0', {
        'package-lock.json': JSON.stringify({
          lockfileVersion: 3,
          packages: { '': {}, 'node_modules/react-native-iap': { name: '@example-fork/react-native-iap', version: '12.15.0' } },
        }),
      }],
      ['yarn berry', 'npm:@example-fork/react-native-iap@^1.2.0', {
        'yarn.lock': '"react-native-iap@npm:@example-fork/react-native-iap@^1.2.0":\n  version: 12.15.0\n  resolution: "@example-fork/react-native-iap@npm:12.15.0"\n',
      }],
      ['pnpm', 'npm:@example-fork/react-native-iap@^1.2.0', {
        'pnpm-lock.yaml': "lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      react-native-iap:\n        specifier: npm:@example-fork/react-native-iap@^1.2.0\n        version: '@example-fork/react-native-iap@12.15.0'\n",
      }],
    ])('%s의 npm: alias는 upstream 표로 판정하지 않는다', async (_name, declared, lock) => {
      const root = await fixture({
        'package.json': JSON.stringify({ dependencies: { 'react-native-iap': declared } }),
        ...lock,
      });

      const result = await checkBillingCompliance(root, new Date('2026-10-01T00:00:00Z'));

      expect(result.status).toBe('unresolved');
      expect(result.summary).toContain('alias of @example-fork/react-native-iap');
    });

    // Round-2 review: a non-literal override fell back to the 7.0.0 default (a false blocker).
    it.each([
      ['Groovy 지역 변수 (rn8)', 'android/build.gradle', 'buildscript {\n  def billingVersion = "8.0.0"\n  ext {\n    playBillingSdkVersion = billingVersion\n  }\n}', 'warning'],
      ['Kotlin DSL extra[…] (rn7)', 'android/build.gradle.kts', 'extra["targetSdkVersion"] = 36\nextra["playBillingSdkVersion"] = "8.0.0"', 'warning'],
      ['Kotlin DSL extra.set(…)', 'android/build.gradle.kts', 'extra.set("playBillingSdkVersion", "9.0.0")', 'pass'],
      ['계산할 수 없는 식', 'android/build.gradle', 'ext {\n  playBillingSdkVersion = rootProject.findProperty("billing")\n}', 'unresolved'],
    ])('%s로 지정한 override는 기본값 7.0.0으로 판정하지 않는다', async (_name, file, text, status) => {
      const root = await fixture({
        'package.json': JSON.stringify({ dependencies: { 'react-native-iap': '12.16.2' } }),
        'android/settings.gradle': 'include ":app"',
        [file]: text,
      });

      const result = await checkBillingCompliance(root, new Date('2026-10-01T00:00:00Z'));

      expect(result.status).toBe(status);
      expect(result.detectedVersions).not.toContain('7.0.0');
      if (status === 'unresolved') expect(result.summary).toContain('playBillingSdkVersion = rootProject.findProperty("billing")');
    });

    // Round-3 review: which playBillingSdkVersion assignments reach rootProject.ext.
    it.each([
      ['subprojects와 buildscript에 같은 이름의 지역 변수 (n6a)', 'android/build.gradle', 'subprojects { def billingVersion = "8.0.0" }\nbuildscript {\n  def billingVersion = "7.0.0"\n  ext { playBillingSdkVersion = billingVersion }\n}', 'blocker'],
      ['같은 이름의 Groovy 지역 변수일 뿐 (n6b)', 'android/build.gradle', 'buildscript {\n  def playBillingSdkVersion = "8.0.0"\n  ext { targetSdkVersion = 36 }\n}', 'blocker'],
      ['같은 이름의 Kotlin 지역 변수일 뿐 (n6c)', 'android/build.gradle.kts', 'val playBillingSdkVersion = "8.0.0"\nextra["targetSdkVersion"] = 36', 'blocker'],
      ['subprojects { ext { … } } (n6d)', 'android/build.gradle', 'subprojects { ext { playBillingSdkVersion = "8.0.0" } }', 'blocker'],
      ['같은 스코프에서 두 번 정의된 지역 변수', 'android/build.gradle', 'buildscript {\n  def v = "8.0.0"\n  if (System.getenv("CI")) { def v = "7.0.0" }\n  ext { playBillingSdkVersion = v }\n}', 'unresolved'],
    ])('%s', async (_name, file, text, status) => {
      const root = await fixture({
        'package.json': JSON.stringify({ dependencies: { 'react-native-iap': '12.16.2' } }),
        'android/settings.gradle': 'include ":app"',
        [file]: text,
      });

      const result = await checkBillingCompliance(root, new Date('2026-10-01T00:00:00Z'));

      expect(result.status).toBe(status);
      if (status === 'blocker') expect(result.detectedVersions).toEqual(['7.0.0']);
    });

    // Round-4 review: braces inside strings must not decide where `subprojects { … }` ends.
    it.each([
      ['subprojects 안의 println("{")가 루트 ext override를 삼키지 않는다 (b2)', 'subprojects { afterEvaluate { println("configuring {") } }\nbuildscript { ext { targetSdkVersion = 36; playBillingSdkVersion = "8.0.0" } }', 'warning'],
      ['println("}")가 subprojects를 일찍 닫아 그 안의 ext를 루트 override로 만들지 않는다 (b3)', 'subprojects { afterEvaluate { println("}") ; ext.playBillingSdkVersion = "8.0.0" } }\nbuildscript { ext { targetSdkVersion = 36 } }', 'blocker'],
    ])('%s', async (_name, text, status) => {
      const root = await fixture({
        'package.json': JSON.stringify({ dependencies: { 'react-native-iap': '12.16.2' } }),
        'android/settings.gradle': 'include ":app"',
        'android/build.gradle': text,
      });

      expect((await checkBillingCompliance(root, new Date('2026-10-01T00:00:00Z'))).status).toBe(status);
    });

    it('pnpm v9 alias의 `version: react-native-iap@x`에서 버전을 읽는다 (n9c)', async () => {
      const root = await fixture({
        'package.json': JSON.stringify({ dependencies: { iap: 'npm:react-native-iap@12.16.2' } }),
        'pnpm-lock.yaml': "lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      iap:\n        specifier: npm:react-native-iap@12.16.2\n        version: react-native-iap@12.16.2\npackages:\n  react-native-iap@12.16.2:\n    resolution: {integrity: sha512-x}\n",
      });

      const result = await checkBillingCompliance(root, new Date('2026-10-01T00:00:00Z'));

      expect(result.status).toBe('blocker');
      expect(result.evidence).toContainEqual(expect.objectContaining({ expression: expect.stringContaining('react-native-iap 12.16.2 from pnpm-lock.yaml') }));
    });

    it('다른 이름으로 설치한 fork는 Billing 미사용이 아니라 unresolved다 (n9d)', async () => {
      const root = await fixture({
        'package.json': JSON.stringify({ dependencies: { iap: 'npm:@example-fork/react-native-iap@12.16.2' } }),
      });

      const result = await checkBillingCompliance(root, new Date('2026-10-01T00:00:00Z'));

      expect(result.status).toBe('unresolved');
    });

    it('다른 이름으로 설치한 react-native-iap(npm: alias)도 Billing 근거로 쓴다', async () => {
      const root = await fixture({
        'package.json': JSON.stringify({ dependencies: { iap: 'npm:react-native-iap@^12.16.0' } }),
        'yarn.lock': '"iap@npm:react-native-iap@^12.16.0":\n  version: 12.16.2\n  resolution: "react-native-iap@npm:12.16.2"\n',
      });

      const result = await checkBillingCompliance(root, new Date('2026-10-01T00:00:00Z'));

      expect(result.status).toBe('blocker');
      expect(result.detectedVersions).toEqual(['7.0.0']);
    });

    it('설치된 12.x는 패키지의 gradle.properties 기본값을 읽는다 (이전에는 unresolved)', async () => {
      const root = await fixture({
        'package.json': JSON.stringify({ dependencies: { 'react-native-iap': '^12.16.2' } }),
        'node_modules/react-native-iap/package.json': JSON.stringify({ version: '12.16.2' }),
        'node_modules/react-native-iap/android/build.gradle':
          'def playBillingSdkVersion = getExtOrDefault("playBillingSdkVersion")\n'
          + 'dependencies { implementation "com.android.billingclient:billing-ktx:$playBillingSdkVersion" }',
        'node_modules/react-native-iap/android/gradle.properties': 'RNIap_playBillingSdkVersion=7.0.0\n',
      });

      const result = await checkBillingCompliance(root, new Date('2026-10-01T00:00:00Z'));

      expect(result.status).toBe('blocker');
      expect(result.evidence).toContainEqual(expect.objectContaining({
        module: 'com.android.billingclient:billing-ktx',
        version: '7.0.0',
        expression: 'react-native-iap 12.16.2 default RNIap_playBillingSdkVersion',
      }));
    });
  });

  it('존재하지 않는 경로를 Billing 미사용으로 위장하지 않는다', async () => {
    await expect(checkBillingCompliance(path.join(os.tmpdir(), 'definitely-missing-mimi-project')))
      .rejects.toThrow(/does not exist/);
  });
});
