/** A company's reads and writes, each call one transaction in the company a check's scope names. */
import type { CompanyScope, CompanyStore } from './company-store.js';
import { type CompanyOps, opsIn, readsIn } from './company-store/operations.js';
import type { CompanyScopeOf, CompanyWriteScopeOf, ReaderScopeOf } from './scopes.js';
import { aReaderMay } from './scopes.js';

/** Every read of a company, as one transaction hands them. */
export type CompanyReads = ReturnType<typeof readsIn>;

/** What a company scope reads, whether a check let the caller write or only read. */
export class CompanyReadsAt {
  constructor(
    protected readonly store: CompanyStore,
    protected readonly scope: CompanyScopeOf
  ) {}

  /** Runs `fn` over the company's reads, in one read transaction. */
  read<T>(fn: (reads: CompanyReads) => Promise<T>): Promise<T> {
    return this.store.readIn(this.scope, (s) => fn(readsIn(s)));
  }
}

/** What a company scope writes, once a check let the caller write in that company. */
export class CompanyWritesAt extends CompanyReadsAt {
  constructor(
    store: CompanyStore,
    protected override readonly scope: CompanyWriteScopeOf
  ) {
    super(store, scope);
  }

  /** Runs `fn` over the company's reads and writes, in one write transaction. */
  write<T>(fn: (ops: CompanyOps) => Promise<T>): Promise<T> {
    return this.store.writeIn(this.scope, (s) => fn(opsIn(s)));
  }

  /** Renews this company's claim `key` taken at `position`; false when another request took it since. */
  renewClaim(key: string, position: number): Promise<boolean> {
    return this.write((ops) => ops.renewClaim(key, position));
  }

  /** Lets go of this company's claim `key` taken at `position`. */
  releaseClaim(key: string, position: number): Promise<void> {
    return this.write((ops) => ops.releaseClaim(key, position));
  }
}

/** A store read and written only in the company a check's scope names. */
export interface CompanyAtStore {
  at(scope: CompanyWriteScopeOf): Pick<CompanyWritesAt, 'read' | 'write'>;
}

const readerReadsIn = (s: CompanyScope, kinds: readonly string[]) => {
  const reads = readsIn(s);
  const ofKind = (kind: 'run' | 'proposal'): void => {
    if (!aReaderMay(kinds, { store: kind, kind, id: '' }, 'body'))
      throw new Error(`a reader of this company is not granted its ${kind}s, so nothing was read.`);
  };
  return {
    getAccount: reads.getAccount,
    newestRoster: reads.newestRoster,
    directoryFilingsOf: reads.directoryFilingsOf,
    directoryPassedOver: reads.directoryPassedOver,
    newestEnteredOf: reads.newestEnteredOf,
    entriesPendingAt: reads.entriesPendingAt,
    headersPage: reads.headersPage,
    treeForProofs: reads.treeForProofs,
    listRuns: () => {
      ofKind('run');
      return reads.listRuns();
    },
    listProposals: () => {
      ofKind('proposal');
      return reads.listProposals();
    }
  };
};

/** The reads a reader's grant allows: the account, its directory and manifest, and the runs or proposals of its kinds. */
export type ReaderReads = ReturnType<typeof readerReadsIn>;

/** What a reader's scope reads, and nothing else. */
export class ReaderReadsAt {
  constructor(
    private readonly store: CompanyStore,
    private readonly scope: ReaderScopeOf
  ) {}

  /** Runs `fn` over the reads the reader's grant allows, in one read transaction. */
  read<T>(fn: (reads: ReaderReads) => Promise<T>): Promise<T> {
    return this.store.readIn(this.scope, (s) => fn(readerReadsIn(s, this.scope.kinds)));
  }
}
