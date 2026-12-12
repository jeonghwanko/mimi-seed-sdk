// Identify shipped Android modules and their application IDs, Gradle scripts and manifests.
import path from 'node:path';
import { removeBlocks, stripGradleComments } from '../gradle-text.js';
import { catalogResolver, catalogValue, type CatalogVersions } from './gradle-catalogs.js';
import { appliesAndroidAppPlugin, isGradlePluginBuild } from './gradle-plugins.js';
import { gradleProperties, type PropertyScope } from './gradle-properties.js';
import type { ProjectFile } from './types.js';
import { moduleDir, preferShipped, unique } from './util.js';

/** Shape of an Android package name / applicationId (two or more Java-identifier segments). */
const ANDROID_APPLICATION_ID = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/;

// `applicationId` as a DSL assignment: not inside a string ("$applicationId", "applicationId", ...) or a template,
// not a local Kotlin/Groovy variable that happens to be named so (`val applicationId = …`), and not an extra
// property (`ext.applicationId`, `project.ext.applicationId`; `ext { … }` blocks are removed before matching).
const APPLICATION_ID_ASSIGNMENT = String.raw`(?<![\w$"'{])(?<!\b(?:val|var|def|const)\s+)(?<!\b(?:ext|extra)\.)applicationId(?:\s*=\s*|[ \t]+)`;

const APPLICATION_ID_LITERAL = new RegExp(`${APPLICATION_ID_ASSIGNMENT}["']([^"'\\n]+)["']`, 'g');

const APPLICATION_ID_CATALOG = new RegExp(`${APPLICATION_ID_ASSIGNMENT}([A-Za-z_]\\w*)\\.versions\\.([A-Za-z0-9_.-]+?)\\.get\\(\\)`, 'g');

// `applicationId APPLICATION_ID` / `applicationId = project.APPLICATION_ID`: a gradle.properties key.
const APPLICATION_ID_PROPERTY = new RegExp(`${APPLICATION_ID_ASSIGNMENT}(?:project\\.)?([A-Za-z_]\\w*)[ \\t]*(?=$|[;)}])`, 'gm');

const APPLICATION_ID_ANY = new RegExp(`${APPLICATION_ID_ASSIGNMENT}\\S`);

const NAMESPACE_LITERAL = /(?<![\w$"'{.])namespace(?:\s*=\s*|[ \t]+)["']([^"'\n]+)["']/;

/**
 * Gradle text for app-module detection and ID extraction: comments removed (a commented-out `// applicationId "…"`
 * is not an ID) and `ext { … }` / `extra { … }` blocks removed (extra properties are not the DSL's applicationId).
 */
function gradleDslText(text: string): string {
  return removeBlocks(stripGradleComments(text), /\b(?:ext|extra)\s*\{/);
}

/** `applicationId = <expr>` assignments in an app module, as written (for an unresolved-ID report). */
function applicationIdAssignments(file: ProjectFile): string[] {
  return [...file.text.matchAll(new RegExp(`${APPLICATION_ID_ASSIGNMENT}[^\\n;]+`, 'g'))].map((match) => match[0].trim());
}

function androidApplicationIds(
  file: ProjectFile,
  catalogs: Map<string, CatalogVersions | null>,
  properties: ReturnType<PropertyScope>,
): string[] {
  const ids: string[] = [];
  for (const match of file.text.matchAll(APPLICATION_ID_LITERAL)) ids.push(match[1]);
  for (const match of file.text.matchAll(APPLICATION_ID_CATALOG)) {
    const value = catalogValue(catalogs, match[1], match[2])?.value;
    if (value) ids.push(value);
  }
  for (const match of file.text.matchAll(APPLICATION_ID_PROPERTY)) {
    const value = properties.get(match[1])?.value;
    if (value) ids.push(value);
  }
  // AGP uses `namespace` as the applicationId when an app module sets none.
  if (ids.length === 0 && !APPLICATION_ID_ANY.test(file.text) && appliesAndroidAppPlugin(file.text)) {
    const namespace = file.text.match(NAMESPACE_LITERAL)?.[1];
    if (namespace) ids.push(namespace);
  }
  return ids.filter((id) => ANDROID_APPLICATION_ID.test(id));
}

const SPECIALIZED_MANIFEST = /android\.hardware\.type\.(?:watch|automotive)|android\.(?:software|hardware)\.xr/i;

const LEANBACK_REQUIRED = /android\.software\.leanback[^>]*android:required\s*=\s*["']true["']/i;

const PHONE_LAUNCHER = /android\.intent\.category\.LAUNCHER["']/;

/**
 * Module directories whose manifests declare Wear OS, TV, Automotive OS, or XR. A module is TV-only when its main
 * manifest requires leanback (no phone can install any variant), or when it has a TV signal (leanback required in a
 * flavor, or a LEANBACK_LAUNCHER) and no phone launcher reaches it: not in any of its own
 * manifests (main or a product flavor — a phone flavor next to a TV flavor keeps the phone rule) and not in a library
 * module's manifest (merged into the app). Debug-only manifests are ignored: a debug launcher never ships.
 */
export function specializedAndroidModules(manifests: ProjectFile[], appModules: string[]): Set<string> {
  const shipping = manifests.filter((file) => !/(?:^|\/)src\/debug[^/]*\//.test(file.relative));
  const byModule = new Map<string, string[]>();
  // leanback required in the module's main manifest: no phone can install any variant, so it is TV-only.
  const requiredInMain = new Set<string>();
  for (const file of shipping) {
    const module = moduleDir(file.relative);
    const text = file.text.replace(/<!--[\s\S]*?-->/g, '');
    byModule.set(module, [...(byModule.get(module) ?? []), text]);
    if (/(?:^|\/)src\/main\/AndroidManifest\.xml$/.test(file.relative) && LEANBACK_REQUIRED.test(text)) requiredInMain.add(module);
  }
  // A (non-debug) flavor manifest that removes the leanback requirement (`tools:node="remove"`) or relaxes it
  // (`android:required="false"` with `tools:replace`) makes that flavor installable on phones.
  for (const file of shipping) {
    if (/(?:^|\/)src\/main\//.test(file.relative)) continue;
    const feature = file.text.match(/<uses-feature\b[^>]*android\.software\.leanback[^>]*>/)?.[0] ?? '';
    if (/tools:node\s*=\s*["']remove["']/.test(feature)
      || (/tools:replace/.test(feature) && /android:required\s*=\s*["']false["']/.test(feature))) {
      requiredInMain.delete(moduleDir(file.relative));
    }
  }
  const libraryPhoneLauncher = [...byModule].some(([module, texts]) =>
    !appModules.includes(module) && texts.some((text) => PHONE_LAUNCHER.test(text)));
  const result = new Set<string>();
  for (const [module, texts] of byModule) {
    if (texts.some((text) => SPECIALIZED_MANIFEST.test(text))) {
      result.add(module);
      continue;
    }
    if (!appModules.includes(module) && appModules.length > 0) continue;
    const tvSignal = texts.some((text) => LEANBACK_REQUIRED.test(text) || /LEANBACK_LAUNCHER/.test(text));
    const phoneLauncher = libraryPhoneLauncher || texts.some((text) => PHONE_LAUNCHER.test(text));
    if ((tvSignal && !phoneLauncher) || requiredInMain.has(module)) result.add(module);
  }
  return result;
}

export async function detectAndroidProject(files: ProjectFile[], root: string) {
  // Comment-free Gradle text throughout (module detection, IDs, targetSdk): commented-out lines are not evidence.
  const gradleFiles = files
    .filter((file) => /(?:^|\/)build\.gradle(?:\.kts)?$/.test(file.relative))
    .map((file) => ({ ...file, text: stripGradleComments(file.text) }));
  const allCatalogs = files.filter((file) => path.posix.basename(file.relative) === 'libs.versions.toml');
  const resolveCatalogs = await catalogResolver(files, root);
  // An app module applies the Android application plugin or assigns `applicationId` in the DSL (any value, so a
  // convention-plugin module with `applicationId = AppConfig.applicationId` still counts; only the extracted ID
  // must be well-formed). The word inside a string, a template, or a local variable name does not count.
  // A Gradle plugin build (build-logic/, buildSrc/, a `gradlePlugin { … }` / kotlin-dsl project) registers plugins
  // whose ids may name the application plugin; it is never an app module itself.
  const androidAppGradleFiles = gradleFiles.filter((file) => !file.convention && !isGradlePluginBuild(file.text)
    && (appliesAndroidAppPlugin(file.text) || APPLICATION_ID_ANY.test(gradleDslText(file.text))));
  const androidAppManifestFiles = files.filter((file) =>
    /(?:^|\/)android\/app\/src\/main\/AndroidManifest\.xml$/.test(file.relative));

  // Identifiers and targetSdk come from shipped app modules; an example/sample/test app counts only when it is the
  // only app in scope (a library repository).
  const shippedAppGradleFiles = preferShipped(androidAppGradleFiles);
  const shippedOnly = shippedAppGradleFiles.some((file) => !file.sample);
  const properties = gradleProperties(files, shippedOnly);
  const androidPackageNames: string[] = [];
  // Assignments whose value could not be resolved (a buildSrc constant, a Kotlin expression) are reported as such.
  const androidPackageExpressions: Array<{ file: string; expression: string }> = [];
  for (const file of shippedAppGradleFiles) {
    const dsl = { ...file, text: gradleDslText(file.text) };
    const ids = androidApplicationIds(dsl, resolveCatalogs(file), properties.scope(file));
    androidPackageNames.push(...ids);
    if (ids.length === 0) {
      for (const expression of applicationIdAssignments(dsl)) androidPackageExpressions.push({ file: file.relative, expression });
    }
  }

  // App modules, everything under android/ (React Native, Flutter), and the root build script, which often holds
  // the shared `ext { targetSdkVersion = … }`.
  const androidGradleFiles = gradleFiles.filter((file) =>
    (androidAppGradleFiles.includes(file) || /(?:^|\/)android\//.test(file.relative) || /^build\.gradle(?:\.kts)?$/.test(file.relative))
    && (!shippedOnly || !file.sample));
  const manifests = files.filter((file) => file.relative.endsWith('AndroidManifest.xml') && (!shippedOnly || !file.sample));
  return {
    detected: androidAppGradleFiles.length > 0 || androidAppManifestFiles.length > 0,
    hasAppOutsideDemo: androidAppGradleFiles.some((file) => !file.demo),
    androidPackageNames,
    androidPackageExpressions,
    androidAppModules: unique(shippedAppGradleFiles.map((file) => moduleDir(file.relative))),
    appGradleFiles: shippedAppGradleFiles,
    // App modules left out as example/sample/demo/test apps because a shipped app exists.
    sampleAppGradleFiles: shippedOnly ? androidAppGradleFiles.filter((file) => file.sample) : [],
    resolveCatalogs,
    properties,
    shippedOnly,
    manifests,
    gradleFiles: [...androidGradleFiles, ...(shippedOnly ? allCatalogs.filter((file) => !file.sample) : allCatalogs)],
  };
}
