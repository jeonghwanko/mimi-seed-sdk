// Recognise Gradle targetSdk uses and preserve their source positions for the report.
import { blankComments, maskStrings } from '../gradle-text.js';
import type { TargetSdkToken } from './types.js';
import { enclosingBlocks, statementEnd } from './util.js';

/** Blocks whose `targetSdk` is a different property (lint's and the test runner's), not the app's. */
const OTHER_TARGET_SDK_BLOCKS = new Set(['lint', 'lintOptions', 'testOptions']);

export interface ScannedToken {
  index: number;
  line: number;
  kind: TargetSdkToken['kind'];
  expression?: string;
  release?: number;
  block?: boolean;
  /** The receiver chain written before the token (`android.defaultConfig.`). */
  chain?: string;
}

/** After this on the same line (the last code before a token or its receiver chain), the token is a value being read. */
const READ_CONTEXT = /(?:[=(,+\-*/%<!&|?:[~^]|(?<!-)>|\b(?:return|println|print|assert|logger\.\w+|in|is|as))[ \t]*$/;

/** A previous line ending in one of these continues into the token's line as an argument or right-hand side. */
const ARGUMENT_CONTINUATION = /[=(,[][ \t]*\n\s*$/;

/** A previous line ending in an operator: the token's line may be the rest of an expression the scanner cannot see. */
const OPERATOR_CONTINUATION = /(?:[+\-*/%<!&|?:~^]|(?<!-)>)[ \t]*\n\s*$/;

/** A receiver chain that ends at an extra-properties object (`ext.`, `rootProject.extra.`, `extensions.extraProperties.`). */
const EXTRA_RECEIVER = /(?:^|\.)\s*(?:ext|extra|extraProperties)\s*\.\s*$/;

/**
 * Every `targetSdk`, `targetSdkVersion`, `setTargetSdk(Version)` token of a script, classified.
 *
 * Code tokens (outside strings and comments): assignments — `targetSdk 36` / `targetSdkVersion 36` (Groovy, also
 * after a receiver chain such as `android.defaultConfig.` or `p.android.defaultConfig.`), `targetSdk = x`,
 * `targetSdkVersion(x)` and `setTargetSdkVersion(x)` with balanced parentheses, `targetSdk { version = release(36) }`.
 * Definitions: extra properties (`ext.targetSdkVersion = 36`, inside `ext { }`) and locals (`def`/`val`/`var`).
 * Reads: the token on a right-hand side, in a condition, or as an argument. `other`: lint's and the test runner's own
 * `targetSdk` (`lint { targetSdk 34 }`, `testOptions.targetSdk`). Anything else is `unknown`: a named argument or map
 * key (`f(targetSdk = 33)`, `setProperties(targetSdk: 33)`), `++` / `--` / compound assignment (`targetSdk -= 3`,
 * also on `ext.`), a `targetSdk { … }` block other than `version = release(n)`, a bare statement.
 *
 * String-keyed tokens (`"targetSdk"` / `'targetSdkVersion'` literals): `defaultConfig.setProperty('targetSdk', 33)`,
 * `defaultConfig['targetSdk'] = 33`, `defaultConfig."targetSdk" = 33` are `unknown`; the same keys on an
 * extra-properties receiver (`ext['targetSdkVersion'] = 36`, `extra["targetSdk"]`, `setProperty('targetSdkVersion',
 * 36)` on the project) are definitions or reads.
 */
export function targetSdkTokens(text: string): ScannedToken[] {
  // Unity template placeholders (`**TARGETSDKVERSION**`) read as names, not as `*` operators.
  const masked = maskStrings(text).replace(/\*\*[A-Z0-9_]+\*\*/g, (placeholder) => '_'.repeat(placeholder.length));
  const code = blankComments(text);
  const result: ScannedToken[] = [];
  const lineOf = (index: number) => masked.slice(0, index).split('\n').length;
  const pattern = /(?<![\w$])(?:setTargetSdk(?:Version)?|targetSdk(?:Version)?)\b/g;
  let consumed = -1;
  for (let match = pattern.exec(masked); match; match = pattern.exec(masked)) {
    if (match.index < consumed) continue;
    const token = match;
    const setter = token[0].startsWith('set');
    const line = lineOf(token.index);
    const chain = masked.slice(Math.max(0, token.index - 200), token.index)
      .match(/((?:[A-Za-z_$][\w$]*\s*(?:\(\s*\))?\s*\??\.\s*)*)$/)?.[1] ?? '';
    const before = masked.slice(Math.max(0, token.index - chain.length - 200), token.index - chain.length);
    const readContext = (READ_CONTEXT.test(before) || ARGUMENT_CONTINUATION.test(before)) && !/(?:\+\+|--)\s*$/.test(before);
    const afterStart = token.index + token[0].length;
    const after = masked.slice(afterStart, afterStart + 200);
    const extraReceiver = EXTRA_RECEIVER.test(chain);
    const parent = enclosingBlocks(masked, token.index).at(-1)?.opener ?? '';
    const inExtBlock = chain === '' && ['ext', 'extra'].includes(parent);
    const push = (row: Omit<ScannedToken, 'index' | 'line'>) => result.push({ index: token.index, line, chain, ...row });

    // `targetSdk++`, `--ext.targetSdkVersion`, `targetSdk -= 3`: a computed change the scanner does not evaluate.
    // After a line ending in an operator, the token may be part of an expression: also not a shape it models.
    if (/(?:\+\+|--)\s*$/.test(before) || (!readContext && OPERATOR_CONTINUATION.test(before)) || /^\s*(?:\+\+|--|(?:[-+*/%&|^]|<<|>>>?)=)/.test(after)) {
      push({ kind: 'unknown', expression: `${chain}${token[0]}${after.match(/^\s*(?:\+\+|--|\S+=)/)?.[0] ?? ''}`.trim() });
      continue;
    }
    if (chain === '' && /\b(?:def|val|var)\s+$/.test(before)) {
      push({ kind: 'define' });
      continue;
    }
    // lint's and the test runner's targetSdk are other properties.
    if (OTHER_TARGET_SDK_BLOCKS.has(chain === '' ? parent : '') || /(?:^|\.)\s*(?:lint|lintOptions|testOptions)\s*\.\s*$/.test(chain)) {
      push({ kind: 'other' });
      continue;
    }
    const assigned = /^\s*=(?!=)\s*/.exec(after);
    if (assigned) {
      const start = afterStart + assigned[0].length;
      const end = statementEnd(masked, start);
      consumed = end;
      if (extraReceiver || inExtBlock) push({ kind: 'define' });
      // `f(targetSdk = 33)` (a named argument of some function) or `x = targetSdk = 33`: not a shape it models.
      else if (setter || readContext) push({ kind: 'unknown' });
      else push({ kind: 'assign', expression: code.slice(start, end).trim() });
      continue;
    }
    // `fun configure(targetSdk: Int)`: a parameter declaration. `setProperties(targetSdk: 33)`: a map key — unknown.
    if (/^\s*:(?!:)/.test(after) && !/\?\s*$/.test(before)) {
      push({ kind: /[(,]\s*$/.test(before) && /^\s*:\s*[A-Z][\w.<>?]*\s*[,)=]/.test(after) ? 'define' : 'unknown' });
      continue;
    }
    if (/^\s*\(/.test(after)) {
      const open = masked.indexOf('(', afterStart);
      const end = statementEnd(masked, open + 1);
      consumed = end + 1;
      if (readContext) push({ kind: 'read' });
      else if (masked[end] === ')' && code.slice(open + 1, end).trim() && !extraReceiver) {
        push({ kind: 'assign', expression: code.slice(open + 1, end).trim() });
      } else push({ kind: 'unknown' });
      continue;
    }
    if (/^\s*\{/.test(after)) {
      const release = code.slice(afterStart).match(/^\s*\{\s*version\s*=\s*release\(\s*(\d+)\s*\)\s*\}/);
      push(release
        ? { kind: 'assign', block: true, release: Number.parseInt(release[1], 10), expression: `targetSdk${release[0].trim()}` }
        : { kind: 'unknown', block: true, expression: 'targetSdk { … }' });
      continue;
    }
    const groovy = /^[ \t]+(?=[^\s=}\]),.?:])/.exec(after);
    if (groovy && !setter && !readContext && !/^[ \t]+(?:as|in|is|instanceof)\b/.test(after)) {
      const start = afterStart + groovy[0].length;
      const end = statementEnd(masked, start);
      consumed = end;
      if (extraReceiver || inExtBlock) push({ kind: 'define' });
      else push({ kind: 'assign', expression: code.slice(start, end).trim() });
      continue;
    }
    // `x = android.defaultConfig.targetSdk`, `foo(targetSdk)`, `targetSdk >= 34`, `targetSdk?.let`: a read.
    if (readContext || /^\s*(?:[.)\],?:+\-*/<>!=&|]|\b(?:as|in|is|instanceof)\b)/.test(after)) {
      push({ kind: 'read' });
      continue;
    }
    push({ kind: 'unknown' });
  }

  // String-keyed property access: the key is invisible in masked code, so read it from the literals themselves.
  for (const literal of code.matchAll(/(["'])(targetSdk(?:Version)?)\1/g)) {
    const index = literal.index;
    // Only a literal the lexer reads as a whole string (not text inside a longer string or a template).
    if (masked[index] !== literal[1] || masked[index + literal[0].length - 1] !== literal[1]) continue;
    if (masked.slice(index + 1, index + literal[0].length - 1).trim() !== '') continue;
    const before = masked.slice(Math.max(0, index - 200), index);
    const after = masked.slice(index + literal[0].length, index + literal[0].length + 80);
    const receiverOf = (tail: RegExp) => before.replace(tail, '').match(/((?:[A-Za-z_$][\w$]*\s*(?:\(\s*\))?\s*\??\.\s*)*[A-Za-z_$][\w$]*)\s*$/)?.[1] ?? '';
    const extra = (receiver: string) => /(?:^|\.)\s*(?:ext|extra|extraProperties|properties)\s*$/.test(receiver);
    const assigned = /^\s*\]?\s*=(?!=)/.test(after);
    let kind: TargetSdkToken['kind'] | undefined;
    if (/\bsetProperty\s*\(\s*$/.test(before)) {
      const receiver = before.match(/((?:[A-Za-z_$][\w$]*\s*\.\s*)*)setProperty\s*\(\s*$/)?.[1].replace(/\s/g, '') ?? '';
      // Receiver-less inside `defaultConfig { }` (or any block but ext/extra), Groovy delegates it to that block's
      // object: `setProperty('targetSdk', 33)` there sets the DSL property itself.
      const block = enclosingBlocks(masked, index).at(-1)?.opener;
      const projectLevel = receiver !== '' || block === undefined || ['ext', 'extra'].includes(block);
      kind = projectLevel && /^(?:(?:rootProject|project)\.)?(?:(?:ext|extra)\.)?$/.test(receiver) ? 'define' : 'unknown';
    } else if (/\[\s*$/.test(before)) {
      kind = extra(receiverOf(/\[\s*$/)) ? (assigned ? 'define' : 'read') : 'unknown';
    } else if (/\.\s*$/.test(before)) {
      kind = extra(receiverOf(/\.\s*$/)) ? (assigned ? 'define' : 'read') : 'unknown';
    }
    if (kind) {
      const restStart = index + literal[0].length;
      const restEnd = statementEnd(masked, restStart);
      // Past the call's `)` or the index's `]` to the end of the statement (`['targetSdk'] = 33`).
      const rest = code.slice(restStart, [')', ']'].includes(masked[restEnd]) ? statementEnd(masked, restEnd + 1) : restEnd);
      const statement = `${before.match(/[\w.$]*[[.(]?\s*$/)?.[0] ?? ''}${literal[0]}${rest}`;
      result.push({ index, line: lineOf(index), kind, expression: statement.trim() });
    }
  }
  return result.sort((left, right) => left.index - right.index);
}
