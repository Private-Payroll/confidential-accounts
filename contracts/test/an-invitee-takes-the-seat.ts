/**
 * The invitee taking the seat an approved invitation names, built as the invitee's own wallet builds it: the circuit runs while
 * the call is built, so a seat the account refuses is refused here, and what comes back is the unproven call.
 */
import * as L from '@midnightntwrk/ledger-v9';
import type { ZKConfigProvider } from '@midnightntwrk/midnight-js-types';
import { cellsOf, SEALING_KEY_BYTES } from 'vaults-core/midnight/on-chain-seal.js';

import type { AccountPrivateState, InvitedAddress } from '../src/witnesses.js';
import { AN_INVITEES_SEALING_KEY, invitedAddressFor } from './simulator.js';
import { callsTheProductBuilds } from './the-calls-the-product-builds.js';

export interface InviteeSeat {
  /** The account's compiled contract, with its witnesses. */
  readonly accountCompiled: unknown;
  /** Where the account's proving material is read from. */
  readonly accountZk: ZKConfigProvider<string>;
  /** The company's account address, hex. */
  readonly company: string;
  /** The account's state on the chain now, serialized. */
  readonly accountState: Uint8Array;
  /** The network the call is built for. */
  readonly network: string;
  /** The invitee's own device. */
  readonly who: AccountPrivateState;
  /** The invitation's identity and the salt it was made with, hex. */
  readonly proposal: string;
  readonly salt: string;
  /** The address the invitee was invited at; the simulator's for `who` when absent. */
  readonly invite?: InvitedAddress;
  /** Take a slot a removal freed rather than a fresh one. */
  readonly intoVacatedSlot?: boolean;
  /** The company's threshold once the seat is taken, as the invitation's proposal binds it; 0 leaves it as it is. */
  readonly newThreshold?: bigint;
}

/** The invitee's `seatInvited` call, unproven, base64 - or a refusal from the account's own circuit. */
export async function inviteeSeatCall(i: InviteeSeat): Promise<string> {
  const keys = L.ZswapSecretKeys.fromSeed(new Uint8Array(32).fill(3));
  const built = await callsTheProductBuilds().buildCall(
    i.accountZk,
    {
      compiledContract: i.accountCompiled,
      circuitId: 'seatInvited',
      contractAddress: i.company,
      coinPublicKey: keys.coinPublicKey,
      network: i.network,
      read: {
        contract: i.accountState,
        zswap: new L.ZswapChainState().serialize(),
        parameters: L.LedgerParameters.initialParameters().serialize()
      },
      initialPrivateState: {
        ...i.who,
        invite: i.invite ?? invitedAddressFor(i.who),
        proposalSalt: Buffer.from(i.salt, 'hex'),
        pinnedPath: null
      },
      args: [
        Buffer.from(i.proposal, 'hex'),
        i.intoVacatedSlot === true,
        i.newThreshold ?? 0n,
        cellsOf(AN_INVITEES_SEALING_KEY, SEALING_KEY_BYTES)
      ]
    },
    keys.encryptionPublicKey
  );
  return Buffer.from(built.private.unprovenTx.serialize()).toString('base64');
}
