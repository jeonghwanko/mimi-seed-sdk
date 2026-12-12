// Resolve each assignment in the context of the app module that applies its script.
import { closingBrace, keepStrings, maskStrings } from '../gradle-text.js';
import { type CatalogResolver, type CatalogVersions, type PropertyScope, REACT_NATIVE_CATALOG, catalogValue, catalogVersions, nearestCatalog } from './project.js';
import type { ScannedToken } from './target-sdk-tokens.js';
import type { ProjectFile, TargetSdkModule } from './types.js';
import { enclosingBlocks, escapeRegExp } from './util.js';

export interface TargetSdkProperties {
  scope: PropertyScope;
  ciOverrides: Set<string>;
  settingsTexts?: string[];
}

type TargetSdkExpression =
  | { kind: 'literal'; value: number }
  | { kind: 'catalog'; accessor: string; alias: string }
  | { kind: 'name'; name: string; hasDefault: boolean; rootExt: boolean }
  | { kind: 'unknown' };

/** Classifies the right-hand side of a targetSdk assignment; only shapes the scanner fully understands are named. */
function classifyTargetSdk(raw: string): TargetSdkExpression {
  let expression = raw.trim();
  let hasDefault = false;
  for (let previous = ''; previous !== expression;) {
    previous = expression;
    expression = expression
      .replace(/\s+as\s+\w+\??\s*$/, '')
      .replace(/\??\.(?:toInt|toInteger|toString)\(\)\s*$/, '')
      .replace(/^\((.*)\)$/s, '$1')
      .replace(/^(?:java\.lang\.)?Integer\.(?:parseInt|valueOf)\((.*)\)$/s, '$1')
      .trim();
    if (/\?:/.test(expression)) {
      hasDefault = true;
      expression = expression.replace(/\s*\?:.*$/s, '').trim();
    }
    if (/\.(?:getOrElse|orElse)\([^()]*\)$/.test(expression)) {
      hasDefault = true;
      expression = expression.replace(/\.(?:getOrElse|orElse)\([^()]*\)$/, '').trim();
    }
  }
  if (/^\d+$/.test(expression)) return { kind: 'literal', value: Number.parseInt(expression, 10) };
  const catalog = expression.match(/^([A-Za-z_]\w*)\.versions\.([A-Za-z0-9_.-]+?)\.get\(\)$/);
  if (catalog) return { kind: 'catalog', accessor: catalog[1], alias: catalog[2] };
  const name = expression.match(/^(?:(?:rootProject|project)\.)?(?:(?:ext|extra|properties)\.)?([A-Za-z_]\w*)$/)?.[1]
    ?? expression.match(/^(?:(?:rootProject|project)\.)?(?:property|findProperty)\(\s*["']([\w.]+)["']\s*\)$/)?.[1]
    ?? expression.match(/^providers\.gradleProperty\(\s*["']([\w.]+)["']\s*\)(?:\.get\(\))?$/)?.[1]
    ?? expression.match(/^(?:(?:rootProject|project)\.)?(?:ext|extra|properties)\s*\[\s*["']([\w.]+)["']\s*\]$/)?.[1];
  if (name && !['rootProject', 'project', 'ext', 'extra', 'properties', 'true', 'false', 'null'].includes(name)) {
    return { kind: 'name', name, hasDefault, rootExt: /^rootProject\.ext\./.test(expression) };
  }
  return { kind: 'unknown' };
}

/** A Groovy method declaration head (`def configure()`, `void apply(Project p)`): script locals are not visible in its body. */
const GROOVY_METHOD = /^\s*(?:(?:public|private|protected|static|final|synchronized)\s+)*(?:def|void|int|long|boolean|double|float|short|byte|char|[A-Z]\w*(?:<[^<>]*>)?)\s+[A-Za-z_]\w*\s*\([^()]*\)\s*(?:throws\s+[\w.,\s]+)?$/;

/**
 * Definitions of a name in the module's own project hierarchy (its scripts, its parent projects' scripts, its build
 * root's scripts): extra properties (`ext.x = 36`, `ext["x"] = 36`, `ext { x = 36 }`, `extra["x"] = 36`,
 * `set("x", 36)`, `val x by extra(36)`) and local declarations (`def/val/var x …`), with their position.
 */
function definitions(name: string, scripts: ProjectFile[]) {
  const quoted = escapeRegExp(name);
  const rows: Array<{ value?: number; file: string }> = [];
  const locals: Array<{ tail: string; file: ProjectFile; index: number }> = [];
  const add = (raw: string, file: string) => {
    const value = raw.trim();
    rows.push({ value: /^\d+$/.test(value) ? Number.parseInt(value, 10) : undefined, file });
  };
  for (const file of new Set(scripts)) {
    // Preserve quoted property keys (including aliases), but never read declarations from string contents.
    const code = keepStrings(file.text, (literal) => /^(["'])[\w.]+\1$/.test(literal));
    for (const local of code.matchAll(new RegExp(`\\b(?:def|val|var)\\s+${quoted}\\b([^\\n;]*)`, 'g'))) {
      const extra = local[1].match(/^\s*(?::\s*[\w?<>.]+\s*)?by\s+extra\s*\(\s*(.*?)\s*\)\s*$/);
      if (extra) add(extra[1], file.relative);
      else locals.push({ tail: local[1], file, index: local.index });
    }
    for (const pattern of [
      new RegExp(`\\b(?:ext|extra|extraProperties)\\.${quoted}\\s*=(?!=)\\s*([^\\n;]+)`, 'g'),
      new RegExp(`\\b(?:ext|extra|extraProperties)\\s*\\[\\s*["']${quoted}["']\\s*\\]\\s*=(?!=)\\s*([^\\n;]+)`, 'g'),
      new RegExp(`\\b(?:set|setProperty)\\s*\\(\\s*["']${quoted}["']\\s*,\\s*([^)\\n]+)\\)`, 'g'),
    ]) {
      for (const match of code.matchAll(pattern)) {
        // A receiver-less `setProperty(…)` inside a DSL block sets that block's property, not an extra property.
        if (/^setProperty/.test(match[0]) && !/\.\s*$/.test(code.slice(Math.max(0, match.index - 40), match.index))) {
          const block = enclosingBlocks(maskStrings(file.text), match.index).at(-1)?.opener;
          if (block !== undefined && !['ext', 'extra'].includes(block)) continue;
        }
        add(match[1], file.relative);
      }
    }
    // `ext.x -= 3`, `ext.x++`, `--ext.x`: a computed change — the property is no longer a plain number.
    const changed = new RegExp(`\\b(?:ext|extra|extraProperties)\\s*\\.\\s*${quoted}\\s*(?:\\+\\+|--|(?:[-+*/%&|^]|<<|>>>?)=)|(?:\\+\\+|--)\\s*(?:[\\w$]+\\s*\\.\\s*)*(?:ext|extra|extraProperties)\\s*\\.\\s*${quoted}\\b`, 'g');
    for (const _ of maskStrings(file.text).matchAll(changed)) add('changed', file.relative);
    for (const opener of code.matchAll(/\b(?:ext|extra)\s*\{/g)) {
      const open = opener.index + opener[0].length - 1;
      const close = closingBrace(code, open);
      const body = close < 0 ? '' : code.slice(open + 1, close);
      for (const match of body.matchAll(new RegExp(`(?:^|[\\s;])${quoted}\\s*=(?!=)\\s*([^\\n;}]+)`, 'g'))) add(match[1], file.relative);
    }
  }
  return { rows, locals };
}

export function createTargetSdkResolver(
  gradleFiles: ProjectFile[],
  resolveCatalogs?: CatalogResolver,
  properties?: TargetSdkProperties,
) {
  const catalogFiles = gradleFiles.filter((candidate) => candidate.relative.endsWith('.versions.toml'));
  const reactNativeCatalog = catalogFiles.find((candidate) => candidate.relative === REACT_NATIVE_CATALOG);
  const reactNativeValue = reactNativeCatalog ? catalogVersions([reactNativeCatalog], true).get('targetSdk') : undefined;
  const reactNativeTargetSdk = reactNativeValue && /^\d+$/.test(reactNativeValue.value)
    ? { value: Number.parseInt(reactNativeValue.value, 10), file: reactNativeValue.file }
    : undefined;
  // Settings scripts that configure projects (`gradle.beforeProject { p -> p.ext.x = … }`): a name they mention may
  // be set there, out of the scanner's sight.
  const settingsHooks = (properties?.settingsTexts ?? [])
    .filter((text) => /\b(?:beforeProject|afterProject|allprojects|beforeEvaluate|afterEvaluate|projectsLoaded|projectsEvaluated)\b/.test(text));

  /**
   * A Gradle/extra property as the module sees it. Unresolved when CI overrides it, a project-configuring settings
   * script mentions it, any definition is not a plain number, or sources disagree; undefined when nothing in scope
   * defines it.
   */
  const resolveProperty = (module: ProjectFile, name: string, rows: Array<{ value?: number; file: string }>) => {
    if (properties?.ciOverrides.has(name)) return 'unresolved' as const;
    if (settingsHooks.some((text) => new RegExp(`(?<![\\w$])${escapeRegExp(name)}(?![\\w$])`).test(text))) return 'unresolved' as const;
    if (rows.some((row) => row.value === undefined)) return 'unresolved' as const;
    const candidates = rows.map((row) => ({ value: row.value!, file: row.file }));
    const property = properties?.scope(module).get(name);
    if (property === null) return 'unresolved' as const;
    if (property) {
      if (!/^\d+$/.test(property.value)) return 'unresolved' as const;
      candidates.push({ value: Number.parseInt(property.value, 10), file: property.file });
    }
    if (candidates.length === 0) return undefined;
    return new Set(candidates.map((row) => row.value)).size === 1 ? candidates[0] : 'unresolved' as const;
  };

  /**
   * A name used as targetSdk at `use`. A local is followed only when it is the name's single declaration, in the same
   * script, declared BEFORE the use, at depth 0 or in a block that encloses the use (Groovy/Kotlin scoping): then a
   * plain number, a catalog version, or a plain property alias (`val x: String by project`,
   * `def x = project.property('x') as int`, `= findProperty('x')`, `= providers.gradleProperty('x').get()`).
   */
  const resolveName = (
    module: TargetSdkModule,
    name: string,
    visible: Map<string, CatalogVersions | null>,
    use: { script: ProjectFile; index: number },
    depth = 0,
  ): { value: number; file: string } | 'unresolved' | undefined => {
    if (depth > 4) return 'unresolved';
    const { rows, locals } = definitions(name, [...module.scripts, ...(module.inherited ?? []), ...(module.hierarchy ?? [])]);
    if (locals.length > 1) return 'unresolved';
    if (locals.length === 1) {
      const { tail, file, index } = locals[0];
      if (file !== use.script) return 'unresolved';
      const masked = maskStrings(file.text);
      const declaredIn = enclosingBlocks(masked, index);
      const usedIn = enclosingBlocks(masked, use.index);
      const shared = declaredIn.findIndex((block, position) => usedIn[position]?.open !== block.open);
      const common = shared < 0 ? declaredIn.length : shared;
      // A Groovy method body does not see the script's locals: there the name is the project property.
      if (!/\.kts?$/.test(file.relative) && usedIn.slice(common).some((block) => GROOVY_METHOD.test(block.head))) {
        return resolveProperty(module.file, name, rows);
      }
      if (index > use.index || common < declaredIn.length) return 'unresolved';
      // Reassigned anywhere in the script (`x = 33`, `x++`, `x -= 3`, also in a branch or a later closure): unresolved.
      const declaration = masked.indexOf(name, index);
      const reassigned = new RegExp(`(?<![\\w$.])${escapeRegExp(name)}\\s*(?:\\+\\+|--|(?:[-+*/%&|^]|<<|>>>?)?=(?!=))|(?:\\+\\+|--)\\s*${escapeRegExp(name)}(?![\\w$])`, 'g');
      if ([...masked.matchAll(reassigned)].some((match) => match.index !== declaration)) return 'unresolved';
      if (/^\s*(?::\s*[\w?<>.]+\s*)?by\s+project\b/.test(tail)) return resolveProperty(module.file, name, rows);
      const assigned = tail.match(/^\s*(?::\s*[\w?<>.]+\s*)?=\s*(.+)$/)?.[1];
      const alias = assigned ? classifyTargetSdk(assigned) : undefined;
      if (alias?.kind === 'literal' && rows.length === 0) return { value: alias.value, file: file.relative };
      if (alias?.kind === 'catalog' && rows.length === 0) {
        const row = catalogValue(visible, alias.accessor, alias.alias);
        return row && /^\d+$/.test(row.value) ? { value: Number.parseInt(row.value, 10), file: row.file } : 'unresolved';
      }
      if (alias?.kind !== 'name' || alias.hasDefault) return 'unresolved';
      if (alias.name === name) return resolveProperty(module.file, name, rows);
      // The alias reads its source at declaration time, before later locals can shadow it.
      return resolveName(module, alias.name, visible, { script: file, index }, depth + 1);
    }
    return resolveProperty(module.file, name, rows);
  };

  const visibleFor = (file: ProjectFile): Map<string, CatalogVersions | null> => {
    if (resolveCatalogs) return resolveCatalogs(file);
    const nearest = nearestCatalog(file, catalogFiles);
    return new Map(nearest ? [['libs', catalogVersions([nearest], true)]] : []);
  };

  /** The value of one assignment token, or why it is unresolved (as written, with file and line). */
  return (module: TargetSdkModule, script: ProjectFile, token: ScannedToken): { value: number; file: string } | string => {
    const label = `${token.kind === 'assign' && !token.block ? `targetSdk = ${token.expression}` : token.expression ?? 'targetSdk'} (${script.relative}:${token.line})`;
    if (token.kind !== 'assign') return label;
    if (token.block) return token.release === undefined ? label : { value: token.release, file: script.relative };
    const expression = classifyTargetSdk(token.expression ?? '');
    if (expression.kind === 'literal') return { value: expression.value, file: script.relative };
    const visible = visibleFor(module.file);
    if (expression.kind === 'catalog') {
      const row = catalogValue(visible, expression.accessor, expression.alias);
      return row && /^\d+$/.test(row.value) ? { value: Number.parseInt(row.value, 10), file: row.file } : label;
    }
    if (expression.kind === 'name') {
      // `findProperty("x") ?: N`: N is never evidence; only the property itself, when in scope, decides.
      const resolved = resolveName(module, expression.name, visible, { script, index: token.index });
      if (resolved && resolved !== 'unresolved') return resolved;
      if (resolved === undefined && expression.rootExt && expression.name === 'targetSdkVersion' && reactNativeTargetSdk) {
        return reactNativeTargetSdk;
      }
    }
    return label;
  };
}
