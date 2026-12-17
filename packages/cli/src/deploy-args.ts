import { M } from "./deploy-messages.js";

export type CiKind = "jenkins" | "github" | "gitlab" | "auto";

export const ANDROID_VERSION_CODE_MAX = 2_100_000_000; // 2^31 - 1 (실제 max는 2147483647이지만 여유)

export interface DeployArgs {
  platform: "android" | "ios";
  platformExplicit: boolean;
  local: boolean;
  remote: boolean;
  release?: string;
  planId?: string;
  reservation?: boolean;
  uploadRun?: number;
  assetCommit?: string;
  approveRecovery?: number;
  cancelRecovery?: string;
  recoveryId?: string;
  recoveryRun?: number;
  applyAssets?: string;
  appId?: string;
  versionCode?: number;
  fromRef?: string;
  toRef?: string;
  language: string;
  dryRun: boolean;
  yes: boolean;       // 실제 배포 명시적 승인 (--yes/-y)
  skipBuild: boolean;
  prepareOnly: boolean;
  resume?: string;
  watchJenkins?: number | "pending";
  clearJenkins?: string;
  setupJenkins: boolean;
  setupGithub: boolean;
  setupGitlab: boolean;
  ci: CiKind;
  workflow?: string; // GitHub workflow file (e.g. deploy.yml)
  ref: string;        // CI source ref (Jenkins requires a branch).
}

export function parseArgs(argv: string[]): DeployArgs {
  const args: DeployArgs = {
    platform: "android",
    platformExplicit: false,
    local: false,
    remote: false,
    language: "ko-KR",
    dryRun: false,
    yes: false,
    skipBuild: false,
    prepareOnly: false,
    setupJenkins: false,
    setupGithub: false,
    setupGitlab: false,
    ci: "auto",
    ref: "main",
  };
  for (let i = 0; i < argv.length; i++) {
    const option = argv[i];
    const value = () => {
      const next = argv[++i];
      if (!next?.trim() || next.startsWith("--")) throw new Error(M().missingValue(option));
      return next;
    };
    switch (option) {
      case "--platform": case "-p": args.platform = value() as DeployArgs["platform"]; args.platformExplicit = true; break;
      case "--local": args.local = true; break;
      case "--remote": args.remote = true; break;
      case "--plan-id": args.planId = value(); break;
      case "--asset-commit": args.assetCommit = value(); break;
      case "--cancel-recovery": args.cancelRecovery = value(); break;
      case "--recovery-id": args.recoveryId = value(); break;
      case "--recovery-run":
      case "--approve-recovery":
      case "--upload-run": {
        const run = value();
        if (!/^[1-9]\d*$/.test(run) || !Number.isSafeInteger(Number(run))) throw new Error(M().invalidWatch);
        if (option === "--approve-recovery") args.approveRecovery = Number(run);
        else if (option === "--recovery-run") args.recoveryRun = Number(run);
        else args.uploadRun = Number(run);
        break;
      }
      case "--jenkins-reservation": args.reservation = true; break;
      case "--release": args.release = value(); break;
      case "--apply-assets": args.applyAssets = value(); break;
      case "--app": args.appId = value(); break;
      case "--version-code": args.versionCode = Number(value()); break;
      case "--from": args.fromRef = value(); break;
      case "--to": args.toRef = value(); break;
      case "--language": args.language = value(); break;
      case "--dry-run": args.dryRun = true; break;
      case "--yes": case "-y": args.yes = true; break;
      case "--skip-build": args.skipBuild = true; break;
      case "--prepare-only": args.prepareOnly = true; break;
      case "--clear-jenkins": args.clearJenkins = value(); break;
      case "--watch-jenkins": {
        const id = value();
        if (id === "pending") { args.watchJenkins = id; break; }
        if (!/^[1-9][0-9]*$/.test(id) || !Number.isSafeInteger(Number(id))) throw new Error(M().invalidWatch);
        args.watchJenkins = Number(id);
        break;
      }
      case "--resume": args.resume = value(); break;
      case "--ci": args.ci = value() as CiKind; break;
      case "--workflow": args.workflow = value(); break;
      case "--ref": args.ref = value(); break;
      case "setup-jenkins": args.setupJenkins = true; break;
      case "setup-github": args.setupGithub = true; break;
      case "setup-gitlab": args.setupGitlab = true; break;
      default: throw new Error(M().unknownOption(option));
    }
  }
  if (!["android", "ios"].includes(args.platform)) throw new Error(M().invalidPlatform);
  if (!["auto", "jenkins", "github", "gitlab"].includes(args.ci)) throw new Error(M().invalidCi);
  if (args.versionCode !== undefined && (!Number.isSafeInteger(args.versionCode) || args.versionCode < 1 || args.versionCode > ANDROID_VERSION_CODE_MAX)) {
    throw new Error(M().invalidVersion);
  }
  if ([args.setupJenkins, args.setupGithub, args.setupGitlab].filter(Boolean).length > 1) throw new Error(M().multipleSetup);
  if (args.dryRun && (args.setupJenkins || args.setupGithub || args.setupGitlab)) throw new Error(M().drySetup);
  if (args.resume && (args.skipBuild || args.prepareOnly || args.dryRun)) throw new Error(M().invalidResume);
  // The repository slot is scoped to a ref. Keep recovery selectors exclusive.
  const count = argv.length - (argv.includes("--ref") ? 2 : 0);
  const localIOS = args.local && args.platformExplicit && args.platform === "ios" && args.ci === "jenkins";
  if (args.assetCommit && (!localIOS || !/^[0-9a-f]{40}$/.test(args.assetCommit) || args.skipBuild)) throw new Error(M().invalidWatch);
  if ((args.cancelRecovery || args.approveRecovery) && (!localIOS || !args.yes || count !== 8)) throw new Error(M().invalidWatch);
  if ((args.recoveryId || args.recoveryRun) && (!localIOS || !args.reservation || !args.uploadRun ||
      !args.recoveryId || !args.recoveryRun)) throw new Error(M().invalidWatch);
  if ((args.recoveryId || args.cancelRecovery) && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(args.recoveryId ?? args.cancelRecovery!)) {
    throw new Error(M().invalidWatch);
  }
  if (args.uploadRun && !args.reservation) throw new Error(M().invalidWatch);
  if (args.clearJenkins !== undefined &&
      (!args.local || !args.platformExplicit || args.ci !== "jenkins" || !args.yes || count !== 8 ||
       !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(args.clearJenkins))) {
    throw new Error(M().invalidWatch);
  }
  // Watch accepts just the job selectors and a Jenkins run number. Never
  // mix it with build approval, a store version, or remote submission.
  if (args.watchJenkins !== undefined &&
      (!args.local || !args.platformExplicit || args.ci !== "jenkins" || count !== 7)) {
    throw new Error(M().invalidWatch);
  }
  if (args.reservation && (!args.local || !args.platformExplicit || args.ci !== "jenkins" || count !== (args.recoveryId ? 12 : args.uploadRun ? 8 : 6))) {
    throw new Error(M().invalidWatch);
  }
  if (args.planId !== undefined && (!/^[a-f0-9]{64}$/.test(args.planId) || args.dryRun || !args.yes ||
      args.skipBuild || args.resume || args.setupJenkins || args.setupGithub || args.setupGitlab)) throw new Error(M().invalidWatch);
  if (args.release) args.local = true;
  if ((args.local && (args.remote || args.appId || args.resume || args.prepareOnly || args.fromRef || args.toRef || argv.includes("--language"))) ||
      (args.applyAssets && (!args.release || !args.skipBuild || !args.yes || args.dryRun || !/^[a-f0-9]{64}$/.test(args.applyAssets))) ||
      (args.local && args.skipBuild && !args.release) ||
      ((args.setupGithub || args.setupGitlab || args.setupJenkins) && (args.release || args.remote))) {
    throw new Error(M().localOptions);
  }
  return args;
}
