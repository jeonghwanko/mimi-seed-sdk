#!/usr/bin/env node
/**
 * 독립 실행: `npx @yoonion/mimi-seed-mcp mimi-seed-onestore-auth`
 *   또는 패키지 bin `mimi-seed-onestore-auth`
 * CLI 래퍼: `mimi-seed auth onestore`
 * 자격증명을 ~/.mimi-seed/onestore.json (또는 onestore-apps/<clientId>.json)에 저장한다.
 * 액세스 토큰은 발급 직후 메모리에만 두고 디스크에 쓰지 않는다.
 */
import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { Writable } from 'node:stream';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
import { getAccessToken, iapHost } from '../onestore/client.js';
import {
  CLIENT_ID_PATTERN,
  credentialPathForClient,
  defaultCredentialPath,
  getOnestoreCredentials,
  saveOnestoreCredentials,
  type OnestoreEnvironment,
  type OnestoreMarketCode,
} from './onestore-auth.js';
import { catalog } from '#core/lang.js';

const M = catalog(
  {
    usage:
      '사용법: mimi-seed auth onestore [--client-id ID] [--client-secret SECRET] [--package-name PKG] [--env commercial|sandbox] [--market-code MKT_ONE|MKT_GLB] [--legacy-host] [--yes] [--skip-verify]',
    clientIdPrompt: 'client_id (ONEconsole 라이선스 관리의 PID, 2025-03-20 이전 앱은 패키지명)',
    clientSecretPrompt: 'client_secret',
    packagePrompt: '패키지 네임 (선택, getAppVersion 기본값)',
    envPrompt: '환경 [commercial/sandbox]',
    marketPrompt: '마켓 코드 [MKT_ONE/MKT_GLB]',
    clientIdMissing: 'client_id 가 필요합니다.',
    clientIdInvalid: 'client_id 형식이 올바르지 않습니다 (영문, 숫자, ., _, - / 최대 128자).',
    secretMissing: 'client_secret 이 필요합니다.',
    envInvalid: '--env 는 commercial 또는 sandbox 여야 합니다.',
    marketInvalid: '--market-code 는 MKT_ONE 또는 MKT_GLB 여야 합니다.',
    already: (p: string) => `이미 자격증명 파일이 있습니다: ${p}. 덮어쓰려면 --yes 를 붙이세요.`,
    legacySandbox: '샌드박스에서는 --legacy-host 를 사용할 수 없습니다.',
    saved: (p: string) => `저장했습니다: ${p}`,
    verifying: '액세스 토큰을 발급해 자격증명을 확인하는 중…',
    verified: (exp: number, env: string, host: string) =>
      `확인됨 (expires_in=${exp}s, env=${env}, host=${host}). 토큰은 디스크에 저장하지 않습니다.`,
    skippedVerify: '네트워크 확인을 건너뛰었습니다 (--skip-verify). 자격증명 파일만 저장했습니다.',
    failed: (msg: string) => `자격증명 확인에 실패했습니다: ${msg}`,
    next:
      '다음: MCP 도구 onestore_verify_credentials 또는 onestore_get_app_version 으로 동작을 확인하세요. 구매 변경 도구는 confirm: true 가 필요합니다.',
  },
  {
    usage:
      'Usage: mimi-seed auth onestore [--client-id ID] [--client-secret SECRET] [--package-name PKG] [--env commercial|sandbox] [--market-code MKT_ONE|MKT_GLB] [--legacy-host] [--yes] [--skip-verify]',
    clientIdPrompt: 'client_id (PID from ONEconsole License Management; package name for apps before 2025-03-20)',
    clientSecretPrompt: 'client_secret',
    packagePrompt: 'Package name (optional, default for getAppVersion)',
    envPrompt: 'Environment [commercial/sandbox]',
    marketPrompt: 'Market code [MKT_ONE/MKT_GLB]',
    clientIdMissing: 'client_id is required.',
    clientIdInvalid: 'client_id format is invalid (letters, digits, ".", "_", "-"; max 128).',
    secretMissing: 'client_secret is required.',
    envInvalid: '--env must be commercial or sandbox.',
    marketInvalid: '--market-code must be MKT_ONE or MKT_GLB.',
    already: (p: string) => `A credential file already exists at ${p}. Pass --yes to overwrite.`,
    legacySandbox: '--legacy-host is unavailable in the sandbox environment.',
    saved: (p: string) => `Saved ${p}`,
    verifying: 'Issuing an access token to verify the credentials…',
    verified: (exp: number, env: string, host: string) =>
      `Verified (expires_in=${exp}s, env=${env}, host=${host}). The token is not written to disk.`,
    skippedVerify: 'Skipped network verification (--skip-verify). Saved the credential file only.',
    failed: (msg: string) => `Credential verification failed: ${msg}`,
    next: 'Next: try onestore_verify_credentials or onestore_get_app_version. Purchase-changing tools require confirm: true.',
  },
);

function printHelpAndExit(code = 0): never {
  const pkgPath = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'package.json');
  let ver = '';
  try {
    ver = ` ${JSON.parse(readFileSync(pkgPath, 'utf8')).version}`;
  } catch {
    /* bin 위치에서 package.json 을 못 읽을 수 있음 */
  }
  console.log(`mimi-seed-onestore-auth${ver}`);
  console.log(M().usage);
  console.log('');
  console.log('Options:');
  console.log('  --client-id <id>         OAuth client_id (PID)');
  console.log('  --client-secret <secret> OAuth client_secret');
  console.log('  --package-name <pkg>     Optional Android package name');
  console.log('  --env <commercial|sandbox>  API environment (default: commercial)');
  console.log('  --market-code <MKT_ONE|MKT_GLB>  Market (default: MKT_ONE)');
  console.log('  --legacy-host            Use https://apis.onestore.co.kr (pre-renewal apps)');
  console.log('  --yes                    Overwrite an existing credential file');
  console.log('  --skip-verify            Save without calling the token endpoint');
  console.log('  --help, -h               Show this help');
  process.exit(code);
}

async function prompt(rl: ReturnType<typeof createInterface>, label: string, def?: string): Promise<string> {
  const suffix = def ? ` [${def}]` : '';
  const answer = await rl.question(`${label}${suffix}: `);
  const v = answer.trim();
  return v || def || '';
}

function existingPathFor(clientId: string): string | null {
  const perApp = credentialPathForClient(clientId);
  if (existsSync(perApp)) return perApp;
  const def = defaultCredentialPath();
  if (existsSync(def)) {
    try {
      if (getOnestoreCredentials()?.clientId === clientId) return def;
    } catch {
      // The writer preserves an unreadable default and stores the new client separately.
    }
  }
  return null;
}


function parseMarketCode(raw: string, invalid: string): OnestoreMarketCode {
  const v = raw.trim().toUpperCase();
  if (v === 'MKT_ONE' || v === 'MKT_GLB') return v;
  console.error(invalid);
  process.exit(1);
}

async function main(): Promise<void> {
  const m = M();
  let values: Record<string, string | boolean | undefined>;
  try {
    ({ values } = parseArgs({
      args: process.argv.slice(2),
      options: {
        'client-id': { type: 'string' },
        'client-secret': { type: 'string' },
        'package-name': { type: 'string' },
        env: { type: 'string' },
        'market-code': { type: 'string' },
        'legacy-host': { type: 'boolean', default: false },
        yes: { type: 'boolean', default: false },
        'skip-verify': { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (err) {
    console.error((err as Error).message);
    printHelpAndExit(1);
  }
  if (values.help) printHelpAndExit(0);

  const interactive = Boolean(input.isTTY && output.isTTY && (!values['client-id'] || !values['client-secret']));
  let hideInput = false;
  const terminal = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      if (hideInput) callback();
      else output.write(chunk, callback);
    },
  });
  const rl = interactive ? createInterface({ input, output: terminal, terminal: true, historySize: 0 }) : null;
  try {
    const clientId = (
      (values['client-id'] as string | undefined) ??
      (rl ? await prompt(rl, m.clientIdPrompt) : '')
    ).trim();
    if (!clientId) {
      console.error(m.clientIdMissing);
      process.exit(1);
    }
    if (!CLIENT_ID_PATTERN.test(clientId)) {
      console.error(m.clientIdInvalid);
      process.exit(1);
    }

    const dest = existingPathFor(clientId);
    if (dest && !values.yes) {
      console.error(m.already(dest));
      process.exit(1);
    }
    let existing;
    if (dest) {
      try {
        existing = getOnestoreCredentials(clientId);
      } catch {
        // An explicitly approved overwrite can repair a corrupt app file.
      }
    }

    let clientSecret = (values['client-secret'] as string | undefined)?.trim() ?? '';
    if (rl && !clientSecret) {
      output.write(`${m.clientSecretPrompt}: `);
      hideInput = true;
      try {
        clientSecret = await prompt(rl, '');
      } finally {
        hideInput = false;
        output.write('\n');
      }
    }
    if (!clientSecret) {
      console.error(m.secretMissing);
      process.exit(1);
    }

    const envRaw =
      (values.env as string | undefined) ??
      (rl ? await prompt(rl, m.envPrompt, existing?.environment ?? 'commercial') : existing?.environment ?? 'commercial');
    const envNorm = (envRaw || 'commercial').trim().toLowerCase();
    if (envNorm !== 'commercial' && envNorm !== 'sandbox') {
      console.error(m.envInvalid);
      process.exit(1);
    }
    const environment: OnestoreEnvironment = envNorm;
    if (environment === 'sandbox' && values['legacy-host']) {
      console.error(m.legacySandbox);
      process.exit(1);
    }

    const marketRaw =
      (values['market-code'] as string | undefined) ??
      (rl ? await prompt(rl, m.marketPrompt, existing?.marketCode ?? 'MKT_ONE') : existing?.marketCode ?? 'MKT_ONE');
    const marketCode = parseMarketCode(marketRaw || 'MKT_ONE', m.marketInvalid);

    const packageName = (
      (values['package-name'] as string | undefined) ??
      (rl
        ? await prompt(rl, m.packagePrompt, existing?.packageName ?? '')
        : existing?.packageName ?? '')
    ).trim() || undefined;

    const creds = {
      clientId,
      clientSecret,
      environment,
      marketCode,
      packageName,
      legacyHost: environment === 'commercial' && (Boolean(values['legacy-host']) || existing?.legacyHost === true),
    };

    if (!values['skip-verify']) {
      console.error(m.verifying);
      try {
        const token = await getAccessToken(creds, { force: true });
        console.error(m.verified(token.expiresIn, creds.environment, iapHost(creds)));
      } catch (err) {
        console.error(m.failed((err as Error).message));
        process.exit(1);
      }
    } else {
      console.error(m.skippedVerify);
    }

    const saved = saveOnestoreCredentials(creds, { perClient: dest === credentialPathForClient(clientId) });
    console.log(m.saved(saved));
    console.error(m.next);
  } finally {
    rl?.close();
  }
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
