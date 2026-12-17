import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import os from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { checkPending, resumeJenkins, runJenkinsBuild, watchJenkinsBuild } from "../deploy-jenkins.js";
import { describeReceipt, journal } from "../deploy-jenkins-state.js";
import { parseArgs } from "../deploy-args.js";

const cfg = { url: "https://ci.example.test", username: "user", token: "unused" };
const platform = "ios";
const job = "folder/mobile";
const sha = "a".repeat(40);
const params = { VERSION_CODE: "21", EXPECTED_GIT_SHA: sha, BUILD_TARGET: platform };
const success = { number: 7, queueId: 88, building: false, result: "SUCCESS" };
const receipt = { run: 7, version: "1.0.0", versionCode: 21, commit: sha, platform, action: "publish",
  internalBuildState: "IN_BETA_TESTING" };
const start = () => runJenkinsBuild(cfg, job, params, platform, async () => {}, true);
const saved = () => journal(cfg, job, platform);
let dir: string;

describe("Jenkins queue and release identity", () => {
  beforeEach(() => {
    dir = mkdtempSync(join(os.tmpdir(), "cli-jenkins-"));
    vi.spyOn(os, "homedir").mockReturnValue(dir);
    vi.useFakeTimers();
    vi.spyOn(process.stdout, "write").mockReturnValue(true);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });
  const trigger = () => new Response(null, { status: 201, headers: { Location: "/queue/item/88/" } });
  it("waits through a 35s queue and three initial 404s, then checks the published version", async () => {
    const now = Date.now();
    let misses = 0;
    const http = vi.fn(async (input: string, options: RequestInit) => {
      if (options.method === "POST") return trigger();
      if (input.includes("/queue/")) return Response.json(Date.now() - now < 35000 ? {} : { executable: { number: 7 } });
      if (input.endsWith("/7/api/json")) return misses++ < 3 ? new Response(null, { status: 404 }) : Response.json(success);
      expect(input).toMatch(/\/7\/artifact\/deployment-ios.json$/);
      return Response.json(receipt);
    });
    vi.stubGlobal("fetch", http);
    const done = start();
    await vi.advanceTimersByTimeAsync(30000);
    expect(saved().read()).toMatchObject({ queue: "88", commit: sha, code: 21 });
    expect(() => checkPending(cfg, job, platform)).toThrow(/pending/);
    await vi.advanceTimersByTimeAsync(50000);
    expect(await done).toEqual({ ok: true, buildNumber: 7 });
    expect(saved().read()).toBeUndefined();
    expect(http.mock.calls.filter(c => c[1].method === "POST")).toHaveLength(1);
  });

  it("resumes an expired queue entry by queueId without posting again", async () => {
    const item = saved().start(params);
    saved().save({ ...item, queue: "88" });
    vi.stubGlobal("fetch", vi.fn(async (url: string, opts: RequestInit) => {
      expect(opts.method).not.toBe("POST");
      if (url.includes("/queue/")) return new Response(null, { status: 404 });
      if (url.includes("tree=builds")) return Response.json({ builds: [{ number: 8, queueId: 89 }, success] });
      return Response.json(url.endsWith("deployment-ios.json") ? receipt : success);
    }));
    expect(parseArgs(["--local", "--ci", "jenkins", "-p", "ios", "--watch-jenkins", "pending"]).watchJenkins).toBe("pending");
    await resumeJenkins(cfg, job, "pending", platform, true);
    expect(saved().read()).toBeUndefined();
  });
  it("blocks another release after a lost trigger response", async () => {
    const post = vi.fn(async () => { throw new TypeError("lost"); });
    vi.stubGlobal("fetch", post);
    await expect(start()).rejects.toThrow();
    await expect(start()).rejects.toThrow();
    expect(post).toHaveBeenCalledTimes(1);
    expect(saved().read()?.commit).toBe(sha);
  });
  it("recognizes cancellation without creating a replacement", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(trigger()).mockResolvedValueOnce(Response.json({ cancelled: true })));
    await expect(start()).rejects.toThrow();
    expect(saved().read()).toBeUndefined();
  });
  it.each([401, 403])("stops on HTTP %s immediately", async status => {
    const get = vi.fn(async () => new Response(null, { status }));
    vi.stubGlobal("fetch", get);
    await expect(watchJenkinsBuild(cfg, job, 7, platform)).rejects.toThrow(String(status));
    expect(get).toHaveBeenCalledTimes(1);
  });
  it("ignores a status that arrives beyond the overall deadline", async () => {
    const startTime = Date.now();
    vi.stubGlobal("fetch", vi.fn(async () => {
      vi.setSystemTime(startTime + 210 * 60_000 + 1);
      return Response.json(success);
    }));
    await expect(watchJenkinsBuild(cfg, job, 7, platform)).rejects.toThrow(/210/);
  });
  it("does not promote a replay, a different platform or verification to a deployment", async () => {
    const expected = { id: "test", code: 21, commit: sha };
    for (const patch of [{ run: 8 }, { action: "verify" }, { platform: "android" }, { versionCode: 22 },
      { internalBuildState: "PROCESSING" }, { commit: "f".repeat(40) }]) {
      expect(() => describeReceipt({ ...receipt, ...patch }, platform, 7, expected)).toThrow();
    }
    expect(describeReceipt({ ...receipt, action: "verify" }, platform, 7)).toContain("verify");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json(success))
      .mockResolvedValueOnce(new Response(null, { status: 404 })));
    await expect(resumeJenkins(cfg, job, 7, platform, true)).rejects.toThrow();
  });
});
