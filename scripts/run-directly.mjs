/** Whether a module is the file node was started with, the same answer on every Node a script may be run under. */
import { existsSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Node's own answer where it gives one; otherwise the started file and the module compared with links resolved, so a
 * script run directly on a Node without `import.meta.main` still runs rather than doing nothing.
 * @param {{ main?: boolean, url: string }} meta the module's `import.meta` @param {string[]} [argv]
 */
export const ranDirectly = (meta, argv = process.argv) => {
  if (typeof meta.main === 'boolean') return meta.main;
  const started = argv[1];
  return (
    started !== undefined && existsSync(started) && realpathSync(started) === realpathSync(fileURLToPath(meta.url))
  );
};
