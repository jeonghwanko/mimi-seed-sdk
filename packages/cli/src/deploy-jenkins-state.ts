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
  partial: (version: string, code: number) => `업로드 후 확인 대기 중입니다. 새 빌드 대신 Jenkins ios-assign에서 IOS_VERSION=${version}, VERSION_CODE=${code}로 확인하고, 배정이 필요하면 UPLOAD를 켜세요. 완료 후 --watch-jenkins <복구 실행 번호>로 확인하세요.`,
  active: "진행 중이거나 요청 ID가 다릅니다. 실행 상태를 확인하세요.",
  cleared: "로컬 대기 기록만 보관 처리했습니다. Jenkins 실행은 변경되지 않았습니다.",
  missing: "재개할 Jenkins 실행 번호나 대기열 ID가 없습니다. Jenkins에서 요청 접수 여부를 확인하세요.",
  cancelled: "Jenkins 대기열에서 취소되었습니다.",
  mismatch: "Jenkins 실행 대상 또는 배포 결과가 일치하지 않거나 확인되지 않았습니다.",
  verified: (action: string, platform: string, version: string, code: number, sha: string) =>
    `확인한 작업: ${action} / ${platform} ${version} (${code}) / ${sha}`,
  status: (n: number) => `Jenkins #${n} 성공 (배포 여부 미검증)`,
}, {
  pending: (platform: string, file: string) => `Unresolved Jenkins request. mimi-seed deploy --local --ci jenkins --platform ${platform} --watch-jenkins pending (record: ${file})`,
  unavailable: "Jenkins unavailable for five minutes. Recheck the existing run.",
  partial: (version: string, code: number) => `Upload pending confirmation. Use ios-assign in Jenkins with IOS_VERSION=${version}, VERSION_CODE=${code}. Enable UPLOAD only to assign. Then use --watch-jenkins <recovery run>.`,
  active: "Request still active or ID mismatch. Check the current run.",
  cleared: "Archived the local pending record. Jenkins is unchanged.",
  missing: "No saved run or queue ID. Check Jenkins for acceptance before retrying.",
  cancelled: "Jenkins queue item was cancelled.",
  mismatch: "Jenkins target or deployment evidence is missing or mismatched.",
  verified: (action: string, platform: string, version: string, code: number, sha: string) =>
    `Confirmed action: ${action} / ${platform} ${version} (${code}) / ${sha}`,
  status: (n: number) => `Jenkins #${n} succeeded (deployment unverified)`,
});

export interface Pending {
  id: string;
  owner?: number;
  platform?: string;
  appId?: string;
  groupId?: string;
  phase?: "reserved" | "prepared" | "submitted" | "uploaded";
  version?: string;
  buildId?: string;
  code: number;
  commit?: string;
  queue?: string;
  run?: number;
}

export function journal(cfg: JenkinsConfig, job: string, platform: string) {
  const dir = join(os.homedir(), ".mimi-seed", "jenkins-runs");
  const path = (scope: string) => join(dir, createHash("sha256")
    .update(JSON.stringify([jenkinsBase(cfg.url), job, scope])).digest("hex") + ".json");
  // Old per-platform requests remain resumable. New callers compete for one
  // atomic link, including callers from another checkout of the same project.
  const shared = path("shared-release");
  const legacy = path(platform);
  const other = platform === "ios" ? "android" : "ios";
  const file = existsSync(legacy) ? legacy : shared;
  function assertAvailable() {
    for (const scope of [platform, other]) {
      if (existsSync(path(scope))) throw new Error(J().pending(scope, path(scope)));
    }
    if (existsSync(shared)) {
      const owner = JSON.parse(readFileSync(shared, "utf8")) as Pending;
      throw new Error(J().pending(owner.platform ?? platform, shared));
    }
  }
  function read(): Pending | undefined {
    if (!existsSync(file)) return;
    const item = JSON.parse(readFileSync(file, "utf8")) as Pending;
    if (item.platform && item.platform !== platform) throw new Error(J().pending(item.platform, file));
    if (!item.id || !Number.isSafeInteger(item.code) || (item.code < 1 && !(item.phase === "reserved" && item.code === 0)) ||
        (item.queue !== undefined && !/^[1-9][0-9]*$/.test(item.queue)) ||
        (item.run !== undefined && (!Number.isSafeInteger(item.run) || item.run < 1))) throw new Error(J().mismatch);
    return item;
  }
  function claim(item: Pending) {
    assertAvailable();
    item.platform = platform;
    const tmp = shared + "." + item.id;
    writeJsonAtomic(tmp, item, { mode: 0o600, dirMode: 0o700 });
    try { linkSync(tmp, shared); }
    catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause;
      throw new Error(J().pending(platform, file), { cause });
    } finally { unlinkSync(tmp); }
    return item;
  }
  return {
    file, read, assertAvailable,
    reserve(): Pending {
      return claim({ id: randomUUID(), code: 0, owner: process.pid, phase: "reserved" });
    },
    start(params: Record<string, string>): Pending {
      const code = Number(params.VERSION_CODE);
      if (!Number.isSafeInteger(code) || code < 1) throw new Error(J().mismatch);
      return claim({ id: randomUUID(), code, commit: params.EXPECTED_GIT_SHA, owner: process.pid });
    },
    archive(item: Pending) {
      if (read()?.id !== item.id) throw new Error(J().mismatch);
      writeJsonAtomic(file + "." + item.id + ".resolved", item, { mode: 0o600, dirMode: 0o700 });
      this.finish(item);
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

export interface Receipt {
  run: number;
  platform: string;
  version: string;
  versionCode: number;
  commit?: string;
  buildCommit?: string | null;
  verificationCommit?: string;
  uploadRun?: number;
  appId?: string;
  buildId?: string;
  groupId?: string;
  action: string;
  internalBuildState?: string;
}

export function describeReceipt(data: Receipt, platform: string, run: number, expected?: Pending): string {
  const recovery = data.action === "assign" || data.action === "verify";
  const source = recovery ? data.buildCommit : data.buildCommit ?? data.commit;
  const revision = data.verificationCommit ?? data.commit;
  if ((data.commit !== undefined && data.commit !== revision) ||
      (data.buildCommit === null && !recovery) ||
      (data.verificationCommit !== undefined && data.verificationCommit !== revision) ||
      data.run !== run || data.platform !== platform ||
      !Number.isSafeInteger(data.versionCode) || data.versionCode <= 0 ||
      typeof data.version !== "string" || !/^[0-9]+(?:\.[0-9]+){1,3}$/.test(data.version) ||
      !revision || !/^[a-f0-9]{40}$/.test(revision) ||
      (source != null && !/^[a-f0-9]{40}$/.test(source)) ||
      (!recovery && source !== revision) ||
      !(platform === "ios" ? ["publish", "assign", "verify", "build"] : ["publish", "build"]).includes(data.action) ||
      (platform === "ios" && data.action !== "build" && data.internalBuildState !== "IN_BETA_TESTING") ||
      (expected && (data.action !== "publish" || data.versionCode !== expected.code ||
        (expected.commit !== undefined && source !== expected.commit)))) throw new Error(J().mismatch);
  return J().verified(data.action, platform, data.version, data.versionCode, recovery ? `build=${source ?? "?"} / verification=${revision}` : revision);
}
