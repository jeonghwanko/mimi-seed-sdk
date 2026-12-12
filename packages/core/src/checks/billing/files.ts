import fs from 'node:fs/promises';
import path from 'node:path';
import { displayPath } from '../project-path.js';

const SKIP_DIRS = new Set([
  '.git',
  '.gradle',
  '.idea',
  'build',
  'dist',
  'node_modules',
  'Pods',
  'DerivedData',
]);

async function walk(root: string, maxDepth = 7): Promise<{ files: string[]; unread: string[] }> {
  const result: string[] = [];
  const unread: string[] = [];
  async function visit(dir: string, depth: number): Promise<void> {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      // 읽지 못한 폴더의 Billing 의존성은 근거에서 빠진다 — unreadPaths 로 돌려줘 pass/not_used 를 unresolved 로 낮춘다
      unread.push(displayPath(root, dir) || '.');
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) await visit(path.join(dir, entry.name), depth + 1);
      } else if (
        entry.isFile()
        && (entry.name === 'build.gradle'
          || entry.name === 'build.gradle.kts'
          || entry.name === 'mainTemplate.gradle'
          || entry.name === 'baseProjectTemplate.gradle'
          || entry.name === 'launcherTemplate.gradle'
          || entry.name === 'libs.versions.toml'
          || entry.name === 'package.json')
      ) {
        result.push(path.join(dir, entry.name));
      }
    }
  }
  await visit(root, 0);
  return { files: result, unread };
}

export async function readBillingProject(projectPath: string) {
  const root = path.resolve(projectPath);
  let rootStat;
  try {
    rootStat = await fs.stat(root);
  } catch {
    throw new Error(`Android project path does not exist or is not readable: ${root}`);
  }
  if (!rootStat.isDirectory()) throw new Error(`Android project path is not a directory: ${root}`);
  const walked = await walk(root);
  const unreadPaths = walked.unread;
  const texts = new Map<string, string>();
  for (const file of walked.files) {
    try {
      texts.set(file, await fs.readFile(file, 'utf8'));
    } catch {
      // 못 읽은 Gradle/package 파일도 미독 폴더와 같다 — 검사 전체를 죽이지 않고 unreadPaths 로 알린다
      unreadPaths.push(displayPath(root, file));
    }
  }
  unreadPaths.sort();
  return { root, texts, unreadPaths };
}
