import kleur from "kleur";
import { randomUUID } from "node:crypto";
import { getEffectiveConfig } from "./config.js";
import { credentialFileProblemMessage } from "./credentials.js";
import { findProjectLink, resolveLinkedAppId, validateProjectIdentity } from "./project-link.js";
import { detectHints } from "./detect.js";
import { getDeployRun, updateDeployRun } from "./deploy-runs.js";
import { runMcpBin } from "./mcp-bin.js";
import { saveCiProviderConfig } from "./ci-providers.js";
import { parseArgs } from "./deploy-args.js";
import { prepareBuild, printDeployPlan } from "./deploy-ci.js";
import { promptGitProviderSetup, runGitProviderBuild } from "./deploy-git.js";
import { runJenkinsBuild } from "./deploy-jenkins.js";
import { M, log } from "./deploy-messages.js";
import { applyVersionBump, resolveVersionBump, versionBumpMessage } from "./deploy-version.js";
import { streamDeploy } from "./deploy-submit.js";

export { parseArgs, ANDROID_VERSION_CODE_MAX, type CiKind, type DeployArgs } from "./deploy-args.js";
export { resolveCi } from "./deploy-ci.js";
export { promptGitProviderSetup } from "./deploy-git.js";

export async function cmdDeploy(argv: string[]): Promise<void> {
  const args = parseArgs(argv);
  // This boundary precedes auth, migrations, prompts, remote requests and every CI provider.
  if (args.dryRun) return printDeployPlan(args);
  const cfg = await getEffectiveConfig();

  if (!cfg) {
    // 깨진 config.json 이면 "계정 없음" 대신 손상 원인을 보여준다.
    log(kleur.red(credentialFileProblemMessage("~/.mimi-seed/config.json") ?? M().noAccount));
    process.exit(1);
  }

  // CI provider 설정 서브커맨드
  if (args.setupJenkins) {
    // 쓰기는 mcp-server 의 bin 이 소유한다 (검증 후 jenkins.json 에 저장).
    const code = await runMcpBin("mimi-seed-jenkins-auth");
    if (code !== 0) process.exit(code);
    return;
  }
  if (args.setupGithub || args.setupGitlab) {
    const provider = args.setupGithub ? "github" : "gitlab";
    saveCiProviderConfig(await promptGitProviderSetup(provider));
    log(kleur.green(args.setupGithub ? M().githubSaved : M().gitlabSaved));
    return;
  }

  // Confirm before CI, which itself can publish to internal tracks/TestFlight.
  const resumed = args.resume ? await getDeployRun(cfg.webBase, cfg.token, args.resume) : null;
  const projectLink = await findProjectLink(process.cwd());
  const linkedAppId = resolveLinkedAppId(projectLink, cfg.webBase, args.appId);
  if (projectLink) validateProjectIdentity(projectLink, await detectHints(process.cwd()));
  const appId = linkedAppId ?? resumed?.appId;
  if (!appId) throw new Error(M().noAppId);
  if (!args.yes) throw new Error(M().explicitApproval);
  if (resumed) {
    if (resumed.status !== "ready") throw new Error(M().resumeNotReady);
    if (resumed.jobId !== args.resume || resumed.appId !== appId || (args.platformExplicit && resumed.platform !== args.platform) ||
        (args.versionCode && args.versionCode !== resumed.versionCode)) throw new Error(M().runMismatch);
    args.platform = resumed.platform;
  }
  // A new CI build may take its store build number from git (release.versionCode in .mimi-seed.json).
  const bumpConfig = resumed || args.skipBuild ? null : resolveVersionBump(args.platform);
  let versionCode = resumed ? resumed.versionCode : args.versionCode;
  if (!versionCode && !bumpConfig) throw new Error(M().versionCodeUnknown);

  log(kleur.bold(M().title(args.platform)));
  log("");

  const build = resumed || args.skipBuild ? null : prepareBuild(args, appId, versionCode ?? undefined);
  if (bumpConfig) {
    // After approval and a valid build plan, before any record exists: a failure here leaves nothing to clean up.
    const bumped = applyVersionBump(bumpConfig, { platform: args.platform, ref: args.ref, requested: args.versionCode });
    versionCode = bumped.next;
    if (build?.kind === "jenkins") build.parameters = { ...build.parameters, VERSION_CODE: String(versionCode) };
    log(kleur.dim(versionBumpMessage(bumped)));
  }
  if (!versionCode) throw new Error(M().versionCodeUnknown);
  const runId = resumed?.jobId ?? `run_${randomUUID()}`;
  const runPayload = { runId, appId, platform: args.platform, fromRef: args.fromRef, toRef: args.toRef };
  if (!resumed) {
    const started = await updateDeployRun(cfg.webBase, cfg.token, { action: "start", ...runPayload, versionCode });
    if (started.jobId !== runId || started.appId !== appId || started.platform !== args.platform) throw new Error(M().runMismatch);
  }
  log(kleur.dim(M().runId(runId)));
  const recordLink = new URL(`/apps/${encodeURIComponent(appId)}`, cfg.webBase);
  recordLink.searchParams.set("deployment", runId);
  log(kleur.dim(M().deploymentLink(recordLink.toString())));

  let buildNumber = resumed?.jenkinsBuildNumber ?? undefined;
  if (build) {
    const markBuilding = async (number?: number) => {
      await updateDeployRun(cfg.webBase, cfg.token, { action: "building", ...runPayload, buildNumber: number });
    };
    await markBuilding();
    log(kleur.dim(M().ciLine(build.kind)));
    const outcome = build.kind === "jenkins"
      ? await runJenkinsBuild(build.config, build.job, build.parameters, args.platform, markBuilding)
      : await runGitProviderBuild(build.config, args, appId, versionCode);
    if (!outcome.ok) {
      await updateDeployRun(cfg.webBase, cfg.token, { action: "failed", ...runPayload, reason: "build_failed" });
      throw new Error(outcome.message);
    }
    buildNumber = outcome.buildNumber;
  }

  if (!resumed) {
    await updateDeployRun(cfg.webBase, cfg.token, { action: "ready", ...runPayload, versionCode, buildNumber });
    if (args.prepareOnly) {
      log(kleur.green(M().prepared(runId)));
      return;
    }
    log("");
    log(M().pipelineStarting);
    log("");
  }

  await streamDeploy(cfg.webBase, cfg.token, {
    jobId: runId, appId, platform: args.platform, versionCode, buildNumber,
    fromRef: resumed ? resumed.fromRef ?? undefined : args.fromRef,
    toRef: resumed ? resumed.toRef ?? undefined : args.toRef,
    language: args.language, dryRun: false,
  });
  if (!resumed) log("");
  log(kleur.bold(M().done));
}
