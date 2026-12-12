import * as detect from "./credential-detection.js";
import type { CredentialSpecs } from "./credential-types.js";

export const CI_CREDENTIALS: CredentialSpecs<"ci"> = [
  {
    id: "github",
    label: {
      ko: "GitHub Actions",
      en: "GitHub Actions",
    },
    requirement: "optional",
    group: "ci",
    file: "~/.mimi-seed/ci.json",
    fix: "mimi-seed auth ci",
    setup: { kind: "cli", handler: "github" },
    obtain: {
      ko: [
        "GitHub → Settings → Developer settings → Personal access tokens",
        "⚠️ 스코프 **`repo` 와 `workflow` 를 둘 다** 체크해야 한다.",
        "   `workflow` 가 없으면 워크플로 dispatch 가 403 으로 막힌다.",
        "그 외: owner(조직/사용자) · repo 이름. GitHub Enterprise 면 host URL 도.",
      ],
      en: [
        "GitHub → Settings → Developer settings → Personal access tokens",
        "⚠️ Check **both the `repo` and `workflow`** scopes.",
        "   Without `workflow`, dispatching a workflow fails with 403 (reading still works).",
        "Also: owner (org/user) · repo name. Plus the host URL on GitHub Enterprise.",
      ],
    },
    docsAnchor: "ci-github-gitlab",
    detect: (home) => detect.ci(home, "github"),
  },
  {
    id: "gitlab",
    label: {
      ko: "GitLab CI",
      en: "GitLab CI",
    },
    requirement: "optional",
    group: "ci",
    file: "~/.mimi-seed/ci.json",
    fix: "mimi-seed auth ci",
    setup: { kind: "cli", handler: "gitlab" },
    obtain: {
      ko: [
        "GitLab → 사용자 설정 → Access Tokens → `api` 스코프로 발급 (glpat-…)",
        "그 외: namespace/group · 프로젝트 이름. self-hosted 면 URL 도.",
      ],
      en: [
        "GitLab → User settings → Access tokens → issue one with the `api` scope (glpat-…)",
        "Also: namespace/group · project name. Plus the URL if self-hosted.",
      ],
    },
    docsAnchor: "ci-github-gitlab",
    detect: (home) => detect.ci(home, "gitlab"),
  },
  {
    id: "jenkins",
    label: {
      ko: "Jenkins",
      en: "Jenkins",
    },
    requirement: "optional",
    group: "ci",
    file: "~/.mimi-seed/jenkins.json",
    fix: "mimi-seed auth jenkins",
    setup: { kind: "mcp-bin", bin: "mimi-seed-jenkins-auth" },
    obtain: {
      ko: [
        "Jenkins → [사용자 이름] → 설정 → API Token → \"Add new Token\"",
        "비밀번호가 아니라 **API Token** 이다.",
        "로컬 Jenkins 가 없어도 회사/원격 서버 URL 을 그대로 쓰면 된다.",
      ],
      en: [
        "Jenkins → [your name] → Configure → API Token → \"Add new Token\"",
        "That is an **API token**, not your password.",
        "No local Jenkins needed — a company or remote server URL works just as well.",
      ],
    },
    docsAnchor: "jenkins",
    detect: detect.jenkins,
  },
];
