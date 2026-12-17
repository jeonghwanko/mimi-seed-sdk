import { isDeepStrictEqual } from "node:util";
import { record, archived, checkpoint, replay, matchesUpload, matchParameters, parameters, type Status } from "./deploy-jenkins-evidence.js";
import { journal, J, describeReceipt, type Pending, type Receipt } from "./deploy-jenkins-state.js";
import kleur from "kleur";
import { M, log } from "./deploy-messages.js";
import type { BuildOutcome } from "./deploy-ci.js";
import type { JenkinsConfig } from "./jenkins-config.js";
import { jenkinsBase, jenkinsJobPath } from "./jenkins-project.js";
import { fetchWithTimeout } from "./lib/http.js";

function jenkinsHeaders(cfg: JenkinsConfig) {
  const creds = Buffer.from(`${cfg.username || "admin"}:${cfg.token}`).toString("base64");
  return { Authorization: `Basic ${creds}`, "Content-Type": "application/json" };
}

class Rejected extends Error {}
async function triggerBuild(cfg: JenkinsConfig, jobName: string, params: Record<string, string>): Promise<string> {
  const qs = new URLSearchParams(params).toString();
  const url = `${jenkinsBase(cfg.url)}/${jenkinsJobPath(jobName)}/buildWithParameters`;
  const res = await fetchWithTimeout(url, {
    method: "POST", redirect: "error",
    headers: { ...jenkinsHeaders(cfg), "Content-Type": "application/x-www-form-urlencoded" }, body: qs,
  });
  if (!res.ok) {
    const Failure = [400, 401, 403, 404, 405, 422].includes(res.status) ? Rejected : Error;
    throw new Failure(M().jenkinsTriggerFailed(res.status, res.statusText));
  }
  const location = res.headers.get("Location") ?? "";
  // Location: http://.../queue/item/123/
  const match = location.match(/\/queue\/item\/(\d+)\//);
  return match?.[1] ?? "";
}

class Retryable extends Error {}
class Cancelled extends Error {}
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const jobUrl = (cfg: JenkinsConfig, job: string) => `${jenkinsBase(cfg.url)}/${jenkinsJobPath(job)}`;

// Treat access errors and invalid responses as terminal. A new run can be
// temporarily invisible even when the queue already reports its number.
async function get<T>(cfg: JenkinsConfig, url: string, end: number, allowMissing = false): Promise<T | undefined> {
  const left = end - Date.now();
  if (left <= 0) throw new Retryable();
  let res: Response;
  try {
    res = await fetchWithTimeout(url, { headers: jenkinsHeaders(cfg), redirect: "error" }, Math.min(30_000, left));
  } catch (cause) { throw new Retryable(undefined, { cause }); }
  if (allowMissing && res.status === 404) return;
  if (res.status === 404 || res.status === 408 || res.status === 429 || res.status >= 500) throw new Retryable();
  if (!res.ok) throw new Error(M().buildStatusFailed(res.status));
  let data: unknown;
  try { data = await res.json(); } catch (cause) { throw new Retryable(undefined, { cause }); }
  return record<T>(data);
}

const WAIT_MINUTES = 210;
const QUEUE_MINUTES = 210;
const ERROR_GRACE_MS = 5 * 60_000;
async function poll<T>(minutes: number, interval: number, check: (end: number) => Promise<T | undefined>): Promise<T> {
  const end = Date.now() + minutes * 60_000;
  let failedAt: number | undefined;
  let errors = 0;
  while (Date.now() < end) {
    try {
      const value = await check(end);
      if (Date.now() >= end) break;
      if (value !== undefined) return value;
      failedAt = undefined;
      errors = 0;
    } catch (err) {
      if (!(err instanceof Retryable)) throw err;
      failedAt ??= Date.now();
      if (Date.now() - failedAt >= ERROR_GRACE_MS) throw new Error(J().unavailable, { cause: err });
      if (++errors === 1) log(M().jenkinsConnErrorRetry(errors));
    }
    await sleep(Math.max(0, Math.min(end - Date.now(), errors ? 15_000 : interval)));
  }
  throw new Error(M().buildTimeout(minutes));
}

function waitForNumber(cfg: JenkinsConfig, job: string, queue: string) {
  return poll<number>(QUEUE_MINUTES, 5000, async end => {
    const item = await get<{ cancelled?: boolean; executable?: { number: number } }>(
      cfg, `${jenkinsBase(cfg.url)}/queue/item/${queue}/api/json`, end, true);
    if (item?.cancelled) throw new Cancelled(J().cancelled);
    let number = item?.executable?.number;
    if (!item) {
      // Finished queue entries expire. Only an exact queueId match is safe.
      const page = await get<{ builds: { number: number; queueId: number }[] }>(cfg,
        jobUrl(cfg, job) + "/api/json?tree=builds[number,queueId]{0,100}", end);
      number = page?.builds.find(b => String(b.queueId) === queue)?.number;
      if (number === undefined) throw new Retryable();
    }
    if (number !== undefined && (!Number.isSafeInteger(number) || number <= 0)) throw new Error(J().mismatch);
    return number;
  });
}

export function checkPending(cfg: JenkinsConfig, job: string, platform: string) {
  const store = journal(cfg, job, platform);
  store.assertAvailable();
}

async function evidence(cfg: JenkinsConfig, url: string, status: Status, name: string, end: number) {
  const file = await get<Receipt>(cfg, url + "/artifact/" + name + ".json", end, true);
  const copy = archived(status, name);
  if (file && copy && !isDeepStrictEqual(file, copy)) throw new Error(J().mismatch);
  return file ?? copy;
}

// Direct watches and pending recovery use the same independent evidence.
// A successful group check alone cannot prove who uploaded the binary.
async function verifyIOS(cfg: JenkinsConfig, job: string, saved: Pending | undefined, receipt: Receipt, status: Status, end: number) {
  const run = receipt.uploadRun;
  const recovery = receipt.action !== "publish";
  if (!run || !Number.isSafeInteger(run) || run < 1 || !receipt.buildCommit ||
      (recovery ? run >= receipt.run : run !== receipt.run) ||
      (saved?.run && saved.run !== run) ||
      (recovery && saved && !["uploaded", "submitted", "uncertain"].includes(saved.phase ?? ""))) {
    throw new Error(J().mismatch);
  }
  const url = jobUrl(cfg, job) + "/" + run;
  const original = recovery ? await get<Status>(cfg, url + "/api/json", end, true) : status;
  if (original === undefined) {
    // Retention may remove the original run. Only a durable acceptance
    // carrying the same locally reserved request can replace that anchor.
    if (!saved || saved.run !== run || !saved.commit || (saved.planId && !saved.version)) throw new Error(J().expired(run));
    const binding = await evidence(cfg, jobUrl(cfg, job) + "/" + receipt.run, status, "binding-ios", end);
    if (!binding || binding.accepted !== true || binding.action !== "uploaded" || binding.requestId !== saved.id ||
        !binding.appId || !binding.groupId || !binding.buildId ||
        !matchesUpload(checkpoint(saved, {}, run, binding), receipt)) throw new Error(J().expired(run));
    return;
  }
  if (original.number !== run || original.building !== false || replay(original) ||
      (recovery && !["FAILURE", "ABORTED", "UNSTABLE", "SUCCESS"].includes(original.result ?? "")) ||
      (saved?.queue && String(original.queueId) !== saved.queue) ||
      original.description?.split("\n").includes("ios-upload=not-started")) throw new Error(J().mismatch);
  const p = parameters(original);
  if (saved && (p.DEPLOY_REQUEST_ID || (!saved.queue && !saved.run)) && p.DEPLOY_REQUEST_ID !== saved.id) {
    throw new Error(J().mismatch);
  }
  let bound: Pending = saved ?? { id: "", code: receipt.versionCode, commit: receipt.buildCommit };
  const upload = await evidence(cfg, url, original, "upload-ios", end);
  const legacyRead = !saved && !upload && receipt.action === "verify" &&
    !p.DEPLOY_REQUEST_ID && !p.EXPECTED_GIT_SHA && p.BUILD_TARGET === "ios" &&
    p.IOS_UPLOAD_TO_TESTFLIGHT === "true" && p.VERSION_CODE === String(receipt.versionCode);
  if (upload) {
    if (["prepared", "not-started"].includes(upload.action)) throw new Error(J().mismatch);
    bound = checkpoint(bound, original, run, upload);
  }
  if (recovery) {
    const binding = await evidence(cfg, jobUrl(cfg, job) + "/" + receipt.run, status, "binding-ios", end);
    if (!binding || binding.action !== "uploaded" || !binding.appId || !binding.buildId || !binding.groupId ||
        ((saved?.phase === "uncertain" || upload?.action !== "uploaded") && binding.accepted !== true && !legacyRead) ||
        (!upload && !saved && !legacyRead && (!p.DEPLOY_REQUEST_ID || binding.requestId !== p.DEPLOY_REQUEST_ID)) ||
        (!upload && saved && (p.DEPLOY_REQUEST_ID !== saved.id || p.EXPECTED_GIT_SHA !== saved.commit ||
          p.VERSION_CODE !== String(saved.code) || p.BUILD_TARGET !== "ios" || p.IOS_UPLOAD_TO_TESTFLIGHT !== "true"))) {
      throw new Error(J().mismatch);
    }
    bound = checkpoint(bound, original, run, binding, legacyRead);
    // A later pipeline failure cannot invalidate a receipt already emitted.
    const published = await evidence(cfg, url, original, "deployment-ios", end);
    if (published || original.result === "SUCCESS") {
      if (!published || !matchesUpload(bound, published)) throw new Error(J().mismatch);
      matchParameters(original, published, "ios", run);
      describeReceipt(published, "ios", run, bound);
    }
  } else if (upload?.action !== "uploaded") throw new Error(J().mismatch);
  if (!matchesUpload(bound, receipt)) throw new Error(J().mismatch);
}

async function releaseStopped(cfg: JenkinsConfig, job: string, platform: string, item: Pending, end?: number, verified?: Receipt) {
  const { builds, waiting } = await lookup(cfg, job, item.id, end, item);
  if (waiting.length || builds.some(run => run.building !== false)) throw new Error(J().active);
  if (platform === "ios") {
    for (const other of builds) {
      if (other.number === item.run && !replay(other)) continue;
      const n = other.number;
      if (!n || !Number.isSafeInteger(n) || n < 1) throw new Error(J().mismatch);
      const url = jobUrl(cfg, job) + "/" + n;
      // Replay inherits the UUID. A stopped copy may still have sent an IPA.
      const upload = await evidence(cfg, url, other, "upload-ios", end ?? Date.now() + 30_000);
      const p = parameters(other);
      const untouched = upload ? ["not-started", "prepared"].includes(upload.action) :
        other.description?.split("\n").includes("ios-upload=not-started");
      if (!untouched || (item.planId && (p.DEPLOY_PLAN_ID !== item.planId || p.EXPECTED_APP_VERSION !== item.version ||
          (item.appId && p.EXPECTED_STORE_ID !== item.appId))) || !["FAILURE", "ABORTED", "UNSTABLE", "NOT_BUILT"].includes(other.result ?? "") ||
          p.BUILD_TARGET !== "ios" || p.EXPECTED_GIT_SHA !== item.commit || p.VERSION_CODE !== String(item.code) ||
          p.IOS_UPLOAD_TO_TESTFLIGHT !== "true" || (p.EXPECTED_APP_VERSION && item.version && p.EXPECTED_APP_VERSION !== item.version) ||
          await evidence(cfg, url, other, "deployment-ios", end ?? Date.now() + 30_000)) throw new Error(J().replay(n));
      if (upload) checkpoint({ ...item, run: n }, other, n, upload);
    }
  }
  if (end && Date.now() >= end) throw new Retryable();
  journal(cfg, job, platform, item.repository).finish(item, verified);
}

export async function watchJenkinsBuild(
  cfg: JenkinsConfig, job: string, run: number, platform: string, strict = false, item?: Pending, saved?: Pending, repository?: string,
): Promise<string> {
  const url = `${jobUrl(cfg, job)}/${run}`;
  let dots = 0;
  try {
    return await poll<string>(WAIT_MINUTES, 15_000, async end => {
      const status = await get<Status>(cfg, url + "/api/json", end);
      if (!status || (status.number !== undefined && status.number !== run) ||
          (strict && replay(status))) throw new Error(J().mismatch);
      const params = parameters(status);
      const recovery = !params.BUILD_TARGET && params.PLATFORM === "ios-assign";
      const expected = item ?? (!recovery && saved && !saved.run ? saved : undefined);
      if (expected && ((expected.queue && (strict || status.queueId !== undefined) && String(status.queueId) !== expected.queue) ||
          ((params.DEPLOY_REQUEST_ID || (!expected.run && !expected.queue)) && params.DEPLOY_REQUEST_ID !== expected.id))) {
        throw new Error(J().mismatch);
      }
      // Apply the approved inputs even to failures with only a pre-upload marker.
      if (expected?.planId && (params.DEPLOY_PLAN_ID !== expected.planId ||
          (expected.assetCommit && params.EXPECTED_ASSET_SHA !== expected.assetCommit) ||
          params.DEPLOY_REQUEST_ID !== expected.id || params.EXPECTED_APP_VERSION !== expected.version ||
          params.EXPECTED_GIT_SHA !== expected.commit || params.VERSION_CODE !== String(expected.code) ||
          (expected.appId && params.EXPECTED_STORE_ID !== expected.appId))) throw new Error(J().mismatch);
      const target = params.BUILD_TARGET;
      if (target && target !== platform) throw new Error(J().mismatch);
      if (status.building !== false) {
        process.stdout.write(`\r  ⏳ ${M().buildRunning}${".".repeat(++dots % 4 + 1)}   `);
        return;
      }
      if (dots) process.stdout.write("\n");
      const result = status.result;
      if (!result || !["SUCCESS", "FAILURE", "ABORTED", "UNSTABLE", "NOT_BUILT"].includes(result)) {
        throw new Error(M().unknownBuildResult);
      }
      if (strict) {
        const artifact = (name: string) => evidence(cfg, url, status, name, end);
        if (result === "SUCCESS") {
          const receipt = await artifact("deployment-" + platform);
          if (!receipt) throw new Error(J().mismatch);
          matchParameters(status, receipt, platform, run);
          if (["verify", "assign"].includes(receipt.action) && !recovery) throw new Error(J().mismatch);
          const message = describeReceipt(receipt, platform, run, expected);
          const store = journal(cfg, job, platform, repository);
          const closed = platform === "ios" && receipt.uploadRun ? store.completed(receipt.uploadRun) : undefined;
          const matching = expected ?? (recovery && (!closed || saved?.id === closed.id) ? saved : undefined);
          if (closed && (!matchesUpload(closed, receipt) || (matching && matching.id !== closed.id))) throw new Error(J().mismatch);
          if (platform === "ios" && receipt.planId && !(matching ?? closed)?.planId) throw new Error(J().mismatch);
          if (matching?.planId) store.authorizeCompletion(matching);
          if (platform === "ios" && receipt.action !== "build") {
            await verifyIOS(cfg, job, matching ?? closed, receipt, status, end);
          }
          if (Date.now() < end) {
            if (recovery && params.RECOVERY_ID) {
              const held = store.recovery();
              if (held?.id === params.RECOVERY_ID) {
                if (held.uploadRun !== receipt.uploadRun || receipt.action !== "assign") throw new Error(J().mismatch);
                store.endRecovery(held.id, run);
              }
            }
            if (matching) await releaseStopped(cfg, job, platform, { ...matching,
              version: receipt.version, appId: receipt.appId, groupId: receipt.groupId, run: recovery ? receipt.uploadRun : run }, end, receipt);
            log(kleur.green(message));
          }
        } else if (expected && platform === "ios") {
          const upload = await artifact("upload-ios");
          const published = await artifact("deployment-ios");
          if (published) {
            if (!upload || !matchesUpload(checkpoint(expected, status, run, upload), published)) throw new Error(J().mismatch);
            describeReceipt(published, platform, run, expected);
            matchParameters(status, published, platform, run);
          }
          if (upload) {
            const pending = checkpoint(expected, status, run, upload);
            if (["not-started", "prepared"].includes(upload.action) && !upload.buildId &&
                !["uncertain", "uploaded"].includes(expected.phase ?? "")) {
              await releaseStopped(cfg, job, platform, { ...expected, run }, end);
              return result;
            }
            journal(cfg, job, platform).save(pending);
            throw new Error(J().partial(upload.version, pending.code));
          }
          // Without a checkpoint, even a failure may have happened during upload.
          // Only a positive pre-upload marker authorizes automatic release.
          if (!status.description?.split("\n").includes("ios-upload=not-started") || published) throw new Error(J().mismatch);
        }
        if (result !== "SUCCESS" && expected) await releaseStopped(cfg, job, platform, { ...expected, run }, end);
      } else if (item && item.requireReceipt === false) {
        if (Date.now() >= end) throw new Retryable();
        journal(cfg, job, platform).finish(item);
      }
      return result;
    });
  } catch (err) {
    if (!(err instanceof Error) || err.message !== J().mismatch) {
      log(kleur.yellow(M().watchHint(platform, run)));
    }
    throw err;
  }
}

async function lookup(cfg: JenkinsConfig, job: string, id: string, deadline = Infinity, lease?: Pending) {
  const end = Math.min(deadline, Date.now() + 60_000);
  const fields = "actions[parameters[name,value],causes[_class]]";
  const queue = await get<{ items: (Status & { id: number; task?: { fullName?: string } })[] }>(cfg,
    jenkinsBase(cfg.url) + "/queue/api/json?tree=items[id,task[fullName]," + fields + "]", end);
  const page = await get<{ builds: Status[] }>(cfg,
    jobUrl(cfg, job) + "/api/json?tree=builds[number,building,result,description,queueId," + fields + "]{0,100}", end);
  if (!Array.isArray(queue?.items) || !Array.isArray(page?.builds)) throw new Error(J().mismatch);
  // Recovery has its own run number and never inherits the upload UUID.
  // The controller owns the execution lease, including queued recovery work.
  if (lease?.platform === "ios") {
    const recovery = (s: Status) => {
      const p = parameters(s);
      return p.PLATFORM === "ios-assign" && p.VERSION_CODE === String(lease.code) &&
        (!lease.version || !p.IOS_VERSION || p.IOS_VERSION === lease.version);
    };
    if (queue.items.some(s => (!s.task?.fullName || s.task.fullName === job) && recovery(s)) ||
        page.builds.some(s => s.building !== false && recovery(s))) throw new Error(J().active);
  }
  const matches = (s: Status) => parameters(s).DEPLOY_REQUEST_ID === id;
  const builds = page.builds.filter(matches);
  const waiting = queue.items.filter(matches);
  return { builds, waiting };
}

// An unused token can be revoked before it is bound. If it binds during
// the HTTP check, the compare-and-remove in endRecovery rejects the race.
export async function cancelRecovery(cfg: JenkinsConfig, job: string, repository: string, id: string) {
  const store = journal(cfg, job, "ios", repository);
  const held = store.recovery();
  if (!held || held.id !== id) throw new Error(J().mismatch);
  if (held.run) {
    const status = await get<Status>(cfg, jobUrl(cfg, job) + "/" + held.run + "/api/json", Date.now() + 30_000);
    if (!status || status.number !== held.run || status.building !== false || !status.result ||
        parameters(status).RECOVERY_ID !== id || replay(status)) throw new Error(J().active);
  }
  store.endRecovery(id, held.run);
}

// Explicitly archive an unrecoverable local request. Never cancel or submit.
export async function clearJenkins(cfg: JenkinsConfig, job: string, platform: string, id: string, repository?: string) {
  const store = journal(cfg, job, platform, repository);
  const item = store.read();
  if (!item || item.id !== id) throw new Error(J().active);
  if (item.owner) {
    try { process.kill(item.owner, 0); throw new Error(J().active); }
    catch (err) { if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err; }
  }
  const { builds, waiting } = await lookup(cfg, job, id, Infinity, item);
  if (waiting.length || builds.some(run => run.building !== false)) throw new Error(J().active);
  const end = Date.now() + 60_000;
  if (item.run) {
    const status = await get<Status>(cfg, jobUrl(cfg, job) + "/" + item.run + "/api/json", end, true);
    if (status && status.building !== false) throw new Error(J().active);
  } else if (item.queue) {
    const entry = await get<{ cancelled?: boolean; executable?: {number: number} }>(cfg,
      jenkinsBase(cfg.url) + "/queue/item/" + item.queue + "/api/json", end, true);
    if (entry && !entry.cancelled && !builds.some(run => run.number && run.number === entry.executable?.number)) throw new Error(J().active);
  }
  store.archive(item);
  log(J().cleared);
}

export async function resumeJenkins(cfg: JenkinsConfig, job: string, id: number | "pending", platform: string, strict = false, repository?: string) {
  const store = journal(cfg, job, platform, repository);
  const saved = store.read();
  if (saved) strict = saved.requireReceipt !== false;
  if (saved) log(`Jenkins ${saved.id} / ${saved.phase ?? "pending"} / #${saved.run ?? "?"}`);
  let run = id === "pending" ? saved?.run : id;
  if (!run && saved && !saved.queue && saved.phase === "submitted") {
    const { builds, waiting } = await lookup(cfg, job, saved.id);
    const originals = builds.filter(b => !replay(b));
    const queued = waiting.filter(b => !replay(b));
    if (originals.length > 1 || queued.length > 1 ||
        (originals.length && queued.length && originals[0].queueId !== queued[0].id)) throw new Error(J().mismatch);
    if (originals[0]?.number) run = originals[0].number;
    else if (queued[0]?.id) saved.queue = String(queued[0].id);
  }
  if (!run && saved?.queue) {
    try { run = await waitForNumber(cfg, job, saved.queue); }
    catch (err) { if (err instanceof Cancelled) await releaseStopped(cfg, job, platform, saved); throw err; }
  }
  if (!run || !Number.isSafeInteger(run) || run < 1) throw new Error(J().missing);
  const item = saved && (id === "pending" || saved.run === run) ? saved : undefined;
  if (item && !item.run && id === "pending") {
    item.run = run;
    store.save(item);
  }
  if ((saved?.phase === "uploaded" || saved?.phase === "uncertain") && item) throw new Error(J().partial(saved.version!, saved.code));
  const result = await watchJenkinsBuild(cfg, job, run, platform, strict, item, saved, repository);
  if (result !== "SUCCESS") throw new Error(M().buildFailed(result));
  if (!strict) log(kleur.green(J().status(run)));
}

export async function runJenkinsBuild(
  cfg: JenkinsConfig, job: string, parameters: Record<string, string>, platform: string,
  onStarted: (buildNumber: number) => Promise<void>, strict = false, reservation?: Pending, repository?: string,
): Promise<BuildOutcome> {
  log(M().jenkinsTrigger(kleur.cyan(job)));
  const store = journal(cfg, job, platform);
  // Serialize submissions regardless of how the job reports completion.
  const item = reservation ?? store.start(parameters, strict, repository);
  if (item) {
    item.phase = "submitted";
    store.save(item);
    parameters = { ...parameters, DEPLOY_REQUEST_ID: item.id };
  }
  try {
    const queue = await triggerBuild(cfg, job, parameters);
    if (!queue) throw new Error(M().noBuildNumber);
    if (item) { item.queue = queue; store.save(item); }
    log(kleur.dim(M().queueItem(queue)));
    log(M().waitingForBuildNumber);
    const buildNumber = await waitForNumber(cfg, job, queue);
    if (item) { item.run = buildNumber; store.save(item); }
    log(M().buildStarted(buildNumber));
    await onStarted(buildNumber);
    const result = await watchJenkinsBuild(cfg, job, buildNumber, platform, strict, item, undefined, repository);
    if (result !== "SUCCESS") {
      log(kleur.dim(M().jenkinsLink(`${jobUrl(cfg, job)}/${buildNumber}/`)));
      return { ok: false, message: M().buildFailed(result) };
    }
    log(kleur.green(strict ? M().buildSucceeded(buildNumber) : J().status(buildNumber)));
    return { ok: true, buildNumber };
  } catch (err) {
    if (item) {
      if (err instanceof Cancelled) await releaseStopped(cfg, job, platform, item);
      else if (err instanceof Rejected) store.finish(item);
      else log(kleur.yellow(J().pending(platform, store.file) + " / " + item.id));
    }
    throw err;
  }
}
