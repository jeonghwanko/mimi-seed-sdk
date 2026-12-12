export type BillingComplianceStatus = 'pass' | 'warning' | 'blocker' | 'unresolved' | 'not_used';

export interface BillingEvidence {
  file: string;
  module: string;
  version?: string;
  expression?: string;
  source: 'literal' | 'variable' | 'version_catalog' | 'transitive' | 'unresolved';
  /** The IAP wrapper package that brings Billing in transitively (e.g. react-native-iap), when there is one. */
  wrapper?: { name: string; version: string };
}

export interface BillingComplianceResult {
  projectPath: string;
  checkedAt: string;
  status: BillingComplianceStatus;
  detectedVersions: string[];
  evidence: BillingEvidence[];
  /**
   * Folders and Gradle/package files under the project that could not be read (relative). A Billing dependency may
   * sit in them, so a result that would otherwise be `pass` or `not_used` is `unresolved` while this is non-empty.
   */
  unreadPaths: string[];
  policy: {
    minimumSupportedMajor: number | null;
    submissionDeadline: string;
    extensionDeadline: string;
    latestKnownMajor: number;
    scheduleCurrent: boolean;
    knownSchedule: Array<{ major: number; submissionDeadline: string; extensionDeadline: string }>;
    sourceUrl: string;
  };
  summary: string;
  actions: string[];
  upgrade: {
    installCommand: string;
    prompt: string;
    automaticExecution: false;
  };
}

export type BillingTransitiveResolver = (
  openIapVersion: string,
) => Promise<{ module: string; version: string } | null>;

/**
 * An app's root `ext.playBillingSdkVersion`, which react-native-iap 12.5.1–13.x use instead of their default:
 * a literal `version`, or the `expression` when it is set to something Release Doctor cannot evaluate.
 */
export interface ReactNativeIapBillingOverride {
  file: string;
  version?: string;
  expression?: string;
}
