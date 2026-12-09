/** What the invited seat's action reaches beyond the wallet, and the words it refuses in. */
import type { VaultBuilderClient } from '../../../../packages/web-shared/src/vault-worker-client.js';
import type { Sealed } from '../../../../src/core/crypto.js';
import type { LeafScheme } from '../../../../src/core/signer-leaf.js';
import type { AccountBuilding } from '../chain/account-builder-client.js';
import type { CompanyChain } from './company-reach.js';
import { StepRefused, type Words } from './definition.js';

export const why = (key: string, values?: Readonly<Record<string, string | number>>): Words => ({
  key: `act.seat-invited.why.${key}`,
  ...(values === undefined ? {} : { values })
});
export const refuse = (key: string, values?: Readonly<Record<string, string | number>>): never => {
  throw new StepRefused(why(key, values));
};

/**
 * What the action reaches beyond the wallet: the company's account as this wallet reads it, its builder, the network,
 * the commitments, and the compiled account's own key of a seat's pay-key wrap slot.
 */
export interface SeatInvitedReach {
  readonly chain: () => CompanyChain;
  readonly builder: () => VaultBuilderClient;
  readonly network: string;
  readonly commitments: () => Promise<LeafScheme>;
  /** The compiled account's `payKeyWrapKeyOf(account, sk, part)`: where a seat's sealed pay-record key sits in its roles. */
  readonly payKeyWrapKeyOf: () => Promise<(account: Uint8Array, sk: Uint8Array, part: bigint) => Uint8Array>;
  /** The wallet's account builder, which builds the seat's entry in the private registry; absent, no entry is written here. */
  readonly accountBuilder?: () => AccountBuilding;
}

/** One field of a service answer's body, or undefined where the body is not an object. */
export const fieldOf = (body: unknown, field: string): unknown =>
  typeof body === 'object' && body !== null ? Reflect.get(body, field) : undefined;

/** Whether an answer's field holds a sealed record. */
export const isSealed = (value: unknown): value is Sealed =>
  ['iv', 'tag', 'body'].every((part) => typeof fieldOf(value, part) === 'string');
