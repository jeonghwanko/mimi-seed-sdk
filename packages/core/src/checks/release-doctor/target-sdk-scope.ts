// Determine which projects a Gradle block or assignment can configure.
import { blankComments, closingBrace, maskStrings } from '../gradle-text.js';
import type { ScannedToken } from './target-sdk-tokens.js';
import type { ProjectFile } from './types.js';
import { enclosingBlocks, escapeRegExp } from './util.js';

/**
 * Configures another project: settings there are not the enclosing module's own. In a project's own script,
 * `allprojects { … }` includes the project itself; in a library script, an `afterEvaluate` may be another project's
 * (`project(':app').afterEvaluate { … }`).
 */
// The Gradle object (`gradle.`, `project.gradle.`, `this.gradle.`, `getGradle().`) reaches every project.
const GRADLE_OBJECT = String.raw`(?:(?<![.\w$])(?:[A-Za-z_$][\w$]*\s*\.\s*)?(?:gradle|getGradle\s*\(\s*\))\s*\.|(?<![.\w$])configure\s*\()`;

const CROSS_PROJECT_FROM_SELF = new RegExp(String.raw`\b(?:project\s*\(|findProject\s*\(|rootProject\b|subprojects\b)|${GRADLE_OBJECT}`);

const CROSS_PROJECT_FROM_LIBRARY = new RegExp(String.raw`\b(?:project\s*\(|findProject\s*\(|rootProject\b|allprojects\b|subprojects\b|afterEvaluate\b)|${GRADLE_OBJECT}`);

/** Inside a library-only block, a setting that reaches another project (`project(':app')…`, a bare `configure(…)`). */
const LIBRARY_REACH = new RegExp(String.raw`\b(?:project\s*\(|findProject\s*\(|rootProject\b|allprojects\b|subprojects\b)|${GRADLE_OBJECT}`);

/**
 * The full head of the block opened at `open`: the call or condition right before the brace, joined across lines
 * (`if (a ||\n b) {`, `plugins.withId('…') {`, `} else {`).
 */
function blockHead(masked: string, code: string, open: number): string {
  return code.slice(blockHeadStart(masked, open), open).trim();
}

/** Where the head of the block opened at `open` starts (see `blockHead`). */
function blockHeadStart(masked: string, open: number): number {
  let cursor = open - 1;
  while (cursor >= 0 && /\s/.test(masked[cursor])) cursor--;
  if (masked[cursor] === ')') {
    let depth = 0;
    for (; cursor >= 0; cursor--) {
      if (masked[cursor] === ')') depth++;
      else if (masked[cursor] === '(' && --depth === 0) break;
    }
    cursor--;
  }
  // The receiver chain and keyword before it (`project.plugins.hasPlugin`, `if`, `else if`), also when the chain is
  // split over lines (`project.plugins\n    .withId(…)`).
  for (;;) {
    while (cursor >= 0 && /[\w$.?\t ]/.test(masked[cursor])) cursor--;
    if (masked[cursor] === '\n' && /^\s*\??\./.test(masked.slice(cursor + 1, open))) {
      cursor--;
      continue;
    }
    break;
  }
  return cursor + 1;
}

/**
 * A block that runs only for Android library modules: a single positive `withId` / `withPlugin` / `hasPlugin` whose
 * literal argument is a library plugin id. Anything else — `||`, `&&`, `!`, `else`, a ternary, a non-literal id, or
 * the application id — runs for the app too.
 */
const LIBRARY_PLUGIN_ID_LITERAL = String.raw`["']com\.android\.(?:library|test|fused-library|kotlin\.multiplatform\.library)["']`;

/** Receivers that name the project the script is configuring (implicit receivers); any other name is a variable. */
const SELF_RECEIVERS = new Set(['plugins', 'pluginManager', 'project', 'this']);

/**
 * A single positive check that THIS project has a library plugin: `withId` / `withPlugin` / `hasPlugin` with a
 * literal library id, on no receiver or on the project itself (`plugins.`, `project.plugins.`, `pluginManager.`,
 * `this.`, `it.`, or a closure parameter such as `p.plugins.`). A check on another project (`rootProject.plugins…`,
 * `lib.plugins…` where `lib = project(':lib')`) is not. `receiver` is the explicit variable it was written on
 * (`p`, `it`), when there is one.
 */
function selfLibraryCheck(text: string, receivers: Set<string>): { receiver?: string } | undefined {
  const call = text.trim().replace(/\?\./g, '.').replace(/\s*\.\s*/g, '.');
  const match = call.match(new RegExp(`^(?:([A-Za-z_$][\\w$]*)\\.)?(?:project\\.)?(?:(?:plugins|pluginManager)\\.)?(?:withId|withPlugin|hasPlugin)\\s*\\(\\s*${LIBRARY_PLUGIN_ID_LITERAL}\\s*\\)$`));
  if (!match) return undefined;
  const first = match[1];
  if (first === undefined || SELF_RECEIVERS.has(first)) return {};
  return first === 'it' || receivers.has(first) ? { receiver: first } : undefined;
}

/**
 * The ranges of `structure[from, to)` between top-level (outside parentheses and brackets) matches of `separator`
 * (a sticky regular expression). `structure` is the string-masked code, so brackets in strings never count.
 */
function splitRanges(structure: string, from: number, to: number, separator: RegExp): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let depth = 0;
  let start = from;
  for (let cursor = from; cursor < to; cursor++) {
    const char = structure[cursor];
    if (char === '(' || char === '[') depth++;
    else if (char === ')' || char === ']') depth--;
    else if (depth === 0) {
      separator.lastIndex = cursor;
      const match = separator.exec(structure);
      if (match && match.index === cursor && cursor + match[0].length <= to) {
        ranges.push([start, cursor]);
        start = cursor + match[0].length;
        cursor = start - 1;
      }
    }
  }
  ranges.push([start, to]);
  return ranges;
}

/**
 * A condition that holds only for library projects: a conjunction (`&&`, Kotlin infix `and`) with no top-level `||`,
 * `or` / `xor`, `,` alternative, Elvis `?:`, ternary, or `else`, one of whose conjuncts is a single positive library
 * check of this project (`!a && plugins.hasPlugin(lib)` is library-only; `hasPlugin(app) || hasPlugin(lib)` and
 * `!hasPlugin(lib)` are not). `code` keeps the strings (for the library id), `structure` is the same text with
 * strings and comments blanked (for the operators); both are indexed alike, over `[from, to)`.
 */
function libraryOnlyCondition(code: string, structure: string, from: number, to: number, receivers: Set<string>): { receiver?: string } | undefined {
  const text = structure.slice(from, to);
  if (!text.trim()) return undefined;
  // A condition that names the application plugin (`listOf("com.android.application", …).any { … } && lib`) is
  // never treated as library-only.
  if (/com\.android\.application/.test(code.slice(from, to))) return undefined;
  const alternatives = splitRanges(structure, from, to, /\|\||(?<![\w$])(?:or|xor)(?![\w$])|,/y);
  if (alternatives.length > 1 || /\?:|\belse\b/.test(text) || /\?(?![.:])/.test(text.replace(/\?\./g, ''))) return undefined;
  for (const [start, end] of splitRanges(structure, from, to, /&&|(?<![\w$])and(?![\w$])/y)) {
    const found = selfLibraryCheck(code.slice(start, end).trim().replace(/^\((.*)\)$/s, '$1'), receivers);
    if (found) return found;
  }
  return undefined;
}

/** Names the script binds to the Gradle object (`def g = getGradle()`, `val g = project.gradle`): their calls reach every project. */
function gradleAliases(masked: string): string[] {
  return [...masked.matchAll(/\b(?:def|val|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=\s*(?:(?:project|this)\s*\.\s*)?(?:gradle\b|getGradle\s*\(\s*\))/g)].map((match) => match[1]);
}

/** Parameter names declared by the closure / lambda opened at `open` (`p ->`, `Project p ->`, `def p ->`, `p: Project ->`, `p, q ->`). */
function closureParameters(masked: string, open: number): string[] {
  const header = masked.slice(open + 1, open + 160).match(/^\s*([^{}\n;]*?)->/)?.[1];
  if (header === undefined) return [];
  return header.split(',').map((part) => part.replace(/:[^,]*$/, '').trim().match(/([A-Za-z_$][\w$]*)$/)?.[1])
    .filter((name): name is string => Boolean(name));
}

/** Roots a library-only block may configure through: the project's own DSL objects (never another project's variable). */
const LIBRARY_OWN_ROOTS = new Set(['android', 'extensions', 'project', 'this', 'plugins', 'pluginManager', 'defaultConfig', 'ext', 'java', 'kotlin']);

/** True when the token at `index` (with receiver `chain`) configures another project, or sits inside such a block. */
export function crossProjectToken(masked: string, index: number, chain: string, mode: 'self' | 'library'): boolean {
  const base = mode === 'library' ? CROSS_PROJECT_FROM_LIBRARY : CROSS_PROJECT_FROM_SELF;
  const aliases = gradleAliases(masked);
  const pattern = aliases.length === 0 ? base : new RegExp(`${base.source}|\\b(?:${aliases.map(escapeRegExp).join('|')})\\s*\\.`);
  return pattern.test(chain) || pattern.test(statementPrefix(masked, index))
    || enclosingBlocks(masked, index).some((block) => pattern.test(block.head));
}

/** The statement text before `index` (from the last line break, `;`, `{` or `}`): the full receiver of a token. */
function statementPrefix(masked: string, index: number): string {
  const before = masked.slice(Math.max(0, index - 300), index);
  return before.slice(Math.max(before.lastIndexOf('\n'), before.lastIndexOf(';'), before.lastIndexOf('{'), before.lastIndexOf('}')) + 1);
}

/** Index ranges of `subprojects { … }` / `allprojects { … }` blocks (their nested closures included). */
export function everyProjectBlocks(text: string): Array<readonly [number, number]> {
  const masked = maskStrings(text);
  return [...masked.matchAll(/\b(?:subprojects|allprojects)\s*\{/g)]
    .map((opener) => [opener.index, closingBrace(text, opener.index + opener[0].length - 1)] as const)
    .filter(([, close]) => close >= 0);
}

// `plugins.withId('com.android.library') { … }` (or withPlugin / hasPlugin) configures libraries only: those
// settings are inventoried as library settings, never as an app's.
export function libraryOnly(script: ProjectFile, token: ScannedToken): boolean {
  const masked = maskStrings(script.text);
  const code = blankComments(script.text);
  const blocks = enclosingBlocks(masked, token.index);
  // Closure parameters of the enclosing blocks (`subprojects { p -> … }`, `{ Project p -> … }`, `{ p: Project -> … }`):
  // `p.plugins.hasPlugin(…)` checks this project.
  const receivers = new Set(blocks.flatMap((block) => closureParameters(masked, block.open)));
  // `if (…) {`, `else if (…) {`, or the call itself (`plugins.withId('…') {`).
  const headOnly = (open: number) => {
    const start = blockHeadStart(masked, open);
    const head = code.slice(start, open).trim();
    const conditionOpen = head.match(/^(?:else\s+)?if\s*\(/);
    if (!conditionOpen) return selfLibraryCheck(head, receivers);
    const from = start + code.slice(start, open).indexOf('(') + 1;
    const to = masked.lastIndexOf(')', open);
    return to > from ? libraryOnlyCondition(code, masked, from, to, receivers) : undefined;
  };
  // A subject-less Kotlin `when { cond -> … }` branch. FAIL-CLOSED: the condition starts where the previous branch
  // clearly ended (a line with `->` or ending in `}`, or the `when {` line with nothing after the brace); any
  // other preceding line — a comment-separated or blank-separated continuation, an infix `or`, anything unexpected
  // — is read as part of the condition, which then counts for the app.
  const branchOnly = (at: number) => {
    const lineStart = masked.lastIndexOf('\n', at - 1) + 1;
    const arrow = masked.slice(lineStart, at).lastIndexOf('->');
    if (arrow < 0) return undefined;
    const end = lineStart + arrow;
    // The arrow must belong to this branch: nothing that ends a statement or block between it and `at`.
    if (/[;}]/.test(masked.slice(end + 2, at))) return undefined;
    const when = enclosingBlocks(masked, end).at(-1);
    if (!when || blockHead(masked, code, when.open) !== 'when') return undefined;
    // The `when` must enclose `at` (a `when { … }` already closed earlier on the line is not this branch).
    if (!enclosingBlocks(masked, at).some((block) => block.open === when.open)) return undefined;
    let start = Math.max(lineStart, when.open + 1);
    // The arrow's own line may hold the end of an earlier branch before the condition.
    if (/->|[;}]/.test(masked.slice(start, end))) return undefined;
    for (let guard = 0; guard < 200; guard++) {
      const lines = masked.slice(when.open + 1, start).split('\n');
      let offset = when.open + 1;
      const starts = lines.map((line) => {
        const here = offset;
        offset += line.length + 1;
        return here;
      });
      let index = lines.length - 1;
      while (index >= 0 && !lines[index].trim()) index--;
      if (index < 0) break;
      const previous = lines[index].trim();
      const operatorEnd = /(?:\|\||&&|[,(!.|&]|\?:|\?\.|(?<![\w$])(?:or|and|xor))$/.test(previous);
      if (!operatorEnd && (previous.includes('->') || previous.endsWith('}'))) break;
      start = starts[index];
    }
    return libraryOnlyCondition(code, masked, start, end, receivers);
  };
  let library: { index: number; receiver?: string } | undefined;
  blocks.some((block, index) => {
    const found = headOnly(block.open) ?? branchOnly(block.open);
    if (found) library = { index, receiver: found.receiver };
    return Boolean(found);
  });
  // A `when` branch without braces: `plugins.hasPlugin("com.android.library") -> android.defaultConfig.targetSdk = 30`.
  if (!library) {
    const found = branchOnly(token.index);
    if (found) library = { index: blocks.length, receiver: found.receiver };
  }
  if (!library) return false;
  // Inside it, a setting that reaches another project (`project(':app').android…`, `p.gradle.…`, a Gradle-object
  // alias) configures that project.
  const reach = new RegExp(`${LIBRARY_REACH.source}${gradleAliases(masked).map((name) => `|\\b${escapeRegExp(name)}\\s*\\.`).join('')}`);
  const heads = blocks.slice(library.index + 1).map((block) => block.head);
  if (reach.test(token.chain ?? '') || reach.test(statementPrefix(masked, token.index)) || heads.some((head) => reach.test(head))) return false;
  // A check on one project must configure that same project: `it.plugins.hasPlugin(lib)` guarding `self.android…`
  // or `q.android…` is about another project.
  if (library.receiver !== undefined) {
    const roots = [token.chain ?? '', statementPrefix(masked, token.index), ...heads]
      .map((text) => text.trim().match(/^([A-Za-z_$][\w$]*)\s*\??\./)?.[1])
      .filter((root): root is string => Boolean(root));
    if (roots.some((root) => root !== library!.receiver && !LIBRARY_OWN_ROOTS.has(root))) return false;
  }
  return true;
}
