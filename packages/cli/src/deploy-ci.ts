import { loadCiProviderConfig, type CiProviderConfig } from "./ci-providers.js";
import { credentialFileProblemMessage } from "./credentials.js";
import type { CiKind, DeployArgs } from "./deploy-args.js";
import { M, log } from "./deploy-messages.js";
import { loadJenkinsConfig, migrateLegacyJenkins, type JenkinsConfig } from "./jenkins-config.js";
import { resolveProjectJenkins, jenkinsBuildParameters } from "./jenkins-project.js";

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

export function printDeployPlan(args: DeployArgs): void {
  const jenkins = loadJenkinsConfig() ?? undefined;
  const ci = args.skipBuild ? null : resolveCi(args.ci, jenkins, loadCiProviderConfig());
  if (ci === "jenkins" && !jenkins) throw new Error(credentialFileProblemMessage("~/.mimi-seed/jenkins.json") ?? M().noJenkinsConfig);
  const plan = ci === "jenkins" && jenkins
    ? { ...resolveProjectJenkins(jenkins, args.platform), parameters: jenkinsBuildParameters(args.platform, args.ref, args.appId) }
    : undefined;
  log(M().dryRunNotice);
  log(JSON.stringify({ platform: args.platform, appId: args.appId ?? null, ci, ref: args.ref,
    jenkins: plan, versionCode: args.versionCode ?? null, versionSource: "explicit --version-code; never CI run ID" }, null, 2));
}

// Only a confirmed failure may change the web record to failed.
// An uncertain trigger or poll throws and leaves the record in building.
export type BuildOutcome =
  | { ok: true; buildNumber?: number }
  | { ok: false; message: string };

type BuildPlan =
  | { kind: "jenkins"; config: JenkinsConfig; job: string; parameters: Record<string, string> }
  | { kind: "github" | "gitlab"; config: CiProviderConfig };

// Resolve credentials and validate the target before creating a deployment record.
export function prepareBuild(args: DeployArgs, appId: string): BuildPlan {
  migrateLegacyJenkins();
  const ciProvider = loadCiProviderConfig();
  const jenkins = loadJenkinsConfig() ?? undefined;
  const kind = resolveCi(args.ci, jenkins, ciProvider);
  if (kind === "jenkins") {
    if (!jenkins?.url || !jenkins.token) {
      throw new Error(credentialFileProblemMessage("~/.mimi-seed/jenkins.json") ?? M().noJenkinsConfig);
    }
    return {
      kind,
      config: jenkins,
      job: resolveProjectJenkins(jenkins, args.platform).job,
      parameters: jenkinsBuildParameters(args.platform, args.ref, appId),
    };
  }
  if (kind !== "github" && kind !== "gitlab") throw new Error(M().invalidCi);
  if (!ciProvider) {
    throw new Error(credentialFileProblemMessage("~/.mimi-seed/ci.json") ?? M().noProviderConfig(kind));
  }
  if (ciProvider.provider !== kind) throw new Error(M().ciProviderMismatch);
  if (kind === "github" && !args.workflow) throw new Error(M().workflowRequired);
  return { kind, config: ciProvider };
}
