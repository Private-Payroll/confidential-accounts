/** The service's chain settings as a test hands them: local addresses nothing answers, and the compiled account's real path. */
import type { MidnightConfig } from 'vaults-core/midnight/ledger.js';

export const CFG: MidnightConfig = {
  indexerUrl: 'http://indexer',
  indexerWsUrl: 'ws://indexer',
  proverUrl: 'http://prover',
  nodeUrl: 'http://node',
  /* A real path, so the arity guard reads the compiled ABI rather than a stub sharing its blind spot. */
  zkConfigPath: new URL('../../contracts/managed', import.meta.url).pathname,
  networkId: 'preview',
  privateStateId: 'confidential-accounts-preview'
};
