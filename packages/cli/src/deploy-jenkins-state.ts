import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, unlinkSync } from "node:fs";
import { writeJsonAtomic } from "#core/atomic-write.js";
import os from "node:os";
import { basename, join } from "node:path";
import { catalog } from "./i18n.js";
import { jenkinsBase } from "./jenkins-project.js";
import type { JenkinsConfig } from "./jenkins-config.js";

export const J = catalog({
  planChanged: "배포 계획이 없거나 변경되었습니다. --dry-run으로 다시 확인하고 --plan-id <planId>와 --yes를 함께 사용하세요.",
  damaged: (path: string) => `손상된 Jenkins 대기 기록을 보존했습니다. 실행과 대기열을 확인하고 검증된 백업을 복구하세요. ${path}`,
  expired: (run: number) => `Jenkins 원본 #${run}을 찾을 수 없습니다. 보관된 접수 증빙과 원본 요청 ID를 확인하세요.`,
  replay: (run: number) => `동일한 요청의 #${run}에서 업로드 가능성이 있습니다. 실행 기록과 스토어 접수 결과를 확인하세요.`,
  pending: (platform: string, file: string) => `미확인 Jenkins 요청이 있습니다. mimi-seed deploy --local --ci jenkins --platform ${platform} --watch-jenkins pending (기록: ${file})`,
  unavailable: "Jenkins 조회 오류가 5분간 계속됐습니다. 실행 상태를 다시 확인하세요.",
  partial: (version: string, code: number) => `업로드 또는 배정 결과를 확인해야 합니다. 새 빌드 대신 Jenkins ios-assign에서 IOS_VERSION=${version}, VERSION_CODE=${code}로 확인하고, 배정이 필요하면 UPLOAD를 켜세요. 완료 후 --watch-jenkins <복구 실행 번호>로 확인하세요.`,
  active: "진행 중이거나 요청 ID가 다릅니다. 실행 상태를 확인하세요.",
  cleared: "로컬 대기 기록만 보관 처리했습니다. Jenkins 실행은 변경되지 않았습니다.",
  missing: "재개할 Jenkins 실행 번호나 대기열 ID가 없습니다. Jenkins에서 요청 접수 여부를 확인하세요.",
  cancelled: "Jenkins 대기열에서 취소되었습니다.",
  mismatch: "Jenkins 실행 대상 또는 배포 결과가 일치하지 않거나 확인되지 않았습니다.",
  verified: (action: string, platform: string, version: string, code: number, sha: string) =>
    `확인한 작업: ${action} / ${platform} ${version} (${code}) / ${sha}`,
  status: (n: number) => `Jenkins #${n} 성공 (배포 여부 미검증)`,
}, {
  planChanged: "Missing or changed deployment plan. Preview with --dry-run and pass --plan-id <planId> with --yes.",
  damaged: (path: string) => `Damaged Jenkins record preserved. Check the run and queue and restore a verified backup. ${path}`,
  expired: (run: number) => `Original Jenkins run #${run} unavailable. Check the retained acceptance evidence and request ID.`,
  replay: (run: number) => `Another run #${run} may have uploaded this request. Inspect the run and store acceptance before clearing.`,
  pending: (platform: string, file: string) => `Unresolved Jenkins request. mimi-seed deploy --local --ci jenkins --platform ${platform} --watch-jenkins pending (record: ${file})`,
  unavailable: "Jenkins unavailable for five minutes. Recheck the existing run.",
  partial: (version: string, code: number) => `Upload or assignment pending confirmation. Use ios-assign in Jenkins with IOS_VERSION=${version}, VERSION_CODE=${code}. Enable UPLOAD only to assign. Then use --watch-jenkins <recovery run>.`,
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
  revision?: number;
  repository?: string;
  requireReceipt?: boolean;
  controller?: string;
  job?: string;
  planId?: string;
  sourceCommit?: string;
  assetCommit?: string;
  completed?: Receipt;
  platform?: string;
  appId?: string;
  groupId?: string;
  phase?: "reserved" | "prepared" | "submitted" | "uploaded" | "uncertain";
  version?: string;
  buildId?: string;
  code: number;
  commit?: string;
  queue?: string;
  run?: number;
}

interface Recovery {
  id: string;
  repository: string;
  job: string;
  controller: string;
  version: string;
  code: number;
  uploadRun: number;
  requestId: string;
  run?: number;
}

// Publish a non-empty directory atomically. Its unique child prevents a
// delayed owner (or stale-lock cleaner) from removing a successor's lock.
// No Git, HTTP or callbacks outside this module run inside the guard.
function locked<T>(dir: string, operation: () => T): T {
  const gate = join(dir, ".journal-lock");
  const token = process.pid + "-" + randomUUID();
  const staging = join(dir, "." + token);
  mkdirSync(join(staging, token), { recursive: true, mode: 0o700 });
  function discard(path: string, owner: string) {
    for (const part of [join(path, owner), path]) {
      try { rmdirSync(part); }
      catch (error) {
        if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      }
    }
  }
  let held = false;
  try {
    for (let attempt = 0; attempt < 100; attempt++) {
      try { renameSync(staging, gate); held = true; break; }
      catch (error) {
        if (!["EEXIST", "ENOTEMPTY", "EPERM", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      }
      let owners: string[];
      try { owners = readdirSync(gate); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      if (!owners.length) {
        try { rmdirSync(gate); }
        catch (error) {
          if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
        }
        continue;
      }
      const owner = owners[0];
      if (owners.length !== 1 || !/^[1-9]\d*-[a-f0-9-]{36}$/.test(owner)) throw new Error(J().mismatch);
      const pid = Number(owner.split("-")[0]);
      if (pid === process.pid) throw new Error(J().active);
      try { process.kill(pid, 0); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
        discard(gate, owner);
        continue;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
    if (!held) throw new Error(J().active);
    return operation();
  } finally { discard(held ? gate : staging, token); }
}

export function journal(cfg: JenkinsConfig, job: string, platform: string, repositoryScope?: string) {
  const dir = join(os.homedir(), ".mimi-seed", "jenkins-runs");
  const path = (scope: string, name = job) => join(dir, createHash("sha256")
    .update(JSON.stringify([jenkinsBase(cfg.url), name, scope])).digest("hex") + ".json");
  // Old per-platform requests remain resumable. New callers compete for one
  // shared slot, including callers from another checkout of the same project.
  const shared = path("shared-release");
  const legacy = path(platform);
  const other = platform === "ios" ? "android" : "ios";
  const current = () => existsSync(legacy) ? legacy : shared;
  const childFile = path("ios-recovery") + ".recovery";
  function child() {
    if (!existsSync(childFile)) return;
    const value = JSON.parse(readFileSync(childFile, "utf8")) as Recovery;
    if (!value?.id || !value.repository || value.job !== job || value.controller !== jenkinsBase(cfg.url) ||
        (repositoryScope && value.repository !== repositoryScope) ||
        !Number.isSafeInteger(value.uploadRun) || value.uploadRun < 1 ||
        (value.run !== undefined && (!Number.isSafeInteger(value.run) || value.run <= value.uploadRun))) throw new Error(J().mismatch);
    return value;
  }
  function assertNoRecovery(repository?: string) {
    if (existsSync(childFile)) throw new Error(J().active);
    if (!repository) return;
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".recovery")) continue;
      const recovery = JSON.parse(readFileSync(join(dir, name), "utf8")) as Recovery;
      if (recovery.repository === repository) throw new Error(J().active);
    }
  }
  function assertAvailable() {
    assertNoRecovery(repositoryScope);
    for (const scope of [platform, other]) {
      if (existsSync(path(scope))) throw new Error(J().pending(scope, path(scope)));
    }
    if (existsSync(shared)) {
      const owner = decode(shared);
      throw new Error(J().pending(owner.platform ?? platform, shared));
    }
  }
  function decode(file: string): Pending {
    let item: Pending;
    try { item = JSON.parse(readFileSync(file, "utf8")) as Pending; }
    catch (cause) { throw new Error(J().damaged(file), { cause }); }
    if (!item || typeof item.id !== "string" || !item.id ||
        !Number.isSafeInteger(item.revision ?? 0)) throw new Error(J().damaged(file));
    return item;
  }
  function read(): Pending | undefined {
    const file = current();
    if (!existsSync(file)) return;
    const item = decode(file);
    if (repositoryScope && item.repository !== repositoryScope) throw new Error(J().mismatch);
    if (item.platform && item.platform !== platform) throw new Error(J().pending(item.platform, file));
    if (!item.id || !Number.isSafeInteger(item.code) || (item.code < 1 && !(item.phase === "reserved" && item.code === 0)) ||
        (item.queue !== undefined && !/^[1-9][0-9]*$/.test(item.queue)) ||
        (item.run !== undefined && (!Number.isSafeInteger(item.run) || item.run < 1))) throw new Error(J().mismatch);
    return item;
  }
  const options = { mode: 0o600, dirMode: 0o700 };
  // An independent repository index protects sibling jobs even if the job
  // JSON is unreadable. Stale pointers are checked under the same guard.
  const indexPath = (repository: string) => join(dir,
    "repo-" + createHash("sha256").update(repository).digest("hex") + ".index");
  function ownerRef(repository: string) {
    const index = indexPath(repository);
    if (!existsSync(index)) return;
    let ref: { name: string; id?: string; repository?: string };
    try {
      const data = JSON.parse(readFileSync(index, "utf8"));
      // Legacy pointers contain just the journal basename.
      ref = typeof data === "string" ? { name: data } : data;
      if (!ref || typeof ref.name !== "string" || !/^[a-f0-9]{64}[.]json$/.test(ref.name) ||
          (typeof data !== "string" && (!ref.id || typeof ref.id !== "string" || ref.repository !== repository))) {
        throw new Error(J().mismatch);
      }
    } catch (cause) { throw new Error(J().damaged(index), { cause }); }
    return ref;
  }
  function reserveRepository(repository: string, id: string) {
    const index = indexPath(repository);
    const ref = ownerRef(repository);
    if (ref && existsSync(join(dir, ref.name))) {
      const file = join(dir, ref.name);
      const owner = decode(file);
      if (!owner.repository || (ref.id && (ref.id !== owner.id || owner.repository !== repository))) {
        throw new Error(J().damaged(file));
      }
      if (owner.repository === repository) throw new Error(J().pending(owner.platform ?? platform, file));
    }
    // Upgrade readable pre-index journals without parsing unrelated broken
    // records as owners. A corrupt record still blocks its own job.
    for (const name of readdirSync(dir)) {
      if (!/^[a-f0-9]{64}[.]json$/.test(name)) continue;
      const path = join(dir, name);
      const raw = readFileSync(path, "utf8");
      let other: Pending;
      try { other = JSON.parse(raw) as Pending; }
      catch (cause) {
        // The job and repository index were checked strictly above. Preserve unrelated malformed journals.
        if (!(cause instanceof SyntaxError)) throw cause;
        continue;
      }
      if (other?.repository === repository) throw new Error(J().pending(other.platform ?? platform, path));
    }
    writeJsonAtomic(index, { name: basename(shared), repository, id }, options);
  }
  // Both files are protected by the same process lock. Remove the pointer
  // first so a crash leaves a discoverable journal, never a recycled owner.
  function removeOwner(stored: Pending) {
    assertNoRecovery(stored.repository);
    const file = current();
    if (stored.repository) {
      const ref = ownerRef(stored.repository);
      if (ref && (ref.name !== basename(file) || (ref.id && ref.id !== stored.id))) throw new Error(J().damaged(file));
      if (ref) unlinkSync(indexPath(stored.repository));
    }
    unlinkSync(file);
  }
  // A request is authorized once, after the version commit, before any POST.
  // Only the lease is mutable. Neither the approval nor a completed receipt
  // is an active lock. Both are scoped by controller, job and platform.
  const approvalPath = (id: string) => path("approval-" + platform + "-" + id) + ".approval";
  const receiptPath = (run: number) => path("receipt-" + platform + "-" + run) + ".receipt";
  function approval(item: Pending) {
    const { id, repository, platform, controller, job, planId, sourceCommit, assetCommit, code, version, commit, appId } = item;
    return { id, repository, platform, controller, job, planId, sourceCommit, assetCommit, code, version, commit, appId };
  }
  function assertApproved(item: Pending) {
    if (!item.planId) {
      if (item.assetCommit || existsSync(approvalPath(item.id))) throw new Error(J().mismatch);
      return; // Pre-plan receipts have no approval file.
    }
    const approved = decode(approvalPath(item.id));
    if (JSON.stringify(approval(approved)) !== JSON.stringify(approval({ ...item, appId: approved.appId ? item.appId : undefined }))) throw new Error(J().mismatch);
  }
  function completed(run: number) {
    const file = receiptPath(run);
    if (!existsSync(file)) return;
    const item = decode(file);
    validateCompletion(item, run);
    return item;
  }
  function validateCompletion(item: Pending, run: number) {
    const data = item.completed;
    assertApproved(item);
    if (!data || item.phase !== "uploaded" || item.run !== run || item.job !== job || item.controller !== jenkinsBase(cfg.url) ||
        item.platform !== platform || (repositoryScope && item.repository !== repositoryScope) ||
        !Number.isSafeInteger(data.run) || data.run < 1 || data.assetCommit !== item.assetCommit ||
        (data.action === "publish" ? data.run !== run : !["assign", "verify"].includes(data.action) || data.run <= run) ||
        data.platform !== platform || data.uploadRun !== run || data.buildCommit !== item.commit ||
        data.versionCode !== item.code || data.version !== item.version || data.planId !== item.planId ||
        data.internalBuildState !== "IN_BETA_TESTING" || !item.buildId || !item.appId || !item.groupId ||
        data.appId !== item.appId || data.groupId !== item.groupId || data.buildId !== item.buildId) {
      throw new Error(J().mismatch);
    }
    describeReceipt(data, platform, data.run);
  }
  function proofFor(run?: number) {
    const proof = run ? completed(run) : undefined;
    if (proof) return proof;
    const item = read();
    if (!item || (run && item.run !== run)) throw new Error(J().missing);
    assertApproved(item);
    return item;
  }
  function checkSnapshot(stored: Pending | undefined, item: Pending) {
    if (!stored || stored.id !== item.id || (stored.revision ?? 0) !== (item.revision ?? 0)) throw new Error(J().mismatch);
  }
  function claim(item: Pending) {
    return locked(dir, () => {
      assertAvailable();
      assertNoRecovery(item.repository);
      // Retire orphan pointers from an older client before reuse of this job.
      for (const name of readdirSync(dir)) {
        if (!/^repo-[a-f0-9]{64}\.index$/.test(name)) continue;
        const index = join(dir, name);
        const raw = readFileSync(index, "utf8");
        let ref;
        try { ref = JSON.parse(raw); }
        catch (cause) {
          // Only the requested index must be parseable. Keep other damaged indexes for diagnosis.
          if (!(cause instanceof SyntaxError)) throw cause;
          continue;
        }
        if ((typeof ref === "string" ? ref : ref?.name) === basename(shared)) unlinkSync(index);
      }
      if (item.repository) reserveRepository(item.repository, item.id);
      item.platform = platform;
      item.controller = jenkinsBase(cfg.url);
      item.job = job;
      writeJsonAtomic(shared, item, options);
      return item;
    });
  }
  return {
    get file() { return current(); },
    // Resolve via the original repository reservation even after a job rename.
    // Never select a credential or a controller from a journal.
    originalJob(repository: string, run?: number, recoveryId?: string) {
      return locked(dir, () => {
        // Completed runs outlive the mutable repository pointer. The files
        // themselves are the durable index. Never guess across reused numbers.
        if (run || recoveryId) {
          const jobs = new Set<string>();
          for (const name of readdirSync(dir)) {
            if (!name.endsWith(".receipt") && !name.endsWith(".recovery")) continue;
            let value;
            try { value = JSON.parse(readFileSync(join(dir, name), "utf8")); }
            catch { continue; } // The selected proof is read strictly by completed()/child().
            if (!value || value.repository !== repository || value.controller !== jenkinsBase(cfg.url) ||
                typeof value.job !== "string" || !value.job) continue;
            if (name.endsWith(".recovery")) {
              if (platform === "ios" && (recoveryId ? recoveryId === value.id : value.run === run || value.uploadRun === run) &&
                  name === basename(path("ios-recovery", value.job)) + ".recovery") jobs.add(value.job);
            } else if (run && value.platform === platform && (value.run === run || value.completed?.run === run) &&
                name === basename(path("receipt-" + platform + "-" + value.run, value.job)) + ".receipt") jobs.add(value.job);
          }
          if (jobs.size > 1) throw new Error(J().mismatch);
          for (const resolved of jobs) return resolved;
        }
        const ref = ownerRef(repository);
        if (!ref || !existsSync(join(dir, ref.name))) return job;
        const saved = decode(join(dir, ref.name));
        if (ref.id && saved.id !== ref.id) throw new Error(J().mismatch);
        if (saved.repository !== repository || saved.platform !== platform) throw new Error(J().mismatch);
        if (!saved.job && ref.name === basename(shared)) return job;
        if (!saved.job || saved.controller !== jenkinsBase(cfg.url) ||
            ref.name !== basename(path("shared-release", saved.job))) throw new Error(J().mismatch);
        return saved.job;
      });
    },
    read: () => locked(dir, read),
    completed: (run: number) => locked(dir, () => completed(run)),
    authorizeCompletion: (item: Pending) => locked(dir, () => {
      checkSnapshot(read(), item);
      assertApproved(item);
    }),
    // Allocate before Jenkins can queue a mutation. The child owns both
    // the job and the repo/ref until terminal evidence or explicit cancellation.
    approveRecovery: (run: number) => locked(dir, () => {
      if (!repositoryScope || platform !== "ios") throw new Error(J().mismatch);
      assertNoRecovery(repositoryScope);
      const source = proofFor(run);
      if (!source.requireReceipt || !source.planId || !source.version || !source.commit ||
          !["submitted", "uploaded", "uncertain"].includes(source.phase ?? "")) throw new Error(J().mismatch);
      if (source.completed) {
        assertAvailable();
        const ref = ownerRef(repositoryScope);
        if (ref && existsSync(join(dir, ref.name))) throw new Error(J().active);
      } else if (read()?.id !== source.id) throw new Error(J().mismatch);
      const recovery: Recovery = { id: randomUUID(), repository: repositoryScope, job,
        controller: jenkinsBase(cfg.url), version: source.version, code: source.code, uploadRun: run, requestId: source.id };
      writeJsonAtomic(childFile, recovery, options);
      return recovery;
    }),
    recovery: () => locked(dir, child),
    endRecovery: (id: string, run?: number) => locked(dir, () => {
      const held = child();
      if (!held || held.id !== id || held.run !== run) throw new Error(J().mismatch);
      unlinkSync(childFile);
    }),
    authorization: (run?: number, recoveryId?: string, recoveryRun?: number) => locked(dir, () => {
      const item = proofFor(run);
      if (recoveryId || recoveryRun) {
        const held = child();
        if (!held || held.id !== recoveryId || held.uploadRun !== run || held.requestId !== item.id ||
            held.version !== item.version || held.code !== item.code || !recoveryRun || !Number.isSafeInteger(recoveryRun) ||
            recoveryRun <= held.uploadRun || (held.run && held.run !== recoveryRun)) throw new Error(J().mismatch);
        if (!held.run) writeJsonAtomic(childFile, { ...held, run: recoveryRun }, options);
      }
      return item;
    }),
    assertAvailable: () => locked(dir, assertAvailable),
    reserve(repository?: string, requireReceipt = true,
      plan?: Pick<Pending, "planId" | "sourceCommit" | "assetCommit" | "version" | "appId">): Pending {
      return claim({ ...plan, id: randomUUID(), code: 0, owner: process.pid, phase: "reserved", repository, requireReceipt });
    },
    start(params: Record<string, string>, requireReceipt = true, repository = repositoryScope): Pending {
      const code = Number(params.VERSION_CODE);
      if (!Number.isSafeInteger(code) || code < 1) throw new Error(J().mismatch);
      return claim({ id: randomUUID(), code, requireReceipt, repository, commit: params.EXPECTED_GIT_SHA, version: params.EXPECTED_APP_VERSION,
        planId: params.DEPLOY_PLAN_ID, appId: params.EXPECTED_STORE_ID, owner: process.pid });
    },
    archive(item: Pending) {
      locked(dir, () => {
        const stored = read();
        checkSnapshot(stored, item);
        assertNoRecovery(item.repository);
        writeJsonAtomic(current() + "." + item.id + ".resolved", stored, options);
        if (stored) removeOwner(stored);
      });
    },
    save(item: Pending) {
      locked(dir, () => {
        const stored = read();
        checkSnapshot(stored, item);
        if (!stored || (stored.phase === "uploaded" && item.phase !== "uploaded") ||
            (stored.code && stored.code !== item.code) ||
            (["queue", "run", "commit", "job", "controller", "planId", "sourceCommit", "assetCommit", "version", "appId", "groupId", "buildId"] as const)
              .some(key => stored[key] !== undefined && stored[key] !== item[key])) throw new Error(J().mismatch);
        if (item.planId && item.phase === "submitted" && stored.phase === "prepared") {
          if (!item.repository || !item.sourceCommit || !item.version || !item.commit || !item.code ||
              !/^[a-f0-9]{64}$/.test(item.planId)) throw new Error(J().mismatch);
          const file = approvalPath(item.id);
          if (existsSync(file)) assertApproved(item);
          else writeJsonAtomic(file, approval(item), options);
        }
        const revision = (stored.revision ?? 0) + 1;
        writeJsonAtomic(current(), { ...stored, ...item, repository: stored.repository, requireReceipt: stored.requireReceipt, revision }, options);
        item.revision = revision;
      });
    },
    finish(item: Pending, verified?: Receipt) {
      locked(dir, () => {
        const stored = read();
        if (stored?.id !== item.id) return;
        checkSnapshot(stored, item);
        if (verified && platform === "ios" && verified.uploadRun && verified.buildId && verified.appId && verified.groupId) {
          assertNoRecovery(stored.repository);
          assertApproved(stored);
          if (item.run !== verified.uploadRun || (stored.version && stored.version !== verified.version) ||
              (stored.appId && stored.appId !== verified.appId) || (stored.groupId && stored.groupId !== verified.groupId) ||
              (stored.buildId && stored.buildId !== verified.buildId)) throw new Error(J().mismatch);
          const proof: Pending = { ...stored, phase: "uploaded", run: verified.uploadRun,
            version: verified.version, appId: verified.appId, buildId: verified.buildId, groupId: verified.groupId,
            completed: verified };
          validateCompletion(proof, verified.uploadRun);
          const prior = completed(verified.uploadRun);
          if (prior) {
            if (prior.id !== stored.id || prior.buildId !== proof.buildId || prior.commit !== proof.commit ||
                prior.groupId !== proof.groupId || prior.appId !== proof.appId) throw new Error(J().mismatch);
          } else writeJsonAtomic(receiptPath(verified.uploadRun), proof, options);
        }
        removeOwner(stored);
      });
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
  assetCommit?: string;
  accepted?: boolean;
  planId?: string;
  requestId?: string;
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
      (platform === "ios" && data.action !== "build" && (data.internalBuildState !== "IN_BETA_TESTING" ||
        !Number.isSafeInteger(data.uploadRun) || !data.uploadRun || data.uploadRun < 1 || !data.buildCommit ||
        [data.appId, data.buildId, data.groupId].some(id => typeof id !== "string" || !id.trim() || id.trim() !== id))) ||
      (expected && (data.action !== "publish" || data.versionCode !== expected.code ||
        (expected.version !== undefined && expected.version !== data.version) ||
        (expected.planId !== undefined && data.planId !== expected.planId) ||
        (expected.assetCommit !== undefined && data.assetCommit !== expected.assetCommit) ||
        (expected.appId !== undefined && data.appId !== expected.appId) ||
        (expected.commit !== undefined && source !== expected.commit)))) throw new Error(J().mismatch);
  return J().verified(data.action, platform, data.version, data.versionCode, recovery ? `build=${source ?? "?"} / verification=${revision}` : revision);
}
