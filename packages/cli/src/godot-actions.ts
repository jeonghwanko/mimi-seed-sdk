import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { catalog } from "./i18n.js";

const workflow = ".github/workflows/mimi-seed-godot.yml";
const M = catalog(
  {
    version: "--godot-actions 뒤에 Godot 4.5 이상 표준판의 정확한 안정 버전을 한 번만 지정하세요 (예: 4.5.1).",
    project: "저장소 루트에 project.godot이 있는 Godot 4.5 이상 표준판 프로젝트에서 실행하세요. C#은 지원하지 않습니다.",
    conflict: "기존 파일 또는 링크를 보존했습니다. 경로를 확인하세요: " + workflow,
    created: "Godot 워크플로 생성: ",
    same: "동일한 Godot 워크플로 확인: ",
    next: "워크플로 상단 안내에 따라 GitHub Actions 변수와 서명 비밀값을 설정하고 기본 브랜치에 반영한 뒤 Actions → Godot mobile → Run workflow에서 실행하세요.",
  },
  {
    version: "Specify one exact stable standard Godot 4.5+ version after --godot-actions (e.g. 4.5.1).",
    project: "Run at a repository root containing project.godot for standard Godot 4.5+. C# is unsupported.",
    conflict: "Existing file or link preserved. Check " + workflow,
    created: "Created Godot workflow: ",
    same: "Verified identical Godot workflow: ",
    next: "Follow the workflow header to set Actions variables and signing secrets, commit to the default branch, then select Actions → Godot mobile → Run workflow.",
  },
);

function nestedProject(root: string): boolean {
  try {
    return execFileSync("git", ["rev-parse", "--show-prefix"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() !== "";
  } catch {
    return false; // A new project may not have a repository yet.
  }
}

export function setupGodotActions(root: string, args: string[]): string | undefined {
  const flag = "--godot-actions";
  const index = args.indexOf(flag);
  const version = args[index + 1];
  if (index < 0 && !args.some(a => a.startsWith(flag + "="))) return;
  if (index < 0 || args.lastIndexOf(flag) !== index || args.some(a => a.startsWith(flag + "=")) ||
      !/^4\.(?:[5-9]|[1-9]\d+)(?:\.[1-9]\d*)?$/.test(version ?? "")) {
    throw new Error(M().version);
  }
  const project = path.join(root, "project.godot");
  if (!fs.lstatSync(project, { throwIfNoEntry: false })?.isFile() ||
      nestedProject(root)) {
    throw new Error(M().project);
  }
  const config = fs.readFileSync(project, "utf8");
  if (!/^\[application\]\s*$/m.test(config) || /^config_version\s*=\s*[1-4]\s*$/m.test(config) ||
      /^\[dotnet\]|^config\/features\s*=.*"C#"/m.test(config)) throw new Error(M().project);

  const content = fs.readFileSync(new URL("../templates/godot.yml", import.meta.url), "utf8")
    .replaceAll("\r\n", "\n").replace("__VERSION__", version);
  const target = path.join(root, workflow);
  for (const dir of [path.join(root, ".github"), path.dirname(target)]) {
    const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (!stat) fs.mkdirSync(dir);
    else if (!stat.isDirectory()) throw new Error(M().conflict);
  }
  const existing = fs.lstatSync(target, { throwIfNoEntry: false });
  if (existing) {
    if (!existing.isFile() || fs.readFileSync(target, "utf8").replaceAll("\r\n", "\n") !== content) {
      throw new Error(M().conflict);
    }
  } else {
    fs.writeFileSync(target, content, { flag: "wx" });
  }
  return (existing ? M().same : M().created) + workflow + "\n" + M().next;
}
