/** What the company account's state, history and proposals are read with: its own compiled functions, and the ledger's and the runtime's readers. */
import type {
  CompactTypeBytes,
  CompactTypeMerkleTreeDigest,
  ContractState,
  StateBoundedMerkleTree
} from '@midnight-ntwrk/compact-runtime';
import type * as Ledger from '@midnightntwrk/ledger-v9';
import type { ledger as accountLedgerOf, pureCircuits } from 'vaults-contracts/account';

/** The account's functions and the readers of its state, as whoever loaded the compiled account hands them over. */
export interface AccountFunctions {
  readonly ledger: typeof Ledger;
  readonly runtimeState: Pick<typeof ContractState, 'deserialize'>;
  /** The account's own pure circuits; one that is optional is refused by name where a build lacks it. */
  readonly accountPure: Pick<
    typeof pureCircuits,
    'runPayload' | 'proposalIdOf' | 'signerInvitePayload' | 'setThresholdPayload' | 'fitsABand' | 'noVault'
  > &
    Partial<typeof pureCircuits>;
  /**
   * `@midnight-ntwrk/compact-runtime`'s signer-tree pieces: a blank tree, a leaf's encoding and a root's reading.
   * Asked for only where who held the account is named in, or read off, a batch's header.
   */
  readonly accountTree?: {
    readonly StateBoundedMerkleTree: typeof StateBoundedMerkleTree;
    readonly CompactTypeBytes: typeof CompactTypeBytes;
    readonly CompactTypeMerkleTreeDigest: typeof CompactTypeMerkleTreeDigest;
  };
  /** Reads the account's ledger out of its contract state's data; what an approval is checked against on the chain. */
  readonly accountLedger?: typeof accountLedgerOf;
  /** The caller's clock, in milliseconds, which a proposal's deadline is judged by. */
  readonly now?: () => number;
}
