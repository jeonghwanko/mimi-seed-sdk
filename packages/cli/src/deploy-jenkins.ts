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

async function triggerBuild(cfg: JenkinsConfig, jobName: string, params: Record<string, string>): Promise<string> {
  const qs = new URLSearchParams(params).toString();
  const url = `${jenkinsBase(cfg.url)}/${jenkinsJobPath(jobName)}/buildWithParameters`;
  const res = await fetchWithTimeout(url, {
    method: "POST", redirect: "error",
    headers: { ...jenkinsHeaders(cfg), "Content-Type": "application/x-www-form-urlencoded" }, body: qs,
  });
  if (!res.ok) {
    throw new Error(M().jenkinsTriggerFailed(res.status, await res.text()));
  }
  const location = res.headers.get("Location") ?? "";
  // Location: http://.../queue/item/123/
  const match = location.match(/\/queue\/item\/(\d+)\//);
  return match?.[1] ?? "";
}

async function getQueueBuildNumber(cfg: JenkinsConfig, queueItemId: string): Promise<number | null> {
  const url = `${jenkinsBase(cfg.url)}/queue/item/${queueItemId}/api/json`;
  const res = await fetchWithTimeout(url, { headers: jenkinsHeaders(cfg), redirect: "error" });
  if (!res.ok) return null;
  const data = await res.json() as { executable?: { number?: number } };
  const number = data.executable?.number;
  return number && Number.isSafeInteger(number) && number > 0 ? number : null;
}

async function getBuildStatus(cfg: JenkinsConfig, jobName: string, buildNumber: number): Promise<{
  building: boolean;
  result: string | null;
}> {
  const url = `${jenkinsBase(cfg.url)}/${jenkinsJobPath(jobName)}/${buildNumber}/api/json`;
  const res = await fetchWithTimeout(url, { headers: jenkinsHeaders(cfg), redirect: "error" });
  if (!res.ok) throw new Error(M().buildStatusFailed(res.status));
  const data = await res.json() as { building?: boolean; result?: string | null };
  return {
    building: data.building ?? true,
    result: data.result ?? null,
  };
}

// Give long-running store pipelines time to archive, upload and finish processing.
const JENKINS_WAIT_MINUTES = 210;

export async function watchJenkinsBuild(
  cfg: JenkinsConfig, jobName: string, buildNumber: number, platform: string,
): Promise<string> {
  try {
    return await pollBuildComplete(cfg, jobName, buildNumber);
  } catch (error) {
    log(kleur.yellow(M().watchHint(platform, buildNumber)));
    throw error;
  }
}

async function pollBuildComplete(
  cfg: JenkinsConfig,
  jobName: string,
  buildNumber: number,
  timeoutMs = JENKINS_WAIT_MINUTES * 60_000,
): Promise<string> {
  const start = Date.now();
  const intervalMs = 15_000;
  let dots = 0;
  let consecutiveErrors = 0;
  while (Date.now() - start < timeoutMs) {
    let status;
    try {
      status = await getBuildStatus(cfg, jobName, buildNumber);
      consecutiveErrors = 0;
    } catch {
      consecutiveErrors++;
      if (consecutiveErrors >= 3) throw new Error(M().jenkinsConnErrorFatal);
      await new Promise((r) => setTimeout(r, intervalMs));
      process.stdout.write(`\r  ⚠ ${M().jenkinsConnErrorRetry(consecutiveErrors)}    `);
      continue;
    }
    dots = (dots + 1) % 4;
    process.stdout.write(`\r  ⏳ ${M().buildRunning}${".".repeat(dots + 1)}   `);
    if (status.building === false) {
      process.stdout.write("\n");
      switch (status.result) {
        case "SUCCESS":
        case "FAILURE":
        case "ABORTED":
        case "UNSTABLE":
        case "NOT_BUILT":
          return status.result;
        default:
          throw new Error(M().unknownBuildResult);
      }
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(M().buildTimeout(JENKINS_WAIT_MINUTES));
}

export async function runJenkinsBuild(
  jenkins: JenkinsConfig,
  jobName: string,
  parameters: Record<string, string>,
  platform: string,
  onStarted: (buildNumber: number) => Promise<void>,
): Promise<BuildOutcome> {
  log(M().jenkinsTrigger(kleur.cyan(jobName)));
  const queueItemId = await triggerBuild(jenkins, jobName, parameters);
  if (!queueItemId) {
    log(kleur.yellow(M().noQueueItem));
  } else {
    log(kleur.dim(M().queueItem(queueItemId)));
  }

  let buildNumber: number | null = null;
  if (queueItemId) {
    log(M().waitingForBuildNumber);
    for (let i = 0; i < 6; i++) {
      await new Promise((r) => setTimeout(r, 5000));
      buildNumber = await getQueueBuildNumber(jenkins, queueItemId).catch(() => null);
      if (buildNumber) break;
    }
  }

  if (!buildNumber) {
    log(kleur.yellow(M().noBuildNumber));
    throw new Error(M().noBuildNumber);
  }

  log(M().buildStarted(buildNumber));
  await onStarted(buildNumber);
  const result = await watchJenkinsBuild(jenkins, jobName, buildNumber, platform);

  if (result !== "SUCCESS") {
    log(kleur.red(M().buildFailed(result)));
    log(kleur.dim(M().jenkinsLink(`${jenkinsBase(jenkins.url)}/${jenkinsJobPath(jobName)}/${buildNumber}/`)));
    log(kleur.dim(M().alreadyBuiltHint("<N>", platform)));
    return { ok: false, message: M().buildFailed(result) };
  }

  log(kleur.green(M().buildSucceeded(buildNumber)));
  return { ok: true, buildNumber };
}
