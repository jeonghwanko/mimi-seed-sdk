import path from 'node:path';
import { blankComments } from '../gradle-text.js';
import { displayPath, isWithin } from '../project-path.js';
import type { BillingEvidence } from './types.js';

const BILLING_MODULE = /com\.android\.billingclient:billing(?:-ktx)?/;
export const LITERAL_DEPENDENCY = /com\.android\.billingclient:billing(?:-ktx)?:([0-9]+(?:\.[0-9A-Za-z_-]+){0,3})/g;
export const VARIABLE_DEPENDENCY = /com\.android\.billingclient:billing(?:-ktx)?:\$\{?([A-Za-z_][A-Za-z0-9_.-]*)\}?/g;
const VERSION_ASSIGNMENT = /(?:^|\s)([A-Za-z_][A-Za-z0-9_.-]*)\s*(?:=|:)\s*["']([0-9]+(?:\.[0-9A-Za-z_-]+){0,3})["']/gm;

interface CatalogInfo {
  versions: Map<string, string>;
  libraries: Map<string, { module?: string; version?: string; versionRef?: string }>;
  bundles: Map<string, string[]>;
}

function parseCatalog(text: string): CatalogInfo {
  const versions = new Map<string, string>();
  const libraries = new Map<string, { module?: string; version?: string; versionRef?: string }>();
  const bundles = new Map<string, string[]>();
  let section = '';
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+#.*$/, '').trim();
    if (!line) continue;
    const sectionMatch = line.match(/^\[([^\]]+)]$/);
    if (sectionMatch) {
      section = sectionMatch[1];
      continue;
    }
    if (section === 'versions') {
      const match = line.match(/^([A-Za-z0-9_.-]+)\s*=\s*["']([^"']+)["']/);
      if (match) versions.set(match[1], match[2]);
      continue;
    }
    if (section === 'bundles') {
      const match = line.match(/^([A-Za-z0-9_.-]+)\s*=\s*\[([^\]]*)]/);
      if (match) {
        bundles.set(match[1], [...match[2].matchAll(/["']([^"']+)["']/g)].map((item) => item[1]));
      }
      continue;
    }
    if (section !== 'libraries') continue;
    const shorthand = line.match(/^([A-Za-z0-9_.-]+)\s*=\s*["']([^"']+)["']/);
    if (shorthand) {
      const coordinates = shorthand[2].split(':');
      libraries.set(shorthand[1], {
        module: coordinates.length >= 2 ? `${coordinates[0]}:${coordinates[1]}` : undefined,
        version: coordinates.length >= 3 ? coordinates.slice(2).join(':') : undefined,
      });
      continue;
    }
    const match = line.match(/^([A-Za-z0-9_.-]+)\s*=\s*\{(.+)}\s*$/);
    if (!match) continue;
    const body = match[2];
    const explicitModule = body.match(/module\s*=\s*["']([^"']+)["']/)?.[1];
    const group = body.match(/group\s*=\s*["']([^"']+)["']/)?.[1];
    const name = body.match(/name\s*=\s*["']([^"']+)["']/)?.[1];
    const module = explicitModule ?? (group && name ? `${group}:${name}` : undefined);
    const version = body.match(/(?:^|,)\s*version\s*=\s*["']([^"']+)["']/)?.[1];
    const versionRef = body.match(/version\.ref\s*=\s*["']([^"']+)["']/)?.[1];
    libraries.set(match[1], { module, version, versionRef });
  }
  return { versions, libraries, bundles };
}

function collectVariables(text: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const match of text.matchAll(VERSION_ASSIGNMENT)) result.set(match[1], match[2]);
  return result;
}

function normalizeAlias(alias: string): string {
  return alias.replace(/^libs\./, '').replace(/\./g, '-');
}

function catalogScope(file: string): string {
  const parent = path.dirname(file);
  return path.basename(parent) === 'gradle' ? path.dirname(parent) : parent;
}

function catalogEvidence(file: string, text: string, catalog: CatalogInfo): BillingEvidence[] {
  const rows: BillingEvidence[] = [];
  const add = (alias: string, expression: string) => {
    const lib = catalog.libraries.get(normalizeAlias(alias)) ?? catalog.libraries.get(alias);
    if (!lib?.module || !BILLING_MODULE.test(lib.module)) return;
    // Repeated references count once, but one bundle can include both billing and billing-ktx.
    if (rows.some((row) => row.expression === expression && row.module === lib.module)) return;
    const version = lib.version ?? (lib.versionRef ? catalog.versions.get(lib.versionRef) : undefined);
    rows.push({ file, module: lib.module, version, expression, source: version ? 'version_catalog' : 'unresolved' });
  };
  for (const [expression, alias] of text.matchAll(/\blibs\.bundles\.([A-Za-z0-9_.-]+)/g)) {
    const members = catalog.bundles.get(normalizeAlias(alias)) ?? catalog.bundles.get(alias) ?? [];
    for (const member of members) add(member, expression);
  }
  for (const [expression, alias] of text.matchAll(/\blibs\.([A-Za-z0-9_.-]+)/g)) {
    if (!alias.startsWith('bundles.')) add(alias, expression);
  }
  return rows;
}

/** Append direct dependencies after the IAP evidence, keeping the scan order of the report. */
export function appendGradleEvidence(root: string, texts: ReadonlyMap<string, string>, evidence: BillingEvidence[]): void {
  const catalogs = [...texts.keys()]
    .filter((file) => path.basename(file) === 'libs.versions.toml')
    .map((file) => ({ file, scope: catalogScope(file), info: parseCatalog(texts.get(file) ?? '') }));
  const scripts = new Map<string, { text: string; variables: Map<string, string> }>();
  for (const [file, raw] of texts) {
    if (path.basename(file) === 'libs.versions.toml' || path.basename(file) === 'package.json') continue;
    const text = blankComments(raw);
    scripts.set(file, { text, variables: collectVariables(text) });
  }

  const catalogFor = (file: string): CatalogInfo | undefined => catalogs
    .filter((entry) => isWithin(entry.scope, file))
    .sort((left, right) => right.scope.length - left.scope.length)[0]?.info
    ?? (catalogs.length === 1 ? catalogs[0].info : undefined);

  const variableFor = (file: string, key: string): string | undefined => [...scripts.entries()]
    .filter(([candidate]) => candidate === file || isWithin(path.dirname(candidate), file))
    .sort(([left], [right]) => path.dirname(right).length - path.dirname(left).length)
    .map(([, script]) => script.variables.get(key))
    .find((value) => value !== undefined);

  for (const [file, { text }] of scripts) {
    const relative = displayPath(root, file);
    const catalog = catalogFor(file);

    for (const match of text.matchAll(LITERAL_DEPENDENCY)) {
      evidence.push({
        file: relative,
        module: match[0].slice(0, match[0].lastIndexOf(':')),
        version: match[1],
        source: 'literal',
      });
    }
    for (const match of text.matchAll(VARIABLE_DEPENDENCY)) {
      const version = variableFor(file, match[1]);
      evidence.push({
        file: relative,
        module: match[0].slice(0, match[0].lastIndexOf(':')),
        version,
        expression: match[1],
        source: version ? 'variable' : 'unresolved',
      });
    }
    if (catalog) evidence.push(...catalogEvidence(relative, text, catalog));
    if (BILLING_MODULE.test(text) && !evidence.some((row) => row.file === relative)) {
      evidence.push({
        file: relative,
        module: 'com.android.billingclient:billing',
        expression: 'Billing dependency found but version could not be resolved',
        source: 'unresolved',
      });
    }
  }
}
