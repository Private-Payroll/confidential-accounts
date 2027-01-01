/** The names a page's bundler answers with another module, for its build, the tests and the walk of what a browser loads. */
import { fileURLToPath } from 'node:url';

/** The matching half of tsconfig's `paths`. A string `find` matches only `@` or `@/...`, never a scoped package. */
export const WALLET_SOURCE = { find: '@', replacement: fileURLToPath(new URL('./src', import.meta.url)) } as const;

/** A DUST address encodes through `@subsquid/scale-codec`, which calls Node's `assert`; Vite's stand-in is empty. */
export const ASSERT_IN_A_BROWSER = { find: 'assert', replacement: 'midnight-identity/browser/assert-shim' } as const;

export const WALLET_ALIASES = [ASSERT_IN_A_BROWSER, WALLET_SOURCE] as const;
