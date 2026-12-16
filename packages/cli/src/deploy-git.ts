import kleur from "kleur";
import * as readline from "node:readline";
import { M, log } from "./deploy-messages.js";
import type { DeployArgs } from "./deploy-args.js";
import type { BuildOutcome } from "./deploy-ci.js";
import {
  ghTriggerWorkflow,
  ghPollRun,
  glTriggerPipeline,
  glPollPipeline,
  type CiProviderConfig,
  type BuildResult,
} from "./ci-providers.js";

export async function promptGitProviderSetup(provider: "github" | "gitlab"): Promise<CiProviderConfig> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q: string): Promise<string> =>
    new Promise((resolve) => rl.question(q, (a) => resolve(a.trim())));

  const isGh = provider === "github";
  const m = M();
  log(kleur.bold(isGh ? m.githubSetupTitle : m.gitlabSetupTitle));
  const tokenLabel = isGh ? m.githubTokenPrompt : m.gitlabTokenPrompt;
  const token = await ask(tokenLabel);
  const owner = await ask(isGh ? m.githubOwnerPrompt : m.gitlabOwnerPrompt);
  const repo = await ask(m.repoPrompt);
  const hostPrompt = isGh ? m.githubHostPrompt : m.gitlabHostPrompt;
  const host = await ask(hostPrompt);

  rl.close();
  return {
    provider,
    token,
    owner,
    repo,
    host: host || undefined,
  };
}

export async function runGitProviderBuild(
  cfg: CiProviderConfig,
  args: DeployArgs,
  appId: string | undefined,
  versionCode?: number,
): Promise<BuildOutcome> {
  let runUrl: string;
  let runId: number;

  if (cfg.provider === "github") {
    if (!args.workflow) {
      throw new Error(M().workflowRequired);
    }
    log(M().ghTrigger(kleur.cyan(args.workflow), args.ref));
    // workflow_dispatch rejects inputs the workflow does not declare, so VERSION_CODE is not sent here.
    const inputs: Record<string, string> = {};
    if (appId) inputs.MIMI_APP_ID = appId;
    inputs.PLATFORM = args.platform;
    const result = await ghTriggerWorkflow(cfg, args.workflow, args.ref, inputs);
    if (!result) {
      throw new Error(M().ghRunIdFailed);
    }
    runId = result.runId;
    runUrl = result.url;
    log(kleur.dim(M().ghRunId(runId, runUrl)));
  } else {
    log(M().glTrigger(args.ref));
    const variables: Record<string, string> = { PLATFORM: args.platform };
    if (appId) variables.MIMI_APP_ID = appId;
    // GitLab accepts undeclared pipeline variables, so the chosen store build number is safe to pass.
    if (versionCode !== undefined) variables.VERSION_CODE = String(versionCode);
    const result = await glTriggerPipeline(cfg, args.ref, variables);
    runId = result.pipelineId;
    runUrl = result.url;
    log(kleur.dim(M().glPipelineId(runId, runUrl)));
  }

  log(M().waitingForCompletion);
  let dots = 0;
  const onTick = (status: string) => {
    dots = (dots + 1) % 4;
    process.stdout.write(`\r  ⏳ ${status}${".".repeat(dots + 1)}     `);
  };

  const result: BuildResult =
    cfg.provider === "github"
      ? await ghPollRun(cfg, runId, onTick)
      : await glPollPipeline(cfg, runId, onTick);

  process.stdout.write("\n");

  if (result === "success") {
    log(kleur.green(M().buildSucceeded(runId)));
    return { ok: true };
  }
  const message = result === "unknown" ? M().unknownBuildResult : M().buildEnded(result);
  log(kleur.red(message));
  log(kleur.dim(`  ${runUrl}`));
  if (result === "failure" || result === "cancelled") return { ok: false, message };
  throw new Error(message);
}
