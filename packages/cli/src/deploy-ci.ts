import { loadCiProviderConfig, type CiProviderConfig } from "./ci-providers.js";
import { credentialFileProblemMessage } from "./credentials.js";
import type { CiKind, DeployArgs } from "./deploy-args.js";
import { M, log } from "./deploy-messages.js";
import { loadJenkinsConfig, migrateLegacyJenkins, type JenkinsConfig } from "./jenkins-config.js";
import { jenkinsBase, resolveProjectJenkins, jenkinsBuildParameters } from "./jenkins-project.js";
import { planIdentity, planVersionBump, type VersionBumpPlan, resolveVersionBump } from "./deploy-version.js";

// CI provider 자동 감지: --ci 옵션 우선 → Jenkins → GitHub/GitLab
export function resolveCi(
  ciOption: CiKind,
  jenkins: JenkinsConfig | undefined,
  ciProvider: CiProviderConfig | null,
): Exclude<CiKind, "auto"> {
  if (ciOption !== "auto") return ciOption;
  if (jenkins?.url && jenkins.token) return "jenkins";
  if (ciProvider) return ciProvider.provider;
  throw new Error(M().noCiConfig);
}

export function pinJenkinsPlan(args: DeployArgs, bump: VersionBumpPlan, cfg: JenkinsConfig,
  job: string, strict: boolean | undefined, assetsTarget?: string, appId = args.appId) {
  return { approvedCode: bump.next, ...planIdentity(bump, {
    platform: args.platform, ref: args.ref, controller: jenkinsBase(cfg.url), job, strict: !!strict,
    appId, release: args.release, assetsTarget, assetCommit: args.assetCommit,
  }) };
}

export function printDeployPlan(args: DeployArgs, assets?: import("#core/release-assets.js").ReleaseAssets): void {
  const jenkins = args.skipBuild ? undefined : loadJenkinsConfig() ?? undefined;
  const ci = args.skipBuild ? null : resolveCi(args.ci, jenkins, loadCiProviderConfig());
  if (ci === "jenkins" && !jenkins) throw new Error(credentialFileProblemMessage("~/.mimi-seed/jenkins.json") ?? M().noJenkinsConfig);
  // Local reads only: the git preconditions (fetch, branch sync) run on the real deploy.
  const bumpConfig = args.skipBuild ? null : resolveVersionBump(args.platform);
  const bump = bumpConfig ? planVersionBump(bumpConfig, args.versionCode) : null;
  const versionCode = bump?.next ?? args.versionCode;
  const plan = ci === "jenkins" && jenkins
    ? { ...resolveProjectJenkins(jenkins, args.platform), parameters: jenkinsBuildParameters(args.platform, args.ref, args.appId, versionCode) }
    : undefined;
  if (plan && bump?.appVersion) plan.parameters.EXPECTED_APP_VERSION = bump.appVersion;
  const pin = plan && jenkins && bump?.appVersion
    ? pinJenkinsPlan(args, bump, jenkins, plan.job, plan.deploymentReceipt, assets?.target) : undefined;
  if (args.assetCommit && !pin) throw new Error(M().invalidWatch);
  if (plan && args.assetCommit) plan.parameters.EXPECTED_ASSET_SHA = args.assetCommit;
  if (plan && pin) plan.parameters.DEPLOY_PLAN_ID = pin.planId;
  if (plan && bump?.storeId) plan.parameters.EXPECTED_STORE_ID = bump.storeId;
  log(M().dryRunNotice);
  log(JSON.stringify({ platform: args.platform, appId: args.appId ?? null, ci, ref: args.ref,
    jenkins: plan, assets, ...pin, assetCommit: args.assetCommit, storeId: bump?.storeId, appVersion: bump?.appVersion, versionCode: versionCode ?? null,
    versionBump: bump ? { file: bump.file, key: bump.key, current: bump.current, next: bump.next } : null,
    versionSource: bump
      ? "release.versionCode in .mimi-seed.json; committed and pushed before CI; never CI run ID"
      : assets ? "docs/releases.json" : "explicit --version-code; never CI run ID" }, null, 2));
}

// Only a confirmed failure may change the web record to failed.
// An uncertain trigger or poll throws and leaves the record in building.
export type BuildOutcome =
  | { ok: true; buildNumber?: number }
  | { ok: false; message: string };

type BuildPlan =
  | { kind: "jenkins"; config: JenkinsConfig; job: string; deploymentReceipt?: boolean; reservation?: import("./deploy-jenkins-state.js").Pending; parameters: Record<string, string> }
  | { kind: "github" | "gitlab"; config: CiProviderConfig };

// Resolve credentials and validate the target before creating a deployment record.
export function prepareBuild(args: DeployArgs, appId?: string, versionCode?: number): BuildPlan {
  if (appId) migrateLegacyJenkins();
  const ciProvider = loadCiProviderConfig();
  const jenkins = loadJenkinsConfig() ?? undefined;
  const kind = resolveCi(args.ci, jenkins, ciProvider);
  const explicitLocal = args.local && args.ci !== "auto";
  if (kind === "jenkins") {
    if (!jenkins?.url || !jenkins.token) {
      throw new Error(credentialFileProblemMessage("~/.mimi-seed/jenkins.json") ?? M().noJenkinsConfig);
    }
    const { job, source, deploymentReceipt } = resolveProjectJenkins(jenkins, args.platform);
    if (!appId && !explicitLocal && source === "jenkins.json") throw new Error(M().localTarget);
    return {
      kind,
      config: jenkins,
      job, deploymentReceipt,
      parameters: jenkinsBuildParameters(args.platform, args.ref, appId, versionCode),
    };
  }
  if (kind !== "github" && kind !== "gitlab") throw new Error(M().invalidCi);
  if (!appId && !explicitLocal) throw new Error(M().localTarget);
  if (!ciProvider) {
    throw new Error(credentialFileProblemMessage("~/.mimi-seed/ci.json") ?? M().noProviderConfig(kind));
  }
  if (ciProvider.provider !== kind) throw new Error(M().ciProviderMismatch);
  if (kind === "github" && !args.workflow) throw new Error(M().workflowRequired);
  return { kind, config: ciProvider };
}
