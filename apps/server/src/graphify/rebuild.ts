import { runGraphify, type GraphifyRunner } from '../projects/bootstrap.js';

/** Rebuilds the project's graph (graphify-out/, excluded from git). */
export type GraphRebuilder = (projectDir: string) => Promise<void>;

/**
 * `graphify update .` in the project folder, with the minimal environment of bootstrap
 * (no token, key or API key). Incremental: only changed files are parsed again.
 */
export function createGraphRebuilder(graphify: GraphifyRunner = runGraphify): GraphRebuilder {
  return (projectDir) => graphify(['update', '.'], projectDir);
}
