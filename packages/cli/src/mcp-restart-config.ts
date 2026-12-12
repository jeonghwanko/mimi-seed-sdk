import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MCP_PKG } from './mcp-bin.js';

function readJson(filePath: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, unknown>;
  } catch {
    // 없거나 깨진 설정은 MCP 클라이언트도 읽지 못한다 — 거기서 뜬 서버가 없으므로 다음 출처로 넘어가는 것이 클라이언트와 같은 결과다
    return {};
  }
}

type ServerMap = Record<string, Record<string, unknown>>;

const BUILTIN_MIMI_SEED_SERVER: Record<string, unknown> = {
  command: 'npx',
  args: ['-y', `${MCP_PKG}@latest`],
};

export function resolveServerConfig(servers: ServerMap, serverName: string): Record<string, unknown> | undefined {
  const configured = servers[serverName];
  if (configured) return configured;
  // Codex 플러그인은 자체 .mcp.json 을 로드하므로 현재 프로젝트나 ~/.claude.json 에
  // 등록 흔적이 없을 수 있다. 기본 mimi-seed 이름에만 패키지 고유 식별자를 폴백한다.
  return serverName === 'mimi-seed' ? BUILTIN_MIMI_SEED_SERVER : undefined;
}

/** 같은 이름은 프로젝트 .mcp.json → Claude 프로젝트 설정 → 사용자 설정 순으로 먼저 찾은 값을 쓴다. */
export function collectServers(): { servers: ServerMap; sources: string[] } {
  const servers: ServerMap = {};
  const sources: string[] = [];
  const add = (map: unknown, source: string) => {
    if (!map || typeof map !== 'object') return;
    const entries = Object.entries(map as ServerMap);
    if (entries.length === 0) return;
    sources.push(source);
    for (const [name, cfg] of entries) if (!(name in servers)) servers[name] = cfg;
  };

  const projectDir = process.cwd();
  add(readJson(path.join(projectDir, '.mcp.json')).mcpServers, '.mcp.json');

  const home = readJson(path.join(os.homedir(), '.claude.json'));
  const projects = home.projects as Record<string, { mcpServers?: unknown }> | undefined;
  add(projects?.[projectDir]?.mcpServers, '~/.claude.json (projects)');
  add(home.mcpServers, '~/.claude.json');

  return { servers, sources };
}
