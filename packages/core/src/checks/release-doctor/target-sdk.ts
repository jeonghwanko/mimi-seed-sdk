// Release Doctor Android targetSdk check against the Google Play target API policy.
// Internal to Release Doctor — import the public API (scanReleaseDoctor, report types) from ../release-doctor.js.

import { maskStrings } from '../gradle-text.js';
import type { CatalogResolver } from './project.js';
import { targetPolicy, targetSdkFinding } from './target-sdk-policy.js';
import { createTargetSdkResolver, type TargetSdkProperties } from './target-sdk-resolver.js';
import { crossProjectToken, everyProjectBlocks, libraryOnly } from './target-sdk-scope.js';
import { type ScannedToken, targetSdkTokens } from './target-sdk-tokens.js';
import type {
  ProjectFile, ReleaseDoctorFinding, TargetSdkModule, TargetSdkModuleVerdict, TargetSdkNetScript, TargetSdkToken,
} from './types.js';
import { moduleDir } from './util.js';

export { TARGET_SDK_SOURCE, targetPolicy } from './target-sdk-policy.js';
export { everyProjectBlocks } from './target-sdk-scope.js';
export type { TargetSdkModuleVerdict, TargetSdkToken } from './types.js';

function tokenKey(script: ProjectFile, token: ScannedToken): string {
  return `${script.absolute}\u0000${token.index}`;
}

/**
 * The Target API verdict, fail-closed in two layers.
 *
 * Per module: each judged app module is evaluated on its own scripts AND the `subprojects` / `allprojects` blocks of
 * its build root (with any `afterEvaluate`, `plugins.withId`, `pluginManager.withPlugin` inside); every value found
 * counts, so the lowest wins. A module with any assignment it cannot evaluate — or none at all — is unresolved.
 *
 * Global net: every targetSdk token in the in-scope Gradle scripts (non-sample, non-library, non-specialized:
 * build, settings, applied, and convention scripts) is inventoried. A token of a shape the scanner does not model, or
 * an assignment it cannot attribute to a judged module (a root project's own configuration, `project(':x') { … }`, a
 * settings `gradle.beforeProject`, a convention plugin) whose value is unresolved or below the minimum, keeps the
 * verdict at TARGET_SDK_UNRESOLVED, citing the file and line.
 *
 * INVARIANT: TARGET_SDK_OK only when every judged module resolved AND the net found every in-scope token recognised
 * with every value at or above the minimum. A judged module's proven value below the minimum is a blocker, even next
 * to unresolved modules (blockers win).
 */
export function targetSdkFindings(
  gradleFiles: ProjectFile[],
  now: Date,
  supplementalEvidence: Array<{ file: string; value: number }> = [],
  resolveCatalogs?: CatalogResolver,
  properties?: TargetSdkProperties,
  modules: TargetSdkModule[] = [],
  net: TargetSdkNetScript[] = [],
  /** Convention-build roots the walk could not read completely: the net is incomplete there. */
  unreadConventionRoots: string[] = [],
): { findings: ReleaseDoctorFinding[]; modules: TargetSdkModuleVerdict[]; tokens: TargetSdkToken[] } {
  const resolveValue = createTargetSdkResolver(gradleFiles, resolveCatalogs, properties);
  const policy = targetPolicy(now);
  const tokenCache = new Map<ProjectFile, ScannedToken[]>();
  const tokensOf = (file: ProjectFile) => {
    let tokens = tokenCache.get(file);
    if (!tokens) {
      tokens = targetSdkTokens(file.text);
      tokenCache.set(file, tokens);
    }
    return tokens;
  };

  const inventory = new Map<string, TargetSdkToken>();
  const record = (script: ProjectFile, token: ScannedToken, row: Omit<TargetSdkToken, 'file' | 'line' | 'kind'>) => {
    const key = tokenKey(script, token);
    if (inventory.get(key)?.attributed) return;
    inventory.set(key, { file: script.relative, line: token.line, kind: token.kind, ...row });
  };
  const libraryOnlyTokens = new Set<string>();

  const evaluate = (module: TargetSdkModule): TargetSdkModuleVerdict => {
    const verdict: TargetSdkModuleVerdict = { module: moduleDir(module.file.relative), values: [], resolved: true, unresolved: [] };
    let assignments = 0;
    const consider = (script: ProjectFile, token: ScannedToken) => {
      if (token.kind === 'read' || token.kind === 'define' || token.kind === 'other') {
        record(script, token, { attributed: true });
        return;
      }
      assignments++;
      const result = resolveValue(module, script, token);
      if (typeof result === 'string') {
        verdict.resolved = false;
        verdict.unresolved.push(result);
        record(script, token, { attributed: true });
      } else {
        verdict.values.push(result);
        record(script, token, { attributed: true, value: result.value });
      }
    };
    for (const reference of module.unfollowed ?? []) {
      verdict.resolved = false;
      verdict.unresolved.push(`${reference} could not be read`);
    }
    for (const script of new Set(module.scripts)) {
      const masked = maskStrings(script.text);
      for (const token of tokensOf(script)) {
        // `project(':wear') { … }` in the app's script configures another project: left to the net.
        if (!crossProjectToken(masked, token.index, token.chain ?? '', 'self')) consider(script, token);
      }
    }
    // Scripts the build root applies to every project count whole, except their library-only blocks.
    for (const script of new Set(module.everyProject ?? [])) {
      if (module.scripts.includes(script)) continue;
      for (const token of tokensOf(script)) {
        if (libraryOnly(script, token)) libraryOnlyTokens.add(tokenKey(script, token));
        else consider(script, token);
      }
    }
    // The build root's every-project configuration always counts — a root `afterEvaluate` or `plugins.withId` may
    // override what the module sets.
    for (const script of new Set(module.inherited ?? [])) {
      if (module.scripts.includes(script) || (module.everyProject ?? []).includes(script)) continue;
      const ranges = everyProjectBlocks(script.text);
      for (const token of tokensOf(script)) {
        if (!ranges.some(([open, close]) => token.index > open && token.index < close)) continue;
        if (libraryOnly(script, token)) libraryOnlyTokens.add(tokenKey(script, token));
        else consider(script, token);
      }
    }
    if (assignments === 0) {
      verdict.resolved = false;
      verdict.unresolved.push(`no targetSdk assignment in ${module.file.relative} or the scripts it applies`);
    }
    return verdict;
  };

  const verdicts = modules.map(evaluate);

  // The net: every other token in scope. The module and inherited scripts are the same objects evaluated above, so
  // their tokens are matched by position; any token left over is not attributable to one judged module.
  const used = new Map(modules.flatMap((module) => [...module.scripts, ...(module.inherited ?? []), ...(module.everyProject ?? [])])
    .map((file) => [file.absolute, file]));
  const netScripts = new Map<string, TargetSdkNetScript>();
  // A script a judged module or its build root applies is never out of scope, wherever it lives (a vendored or
  // submodule `shared/android-defaults.gradle`).
  for (const entry of net) {
    const file = used.get(entry.file.absolute);
    netScripts.set(entry.file.absolute, file ? { ...entry, file, excluded: undefined } : entry);
  }
  for (const file of used.values()) if (!netScripts.has(file.absolute)) netScripts.set(file.absolute, { file });
  const netIssues: string[] = unreadConventionRoots.map((dir) => `${dir} (a convention build that could not be read completely)`);
  for (const { file: script, excluded: scriptExcluded, inherited } of netScripts.values()) {
    const masked = maskStrings(script.text);
    for (const token of tokensOf(script)) {
      if (inventory.get(tokenKey(script, token))?.attributed) continue;
      let excluded = scriptExcluded;
      // A library or Wear module that configures another project (`project(':app').afterEvaluate { … }`) stays in.
      if ((excluded === 'library' || excluded === 'specialized') && crossProjectToken(masked, token.index, token.chain ?? '', 'library')) excluded = undefined;
      if (!excluded && libraryOnlyTokens.has(tokenKey(script, token))) excluded = 'library';
      // Unity templates: only a `**PLACEHOLDER**` value is Unity's to fill; a literal in the template counts.
      if (!excluded && token.kind === 'assign' && /^\*\*[A-Z0-9_]+\*\*$/.test(token.expression ?? '')) excluded = 'template';
      if (excluded || token.kind === 'read' || token.kind === 'define' || token.kind === 'other') {
        record(script, token, { attributed: false, ...(excluded ? { excluded } : {}) });
        continue;
      }
      const result = resolveValue({ file: script, scripts: [script], inherited }, script, token);
      if (typeof result === 'string') {
        netIssues.push(token.kind === 'unknown'
          ? `${script.relative}:${token.line} (a targetSdk use the scanner does not model)`
          : `${script.relative}:${token.line} (${result.replace(/ \([^()]*\)$/, '')}, not attributable to one app module)`);
        record(script, token, { attributed: false });
      } else {
        if (policy.minimum !== null && result.value < policy.minimum) {
          netIssues.push(`${script.relative}:${token.line} (targetSdk ${result.value}, not attributable to one app module)`);
        }
        record(script, token, { attributed: false, value: result.value });
      }
    }
  }
  const tokens = [...inventory.values()].sort((left, right) => left.file.localeCompare(right.file) || left.line - right.line);

  return {
    modules: verdicts,
    tokens,
    findings: [targetSdkFinding(policy, verdicts, netIssues, supplementalEvidence)],
  };
}
