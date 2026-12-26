/**
 * A seat taken by address and admitted: a wallet the roster records as seated gets no second seat, a fold and a follow
 * keep each seat's coin key, and a lost entry is entered again.
 */
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import { signDirectoryEntry } from 'midnight-identity/profile/records-key';
import { seatKeysFor } from 'midnight-identity/profile/seat-keys';
import { type Hex, signingPublicKeyOf, toHex } from 'vaults-core/core/crypto.js';
import { ROSTER_ID, sealRoster } from 'vaults-core/core/roster-record.js';
import { seatBlinding } from 'vaults-core/core/seat-opening.js';
import { vaultKeyIndexOf } from 'vaults-core/core/vault-keys.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import { signedWithItsEntry } from 'vaults-core/midnight/record-manifest.js';
import { toCompanyWire } from 'vaults-core/midnight/sealed-record-wire.js';
import { directoryEntryMade } from 'vaults-core/midnight/seat-directory.js';
import { InvitationNotBound } from 'vaults-web-shared/company-change-on-device.js';
import {
  admitSignerHere,
  fileTheRosterFollowedHere,
  foldOffersHere,
  offerVaultKeysHere
} from 'vaults-web-shared/roster-filed-here.js';
import { rosterHere } from 'vaults-web-shared/roster-here.js';
import {
  approveSeatInvitationOnDevice,
  raiseSeatInvitationOnDevice
} from 'vaults-web-shared/seat-invited-on-device.js';
import { viewOver } from 'vaults-web-shared/testing/writes-over-a-send.js';
import { beforeAll, describe, expect, it } from 'vitest';

import { fileDatabaseOwner, keptNow, readCompany } from './a-company-of-two-seats.test-support.js';
import {
  aCompanyWhoseSignersChange,
  ADA,
  ADDRESS,
  api,
  BO,
  chains,
  CO,
  companyNow,
  CY,
  events,
  ID,
  KEY,
  LABEL,
  rosterDoorsOf,
  sendAs,
  walletOf as releasedBy
} from './a-company-whose-signers-change-on-the-chain.test-support.js';
import {
  addressOf,
  coinKeyAt,
  coinOf,
  EVE,
  FAY,
  GUS,
  inviteAddressOf,
  invited,
  seated,
  seatingDevice,
  seatTaken,
  walletOf,
  withCommitments
} from './a-signer-invited-by-address.test-support.js';
aCompanyWhoseSignersChange();

describe('A SEAT ADMITTED BY ADDRESS IS KEPT ACROSS THE ROSTER AND NEVER GIVEN TWICE', () => {
  let fays: Awaited<ReturnType<typeof seated>>;
  beforeAll(async () => {
    await seated(EVE);
    fays = await seated(FAY);
  }, 120_000);

  it(
    'RED WHEN: a proposal that invites a wallet the roster records as seated is approved, though it is the one the window showed',
    { timeout: 120_000 },
    async () => {
      /* Eve is seated, and Ada's device invites her address again without its check: the proposal is as shown, and only the approving device can stop it. */
      const again = await invited(EVE, { unchecked: true });
      const before = events.length;
      const refused = await approveSeatInvitationOnDevice(
        seatingDevice(BO),
        { viewingKey: KEY, shown: again.shown },
        inviteAddressOf
      ).catch((e: unknown) => e);
      expect(refused).toBeInstanceOf(InvitationNotBound);
      expect(refused instanceof Error ? refused.message : '').toMatch(
        /not approved, and nothing was sent: that address already has a seat on this company/u
      );
      /* RED WHEN: the approving device sends its approval of a second seat for a wallet already seated. */
      expect(events.slice(before)).toEqual([]);
    }
  );

  it('a fold and a follow of the roster each keep the coin key a seat was admitted with', async () => {
    /* Bo gives his vault keys again, and Ada's device folds them in: the roster is filed again. */
    await offerVaultKeysHere(
      CO,
      {
        signerId: ID[BO.person]!,
        signingSecret: BO.signingSecret as Hex,
        committeeKey: BO.committeeKey,
        ...releasedBy(BO),
        entry: BO.statement,
        viewingKey: KEY
      },
      viewOver(api(BO.person), CO)
    );
    const before = (await rosterHere(rosterDoorsOf(ADA))).version;
    expect((await foldOffersHere(rosterDoorsOf(ADA))).folded).toEqual([BO.seat]);
    expect((await rosterHere(rosterDoorsOf(ADA))).version).toBe(before + 1);
    /* RED WHEN: a fold of the roster drops the coin key an admitted seat records. */
    expect(await coinOf(EVE.name)).toBe(coinKeyAt(addressOf(EVE.fill)));
    /* Ada's seat files a version that leaves Cy out: every device refuses it, and Bo's device follows it with a version of its own. */
    const now = await rosterHere(rosterDoorsOf(ADA));
    const next = {
      name: now.carried.name,
      signers: now.carried.signers.filter((x) => x.status === 'active' && x.id !== ID[CY.person])
    };
    const rec = signedWithItsEntry(sealRoster(CO, next, now.version + 1, 0, KEY as Hex), ADA.signingSecret as Hex);
    const filed = await sendAs(ADA.person)(`/api/accounts/${CO}/roster`, {
      method: 'POST',
      body: JSON.stringify({
        roster: { version: now.version + 1, message: toCompanyWire(rec) },
        folded: [],
        index: vaultKeyIndexOf({ id: CO, signers: next.signers })
      })
    });
    expect(filed.status).toBe(201);
    expect(await fileTheRosterFollowedHere(rosterDoorsOf(BO))).toBe(now.version + 2);
    /* RED WHEN: a roster filed to follow a refused one drops the coin key an admitted seat records. */
    expect(await coinOf(EVE.name)).toBe(coinKeyAt(addressOf(EVE.fill)));
    expect(await coinOf(FAY.name)).toBe(coinKeyAt(addressOf(FAY.fill)));
    expect((await companyNow()).signers.some((x) => x.id === ID[CY.person] && x.status === 'active')).toBe(true);
  });

  it(
    "an admission whose entry in the records was lost is entered again from another seat's device with the entry its filer signed, and every device reads the roster",
    { timeout: 120_000 },
    async () => {
      const gus = await invited(GUS);
      await approveSeatInvitationOnDevice(seatingDevice(BO), { viewingKey: KEY, shown: gus.shown }, inviteAddressOf);
      const signerId = await seatTaken(GUS, gus);
      await admitSignerHere(withCommitments(ADA), { signerId, readOut: '', name: GUS.name });
      const { version } = (await keptNow.at(CO).read((r) => r.newestRoster()))!;
      await fileDatabaseOwner()`DELETE FROM manifest_entries WHERE company = ${CO} AND record_key = ${`company:roster:${ROSTER_ID}`} AND version = ${version}`;
      /* The service holds the admission and the entry Bo's seat signed with it; the records name nothing of it yet. */
      expect((await companyNow()).signers.find((x) => x.name === GUS.name)?.status).toBe('active');
      /* RED WHEN: only the seat that filed the admission can enter it again, so every other device refuses the roster until that seat acts. */
      const adas = await rosterHere(rosterDoorsOf(ADA));
      expect(adas.followed).toBeNull();
      expect(adas.opened.signers.find((x) => x.name === GUS.name)?.status).toBe('active');
      /* RED WHEN: once another device has entered it, the seat that filed the admission refuses the roster. */
      const bos = await rosterHere(rosterDoorsOf(BO));
      expect(bos.opened.signers.find((x) => x.name === GUS.name)?.status).toBe('active');
      expect(await coinOf(GUS.name)).toBe(coinKeyAt(addressOf(GUS.fill)));
    }
  );

  it(
    'RED WHEN: a wallet another entry records as seated is admitted to a second seat',
    { timeout: 120_000 },
    async () => {
      /* Ada's device invites Eve's address again without its check; Bo's device approves from the offer, and Eve's wallet takes a second seat. */
      const again = await invited(EVE, { unchecked: true });
      await raiseSeatInvitationOnDevice(seatingDevice(BO), {
        viewingKey: KEY,
        invited: again.offer.invited,
        proposalSalt: again.offer.byAddress!.proposalSalt,
        name: EVE.name
      });
      const signerId = await seatTaken(EVE, again, { n: 1, person: 'eve-again' });
      await expect(admitSignerHere(withCommitments(ADA), { signerId, readOut: '', name: EVE.name })).rejects.toThrow(
        /already holds a seat on this company, so nobody is seated from it/u
      );
      expect((await companyNow()).signers.filter((x) => x.name === EVE.name && x.status === 'active')).toHaveLength(1);
      /* Eve's first seat is taken off the account, as a removal or a change of role does. */
      const first = (await companyNow()).signers.find((x) => x.name === EVE.name && x.status === 'active')!;
      const now = chains.get(CO)!;
      const left = now.seats.seats.filter((x) => x.toLowerCase() !== first.leafCommitment!.toLowerCase());
      expect(left).toHaveLength(now.seats.seats.length - 1);
      chains.set(CO, { ...now, seats: { ...now.seats, seats: left } });
      /* RED WHEN: a wallet whose seat is gone is kept out by the entry it left in the roster, so nobody's role can be changed. */
      await admitSignerHere(withCommitments(ADA), { signerId, readOut: '', name: EVE.name });
      const eve = (await rosterHere(rosterDoorsOf(ADA))).opened.signers.find((x) => x.id === signerId);
      expect(eve?.status).toBe('active');
    }
  );

  it('a person whose former seat nobody retired is not admitted again until it is', { timeout: 120_000 }, async () => {
    const wallet = walletOf(FAY.fill);
    const key = committeeKeyFor(wallet, LABEL);
    const keys = seatKeysFor(wallet, LABEL, 0);
    const signingSecret: Hex = toHex(keys.signingSecret);
    const salt = toHex(keys.salt);
    const walletKey = { tag: 'schnorr' as const, value: key.value.toLowerCase() };
    const scope = fays.offer.invited.terms.invite!.scope;
    const former = (await companyNow()).signers.find(
      (x) => x.name === FAY.name && x.status === 'active'
    )!.leafCommitment!;
    const entry = directoryEntryMade({
      company: CO,
      person: FAY.name,
      committeeKey: walletKey,
      signed: signDirectoryEntry(
        wallet,
        LABEL,
        ADDRESS,
        new Uint8Array(32).fill(FAY.fill + 100),
        signingPublicKeyOf(signingSecret),
        former
      ),
      opening: {
        publicKey: MidnightCommitments.signerPublicKey(signingSecret).toLowerCase(),
        scope,
        blinding: seatBlinding(walletKey, salt),
        walletKey,
        salt
      },
      signingSecret,
      viewingKey: KEY,
      invited: fays.offer.invited
    });
    const version = (await readCompany((x) => x.directoryFilingsOf())).length + 1;
    const filed = await sendAs(FAY.name)(`/api/accounts/${CO}/directory/${version}`, {
      method: 'POST',
      body: JSON.stringify({ company: CO, version, change: { kind: 'claim', entry } })
    });
    expect(filed.status, JSON.stringify(filed.body)).toBe(201);
    const again = await invited(FAY, { unchecked: true });
    await raiseSeatInvitationOnDevice(seatingDevice(BO), {
      viewingKey: KEY,
      invited: again.offer.invited,
      proposalSalt: again.offer.byAddress!.proposalSalt,
      name: FAY.name
    });
    const signerId = await seatTaken(FAY, again, { n: 1, person: 'fay-again' });
    const now = chains.get(CO)!;
    const left = now.seats.seats.filter((x) => x.toLowerCase() !== former.toLowerCase());
    chains.set(CO, { ...now, seats: { ...now.seats, seats: left } });
    /* RED WHEN: the person is admitted while the directory holds their former seat, so no device believes the seat they take. */
    await expect(admitSignerHere(withCommitments(ADA), { signerId, readOut: '', name: FAY.name })).rejects.toThrow(
      /removal of the seat this person held before is not finished/u
    );
    expect((await companyNow()).signers.find((x) => x.id === signerId)?.status).not.toBe('active');
  });
});
