import { archived, matchesUpload, matchParameters, parameters, type Status } from "./deploy-jenkins-evidence.js";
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
  try { return await res.json() as T; } catch (cause) { throw new Retryable(undefined, { cause }); }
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
  if (store.read()) throw new Error(J().pending(platform, store.file));
}

export async function watchJenkinsBuild(
  cfg: JenkinsConfig, job: string, run: number, platform: string, strict = false, item?: Pending, saved?: Pending,
): Promise<string> {
  const url = `${jobUrl(cfg, job)}/${run}`;
  let dots = 0;
  try {
    return await poll<string>(WAIT_MINUTES, 15_000, async end => {
      const status = await get<Status>(cfg, url + "/api/json", end);
      if (!status || (status.number !== undefined && status.number !== run) ||
          (item?.queue && String(status.queueId) !== item.queue)) throw new Error(J().mismatch);
      const params = parameters(status);
      if (item && params.DEPLOY_REQUEST_ID && params.DEPLOY_REQUEST_ID !== item.id) throw new Error(J().mismatch);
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
        const artifact = async (name: string) => await get<Receipt>(cfg, url + "/artifact/" + name + ".json", end, true)
          ?? archived(status, name);
        if (result === "SUCCESS") {
          const receipt = await artifact("deployment-" + platform);
          if (!receipt) throw new Error(J().mismatch);
          matchParameters(status, receipt, platform, run);
          const message = describeReceipt(receipt, platform, run, item);
          if (Date.now() < end) {
            if (!item && saved && matchesUpload(saved, receipt)) journal(cfg, job, platform).finish(saved);
            log(kleur.green(message));
          }
        } else if (item && platform === "ios") {
          const upload = await artifact("upload-ios");
          if (upload) {
            matchParameters(status, upload, platform, run);
            if (upload.action !== "uploaded" || upload.versionCode !== item.code || !item.commit ||
                upload.buildCommit !== item.commit || !/^\d+\.\d+\.\d+$/.test(upload.version)) throw new Error(J().mismatch);
            item.run = run;
            item.version = upload.version;
            item.buildId = upload.buildId;
            item.phase = "uploaded";
            journal(cfg, job, platform).save(item);
            throw new Error(J().partial(item.version, item.code));
          }
          // Without a checkpoint, even a failure may have happened during upload.
          // Only a positive pre-upload marker authorizes automatic release.
          if (!status.description?.split("\n").includes("ios-upload=not-started")) throw new Error(J().mismatch);
        }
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

async function lookup(cfg: JenkinsConfig, job: string, id: string) {
  const end = Date.now() + 60_000;
  const fields = "actions[parameters[name,value]]";
  const queue = await get<{ items: (Status & { id: number })[] }>(cfg,
    jenkinsBase(cfg.url) + "/queue/api/json?tree=items[id," + fields + "]", end);
  const page = await get<{ builds: Status[] }>(cfg,
    jobUrl(cfg, job) + "/api/json?tree=builds[number,building,queueId," + fields + "]{0,100}", end);
  if (!Array.isArray(queue?.items) || !Array.isArray(page?.builds)) throw new Error(J().mismatch);
  const matches = (s: Status) => parameters(s).DEPLOY_REQUEST_ID === id;
  const builds = page.builds.filter(matches);
  const waiting = queue.items.filter(matches);
  if (builds.length > 1 || waiting.length > 1) throw new Error(J().mismatch);
  return { run: builds[0], queue: waiting[0] };
}

// Explicitly archive an unrecoverable local request. Never cancel or submit.
export async function clearJenkins(cfg: JenkinsConfig, job: string, platform: string, id: string) {
  const store = journal(cfg, job, platform);
  const item = store.read();
  if (!item || item.id !== id) throw new Error(J().active);
  if (item.owner) {
    try { process.kill(item.owner, 0); throw new Error(J().active); }
    catch (err) { if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err; }
  }
  const { run, queue } = await lookup(cfg, job, id);
  if (queue || (run && run.building !== false)) throw new Error(J().active);
  const end = Date.now() + 60_000;
  if (item.run) {
    const status = await get<Status>(cfg, jobUrl(cfg, job) + "/" + item.run + "/api/json", end, true);
    if (status && status.building !== false) throw new Error(J().active);
  } else if (item.queue) {
    const entry = await get<{ cancelled?: boolean; executable?: {number: number} }>(cfg,
      jenkinsBase(cfg.url) + "/queue/item/" + item.queue + "/api/json", end, true);
    if (entry && !entry.cancelled && (!run || entry.executable?.number !== run.number)) throw new Error(J().active);
  }
  store.archive(item);
  log(J().cleared);
}

export async function resumeJenkins(cfg: JenkinsConfig, job: string, id: number | "pending", platform: string, strict = false) {
  const store = journal(cfg, job, platform);
  const saved = strict ? store.read() : undefined;
  if (saved) log(`Jenkins ${saved.id} / ${saved.phase ?? "pending"} / #${saved.run ?? "?"}`);
  let run = id === "pending" ? saved?.run : id;
  if (!run && saved && !saved.queue && saved.phase === "submitted") {
    const match = await lookup(cfg, job, saved.id);
    if (match.run?.number) run = match.run.number;
    else if (match.queue?.id) saved.queue = String(match.queue.id);
  }
  if (!run && saved?.queue) {
    try { run = await waitForNumber(cfg, job, saved.queue); }
    catch (err) { if (err instanceof Cancelled) store.finish(saved); throw err; }
  }
  if (!run || !Number.isSafeInteger(run) || run < 1) throw new Error(J().missing);
  const item = saved && (!saved.run || saved.run === run) ? saved : undefined;
  if (item && !item.run && id === "pending") {
    item.run = run;
    store.save(item);
  }
  if (saved?.phase === "uploaded" && item) throw new Error(J().partial(saved.version!, saved.code));
  const result = await watchJenkinsBuild(cfg, job, run, platform, strict, item, saved);
  if (item && (item.queue || item.run || result === "SUCCESS")) store.finish(item);
  if (result !== "SUCCESS") throw new Error(M().buildFailed(result));
  if (!strict) log(kleur.green(J().status(run)));
}

export async function runJenkinsBuild(
  cfg: JenkinsConfig, job: string, parameters: Record<string, string>, platform: string,
  onStarted: (buildNumber: number) => Promise<void>, strict = false, reservation?: Pending,
): Promise<BuildOutcome> {
  log(M().jenkinsTrigger(kleur.cyan(job)));
  const store = journal(cfg, job, platform);
  const item = strict ? reservation ?? store.start(parameters) : undefined;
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
    const result = await watchJenkinsBuild(cfg, job, buildNumber, platform, strict, item);
    if (item) store.finish(item);
    if (result !== "SUCCESS") {
      log(kleur.dim(M().jenkinsLink(`${jobUrl(cfg, job)}/${buildNumber}/`)));
      return { ok: false, message: M().buildFailed(result) };
    }
    log(kleur.green(strict ? M().buildSucceeded(buildNumber) : J().status(buildNumber)));
    return { ok: true, buildNumber };
  } catch (err) {
    if (item) {
      if (err instanceof Cancelled || err instanceof Rejected) store.finish(item);
      else log(kleur.yellow(J().pending(platform, store.file) + " / " + item.id));
    }
    throw err;
  }
}
