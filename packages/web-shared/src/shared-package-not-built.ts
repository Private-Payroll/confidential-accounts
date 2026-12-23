/** Says how to build a workspace library that a configuration file loads and nobody has built yet. */
import { readFileSync } from 'node:fs';

/**
 * Stops a configuration whose import of a workspace library failed, with the command that builds it.
 *
 * @param cause why the import failed
 * @throws the cause itself when it is anything but a built file that is not there
 */
export function sharedPackageNotBuilt(cause: unknown): never {
  if (!(cause instanceof Error) || !('code' in cause) || cause.code !== 'ERR_MODULE_NOT_FOUND') throw cause;
  const folder = 'url' in cause ? /^(.*)\/lib\//u.exec(String(cause.url))?.[1] : undefined;
  if (folder === undefined) throw cause;
  const { name }: { name: string } = JSON.parse(readFileSync(new URL(`${folder}/package.json`), 'utf8'));
  throw new Error(
    `${name} has no built library, which this configuration loads. Build it with \`npm run build -w ${name}\` ` +
      '(an install does it too), then run this again.',
    { cause }
  );
}
