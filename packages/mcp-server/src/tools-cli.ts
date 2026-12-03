#!/usr/bin/env node
import { createInterface } from 'node:readline';
import { resolveLang, catalog } from '#core/lang.js';
import { printJson } from './lib/cli-args.js';
import { manifestForServer, readToolManifest } from './lib/package-root.js';
import { buildToolMenu, formatToolMenu, lacksSocialServer, selectToolMenu } from './lib/tool-menu.js';
import { resolveToolsets } from './lib/toolsets.js';

const M = catalog(
  { invalid: '목록에서 고른 번호 또는 서비스 ID를 쉼표로 구분해 입력하세요.', prompt: '번호 또는 ID (예 1,2) > ' },
  { invalid: 'Enter menu numbers or service IDs separated by commas.', prompt: 'Numbers or IDs (e.g. 1,2) > ' },
);

async function main(args: string[]) {
  const lang = resolveLang();
  const help = 'mimi-seed tools [--server social] [--select <areas>]';
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    console.log(help);
    return;
  }
  // 메뉴는 한 서버의 도구만 — 소셜 도구는 별도 서버(mimi-seed-social-mcp)라 메인 서버의 MIMI_SEED_TOOLS 에 넣으면 거부된다.
  let server: 'main' | 'social' = 'main';
  if (args[0] === '--server') {
    if (args[1] !== 'social' && args[1] !== 'main') throw new Error(help);
    server = args[1];
    args = args.slice(2);
  }
  if (args.length > 0 && (args.length !== 2 || args[0] !== '--select')) throw new Error(help);

  const manifest = manifestForServer(readToolManifest(), server);
  const selection = resolveToolsets(process.env, manifest);
  for (const warning of selection.warnings) console.error(warning);
  const menu = buildToolMenu(manifest, selection, lang);
  const invalid = M().invalid;

  if (args.length === 2) {
    const selected = selectToolMenu(menu, args[1]);
    if (!selected) throw new Error(invalid);
    await printJson(selected);
    return;
  }

  console.log(formatToolMenu(menu, lang, { pointToSocialServer: lacksSocialServer(manifest) }));
  if (!process.stdin.isTTY || !process.stdout.isTTY || process.env.CI) return;
  const readline = createInterface({ input: process.stdin, output: process.stdout });
  readline.setPrompt(M().prompt);
  readline.on('SIGINT', () => readline.close());
  try {
    readline.prompt();
    for await (const line of readline) {
      if (!line.trim()) return;
      const selected = selectToolMenu(menu, line);
      if (selected) {
        await printJson(selected);
        return;
      }
      console.error(invalid);
      readline.prompt();
    }
  } finally {
    readline.close();
  }
}

void main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
