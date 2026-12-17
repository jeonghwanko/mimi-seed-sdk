import { J, type Pending, type Receipt } from "./deploy-jenkins-state.js";

export type Status = { building?: boolean; result?: string | null; queueId?: number; number?: number; description?: string;
  actions?: { parameters?: { name: string; value: string | boolean }[] }[] };

export function parameters(status: Status): Record<string, string> {
  return Object.fromEntries((status.actions ?? []).flatMap(a => a.parameters ?? [])
    .map(p => [p.name, String(p.value)]));
}

// The controller retains build metadata longer than artifacts. Fall back
// only to a matching machine-readable line from that very run.
export function archived(status: Status, name: string): Receipt | undefined {
  const prefix = name + "=";
  const line = status.description?.split("\n").find(v => v.startsWith(prefix));
  return line ? JSON.parse(line.slice(prefix.length)) as Receipt : undefined;
}

export function matchParameters(status: Status, data: Receipt, platform: string, run: number) {
  const p = parameters(status);
  const target = p.BUILD_TARGET || p.PLATFORM;
  const recovery = target === "ios-assign";
  const uploading = p.BUILD_TARGET ?
    p[platform === "ios" ? "IOS_UPLOAD_TO_TESTFLIGHT" : "ANDROID_PUBLISH_TO_GOOGLEPLAY"] : p.UPLOAD;
  if (target && target !== "both" && (recovery ? "ios" : target) !== platform) throw new Error(J().mismatch);
  if (data.run !== run || data.platform !== platform ||
      (p.VERSION_CODE && p.VERSION_CODE !== String(data.versionCode)) ||
      (p.IOS_VERSION && p.IOS_VERSION !== data.version) ||
      (p.EXPECTED_GIT_SHA && (data.commit ?? data.buildCommit) !== p.EXPECTED_GIT_SHA) ||
      (target && recovery !== ["assign", "verify"].includes(data.action)) ||
      (uploading !== undefined && (uploading === "true") !== ["publish", "assign", "uploaded"].includes(data.action))) {
    throw new Error(J().mismatch);
  }
}

export function matchesUpload(item: Pending, receipt: Receipt): boolean {
  return item.phase === "uploaded" && !!item.run && receipt.uploadRun === item.run &&
    !!item.commit && receipt.buildCommit === item.commit && receipt.versionCode === item.code &&
    receipt.version === item.version && !!receipt.buildId && !!receipt.groupId &&
    (!item.buildId || item.buildId === receipt.buildId) && receipt.internalBuildState === "IN_BETA_TESTING" &&
    ["verify", "assign"].includes(receipt.action);
}
