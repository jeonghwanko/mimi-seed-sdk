import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import os from "node:os";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { journal } from "../deploy-jenkins-state.js";
import { parseArgs } from "../deploy-args.js";
import { clearJenkins, resumeJenkins } from "../deploy-jenkins.js";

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
  it("keeps the original release job across manifest changes without switching controllers", () => {
    const pin = { planId: "a".repeat(64), sourceCommit: sha, version: "1.2.3", appId: "123" };
    const owner = slot().reserve("repo/main", true, pin);
    const renamed = journal(cfg, "renamed", "ios");
    expect(renamed.originalJob("repo/main")).toBe(job);
    expect(() => journal({ ...cfg, url: "https://other.example" }, "renamed", "ios").originalJob("repo/main")).toThrow();
    expect(() => slot().save({ ...owner, planId: "b".repeat(64) })).toThrow();
    slot().finish(owner);
    expect(renamed.originalJob("repo/main")).toBe("renamed");
  });
  it("scopes approval to a ref and repository and detects a changed lease", async () => {
    const selector = ["--local", "--ci", "jenkins", "--platform", "ios", "--ref", "release"];
    const item = slot().reserve("repo/release", true, {
      planId: "c".repeat(64), version: "1.2.3", sourceCommit: sha, appId: "123",
    });
    for (const mode of [["--watch-jenkins", "pending"], ["--clear-jenkins", item.id, "--yes"],
      ["--jenkins-reservation", "--upload-run", "7"]]) {
      expect(parseArgs([...selector, ...mode]).ref).toBe("release");
    }
    expect(() => parseArgs([...selector, "--upload-run", "7"])).toThrow();
    const owner = journal(cfg, job, "ios", "repo/release");
    const other = journal(cfg, job, "ios", "other/release");
    expect(() => owner.authorization()).toThrow();
    Object.assign(item, { phase: "prepared", code: 21, commit: "d".repeat(40) });
    owner.save(item);
    item.phase = "submitted";
    owner.save(item);
    item.run = 7;
    owner.save(item);
    expect(owner.authorization(7).id).toBe(item.id);
    expect(() => owner.authorization(8)).toThrow();
    expect(() => other.read()).toThrow();
    await expect(clearJenkins(cfg, job, "ios", item.id, "other/release")).rejects.toThrow();
    await expect(resumeJenkins(cfg, job, "pending", "ios", true, "other/release")).rejects.toThrow();
    writeFileSync(owner.file, JSON.stringify({ ...item, planId: "e".repeat(64) }));
    expect(() => owner.authorization(7)).toThrow();
  });
  function release() {
    const store = journal(cfg, job, "ios", "repo/main");
    const pin = { planId: "c".repeat(64), version: upload.version, sourceCommit: sha, appId: "app", assetCommit: sha };
    const owner = store.reserve("repo/main", true, pin);
    Object.assign(owner, { phase: "prepared", code: 21, commit: sha });
    store.save(owner);
    Object.assign(owner, { phase: "submitted", run: 7 });
    store.save(owner);
    const proof = { ...published, planId: pin.planId, verificationCommit: sha, assetCommit: sha };
    return { store, owner, proof };
  }
  it("excludes late writes before queueing and binds a single recovery execution", () => {
    const { store, owner, proof } = release();
    const child = store.approveRecovery(7);
    expect(() => store.archive(owner)).toThrow();
    expect(() => store.finish(owner, proof)).toThrow();
    expect(() => store.approveRecovery(7)).toThrow();
    expect(store.authorization(7, child.id, 9).id).toBe(owner.id);
    expect(() => store.endRecovery(child.id)).toThrow();
    expect(() => store.authorization(7, child.id, 10)).toThrow();
    store.endRecovery(child.id, 9);
    expect(() => store.authorization(7, child.id, 9)).toThrow();
    expect(() => store.finish(owner, { ...proof, assetCommit: "b".repeat(40) })).toThrow();
    store.finish(owner, proof);
    const renamed = journal(cfg, "changed", "ios", "repo/main");
    expect(renamed.originalJob("repo/main", 7)).toBe(job);
    const next = store.approveRecovery(7);
    expect(() => renamed.reserve("repo/main")).toThrow();
    store.endRecovery(next.id);
    renamed.reserve("repo/main");
    expect(() => store.approveRecovery(7)).toThrow();
  });
  it.each([".approval", ".receipt"])("checks durable proof on each lookup (%s)", suffix => {
    const { store, owner, proof } = release();
    store.finish(owner, proof);
    const root = join(dir, ".mimi-seed", "jenkins-runs");
    const file = join(root, readdirSync(root).find(name => name.endsWith(suffix))!);
    if (suffix === ".approval") rmSync(file);
    else {
      const value = JSON.parse(readFileSync(file, "utf8"));
      value.completed.action = "build";
      writeFileSync(file, JSON.stringify(value));
    }
    expect(() => store.authorization(7)).toThrow();
    expect(() => store.approveRecovery(7)).toThrow();
  });
  it("requires explicit recovery consent, child run and repository scope", () => {
    const args = ["--local", "--ci", "jenkins", "--platform", "ios"];
    expect(() => parseArgs([...args, "--approve-recovery", "7"])).toThrow();
    expect(parseArgs([...args, "--approve-recovery", "7", "--yes"]).approveRecovery).toBe(7);
    expect(() => parseArgs([...args, "--asset-commit", "main"])).toThrow();
    const id = "12345678-1234-1234-1234-123456789abc";
    const query = [...args, "--jenkins-reservation", "--upload-run", "7", "--recovery-id", id];
    expect(() => parseArgs(query)).toThrow();
    expect(parseArgs([...query, "--recovery-run", "9"]).recoveryRun).toBe(9);
    slot().start(params, true, "repo/release");
    expect(() => journal(cfg, job, "ios", "other/release").read()).toThrow();
  });
  it.each(["queued", "running"])("keeps the upload lease during %s recovery", async state => {
    const item = slot().reserve("repo/main");
    slot().save({ ...item, owner: undefined, phase: "uploaded", version: "1.0.0", code: 21, run: 7, commit: sha });
    const child = { number: 8, building: true,
      actions: actions({ PLATFORM: "ios-assign", IOS_VERSION: "1.0.0", VERSION_CODE: "21" }) };
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.includes("/queue/")) return Response.json({ items: state === "queued" ? [child] : [] });
      if (url.includes("?tree=builds")) return Response.json({ builds: state === "running" ? [child] : [] });
      return Response.json({ building: false });
    }));
    await expect(clearJenkins(cfg, job, "ios", item.id)).rejects.toThrow();
    expect(slot().read()?.id).toBe(item.id);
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
  it("binds repository ownership to the request and retires the old index before job reuse", () => {
    const first = slot().reserve("repo/old");
    slot().finish(first);
    slot().reserve("repo/new");
    const owner = JSON.parse(readFileSync(slot().file, "utf8"));
    delete owner.repository;
    writeFileSync(slot().file, JSON.stringify(owner));
    const sibling = journal(cfg, "sibling", "ios");
    expect(() => sibling.reserve("repo/new", false)).toThrow();
    writeFileSync(slot().file, "{");
    expect(sibling.reserve("repo/old").phase).toBe("reserved");
  });
  it("blocks a downgrade to status-only reporting for a pending release", async () => {
    const item = slot().reserve("repo/main");
    expect(() => slot().reserve("repo/main", false)).toThrow();
    expect(() => slot().start(params, false)).toThrow();
    expect(() => journal(cfg, "other", "ios").reserve("repo/main", false)).toThrow();
    slot().save({ ...item, phase: "submitted", run: 7, code: 21, commit: sha });
    vi.stubGlobal("fetch", vi.fn(async (url: string) => url.endsWith("/api/json")
      ? Response.json({ number: 7, result: "SUCCESS", building: false }) : absent()));
    await expect(resumeJenkins(cfg, job, "pending", "ios", false)).rejects.toThrow();
    expect(slot().read()?.id).toBe(item.id);
  });
  it("limits the pre-UUID exception to a read-only, fully bound legacy run", async () => {
    const original = { number: 7, result: "FAILURE", building: false, actions: actions({ ...params, EXPECTED_GIT_SHA: "" }) };
    let id: string | undefined = "other";
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.endsWith("/9/api/json")) return Response.json(recovery);
      if (url.endsWith("/9/artifact/deployment-ios.json")) return Response.json(verified);
      if (url.endsWith("/7/api/json")) return Response.json(original);
      if (url.endsWith("/binding-ios.json")) return Response.json({ ...upload, accepted: undefined, requestId: id });
      return absent();
    }));
    await expect(watch(9)).rejects.toThrow();
    id = undefined;
    await watch(9);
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

  it.each(["missing-id", "missing-accepted", "failed-conflict", "null", "lost", "uncertain", "accepted", "success", "conflict", "pruned", "pruned-bad", "pruned-missing"])(
    "reconciles recovery against independent evidence (%s)", async mode => {
      const item = slot().start(params);
      slot().save({ ...item, queue: "88", run: 7, phase: "uncertain" });
      const original = { number: 7, building: false, queueId: 88, actions: actions({ ...params, DEPLOY_REQUEST_ID: item.id }),
        result: ["success", "conflict"].includes(mode) ? "SUCCESS" : "FAILURE" };
      const get = vi.fn(async (url: string) => {
        if (url.endsWith("/9/api/json")) return Response.json(recovery);
        if (url.endsWith("/9/artifact/deployment-ios.json")) return Response.json(verified);
        if (url.endsWith("/7/api/json")) return mode === "null" ? Response.json(null) : mode.startsWith("pruned") ? absent() : Response.json(original);
        if (url.endsWith("/7/artifact/deployment-ios.json")) return Response.json(mode.endsWith("conflict") ? { ...published, buildId: "other" } : published);
        if (url.endsWith("/7/artifact/upload-ios.json")) return mode === "lost" ? absent() : Response.json(mode === "uncertain"
          ? { ...upload, requestId: item.id, action: "uncertain", accepted: false, buildId: undefined } :
          { ...upload, requestId: mode === "missing-id" ? undefined : item.id, accepted: mode === "missing-accepted" ? undefined : true });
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
      if (mode === "pruned") {
        expect(slot().completed(7)?.id).toBe(item.id);
        await watch(9);
        expect(slot().read()).toBeUndefined();
      }
    });

  it.each(["not-started", "prepared", "replay", "ambiguous", "replay-version", "replay-id", "safe-copy", "contradiction"])("keeps unconfirmed copies pending (%s)", async mode => {
    const item = slot().start(params);
    slot().save({ ...item, queue: "88", run: 7, phase: "submitted" });
    const original = { number: 7, queueId: 88, building: false, result: "FAILURE", actions: actions({ ...params, DEPLOY_REQUEST_ID: item.id }) };
    const copy = { ...original, number: 8, queueId: 89, actions: [...original.actions, { causes: [{ _class: "ci.ReplayCause" }] }] };
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.endsWith("/7/api/json")) return Response.json(original);
      if (url.endsWith("/7/artifact/deployment-ios.json") && mode === "contradiction") return Response.json(published);
      if (url.endsWith("/7/artifact/upload-ios.json")) return Response.json({ ...upload, requestId: item.id, buildId: undefined, accepted: false,
        action: mode === "prepared" ? "prepared" : "not-started" });
      if (url.includes("/queue/api")) return Response.json({ items: [] });
      if (url.includes("tree=builds")) return Response.json({ builds: [original, ...(["not-started", "prepared", "contradiction"].includes(mode) ? [] : [copy])] });
      if (url.endsWith("/8/artifact/upload-ios.json")) return mode === "ambiguous" ? absent() : Response.json({
        ...upload, run: 8, requestId: mode === "replay-id" ? "different" : item.id,
        versionCode: mode === "replay-version" ? 88 : 21,
        ...(mode === "replay" ? {} : { action: "not-started", accepted: false, buildId: undefined }),
      });
      return absent();
    }));
    const keep = !["not-started", "prepared", "safe-copy"].includes(mode);
    await expect(watch(7)).rejects.toThrow(keep ? /./ : /FAILURE/);
    expect(!!slot().read()).toBe(keep);
  });
});
