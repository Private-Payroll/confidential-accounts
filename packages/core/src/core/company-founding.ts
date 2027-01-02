/* A company made on its founding signer's own device: every secret is made, sealed and dropped here. Loads no
 * WebAssembly, so the page and the service can both import it. */
import type { CompanyLabel } from 'midnight-identity/profile/company-label';

import type { SealedCompanyRecord } from '../midnight/sealed-record-wire.js';
import { companyKeyOfPayKey } from './company-key.js';
import { type Hex, signingPublicKeyOf, wrapKey } from './crypto.js';
import {
  companyAtItsFounding,
  GENESIS_KEY_EPOCH,
  newAccountId,
  newSignerId,
  newStateBlinding,
  sealAccount,
  sealState,
  seatAtFounding
} from './founding-parts.js';
import { signedFoundingState } from './founding-state.js';
import { signedFoundingRoster } from './roster-record.js';
import type { SealedAccount, StateBlinding } from './types.js';

/** The founding signer's seat, as its two public halves and the leaf the account seats. */
export interface FoundingSeat {
  readonly signerId: string;
  readonly signingPublicKey: Hex;
  readonly wrappingPublicKey: Hex;
  readonly leaf: Hex;
}

/**
 * What leaves the founding signer's device when a company is made there: public halves, a leaf, and three things sealed
 * under a key that never leaves the device.
 */
export interface CompanyFounded {
  readonly seat: FoundingSeat;
  /**
   * The company's record, sealed. Its viewing key is wrapped to the seat and to
   * nobody else. It carries no signers: they are its roster record.
   */
  readonly account: SealedAccount;
  /** The company's first roster, the founding signer's entry only, signed by the founding seat as its roster record. */
  readonly roster: SealedCompanyRecord;
  /**
   * The state the company's first view opens with, sealed under the same
   * viewing key and signed by the founding seat as the company's state record.
   */
  readonly state: SealedCompanyRecord;
  /** What the company's account is constructed with, made from that first state. */
  readonly start: AccountStartCommitments;
}

/** The commitment a company's account is constructed with, made from its first pay key. */
export interface AccountStartCommitments {
  readonly payKeyCommitment: Hex;
}

/**
 * Makes a company around the founding signer's own seat; `seat` gives that seat's public halves and leaf. Every secret
 * of the company except its first pay key is made inside this call, sealed and dropped.
 */
export function foundTheCompanyHere(input: {
  readonly name: string;
  readonly signer: { readonly name: string };
  /** The signed-in person founding it, who takes the seat. */
  readonly userId: string;
  readonly label: CompanyLabel;
  readonly seat: { readonly signingPublicKey: Hex; readonly wrappingPublicKey: Hex; readonly leaf: Hex };
  /** The seat's signing secret, which signs the first state here and is not kept by anything this returns. */
  readonly signingSecret: Hex;
  /** The company's first pay key, which its founder can make again from their identity and the company's label. */
  readonly firstPayKey: Hex;
  /** The asset blinding the account derives from the first pay key, as the compiled contract makes it. */
  readonly assetBlindingOf: (firstPayKey: Hex) => Hex;
  /** The account's starting commitment of the first state's pay key, as the compiled contract makes it. */
  readonly startOf: (blinding: StateBlinding) => AccountStartCommitments;
  readonly now?: () => Date;
}): CompanyFounded {
  if (signingPublicKeyOf(input.signingSecret).toLowerCase() !== input.seat.signingPublicKey.toLowerCase()) {
    throw new Error(
      "the seat's signing key is not the one its secret makes, so the company's first state could not be " +
        'signed for it. Nothing was made.'
    );
  }
  const seat: FoundingSeat = {
    signerId: newSignerId(),
    signingPublicKey: input.seat.signingPublicKey.toLowerCase(),
    wrappingPublicKey: input.seat.wrappingPublicKey.toLowerCase(),
    leaf: input.seat.leaf.toLowerCase()
  };
  const viewingKey = companyKeyOfPayKey(input.firstPayKey);
  const signer = seatAtFounding(seat.signerId, { ...input.signer, userId: input.userId }, seat);
  const account = companyAtItsFounding({
    id: newAccountId(),
    name: input.name,
    signers: [signer],
    threshold: 1,
    wrappedKeys: [{ signerId: seat.signerId, ...wrapKey(viewingKey, seat.wrappingPublicKey) }],
    createdAt: (input.now?.() ?? new Date()).toISOString()
  });
  /* The signers are kept only in the roster record, so the sealed account is sent without them. */
  const { sealedRoster: _theRosterRecord, ...sealed } = sealAccount(
    { ...account, companyLabel: input.label },
    viewingKey,
    []
  );
  const blinding = newStateBlinding(input.assetBlindingOf, input.firstPayKey);
  return {
    seat,
    account: sealed,
    roster: signedFoundingRoster(
      account.id,
      { name: account.name, signers: account.signers },
      viewingKey,
      input.signingSecret
    ),
    state: signedFoundingState(
      account.id,
      sealState({ entries: [] }, blinding, viewingKey, GENESIS_KEY_EPOCH),
      input.signingSecret
    ),
    start: input.startOf(blinding)
  };
}

/**
 * **WHERE A COMPANY'S CREATION STANDS, ON A CHAIN**: the one list, read by the
 * service that answers it and the page that shows it.
 */
export const COMPANY_CREATION_STATES = [
  /** Nothing is recorded for its account: the wallet records its deploy before it sends it. */
  'not-created',
  /** The deploy is recorded, can still land, and the chain does not show the account yet. */
  'deploy-sent',
  /** The deploy is recorded, never landed, and can no longer land: it is carried again, the same account. */
  'deploy-expired',
  /** The chain shows the account and not this build's second step: it can be paid into by nobody yet. */
  'finish-owed',
  /** As above, and the second step recorded can no longer land: it is carried again, the same signature. */
  'finish-expired',
  /** The account carries this build's circuits, and is not yet committed to the company's pay-record key. */
  'pay-key-owed',
  /** The account carries this build's circuits and is committed to the pay-record key. */
  'finished',
  /** The chain could not be asked. */
  'unknown'
] as const;

export type CompanyCreationState = (typeof COMPANY_CREATION_STATES)[number];

/** The standings in which the account's deploy has landed. */
export const DEPLOY_LANDED: ReadonlySet<CompanyCreationState> = new Set<CompanyCreationState>([
  'finish-owed',
  'finish-expired',
  'pay-key-owed',
  'finished'
]);
