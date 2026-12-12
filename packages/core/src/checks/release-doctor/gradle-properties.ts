// Application IDs and target SDKs share Gradle build boundaries. SDK checks also track CI overrides.
import path from 'node:path';
import { stripGradleComments } from '../gradle-text.js';
import type { ProjectFile } from './types.js';
import { isWithin, isXcodePinFile } from './util.js';

function propertyEntries(text: string): Array<readonly [string, string]> {
  return text.split(/\r?\n/)
    .map((line) => line.match(/^\s*([A-Za-z_][\w.]*)\s*[=:]\s*(.*?)\s*$/))
    .filter((match): match is RegExpMatchArray => Boolean(match))
    .map((match) => [match[1], match[2]] as const);
}

/**
 * gradle.properties a module actually sees: the files on the path from its build's root (nearest settings
 * directory) down to the module, outside sample/demo trees. Files of other modules, other (included) builds, and
 * example apps are out of scope. A key with two different values in scope is null (unresolved).
 */
export type PropertyScope = (file: ProjectFile) => Map<string, { value: string; file: string } | null>;

/** Property lookup and inherited scripts both stop at the nearest settings directory. */
export function createBuildRootResolver(files: ProjectFile[]) {
  const settingsDirs = files
    .filter((file) => /(?:^|\/)settings\.gradle(?:\.kts)?$/.test(file.relative))
    .map((file) => path.dirname(file.absolute))
    .sort((left, right) => right.length - left.length);
  return (file: ProjectFile) => settingsDirs.find((dir) => isWithin(dir, file.absolute));
}

function gradlePropertyScope(files: ProjectFile[]): PropertyScope {
  const buildRootOf = createBuildRootResolver(files);
  const propertyFiles = files
    .filter((file) => path.posix.basename(file.relative) === 'gradle.properties')
    .map((file) => ({
      sample: Boolean(file.sample),
      dir: path.dirname(file.absolute),
      file: file.relative,
      rows: new Map(propertyEntries(file.text)),
    }));
  return (file) => {
    const build = buildRootOf(file);
    const result = new Map<string, { value: string; file: string } | null>();
    for (const properties of propertyFiles) {
      if (!isWithin(properties.dir, file.absolute) || (build !== undefined && !isWithin(build, properties.dir))) continue;
      // Sample/demo trees' properties apply only to a module that itself lives in such a tree.
      if (properties.sample && !file.sample) continue;
      for (const [key, value] of properties.rows) {
        const existing = result.get(key);
        result.set(key, existing === undefined ? { value, file: properties.file } : existing?.value === value ? existing : null);
      }
    }
    return result;
  };
}

export function gradleProperties(files: ProjectFile[], shippedOnly: boolean) {
  return {
    scope: gradlePropertyScope(files),
    ciOverrides: new Set(files
      .filter((file) => isXcodePinFile(path.posix.basename(file.relative), file.relative))
      .flatMap((file) => [...file.text.matchAll(/(?:-P|\bORG_GRADLE_PROJECT_)([A-Za-z_][\w.]*)=?/g)].map((match) => match[1]))),
    // Settings scripts can configure every project (`gradle.beforeProject { p -> p.ext.x = … }`).
    settingsTexts: files
      .filter((file) => /(?:^|\/)settings\.gradle(?:\.kts)?$/.test(file.relative) && (!shippedOnly || !file.sample))
      .map((file) => stripGradleComments(file.text)),
  };
}
