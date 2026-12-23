/** The names the wallet's bundler answers with another module, for its build, the tests and the walk of what a browser loads. */
import { fileURLToPath } from 'node:url';

/** The matching half of tsconfig's `paths`. A string `find` matches only `@` or `@/...`, never a scoped package. */
export const WALLET_SOURCE = { find: '@', replacement: fileURLToPath(new URL('./src', import.meta.url)) } as const;

export const WALLET_ALIASES = [
  // A DUST address encodes through `@subsquid/scale-codec`, which calls Node's `assert`; Vite's stand-in is empty.
  { find: 'assert', replacement: 'midnight-identity/browser/assert-shim' },
  WALLET_SOURCE
] as const;
