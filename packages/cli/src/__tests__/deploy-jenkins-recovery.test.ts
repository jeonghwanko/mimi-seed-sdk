import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import os from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { clearJenkins, checkPending, resumeJenkins, runJenkinsBuild, watchJenkinsBuild } from "../deploy-jenkins.js";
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
  it("reserves before bump and rejects a competing deployment", () => {
    const first = saved().reserve();
    expect(() => saved().reserve()).toThrow(/pending/);
    expect(saved().read()?.id).toBe(first.id);
    saved().finish(first);
    expect(saved().reserve().phase).toBe("reserved");
  });
  it("preserves a failed upload checkpoint until the same build is verified", async () => {
    const pending = saved().start(params);
    saved().save({ ...pending, queue: "88", run: 7 });
    const upload = { ...receipt, action: "uploaded", buildCommit: sha };
    const retry = { ...receipt, run: 9, action: "verify", buildId: "b", groupId: "g",
      verificationCommit: "c".repeat(40), buildCommit: sha, uploadRun: 7 };
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ ...success, result: "FAILURE" }))
      .mockResolvedValueOnce(Response.json(upload));
    vi.stubGlobal("fetch", fetcher);
    await expect(resumeJenkins(cfg, job, "pending", platform, true)).rejects.toThrow(/ios-assign/);
    expect(saved().read()?.phase).toBe("uploaded");
    expect(() => checkPending(cfg, job, platform)).toThrow(/pending/);
    for (const n of [6, 7]) {
      fetcher.mockResolvedValueOnce(Response.json({ ...success, number: 9 }))
        .mockResolvedValueOnce(Response.json({ ...retry, uploadRun: n }));
      await resumeJenkins(cfg, job, 9, platform, true);
      expect(!!saved().read()).toBe(n === 6);
    }
    expect(fetcher.mock.calls.every(c => !c[1].method)).toBe(true);
  });
  it("checks Jenkins parameters even with no pending record", async () => {
    const actions = [{ parameters: [
      { name: "BUILD_TARGET", value: "ios" }, { name: "VERSION_CODE", value: "21" },
      { name: "EXPECTED_GIT_SHA", value: sha }, { name: "IOS_UPLOAD_TO_TESTFLIGHT", value: true },
    ] }];
    for (const patch of [{ versionCode: 22 }, { commit: "f".repeat(40) }, { action: "verify" }]) {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({ ...success, actions }))
        .mockResolvedValueOnce(Response.json({ ...receipt, ...patch })));
      await expect(resumeJenkins(cfg, job, 7, platform, true)).rejects.toThrow();
    }
  });
  it("recovers a lost trigger response and an expired artifact from Jenkins metadata", async () => {
    const item = saved().start(params);
    saved().save({ ...item, phase: "submitted" });
    const actions = [{ parameters: [{ name: "DEPLOY_REQUEST_ID", value: item.id }] }];
    const status = { ...success, actions, description: "deployment-ios=" + JSON.stringify(receipt) };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({ items: [] }))
      .mockResolvedValueOnce(Response.json({ builds: [status] }))
      .mockResolvedValueOnce(Response.json(status)).mockResolvedValueOnce(new Response(null, { status: 404 })));
    await resumeJenkins(cfg, job, "pending", platform, true);
    expect(saved().read()).toBeUndefined();
  });
  it("requires explicit approval and exact ID to release a stopped request", async () => {
    const item = saved().reserve();
    const argv = ["--local", "--ci", "jenkins", "--platform", "ios", "--clear-jenkins", item.id];
    expect(() => parseArgs(argv)).toThrow();
    expect(parseArgs([...argv, "--yes"]).clearJenkins).toBe(item.id);
    await expect(clearJenkins(cfg, job, platform, item.id)).rejects.toThrow();
    saved().save({ ...item, owner: undefined });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({ items: [] }))
      .mockResolvedValueOnce(Response.json({ builds: [] })));
    await expect(clearJenkins(cfg, job, platform, "other")).rejects.toThrow();
    await clearJenkins(cfg, job, platform, item.id);
    expect(saved().read()).toBeUndefined();
  });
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
