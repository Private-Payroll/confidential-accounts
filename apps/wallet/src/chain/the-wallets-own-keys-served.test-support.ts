/** The wallet's own keys folder served as its address serves it, for tests that prove with this build's real keys. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { KEYS_DIR } from '../../scripts/vendor-places.mjs';

/** The address a test's builders read the keys from. */
export const KEYS_AT = 'http://wallet.test/keys';

/** A fetch that answers for that address alone: `asked` lists each file asked for, and `instead` stands in for a file. */
export const servedKeys = (instead: Readonly<Record<string, Uint8Array<ArrayBuffer>>> = {}) => {
  const asked: string[] = [];
  const serve = async (input: string | URL | Request): Promise<Response> => {
    const at = new URL(input instanceof Request ? input.url : input);
    if (!at.href.startsWith(`${KEYS_AT}/`)) throw new Error(`only the wallet's keys are served here, not ${at.href}`);
    const file = decodeURIComponent(at.pathname.slice('/keys/'.length));
    asked.push(file);
    const on = join(KEYS_DIR, file);
    if (instead[file] !== undefined) return new Response(instead[file]);
    return existsSync(on) ? new Response(new Uint8Array(readFileSync(on))) : new Response('none', { status: 404 });
  };
  return { asked, serve };
};
