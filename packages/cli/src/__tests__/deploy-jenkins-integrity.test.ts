import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import os from "node:os";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { journal } from "../deploy-jenkins-state.js";
import { resumeJenkins } from "../deploy-jenkins.js";

const cfg = { url: "https://ci.example.test", username: "user", token: "unused" };
const job = "mobile";
const sha = "a".repeat(40);
const params = { BUILD_TARGET: "ios", IOS_UPLOAD_TO_TESTFLIGHT: "true", VERSION_CODE: "21", EXPECTED_GIT_SHA: sha };
const actions = (values: Record<string, string>) => [{ parameters: Object.entries(values).map(([name, value]) => ({ name, value })) }];
const upload = { platform: "ios", versionCode: 21, version: "1.0.0", buildCommit: sha, run: 7,
  action: "uploaded", accepted: true, appId: "app", groupId: "internal", buildId: "build" };
const published = { ...upload, uploadRun: 7, action: "publish", commit: sha, internalBuildState: "IN_BETA_TESTING" };
const verified = { ...published, commit: undefined, run: 9, action: "verify", verificationCommit: "b".repeat(40) };
const recovery = { number: 9, building: false, result: "SUCCESS", actions: actions({ PLATFORM: "ios-assign", UPLOAD: "false" }) };
const slot = () => journal(cfg, job, "ios");
const watch = (n: number) => resumeJenkins(cfg, job, n, "ios", true);
const absent = () => new Response(null, { status: 404 });
let dir: string;
describe("Jenkins retained evidence and journal isolation", () => {
  beforeEach(() => {
    dir = mkdtempSync(join(os.tmpdir(), "cli-evidence-"));
    vi.spyOn(os, "homedir").mockReturnValue(dir);
    vi.spyOn(process.stdout, "write").mockReturnValue(true);
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    rmSync(dir, { recursive: true, force: true });
  });
  it("isolates a damaged journal while protecting the job and its other platform job", () => {
    slot().reserve("repo/main");
    writeFileSync(slot().file, "{");
    expect(() => slot().reserve("repo/main")).toThrow();
    expect(() => journal(cfg, "sibling", "android").reserve("repo/main")).toThrow();
    const other = journal(cfg, "elsewhere", "android");
    expect(other.reserve("another/main").phase).toBe("reserved");
    expect(readFileSync(slot().file, "utf8")).toBe("{");
  });
  it("rejects stale same-ID writes, releases and identifier changes", () => {
    const current = slot().start(params);
    const stale = slot().read()!;
    slot().save({ ...current, phase: "uploaded", buildId: "newer" });
    expect(() => slot().save({ ...stale, phase: "uploaded", buildId: "older" })).toThrow();
    expect(() => slot().finish(stale)).toThrow();
    expect(() => slot().save({ ...slot().read()!, buildId: "other" })).toThrow();
    expect(slot().read()?.buildId).toBe("newer");
  });

  it.each(["lost", "uncertain", "accepted", "success", "conflict", "pruned", "pruned-bad", "pruned-missing"])(
    "reconciles recovery against independent evidence (%s)", async mode => {
      const item = slot().start(params);
      slot().save({ ...item, queue: "88", run: 7, phase: "uncertain" });
      const original = { number: 7, building: false, queueId: 88, actions: actions({ ...params, DEPLOY_REQUEST_ID: item.id }),
        result: ["success", "conflict"].includes(mode) ? "SUCCESS" : "FAILURE" };
      const get = vi.fn(async (url: string) => {
        if (url.endsWith("/9/api/json")) return Response.json(recovery);
        if (url.endsWith("/9/artifact/deployment-ios.json")) return Response.json(verified);
        if (url.endsWith("/7/api/json")) return mode.startsWith("pruned") ? absent() : Response.json(original);
        if (url.endsWith("/7/artifact/deployment-ios.json")) return Response.json(mode === "conflict" ? { ...published, buildId: "other" } : published);
        if (url.endsWith("/7/artifact/upload-ios.json")) return mode === "lost" ? absent() : Response.json(mode === "uncertain"
          ? { ...upload, action: "uncertain", accepted: false, buildId: undefined } : upload);
        if (url.endsWith("binding-ios.json")) return mode === "pruned-missing" ? absent() : Response.json({ ...upload,
          requestId: mode === "pruned-bad" ? "wrong" : item.id,
          accepted: ["lost", "uncertain"].includes(mode) ? undefined : true });
        if (url.includes("tree=builds")) return Response.json({ builds: [] });
        if (url.includes("/queue/api")) return Response.json({ items: [] });
        throw new Error(url);
      });
      vi.stubGlobal("fetch", get);
      const done = watch(9);
      if (["success", "accepted", "pruned"].includes(mode)) {
        await done;
        expect(slot().read()).toBeUndefined();
      } else {
        await expect(done).rejects.toThrow(mode.startsWith("pruned") ? /#7/ : /./);
        expect(slot().read()?.phase).toBe("uncertain");
      }
      expect(get.mock.calls.filter(([url]) => url.endsWith("/7/api/json"))).toHaveLength(1);
    });

  it.each(["not-started", "prepared", "replay", "ambiguous"])("keeps unconfirmed copies pending (%s)", async mode => {
    const item = slot().start(params);
    slot().save({ ...item, queue: "88", run: 7, phase: "submitted" });
    const original = { number: 7, queueId: 88, building: false, result: "FAILURE", actions: actions({ ...params, DEPLOY_REQUEST_ID: item.id }) };
    const copy = { ...original, number: 8, queueId: 89, actions: [...original.actions, { causes: [{ _class: "ci.ReplayCause" }] }] };
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.endsWith("/7/api/json")) return Response.json(original);
      if (url.endsWith("/7/artifact/upload-ios.json")) return Response.json({ ...upload, buildId: undefined, accepted: false,
        action: mode === "prepared" ? "prepared" : "not-started" });
      if (url.includes("/queue/api")) return Response.json({ items: [] });
      if (url.includes("tree=builds")) return Response.json({ builds: [original, ...(["replay", "ambiguous"].includes(mode) ? [copy] : [])] });
      if (url.endsWith("/8/artifact/upload-ios.json")) return mode === "replay" ? Response.json({ ...upload, run: 8 }) : absent();
      return absent();
    }));
    const keep = ["replay", "ambiguous"].includes(mode);
    await expect(watch(7)).rejects.toThrow(keep ? /#8/ : /FAILURE/);
    expect(!!slot().read()).toBe(keep);
  });
});
