/* The company's roster changed and filed from this seat's own device: a seat admitted, vault keys offered, offers folded;
 * each change checked against the roster this device reads (`rosterHere`) before the next version is signed and filed. */

import type { DirectoryEntryStatement, RecordsKeyStatement } from 'midnight-identity/profile/records-key';

import { type KeysHeld, sealingWith } from '../../../src/core/company-key.js';
import { servedOffersOf, servedProposalsOf } from '../../../src/core/company-records-served.js';
import { fromHex, type Hex, signingPublicKeyOf, wrapKey } from '../../../src/core/crypto.js';
import type { SignedSeatInvitation } from '../../../src/core/invitation.js';
import {
  type DirectoryWitness,
  retiredSeatStillNamed,
  ROSTER_ENTRY_REFUSAL,
  rosterEntryRefusal,
  type RosterSecrets,
  sealRoster,
  SEAT_MAY_NOT_FILE_THE_ROSTER
} from '../../../src/core/roster-record.js';
import { SeatKeyNotFromTheInvitee } from '../../../src/core/seat-invite-proof.js';
import type { Account } from '../../../src/core/types.js';
import {
  rosterWithVaultKeys,
  sealVaultKeysOffer,
  servedOfferOf,
  signVaultKeys,
  type VaultKey,
  vaultKeyIndexOf
} from '../../../src/core/vault-keys.js';
import { messageOf } from '../../../src/core/what-was-thrown.js';
import { recordsKeypairFrom } from '../../../src/midnight/company-nonce-secret.js';
import { companyRecordEntry, signedWithItsEntry } from '../../../src/midnight/record-manifest.js';
import { toCompanyWire } from '../../../src/midnight/sealed-record-wire.js';
import { seatsWithAnotherRecordsKey } from '../../../src/midnight/seat-records-keys.js';
import { refusedBeforeSending } from './hand-over.js';
import {
  filerRefusedHere,
  type RosterDoors,
  rosterHere,
  RosterNotFiled,
  type RosterReadHeld,
  withTheFoundingFirst
} from './roster-here.js';
import { rosterServiceOf, type RosterViewHeld } from './roster-through-the-view.js';
import {
  believedSeatingsUnder,
  madeByAddress,
  notTheInvited,
  sameInvitation,
  seatingOf,
  waitingHere,
  WaitingIdTaken,
  waitingIdTakenIn
} from './seat-request-here.js';
import { vaultKeysOfferOpened } from './vault-keys-offer-opened.js';
import { attestedIn, directoryHere, kindAsked } from './vault-page-doors.js';

/* Whether this read found nothing anchored; a read stopped at a header it could not check counts as anchored, so the
 * roster goes in alone and the founding seat's device enters the founding records at its first anchor. */
const nothingAnchoredIn = (held: RosterReadHeld): boolean =>
  held.here.records.reached.seq < 0 && held.here.records.stopped === null;

/** The roster's next version sealed and signed here under the key in force, with its vault-key index and its records
 * entry. @throws RosterNotFiled when this seat may not file it, as every device would judge that version. */
const nextFiling = (
  d: RosterDoors,
  here: Awaited<ReturnType<typeof directoryHere>>,
  keyEpoch: number,
  next: RosterSecrets,
  version: number,
  sealing: { readonly key: Hex; readonly epoch: number } = sealingWith(d.viewingKey, keyEpoch)
) => {
  const asRead = {
    ...here,
    another: seatsWithAnotherRecordsKey(here.dir, d.label, here.holders.account, attestedIn(next))
  };
  if (filerRefusedHere(asRead, signingPublicKeyOf(d.signingSecret), version + 1))
    throw new RosterNotFiled(SEAT_MAY_NOT_FILE_THE_ROSTER);
  const rec = signedWithItsEntry(
    sealRoster(d.accountId, next, version + 1, sealing.epoch, sealing.key),
    d.signingSecret
  );
  return {
    filing: {
      roster: { version: version + 1, message: toCompanyWire(rec) },
      index: vaultKeyIndexOf({ id: d.accountId, signers: next.signers })
    },
    entry: companyRecordEntry(rec),
    sealing
  };
};

/** The active signers, as the roster lists them: those waiting for a seat are in the company's inbox, not here. */
const seatedOf = (account: Account): RosterSecrets => ({
  name: account.name,
  signers: account.signers.filter((s) => s.status === 'active')
});

/** Files the version that follows one every device refuses, or one still naming a seat that left, above every version
 * served; null, filing nothing, when the newest is believed and names nobody who left, or this seat may not file. */
export async function fileTheRosterFollowedHere(d: RosterDoors): Promise<number | null> {
  const read = await rosterHere(d);
  if (read.followed === null && !retiredSeatStillNamed(read.opened.signers, read.witnesses)) return null;
  if (filerRefusedHere(read.held.here, signingPublicKeyOf(d.signingSecret), read.version + 1)) return null;
  const { filing, entry } = nextFiling(d, read.held.here, read.sealed.keyEpoch, seatedOf(read.carried), read.version);
  const entries = await withTheFoundingFirst(d, nothingAnchoredIn(read.held), entry);
  await rosterServiceOf(d).file({ to: 'roster', body: { ...filing, folded: [] } });
  await d.entered.enter(entries);
  return filing.roster.version;
}

/* The coin key of the address a seat was invited at: from the believed proposals under its id, which must carry this very
 * signed invitation and no other, the one key that makes the invitation's commitment under its salt. */
const coinKeyOfTheSeatHere = async (
  d: RosterDoors,
  invited: SignedSeatInvitation,
  seats: readonly DirectoryWitness[],
  believed: Pick<Account, 'signers'>
): Promise<Hex> => {
  const invite = invited.terms.invite!;
  const proposal = invited.terms.proposal!.toLowerCase();
  const identity = d.reads.proposalIdentity;
  if (d.commitments === undefined || identity === undefined) {
    throw new RosterNotFiled(
      'This device cannot check the address this seat was invited at, so nobody was admitted and nothing was ' +
        'sent. Reload the page to get the current version.'
    );
  }
  const [served, here] = await Promise.all([
    rosterServiceOf(d).proposals(),
    directoryHere(
      {
        accountId: d.accountId,
        label: d.label,
        viewingKey: d.viewingKey,
        ...d.reads,
        attested: async () => attestedIn(believed)
      },
      kindAsked('proposal')
    )
  ]);
  const named = await believedSeatingsUnder(
    here,
    servedProposalsOf(served),
    d.accountId,
    d.viewingKey,
    proposal,
    seats,
    identity,
    true
  );
  if (!named.some((x) => sameInvitation(x.invited, invited))) {
    throw notTheInvited(
      'The invitation this seat request carries is not the invitation the proposal its seat was approved on carries, ' +
        "as this device believes the company's proposals, so it may name another person or role than the approvers approved, and " +
        'nobody is seated from it.'
    );
  }
  if (named.some((x) => !sameInvitation(x.invited, invited))) {
    throw notTheInvited(
      'Two proposals this device believes, each filed and signed by a seat that may invite, carry different ' +
        'invitations under the id the network seated, so this device cannot tell which one the approvers approved, and nobody is ' +
        'seated from it. The seat this invitation took on the network must be removed by the company before this person is invited again.'
    );
  }
  const found = new Set(
    named
      .filter(
        (x) =>
          x.coinPublicKey !== null &&
          String(d.commitments!.inviteAddressOf(x.coinPublicKey, invite.salt.toLowerCase() as Hex)).toLowerCase() ===
            invite.address.toLowerCase()
      )
      .map((x) => x.coinPublicKey!)
  );
  if (found.size !== 1) {
    throw notTheInvited(
      "No proposal of the company's shows which wallet the address this seat was invited at belongs to, so " +
        'nobody is seated from it, and no device could tell that wallet seated again.'
    );
  }
  return [...found][0]!;
};

/** Admits a person the chain seated: their request checked again, the roster filed with them in it, the key in force
 * wrapped to theirs. @throws when the request is not for the seat, invitation or name the approvers approved. */
export async function admitSignerHere(
  d: RosterDoors,
  input: { signerId: string; readOut: string; name?: string }
): Promise<void> {
  const read = await rosterHere(d);
  const { sealed, opened, carried, version } = read;
  /* Held against the entries this device believes: one nobody believes holds no keys from anybody. */
  const seating = seatingOf(read, d.reads);
  const { payload } = await waitingHere(sealed, read.account, d.viewingKey, input.signerId, input.readOut, seating);
  if (input.name !== undefined && payload.name !== input.name) {
    throw new SeatKeyNotFromTheInvitee(
      'The person waiting under this request is not the one shown, so nobody was admitted. Nothing was ' +
        'sent. Reload the page.'
    );
  }
  /* Every entry of the roster as opened, believed or not: the id is the service's, and a seated entry under it is never filed as the joiner. */
  if (waitingIdTakenIn(opened.signers, input.signerId, payload.leafCommitment)) throw new WaitingIdTaken();
  const waiting = opened.signers.find((s) => s.id === input.signerId && s.status === 'pending');
  if (waiting === undefined) {
    throw refusedBeforeSending(
      new SeatKeyNotFromTheInvitee('That person is no longer waiting for a seat. Reload the page. Nothing was sent.')
    );
  }
  const { coinPublicKey: _notTaken, ...pending } = waiting;
  /* The entries the next version carries (`carriedHere`): an admission changes nobody else's entry. */
  const seated = seatedOf(carried);
  /* The admission stands for its seat: another entry at the same leaf, which no device believes, is left out. */
  const leaf = payload.leafCommitment.toLowerCase();
  const coin = madeByAddress(payload.invited)
    ? await coinKeyOfTheSeatHere(d, payload.invited!, seating.seats, read.account)
    : undefined;
  if (
    coin !== undefined &&
    seated.signers.some(
      (s) => (s.coinPublicKey ?? '').toLowerCase() === coin && (s.leafCommitment ?? '').toLowerCase() !== leaf
    )
  ) {
    throw notTheInvited(
      'The wallet at the address this seat was invited at already holds a seat on this company, so nobody is seated from it.'
    );
  }
  const next: RosterSecrets = {
    name: seated.name,
    signers: [
      ...seated.signers.filter((s) => (s.leafCommitment ?? '').toLowerCase() !== leaf),
      {
        ...pending,
        status: 'active',
        leafCommitment: payload.leafCommitment,
        ...(coin === undefined ? {} : { coinPublicKey: coin })
      }
    ]
  };
  /* One sealing for the key handed to the person and the roster that seats them: both refused while sealing is paused. */
  const { filing, entry, sealing } = nextFiling(d, read.held.here, sealed.keyEpoch, next, version);
  const entries = await withTheFoundingFirst(d, nothingAnchoredIn(read.held), entry);
  await rosterServiceOf(d).file({
    to: 'admission',
    signer: input.signerId,
    body: {
      ...filing,
      leaf: payload.leafCommitment.toLowerCase(),
      wrap: wrapKey(sealing.key, payload.wrappingPublicKey)
    }
  });
  await d.entered.enter(entries);
}

/** Offers this signer's own vault keys, signed and sealed under the company's roster key so the service never holds
 * their wallet key. @throws when the records key the wallet signed is not the one the company key gives. */
export async function offerVaultKeysHere(
  accountId: string,
  keys: {
    readonly signerId: string;
    readonly signingSecret: Hex;
    readonly companyKey: Hex;
    readonly committeeKey: VaultKey;
    readonly recordsKey: RecordsKeyStatement;
    readonly entry: DirectoryEntryStatement;
    readonly viewingKey: KeysHeld;
  },
  view: RosterViewHeld
): Promise<void> {
  const recordsKey = recordsKeypairFrom(fromHex(keys.companyKey)).publicKey;
  if (String(keys.recordsKey.recordsKey).toLowerCase() !== recordsKey.toLowerCase()) {
    throw new Error(
      'your wallet signed a records key that is not the one your company key gives, so your vault keys were ' +
        'not offered. Open the company with your wallet again.'
    );
  }
  const signed = signVaultKeys(
    accountId,
    keys.signerId,
    {
      committeeKey: keys.committeeKey,
      recordsKey,
      recordsKeyStatement: keys.recordsKey.signature as Hex,
      recordsKeySeat: keys.recordsKey.seat as Hex
    },
    keys.signingSecret
  );
  const offer = sealVaultKeysOffer(
    accountId,
    { signerId: keys.signerId, entry: { committeeKey: keys.committeeKey, statement: keys.entry }, keys: signed },
    sealingWith(keys.viewingKey, 0).key
  );
  await rosterServiceOf({ accountId, view }).file({ to: 'vault-keys', body: { offer } });
}

/** What folding the open offers came to: the seats folded in, and each offer refused with why. */
export interface Folded {
  readonly folded: readonly string[];
  readonly refused: readonly { readonly seat: string; readonly why: string }[];
}

/** Folds every open offer of vault keys this device believes into the roster, filed once with the offers it took; an
 * offer that fails is refused with why and stays open. */
export async function foldOffersHere(d: RosterDoors): Promise<Folded> {
  const offers = servedOffersOf(await rosterServiceOf(d).offers());
  if (offers.length === 0) return { folded: [], refused: [] };
  const { sealed, carried, version, witnesses, held } = await rosterHere(d);
  /* The entries the next version carries (`carriedHere`): a fold changes only the entries of the offers it takes. */
  let roster = seatedOf(carried);
  const folded: string[] = [];
  const refused: { seat: string; why: string }[] = [];
  for (const kept of offers) {
    const seat = String(
      typeof kept === 'object' && kept !== null && 'seat' in kept ? (kept.seat ?? '') : ''
    ).toLowerCase();
    try {
      /* An offer names no epoch: it is opened with each key held, newest first, and believed for its signatures and entry. */
      const offer = vaultKeysOfferOpened(d.accountId, servedOfferOf(kept), d.viewingKey, d.label, d.account);
      if (typeof offer === 'string') throw new Error(`the offer is refused: ${offer}.`);
      const entry = roster.signers.find((x) => x.id === offer.signerId && x.status === 'active');
      if (
        entry === undefined ||
        (entry.leafCommitment ?? '').toLowerCase() !== seat ||
        entry.signingPublicKey.toLowerCase() !== String(offer.entry.statement.signingKey).toLowerCase()
      ) {
        throw new Error(
          "the offer's own directory entry is not for the seat and signing key the roster holds for that signer."
        );
      }
      /* Signed by the signing key the roster holds for that signer, and its records-key statement for the seat it holds. */
      const next = rosterWithVaultKeys(roster, d.accountId, d.label, d.account, offer.signerId, offer.keys);
      const keyed = next === 'already-given' ? roster : next;
      /* The entry their wallet signed is kept beside their keys, so every device can hold their entry to it. */
      const signedEntry = {
        committeeKey: { tag: offer.entry.committeeKey.tag, value: offer.entry.committeeKey.value },
        statement: offer.entry.statement
      };
      const withEntry = {
        ...keyed,
        signers: keyed.signers.map((x) => (x.id === offer.signerId ? { ...x, directoryEntry: signedEntry } : x))
      };
      /* The entry it makes must be one this device believes, held to the witnesses the roster was read against, unless
       * the witness it brings is all that was missing. */
      const made = withEntry.signers.find((x) => x.id === offer.signerId)!;
      const unbelieved = rosterEntryRefusal(made, witnesses);
      if (unbelieved !== null)
        throw new Error(
          `the entry it would make is not one this device believes: ${ROSTER_ENTRY_REFUSAL[unbelieved]}.`
        );
      roster = withEntry;
      folded.push(seat);
    } catch (e) {
      refused.push({ seat, why: messageOf(e) });
    }
  }
  /* Filed once with the offers it took: the service lets an offer go only once the roster filed holds its keys; one
   * refused here stays open until its signer offers again. */
  if (folded.length === 0) return { folded, refused };
  const { filing, entry } = nextFiling(d, held.here, sealed.keyEpoch, roster, version);
  const entries = await withTheFoundingFirst(d, nothingAnchoredIn(held), entry);
  await rosterServiceOf(d).file({ to: 'roster', body: { ...filing, folded } });
  await d.entered.enter(entries);
  return { folded, refused };
}
