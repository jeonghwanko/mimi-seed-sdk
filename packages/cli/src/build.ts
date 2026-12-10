import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { catalog } from "./i18n.js";

const M = catalog(
  {
    usage: "사용법: mimi-seed build [doctor] --platform android|ios|all [--upload] [--workflow 파일.yml]",
    github: "GitHub CLI(gh) 설치, 로그인, 저장소 및 Actions 권한을 확인하세요.",
    workflow: "기본 브랜치에 동일한 수동 빌드 워크플로를 먼저 반영하세요. mimi-seed init --help를 참고하세요.",
    missing: "GitHub Actions Secrets 누락: ",
    checked: "기본 브랜치 워크플로와 필수 Secret 이름을 확인했습니다. 서명과 스토어 권한은 실행 중 검증됩니다.",
    uncertain: "실행 접수를 확인하지 못했습니다. 재시도 전에 GitHub Actions 실행 목록을 확인하세요.",
    queued: "GitHub Actions에 실행 요청을 보냈습니다.",
    unsafe: "지원하지 않는 워크플로입니다. 대상 플랫폼의 빌드·업로드 설정을 확인하세요.",
  },
  {
    usage: "Usage: mimi-seed build [doctor] --platform android|ios|all [--upload] [--workflow file.yml]",
    github: "Check GitHub CLI (gh) installation, login, repository and Actions access.",
    workflow: "Commit the matching manual workflow to the default branch first. See mimi-seed init --help.",
    missing: "Missing GitHub Actions secrets: ",
    checked: "Verified default branch workflow and required secret names. Signing and store access are checked at runtime.",
    uncertain: "Dispatch not confirmed. Check GitHub Actions runs before retrying.",
    queued: "Requested a GitHub Actions run.",
    unsafe: "Unsupported workflow. Check the platform build and upload configuration.",
  },
);

export function parseBuildArgs(args: string[]) {
  const doctor = args[0] === "doctor";
  let platform: string | undefined;
  let workflow: string | undefined;
  let upload = false;
  for (let i = doctor ? 1 : 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--upload" && !upload) upload = true;
    else if (arg === "--platform" && !platform && args[i + 1]) platform = args[++i];
    else if (arg === "--workflow" && !workflow && args[i + 1]) workflow = args[++i];
    else throw new Error(M().usage);
  }
  workflow ??= "mimi-seed-godot.yml";
  if (doctor) platform ??= "all";
  if (!platform || !["android", "ios", "all"].includes(platform) ||
      !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*\.ya?ml$/.test(workflow)) throw new Error(M().usage);
  return { doctor, platform, upload, workflow };
}

function gh(args: string[]): string {
  return execFileSync("gh", args, {
    encoding: "utf8", timeout: 30000, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GH_PROMPT_DISABLED: "1" },
  }).trim();
}

// Workflows declare dependencies per platform so private projects can keep
// their own build scripts and secret names without publishing them in the SDK.
export function cmdBuild(args: string[], run = gh, read = (file: string) => readFileSync(file, "utf8")) {
  const { doctor, workflow, platform, upload } = parseBuildArgs(args);
  const file = ".github/workflows/" + workflow;
  let local: string;
  try { local = read(file).replaceAll("\r\n", "\n"); }
  catch { throw new Error(M().workflow); }
  const required = new Set<string>();
  for (const target of platform === "all" ? ["android", "ios"] : [platform]) {
    for (const operation of upload ? ["build", "upload"] : ["build"]) {
      const prefix = "# mimi-seed: " + target + " " + operation + " ";
      const line = local.split("\n").find(row => row.startsWith(prefix));
      if (!line || !/^[A-Z0-9_]+(?: [A-Z0-9_]+)*$/.test(line.slice(prefix.length))) throw new Error(M().unsafe);
      for (const name of line.slice(prefix.length).split(" ")) required.add(name);
    }
  }

  let repo: string, branch: string, remote: string, secrets: Set<string>;
  try {
    const info = JSON.parse(run(["repo", "view", "--json", "nameWithOwner,defaultBranchRef"]));
    repo = info.nameWithOwner;
    branch = info.defaultBranchRef.name;
    const api = "repos/" + repo;
    remote = Buffer.from(run(["api", api + "/contents/" + file, "--jq", ".content"]), "base64").toString("utf8");
    secrets = new Set(run(["api", "--paginate", api + "/actions/secrets", "--jq", ".secrets[].name"]).split(/\r?\n/));
  } catch { throw new Error(M().github); }
  if (remote.replaceAll("\r\n", "\n") !== local) throw new Error(M().workflow);
  const missing = [...required].filter(name => !secrets.has(name));
  if (missing.length) throw new Error(M().missing + missing.join(", "));
  if (doctor) return M().checked;
  try {
    const result = run(["workflow", "run", workflow, "--repo", repo, "--ref", branch,
      "-f", "PLATFORM=" + (platform === "all" ? "both" : platform), "-f", "UPLOAD=" + upload]);
    return M().queued + (result ? "\n" + result : "");
  } catch { throw new Error(M().uncertain); }
}
