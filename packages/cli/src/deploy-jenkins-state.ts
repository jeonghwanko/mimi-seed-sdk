import { createHash, randomUUID } from "node:crypto";
import { existsSync, linkSync, readFileSync, unlinkSync } from "node:fs";
import { writeJsonAtomic } from "#core/atomic-write.js";
import os from "node:os";
import { join } from "node:path";
import { catalog } from "./i18n.js";
import { jenkinsBase } from "./jenkins-project.js";
import type { JenkinsConfig } from "./jenkins-config.js";

export const J = catalog({
  pending: (platform: string, file: string) => `미확인 Jenkins 요청이 있습니다. mimi-seed deploy --local --ci jenkins --platform ${platform} --watch-jenkins pending (기록: ${file})`,
  unavailable: "Jenkins 조회 오류가 5분간 계속됐습니다. 실행 상태를 다시 확인하세요.",
  missing: "재개할 Jenkins 실행 번호나 대기열 ID가 없습니다. Jenkins에서 요청 접수 여부를 확인하세요.",
  cancelled: "Jenkins 대기열에서 취소되었습니다.",
  mismatch: "Jenkins 실행 대상 또는 배포 결과가 일치하지 않거나 확인되지 않았습니다.",
  verified: (action: string, platform: string, version: string, code: number, sha: string) =>
    `확인한 작업: ${action} / ${platform} ${version} (${code}) / ${sha}`,
  status: (n: number) => `Jenkins #${n} 성공 (배포 여부 미검증)`,
}, {
  pending: (platform: string, file: string) => `Unresolved Jenkins request. mimi-seed deploy --local --ci jenkins --platform ${platform} --watch-jenkins pending (record: ${file})`,
  unavailable: "Jenkins unavailable for five minutes. Recheck the existing run.",
  missing: "No saved run or queue ID. Check Jenkins for acceptance before retrying.",
  cancelled: "Jenkins queue item was cancelled.",
  mismatch: "Jenkins target or deployment evidence is missing or mismatched.",
  verified: (action: string, platform: string, version: string, code: number, sha: string) =>
    `Confirmed action: ${action} / ${platform} ${version} (${code}) / ${sha}`,
  status: (n: number) => `Jenkins #${n} succeeded (deployment unverified)`,
});

export interface Pending {
  id: string;
  code: number;
  commit?: string;
  queue?: string;
  run?: number;
}

export function journal(cfg: JenkinsConfig, job: string, platform: string) {
  const dir = join(os.homedir(), ".mimi-seed", "jenkins-runs");
  const key = createHash("sha256").update(JSON.stringify([jenkinsBase(cfg.url), job, platform])).digest("hex");
  const file = join(dir, key + ".json");
  function read(): Pending | undefined {
    if (!existsSync(file)) return;
    const item = JSON.parse(readFileSync(file, "utf8")) as Pending;
    if (!item.id || !Number.isSafeInteger(item.code) || item.code < 1 ||
        (item.queue !== undefined && !/^[1-9][0-9]*$/.test(item.queue)) ||
        (item.run !== undefined && (!Number.isSafeInteger(item.run) || item.run < 1))) throw new Error(J().mismatch);
    return item;
  }
  return {
    file, read,
    start(params: Record<string, string>): Pending {
      const item = { id: randomUUID(), code: Number(params.VERSION_CODE), commit: params.EXPECTED_GIT_SHA };
      if (!Number.isSafeInteger(item.code) || item.code < 1) throw new Error(J().mismatch);
      // Claim the slot exclusively. A second invocation cannot replace an
      // existing run, and readers never observe a partially written record.
      const tmp = file + "." + item.id;
      writeJsonAtomic(tmp, item, { mode: 0o600, dirMode: 0o700 });
      try { linkSync(tmp, file); } finally { unlinkSync(tmp); }
      return item;
    },
    save(item: Pending) {
      if (read()?.id !== item.id) throw new Error(J().mismatch);
      writeJsonAtomic(file, item, { mode: 0o600, dirMode: 0o700 });
    },
    finish(item: Pending) {
      if (read()?.id === item.id) unlinkSync(file);
    },
  };
}

interface Receipt {
  run: number;
  platform: string;
  version: string;
  versionCode: number;
  commit: string;
  action: string;
  internalBuildState?: string;
}

export function describeReceipt(data: Receipt, platform: string, run: number, expected?: Pending): string {
  if (data.run !== run || data.platform !== platform ||
      !Number.isSafeInteger(data.versionCode) || data.versionCode <= 0 ||
      typeof data.version !== "string" || !/^[0-9]+(?:\.[0-9]+){1,3}$/.test(data.version) ||
      typeof data.commit !== "string" || !/^[a-f0-9]{40}$/.test(data.commit) ||
      !(platform === "ios" ? ["publish", "assign", "verify", "build"] : ["publish", "build"]).includes(data.action) ||
      (platform === "ios" && data.action !== "build" && data.internalBuildState !== "IN_BETA_TESTING") ||
      (expected && (data.action !== "publish" || data.versionCode !== expected.code ||
        (expected.commit !== undefined && data.commit !== expected.commit)))) throw new Error(J().mismatch);
  return J().verified(data.action, platform, data.version, data.versionCode, data.commit);
}
