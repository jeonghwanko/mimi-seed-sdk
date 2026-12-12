// Shared entry point for Release Doctor and the MCP billing check.
import { readBillingProject } from './billing/files.js';
import { appendGradleEvidence } from './billing/gradle.js';
import { evaluateBilling } from './billing/policy.js';
import { collectIapEvidence } from './billing/react-native-iap.js';
import type { BillingComplianceResult, BillingTransitiveResolver } from './billing/types.js';

export { playBillingSdkOverride } from './billing/iap-android.js';
export { reactNativeIapBundledBilling, reactNativeIapUpgradeTarget } from './billing/iap-versions.js';
export { billingVersionFromPom } from './billing/openiap.js';
export type {
  BillingComplianceResult, BillingComplianceStatus, BillingEvidence, BillingTransitiveResolver, ReactNativeIapBillingOverride,
} from './billing/types.js';

export async function checkBillingCompliance(
  projectPath: string,
  now = new Date(),
  options: { resolveTransitive?: BillingTransitiveResolver } = {},
): Promise<BillingComplianceResult> {
  const { root, texts, unreadPaths } = await readBillingProject(projectPath);
  const evidence = await collectIapEvidence(root, texts, options.resolveTransitive);
  appendGradleEvidence(root, texts, evidence);
  return evaluateBilling(root, now, evidence, unreadPaths);
}
