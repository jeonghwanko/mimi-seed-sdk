// Release Doctor project detection: platform/framework, Android application IDs, iOS bundle IDs.
// Internal to Release Doctor — import the public API (scanReleaseDoctor, report types) from ../release-doctor.js.

import { detectAndroidProject } from './project-android.js';
import { detectExpo, detectUnity } from './project-frameworks.js';
import { detectIosProject } from './project-ios.js';
import type { ProjectFile } from './types.js';
import { unique } from './util.js';

export { REACT_NATIVE_CATALOG, catalogValue, catalogVersions, nearestCatalog, type CatalogResolver, type CatalogVersions } from './gradle-catalogs.js';
export { GRADLE_PLUGIN_BUILD, appliesAndroidAppPlugin, appliesOnlyAndroidLibraryPlugin } from './gradle-plugins.js';
export type { PropertyScope } from './gradle-properties.js';
export { specializedAndroidModules } from './project-android.js';
export { isOneAppWithExtensions } from './project-ios.js';

export type DetectedProject = Awaited<ReturnType<typeof detectProject>>;

export async function detectProject(files: ProjectFile[], root: string) {
  const expo = await detectExpo(files, root);
  const unity = detectUnity(files);
  const android = await detectAndroidProject(files, root);
  const ios = await detectIosProject(files);

  return {
    android: android.detected || expo.targetsAndroid || expo.androidPackageNames.length > 0
      || unity.androidPackageNames.length > 0 || unity.targetSdkEvidence.length > 0,
    ios: ios.detected || expo.targetsIos || expo.iosBundleIds.length > 0 || unity.iosBundleIds.length > 0,
    androidPackageNames: unique([...expo.androidPackageNames, ...unity.androidPackageNames, ...android.androidPackageNames]),
    androidPackageExpressions: android.androidPackageExpressions,
    iosBundleIds: unique([...expo.iosBundleIds, ...unity.iosBundleIds, ...ios.iosBundleIds]),
    iosBundleIdExpressions: ios.iosBundleIdExpressions,
    androidAppModules: android.androidAppModules,
    appGradleFiles: android.appGradleFiles,
    // Xcode checks only consider iOS apps outside demos. FCM checks consider any platform.
    hasIosAppOutsideDemo: ios.hasAppOutsideDemo || unity.iosBundleIds.length > 0 || (expo.targetsIos && expo.hasAppOutsideDemo),
    hasAppOutsideDemo: android.hasAppOutsideDemo || ios.hasAppOutsideDemo || unity.hasAppOutsideDemo || expo.hasAppOutsideDemo,
    sampleAppGradleFiles: android.sampleAppGradleFiles,
    resolveCatalogs: android.resolveCatalogs,
    properties: android.properties,
    shippedOnly: android.shippedOnly,
    manifests: android.manifests,
    gradleFiles: android.gradleFiles,
    targetSdkEvidence: [...unity.targetSdkEvidence, ...expo.targetSdkEvidence],
  };
}
