// Collect the scripts visible to each app and the wider inventory used to catch unattributed assignments.
import path from 'node:path';
import { stripGradleComments } from '../gradle-text.js';
import { CONVENTION_SOURCE_FILE } from './files.js';
import { appliedGradleScripts, type ThirdPartyScriptNote } from './gradle-apply.js';
import { createBuildRootResolver } from './gradle-properties.js';
import { appliesOnlyAndroidLibraryPlugin, type DetectedProject } from './project.js';
import { everyProjectBlocks } from './target-sdk-scope.js';
import type { ProjectFile, TargetSdkModule, TargetSdkNetScript } from './types.js';
import { isWithin, moduleDir, unique } from './util.js';

export async function collectTargetSdkInputs(
  detected: DetectedProject,
  files: ProjectFile[],
  root: string,
  limit: string,
  specialized: Set<string>,
) {
  const scoped = detected.gradleFiles.filter((file) =>
    file.relative.endsWith('libs.versions.toml') || !specialized.has(moduleDir(file.relative)));
  const applied = await appliedGradleScripts(scoped, root, limit, files);
  // Each judged app module with the scripts it applies; its targetSdk is evaluated on its own.
  const buildRootOf = createBuildRootResolver(files);
  const projectScript = (dir: string) => files.find((candidate) =>
    /(?:^|\/)build\.gradle(?:\.kts)?$/.test(candidate.relative) && path.dirname(candidate.absolute) === dir);
  const thirdPartyNotes: ThirdPartyScriptNote[] = [];
  const judged: TargetSdkModule[] = await Promise.all(detected.appGradleFiles
    .filter((file) => !specialized.has(moduleDir(file.relative)))
    .map(async (file) => {
      // The root project of the module's build (nearest settings directory) and the scripts it applies.
      const buildRoot = buildRootOf(file);
      const rootScript = buildRoot === undefined ? undefined : projectScript(buildRoot);
      const rootText = rootScript && rootScript.absolute !== file.absolute
        ? { ...rootScript, text: stripGradleComments(rootScript.text) }
        : undefined;
      // Parent projects between the build root and the module (their extra properties are visible to it).
      const hierarchy: ProjectFile[] = [];
      for (let dir = path.dirname(path.dirname(file.absolute)); buildRoot !== undefined && dir !== buildRoot && isWithin(buildRoot, dir); dir = path.dirname(dir)) {
        const parent = projectScript(dir);
        if (parent) hierarchy.push({ ...parent, text: stripGradleComments(parent.text) });
      }
      // An `apply from:` the scanner cannot follow, in the module or its build root, leaves the module unresolved.
      // A third-party package script that cannot be read is noted instead, like a binary plugin.
      const unfollowed: string[] = [];
      const scripts = [file, ...await appliedGradleScripts([file], root, limit, files, unfollowed, thirdPartyNotes)];
      const inherited = rootText ? [rootText, ...await appliedGradleScripts([rootText], root, limit, files, unfollowed, thirdPartyNotes)] : [];
      // Scripts the build root applies inside subprojects { … } / allprojects { … } run in this module.
      const ranges = rootText ? everyProjectBlocks(rootText.text) : [];
      const everyProjectText = rootText && ranges.length > 0
        ? ranges.map(([open, close]) => rootText.text.slice(open, close + 1)).join('\n')
        : undefined;
      const everyProject = rootText && everyProjectText !== undefined
        ? (await appliedGradleScripts([{ ...rootText, text: everyProjectText }], root, limit, files))
          .map((applied) => inherited.find((candidate) => candidate.absolute === applied.absolute) ?? applied)
        : [];
      return { file, scripts, inherited, hierarchy, everyProject, unfollowed: unique(unfollowed) };
    }));

  // The net's scope: every Gradle script and convention-plugin source found, each out-of-scope one with why.
  const exclusion = (file: ProjectFile, text: string): string | undefined => {
    if (file.outside) return 'outside';
    if (file.sample && detected.shippedOnly) return 'sample';
    if (specialized.has(moduleDir(file.relative))) return 'specialized';
    if (appliesOnlyAndroidLibraryPlugin(text)) return 'library';
    return undefined;
  };
  const netFiles = files
    .filter((file) => /\.gradle(?:\.kts)?$/.test(file.relative) || (file.convention && CONVENTION_SOURCE_FILE.test(file.relative)))
    .map((file) => ({ ...file, text: stripGradleComments(file.text) }));
  // A script only out-of-scope projects `apply from:` (a library-only `gradle/android-library.gradle`) is out too.
  const referrers = new Map<string, Array<string | undefined>>();
  for (const file of netFiles.filter((candidate) => /(?:^|\/)build\.gradle(?:\.kts)?$/.test(candidate.relative))) {
    const reason = exclusion(file, file.text);
    for (const applied of await appliedGradleScripts([file], root, limit, files)) {
      referrers.set(applied.absolute, [...referrers.get(applied.absolute) ?? [], reason]);
    }
  }
  const rootScripts = new Map<string, Promise<ProjectFile[]>>();
  const rootScriptsOf = (file: ProjectFile): Promise<ProjectFile[]> => {
    const buildRoot = buildRootOf(file);
    if (buildRoot === undefined) return Promise.resolve([]);
    if (!rootScripts.has(buildRoot)) {
      const script = projectScript(buildRoot);
      const text = script ? { ...script, text: stripGradleComments(script.text) } : undefined;
      rootScripts.set(buildRoot, text
        ? appliedGradleScripts([text], root, limit, files).then((applied) => [text, ...applied])
        : Promise.resolve([]));
    }
    return rootScripts.get(buildRoot)!;
  };
  const net: TargetSdkNetScript[] = await Promise.all(netFiles.map(async (file) => {
    const viaReferrers = referrers.get(file.absolute);
    const excluded = exclusion(file, file.text)
      ?? (viaReferrers && viaReferrers.every(Boolean) ? viaReferrers[0] : undefined);
    // The build root's scripts give the net the extra properties an unattributed script sees.
    return { file, excluded, inherited: (await rootScriptsOf(file)).filter((script) => script.absolute !== file.absolute) };
  }));
  return { gradleFiles: [...scoped, ...applied], judged, net, thirdPartyNotes };
}
