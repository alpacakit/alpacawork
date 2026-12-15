/** Product path validation, independent of filesystem traversal. */
import { Problem, PROBLEM_CODE, platform } from '@alpacawork/core';
import { absolutePath } from '@alpacawork/core/installation-path';

export { absolutePath };

/** A product directory may not take over HOME or an ancestor merely because its path was supplied. */
export function assertProductDirectory(path: string, home: string): void {
  if (platform.paths.contains(absolutePath(path), absolutePath(home)))
    throw new Problem(PROBLEM_CODE.unsafePath, `Product directory must be separate from HOME and its parents: ${path}`);
}
