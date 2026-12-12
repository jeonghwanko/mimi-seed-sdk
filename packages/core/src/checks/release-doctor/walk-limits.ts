/**
 * Bounds for each root of the convention walk (it has no depth limit of its own, unlike the project walk): a root that
 * exceeds them is reported as not fully read, so the Target API check cannot pass on a partial read.
 */
export const MAX_CONVENTION_DEPTH = 40;
export const MAX_CONVENTION_PATHS = 20000;
export const MAX_CONVENTION_FILES: number = 5000;

/** Bounds of a workspace glob expansion: at most this many directories are examined, to this depth. */
export const MAX_GLOB_DIRECTORIES: number = 2000;
export const MAX_GLOB_DEPTH = 12;
