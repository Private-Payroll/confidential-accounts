/* What a change of the super admins asks of the device it runs on: the person's own chain reads and wallet, and the
 * company's service as a way to send. */
import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
import type { SuperAdminChangeOnTheWire } from 'midnight-identity/profile/request';

import type { superAdminsSeenHere } from './committee-here.js';
import type { CommitteeReads } from './committee-reads.js';
import type { FromTheChainDoors } from './governance-from-the-chain.js';
import type { JoiningSignature, SuperAdminSignature } from './proposal-file.js';
import type { SuperAdminLedger } from './super-admin-ledger.js';

/** A key as a committee holds it: its tag and its value. */
export type Key = { readonly tag: string; readonly value: string };

/** What a change of the super admins asks of this device: every fact read at the person's own indexer or of their own
 * wallet; the service only sends and hands over signatures each device checks itself. */
export interface SuperAdminDoors {
  /** The chain, read at the indexer the person's own wallet names (`committee-reads.ts`). */
  readonly chain: CommitteeReads;
  /** The ledger's part: the very bytes each contract's update is signed over, and its signature checks (`super-admin-ledger.ts`). */
  readonly ledger: SuperAdminLedger;
  /** Every vault the company's own records say it created, where this device holds those records; empty where it does not. */
  readonly createdByTheCompany: readonly string[];
  /** The seats this device believes, to name a committee key beside the seat whose opening proves it; empty where it holds none. */
  readonly seats: Parameters<typeof superAdminsSeenHere>[1]['seats'];
  readonly wallet: {
    /** This person's key for the company, as their own wallet gives it. */
    readonly key: (company: { readonly company: CompanyLabel; readonly account: AccountAddress }) => Promise<Key>;
    /** One press: the wallet signs every named contract's update at its counter where its key holds a place, asked
     * only once every joining key signed; it rebuilds and compares the bytes and reads who holds each contract itself. */
    readonly signUpdates: (ask: {
      readonly company: CompanyLabel;
      readonly account: AccountAddress;
      readonly salt: string;
      readonly change: SuperAdminChangeOnTheWire;
      readonly bytes: Uint8Array;
      readonly joined: readonly JoiningSignature[];
      readonly contracts: readonly {
        readonly contract: 'account' | 'vault';
        readonly address: string;
        readonly counter: string;
      }[];
    }) => Promise<{
      readonly signer: Key;
      readonly signatures: readonly {
        readonly address: string;
        readonly counter: string;
        readonly seat: number;
        readonly signature: Key;
      }[];
    }>;
    /** A joining key signs the change with its own key: the wallet rebuilds the bytes from the change and its salt,
     * compares them with `bytes`, and shows who joins and leaves each contract as it reads the chain. */
    readonly signJoin: (ask: {
      readonly company: CompanyLabel;
      readonly account: AccountAddress;
      readonly salt: string;
      readonly change: SuperAdminChangeOnTheWire;
      readonly bytes: Uint8Array;
    }) => Promise<{ readonly signer: Key; readonly signature: string }>;
  };
  /** The company's service: the one way an update is sent today, and a place signatures may be fetched from; a send
   * is believed only when the chain shows it, a signature only where it verifies. */
  readonly service?: {
    readonly send: (update: {
      readonly address: string;
      readonly counter: string;
      readonly to: { readonly committee: readonly Key[]; readonly threshold: number };
      readonly signatures: readonly { readonly index: number; readonly signature: Key }[];
      readonly change: {
        readonly company: string;
        readonly salt: string;
        readonly change: SuperAdminChangeOnTheWire;
        readonly joined: readonly JoiningSignature[];
      };
    }) => Promise<unknown>;
    readonly collected?: () => Promise<readonly SuperAdminSignature[]>;
  };
  readonly watch?: FromTheChainDoors['watch'];
  readonly random?: (n: number) => Uint8Array;
}
