import kleur from "kleur";
import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import { getEffectiveConfig } from "./config.js";
import { readReleaseAssets } from "#core/release-assets.js";
import { credentialFileProblemMessage } from "./credentials.js";
import { findProjectLink, resolveLinkedAppId, validateProjectIdentity } from "./project-link.js";
import { detectHints } from "./detect.js";
import { getDeployRun, updateDeployRun } from "./deploy-runs.js";
import { runMcpBin } from "./mcp-bin.js";
import { saveCiProviderConfig } from "./ci-providers.js";
import { parseArgs } from "./deploy-args.js";
import { pinJenkinsPlan, prepareBuild, printDeployPlan } from "./deploy-ci.js";
import { promptGitProviderSetup, runGitProviderBuild } from "./deploy-git.js";
import { runJenkinsBuild, resumeJenkins, clearJenkins, cancelRecovery } from "./deploy-jenkins.js";
import { J, journal } from "./deploy-jenkins-state.js";
import { M, log } from "./deploy-messages.js";
import { guardManifest, projectRoot, planVersionBump, applyVersionBump, releaseRepository, resolveVersionBump, versionBumpMessage } from "./deploy-version.js";
import { streamDeploy } from "./deploy-submit.js";

export { parseArgs, ANDROID_VERSION_CODE_MAX, type CiKind, type DeployArgs } from "./deploy-args.js";
export { resolveCi } from "./deploy-ci.js";
export { promptGitProviderSetup } from "./deploy-git.js";

export async function cmdDeploy(argv: string[]): Promise<void> {
  const args = parseArgs(argv);
  if (args.clearJenkins || args.watchJenkins !== undefined || args.reservation || args.approveRecovery || args.cancelRecovery) {
    const plan = prepareBuild(args);
    if (plan.kind !== "jenkins") throw new Error(M().invalidWatch);
    const repo = releaseRepository(projectRoot(), args.ref);
    const selectedRun = args.uploadRun ?? args.approveRecovery ??
      (typeof args.watchJenkins === "number" ? args.watchJenkins : undefined);
    const job = journal(plan.config, plan.job, args.platform).originalJob(repo, selectedRun, args.cancelRecovery);
    const store = journal(plan.config, job, args.platform, repo);
    if (args.cancelRecovery) return cancelRecovery(plan.config, job, repo, args.cancelRecovery);
    if (args.approveRecovery) {
      log(JSON.stringify(store.approveRecovery(args.approveRecovery)));
      return;
    }
    if (args.clearJenkins) return clearJenkins(plan.config, job, args.platform, args.clearJenkins, repo);
    if (args.reservation) {
      const saved = store.authorization(args.uploadRun, args.recoveryId, args.recoveryRun);
      if (!saved || saved.repository !== repo || !saved.requireReceipt || !saved.run || !saved.commit ||
          !saved.version || !["submitted", "uncertain", "uploaded"].includes(saved.phase ?? "")) throw new Error(J().missing);
      const { id, run, commit, version, code, planId, appId, buildId, groupId, platform } = saved;
      log(JSON.stringify({ id, run, commit, version, code, planId, appId, buildId, groupId, platform, job, assetCommit: saved.assetCommit, recoveryId: args.recoveryId, recoveryRun: args.recoveryRun, completed: !!saved.completed }));
      return;
    }
    return resumeJenkins(plan.config, job, args.watchJenkins!, args.platform, plan.deploymentReceipt, repo);
  }
  const assets = args.release ? readReleaseAssets(args.platform, args.release, args.versionCode) : undefined;
  if (assets) args.versionCode = assets.versionCode;
  if (assets && !args.skipBuild) {
    const configured = resolveVersionBump(args.platform);
    if ((configured?.appVersion && configured.appVersion !== assets.version) ||
        (configured?.storeId && configured.storeId !== assets.target)) throw new Error(J().planChanged);
  }
  // This boundary precedes auth, migrations, prompts, remote requests and every CI provider.
  if (args.dryRun) {
    const link = args.local || args.skipBuild ? null : await findProjectLink(process.cwd());
    const appId = link ? resolveLinkedAppId(link, link.webBase, args.appId) : args.appId;
    return printDeployPlan({ ...args, appId }, assets);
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

  const projectLink = args.local ? null : await findProjectLink(process.cwd());
  // An explicit remote target must never fall back to a different local job.
  const remote = args.remote || args.appId || projectLink || args.resume || args.prepareOnly;
  const cfg = remote ? await getEffectiveConfig() : null;
  if (remote && !cfg) throw new Error(credentialFileProblemMessage("~/.mimi-seed/config.json") ?? M().noAccount);
  if (!cfg && args.skipBuild) {
    if (!assets) throw new Error(M().localOptions);
    const code = await runMcpBin("mimi-seed-release-assets", [
      assets.platform, assets.version, String(assets.versionCode),
      ...(args.applyAssets ? ["--apply-assets", args.applyAssets, "--yes"] : []),
    ]);
    if (code !== 0) throw new Error(M().localAssetsFailed);
    return;
  }
  if (!cfg && (args.fromRef || args.toRef || argv.includes("--language"))) throw new Error(M().localOptions);
  // Confirm before CI, which itself can publish to internal tracks/TestFlight.
  const resumed = cfg && args.resume ? await getDeployRun(cfg.webBase, cfg.token, args.resume) : null;
  const linkedAppId = cfg ? resolveLinkedAppId(projectLink, cfg.webBase, args.appId) : undefined;
  if (projectLink) validateProjectIdentity(projectLink, await detectHints(process.cwd()));
  const appId = linkedAppId ?? resumed?.appId;
  if (cfg && !appId) throw new Error(M().noAppId);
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
  if (build?.kind === "jenkins") guardManifest();
  const pin = build?.kind === "jenkins" && bumpConfig?.appVersion
    ? pinJenkinsPlan(args, planVersionBump(bumpConfig, versionCode ?? undefined), build.config, build.job,
      build.deploymentReceipt, assets?.target, appId) : undefined;
  if ((args.assetCommit && !pin) || pin?.planId !== args.planId) throw new Error(J().planChanged);
  if (bumpConfig) {
    // Claim the same slot used for submission before any git side effect.
    const store = build?.kind === "jenkins"
      ? journal(build.config, build.job, args.platform) : undefined;
    const reservation = store?.reserve(releaseRepository(bumpConfig.root, args.ref),
      build?.kind === "jenkins" && !!build.deploymentReceipt,
      pin && { planId: pin.planId, sourceCommit: pin.sourceCommit, assetCommit: args.assetCommit, version: bumpConfig.appVersion, appId: bumpConfig.storeId });
    let bumped;
    try {
      bumped = applyVersionBump(bumpConfig, { platform: args.platform, ref: args.ref, requested: args.versionCode,
        sourceCommit: pin?.sourceCommit, approvedCode: pin?.approvedCode,
        validatePlan: () => isDeepStrictEqual(build, prepareBuild(args, appId, versionCode ?? undefined))
          && isDeepStrictEqual(bumpConfig, resolveVersionBump(args.platform)),
      });
    } catch (err) {
      if (reservation) store?.finish(reservation);
      throw err;
    }
    versionCode = bumped.next;
    if (build?.kind === "jenkins") {
      build.parameters = { ...build.parameters, VERSION_CODE: String(versionCode), EXPECTED_GIT_SHA: bumped.commit };
      if (args.assetCommit) build.parameters.EXPECTED_ASSET_SHA = args.assetCommit;
      if (pin) build.parameters.DEPLOY_PLAN_ID = pin.planId;
      if (bumped.storeId) build.parameters.EXPECTED_STORE_ID = bumped.storeId;
      if (bumped.appVersion) build.parameters.EXPECTED_APP_VERSION = bumped.appVersion;
      if (reservation) {
        reservation.version = bumped.appVersion;
        reservation.code = bumped.next;
        reservation.commit = bumped.commit;
        reservation.phase = "prepared";
        store?.save(reservation);
        build.reservation = reservation;
      }
    }
    log(kleur.dim(versionBumpMessage(bumped)));
  }
  if (!versionCode) throw new Error(M().versionCodeUnknown);
  if (!cfg || !appId) {
    if (!build) throw new Error(M().localOptions);
    await executeBuild(build, args, versionCode);
    log(kleur.green(M().localDone(args.platform, versionCode)));
    return;
  }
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
    buildNumber = await executeBuild(build, args, versionCode, appId, markBuilding, async () => {
      await updateDeployRun(cfg.webBase, cfg.token, { action: "failed", ...runPayload, reason: "build_failed" });
    });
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

async function executeBuild(
  build: ReturnType<typeof prepareBuild>,
  args: ReturnType<typeof parseArgs>,
  versionCode: number,
  appId?: string,
  markBuilding = async (_number: number) => {},
  markFailed?: () => Promise<void>,
) {
  log(kleur.dim(M().ciLine(build.kind)));
  const outcome = build.kind === "jenkins"
    ? await runJenkinsBuild(build.config, build.job, build.parameters, args.platform, markBuilding, build.deploymentReceipt, build.reservation, releaseRepository(projectRoot(), args.ref))
    : await runGitProviderBuild(build.config, args, appId, versionCode);
  if (!outcome.ok) {
    await markFailed?.();
    throw new Error(outcome.message);
  }
  return outcome.buildNumber;
}
