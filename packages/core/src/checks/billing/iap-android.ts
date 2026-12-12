import fs from 'node:fs/promises';
import path from 'node:path';
import { blankComments, removeBlocks, stripGradleComments } from '../gradle-text.js';
import { displayPath } from '../project-path.js';
import { LITERAL_DEPENDENCY, VARIABLE_DEPENDENCY } from './gradle.js';
import type { BillingEvidence, ReactNativeIapBillingOverride } from './types.js';

const LITERAL_VERSION = /^["']([0-9]+(?:\.[0-9A-Za-z_-]+){0,3})["']$/;

/**
 * `playBillingSdkVersion` set in a root build script, in Groovy (`ext { x = … }`, `ext.x = …`) or Kotlin DSL
 * (`extra["x"] = …`, `extra.set("x", …)`). A same-file `def/val/var name = "x.y.z"` is followed once.
 */
export function playBillingSdkOverride(text: string): Omit<ReactNativeIapBillingOverride, 'file'> | undefined {
  // `subprojects { … }` sets extras on the subprojects, not on rootProject, so it never reaches react-native-iap.
  // Braces are matched on lexed text, so `println("{")` inside the block cannot swallow the root `ext { … }`.
  const code = removeBlocks(stripGradleComments(text), /\bsubprojects\s*\{/);
  const forms = [
    // Not a local variable that happens to share the name (`def playBillingSdkVersion = …`).
    /(?<!\b(?:def|val|var)\s+)\bplayBillingSdkVersion\s*=(?!=)\s*([^\n;}]+)/,
    /\bextra\s*\[\s*["']playBillingSdkVersion["']\s*\]\s*=(?!=)\s*([^\n;}]+)/,
    /\b(?:extra|ext)\.set\(\s*["']playBillingSdkVersion["']\s*,\s*([^\n;)]+)/,
  ];
  for (const form of forms) {
    const match = form.exec(code);
    if (!match) continue;
    const value = match[1].trim();
    const literal = value.match(LITERAL_VERSION)?.[1];
    if (literal) return { version: literal };
    const identifier = value.match(/^([A-Za-z_]\w*)$/)?.[1];
    // Follow a local only when it is defined exactly once in the file (several scopes could define it differently).
    const definitions = identifier
      ? code.match(new RegExp(`\\b(?:def|val|var)\\s+${identifier}\\b`, 'g'))?.length ?? 0
      : 0;
    if (identifier && definitions === 1) {
      const local = new RegExp(`\\b(?:def|val|var)\\s+${identifier}\\s*(?::\\s*String\\s*)?=\\s*(["'][^"'\\n]*["'])`).exec(code)?.[1];
      const resolved = local?.match(LITERAL_VERSION)?.[1];
      if (resolved) return { version: resolved };
    }
    return { expression: `playBillingSdkVersion = ${value}` };
  }
  return undefined;
}

export async function collectIapOverrides(root: string, texts: ReadonlyMap<string, string>): Promise<ReactNativeIapBillingOverride[]> {
  // react-native-iap 12.5.1–13.x read `rootProject.ext.playBillingSdkVersion` before their own default, so only a
  // Gradle root build script (one next to settings.gradle) counts, and commented-out lines do not.
  // (`RNIap_playBillingSdkVersion` in the app's root gradle.properties does not reach the library: Gradle lets the
  // library project's own android/gradle.properties override the root project's values.)
  const iapOverrides: ReactNativeIapBillingOverride[] = [];
  for (const [file, text] of texts) {
    if (!/build\.gradle(?:\.kts)?$/.test(file)) continue;
    const dir = path.dirname(file);
    const isRootScript = (await Promise.all(['settings.gradle', 'settings.gradle.kts']
      .map((name) => fs.stat(path.join(dir, name)).then(() => true, () => false)))).some(Boolean);
    if (!isRootScript) continue;
    const override = playBillingSdkOverride(text);
    if (override) iapOverrides.push({ file: displayPath(root, file), ...override });
  }
  return iapOverrides;
}

/** Prefer the installed wrapper's Android sources over its version table. */
export async function installedAndroidBilling(
  installedDir: string,
  installedVersion: string,
  relativeManifest: string,
  override: ReactNativeIapBillingOverride | undefined,
): Promise<BillingEvidence | null> {
  const installedWrapper = { name: 'react-native-iap', version: installedVersion };

  const directCandidates = [
    path.join(installedDir, 'android', 'build.gradle'),
    path.join(installedDir, 'android', 'build.gradle.kts'),
  ];
  for (const candidate of directCandidates) {
    let text: string;
    try {
      text = blankComments(await fs.readFile(candidate, 'utf8'));
    } catch {
      continue; // Newer react-native-iap versions delegate Billing to the OpenIAP Maven artifact.
    }
    const direct = [...text.matchAll(LITERAL_DEPENDENCY)][0];
    if (direct) {
      return {
        file: relativeManifest,
        module: direct[0].slice(0, direct[0].lastIndexOf(':')),
        version: direct[1],
        expression: `react-native-iap ${installedVersion} native dependency`,
        source: 'transitive',
        wrapper: installedWrapper,
      };
    }
    // 12.5.1–13.x: `billing-ktx:$playBillingSdkVersion`, defaulting to the package's own gradle.properties.
    const variable = [...text.matchAll(VARIABLE_DEPENDENCY)][0];
    if (variable?.[1] === 'playBillingSdkVersion') {
      const module = variable[0].slice(0, variable[0].lastIndexOf(':'));
      if (override && !override.version) {
        return {
          file: override.file,
          module,
          expression: `react-native-iap ${installedVersion} with ${override.expression}; Release Doctor cannot evaluate that expression`,
          source: 'unresolved',
          wrapper: installedWrapper,
        };
      }
      if (override) {
        return {
          file: override.file,
          module,
          version: override.version,
          expression: `react-native-iap ${installedVersion} with ext.playBillingSdkVersion = ${override.version}`,
          source: 'variable',
          wrapper: installedWrapper,
        };
      }
      try {
        const properties = await fs.readFile(path.join(installedDir, 'android', 'gradle.properties'), 'utf8');
        const version = properties.match(/^\s*RNIap_playBillingSdkVersion\s*=\s*([0-9]+(?:\.[0-9A-Za-z_-]+){0,3})\s*$/m)?.[1];
        if (version) {
          return {
            file: relativeManifest,
            module,
            version,
            expression: `react-native-iap ${installedVersion} default RNIap_playBillingSdkVersion`,
            source: 'transitive',
            wrapper: installedWrapper,
          };
        }
      } catch {
        // Fall back to the verified table below.
      }
    }
  }
  return null;
}
