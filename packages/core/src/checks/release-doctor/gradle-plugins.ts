// Distinguish applied Android plugins from declarations and references in Gradle scripts.
import { closingBrace, keepStrings, maskStrings, stripGradleComments } from '../gradle-text.js';
import { enclosingBlocks, statementEnd } from './util.js';

// `com.android.application` (not a Maven coordinate such as `com.android.application:…gradle.plugin`), catalog aliases
// (`libs.plugins.android.application`, KMP's `libs.plugins.androidApplication`, a convention alias
// `libs.plugins.myco.android.application`), and buildSrc constants (`id(BuildPlugins.androidApplication)`,
// `id(Plugins.ANDROID_APPLICATION)`).
const ANDROID_APP_PLUGIN_ID = /(?<![\w.:-])com\.android\.application(?![\w.:-])|\blibs\.plugins\.(?:\w+\.)*android[.-]?application\b|\b(?:id|alias)\s*\(?\s*[\w.]*\bandroid[._]?application\b/i;

// Android plugins whose targetSdk does not decide the Play submission: libraries, test modules, KMP libraries.
const ANDROID_LIBRARY_PLUGIN_ID = /(?<![\w.:-])com\.android\.(?:library|test|fused-library|kotlin\.multiplatform\.library)(?![\w.:-])|\blibs\.plugins\.(?:\w+\.)*android[.-]?(?:library|test)\b|\b(?:id|alias)\s*\(\s*["']?[\w.-]*\bandroid[._-]?library\b/i;

// A line that only MENTIONS a plugin id: a query (`hasPlugin`, `withId`, `withPlugin`, `findPlugin`), a collection or
// comparison (`listOf(…)`, `==`, `->` in a `when`), a variable holding the id, a classpath coordinate, or an
// `apply false` declaration. Every other line naming the id applies it — `id(…)` (also split over lines), `alias(…)`,
// `apply plugin:`, `apply { plugin(…) }`, `pluginManager.apply(…)`, `plugins.apply(…)`. A deny-list, so a new way of
// applying the plugin still finds the app.
const PLUGIN_MENTION = /\b(?:hasPlugin|withId|withPlugin|findPlugin|getPlugin|findByName|getByName|listOf|setOf|arrayOf|mutableListOf|mutableSetOf|contains|containsKey|equals|startsWith|endsWith|matches|filter|any|none)\s*\(|[=!]=|->|\bin\s*[[(]|\b(?:def|val|var|const)\s+[A-Za-z_]\w*\s*(?::\s*[\w<>?.]+\s*)?=|\b(?:classpath|implementation|api|compileOnly|runtimeOnly|testImplementation|androidTestImplementation|debugImplementation|releaseImplementation|annotationProcessor|kapt|ksp|lintChecks)\b|\.toDep\(\)|\bpluginId\b|\bid\s*=(?!=)|\bapply\s*\(?\s*false\b/;

/**
 * The call whose argument list encloses `index` in masked code: its name (`id`, `apply`, `listOf`, `[` for a list
 * literal) and where its `(` is, or undefined at statement level (`apply plugin: '…'`, `id '…'`).
 */
function enclosingCall(masked: string, index: number): { name: string; open: number } | undefined {
  let depth = 0;
  for (let cursor = index; cursor >= 0 && cursor > index - 2000; cursor--) {
    const char = masked[cursor];
    if (char === ')' || char === ']') depth++;
    else if (char === '(' || char === '[') {
      if (depth === 0) {
        if (char === '[') return { name: '[', open: cursor };
        const name = masked.slice(Math.max(0, cursor - 80), cursor).match(/([A-Za-z_$][\w$]*)\s*$/)?.[1] ?? '';
        return { name, open: cursor };
      }
      depth--;
    } else if ((char === '{' || char === '}' || char === ';') && depth === 0) {
      return undefined;
    }
  }
  return undefined;
}

/** Calls whose argument applies a plugin: `id(…)`, `alias(…)`, `apply(…)` / `pluginManager.apply(…)` / `plugins.apply(…)`. */
const PLUGIN_APPLYING_CALLS = new Set(['id', 'alias', 'apply']);

function appliesAndroidPlugin(text: string, id: RegExp): boolean {
  // Lexed code with only id-shaped string literals kept: an id inside a longer string (`description = "Applies
  // com.android.application"`) or a comment is never an application.
  const code = keepStrings(text, (literal) => /^(["'])[\w.:-]+\1$/.test(literal));
  const masked = maskStrings(text);
  // Inside `dependencies { … }` an id is a dependency notation (`implementation(plugin(libs.plugins.android.application))`).
  const dependencies = [...masked.matchAll(/\bdependencies\s*\{/g)]
    .map((match) => [match.index, closingBrace(code, match.index + match[0].length - 1)] as const);
  const applyFalseAfter = (from: number) => {
    const end = statementEnd(masked, from);
    const closer = [')', ']'].includes(masked[end]) ? statementEnd(masked, end + 1) : end;
    return /\bapply\s*\(?\s*false\b/.test(masked.slice(from, closer))
      || /^[^\n]*\n\s*\)?\s*(?:version\b[^\n]*?)?\bapply\s*\(?\s*false\b/.test(masked.slice(from, from + 400));
  };
  for (const match of code.matchAll(new RegExp(id.source, `${id.flags.replace('g', '')}g`))) {
    const at = match.index + match[0].length - 1;
    if (dependencies.some(([open, close]) => at > open && (close < 0 || at < close))) continue;
    let call = enclosingCall(masked, at);
    // Bare parentheses only group (`apply plugin: (isApp ? '…' : '…')`): the call around them decides.
    while (call && call.name === '') call = enclosingCall(masked, call.open - 1);
    if (call) {
      // `plugin(…)` applies only as the statement of an `apply { … }` block; inside another call
      // (`implementation(plugin(…))`, `buildConfigField("…", plugin(…))`) it is a mention.
      const outer = enclosingCall(masked, call.open - 1);
      const block = enclosingBlocks(masked, call.open).at(-1)?.opener;
      // A collection applies its ids when it is the map of `apply([plugin: '…'])`, or when it is iterated into
      // `apply` (`['com.android.application', …].each { apply plugin: it }`, `listOf(…).forEach { apply(plugin = it) }`).
      const collection = ['[', 'listOf', 'setOf', 'arrayOf', 'mutableListOf', 'mutableSetOf'].includes(call.name);
      const close = collection ? statementEnd(masked, call.open + 1) : -1;
      // The loop must apply each element unconditionally: `{ apply plugin: it }`, `{ id -> apply(plugin = id) }`.
      const loop = collection
        ? masked.slice(close + 1, close + 300).match(/^\s*\??\.\s*(?:each|forEach|eachWithIndex|forEachIndexed)\s*\{\s*(?:([A-Za-z_$][\w$]*)\s*->\s*)?apply\s*\(?\s*(?:plugin\s*[:=]\s*)?([A-Za-z_$][\w$]*)\b/)
        : null;
      const applies = PLUGIN_APPLYING_CALLS.has(call.name)
        || (call.name === 'plugin' && !outer && block === 'apply')
        || (call.name === 'mapOf' && outer?.name === 'apply')
        || (call.name === '[' && outer?.name === 'apply')
        || (loop !== null && (loop[2] === 'it' || loop[2] === loop[1]));
      if (applies && !applyFalseAfter(at)) return true;
      continue;
    }
    // Statement level (`apply plugin: '…'`, Groovy `id '…'`, a catalog alias in `plugins { }`): judged per statement,
    // so `classpath …; apply plugin: '…'` on one line still applies the plugin.
    const before = code.slice(0, match.index);
    const start = Math.max(before.lastIndexOf('\n'), before.lastIndexOf(';'), before.lastIndexOf('{'), before.lastIndexOf('}')) + 1;
    const statement = code.slice(start, statementEnd(masked, match.index));
    if (applyFalseAfter(at)) continue;
    // A Groovy command call that applies (`id '…' version libs.versions.x.get()`, `id libs.plugins….get().pluginId`,
    // `apply plugin: isApp ? '…' : '…'`, `plugin '…'` in `apply { }`) applies, whatever follows the id.
    if (/^\s*(?:[\w$]+\s*\.\s*)*(?:id|alias|apply|plugin)\b(?!\s*(?:=|->|\.))/.test(statement)) return true;
    if (PLUGIN_MENTION.test(statement) || /\.\s*get\s*\(|\bversion\s*=/.test(statement)) continue;
    return true;
  }
  return false;
}

/** A build script of a Gradle plugin project (convention plugins), not of an app. */
export const GRADLE_PLUGIN_BUILD = /\bgradlePlugin\s*\{|`(?:kotlin-dsl|java-gradle-plugin|groovy-gradle-plugin)`|["'](?:java-gradle-plugin|groovy-gradle-plugin|kotlin-dsl)["']|\bkotlin-dsl\b/;

/** A Gradle plugin project's build script: it builds plugins and applies no Android application plugin itself. */
export function isGradlePluginBuild(text: string): boolean {
  const code = stripGradleComments(text);
  return GRADLE_PLUGIN_BUILD.test(code) && !appliesAndroidAppPlugin(code);
}

/** Applies the Android application plugin — a root `plugins { … apply false }` declaration only makes it available. */
export function appliesAndroidAppPlugin(text: string): boolean {
  return appliesAndroidPlugin(text, ANDROID_APP_PLUGIN_ID);
}

/** Applies an Android library / test plugin and not the application plugin: its targetSdk is not the app's. */
export function appliesOnlyAndroidLibraryPlugin(text: string): boolean {
  return appliesAndroidPlugin(text, ANDROID_LIBRARY_PLUGIN_ID) && !appliesAndroidAppPlugin(text);
}
