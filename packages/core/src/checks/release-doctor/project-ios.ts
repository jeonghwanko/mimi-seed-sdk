// Read shipping iOS bundle identifiers from Xcode build settings and property lists.
import path from 'node:path';
import { readText } from '../lockfile.js';
import type { ProjectFile } from './types.js';
import { preferShipped } from './util.js';

const IOS_TEST_BUNDLE_ID = /(?:^|\.)(?:Tests?|UITests?|RunnerTests)$/i;

// `…WikipediaUITests`, `…RunnerTests`: plural and case-sensitive, so `….SpeedTest` and `….contests` are kept.
const IOS_TEST_BUNDLE_SUFFIX = /Tests$/;

const IOS_BUNDLE_ID = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;

const RELEASE_CONFIGURATION = /release|app\s*store|prod/i;

// Build configurations that are never archived for the App Store (Debug, Flutter's Profile, test configurations).
// `TestFlight` / `Beta-TestFlight` configurations ship, so `test` counts only when it is not `TestFlight`.
const DEVELOPMENT_CONFIGURATION = /debug|profile|test(?!flight)/i;

// Xcode product types that ship under their own bundle ID in an App Store record: apps, App Clips, watch apps, and
// app/ExtensionKit/watch extensions.
const APP_PRODUCT_TYPE = /\.(?:application|app-extension|watchkit2-extension|extensionkit-extension|tv-app-extension)(?:\.[\w-]+)*$/;

interface BuildSettingValue {
  value: string;
  file: string;
}

/**
 * Build-setting variables from `.xcconfig` files and XcodeGen specs (`project.yml` and the files it `include:`s), so
 * `PRODUCT_BUNDLE_IDENTIFIER = $(BASE_BUNDLE_IDENTIFIER)` can be resolved. Conditional assignments
 * (`KEY[config=Debug]`) are ignored except for Release.
 */
async function buildSettingVariables(files: ProjectFile[]): Promise<Map<string, BuildSettingValue[]>> {
  const result = new Map<string, BuildSettingValue[]>();
  const add = (key: string, value: string, file: string) => {
    const rows = result.get(key) ?? [];
    if (!rows.some((row) => row.value === value)) rows.push({ value, file });
    result.set(key, rows);
  };
  for (const file of files.filter((candidate) => candidate.relative.endsWith('.xcconfig'))) {
    for (const rawLine of file.text.split(/\r?\n/)) {
      const line = rawLine.replace(/\s*\/\/.*$/, '');
      const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)((?:\[[^\]]*\])*)\s*=\s*(.*?)\s*;?\s*$/);
      if (!match || (match[2] && !/config=Release/i.test(match[2]))) continue;
      add(match[1], match[3].replace(/^"(.*)"$/, '$1'), file.relative);
    }
  }
  const specs: ProjectFile[] = [];
  for (const spec of files.filter((candidate) => /(?:^|\/)project\.yml$/.test(candidate.relative))) {
    specs.push(spec);
    for (const include of spec.text.matchAll(/^\s*-\s*(?:path:\s*)?["']?([^"'\s#]+\.ya?ml)["']?\s*$/gm)) {
      const absolute = path.resolve(path.dirname(spec.absolute), include[1]);
      const text = await readText(absolute);
      if (text !== undefined) {
        specs.push({ absolute, relative: path.posix.join(path.posix.dirname(spec.relative), include[1]), text });
      }
    }
  }
  for (const spec of specs) {
    for (const match of spec.text.matchAll(/^\s*([A-Z][A-Z0-9_]*)\s*:\s*(.+?)\s*$/gm)) {
      const value = match[2].replace(/\s+#.*$/, '').replace(/^(["'])(.*)\1$/, '$2');
      if (value && !/^[[{|>&*]/.test(value)) add(match[1], value, spec.relative);
    }
  }
  return result;
}

/** Substitutes `$(VAR)` / `${VAR}`; undefined when any variable is unknown, ambiguous, or uses a modifier. */
function resolveBuildSetting(
  expression: string,
  local: Map<string, string>,
  variables: Map<string, BuildSettingValue[]>,
  depth = 0,
): string | undefined {
  if (depth > 8) return undefined;
  let failed = false;
  const resolved = expression.replace(/\$(?:\(([^)]+)\)|\{([^}]+)\})/g, (_whole, paren?: string, brace?: string) => {
    const name = (paren ?? brace)!;
    if (name === 'inherited') return '';
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      failed = true; // `$(PRODUCT_NAME:rfc1034identifier)` and friends
      return '';
    }
    const own = local.get(name);
    let candidates = own !== undefined ? [own] : (variables.get(name) ?? []).map((row) => row.value);
    if (candidates.length > 1) {
      const release = (variables.get(name) ?? []).filter((row) => RELEASE_CONFIGURATION.test(path.posix.basename(row.file)));
      candidates = release.length === 1 ? [release[0].value] : candidates;
    }
    if (candidates.length !== 1) {
      failed = true;
      return '';
    }
    const value = candidates[0].includes('$') ? resolveBuildSetting(candidates[0], local, variables, depth + 1) : candidates[0];
    if (value === undefined) failed = true;
    return value ?? '';
  });
  return failed ? undefined : resolved;
}

interface PbxBundleIds {
  ids: string[];
  /** PRODUCT_BUNDLE_IDENTIFIER expressions that could not be resolved. */
  unresolved: string[];
}

/**
 * Bundle IDs a project ships: identifiers set only in Debug / Profile / Test configurations (`.debug`, a dev bundle
 * ID) and those of framework, library, and test-bundle targets are left out.
 */
function pbxBundleIds(file: ProjectFile, variables: Map<string, BuildSettingValue[]>): PbxBundleIds {
  // Configurations of targets that are not shipped as their own bundle ID (frameworks, libraries, test bundles,
  // resource bundles) say nothing about the App Store record.
  const nonAppConfigurations = new Set<string>();
  for (const target of file.text.matchAll(/\bisa = PBXNativeTarget;([\s\S]*?)\n\s*\};/g)) {
    const productType = target[1].match(/\bproductType = "?([^";]+)"?;/)?.[1];
    const list = target[1].match(/\bbuildConfigurationList = ([0-9A-Za-z]+)/)?.[1];
    if (!productType || !list || APP_PRODUCT_TYPE.test(productType)) continue;
    const configurations = new RegExp(`\\b${list}\\b[^=\\n]*=\\s*\\{\\s*isa = XCConfigurationList;\\s*buildConfigurations = \\(([^)]*)\\)`)
      .exec(file.text)?.[1] ?? '';
    for (const id of configurations.matchAll(/\b([0-9A-Za-z]{16,})\b/g)) nonAppConfigurations.add(id[1]);
  }
  const blocks = [...file.text.matchAll(
    /\b([0-9A-Za-z]{16,})\b[^=\n]*=\s*\{\s*isa = XCBuildConfiguration;[\s\S]*?buildSettings = \{([\s\S]*?)\n\s*\};\s*name = "?([^";]+)"?;/g,
  )].map((match) => ({ id: match[1], settings: match[2], name: match[3] }));
  const withId = blocks.filter((block) => /\bPRODUCT_BUNDLE_IDENTIFIER\s*=/.test(block.settings)
    && !nonAppConfigurations.has(block.id));
  const shipping = withId.filter((block) => !DEVELOPMENT_CONFIGURATION.test(block.name));
  const scopes = withId.length === 0 ? [file.text] : (shipping.length > 0 ? shipping : withId).map((block) => block.settings);
  const result: PbxBundleIds = { ids: [], unresolved: [] };
  for (const settings of scopes) {
    const local = new Map([...settings.matchAll(/^\s*([A-Z][A-Z0-9_]*)\s*=\s*"?([^";\n]*)"?;/gm)]
      .filter((match) => match[1] !== 'PRODUCT_BUNDLE_IDENTIFIER')
      .map((match) => [match[1], match[2]] as [string, string]));
    for (const match of settings.matchAll(/PRODUCT_BUNDLE_IDENTIFIER\s*=\s*([^;]+);/g)) {
      const raw = match[1].trim().replace(/^["']|["']$/g, '');
      if (!raw) continue;
      const value = raw.includes('$') ? resolveBuildSetting(raw, local, variables) : raw;
      if (value === undefined) {
        // Test targets are not release identifiers even when they are unresolved.
        if (!IOS_TEST_BUNDLE_ID.test(raw) && !IOS_TEST_BUNDLE_SUFFIX.test(raw)) result.unresolved.push(raw);
        continue;
      }
      if (IOS_BUNDLE_ID.test(value) && !IOS_TEST_BUNDLE_ID.test(value) && !IOS_TEST_BUNDLE_SUFFIX.test(value)) {
        result.ids.push(value);
      }
    }
  }
  return result;
}

/**
 * True when every ID is the main app's or `<main>.<suffix>` (its extensions, widgets, and watch app). A nested ID
 * that has extensions of its own (`<main>.beta` next to `<main>.beta.Widgets`) is a separate app record, unless it is
 * a watch app (`<main>.watchkitapp.watchkitextension`).
 */
export function isOneAppWithExtensions(ids: string[]): boolean {
  return ids.some((main) => ids.every((id) => id === main || id.startsWith(`${main}.`))
    && !ids.some((parent) => parent !== main && !/watch/i.test(parent.slice(parent.lastIndexOf('.') + 1))
      && ids.some((child) => child.startsWith(`${parent}.`))));
}

export async function detectIosProject(files: ProjectFile[]) {
  const pbxFiles = files.filter((file) => file.relative.endsWith('project.pbxproj'));
  const plistFiles = files.filter((file) => file.relative.endsWith('Info.plist'));
  const iosPbxFiles = pbxFiles.filter((file) =>
    /(?:^|\/)ios\//.test(file.relative)
    || /\b(?:SDKROOT\s*=\s*iphoneos|IPHONEOS_DEPLOYMENT_TARGET|TARGETED_DEVICE_FAMILY)\b/.test(file.text));
  const iosPlistFiles = plistFiles.filter((file) =>
    /(?:^|\/)ios\//.test(file.relative) || iosPbxFiles.length > 0);
  const iosBundleIds: string[] = [];
  const iosBundleIdExpressions: Array<{ file: string; expression: string }> = [];
  const variables = await buildSettingVariables(files);
  const shippedPbx = preferShipped(iosPbxFiles)
    .map((file) => ({ file, depth: file.relative.split('/').length, ...pbxBundleIds(file, variables) }))
    .filter((project) => project.ids.length > 0 || project.unresolved.length > 0);
  // When the outermost Xcode project only has unresolvable identifiers, a deeper project's literal ID (a component
  // package's sample app) is not the app's ID: report the unresolved expression instead of borrowing it.
  const primaryDepth = Math.min(...shippedPbx.map((project) => project.depth));
  const primary = shippedPbx.filter((project) => project.depth === primaryDepth);
  const primaryUnresolved = primary.length > 0 && primary.every((project) => project.ids.length === 0);
  for (const project of primaryUnresolved ? primary : shippedPbx) {
    iosBundleIds.push(...project.ids);
    for (const expression of project.unresolved) iosBundleIdExpressions.push({ file: project.file.relative, expression });
  }
  if (!primaryUnresolved) {
    for (const file of preferShipped(iosPlistFiles)) {
      const match = file.text.match(/<key>CFBundleIdentifier<\/key>\s*<string>([^<]+)<\/string>/);
      if (match?.[1] && !match[1].includes('$')) iosBundleIds.push(match[1]);
    }
  }
  return {
    detected: iosPbxFiles.length > 0 || iosPlistFiles.some((file) => /(?:^|\/)ios\//.test(file.relative)),
    hasAppOutsideDemo: iosPbxFiles.some((file) => !file.demo),
    iosBundleIds,
    iosBundleIdExpressions,
  };
}
