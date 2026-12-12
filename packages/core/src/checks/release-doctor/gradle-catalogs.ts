// Resolve version catalogs within their Gradle build, including custom catalogs declared in settings.
import path from 'node:path';
import { blockContents, closingBrace, stripGradleComments } from '../gradle-text.js';
import { readText } from '../lockfile.js';
import type { ProjectFile } from './types.js';
import { isWithin } from './util.js';

export const REACT_NATIVE_CATALOG = 'node_modules/react-native/gradle/libs.versions.toml';

/** `[versions]` entries of the scanned Gradle version catalogs (React Native's bundled catalog excluded unless asked). */
export function catalogVersions(files: ProjectFile[], includeReactNative = false): Map<string, { value: string; file: string }> {
  const result = new Map<string, { value: string; file: string }>();
  for (const file of files) {
    if (file.relative === REACT_NATIVE_CATALOG && !includeReactNative) continue;
    let section = '';
    for (const rawLine of file.text.split(/\r?\n/)) {
      const line = rawLine.replace(/\s+#.*$/, '').trim();
      const sectionMatch = line.match(/^\[([^\]]+)]$/);
      if (sectionMatch) {
        section = sectionMatch[1];
        continue;
      }
      if (section !== 'versions') continue;
      const version = line.match(/^([A-Za-z0-9_.-]+)\s*=\s*["']([^"']+)["']/);
      // The first catalog wins, so a nested build's catalog cannot overwrite the root one.
      if (version && !result.has(version[1])) result.set(version[1], { value: version[2], file: file.relative });
    }
  }
  return result;
}

/** The Gradle build a version catalog belongs to: `<build>/gradle/libs.versions.toml` -> `<build>`. */
function catalogBuildRoot(file: ProjectFile): string {
  const dir = path.dirname(file.absolute);
  return path.basename(dir) === 'gradle' ? path.dirname(dir) : dir;
}

/**
 * The catalog of the build `file` belongs to: the deepest catalog whose build directory contains it, so a nested
 * build's (or the --path build's) own catalog wins over the repository root's. With no containing catalog, a sole
 * catalog is used.
 */
export function nearestCatalog(file: ProjectFile, catalogs: ProjectFile[]): ProjectFile | undefined {
  const candidates = catalogs.filter((catalog) => catalog.relative !== REACT_NATIVE_CATALOG
    && path.posix.basename(catalog.relative) === 'libs.versions.toml');
  const containing = candidates
    .filter((catalog) => isWithin(catalogBuildRoot(catalog), file.absolute))
    .sort((left, right) => catalogBuildRoot(right).length - catalogBuildRoot(left).length);
  return containing[0] ?? (candidates.length === 1 ? candidates[0] : undefined);
}

export type CatalogVersions = Map<string, { value: string; file: string }>;

/** Version catalogs visible to a Gradle file, by accessor (`libs`, `androidx`); null when declared but unreadable. */
export type CatalogResolver = (file: ProjectFile) => Map<string, CatalogVersions | null>;

/** `[versions]` of one catalog file, whatever its name (a settings `from(files(…))` may point at any file). */
function parseCatalogFile(file: ProjectFile): CatalogVersions {
  return catalogVersions([file], true);
}

/**
 * The top-level `name { … }` / `create("name") { … }` entries of a `versionCatalogs { … }` block, braces matched on
 * lexed text (nested `version("x") { strictly(…) }` blocks stay inside their entry).
 */
function catalogEntries(block: string): Array<[string, string]> {
  const entries: Array<[string, string]> = [];
  const opener = /\bcreate\(\s*["']([\w-]+)["']\s*\)\s*\{|(?:^|[\s;])([A-Za-z_]\w*)\s*\{/g;
  for (let match = opener.exec(block); match; match = opener.exec(block)) {
    const open = match.index + match[0].length - 1;
    const close = closingBrace(block, open);
    if (close < 0) break;
    entries.push([match[1] ?? match[2], block.slice(open + 1, close)]);
    opener.lastIndex = close + 1;
  }
  return entries;
}

/**
 * Resolves `<accessor>.versions.<key>` the way Gradle does: from the settings file of the build a module belongs to
 * (the nearest settings.gradle(.kts) above it), `versionCatalogs { create("x") { from(files("…")) } }` (Groovy
 * `x { from(files('…')) }`) plus the default `libs` = `<build>/gradle/libs.versions.toml`. Literal
 * `version("key", "33")` overrides in the entry win over the file; a non-literal override leaves that key
 * unresolved. A path using `$rootDir` is expanded to the settings directory; any other template, or a catalog
 * declared from a Maven coordinate, is unresolvable (null). Without a settings file in sight, the nearest
 * `gradle/libs.versions.toml` that contains the module (or a sole one) stands in for `libs`.
 */
export async function catalogResolver(files: ProjectFile[], root: string): Promise<CatalogResolver> {
  const tomls = files.filter((file) => file.relative.endsWith('.versions.toml') && file.relative !== REACT_NATIVE_CATALOG);
  const byAbsolute = new Map(tomls.map((file) => [file.absolute, file]));
  const builds = new Map<string, Map<string, CatalogVersions | null>>();
  for (const settings of files.filter((file) => /(?:^|\/)settings\.gradle(?:\.kts)?$/.test(file.relative))) {
    const dir = path.dirname(settings.absolute);
    const code = stripGradleComments(settings.text);
    const catalogs = new Map<string, CatalogVersions | null>();
    const block = blockContents(code, /\bversionCatalogs\s*\{/);
    const defaultCatalog = byAbsolute.get(path.join(dir, 'gradle', 'libs.versions.toml'));
    for (const [name, body] of block === undefined ? [] : catalogEntries(block)) {
      let versions: CatalogVersions;
      if (!/\bfrom\s*\(/.test(body)) {
        // No `from(…)`: the entry only adds versions — to the default gradle/libs.versions.toml for `libs`.
        versions = name === 'libs' && defaultCatalog ? catalogVersions([defaultCatalog], true) : new Map();
      } else {
        const declared = body.match(/\bfrom\s*\(?\s*files\s*\(\s*["']([^"']+)["']/)?.[1];
        const expanded = declared?.replace(/^\$\{?rootDir\}?(?=\/)/, dir);
        // A Maven coordinate (`from("group:name:1.0")`) or a templated path cannot be read from the repository.
        if (!expanded || expanded.includes('$')) {
          catalogs.set(name, null);
          continue;
        }
        const absolute = path.resolve(dir, expanded);
        let catalog = byAbsolute.get(absolute);
        if (!catalog) {
          const text = await readText(absolute);
          if (text !== undefined) catalog = { absolute, relative: path.relative(root, absolute).replace(/\\/g, '/'), text };
        }
        if (!catalog) {
          catalogs.set(name, null);
          continue;
        }
        versions = parseCatalogFile(catalog);
      }
      // `version("targetSdk", "33")` — also Groovy's paren-less `version 'targetSdk', '33'` and a call split over lines
      // with a trailing comma — overrides the file. A non-literal value or a rich `version("k") { … }` leaves that key
      // unknown; a `version` call the scanner cannot parse makes the whole catalog unknown (never the TOML value).
      // `library("x", "g", "a").version("1.0")` (a chained call after `.`) declares a library, not a version key.
      let unparsed = false;
      for (const call of body.matchAll(/(?<![.\w])version\b(?=\s*[("'])/g)) {
        const rest = body.slice(call.index + call[0].length);
        const key = /^\s*\(?\s*["']([\w.-]+)["']/.exec(rest);
        if (!key) {
          unparsed = true;
          continue;
        }
        const after = rest.slice(key[0].length);
        const literal = /^\s*,\s*(["'])([^"'\n]*)\1/.exec(after);
        if (literal) versions.set(key[1], { value: literal[2], file: settings.relative });
        else if (/^\s*,/.test(after) || /^\s*\)?\s*\{/.test(after)) versions.set(key[1], { value: '', file: settings.relative });
        else unparsed = true;
      }
      catalogs.set(name, unparsed ? null : versions);
    }
    if (!catalogs.has('libs') && defaultCatalog) catalogs.set('libs', catalogVersions([defaultCatalog], true));
    builds.set(dir, catalogs);
  }
  const defaults = tomls.filter((file) => path.posix.basename(file.relative) === 'libs.versions.toml');
  return (file) => {
    const build = [...builds.keys()]
      .filter((dir) => isWithin(dir, file.absolute))
      .sort((left, right) => right.length - left.length)[0];
    if (build !== undefined) return builds.get(build)!;
    const nearest = nearestCatalog(file, defaults);
    return new Map(nearest ? [['libs', catalogVersions([nearest], true)]] : []);
  };
}

/** `<accessor>.versions.<alias>` looked up in the resolved catalogs; undefined when unknown. */
export function catalogValue(catalogs: Map<string, CatalogVersions | null>, accessor: string, alias: string) {
  const catalog = catalogs.get(accessor);
  return catalog ? catalogLookup(catalog, alias) : undefined;
}

/** `libs.versions.a.b` may be declared as `a-b`, `a_b`, or `a.b` in the catalog. */
function catalogLookup<T>(catalog: Map<string, T>, alias: string): T | undefined {
  return catalog.get(alias) ?? catalog.get(alias.replace(/\./g, '-')) ?? catalog.get(alias.replace(/\./g, '_'));
}
