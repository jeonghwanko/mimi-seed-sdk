// react-native-iap release -> the Play Billing Library its Android module builds with by default, so a version
// pinned in a lockfile can be judged without node_modules. Verified 2026-10-01 against every stable release from
// 4.0.0 to 16.7.2 on npm (each tarball's android/build.gradle, android/gradle.properties and openiap-versions.json):
// - 4.0.0–12.5.0 and 14.0.0–14.2.x: a literal com.android.billingclient dependency in android/build.gradle.
// - 12.5.1–13.x: `billing-ktx:$playBillingSdkVersion`, defaulting to `RNIap_playBillingSdkVersion` in the
//   package's android/gradle.properties; the app can override it with a root `ext.playBillingSdkVersion`.
// - 14.3.0+: the io.github.hyochan.openiap:openiap-google version it pins (android/build.gradle, later
//   openiap-versions.json), resolved through that artifact's POM on Maven Central.
// Each row applies from its `from` version up to the next row. A release newer than REACT_NATIVE_IAP_VERIFIED_THROUGH
// or a prerelease stays unresolved instead of being guessed.
const REACT_NATIVE_IAP_VERIFIED_THROUGH = [16, 7, 2] as const;
const REACT_NATIVE_IAP_BILLING: ReadonlyArray<{
  from: readonly [number, number, number];
  module: 'com.android.billingclient:billing' | 'com.android.billingclient:billing-ktx';
  version: string;
  /** The app's root `ext.playBillingSdkVersion` replaces the default. */
  overridable?: true;
}> = [
  { from: [4, 0, 0], module: 'com.android.billingclient:billing', version: '2.0.3' },
  { from: [4, 6, 0], module: 'com.android.billingclient:billing', version: '3.0.0' },
  { from: [6, 0, 4], module: 'com.android.billingclient:billing', version: '3.0.3' },
  { from: [7, 0, 0], module: 'com.android.billingclient:billing', version: '4.0.0' },
  { from: [9, 0, 0], module: 'com.android.billingclient:billing-ktx', version: '5.0.0' },
  { from: [12, 5, 1], module: 'com.android.billingclient:billing-ktx', version: '5.1.0', overridable: true },
  { from: [12, 10, 6], module: 'com.android.billingclient:billing-ktx', version: '5.2.1', overridable: true },
  { from: [12, 11, 0], module: 'com.android.billingclient:billing-ktx', version: '6.0.1', overridable: true },
  { from: [12, 13, 1], module: 'com.android.billingclient:billing-ktx', version: '6.1.0', overridable: true },
  { from: [12, 15, 0], module: 'com.android.billingclient:billing-ktx', version: '7.0.0', overridable: true },
  { from: [14, 0, 0], module: 'com.android.billingclient:billing-ktx', version: '8.0.0' },
  { from: [14, 6, 0], module: 'com.android.billingclient:billing-ktx', version: '8.1.0' },
  { from: [14, 6, 3], module: 'com.android.billingclient:billing-ktx', version: '8.2.1' },
  { from: [14, 6, 4], module: 'com.android.billingclient:billing-ktx', version: '8.3.0' },
  { from: [15, 4, 0], module: 'com.android.billingclient:billing', version: '9.1.0' },
];

function compareTriples(left: readonly number[], right: readonly number[]): number {
  for (let index = 0; index < 3; index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/** The Billing Library a stable react-native-iap release bundles by default, or null when it is not in the verified table. */
export function reactNativeIapBundledBilling(version: string): (typeof REACT_NATIVE_IAP_BILLING)[number] | null {
  const match = version.trim().match(/^v?(\d+)\.(\d+)\.(\d+)$/);
  if (!match) return null; // ranges, tags, and prereleases are not mapped
  const triple = match.slice(1, 4).map((part) => Number.parseInt(part, 10));
  if (compareTriples(triple, REACT_NATIVE_IAP_VERIFIED_THROUGH) > 0) return null;
  return [...REACT_NATIVE_IAP_BILLING].reverse().find((row) => compareTriples(triple, row.from) >= 0) ?? null;
}

/** The first react-native-iap release whose bundled Billing major is at least `minimumMajor`. */
export function reactNativeIapUpgradeTarget(minimumMajor: number): { version: string; billing: string } | undefined {
  const row = REACT_NATIVE_IAP_BILLING.find((candidate) => Number.parseInt(candidate.version, 10) >= minimumMajor);
  return row ? { version: row.from.join('.'), billing: row.version } : undefined;
}
