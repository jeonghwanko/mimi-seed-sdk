import fs from 'node:fs/promises';
import path from 'node:path';
import { lockedPackageVersion, lockfileDirectories } from '../lockfile.js';
import { displayPath, isWithin } from '../project-path.js';
import { collectIapOverrides, installedAndroidBilling } from './iap-android.js';
import { reactNativeIapBundledBilling } from './iap-versions.js';
import { resolveOpenIap } from './openiap.js';
import type { BillingEvidence, BillingTransitiveResolver, ReactNativeIapBillingOverride } from './types.js';

async function nearestNodePackage(packageDir: string, root: string, dependencyName = 'react-native-iap'): Promise<string | null> {
  // Workspaces hoist node_modules toward the root — past the scan root when --path points into a monorepo.
  for (const directory of await lockfileDirectories(packageDir, root)) {
    const candidate = path.join(directory, 'node_modules', dependencyName);
    try {
      if ((await fs.stat(candidate)).isDirectory()) return candidate;
    } catch {
      // Keep walking toward the repository root.
    }
  }
  return null;
}

async function reactNativeIapEvidence(
  root: string,
  manifestFile: string,
  manifestText: string,
  resolveTransitive: BillingTransitiveResolver | undefined,
  overrides: ReactNativeIapBillingOverride[],
): Promise<BillingEvidence | null> {
  let manifest: Record<string, unknown>;
  try {
    manifest = JSON.parse(manifestText) as Record<string, unknown>;
  } catch {
    // 깨진 package.json 이 react-native-iap 를 언급하면 판정 불가(unresolved) — not_used 로 위장하지 않는다.
    // 언급조차 없으면 이 파일은 Billing 근거가 아니다.
    if (!manifestText.includes('react-native-iap')) return null;
    return {
      file: displayPath(root, manifestFile),
      module: 'com.android.billingclient:billing',
      expression: 'package.json mentions react-native-iap but is not valid JSON; transitive Billing version is unresolved',
      source: 'unresolved',
    };
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return null;
  const dependencyGroups = ['dependencies', 'devDependencies', 'optionalDependencies']
    .map((key) => manifest[key])
    .filter((value): value is Record<string, unknown> => Boolean(value) && typeof value === 'object');
  // `"react-native-iap": "…"`, or react-native-iap installed under another name (`"iap": "npm:react-native-iap@^12"`).
  const entries = dependencyGroups.flatMap((group) => Object.entries(group))
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string');
  const entry = entries.find(([name]) => name === 'react-native-iap')
    ?? entries.find(([, spec]) => /^npm:react-native-iap@/.test(spec))
    // A fork installed under another name (`"iap": "npm:@acme/react-native-iap@…"`): reported as unresolved below.
    ?? entries.find(([, spec]) => /^npm:(?:@[^/@]+\/)?react-native-iap(?:-[\w.-]+)?@/.test(spec));
  if (!entry) return null;
  const [dependencyName, declaredVersion] = entry;
  // The version range react-native-iap itself is declared with, and whether the name points at a fork.
  const declaredRange = declaredVersion.replace(/^npm:react-native-iap@/, '');
  const forkTarget = declaredVersion.match(/^npm:((?:@[^/@]+\/)?[^@]+)/)?.[1];
  const declaredFork = forkTarget !== undefined && forkTarget !== 'react-native-iap';

  const relativeManifest = displayPath(root, manifestFile);
  // This app's own root build script (inside the package that declares react-native-iap).
  const override = overrides
    .filter((candidate) => isWithin(path.dirname(manifestFile), path.join(root, candidate.file)))
    .sort((left, right) => left.file.length - right.file.length)[0];
  const unresolved = (expression: string, wrapperVersion = declaredVersion): BillingEvidence => ({
    file: relativeManifest,
    module: 'com.android.billingclient:billing',
    expression,
    source: 'unresolved',
    wrapper: { name: 'react-native-iap', version: wrapperVersion },
  });
  // The verified react-native-iap -> Billing table (see REACT_NATIVE_IAP_BILLING).
  const fromTable = (version: string, origin: string): BillingEvidence | null => {
    const row = reactNativeIapBundledBilling(version);
    if (!row) return null;
    const wrapper = { name: 'react-native-iap', version };
    if (row.overridable && override && !override.version) {
      return {
        file: override.file,
        module: row.module,
        expression: `react-native-iap ${version} from ${origin}, with ${override.expression} replacing its default ${row.version}; Release Doctor cannot evaluate that expression`,
        source: 'unresolved',
        wrapper,
      };
    }
    if (row.overridable && override) {
      return {
        file: override.file,
        module: row.module,
        version: override.version,
        expression: `react-native-iap ${version} from ${origin}, with ext.playBillingSdkVersion = ${override.version} replacing its default ${row.version}`,
        source: 'variable',
        wrapper,
      };
    }
    return {
      file: relativeManifest,
      module: row.module,
      version: row.version,
      expression: `react-native-iap ${version} from ${origin} bundles ${row.module}:${row.version}${row.overridable ? ' by default' : ''}`,
      source: 'transitive',
      wrapper,
    };
  };

  const packageDir = path.dirname(manifestFile);
  const installedDir = await nearestNodePackage(packageDir, root, dependencyName);
  if (!installedDir) {
    // Not installed (a fresh clone, or CI before `install`): the lockfile still says which release ships.
    for (const directory of await lockfileDirectories(packageDir, root)) {
      const locked = await lockedPackageVersion(dependencyName, packageDir, directory, declaredVersion);
      if (!locked) continue;
      const origin = displayPath(root, path.join(directory, locked.lockfile));
      if (locked.aliasOf && locked.aliasOf !== 'react-native-iap') {
        // `"react-native-iap": "npm:@fork/…"`: the version is the fork's, so the upstream table does not apply.
        return unresolved(
          `react-native-iap is an alias of ${locked.aliasOf}${locked.version ? ` ${locked.version}` : ''} (${origin}); the react-native-iap -> Play Billing table does not apply to a fork, so install dependencies so its Gradle file can be read`,
          locked.version || declaredVersion,
        );
      }
      return fromTable(locked.version, origin) ?? unresolved(
        `react-native-iap ${locked.version} from ${origin} is not in the embedded react-native-iap -> Play Billing table; install dependencies so its Gradle file can be read`,
        locked.version,
      );
    }
    if (declaredFork) {
      return unresolved(`react-native-iap is declared as an alias (${declaredVersion}) and is neither installed nor pinned in a lockfile; transitive Billing version is unresolved`);
    }
    return fromTable(declaredRange, 'declared') ?? unresolved(
      `react-native-iap ${declaredVersion} is declared but neither installed nor pinned in a lockfile; transitive Billing version is unresolved`,
    );
  }

  let installedVersion = declaredVersion;
  // An `npm:` alias installs a fork under this name; its Gradle files are read as usual, but the upstream
  // react-native-iap table must not be applied to the fork's version.
  let aliased = declaredFork;
  try {
    const installedManifest = JSON.parse(await fs.readFile(path.join(installedDir, 'package.json'), 'utf8')) as {
      version?: unknown;
      name?: unknown;
    };
    if (typeof installedManifest.version === 'string') installedVersion = installedManifest.version;
    if (typeof installedManifest.name === 'string') aliased = installedManifest.name !== 'react-native-iap';
  } catch {
    // The declaration still provides useful evidence when package metadata is unavailable.
  }
  const fromInstalledTable = (): BillingEvidence | null => (aliased ? null : fromTable(installedVersion, 'installed'));
  const direct = await installedAndroidBilling(installedDir, installedVersion, relativeManifest, override);
  if (direct) return direct;

  let openIapVersion: string | undefined;
  try {
    const versions = JSON.parse(await fs.readFile(path.join(installedDir, 'openiap-versions.json'), 'utf8')) as {
      google?: unknown;
    };
    if (typeof versions.google === 'string') openIapVersion = versions.google;
  } catch {
    // Older releases may not use OpenIAP; fall through to the verified table, then to an unresolved, safe result.
  }
  if (!openIapVersion || !/^[0-9A-Za-z][0-9A-Za-z._-]*$/.test(openIapVersion)) {
    return fromInstalledTable()
      ?? unresolved(`react-native-iap ${installedVersion} detected; transitive Billing version is unresolved`, installedVersion);
  }

  const coordinate = `io.github.hyochan.openiap:openiap-google:${openIapVersion}`;
  const resolved = await resolveOpenIap(openIapVersion, resolveTransitive);
  if (resolved) {
    return {
      file: relativeManifest,
      module: resolved.module,
      version: resolved.version,
      expression: `react-native-iap ${installedVersion} -> ${coordinate}${resolved.suffix}`,
      source: 'transitive',
      wrapper: { name: 'react-native-iap', version: installedVersion },
    };
  }
  if (!resolveTransitive) {
    return fromInstalledTable() ?? unresolved(
      `react-native-iap ${installedVersion} -> ${coordinate}; transitive lookup unavailable in repository-only mode`,
      installedVersion,
    );
  }
  return unresolved(`react-native-iap ${installedVersion} -> ${coordinate}; Maven Billing version lookup failed`, installedVersion);
}

export async function collectIapEvidence(
  root: string,
  texts: ReadonlyMap<string, string>,
  resolveTransitive?: BillingTransitiveResolver,
): Promise<BillingEvidence[]> {
  const iapOverrides = await collectIapOverrides(root, texts);
  const evidence: BillingEvidence[] = [];
  for (const [file, text] of texts) {
    if (path.basename(file) !== 'package.json') continue;
    const transitive = await reactNativeIapEvidence(
      root,
      file,
      text,
      resolveTransitive,
      iapOverrides,
    );
    if (transitive && !evidence.some((row) => row.expression === transitive.expression)) evidence.push(transitive);
  }
  return evidence;
}
