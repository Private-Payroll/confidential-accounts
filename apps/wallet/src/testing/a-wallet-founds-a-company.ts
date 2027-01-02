/* A company founded as the wallet founds it (apps/wallet/src/keyring/found-company.ts), for a page's tests: the same
 * parts, sealed into the saved keys handed in; saved keys the wallet's key does not open are refused, as it refuses them. */
import { x25519 } from '@noble/curves/ed25519.js';
import type { Identity } from 'midnight-identity';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import { type CompanyLabel, readCompanyLabel } from 'midnight-identity/profile/company-label';
import { keyringReleaseFor, withTheFounding, withTheKeysRead } from 'midnight-identity/profile/keyring-answer';
import type { KeyringRequest } from 'midnight-identity/profile/request';
import { firstPayKeyFor, seatKeysFor } from 'midnight-identity/profile/seat-keys';
import {
  keyringHolderFor,
  keyringKeyFor,
  type KeyringRelease,
  type KeysRead,
  type SealedKeyring,
  unreadNameFor
} from 'midnight-identity/profile/unlock';
import { foundTheCompanyHere } from 'vaults-core/core/company-founding.js';
import { type Hex, signingPublicKeyOf, toHex } from 'vaults-core/core/crypto.js';
import { MADE_ON_THE_DEVICE } from 'vaults-core/core/founding-request.js';
import { seatBlinding } from 'vaults-core/core/seat-opening.js';
import { storedSignerLeaf } from 'vaults-core/core/signer-leaf.js';
import { accountStartOf, assetBlindingOf } from 'vaults-core/midnight/commitments.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import {
  counterOf,
  type Keyring,
  metadataOf,
  NOTHING_UNREAD,
  type OpenedKeyring,
  openKeyring,
  type SavedCreation,
  sealKeyring,
  seatsOf,
  type ServedKeys,
  servedKeysOpenedFrom,
  tidiedWith,
  unreadNamesOf,
  withCreation,
  withNewSeat
} from 'vaults-web-shared/keyring-blob.js';

import { ownPayKeysOpenedFrom } from '../keyring/own-copy-opener.js';
import { keyringSealKeyFor } from '../keyring/seal-key.js';

/** The answer to a keyring ask that starts a company, as the wallet gives it. `holds` is the wallet's own address check. */
export function foundedAsTheWalletAnswers(
  identity: Identity,
  ask: KeyringRequest,
  holds: (address: string) => boolean,
  now = Date.now(),
  draw?: () => CompanyLabel
): KeyringRelease {
  const released =
    draw === undefined
      ? keyringReleaseFor(identity, ask, now, holds)
      : keyringReleaseFor(identity, ask, now, holds, draw);
  const label = readCompanyLabel(released.company);
  if (label === null) throw new Error('the wallet released no company label to found the company under.');
  const words = seatKeysFor(identity, label, 0);
  const [signingSecret, wrappingSecret, salt] = [words.signingSecret, words.wrappingSecret, words.salt].map(
    (k) => toHex(k).toLowerCase() as Hex
  );
  const walletKey = {
    tag: 'schnorr' as const,
    value: String(committeeKeyFor(identity, label).value).toLowerCase() as Hex
  };
  const blinding = String(seatBlinding(walletKey, salt!)).toLowerCase() as Hex;
  const scope = MidnightCommitments.allVaults().toLowerCase() as Hex;
  const leaf = storedSignerLeaf(
    { signingSecret: signingSecret!, blinding, scope },
    MidnightCommitments
  ).toLowerCase() as Hex;
  const founding = ask.founding!;
  const founded = foundTheCompanyHere({
    name: founding.name,
    signer: founding.signer,
    userId: ask.person,
    label,
    seat: {
      signingPublicKey: signingPublicKeyOf(signingSecret!),
      wrappingPublicKey: toHex(x25519.getPublicKey(words.wrappingSecret)) as Hex,
      leaf
    },
    signingSecret: signingSecret!,
    firstPayKey: toHex(firstPayKeyFor(identity, label)),
    assetBlindingOf,
    startOf: accountStartOf
  });
  const accountId = founded.account.id;
  const key = toHex(keyringSealKeyFor(identity, ask)) as Hex;
  const handedIn = ask.keyring!;
  let opened: OpenedKeyring;
  try {
    opened =
      handedIn.sealed === null
        ? { keyring: { accounts: {} }, unread: NOTHING_UNREAD }
        : openedAsTheWalletOpens(identity, ask, handedIn.sealed);
  } catch {
    /* As the wallet refuses saved keys that do not open with its key for the person: it founds nothing and shows why. */
    throw Object.assign(
      new Error("the saved keys the page handed this wallet did not open with this wallet's key for you."),
      { code: 'keys-did-not-open' }
    );
  }
  const creation: SavedCreation = {
    accountId,
    person: ask.person,
    label,
    foundingKey: walletKey,
    request: MADE_ON_THE_DEVICE.parse({
      name: founding.name,
      signers: [founding.signer],
      threshold: 1,
      companyLabel: label,
      foundingKey: walletKey,
      founding: founded
    }),
    made: false,
    deploy: null,
    signed: null,
    recorded: false
  };
  const held = opened.keyring;
  const next = withCreation(
    withNewSeat(held, accountId, {
      signerId: founded.seat.signerId,
      signingSecret: signingSecret!,
      wrappingSecret: wrappingSecret!,
      blinding,
      scope,
      opening: {
        publicKey: MidnightCommitments.signerPublicKey(signingSecret!).toLowerCase() as Hex,
        scope,
        blinding,
        walletKey,
        salt: salt!
      }
    }),
    creation
  );
  const { sealed } = sealKeyring({ ...next, counter: counterOf(held) }, key, opened.unread);
  const read = readAsTheWalletDoes(identity, ask, next, opened, [
    {
      accountId,
      inboxPublicKey: String(founded.account.inboxPublicKey),
      wrappedKeys: founded.account.wrappedKeys
    }
  ]);
  return withTheKeysRead(
    withTheFounding(released, {
      founded,
      sealed: { iv: sealed.iv, tag: sealed.tag, body: sealed.body },
      ifVersion: handedIn.version
    }),
    { ...read, resealed: null }
  );
}

/**
 * Saved keys opened as the wallet opens them (`apps/wallet/src/keyring/held-keyring.ts`): under the key no page had,
 * or a copy sealed before it under the old key. Throws when neither opens them. (No device mark is modelled here.)
 */
export function openedAsTheWalletOpens(
  identity: Identity,
  ask: Pick<KeyringRequest, 'requester' | 'person'>,
  sealed: SealedKeyring
): OpenedKeyring {
  try {
    return openKeyring(sealed, toHex(keyringSealKeyFor(identity, ask)));
  } catch {
    return openKeyring(sealed, toHex(keyringKeyFor(identity, ask)));
  }
}

/** The key saved keys are sealed under now, as the wallet derives it: for a test to read what was kept. */
export const savedKeysSealKey = (identity: Identity, ask: Pick<KeyringRequest, 'requester' | 'person'>): Hex =>
  toHex(keyringSealKeyFor(identity, ask)) as Hex;

/**
 * What the wallet reads from saved keys for a page (`readFor`): keys that open the company's records and no seat's
 * secret, with every entry `opened` could not read named. No device mark is modelled, so it is never read only.
 */
export function readAsTheWalletDoes(
  identity: Identity,
  ask: KeyringRequest,
  k: Keyring,
  opened: OpenedKeyring,
  extra: readonly ServedKeys[] = []
): Omit<KeysRead, 'resealed'> {
  return {
    seats: seatsOf(k),
    viewing: servedKeysOpenedFrom(k, [...(ask.served ?? []), ...extra]),
    metadata: { ...metadataOf(k) },
    holder: keyringHolderFor(identity, ask),
    unread: unreadNamesOf(opened.unread).map((n) => unreadNameFor(n.part, n.name)),
    readOnly: false,
    ...(ask.payKeyCopies === undefined || ask.company === null || ask.account === null
      ? {}
      : {
          payKeys: ownPayKeysOpenedFrom(
            identity,
            { label: ask.company, account: ask.account.toLowerCase() as Hex },
            k,
            ask.payKeyCopies
          )
        })
  };
}

/** A keyring ask answered as the person's wallet answers it: the release, and what it read from saved keys handed in,
 * tidied and sealed again as asked. Saved keys that do not open are refused as the wallet refuses them. */
export function keyringAsTheWalletAnswers(
  identity: Identity,
  ask: KeyringRequest,
  holds: (address: string) => boolean,
  now = Date.now()
): KeyringRelease {
  const released = keyringReleaseFor(identity, ask, now, holds);
  if (ask.keyring === undefined) return released;
  const key = toHex(keyringSealKeyFor(identity, ask)) as Hex;
  let opened: OpenedKeyring = { keyring: { accounts: {} }, unread: NOTHING_UNREAD };
  let underTheOldKey = false;
  try {
    if (ask.keyring.sealed !== null) {
      try {
        opened = openKeyring(ask.keyring.sealed, key);
      } catch {
        opened = openKeyring(ask.keyring.sealed, toHex(keyringKeyFor(identity, ask)));
        underTheOldKey = true;
      }
    }
  } catch {
    throw Object.assign(
      new Error("the saved keys the page handed this wallet did not open with this wallet's key for you."),
      { code: 'keys-did-not-open' }
    );
  }
  const held = opened.keyring;
  const after = tidiedWith(held, ask.tidy ?? []);
  const resealed =
    after === held && !underTheOldKey
      ? null
      : (() => {
          const { sealed } = sealKeyring({ ...after, counter: counterOf(held) }, key, opened.unread);
          return { sealed: { iv: sealed.iv, tag: sealed.tag, body: sealed.body }, ifVersion: ask.keyring!.version };
        })();
  return withTheKeysRead(released, { ...readAsTheWalletDoes(identity, ask, after, opened), resealed });
}
