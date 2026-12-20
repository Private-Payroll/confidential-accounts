import type { Identity } from 'midnight-identity/keys/derivation';
import type { CompanyLabel } from 'midnight-identity/profile/company-label';
import type { KeyringRequest } from 'midnight-identity/profile/request';
import { firstPayKeyFor } from 'midnight-identity/profile/seat-keys';
import type { KeysRead, SealedKeyring } from 'midnight-identity/profile/unlock';

import {
  type AccountKeys,
  type SavedCreation,
  withCreation,
  withNewSeat
} from '../../../../packages/web-shared/src/keyring-blob.js';
import { type CompanyFounded, foundTheCompanyHere } from '../../../../src/core/company-founding.js';
import { toHex } from '../../../../src/core/crypto.js';
import { MADE_ON_THE_DEVICE } from '../../../../src/core/founding-request.js';
import { foundingSeatOf } from './founding-seat.js';
import { type KeyringMarks, openHeldKeyring } from './held-keyring.js';
import { readFor } from './read-for-the-page.js';

/**
 * A company founded in this wallet: its founding seat made from this wallet's words, the founding signed with it, and
 * both sealed into the saved keys. The seat's secrets never reach the page.
 */
export interface FoundedHere {
  readonly accountId: string;
  readonly founded: CompanyFounded;
  readonly sealed: SealedKeyring;
  readonly ifVersion: number;
  /** What the page is given of the saved keys with the new seat in them: nothing secret (`read-for-the-page.ts`). */
  readonly read: KeysRead;
}

/** Why a company could not be founded here, in words the person can act on. */
export class NotFoundedHere extends Error {
  constructor(says: string) {
    super(says);
    this.name = 'NotFoundedHere';
  }
}

export async function foundTheCompanyInTheWallet(input: {
  readonly identity: Identity;
  readonly request: KeyringRequest;
  readonly label: CompanyLabel;
  readonly marks: KeyringMarks;
  readonly now?: () => Date;
}): Promise<FoundedHere> {
  const { identity, request, label } = input;
  if (request.founding === undefined || request.keyring === undefined) {
    throw new NotFoundedHere(
      'The page asked this wallet to start a company without saying what it is called, or without ' +
        'handing over your saved keys to keep its seat in, so nothing was started. Reload the page and start the company again.'
    );
  }
  const seat = await foundingSeatOf(identity, label);
  const { accountStartOf, assetBlindingOf } = await import('../../../../src/midnight/commitments.js');
  const founded = foundTheCompanyHere({
    name: request.founding.name,
    signer: { name: request.founding.signer.name },
    userId: request.person,
    label,
    seat: { signingPublicKey: seat.signingPublicKey, wrappingPublicKey: seat.wrappingPublicKey, leaf: seat.leaf },
    signingSecret: seat.signingSecret,
    firstPayKey: toHex(firstPayKeyFor(identity, label)),
    assetBlindingOf,
    startOf: accountStartOf,
    ...(input.now === undefined ? {} : { now: input.now })
  });
  const accountId = founded.account.id;
  const { mine, creation } = whatIsSaved(seat, founded, { person: request.person, founding: request.founding }, label);
  const held = openHeldKeyring({
    identity,
    ask: { requester: request.requester, person: request.person },
    handedIn: request.keyring,
    marks: input.marks
  });
  try {
    if (held.read().creations?.[accountId] !== undefined) {
      throw new NotFoundedHere(
        "Your saved keys already keep a company being created under the new company's id, so nothing " +
          'was started. Start the company again from the page.'
      );
    }
    const write = (k: Parameters<typeof withNewSeat>[0]) => withCreation(withNewSeat(k, accountId, mine), creation);
    const read = readFor(identity, request, write(held.read()), held, [
      {
        accountId,
        inboxPublicKey: String(founded.account.inboxPublicKey),
        wrappedKeys: founded.account.wrappedKeys
      }
    ]);
    const again = held.seal(write);
    return Object.freeze({
      accountId,
      founded,
      sealed: again.sealed,
      ifVersion: again.ifVersion,
      read: Object.freeze({ ...read, resealed: null })
    });
  } finally {
    held.letGo();
  }
}

/** The seat and the creation the saved keys keep for a company founded here. */
function whatIsSaved(
  seat: Awaited<ReturnType<typeof foundingSeatOf>>,
  founded: CompanyFounded,
  request: { readonly person: string; readonly founding: NonNullable<KeyringRequest['founding']> },
  label: CompanyLabel
): { mine: AccountKeys; creation: SavedCreation } {
  const accountId = founded.account.id;
  const mine: AccountKeys = {
    signerId: founded.seat.signerId,
    signingSecret: seat.signingSecret,
    wrappingSecret: seat.wrappingSecret,
    blinding: seat.blinding,
    scope: seat.scope,
    opening: {
      publicKey: seat.publicKey,
      scope: seat.scope,
      blinding: seat.blinding,
      walletKey: seat.walletKey,
      salt: seat.salt
    }
  };
  const creation: SavedCreation = {
    accountId,
    person: request.person,
    label,
    foundingKey: seat.walletKey,
    request: MADE_ON_THE_DEVICE.parse({
      name: request.founding.name,
      signers: [{ name: request.founding.signer.name, role: request.founding.signer.role }],
      threshold: 1,
      companyLabel: label,
      foundingKey: seat.walletKey,
      founding: founded
    }),
    made: false,
    deploy: null,
    signed: null,
    recorded: false
  };
  return { mine, creation };
}
