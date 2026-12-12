// Release Doctor shared types: findings, report, and the scanned ProjectFile.
// Internal to Release Doctor — import the public API (scanReleaseDoctor, report types) from ../release-doctor.js.

export type ReleaseDoctorSeverity = 'blocker' | 'warning' | 'info';

export interface ReleaseDoctorFinding {
  code: string;
  severity: ReleaseDoctorSeverity;
  title: string;
  detail: string;
  action?: string;
  file?: string;
  sourceUrl?: string;
  ko?: {
    title: string;
    detail: string;
    action?: string;
  };
}

export interface ReleaseDoctorReport {
  projectPath: string;
  checkedAt: string;
  platforms: Array<'android' | 'ios'>;
  identifiers: {
    androidPackageNames: string[];
    iosBundleIds: string[];
  };
  counts: Record<ReleaseDoctorSeverity, number>;
  findings: ReleaseDoctorFinding[];
  /** Per judged Android app module: the targetSdk values proven, or why it is unresolved. */
  targetSdkModules?: TargetSdkModuleVerdict[];
  /**
   * Every targetSdk token in the scanned Gradle scripts and how it was classified (the fail-closed net): an
   * unrecognised in-scope token, or an unattributable one below the minimum, keeps the verdict from TARGET_SDK_OK.
   */
  targetSdkTokens?: TargetSdkToken[];
  coverage: {
    checked: string[];
    /**
     * Codes of findings for checks that ran but could not reach a verdict (a blocker could hide behind them). The
     * report is not an all-clear while this is non-empty.
     */
    unresolved: string[];
    requiresStoreConnection: string[];
  };
}

export interface ProjectFile {
  absolute: string;
  relative: string;
  text: string;
  /**
   * Inside an example, sample, demo, test, vendored, or nested-repository tree, or an app project inside a nested
   * Swift package. Such files still detect the platform, but their app identifiers and targetSdk are used only
   * when the scan finds no app outside those trees (a library repository whose only app is its example).
   */
  sample?: boolean;
  /** Read from the enclosing repository root, outside the scanned `--path` (CI files, the root version catalog). */
  outside?: boolean;
  /** Inside a demo/ or demos/ tree (a subset of `sample`). */
  demo?: boolean;
  /** A source of a Gradle convention build (buildSrc/, build-logic/, an `includeBuild(…)` root). */
  convention?: boolean;
}

/** An app module judged against the Target API rule: its build script plus the scripts it `apply from:`s. */
export interface TargetSdkModule {
  file: ProjectFile;
  scripts: ProjectFile[];
  /**
   * The module's build-root project script and the scripts it applies: their `subprojects { … }` /
   * `allprojects { … }` blocks (with any `afterEvaluate`, `plugins.withId`, `pluginManager.withPlugin` inside)
   * configure every module, so their targetSdk assignments always count for the module.
   */
  inherited?: ProjectFile[];
  /** Build scripts of the module's parent projects (between the build root and the module): extra properties only. */
  hierarchy?: ProjectFile[];
  /**
   * Scripts the build root applies inside `subprojects { … }` / `allprojects { … }` (`apply from:` there): they run in
   * every module, so all their targetSdk settings count for the module, wherever the script lives.
   */
  everyProject?: ProjectFile[];
  /** `apply from:` references of the module or its build root that could not be read (a URL, a computed path, …). */
  unfollowed?: string[];
}

/** How one judged module's targetSdk was resolved (also in the JSON report as `targetSdkModules`). */
export interface TargetSdkModuleVerdict {
  module: string;
  /** Values the module was proven to use (several with flavors or inherited every-project settings). */
  values: Array<{ value: number; file: string }>;
  /** False when any targetSdk assignment of the module could not be evaluated, or none was found. */
  resolved: boolean;
  /** Why the module is unresolved, as written in the build script. */
  unresolved: string[];
}

/**
 * One `targetSdk` / `targetSdkVersion` / `setTargetSdkVersion` token in a scanned script — the fail-closed net's
 * inventory (in the JSON report as `targetSdkTokens`).
 */
export interface TargetSdkToken {
  file: string;
  line: number;
  /**
   * `assign`: sets targetSdk. `define`: defines an extra property or local of that name (`ext.targetSdkVersion = 36`,
   * `def targetSdk = 36`). `read`: reads it on a right-hand side or as an argument. `other`: lint's or the test
   * runner's own targetSdk. `unknown`: a shape the scanner does not model, which keeps the verdict from TARGET_SDK_OK.
   */
  kind: 'assign' | 'define' | 'read' | 'other' | 'unknown';
  /** The value an `assign` token resolved to, when it did. */
  value?: number;
  /** Evaluated as part of a judged app module (its own scripts or its build root's every-project blocks). */
  attributed: boolean;
  /** Why the script is out of the net (`sample`, `library`, `specialized`, `template`, `outside`). */
  excluded?: string;
}

/** A Gradle script for the net, with the reason it is out of scope (then its tokens are only inventoried). */
export interface TargetSdkNetScript {
  file: ProjectFile;
  excluded?: string;
  /** Its build root's scripts, whose extra properties the script sees. */
  inherited?: ProjectFile[];
}
