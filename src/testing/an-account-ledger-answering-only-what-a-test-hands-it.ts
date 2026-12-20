/** The company account's ledger as a test stands it in: what the test hands it answers, and anything else is refused by name. */
import { ContractState } from '@midnight-ntwrk/compact-runtime';

import type { Brake, Ledger } from '../../contracts/managed/contract/index.js';
import type { GovernedCallDeps } from '../../packages/web-shared/src/governed-call-builder.js';
import { fromHex } from '../core/crypto.js';

const notAsked = (field: string, member: string) => (): never => {
  throw new Error(`this test's account ledger is never asked for ${field}.${member}`);
};

const aCollection = (field: string) => ({
  isEmpty: notAsked(field, 'isEmpty'),
  size: notAsked(field, 'size'),
  member: notAsked(field, 'member'),
  lookup: notAsked(field, 'lookup'),
  [Symbol.iterator]: notAsked(field, 'iterator')
});

const aValue = <T>(field: string, value: T | undefined): T => {
  if (value === undefined) throw new Error(`this test's account ledger is never asked for ${field}`);
  return value;
};

/** What a test hands the ledger: any field, each in part. */
export type LedgerAnswers = {
  readonly [K in keyof Ledger]?: Ledger[K] extends bigint | Uint8Array | Brake ? Ledger[K] : Partial<Ledger[K]>;
};

/** An account ledger that answers each member `answers` holds, and refuses every other member by name. */
export const anAccountLedger = (answers: LedgerAnswers = {}): Ledger => ({
  signers: {
    isFull: notAsked('signers', 'isFull'),
    checkRoot: notAsked('signers', 'checkRoot'),
    root: notAsked('signers', 'root'),
    firstFree: notAsked('signers', 'firstFree'),
    pathForLeaf: notAsked('signers', 'pathForLeaf'),
    findPathForLeaf: notAsked('signers', 'findPathForLeaf'),
    ...answers.signers
  },
  movements: { ...aCollection('movements'), ...answers.movements },
  vaultChanges: { ...aCollection('vaultChanges'), ...answers.vaultChanges },
  get threshold() {
    return aValue('threshold', answers.threshold);
  },
  thresholds: { ...aCollection('thresholds'), ...answers.thresholds },
  vaults: { ...aCollection('vaults'), ...answers.vaults },
  signerLeaves: { ...aCollection('signerLeaves'), ...answers.signerLeaves },
  retiredAt: { ...aCollection('retiredAt'), ...answers.retiredAt },
  get successor() {
    return aValue('successor', answers.successor);
  },
  signerRoles: { ...aCollection('signerRoles'), ...answers.signerRoles },
  proposals: { ...aCollection('proposals'), ...answers.proposals },
  proposalState: { ...aCollection('proposalState'), ...answers.proposalState },
  approvals: { ...aCollection('approvals'), ...answers.approvals },
  approvalCounts: { ...aCollection('approvalCounts'), ...answers.approvalCounts },
  uses: { ...aCollection('uses'), ...answers.uses },
  get removals() {
    return aValue('removals', answers.removals);
  },
  get predecessor() {
    return aValue('predecessor', answers.predecessor);
  },
  payKeyEpochs: { ...aCollection('payKeyEpochs'), ...answers.payKeyEpochs },
  get openRuns() {
    return aValue('openRuns', answers.openRuns);
  },
  helperGrants: { ...aCollection('helperGrants'), ...answers.helperGrants },
  sealingKeys: { ...aCollection('sealingKeys'), ...answers.sealingKeys },
  seatWraps: { ...aCollection('seatWraps'), ...answers.seatWraps },
  get brake() {
    return aValue('brake', answers.brake);
  },
  brakePulls: { ...aCollection('brakePulls'), ...answers.brakePulls },
  paying: { ...aCollection('paying'), ...answers.paying }
});

/** A runtime and the account's reader over it, answering each state by the bytes it was read from, as the real reader does. */
export const aReaderOfEachState = (
  ledgerOf: (bytes: Uint8Array) => Ledger
): Pick<GovernedCallDeps, 'accountLedger' | 'runtimeState'> => {
  const bytesOf = new WeakMap<object, Uint8Array>();
  return {
    runtimeState: {
      deserialize: (bytes: Uint8Array) => {
        const state = new ContractState();
        /* Held as the state's own, since the runtime hands a new object for `data` on every read. */
        const data = state.data;
        bytesOf.set(data, bytes);
        return Object.defineProperty(state, 'data', { value: data });
      }
    },
    accountLedger: (data) => {
      const bytes = bytesOf.get(data);
      if (bytes === undefined) throw new Error("this test's account reader was handed a state its runtime never read");
      return ledgerOf(bytes);
    }
  };
};

/** The account's pay key epochs as a test stands them in: each epoch's commitment and link to the key before, oldest first, in hex; a link not given is zero. */
export const payKeyEpochsOf = (
  commitments: readonly string[],
  links: readonly string[] = []
): LedgerAnswers['payKeyEpochs'] => ({
  size: () => BigInt(commitments.length),
  member: (e: bigint) => e >= 0n && e < BigInt(commitments.length),
  lookup: (e: bigint) => ({
    commitment: fromHex(commitments[Number(e)]!),
    earlier: links[Number(e)] === undefined ? new Uint8Array(32) : fromHex(links[Number(e)]!)
  })
});
