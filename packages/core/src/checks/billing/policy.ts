import { reactNativeIapUpgradeTarget } from './iap-versions.js';
import type { BillingComplianceResult, BillingComplianceStatus, BillingEvidence } from './types.js';

const BILLING_SUPPORT_SCHEDULE = [
  { major: 5, submissionDeadline: '2024-08-31', extensionDeadline: '2024-11-01' },
  { major: 6, submissionDeadline: '2025-08-31', extensionDeadline: '2025-11-01' },
  { major: 7, submissionDeadline: '2026-08-31', extensionDeadline: '2026-11-01' },
  { major: 8, submissionDeadline: '2027-08-31', extensionDeadline: '2027-11-01' },
  { major: 9, submissionDeadline: '2028-08-31', extensionDeadline: '2028-11-01' },
] as const;

function majorOf(version: string): number | null {
  const major = Number.parseInt(version.split('.')[0], 10);
  return Number.isFinite(major) ? major : null;
}

function policyAt(now: Date): BillingComplianceResult['policy'] {
  const deadlineEnd = (date: string) => new Date(`${date}T23:59:59.999Z`);
  const next = BILLING_SUPPORT_SCHEDULE.find((row) => now <= deadlineEnd(row.submissionDeadline));
  const lastExpired = [...BILLING_SUPPORT_SCHEDULE]
    .filter((row) => now > deadlineEnd(row.submissionDeadline))
    .at(-1);
  return {
    minimumSupportedMajor: next?.major ?? null,
    submissionDeadline: lastExpired?.submissionDeadline ?? BILLING_SUPPORT_SCHEDULE[0].submissionDeadline,
    extensionDeadline: lastExpired?.extensionDeadline ?? BILLING_SUPPORT_SCHEDULE[0].extensionDeadline,
    latestKnownMajor: BILLING_SUPPORT_SCHEDULE.at(-1)!.major,
    scheduleCurrent: Boolean(next),
    knownSchedule: BILLING_SUPPORT_SCHEDULE.map((row) => ({ ...row })),
    sourceUrl: 'https://developer.android.com/google/play/billing/deprecation-faq',
  };
}

function scheduleForMajor(major: number) {
  return BILLING_SUPPORT_SCHEDULE.find((row) => row.major === major);
}

/** Evaluate collected evidence without reading the project or resolving dependencies. */
export function evaluateBilling(
  root: string,
  now: Date,
  evidence: BillingEvidence[],
  unreadPaths: string[],
): BillingComplianceResult {
  const detectedVersions = [...new Set(evidence.flatMap((row) => row.version ? [row.version] : []))].sort();
  const policy = policyAt(now);
  const majors = detectedVersions.map(majorOf).filter((major): major is number => major !== null);
  const unresolved = evidence.filter((row) => !row.version || majorOf(row.version) === null);
  let status: BillingComplianceStatus;
  let summary: string;
  const actions: string[] = [];

  if (evidence.length === 0) {
    status = 'not_used';
    summary = 'Google Play Billing dependency was not found in the scanned Gradle project.';
  } else if (!policy.scheduleCurrent || policy.minimumSupportedMajor === null) {
    status = 'unresolved';
    summary = `The official schedule embedded in this release ends at Billing Library ${policy.latestKnownMajor}; current policy must be refreshed from the source.`;
    actions.push('Check the official Billing deprecation table and update Mimi Seed before relying on this result.');
  } else if (majors.some((major) => major < policy.minimumSupportedMajor!)) {
    status = 'blocker';
    // Only the versions that fail: a compliant app next to a failing one must not read as failing too.
    const failing = detectedVersions.filter((version) => (majorOf(version) ?? Infinity) < policy.minimumSupportedMajor!);
    summary = `Billing Library ${failing.join(', ')} is below the submission minimum major ${policy.minimumSupportedMajor}.`;
    actions.push(`Upgrade to a supported Billing Library before submitting a new app or update.`);
    const minimum = policy.minimumSupportedMajor;
    const iapTarget = reactNativeIapUpgradeTarget(minimum);
    if (iapTarget && evidence.some((row) => row.wrapper?.name === 'react-native-iap'
      && row.version && (majorOf(row.version) ?? minimum) < minimum)) {
      actions.push(`react-native-iap brings Billing in transitively: upgrade it to ${iapTarget.version} or later (Billing ${iapTarget.billing}); it is a major-version upgrade, so follow its migration guide.`);
    }
    for (const major of [...new Set(majors.filter((value) => value < policy.minimumSupportedMajor!))].sort()) {
      const schedule = scheduleForMajor(major);
      actions.push(schedule
        ? `Billing Library ${major}: standard deadline ${schedule.submissionDeadline}; extension deadline ${schedule.extensionDeadline} only if Google granted it in Play Console.`
        : `Billing Library ${major}: its deadline predates the embedded official table; no active extension should be assumed.`);
    }
  } else if (unresolved.length > 0) {
    status = 'unresolved';
    const reasons = unresolved.map((row) => `${row.file}: ${row.expression ?? row.module}`);
    summary = `A Billing dependency was found, but at least one version expression could not be resolved statically (${reasons.slice(0, 3).join('; ')}${reasons.length > 3 ? `; +${reasons.length - 3}` : ''}).`;
    actions.push('Resolve the reported Gradle/version catalog expression or install the declared IAP package, then run the check again.');
  } else if (majors.some((major) => major === policy.minimumSupportedMajor)) {
    status = 'warning';
    summary = `Billing Library ${detectedVersions.join(', ')} is currently supported but is the next major scheduled for deprecation.`;
    const nextDeadline = scheduleForMajor(policy.minimumSupportedMajor);
    if (nextDeadline) actions.push(`Plan an upgrade before ${nextDeadline.submissionDeadline}.`);
  } else {
    status = 'pass';
    summary = `Billing Library ${detectedVersions.join(', ')} satisfies the current submission policy.`;
  }

  if (unreadPaths.length > 0) {
    const listed = unreadPaths.length > 3 ? `${unreadPaths.slice(0, 3).join(', ')}, +${unreadPaths.length - 3}` : unreadPaths.join(', ');
    // A clear result needs the whole tree: a Billing dependency in an unread folder could be below the minimum.
    if (status === 'pass' || status === 'not_used') status = 'unresolved';
    summary = `${summary} Some paths could not be read, so a Billing dependency in them was not checked: ${listed}.`;
    actions.push('Fix the permissions on the unread paths (or narrow the project path to the app) and run the check again.');
  }

  return {
    projectPath: root,
    checkedAt: now.toISOString(),
    status,
    detectedVersions,
    evidence,
    unreadPaths,
    policy,
    summary,
    actions,
    upgrade: {
      installCommand: 'android skills add play-billing-library-version-upgrade',
      prompt: 'Help me upgrade my Play Billing Library implementation.',
      automaticExecution: false,
    },
  };
}
