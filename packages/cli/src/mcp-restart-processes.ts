import { execFileSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Windows 명령줄을 argv 로 나눈다 (CommandLineToArgvW 규칙). 첫 원소(프로그램)는 따옴표 안을 그대로 쓰고
 * 역슬래시를 해석하지 않는다. 나머지는 2N 개 역슬래시 + `"` → N 개 + 따옴표 토글, 따옴표 안의 `""` → `"`.
 */
export function splitWindowsCommandLine(line: string): string[] {
  let i = 0;
  let program = '';
  if (line[0] === '"') {
    const close = line.indexOf('"', 1);
    program = close === -1 ? line.slice(1) : line.slice(1, close);
    i = close === -1 ? line.length : close + 1;
  } else {
    while (i < line.length && line[i] !== ' ' && line[i] !== '\t') program += line[i++];
  }
  const argv = [program];
  let current = '';
  let inQuotes = false;
  let hasToken = false;
  for (; i < line.length; i++) {
    const c = line[i];
    if (c === '\\') {
      let n = 0;
      while (line[i + n] === '\\') n++;
      if (line[i + n] === '"') {
        current += '\\'.repeat(Math.floor(n / 2));
        if (n % 2 === 1) current += '"';
        else inQuotes = !inQuotes;
        i += n;
      } else {
        current += '\\'.repeat(n);
        i += n - 1;
      }
      hasToken = true;
    } else if (c === '"') {
      if (inQuotes && line[i + 1] === '"') { current += '"'; i++; }
      else inQuotes = !inQuotes;
      hasToken = true;
    } else if ((c === ' ' || c === '\t') && !inQuotes) {
      if (hasToken) argv.push(current);
      current = '';
      hasToken = false;
    } else {
      current += c;
      hasToken = true;
    }
  }
  if (hasToken) argv.push(current);
  return argv;
}

export type ProcessEntry = { pid: number; argv: string[]; uid?: number };

/** POSIX: `ps` 로 PID · 소유자 · argv 목록. */
function listPosixProcesses(): ProcessEntry[] {
  let out: string;
  try {
    out = execSync('ps -eo pid=,uid=,args=', { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
  } catch {
    // ps 를 못 돌리면 아무 프로세스도 죽이지 않는다(안전 쪽) — noProcess 안내와 수동 재시작 방법이 그대로 나간다
    return [];
  }
  const list: ProcessEntry[] = [];
  for (const row of out.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(row);
    if (m) list.push({ pid: Number(m[1]), uid: Number(m[2]), argv: m[3].split(/\s+/).filter(Boolean) });
  }
  return list;
}

/** Windows 시스템 도구는 절대경로로 — 이름만 주면 현재 폴더(레포)에 놓인 같은 이름 exe 를 먼저 찾는다. */
function systemExe(...segments: string[]): string {
  return path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', ...segments);
}

/**
 * Windows: 모든 프로세스의 PID + 명령줄을 JSON 으로 받는다. 식별자는 PowerShell 에 넘기지 않고
 * 판정은 JS(matchesMarkers)가 한다 — 스크립트가 상수라 주입될 자리가 없다. 비ASCII 경로(한글 사용자
 * 폴더 등)가 깨지지 않게 출력은 UTF-8 로 받는다.
 */
export const WINDOWS_PROCESS_QUERY =
  '[Console]::OutputEncoding = [Text.Encoding]::UTF8; ' +
  'Get-CimInstance Win32_Process | Select-Object ProcessId, CommandLine | ConvertTo-Json -Compress';

/** ConvertTo-Json 은 결과가 하나면 배열이 아니라 객체를 낸다 — 둘 다 받는다. */
export function parseWindowsProcesses(json: string): ProcessEntry[] {
  let parsed: unknown;
  try { parsed = JSON.parse(json); } catch { return []; } // PowerShell 출력이 JSON 이 아니면 대상이 없는 것으로 본다 — 아무것도 죽이지 않고 수동 재시작을 안내한다
  const list: ProcessEntry[] = [];
  for (const row of Array.isArray(parsed) ? parsed : [parsed]) {
    if (!row || typeof row !== 'object') continue;
    const { ProcessId: pid, CommandLine: line } = row as { ProcessId?: unknown; CommandLine?: unknown };
    if (typeof pid === 'number' && Number.isInteger(pid) && typeof line === 'string' && line) {
      list.push({ pid, argv: splitWindowsCommandLine(line) });
    }
  }
  return list;
}

function listWindowsProcesses(): ProcessEntry[] {
  try {
    const out = execFileSync(
      systemExe('WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_PROCESS_QUERY],
      { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 },
    );
    return parseWindowsProcesses(out);
  } catch {
    // PowerShell 을 못 돌리면 아무 프로세스도 죽이지 않는다(안전 쪽) — noProcess 안내와 수동 재시작 방법이 그대로 나간다
    return [];
  }
}

/**
 * 상대경로 스크립트를 풀 때 쓰는 그 프로세스의 작업 폴더. Linux 는 /proc, macOS 는 lsof(절대경로).
 * Windows 는 Win32_Process 에 작업 폴더가 없어 알 수 없다 — 그때 상대경로 프로세스는 고르지 않는다.
 */
export function processCwd(pid: number): string | null {
  try {
    if (process.platform === 'linux') return fs.readlinkSync(`/proc/${pid}/cwd`);
    if (process.platform === 'darwin') {
      const out = execFileSync('/usr/sbin/lsof', ['-a', '-d', 'cwd', '-Fn', '-p', String(pid)], { encoding: 'utf8', stdio: 'pipe' });
      return out.split('\n').find((l) => l.startsWith('n'))?.slice(1) ?? null;
    }
  } catch { /* 이미 끝났거나 권한 없음 */ }
  return null;
}

export function listProcesses(): ProcessEntry[] {
  return os.platform() === 'win32' ? listWindowsProcesses() : listPosixProcesses();
}

export function terminateProcess(pid: number): boolean {
  try {
    if (os.platform() === 'win32') execFileSync(systemExe('taskkill.exe'), ['/F', '/PID', String(pid)], { stdio: 'pipe' });
    else process.kill(pid, 'SIGTERM');
    return true;
  } catch {
    // The process may already have exited since the snapshot.
    return false;
  }
}
