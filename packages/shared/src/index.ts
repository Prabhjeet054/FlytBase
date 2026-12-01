/** Public name of the shared library. Schemas and the freshness engine will live here. */
export const sharedPackageName = '@lir/shared' as const;

export const SHARED_OK = true;

export type SharedPackageName = typeof sharedPackageName;
