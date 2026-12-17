import { J, type Pending, type Receipt } from "./deploy-jenkins-state.js";

export type Status = { building?: boolean; result?: string | null; queueId?: number; number?: number; description?: string;
  actions?: { causes?: { _class?: string }[]; parameters?: { name: string; value: string | boolean }[] }[] };

export function parameters(status: Status): Record<string, string> {
  const result: Record<string, string> = Object.create(null);
  for (const p of (status.actions ?? []).flatMap(a => a.parameters ?? [])) {
    if (p.name in result && result[p.name] !== String(p.value)) throw new Error(J().mismatch);
    result[p.name] = String(p.value);
  }
  return result;
}

// The controller retains build metadata longer than artifacts. Fall back
// only to a matching machine-readable line from that very run.
export function archived(status: Status, name: string): Receipt | undefined {
  const prefix = name + "=";
  const lines = status.description?.split("\n").filter(v => v.startsWith(prefix)) ?? [];
  if (lines.length > 1) throw new Error(J().mismatch);
  const [line] = lines;
  if (!line) return;
  return record<Receipt>(JSON.parse(line.slice(prefix.length)));
}

export function record<T>(value: unknown): T {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(J().mismatch);
  return value as T;
}

export function matchParameters(status: Status, data: Receipt, platform: string, run: number) {
  const p = parameters(status);
  const target = p.BUILD_TARGET || p.PLATFORM;
  const recovery = target ? target === "ios-assign" : ["assign", "verify"].includes(data.action);
  const uploading = p.BUILD_TARGET ?
    p[platform === "ios" ? "IOS_UPLOAD_TO_TESTFLIGHT" : "ANDROID_PUBLISH_TO_GOOGLEPLAY"] : p.UPLOAD;
  if (target && target !== "both" && (recovery ? "ios" : target) !== platform) throw new Error(J().mismatch);
  const revision = data.verificationCommit ?? data.commit ?? data.buildCommit;
  if ((data.commit !== undefined && data.commit !== revision) ||
      (!recovery && data.buildCommit !== undefined && data.buildCommit !== revision) ||
      data.run !== run || data.platform !== platform ||
      (p.VERSION_CODE && p.VERSION_CODE !== String(data.versionCode)) ||
      (p.IOS_VERSION && p.IOS_VERSION !== data.version) ||
      (p.DEPLOY_PLAN_ID && p.DEPLOY_PLAN_ID !== data.planId) ||
      (p.EXPECTED_ASSET_SHA && p.EXPECTED_ASSET_SHA !== data.assetCommit) ||
      (p.EXPECTED_STORE_ID && p.EXPECTED_STORE_ID !== data.appId) ||
      (p.EXPECTED_APP_VERSION && p.EXPECTED_APP_VERSION !== data.version) ||
      (p.EXPECTED_GIT_SHA && revision !== p.EXPECTED_GIT_SHA) ||
      (target && recovery !== ["assign", "verify"].includes(data.action)) ||
      (uploading !== undefined && (uploading === "true") !== ["publish", "assign", "uploaded", "uploading", "prepared", "not-started", "uncertain"].includes(data.action))) {
    throw new Error(J().mismatch);
  }
}

export function replay(status: Status) {
  return status.actions?.some(a => a.causes?.some(c => c._class?.endsWith(".ReplayCause"))) ?? false;
}

const identifier = (value: unknown) => typeof value === "string" && value.trim() === value && value.length > 0;

export function checkpoint(item: Pending, status: Status, run: number, upload: Receipt, legacyRead = false): Pending {
  matchParameters(status, upload, "ios", run);
  const p = parameters(status);
  const requested = p.DEPLOY_REQUEST_ID;
  if (item.assetCommit && (upload.assetCommit !== item.assetCommit ||
      (status.number !== undefined && p.EXPECTED_ASSET_SHA !== item.assetCommit))) throw new Error(J().mismatch);
  if (item.planId && (upload.planId !== item.planId ||
      (status.number !== undefined && ((item.id && requested !== item.id) || !requested || p.DEPLOY_PLAN_ID !== item.planId ||
        p.EXPECTED_APP_VERSION !== item.version || p.EXPECTED_GIT_SHA !== item.commit || p.VERSION_CODE !== String(item.code) ||
        (p.EXPECTED_STORE_ID && p.EXPECTED_STORE_ID !== upload.appId))))) {
    throw new Error(J().mismatch);
  }
  const id = item.id || requested || undefined;
  if ((requested && requested !== id) || upload.requestId !== id ||
      (id && !identifier(id))) throw new Error(J().mismatch);
  const legacy = legacyRead && !id && upload.accepted === undefined && upload.action === "uploaded" &&
    [upload.appId, upload.buildId, upload.groupId].every(identifier);
  if (!legacy && upload.accepted !== (upload.action === "uploaded")) throw new Error(J().mismatch);
  if (!["uploaded", "uploading", "prepared", "not-started", "uncertain"].includes(upload.action) || !item.commit || upload.buildCommit !== item.commit ||
      upload.versionCode !== item.code || !/^\d+\.\d+\.\d+$/.test(upload.version) ||
      (item.run && item.run !== run) || (item.version && item.version !== upload.version)) throw new Error(J().mismatch);
  if (["prepared", "not-started"].includes(upload.action) && upload.buildId !== undefined) throw new Error(J().mismatch);
  const result: Pending = { ...item, planId: item.planId ?? upload.planId, run, version: upload.version, phase: upload.action === "uploaded" ? "uploaded" : "uncertain" };
  for (const key of ["appId", "buildId", "groupId"] as const) {
    if (upload[key] === undefined) continue;
    if (!identifier(upload[key]) || (item[key] && item[key] !== upload[key])) throw new Error(J().mismatch);
    result[key] = upload[key];
  }
  return result;
}

export function matchesUpload(item: Pending, receipt: Receipt): boolean {
  return item.phase === "uploaded" && !!item.run && receipt.uploadRun === item.run &&
    (!item.planId || receipt.planId === item.planId) && (!item.assetCommit || item.assetCommit === receipt.assetCommit) &&
    !!item.commit && receipt.buildCommit === item.commit && receipt.versionCode === item.code &&
    receipt.version === item.version && receipt.internalBuildState === "IN_BETA_TESTING" &&
    (["appId", "buildId", "groupId"] as const).every(k => identifier(item[k]) && item[k] === receipt[k]) &&
    ["publish", "verify", "assign"].includes(receipt.action);
}
