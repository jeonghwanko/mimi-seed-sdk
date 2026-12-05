import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { writeJsonAtomic } from "#core/atomic-write.js";
import { lookupProjectManifest, MANIFEST_FILENAME, type ProjectManifest } from "#core/project-manifest.js";
import {
  activeAccounts, assertIdentity, inspectAccounts, localLogin, projectAccounts, readRegistry,
  registryPath, PACKAGE_ID, PROFILE_ID, PUBLISHER_SCOPE, YOUTUBE_SCOPES, type Account,
} from "#core/project-accounts.js";
import { catalog } from "./i18n.js";

const M = catalog({
  busy: "다른 연결 작업이 진행 중입니다. 작업이 끝나면 다시 시도하세요. 중단된 작업의 잠금 폴더를 확인하세요.",
  usage: "mimi-seed connect playconsole --profile <id> --package <id> 또는 connect youtube --profile <id> [--as <alias>]",
  invalid: "프로젝트 설정이 손상되었습니다. .mimi-seed.json을 확인하세요.",
  conflict: "다른 계정에 연결된 별칭입니다. --as로 새 별칭을 지정하세요.",
  missing: "로그인 이메일 또는 확인한 채널 ID가 없습니다. mimi-seed auth login --profile <id>로 로그인하세요. YouTube는 --channel <id>를 추가하세요.",
  empty: "연결된 프로필이 없습니다. mimi-seed connect --help를 확인하세요.",
  local: "로컬 로그인과 저장된 권한만 확인합니다. 원격 접근 권한은 확인하지 않습니다.",
  unavailable: "로그인 정보 확인 필요",
}, {
  busy: "Another connect is running. Retry when it finishes. Check for a stale lock directory after an interrupted command.",
  usage: "mimi-seed connect playconsole --profile <id> --package <id> or connect youtube --profile <id> [--as <alias>]",
  invalid: "Invalid project settings. Check .mimi-seed.json.",
  conflict: "This alias is already bound to another account. Choose a new alias with --as.",
  missing: "Missing email or verified channel ID. Run mimi-seed auth login --profile <id>. Add --channel <id> for YouTube.",
  empty: "No profiles connected. See mimi-seed connect --help.",
  local: "Checks local login and stored scopes only. Remote permissions are unverified.",
  unavailable: "Check login",
});

export function initAccounts(cwd: string): void {
  const file = path.join(cwd, MANIFEST_FILENAME);
  const lookup = lookupProjectManifest(cwd);
  if (lookup.state === "invalid") throw new Error(M().invalid);
  if (lookup.state === "missing") {
    writeJsonAtomic(file, { project: path.basename(cwd), googleProfiles: {} });
  }
}

export function connectAccount(args: string[], cwd = process.cwd(), home = os.homedir()): string {
  const { positionals, values } = parseArgs({ args, allowPositionals: true, options: {
    profile: { type: "string" }, as: { type: "string" }, package: { type: "string" },
  } });
  const service = positionals[0] === "playconsole" ? "playstore" : positionals[0];
  const profile = values.profile;
  const alias = values.as ?? profile;
  const pkg = values.package;
  if (positionals.length !== 1 || (service !== "playstore" && service !== "youtube") ||
    !profile || !PROFILE_ID.test(profile) || !alias || !PROFILE_ID.test(alias) ||
    (service === "playstore" ? !pkg || !PACKAGE_ID.test(pkg) : pkg !== undefined)) throw new Error(M().usage);
  // Both files are read-modify-write. Serialize local writers before reading either snapshot.
  const lock = registryPath(home) + ".lock";
  fs.mkdirSync(path.dirname(lock), { recursive: true, mode: 0o700 });
  try {
    fs.mkdirSync(lock, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    throw new Error(M().busy + " " + lock, { cause: error });
  }
  try {
    return saveBinding(service, profile, alias, pkg, cwd, home);
  } finally {
    fs.rmdirSync(lock);
  }
}

function saveBinding(service: "playstore" | "youtube", profile: string, alias: string, pkg: string | undefined,
  cwd: string, home: string): string {
  const lookup = lookupProjectManifest(cwd);
  if (lookup.state === "invalid") throw new Error(M().invalid);
  const file = lookup.state === "ok" ? lookup.loaded.filePath : path.join(cwd, MANIFEST_FILENAME);
  const manifest: ProjectManifest = lookup.state === "ok" ? lookup.loaded.manifest : { project: path.basename(cwd) };
  const bindings = projectAccounts(manifest);
  const login = localLogin(profile, home);
  const account: Account = { profile, email: login.accountEmail };
  if (service === "youtube") {
    if (!login.youtubeChannel) throw new Error(M().missing);
    account.channelId = login.youtubeChannel.id;
    account.channelTitle = login.youtubeChannel.title;
    bindings.youtube = { profile: alias, channelId: account.channelId };
  } else {
    if (!account.email) throw new Error(M().missing);
    bindings.playstore = { profile: alias, packageName: pkg! };
  }
  manifest.googleProfiles = bindings;
  projectAccounts(manifest);
  assertIdentity(service, account, login);
  const registry = readRegistry(home);
  const entries = registry[service] ??= {};
  const previous = Object.hasOwn(entries, alias) ? entries[alias] : undefined;
  if (previous && (previous.profile !== profile || previous.email !== account.email ||
      previous.channelId !== account.channelId)) throw new Error(M().conflict);
  entries[alias] = account;
  writeJsonAtomic(registryPath(home), registry, { mode: 0o600, dirMode: 0o700 });
  writeJsonAtomic(file, manifest, { mode: fs.existsSync(file) ? fs.statSync(file).mode & 0o777 : 0o644 });
  return [file, service, alias, account.channelId ?? pkg].join(" / ");
}

export function accountRows(home = os.homedir()): string[] {
  const root = path.join(home, ".mimi-seed", "google-profiles");
  const registry = readRegistry(home);
  const rows: string[] = [];
  for (const file of fs.existsSync(root) ? fs.readdirSync(root).sort() : []) {
    const profile = file.slice(0, -5);
    if (!file.endsWith(".json") || !PROFILE_ID.test(profile)) continue;
    try {
      const login = localLogin(profile, home);
      const scopes = login.scope!.split(/\s+/);
      for (const service of ["playstore", "youtube"] as const) {
        if (service === "playstore" ? !scopes.includes(PUBLISHER_SCOPE) : !YOUTUBE_SCOPES.some(s => scopes.includes(s))) continue;
        const aliases = Object.entries(registry[service] ?? {}).filter(([, a]) => a.profile === profile).map(([id]) => id);
        const channel = service === "youtube" ? login.youtubeChannel : undefined;
        rows.push([service, login.accountEmail ?? "—", channel?.title, channel?.id, profile, ...aliases.filter(a => a !== profile)].filter(Boolean).join(" / "));
      }
    } catch { rows.push(profile + " / " + M().unavailable); }
  }
  return rows.length ? rows : [M().empty];
}

export function accountStatus(force: boolean): boolean {
  const rows = inspectAccounts(activeAccounts());
  if (!rows.length && !force) return false;
  console.log(rows.length ? M().local : M().empty);
  for (const row of rows) console.log(row.error ? "✗ " + row.label + " — " + row.error : "✓ " + row.label);
  if (rows.some(row => row.error)) process.exitCode = 1;
  return true;
}
