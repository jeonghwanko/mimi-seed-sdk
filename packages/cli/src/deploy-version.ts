import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import path from "node:path";
import { lookupProjectManifest, MANIFEST_FILENAME } from "#core/project-manifest.js";
import { ANDROID_VERSION_CODE_MAX } from "./deploy-args.js";
import { gitBinary } from "./git.js";
import { catalog } from "./i18n.js";

// `mimi-seed deploy` owns the store build number: it bumps the number in git, pushes it, and hands it to CI.
// CI only builds and uploads. The project declares where the number lives in `.mimi-seed.json` → release.versionCode.

const M = catalog({
  changed: "Git 동기화 후 배포 대상 또는 버전 설정이 변경됐습니다. 새 계획을 확인하세요.",
  invalidManifest: `프로젝트 ${MANIFEST_FILENAME}을 읽을 수 없습니다. JSON 객체인지 확인하세요.`,
  invalidConfig: `${MANIFEST_FILENAME}의 release.versionCode는 { "file": "<JSON 경로>", "android"?: "<키>", "ios"?: "<키>" } 형식이어야 합니다.`,
  invalidFilePath: `release.versionCode.file은 ${MANIFEST_FILENAME}이 있는 저장소 안의 상대 경로여야 합니다.`,
  unreadableFile: (file: string) => `버전 파일 ${file}을 읽을 수 없습니다. JSON 객체인지 확인하세요.`,
  invalidCurrent: (file: string, key: string) => `${file}의 ${key} 값은 양의 정수여야 합니다.`,
  notIncreasing: (next: number, current: number) => `새 버전 번호 ${next}는 현재 값 ${current}보다 커야 합니다.`,
  tooLarge: (next: number) => `새 버전 번호 ${next}가 허용 범위를 넘습니다.`,
  invalidRef: "버전을 올리려면 --ref에 브랜치 이름을 지정하세요.",
  notWorkTree: (dir: string) => `${dir}은 git 작업 트리가 아닙니다. 버전 번호를 올릴 수 없습니다.`,
  wrongBranch: (current: string, ref: string) => `현재 브랜치(${current})가 --ref(${ref})와 다릅니다. git switch ${ref} 후 다시 실행하세요.`,
  stagedChanges: "스테이징된 변경이 있습니다. 커밋하거나 git restore --staged로 내린 뒤 다시 실행하세요.",
  dirtyFile: (file: string) => `배포 파일 ${file}에 커밋하지 않은 변경이 있습니다. 정리한 뒤 다시 실행하세요.`,
  fetchFailed: (ref: string, detail: string) => `git fetch origin ${ref} 실패: ${detail}`,
  fastForwardFailed: (detail: string) => `origin으로 fast-forward하지 못했습니다: ${detail}`,
  diverged: (ref: string) => `로컬 ${ref}와 origin/${ref}의 기록이 갈라졌습니다. 정리한 뒤 다시 실행하세요.`,
  ahead: (ref: string) => `로컬 ${ref}에 push하지 않은 커밋이 있습니다. 먼저 push하거나 정리한 뒤 다시 실행하세요.`,
  commitFailed: (detail: string) => `버전 커밋 실패 (변경을 되돌렸습니다): ${detail}`,
  pushFailed: (ref: string, detail: string) => `git push origin HEAD:${ref} 실패 — 로컬 버전 커밋을 되돌렸습니다: ${detail}`,
  bumped: (file: string, key: string, next: number, sha: string) => `  버전 ${file} ${key} → ${next} (커밋 ${sha} push 완료)`,
}, {
  changed: "Deployment target or version settings changed during Git synchronization. Review the new plan.",
  invalidManifest: `Cannot read the project ${MANIFEST_FILENAME}. Make sure it is a JSON object.`,
  invalidConfig: `release.versionCode in ${MANIFEST_FILENAME} must be { "file": "<JSON path>", "android"?: "<key>", "ios"?: "<key>" }.`,
  invalidFilePath: `release.versionCode.file must be a relative path inside the repository that holds ${MANIFEST_FILENAME}.`,
  unreadableFile: (file: string) => `Cannot read the version file ${file}. Make sure it is a JSON object.`,
  invalidCurrent: (file: string, key: string) => `${key} in ${file} must be a positive integer.`,
  notIncreasing: (next: number, current: number) => `The new version number ${next} must be greater than the current ${current}.`,
  tooLarge: (next: number) => `The new version number ${next} is out of range.`,
  invalidRef: "Bumping the version requires a branch name in --ref.",
  notWorkTree: (dir: string) => `${dir} is not a git work tree, so the version number cannot be bumped.`,
  wrongBranch: (current: string, ref: string) => `The current branch (${current}) differs from --ref (${ref}). Run git switch ${ref} and retry.`,
  stagedChanges: "There are staged changes. Commit them or unstage with git restore --staged, then retry.",
  dirtyFile: (file: string) => `The deployment file ${file} has uncommitted changes. Clean it up and retry.`,
  fetchFailed: (ref: string, detail: string) => `git fetch origin ${ref} failed: ${detail}`,
  fastForwardFailed: (detail: string) => `Could not fast-forward to origin: ${detail}`,
  diverged: (ref: string) => `Local ${ref} and origin/${ref} have diverged. Reconcile them and retry.`,
  ahead: (ref: string) => `Local ${ref} has unpushed commits. Push or drop them first, then retry.`,
  commitFailed: (detail: string) => `Version commit failed (change reverted): ${detail}`,
  pushFailed: (ref: string, detail: string) => `git push origin HEAD:${ref} failed — the local version commit was undone: ${detail}`,
  bumped: (file: string, key: string, next: number, sha: string) => `  Version ${file} ${key} → ${next} (commit ${sha} pushed)`,
});

export interface VersionBumpConfig {
  /** Directory holding `.mimi-seed.json`; git runs here. */
  root: string;
  /** Version file path as written in the manifest (relative to root, `/`-separated). */
  file: string;
  key: string;
  appVersion?: string;
  storeId?: string;
}

export interface VersionBumpPlan extends VersionBumpConfig {
  current: number;
  next: number;
}

export interface VersionBumpResult extends VersionBumpPlan {
  commit: string;
}

/**
 * Reads `release.versionCode` from the nearest project manifest for `platform`.
 * Returns null when no manifest, no release section, or no key for this platform is configured.
 * A malformed manifest or section fails closed: deploy must not silently skip the bump.
 */
export function resolveVersionBump(platform: "android" | "ios", cwd = process.cwd()): VersionBumpConfig | null {
  const lookup = lookupProjectManifest(cwd);
  if (lookup.state === "missing") return null;
  if (lookup.state === "invalid") throw new Error(M().invalidManifest);
  const release = (lookup.loaded.manifest as { release?: unknown }).release;
  if (release === undefined) return null;
  if (!isPlainObject(release)) throw new Error(M().invalidConfig);
  const names = release.appVersion;
  const stores = release.storeId;
  for (const table of [names, stores]) {
    if (table !== undefined && (!isPlainObject(table) || !Object.keys(table).length ||
        Object.entries(table).some(([name, value]) => !["ios", "android"].includes(name) ||
          typeof value !== "string" || !value.trim() || value !== value.trim()))) throw new Error(M().invalidConfig);
  }
  const section = release.versionCode;
  if (names !== undefined && (!isPlainObject(section) ||
      Object.keys(names as object).some(k => !section[k]))) throw new Error(M().invalidConfig);
  if (stores !== undefined && (!isPlainObject(names) ||
      Object.keys(stores as object).some(k => !names[k]))) throw new Error(M().invalidConfig);
  if (section === undefined) return null;
  if (!isPlainObject(section) || Object.keys(section).some(k => !["file", "android", "ios"].includes(k))) {
    throw new Error(M().invalidConfig);
  }
  const { file } = section;
  if (typeof file !== "string" || !file.trim()) throw new Error(M().invalidConfig);
  for (const name of ["android", "ios"] as const) {
    const value = section[name];
    if (value !== undefined && (typeof value !== "string" || !value.trim())) throw new Error(M().invalidConfig);
  }
  const root = path.dirname(lookup.loaded.filePath);
  resolveInside(root, file);
  const key = section[platform] as string | undefined;
  if (key === undefined) return null;
  if (names === undefined) return { root, file, key };
  if (!isPlainObject(names)) throw new Error(M().invalidConfig);
  const field = names[platform];
  if (field === undefined) return { root, file, key };
  if (typeof field !== "string" || !field.trim() || field === key) throw new Error(M().invalidConfig);
  const appVersion = JSON.parse(readCurrent({ root, file, key }).raw)[field];
  if (typeof appVersion !== "string" || !/^(0|[1-9]\d*)(\.(0|[1-9]\d*)){2}$/.test(appVersion)) throw new Error(M().invalidConfig);
  const storeId = isPlainObject(stores) ? stores[platform] as string | undefined : undefined;
  if (platform === "ios" && storeId && !/^[1-9]\d*$/.test(storeId)) throw new Error(M().invalidConfig);
  return { root, file, key, appVersion, ...(storeId ? { storeId } : {}) };
}

// Check the manifest independently of the working tree's choice to enable a bump.
export function projectRoot(cwd = process.cwd()) {
  const lookup = lookupProjectManifest(cwd);
  return lookup.state === "ok" ? path.dirname(lookup.loaded.filePath) : cwd;
}

export function guardManifest(cwd = process.cwd()) {
  const root = projectRoot(cwd);
  if (!tryGit(root, ["rev-parse", "--show-toplevel"]).ok) return;
  const file = path.join(root, MANIFEST_FILENAME);
  const tracked = tryGit(root, ["ls-files", "--error-unmatch", "--", MANIFEST_FILENAME]).ok;
  if (!tryGit(root, ["diff", "--quiet", "HEAD", "--", MANIFEST_FILENAME]).ok ||
      (!tracked && fs.existsSync(file))) throw new Error(M().dirtyFile(MANIFEST_FILENAME));
}

export function planIdentity(bump: VersionBumpPlan, target: {
  platform: string; ref: string; controller: string; job: string; strict: boolean; appId?: string;
  release?: string; assetsTarget?: string; assetCommit?: string;
}) {
  if (target.release && target.release !== bump.appVersion ||
      (bump.storeId && target.assetsTarget && bump.storeId !== target.assetsTarget)) throw new Error(M().changed);
  const sourceCommit = git(bump.root, ["rev-parse", "HEAD"]).trim();
  const repository = releaseRepository(bump.root, target.ref);
  const { file, key, current, next, appVersion, storeId } = bump;
  const identity = { schema: 1, repository, sourceCommit, file, key, current, next, appVersion, storeId, ...target };
  const planId = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
  return { sourceCommit, planId };
}

/** Current value and the number deploy would use. Local reads only — safe for --dry-run. */
export function planVersionBump(config: VersionBumpConfig, requested?: number): VersionBumpPlan {
  const current = readCurrent(config).value;
  return { ...config, current, next: nextVersion(current, requested) };
}

/**
 * Syncs the branch with origin, writes the next number, commits only the version file, and pushes it.
 * Every precondition is checked before anything changes. A failed push undoes the local commit.
 */
export function applyVersionBump(
  config: VersionBumpConfig,
  opts: { platform: "android" | "ios"; ref: string; requested?: number; sourceCommit?: string; approvedCode?: number; validatePlan?: () => boolean },
): VersionBumpResult {
  const { root } = config;
  const { ref } = opts;
  if (!ref || ref.startsWith("-") || !tryGit(root, ["check-ref-format", `refs/heads/${ref}`]).ok) {
    throw new Error(M().invalidRef);
  }
  if (tryGit(root, ["rev-parse", "--is-inside-work-tree"]).out.trim() !== "true") throw new Error(M().notWorkTree(root));
  const branch = tryGit(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (!branch.ok || branch.out.trim() !== ref) throw new Error(M().wrongBranch(branch.out.trim() || "HEAD", ref));
  if (!tryGit(root, ["diff", "--cached", "--quiet"]).ok) throw new Error(M().stagedChanges);
  const filePath = resolveInside(root, config.file);
  if (tryGit(root, ["status", "--porcelain", "--", filePath]).out.trim()) throw new Error(M().dirtyFile(config.file));

  const checkInputs = () => {
    for (const name of [MANIFEST_FILENAME, config.file]) {
      const tracked = tryGit(root, ["ls-files", "--error-unmatch", "--", name]);
      const clean = tryGit(root, ["diff", "--quiet", "HEAD", "--", name]);
      if (!tracked.ok || !clean.ok) throw new Error(M().dirtyFile(name));
    }
  };
  checkInputs();
  const fetched = tryGit(root, ["fetch", "--quiet", "origin", `refs/heads/${ref}`]);
  if (!fetched.ok) throw new Error(M().fetchFailed(ref, fetched.err));
  const remote = git(root, ["rev-parse", "FETCH_HEAD^{commit}"]).trim();
  const local = git(root, ["rev-parse", "HEAD"]).trim();
  if (opts.sourceCommit && (remote !== opts.sourceCommit || local !== opts.sourceCommit)) throw new Error(M().changed);
  if (remote !== local) {
    const behind = tryGit(root, ["merge-base", "--is-ancestor", local, remote]).ok;
    const ahead = tryGit(root, ["merge-base", "--is-ancestor", remote, local]).ok;
    if (ahead) throw new Error(M().ahead(ref));
    if (!behind) throw new Error(M().diverged(ref));
    const ff = tryGit(root, ["merge", "--ff-only", "--quiet", remote]);
    if (!ff.ok) throw new Error(M().fastForwardFailed(ff.err));
  }

  checkInputs();
  // Never push a version for a different manifest or deliver it to a stale job.
  if ((opts.validatePlan && !opts.validatePlan()) ||
      (remote !== local && !isDeepStrictEqual(resolveVersionBump(opts.platform, root), config))) {
    throw new Error(M().changed);
  }
  // Read after the fast-forward: origin may already carry a newer number.
  const { raw, value: current } = readCurrent(config);
  const next = nextVersion(current, opts.requested);
  const before = git(root, ["rev-parse", "HEAD"]).trim();
  if (opts.sourceCommit && (before !== opts.sourceCommit || next !== opts.approvedCode)) throw new Error(M().changed);
  fs.writeFileSync(filePath, writeVersion(raw, config.key, current, next));

  const committed = tryGit(root, ["commit", "--quiet", "-m",
    `release(${opts.platform}): ${config.key} ${next}`, "--", filePath]);
  if (!committed.ok) {
    restore(root, before, filePath, raw);
    throw new Error(M().commitFailed(committed.err));
  }
  const pushed = tryGit(root, ["push", "--quiet", "origin", `HEAD:refs/heads/${ref}`]);
  if (!pushed.ok) {
    restore(root, before, filePath, raw);
    throw new Error(M().pushFailed(ref, pushed.err));
  }
  const commit = git(root, ["rev-parse", "HEAD"]).trim();
  return { ...config, current, next, commit };
}

// Share a release slot across job names, worktrees and SSH/HTTPS aliases.
export function releaseRepository(root: string, ref: string): string {
  const url = tryGit(root, ["remote", "get-url", "origin"]).out.trim();
  const remote = url.match(/^(?:[\w+.-]+:\/\/(?:[^/]*@)?|[^@/]+@)([^/:]+)[:/](.+)$/);
  const identity = remote
    ? remote[1].toLowerCase() + "/" + remote[2].replace(/[?#].*$/, "").replace(/\/$/, "").replace(/\.git$/, "")
    : path.resolve(root, url || ".");
  return createHash("sha256").update(JSON.stringify([identity, ref])).digest("hex");
}

export function versionBumpMessage(result: VersionBumpResult): string {
  return M().bumped(result.file, result.key, result.next, result.commit.slice(0, 8));
}

/**
 * Replaces only the top-level value so the file keeps its exact formatting. When the key's text cannot be
 * located unambiguously, re-serializes with the file's indentation and trailing newline instead.
 */
export function writeVersion(raw: string, key: string, current: number, next: number): string {
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  const expected = JSON.stringify({ ...parsed, [key]: next });
  const pattern = new RegExp(`(${escapeRegExp(JSON.stringify(key))}\\s*:\\s*)${current}(?![\\d.eE])`, "g");
  const matches = raw.match(pattern);
  if (matches?.length === 1) {
    const replaced = raw.replace(pattern, `$1${next}`);
    try {
      if (JSON.stringify(JSON.parse(replaced)) === expected) return replaced;
    } catch { /* fall through to re-serialization */ }
  }
  const indent = /^[{[]\s*\r?\n([ \t]+)/.exec(raw.trimStart())?.[1] ?? (raw.includes("\n") ? 2 : 0);
  const newline = raw.includes("\r\n") ? "\r\n" : "\n";
  let out = JSON.stringify({ ...parsed, [key]: next }, null, indent);
  if (newline === "\r\n") out = out.replace(/\n/g, "\r\n");
  return /\r?\n$/.test(raw) ? out + newline : out;
}

function nextVersion(current: number, requested?: number): number {
  const next = requested ?? current + 1;
  if (next <= current) throw new Error(M().notIncreasing(next, current));
  if (next > ANDROID_VERSION_CODE_MAX) throw new Error(M().tooLarge(next));
  return next;
}

function readCurrent(config: VersionBumpConfig): { raw: string; value: number } {
  const filePath = resolveInside(config.root, config.file);
  let raw: string;
  let parsed: unknown;
  try {
    raw = fs.readFileSync(filePath, "utf8");
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(M().unreadableFile(config.file));
  }
  if (!isPlainObject(parsed)) throw new Error(M().unreadableFile(config.file));
  const value = parsed[config.key];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new Error(M().invalidCurrent(config.file, config.key));
  }
  return { raw, value };
}

/** Rejects absolute paths and paths (or links) that leave the manifest's directory. */
function resolveInside(root: string, file: string): string {
  if (path.isAbsolute(file) || path.win32.isAbsolute(file) || file.includes("\0")) throw new Error(M().invalidFilePath);
  const resolved = path.resolve(root, file);
  if (!isInside(root, resolved)) throw new Error(M().invalidFilePath);
  if (fs.existsSync(resolved)) {
    let real: string;
    try { real = fs.realpathSync(resolved); } catch { throw new Error(M().invalidFilePath); }
    if (!isInside(fs.realpathSync(root), real)) throw new Error(M().invalidFilePath);
  }
  return resolved;
}

function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function restore(root: string, before: string, filePath: string, raw: string): void {
  // Mixed reset keeps unrelated working-tree edits; the index was clean before the bump.
  tryGit(root, ["reset", "--quiet", before]);
  fs.writeFileSync(filePath, raw);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function git(cwd: string, args: string[]): string {
  const result = tryGit(cwd, args);
  if (!result.ok) throw new Error(`git ${args[0]}: ${result.err}`);
  return result.out;
}

function tryGit(cwd: string, args: string[]): { ok: boolean; out: string; err: string } {
  const bin = gitBinary();
  if (!bin) return { ok: false, out: "", err: "git not found on PATH" };
  try {
    const out = execFileSync(bin, args, {
      cwd, stdio: "pipe", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    }).toString();
    return { ok: true, out, err: "" };
  } catch (error) {
    const stderr = (error as { stderr?: Buffer }).stderr?.toString().trim();
    const stdout = (error as { stdout?: Buffer }).stdout?.toString().trim();
    return { ok: false, out: stdout ?? "", err: stderr || stdout || (error as Error).message };
  }
}
