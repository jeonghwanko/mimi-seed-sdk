import { M } from "./deploy-messages.js";

export type CiKind = "jenkins" | "github" | "gitlab" | "auto";

export const ANDROID_VERSION_CODE_MAX = 2_100_000_000; // 2^31 - 1 (실제 max는 2147483647이지만 여유)

export interface DeployArgs {
  platform: "android" | "ios";
  platformExplicit: boolean;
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
      case "--app": args.appId = value(); break;
      case "--version-code": args.versionCode = Number(value()); break;
      case "--from": args.fromRef = value(); break;
      case "--to": args.toRef = value(); break;
      case "--language": args.language = value(); break;
      case "--dry-run": args.dryRun = true; break;
      case "--yes": case "-y": args.yes = true; break;
      case "--skip-build": args.skipBuild = true; break;
      case "--prepare-only": args.prepareOnly = true; break;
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
  return args;
}
