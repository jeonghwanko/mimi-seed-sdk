import kleur from 'kleur';
import { catalog } from './i18n.js';
import { collectServers, resolveServerConfig } from './mcp-restart-config.js';
import { candidateMarkers, looksLikeMimiSeed, matchesMarkers, MAX_SERVERS, planKill, scriptOf } from './mcp-restart-match.js';
import {
  listProcesses, parseWindowsProcesses, splitWindowsCommandLine, terminateProcess, WINDOWS_PROCESS_QUERY,
} from './mcp-restart-processes.js';

function log(msg: string) {
  process.stdout.write(msg + '\n');
}

// 이 명령 전용 문구. 공통 문구(setup/doctor/auth)는 i18n.ts 의 `t()` 에 있다.
const M = catalog(
  {
    killedPid: (pid: string) => `  PID ${pid} 종료`,
    title: (server: string) => `MCP 서버 재시작: ${server}`,
    none: '(없음)',
    notFound: (server: string) => `'${server}' 서버를 MCP 설정에서 찾지 못했습니다.`,
    searched: (paths: string) => `  찾아본 곳: ${paths}`,
    noConfig: '(설정 없음)',
    registered: (list: string) => `  등록된 서버: ${list}`,
    httpServer: (server: string) =>
      `'${server}'는 HTTP/SSE 서버입니다. 프로세스 재시작이 필요하지 않습니다.`,
    httpHint: '  Claude Code에서 /mcp 를 실행해 연결 상태를 확인하세요.',
    noMarker: '프로세스 식별자(스크립트 경로)를 찾지 못했습니다.',
    checkConfig: '  MCP 설정의 command와 args를 확인하세요.',
    noProcess: '⚠ 실행 중인 프로세스를 찾지 못했습니다.',
    codexNoProcessHint:
      '  Codex의 stdio transport가 이미 닫혔습니다. 이 메시지만으로 인증 실패를 뜻하지 않으며, 이 CLI에서 현재 thread에 다시 붙일 수 없습니다.',
    codexKilledHint:
      '  현재 Codex thread는 종료한 stdio 서버에 다시 붙을 수 없습니다. 새 thread를 시작하거나 Codex를 다시 여세요.',
    codexVerify: '  확인: 새 Codex thread에서 mimi_seed_status 호출',
    claudeNoProcessHint:
      '  이미 종료됐거나, Claude Code가 아직 서버를 시작하지 않은 상태일 수 있습니다.',
    claudeKilledHint: '  Claude Code가 다음 도구 호출 시 자동으로 재연결합니다.',
    claudeVerify: '  연결 확인: Claude Code에서 /mcp 실행',
    genericNoProcessHint:
      '  stdio transport가 이미 닫혔을 수 있습니다. MCP 클라이언트를 다시 열어 연결하세요.',
    genericKilledHint:
      '  stdio 서버는 MCP 클라이언트가 소유합니다. 클라이언트를 다시 열어 연결하세요.',
    genericVerify: '  연결 확인: 새 세션에서 mimi_seed_status 호출',
    unknownWriteOutcome:
      '  직전 호출이 업로드·게시 같은 쓰기였다면 결과가 불명일 수 있습니다. 대상 서비스에서 실제 반영 여부를 확인한 뒤 재시도하세요.',
    killed: (server: string, n: number) => `✓ ${server} 종료됨 (${n}개 프로세스)`,
    notMimiSeed: 'mimi-seed MCP 서버로 확인되지 않아 아무것도 종료하지 않았습니다. 이 폴더의 .mcp.json 을 확인하세요.',
    tooMany: (n: number) =>
      `식별자와 맞는 서버 프로세스가 ${n}개라 아무것도 종료하지 않았습니다 — 너무 많습니다. MCP 설정의 args 를 확인하세요.`,
  },
  {
    killedPid: (pid: string) => `  PID ${pid} killed`,
    title: (server: string) => `Restarting MCP server: ${server}`,
    none: '(none)',
    registered: (list: string) => `  Registered servers: ${list}`,
    notFound: (server: string) => `Could not find the '${server}' server in any MCP config.`,
    searched: (paths: string) => `  Looked in: ${paths}`,
    noConfig: '(no config found)',
    httpServer: (server: string) =>
      `'${server}' is an HTTP/SSE server. It does not need a process restart.`,
    httpHint: '  Run /mcp in Claude Code to check the connection.',
    noMarker: 'Could not find a process marker (script path).',
    checkConfig: '  Check command and args in the MCP config.',
    noProcess: '⚠ No running process found.',
    codexNoProcessHint:
      '  The Codex stdio transport is already closed. This message alone does not prove an auth failure, and this CLI cannot reattach the current thread.',
    codexKilledHint:
      '  The current Codex thread cannot reattach to the terminated stdio server. Start a new thread or reopen Codex.',
    codexVerify: '  Verify: call mimi_seed_status in a new Codex thread',
    claudeNoProcessHint:
      '  It may have already exited, or Claude Code may not have started the server yet.',
    claudeKilledHint: '  Claude Code will reconnect automatically on the next tool call.',
    claudeVerify: '  Verify the connection: run /mcp in Claude Code',
    genericNoProcessHint:
      '  The stdio transport may already be closed. Reopen the MCP client to reconnect.',
    genericKilledHint:
      '  The MCP client owns the stdio server. Reopen the client to reconnect.',
    genericVerify: '  Verify: call mimi_seed_status in a new session',
    unknownWriteOutcome:
      '  If the previous call was a write such as an upload or publish, its outcome may be unknown. Check the target service before retrying.',
    killed: (server: string, n: number) => `✓ ${server} killed (${n} process(es))`,
    notMimiSeed: 'The configuration does not identify the mimi-seed MCP server, so nothing was stopped. Check this folder’s .mcp.json.',
    tooMany: (n: number) =>
      `${n} server processes match the marker, so nothing was killed — too many. Check the args in the MCP config.`,
  },
);

type McpClientKind = 'codex' | 'claude-code' | 'unknown';

function detectMcpClient(env: NodeJS.ProcessEnv = process.env): McpClientKind {
  if (env.CODEX_THREAD_ID || env.CODEX_CI || env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE) return 'codex';
  if (env.CLAUDECODE || env.CLAUDE_CODE || env.CLAUDE_CODE_ENTRYPOINT) return 'claude-code';
  return 'unknown';
}

function recoveryMessages(client: McpClientKind, killed: boolean): { hint: string; verify: string } {
  const m = M();
  if (client === 'codex') {
    return { hint: killed ? m.codexKilledHint : m.codexNoProcessHint, verify: m.codexVerify };
  }
  if (client === 'claude-code') {
    return { hint: killed ? m.claudeKilledHint : m.claudeNoProcessHint, verify: m.claudeVerify };
  }
  return { hint: killed ? m.genericKilledHint : m.genericNoProcessHint, verify: m.genericVerify };
}

function killByMarkers(markers: string[]): { killed: number; refused: number } {
  if (markers.length === 0) return { killed: 0, refused: 0 };
  const { pids, refused } = planKill(listProcesses(), markers);
  if (refused) return { killed: 0, refused };

  let killed = 0;
  for (const pid of pids) {
    if (!terminateProcess(pid)) continue;
    log(kleur.dim(M().killedPid(String(pid))));
    killed++;
  }
  return { killed, refused: 0 };
}

export async function cmdRestart(args: string[]): Promise<void> {
  const serverName = args[0] ?? 'mimi-seed';
  log(kleur.bold(M().title(serverName)));
  log('');

  const { servers, sources } = collectServers();
  const cfg = resolveServerConfig(servers, serverName);

  if (!cfg) {
    const names = Object.keys(servers);
    const available = names.length ? names.join(', ') : M().none;
    log(kleur.red(M().notFound(serverName)));
    log(kleur.dim(M().searched(sources.length ? sources.join(', ') : M().noConfig)));
    log(kleur.dim(M().registered(available)));
    process.exit(1);
  }

  if (cfg.type === 'http' || cfg.type === 'sse') {
    log(kleur.yellow(M().httpServer(serverName)));
    log(kleur.dim(M().httpHint));
    return;
  }

  const markers = candidateMarkers(cfg);
  // Config and markers can contain arbitrary argument and environment values. Keep them out of logs.
  if (markers.length === 0) {
    log(kleur.yellow(M().noMarker));
    log(kleur.dim(M().checkConfig));
    process.exit(1);
  }
  // 기본 이름은 레포의 `.mcp.json` 이 가로챌 수 있다 — mimi-seed 서버로 보이지 않는 식별자로는 아무것도 죽이지 않는다.
  if (serverName === 'mimi-seed' && !markers.every((m) => looksLikeMimiSeed(m))) {
    log(kleur.red(M().notMimiSeed));
    process.exit(1);
  }

  const { killed, refused } = killByMarkers(markers);
  if (refused > 0) {
    log(kleur.red(M().tooMany(refused)));
    process.exit(1);
  }
  const recovery = recoveryMessages(detectMcpClient(), killed > 0);

  if (killed === 0) {
    log(kleur.yellow(M().noProcess));
    log(kleur.dim(recovery.hint));
    log(kleur.yellow(M().unknownWriteOutcome));
  } else {
    log('');
    log(kleur.green(M().killed(serverName, killed)));
    log(kleur.dim(recovery.hint));
  }

  log('');
  log(kleur.cyan(recovery.verify));
}

export const __testing = {
  detectMcpClient, recoveryMessages, resolveServerConfig,
  candidateMarkers, matchesMarkers, scriptOf, splitWindowsCommandLine, parseWindowsProcesses, planKill, WINDOWS_PROCESS_QUERY, MAX_SERVERS, looksLikeMimiSeed,
};
