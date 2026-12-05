import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { accountRows, connectAccount, initAccounts } from "../accounts.js";
import { activeAccounts, inspectAccounts, PUBLISHER_SCOPE, readRegistry, registryPath, resolveAccount, YOUTUBE_SCOPES } from "#core/project-accounts.js";

let home: string;
let a: string;
let b: string;
const idA = "UC" + "a".repeat(22);
const idB = "UC" + "b".repeat(22);
const file = (dir: string) => path.join(dir, ".mimi-seed.json");
function login(profile: string, id?: string, scope = id ? YOUTUBE_SCOPES[0] : PUBLISHER_SCOPE) {
  const tokens = { refresh_token: "example-refresh", accountEmail: "creator@example.com", scope,
    youtubeChannel: id ? { id, title: "Example" } : undefined };
  fs.writeFileSync(path.join(home, ".mimi-seed", "google-profiles", profile + ".json"),
    JSON.stringify({ tokens, credentials: { clientId: "example-client", clientSecret: "example-private" } }));
}
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mimi-accounts-"));
  a = path.join(home, "one");
  b = path.join(home, "two");
  for (const dir of [a, b, path.join(home, ".mimi-seed", "google-profiles")]) fs.mkdirSync(dir, { recursive: true });
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

describe("프로젝트별 Google 계정", () => {
  it("같은 이메일과 이름의 채널도 ID로 분리하고 하위 폴더에서 선택한다", () => {
    login("first", idA);
    login("second", idB);
    connectAccount(["youtube", "--profile", "first", "--as", "studio"], a, home);
    connectAccount(["youtube", "--profile", "second"], b, home);
    const one = activeAccounts(path.join(a, "src"));
    expect(resolveAccount("youtube", {}, one, home)?.channelId).toBe(idA);
    expect(resolveAccount("youtube", {}, activeAccounts(b), home)?.channelId).toBe(idB);
    expect(() => resolveAccount("youtube", { channelId: idB }, one, home)).toThrow();
    expect(() => resolveAccount("youtube", { profile: "second" }, one, home)).toThrow();
    expect(accountRows(home)).toHaveLength(2);
    expect(accountRows(home).join()).toContain(idB);
    expect(fs.readFileSync(file(a), "utf8")).not.toMatch(/first|@|example-private|example-refresh/);
    expect(fs.readFileSync(registryPath(home), "utf8")).not.toMatch(/example-private|example-refresh/);
    expect(() => connectAccount(["youtube", "--profile", "second", "--as", "studio"], b, home)).toThrow();
    login("first", idB);
    expect(inspectAccounts(one, home)[0].error).toBeTruthy();
  });

  it("기존 설정을 유지하고 패키지, 권한, 별칭을 검증한다", () => {
    fs.writeFileSync(file(a), JSON.stringify({ socialProfiles: { instagram: "demo" } }));
    initAccounts(a);
    login("release");
    const args = ["playconsole", "--profile", "release", "--package", "com.example.app"];
    connectAccount(args, a, home);
    connectAccount(args, a, home);
    expect(JSON.parse(fs.readFileSync(file(a), "utf8")).socialProfiles.instagram).toBe("demo");
    expect(inspectAccounts(activeAccounts(a), home)[0].error).toBe("");
    expect(() => resolveAccount("playstore", { packageName: "com.example.other" }, activeAccounts(a), home)).toThrow();
    expect(readRegistry(home).playstore?.release.email).toBe("creator@example.com");
    login("release", undefined, "unrelated");
    expect(inspectAccounts(activeAccounts(a), home)[0].error).toBeTruthy();
    expect(() => connectAccount(args, b, home)).toThrow();
    expect(fs.existsSync(file(b))).toBe(false);
  });

  it("깊은 경로에서도 같은 저장소의 설정을 유지하고 중첩 저장소는 분리한다", () => {
    login("studio", idA);
    connectAccount(["youtube", "--profile", "studio"], a, home);
    const sub = path.join(a, ...Array<string>(12).fill("src"));
    fs.mkdirSync(sub, { recursive: true });
    initAccounts(sub);
    expect(fs.existsSync(file(sub))).toBe(false);
    expect(activeAccounts(sub).youtube?.channelId).toBe(idA);
    fs.writeFileSync(path.join(sub, ".git"), "gitdir: ../example");
    expect(activeAccounts(sub)).toEqual({});
    initAccounts(sub);
    expect(fs.existsSync(file(sub))).toBe(true);
  });

  it("동시 연결은 저장 중인 설정을 덮어쓰지 않고 로그인 파일의 불완전한 정보도 거절한다", () => {
    login("studio", idA);
    const args = ["youtube", "--profile", "studio"];
    const lock = registryPath(home) + ".lock";
    fs.mkdirSync(lock);
    expect(() => connectAccount(args, a, home)).toThrow(/lock/);
    expect(fs.existsSync(file(a))).toBe(false);
    expect(fs.existsSync(registryPath(home))).toBe(false);
    fs.rmdirSync(lock);
    const loginFile = path.join(home, ".mimi-seed", "google-profiles", "studio.json");
    const { tokens } = JSON.parse(fs.readFileSync(loginFile, "utf8"));
    fs.writeFileSync(loginFile, JSON.stringify({ tokens }));
    expect(() => connectAccount(args, a, home)).toThrow();
    expect(fs.existsSync(lock)).toBe(false);
  });

  it("일반 파일이 아닌 설정을 무시하거나 덮어쓰지 않는다", () => {
    fs.mkdirSync(file(a));
    expect(() => activeAccounts(a)).toThrow();
    expect(() => initAccounts(a)).toThrow();
    expect(fs.statSync(file(a)).isDirectory()).toBe(true);
  });

  it("깨진 설정이나 검증되지 않은 채널로 연결하지 않는다", () => {
    initAccounts(a);
    expect(activeAccounts(a)).toEqual({});
    login("test", undefined, YOUTUBE_SCOPES[0]);
    const args = ["youtube", "--profile", "test"];
    expect(() => connectAccount(args, a, home)).toThrow();
    expect(() => connectAccount(["youtube", "--profile", "../x"], a, home)).toThrow();
    login("test", idA);
    for (const bad of ["{", '{"googleProfiles":{"youtube":{"profile":"test"}}}', '{"googleProfiles":{"typo":{}}}']) {
      fs.writeFileSync(file(a), bad);
      expect(() => connectAccount(args, a, home)).toThrow();
      expect(fs.readFileSync(file(a), "utf8")).toBe(bad);
    }
    fs.writeFileSync(registryPath(home), "{");
    expect(() => connectAccount(args, b, home)).toThrow();
  });
});
