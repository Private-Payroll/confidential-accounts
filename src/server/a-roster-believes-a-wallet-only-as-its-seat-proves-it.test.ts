/**
 * A roster entry's wallet is the one its seat's own opening proves, and a seat is waited for only on a request its invitation and opening prove.
 * Over real HTTP: Ada and Bo are seated and believed, the chain's read is the test's, and Bo is retired by the last roster case.
 */
import { identityFromSecret } from 'midnight-identity';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import { signDirectoryEntry, signRecordsKey } from 'midnight-identity/profile/records-key';
import { anchorTheRecordsHere } from 'vaults-web-shared/records-anchored-here.js';
import { manifestServiceOf, serviceSource, treeServiceOf } from 'vaults-web-shared/records-source.js';
import { admitSignerHere, foldOffersHere, offerVaultKeysHere } from 'vaults-web-shared/roster-filed-here.js';
import {
  ROSTER_CHECK,
  rosterBelievedHere,
  type RosterDoors,
  rosterHere,
  RosterNotBelieved,
  type RosterReads
} from 'vaults-web-shared/roster-here.js';
import {
  NoIndexerToReadTheChain,
  SEAT_READ_STOP,
  SeatingRefusedOnTheChain,
  TWO_SEATINGS
} from 'vaults-web-shared/seat-not-read-on-the-chain.js';
import { seatRequestFingerprint } from 'vaults-web-shared/seat-request-fingerprint.js';
import { directoryWithItsRecordsHere } from 'vaults-web-shared/vault-page-doors.js';
import { beforeAll, describe, expect, it } from 'vitest';

import { openAccount, sealAccount } from '../core/account.js';
import { servedAccountOf } from '../core/company-records-served.js';
import { type Hex, newSigningKeypair, newWrappingKeypair, sign, signingPublicKeyOf, toHex } from '../core/crypto.js';
import {
  invitationIdOf,
  invitationProposalSalt,
  newInvitationToken,
  seatByAddressChangeOf,
  seatInvitationMessage,
  signSeatInvitation
} from '../core/invitation.js';
import { type RosterSecrets, sealRoster, signedFoundingRoster } from '../core/roster-record.js';
import { sealToInbox } from '../core/sealed-records.js';
import { newSeatInvitation, proveSeatKeys } from '../core/seat-invite-proof.js';
import { scopeOfRole } from '../core/seat-rights.js';
import type { PendingSignerPayload, Signer } from '../core/types.js';
import { signVaultKeys, vaultKeyIndexOf } from '../core/vault-keys.js';
import { companyRecordEntry } from '../midnight/record-manifest.js';
import { signCompanyFiling, toCompanyWire } from '../midnight/sealed-record-wire.js';
import { directoryChangeMessage, directoryEntryMade, type QuorumChange } from '../midnight/seat-directory.js';
import { acmeAccountOf } from '../testing/acme-account-of-signers.js';
import { anchorCallOf } from '../testing/an-anchor-call-as-a-test-chain-reads-it.js';
import { throughAView } from '../testing/anchor-doors-through-a-view.js';
import { anchorFunctions, anchorSentInATest } from '../testing/record-tree-double.js';
import { foundingRecordsOver, viewOver } from '../testing/writes-over-a-send.js';
import {
  acmeChain,
  acmeDirectoryDeps,
  acmeDirectoryWithItsFold,
  acmeReads,
  aCompanyOfTwoSeats,
  ADA,
  ADDRESS,
  apiAs,
  BO,
  chains,
  CO,
  keptNow,
  KEY,
  LABEL,
  type Seat,
  seatOf,
  seatsTakenByInvitation,
  sendAs,
  store
} from './a-company-of-two-seats.test-support.js';
import { signerRoutes } from './signer-routes.js';

/** Ada's device anchors every filing not yet anchored, as it does on its way in. */
const adaAnchors = () =>
  anchorTheRecordsHere(
    throughAView({
      accountId: CO,
      material: {
        signingSecret: ADA.signingSecret as Hex,
        blinding: '22'.repeat(32) as Hex,
        scope: '33'.repeat(32) as Hex
      },
      manifest: manifestServiceOf(serviceSource(apiAs('ada'), CO)),
      tree: treeServiceOf(serviceSource(apiAs('ada'), CO)),
      directory: () => acmeDirectoryWithItsFold({}, [ADA]),
      directoryFilings: async () => await keptNow.at(CO).read((r) => r.directoryFilingsOf()),
      onChain: acmeChain.onChain,
      service: {
        foundingRecords: foundingRecordsOver(apiAs('ada'), CO),
        sealedProposals: async (company) => await keptNow.at(company).read((r) => r.listProposals()),
        callState: async () => ({ account: ADDRESS, accountState: acmeChain.head(), parameters: '', blockHash: 'b' }),
        sendProven: async (_company, tx) => {
          const { previous, batch, held, tag } = anchorCallOf(tx);
          acmeChain.move(previous, batch, held, tag);
        }
      },
      builder: { ...anchorFunctions, anchor: anchorSentInATest }
    })
  );

/** A seat's own vault keys, signed with its own signing key, with its wallet's statement over its records key. */
const keysOf = (s: Seat, signerId: string) => {
  const statement = signRecordsKey(
    identityFromSecret(new Uint8Array(32).fill(s.n)),
    LABEL,
    ADDRESS,
    new Uint8Array(32).fill(s.n + 100),
    s.seat
  );
  return signVaultKeys(
    CO,
    signerId,
    {
      committeeKey: s.committeeKey,
      recordsKey: statement.recordsKey as Hex,
      recordsKeyStatement: statement.signature as Hex,
      recordsKeySeat: s.seat as Hex
    },
    s.signingSecret as Hex
  );
};
/** `s`'s roster entry as an honest filing gives it: at their seat, under the filing key their wallet signed, with their vault keys. */
const entryOf = (s: Seat, id = `sgn_${s.person}`): Signer => ({
  id,
  leafCommitment: s.seat as Hex,
  userId: s.person,
  name: s.person,
  status: 'active',
  signingPublicKey: s.statement.signingKey as Hex,
  wrappingPublicKey: 'ab'.repeat(32) as Hex,
  role: 'admin',
  vaultKeys: keysOf(s, id)
});
const HONEST: RosterSecrets = { name: 'Acme', signers: [entryOf(ADA), entryOf(BO)] };

aCompanyOfTwoSeats(
  (app, deps) => {
    app.get('/api/accounts/:id', deps.signedIn, deps.member, async (req, res) => {
      const id = String(req.params.id);
      res.json({
        ...(await keptNow.at(id).read((r) => r.getAccount())),
        roster: await keptNow.at(id).read((reads) => reads.newestRoster())
      });
    });
    app.use(
      signerRoutes({
        signedIn: deps.signedIn,
        member: deps.member,
        store: store(),
        records: () => deps.records,
        directoryOf: deps.directoryOf,
        ledger: {
          status: async () => null,
          holdsSigner: async (_a, seat) => (chains.get(CO)?.seats.seats ?? []).includes(String(seat))
        }
      })
    );
    /* The founding device filed the first roster with the company, and anchored it first: Ada's seat founded it. */
  },
  { roster: () => signedFoundingRoster(CO, HONEST, KEY, ADA.signingSecret as Hex) }
);

/** The chain holds exactly `seats`. */
const onChain = (...seats: Seat[]) =>
  chains.set(CO, {
    seats: { committee: seats.map((s) => s.committeeKey), threshold: 1, seats: seats.map((s) => s.seat) },
    approvals: 1,
    seatBar: 1
  });
/** `s`'s own directory entry filed: what their own device files once it is admitted, its opening sealed inside. */
const claims = async (s: Seat) => {
  expect(
    await keptNow.at(CO).write(async (ops) =>
      ops.fileDirectory({
        company: CO,
        version: (await ops.directoryFilingsOf()).length + 1,
        change: { kind: 'claim', entry: s.entry }
      })
    )
  ).toBe(true);
};

/** The company as the service serves it now. */
const served = async () => servedAccountOf((await sendAs('ada')(`/api/accounts/${CO}`, { method: 'GET' })).body);
/** One person's device reading the roster: its own key and entry, the directory and its wallet's read of the chain. */
const readOn = async (s: Seat, reads: RosterReads = acmeReads) =>
  rosterBelievedHere(await served(), KEY, {
    accountId: CO,
    label: LABEL,
    account: ADDRESS,
    reads,
    own: { signerId: `sgn_${s.person}`, signingPublicKey: signingPublicKeyOf(s.signingSecret as Hex) }
  });
/** One seat's device, as it reads the roster to change it. */
const doorsOf = (s: Seat): RosterDoors => ({
  view: viewOver(apiAs(s.person), CO),
  accountId: CO,
  viewingKey: KEY,
  signingSecret: s.signingSecret as Hex,
  label: LABEL,
  account: ADDRESS,
  reads: acmeReads,
  entered: s.entered
});
/** Ada's device files the roster's next version as `next` says, through the service's own roster route, and enters it. */
const adaFiles = async (next: RosterSecrets) => {
  const version = ((await served()).roster?.version ?? 0) + 1;
  const rec = signCompanyFiling(sealRoster(CO, next, version, 0, KEY), ADA.signingSecret as Hex);
  const r = await sendAs('ada')(`/api/accounts/${CO}/roster`, {
    method: 'POST',
    body: JSON.stringify({
      roster: { version, message: toCompanyWire(rec) },
      folded: [],
      index: vaultKeyIndexOf({ id: CO, signers: next.signers })
    })
  });
  expect(r.status).toBe(201);
  await ADA.entered.enter([companyRecordEntry(rec)]);
};

/** `s`'s seat request as their own device seals it: their keys and the proof their link gave, their sign-in, their opening and invitation. */
const requestOf = (
  s: Seat,
  o: { person?: string; invitedBy?: Pick<Seat, 'signingSecret'>; opening?: boolean; invited?: boolean } = {}
) => {
  const person = o.person ?? s.person;
  const keys = {
    signingPublicKey: s.statement.signingKey as Hex,
    wrappingPublicKey: newWrappingKeypair().publicKey,
    leafCommitment: s.seat as Hex
  };
  const invitationId = invitationIdOf(newInvitationToken());
  const payload: PendingSignerPayload = {
    name: person,
    role: 'admin',
    ...keys,
    seatProof: proveSeatKeys(newSeatInvitation(KEY, CO, person, 'admin', invitationId), keys, { person, invitationId }),
    person,
    ...(o.opening === false ? {} : { opening: s.opening }),
    ...(o.invited === false
      ? {}
      : {
          invited: signSeatInvitation(
            {
              company: CO,
              invitation: invitationId,
              person,
              name: person,
              role: 'admin',
              leaf: s.seat as Hex
            },
            (o.invitedBy ?? ADA).signingSecret as Hex
          )
        })
  };
  return payload;
};
/** The company's inbox holding exactly `waiting`, each under the sign-in the service keeps it for. */
const inboxHolds = async (...waiting: { id: string; userId: string; payload: PendingSignerPayload }[]) => {
  const rec = (await keptNow.at(CO).read((r) => r.getAccount()))!;
  await keptNow.account({
    ...rec,
    pendingSigners: waiting.map((w) => ({
      id: w.id,
      userId: w.userId,
      createdAt: 'now',
      sealed: sealToInbox(w.payload, rec.inboxPublicKey)
    }))
  });
};

const DEE = seatOf('dee', 13, LABEL, ADDRESS, CO, ADA);
const CY = seatOf('cy', 12, LABEL, ADDRESS, CO, ADA);
const FAY = seatOf('fay', 14, LABEL, ADDRESS, CO, ADA);
const GEN = seatOf('gen', 15, LABEL, ADDRESS, CO, ADA);

beforeAll(async () => {
  const account = acmeAccountOf(CO, HONEST.signers, ADDRESS, LABEL);
  await keptNow.account(sealAccount(account, KEY, [], 0));
});

describe("A ROSTER ENTRY'S WALLET IS THE ONE ITS SEAT'S OWN OPENING PROVES", () => {
  it("A KEPT ENTRY ITS WALLET SIGNED IS NOT BELIEVED UNTIL THE DIRECTORY HOLDS THE SEAT'S OWN ENTRY, AND A WALLET SWAPPED INTO IT IS NEVER BELIEVED", async () => {
    onChain(ADA, BO, DEE);
    const dees: Signer = {
      ...entryOf(DEE),
      directoryEntry: { committeeKey: DEE.committeeKey, statement: DEE.statement }
    };
    /* Ada's seat swaps in a wallet of its own and a filing key it holds, each signed over Dee's seat as an honest entry would be. */
    const adas = identityFromSecret(new Uint8Array(32).fill(77));
    const held = newSigningKeypair();
    const adasKey = committeeKeyFor(adas, LABEL);
    const adasStatement = signRecordsKey(adas, LABEL, ADDRESS, new Uint8Array(32).fill(177), DEE.seat);
    const swapped: Signer = {
      ...dees,
      signingPublicKey: held.publicKey,
      directoryEntry: {
        committeeKey: adasKey,
        statement: signDirectoryEntry(adas, LABEL, ADDRESS, new Uint8Array(32).fill(177), held.publicKey, DEE.seat)
      },
      vaultKeys: signVaultKeys(
        CO,
        'sgn_dee',
        {
          committeeKey: adasKey,
          recordsKey: adasStatement.recordsKey as Hex,
          recordsKeyStatement: adasStatement.signature as Hex,
          recordsKeySeat: DEE.seat as Hex
        },
        held.secret
      )
    };
    await adaFiles({ name: 'Acme', signers: [...HONEST.signers, dees] });
    /* RED WHEN: a kept entry's wallet is believed on its own signature, before the seat's own opening proves that wallet. */
    expect((await readOn(BO)).refused).toEqual([{ signerId: 'sgn_dee', name: 'dee', why: 'no-entry-of-their-own' }]);
    await adaFiles({ name: 'Acme', signers: [...HONEST.signers, swapped] });
    /* RED WHEN: a believed seat's swap of a new signer's wallet and filing key is believed on every device. */
    expect((await readOn(BO)).refused).toEqual([{ signerId: 'sgn_dee', name: 'dee', why: 'no-entry-of-their-own' }]);
    /* Dee is admitted, and her own device files her entry: her opening shows her wallet makes her seat's leaf. */
    await claims(DEE);
    await adaFiles({ name: 'Acme', signers: [...HONEST.signers, dees] });
    expect((await readOn(BO)).refused).toEqual([]);
    await adaFiles({ name: 'Acme', signers: [...HONEST.signers, swapped] });
    expect((await readOn(BO)).refused).toEqual([{ signerId: 'sgn_dee', name: 'dee', why: 'not-their-signing-key' }]);
    await adaFiles({ name: 'Acme', signers: [...HONEST.signers, dees] });
  });

  it("AN ENTRY NO DEVICE BELIEVES, AT A WAITING SIGNER'S LEAF AND UNDER THEIR KEY, DOES NOT STOP THEIR ADMISSION", async () => {
    const theirs = requestOf(CY);
    await inboxHolds({ id: 'sgn_cy', userId: 'cy', payload: theirs });
    onChain(ADA, BO, DEE, CY);
    /* Ada's seat files an entry at Cy's leaf, under the filing key he will be seated with, before he is admitted: no device believes it. */
    const junk: Signer = { ...entryOf(CY, 'sgn_junk'), name: 'junk', userId: 'junk', vaultKeys: null };
    const before = (await served()).roster!.version;
    await adaFiles({ name: 'Acme', signers: [...HONEST.signers, entryOf(DEE), junk] });
    expect((await readOn(BO)).refused.map((r) => r.why)).toEqual(['no-entry-of-their-own']);
    /* While the company's key is being changed, nobody is admitted: neither the key handed to them nor the roster is sealed. */
    const { CompanyKeyBeingChanged } = await import('vaults-web-shared/company-key-here.js');
    const paused = {
      epoch: 0,
      key: KEY,
      newest: 0,
      keyAt: (): Hex => KEY,
      sealing: () => {
        throw new CompanyKeyBeingChanged("the company's key is being changed");
      }
    };
    const waitingBefore = (await keptNow.at(CO).read((r) => r.getAccount()))!.pendingSigners.length;
    /* RED WHEN: an admission seals the roster, or wraps the company's key to the person, without asking whether sealing is paused. */
    await expect(
      admitSignerHere(
        { ...doorsOf(ADA), viewingKey: paused },
        { signerId: 'sgn_cy', readOut: seatRequestFingerprint(theirs) }
      )
    ).rejects.toThrow(CompanyKeyBeingChanged);
    expect([
      (await keptNow.at(CO).read((reads) => reads.newestRoster()))!.version,
      (await keptNow.at(CO).read((r) => r.getAccount()))!.pendingSigners.length
    ]).toEqual([before + 1, waitingBefore]);
    /* RED WHEN: an entry this device does not believe holds the keys of the person waiting, so they can never be admitted. */
    await admitSignerHere(doorsOf(ADA), { signerId: 'sgn_cy', readOut: seatRequestFingerprint(theirs) });
    const filed = (await keptNow.at(CO).read((reads) => reads.newestRoster()))!;
    expect(filed.version).toBe(before + 2);
    const admitted = openAccount({ ...(await keptNow.at(CO).read((r) => r.getAccount()))!, roster: filed }, KEY, filed);
    expect(admitted.signers.find((x) => x.id === 'sgn_cy')).toMatchObject({
      status: 'active',
      leafCommitment: CY.seat
    });
    /* RED WHEN: an admission files the seat it admits beside another entry at the same leaf, which can never be given vault keys. */
    expect(
      admitted.signers.filter((x) => x.status === 'active' && x.leafCommitment === CY.seat).map((x) => x.id)
    ).toEqual(['sgn_cy']);
    expect((await keptNow.at(CO).read((r) => r.getAccount()))!.pendingSigners).toEqual([]);
    /* Cy's own device files his seat's entry: the version as admitted is read whole, with nothing filed by hand. */
    await claims(CY);
    expect((await readOn(BO)).refused).toEqual([]);
  });

  it('A SECOND ENTRY FOR A SEAT ALREADY NAMED IS REFUSED, WHICHEVER COMES FIRST, AND THE NEXT FILING DROPS IT', async () => {
    onChain(ADA, BO, DEE, CY);
    /* Ada's seat files a second entry at Dee's leaf, for the same person and under her filing key, after hers: on its own it passes every check an entry has. */
    const twin: Signer = { ...entryOf(DEE, 'sgn_twin'), name: 'twin', userId: DEE.person, vaultKeys: null };
    await adaFiles({ name: 'Acme', signers: [entryOf(ADA), entryOf(BO), entryOf(DEE), twin, entryOf(CY)] });
    const read = await readOn(BO);
    /* RED WHEN: one seat is believed under two entries, or the one its own directory entry names is the one refused. */
    expect(read.refused).toEqual([{ signerId: 'sgn_twin', name: 'twin', why: 'seat-named-twice' }]);
    expect(read.account.signers.filter((x) => x.leafCommitment === DEE.seat).map((x) => x.id)).toEqual(['sgn_dee']);
    /* Bo gives his vault keys again, and Ada's device folds them in: the one filing a fold makes. */
    await offerVaultKeysHere(
      CO,
      {
        signerId: 'sgn_bo',
        signingSecret: BO.signingSecret as Hex,
        committeeKey: BO.committeeKey,
        viewingKey: KEY as Hex,
        companyKey: toHex(new Uint8Array(32).fill(BO.n + 100)) as Hex,
        entry: BO.statement,
        recordsKey: signRecordsKey(
          identityFromSecret(new Uint8Array(32).fill(BO.n)),
          LABEL,
          ADDRESS,
          new Uint8Array(32).fill(BO.n + 100),
          BO.seat
        )
      },
      viewOver(apiAs('bo'), CO)
    );
    expect((await foldOffersHere(doorsOf(ADA))).folded).toEqual([BO.seat]);
    const filed = (await keptNow.at(CO).read((reads) => reads.newestRoster()))!;
    const ids = openAccount(
      { ...(await keptNow.at(CO).read((r) => r.getAccount()))!, roster: filed },
      KEY,
      filed
    ).signers.map((x) => x.id);
    /* RED WHEN: a filing carries the second entry for a seat on, so every honest filing keeps it for good. */
    expect(ids).not.toContain('sgn_twin');
    expect(ids).toContain('sgn_dee');
  });
});

describe('A SEAT THE CHAIN HOLDS THAT THE ROSTER DOES NOT NAME IS WAITED FOR ONLY ON A REQUEST ITS INVITATION AND OPENING PROVE', () => {
  const honestNow = () => ({ name: 'Acme', signers: [...HONEST.signers, entryOf(DEE), entryOf(CY)] });
  const leftOut = /has no entry for 1 seat\(s\) the company's account holds on the chain/u;

  it('IS READ WHILE THE PERSON INVITED WAITS, AND REFUSED ON A REQUEST ONLY THE VIEWING KEY PROVES', async () => {
    onChain(ADA, BO, DEE, CY, FAY);
    await adaFiles(honestNow());
    await inboxHolds({ id: 'sgn_fay', userId: 'fay', payload: requestOf(FAY) });
    const read = await readOn(BO);
    expect(read.account.notBelieved).toEqual([FAY.seat]);
    /* A request any holder of the viewing key can make: keys at Fay's leaf and the proof that key works out, no invitation, no opening. */
    await inboxHolds({ id: 'sgn_fay', userId: 'fay', payload: requestOf(FAY, { opening: false, invited: false }) });
    /* RED WHEN: a seat is taken as waited for on a request whose only proof is one the viewing key makes. */
    await expect(readOn(BO)).rejects.toThrow(leftOut);
    await inboxHolds();
  });

  it('IS REFUSED ON A REQUEST FOR A SEAT WHOSE OWN ENTRY THE DIRECTORY ALREADY HOLDS, THOUGH A BELIEVED SEAT INVITED IT', async () => {
    onChain(ADA, BO, DEE, CY);
    /* Dee's seat left out, and a request at her seat with her opening, which every member opens, invited by Ada's seat for another sign-in. */
    await adaFiles({ name: 'Acme', signers: [...HONEST.signers, entryOf(CY)] });
    await inboxHolds({ id: 'sgn_mal', userId: 'mal', payload: requestOf(DEE, { person: 'mal' }) });
    try {
      /* RED WHEN: a seat already entered in the directory, so admitted, is taken as still waited for. */
      await expect(readOn(BO)).rejects.toThrow(leftOut);
    } finally {
      await inboxHolds();
      await adaFiles(honestNow());
    }
  });

  it('IS READ ON A REQUEST INVITED BY A SEAT RETIRED AFTER THE CHAIN HELD ITS LEAF, AND REFUSED ON ONE NO SEAT INVITED', async () => {
    onChain(ADA, BO, DEE, CY, GEN);
    await adaFiles(honestNow());
    await inboxHolds({ id: 'sgn_gen', userId: 'gen', payload: requestOf(GEN, { invitedBy: BO }) });
    /* While Bo's seat is not retired, his invitation holds the seat for Gen. */
    expect((await readOn(ADA)).account.notBelieved).toEqual([GEN.seat]);
    /* A quorum retires Bo's seat: Ada signs it, at the chain's approvals. */
    const statement = signRecordsKey(
      identityFromSecret(new Uint8Array(32).fill(BO.n)),
      LABEL,
      ADDRESS,
      new Uint8Array(32).fill(BO.n + 100),
      BO.seat
    );
    const version = (await keptNow.at(CO).read((r) => r.directoryFilingsOf())).length + 1;
    const unsigned: QuorumChange = {
      kind: 'retire',
      seat: BO.seat,
      filedUpTo: {},
      threshold: 1,
      statement: { recordsKey: statement.recordsKey, seat: statement.seat, signature: statement.signature },
      signatures: []
    };
    const change: QuorumChange = {
      ...unsigned,
      signatures: [
        {
          publicKey: ADA.statement.signingKey as Hex,
          signature: sign(directoryChangeMessage(CO, version, unsigned), ADA.signingSecret as Hex)
        }
      ]
    };
    expect(await keptNow.at(CO).write((ops) => ops.fileDirectory({ company: CO, version, change }))).toBe(true);
    /*
     * RED WHEN: a person the chain already seated, whose inviter's seat was retired before they were admitted, is no
     * longer waited for, so the roster is refused and nobody could ever admit them.
     */
    const filedNotAnchored = await readOn(ADA);
    expect(filedNotAnchored.account.notBelieved).toEqual([GEN.seat]);
    /* RED WHEN: a retirement filed and not yet anchored drops the seat's roster entry, which a lost retirement would then leave dropped. */
    expect(filedNotAnchored.refused.filter((x) => x.why === 'seat-retired')).toEqual([]);
    await adaAnchors();
    const afterBoLeft = await readOn(ADA);
    expect(afterBoLeft.account.notBelieved).toEqual([GEN.seat]);
    /* RED WHEN: a seat an anchored retirement retired keeps its roster entry while the chain still holds its leaf, or is counted as a signer left out. */
    expect(afterBoLeft.refused.filter((x) => x.why === 'seat-retired')).toHaveLength(1);
    /* RED WHEN: the next version a device files from here still carries the retired seat's entry. */
    const isBos = (x: Signer) => x.leafCommitment?.toLowerCase() === BO.seat.toLowerCase();
    expect((await rosterHere(doorsOf(ADA))).carried.signers.some(isBos)).toBe(false);
    /* RED WHEN: the roster's next version, which drops the retired seat's entry, is refused as leaving a signer out. */
    const now = honestNow();
    await adaFiles({ ...now, signers: now.signers.filter((x) => !isBos(x)) });
    expect((await readOn(ADA)).account.notBelieved).toEqual([GEN.seat]);
    expect(
      afterBoLeft.account.signers.some(
        (x) => x.status === 'active' && x.leafCommitment?.toLowerCase() === BO.seat.toLowerCase()
      )
    ).toBe(false);
    /* RED WHEN: an invitation signed by a key that holds no seat in the directory holds a seat open. */
    await inboxHolds({
      id: 'sgn_gen',
      userId: 'gen',
      payload: requestOf(GEN, { invitedBy: { signingSecret: newSigningKeypair().secret } })
    });
    await expect(readOn(ADA)).rejects.toThrow(leftOut);
    await inboxHolds();
  });
});

describe('A SEAT TAKEN ON AN INVITATION BY ADDRESS IS ENTERED ONLY WITH THE INVITATION ITS PROPOSAL COMMITS TO', () => {
  it('AN ENTRY CARRYING ANOTHER ROLE UNDER THE SAME PROPOSAL IS NOT BELIEVED, AND THE ONE THE PROPOSAL MAKES IS', async () => {
    /* Hal's seat is made with an approver's rights, as the invitation offers. */
    const HAL = seatOf('hal', 16, LABEL, ADDRESS, CO, undefined, scopeOfRole('approver'));
    /* Ada's seat invites an address as an approver: the proposal's id is made under the salt the invitation itself makes. */
    const terms = {
      company: CO,
      invitation: invitationIdOf(newInvitationToken()),
      person: 'adr_00112233445566778899',
      name: 'hal',
      role: 'approver' as const,
      invite: { address: 'c1'.repeat(32) as Hex, salt: 'c2'.repeat(32) as Hex, scope: scopeOfRole('approver') }
    };
    const salt = invitationProposalSalt({ terms, signedBy: signingPublicKeyOf(ADA.signingSecret as Hex) });
    const proposal = (
      await acmeReads.proposalIdentity(seatByAddressChangeOf(terms.invite), salt)
    ).chainId.toLowerCase() as Hex;
    const approved = signSeatInvitation({ ...terms, proposal }, ADA.signingSecret as Hex);
    /* Ada's seat signs, as it is, another invitation naming the same proposal, address and rights, with another role. */
    const otherTerms = { ...terms, role: 'admin' as const, proposal };
    const anotherRole = {
      terms: otherTerms,
      signedBy: signingPublicKeyOf(ADA.signingSecret as Hex),
      signature: sign(seatInvitationMessage(otherTerms), ADA.signingSecret as Hex)
    };
    seatsTakenByInvitation.set(proposal, HAL.seat.toLowerCase());
    onChain(ADA, DEE, CY, HAL);
    const entryWith = (invited: typeof approved) =>
      directoryEntryMade({
        company: CO,
        person: HAL.person,
        committeeKey: HAL.committeeKey,
        signed: HAL.statement,
        opening: HAL.opening,
        signingSecret: HAL.signingSecret as Hex,
        viewingKey: KEY,
        invited
      });
    const halsSeat = async () =>
      (await acmeDirectoryWithItsFold()).dir.seats.find((x) => x.seat.toLowerCase() === HAL.seat.toLowerCase());
    await claims({ ...HAL, entry: entryWith(anotherRole) });
    /* RED WHEN: an entry is believed on an invitation that does not make the proposal the chain shows took its seat, so with a role nobody approved. */
    expect(await halsSeat()).toBeUndefined();
    await claims({ ...HAL, entry: entryWith(approved) });
    /* RED WHEN: the entry carrying the invitation the proposal commits to is not believed. */
    expect(await halsSeat()).toMatchObject({ role: 'approver', retired: null });
    /* RED WHEN: a directory read whose chain could not be read for the seat an invitation by address took leaves that seat out, in place of stopping to read again. */
    const unread = directoryWithItsRecordsHere({
      ...acmeDirectoryDeps(),
      invitedSeats: async () => {
        throw new Error('the indexer did not answer');
      }
    });
    await expect(unread).rejects.toMatchObject({ name: SEAT_READ_STOP.notRead });
    /* RED WHEN: a device given no door to read the seats invitations by address took believes the directory without that seat, in place of stopping. */
    const { invitedSeats: _none, ...blind } = acmeDirectoryDeps();
    await expect(directoryWithItsRecordsHere(blind)).rejects.toMatchObject({ name: SEAT_READ_STOP.notRead });
    /* RED WHEN: a seating the chain shows that no reading again can settle is told as a read to make again, so its own words are lost. */
    const refused = directoryWithItsRecordsHere({
      ...acmeDirectoryDeps(),
      invitedSeats: async () => {
        throw new SeatingRefusedOnTheChain(TWO_SEATINGS);
      }
    });
    await expect(refused).rejects.toMatchObject({ name: SEAT_READ_STOP.refused, message: TWO_SEATINGS });
    /* RED WHEN: a wallet that names no indexer is told to press again, which cannot resolve it. */
    const noIndexer = await directoryWithItsRecordsHere({
      ...acmeDirectoryDeps(),
      invitedSeats: async () => {
        throw new NoIndexerToReadTheChain();
      }
    }).then(
      () => new Error('read'),
      (e: unknown) => (e instanceof Error ? e : new Error(String(e)))
    );
    expect(noIndexer).toMatchObject({
      name: SEAT_READ_STOP.noIndexer,
      message: expect.stringMatching(/check its network/u)
    });
    expect(noIndexer).toMatchObject({ message: expect.not.stringMatching(/press again/iu) });
    /* RED WHEN: a roster read whose directory could not be read for that seat is not stopped as a filer not checked, naming what stopped it. */
    const roster = await readOn(BO, {
      ...acmeReads,
      invitedSeats: async () => {
        throw new Error('the indexer did not answer');
      }
    }).catch((e: unknown) => e);
    if (!(roster instanceof RosterNotBelieved)) throw new Error('the roster read was not stopped');
    expect([roster.check, roster.stoppedBy]).toEqual([ROSTER_CHECK.filerNotChecked, [SEAT_READ_STOP.notRead]]);
  });

  it('A CLAIM CARRYING AN INVITATION THAT IS NOT ONE SIGNED FOR A PROPOSAL DOES NOT STOP THE DIRECTORY READ, AND EVERY OTHER SEAT IS STILL BELIEVED', async () => {
    const JAN = seatOf('jan', 18);
    const hals = (await acmeDirectoryWithItsFold()).dir.seats
      .filter((x) => x.role === 'approver' && x.retired === null)
      .map((x) => x.seat);
    expect(hals).toHaveLength(1);
    /* An invitation by address naming a proposal that is no identity of thirty-two bytes, sealed into a seat's own claim, which the service cannot open. */
    const malformed = {
      terms: {
        company: CO,
        invitation: invitationIdOf(newInvitationToken()),
        person: 'adr_00112233445566778899',
        name: 'jan',
        role: 'approver',
        proposal: 'zz',
        invite: { address: 'd1'.repeat(32), salt: 'd2'.repeat(32), scope: 'd3'.repeat(32) }
      },
      signedBy: signingPublicKeyOf(ADA.signingSecret as Hex),
      signature: 'ee'.repeat(64)
    };
    await claims({
      ...JAN,
      entry: directoryEntryMade({
        company: CO,
        person: JAN.person,
        committeeKey: JAN.committeeKey,
        signed: JAN.statement,
        opening: JAN.opening,
        signingSecret: JAN.signingSecret as Hex,
        viewingKey: KEY,
        // @ts-expect-error a malformed invitation is the invalid input: the read must go on without it
        invited: malformed
      })
    });
    /* RED WHEN: one claim's malformed invitation fails the read of which seat every invitation by address took, so every device's directory read stops for good. */
    const read = await acmeDirectoryWithItsFold();
    expect(read.dir.seats.filter((x) => x.role === 'approver' && x.retired === null).map((x) => x.seat)).toEqual(hals);
  });

  it('A ROSTER THAT NAMES EVERY SEAT THE CHAIN HOLDS IS BELIEVED THOUGH THE CHAIN COULD NOT BE READ FOR A REQUEST TAKEN BY ADDRESS', async () => {
    const KIM = seatOf('kim', 19);
    const was = chains.get(CO)!;
    /* The chain holds the seats the roster names, and no seat taken by address. */
    onChain(ADA, BO, DEE, CY);
    const named = await readOn(BO);
    /* A request for a seat the chain does not hold, on an invitation by address, whose check needs the chain read that fails. */
    const request = requestOf(KIM, { invited: false });
    request.invited = signSeatInvitation(
      {
        company: CO,
        invitation: invitationIdOf(newInvitationToken()),
        person: KIM.person,
        name: KIM.person,
        role: 'admin',
        proposal: 'd4'.repeat(32) as Hex,
        invite: { address: 'd5'.repeat(32) as Hex, salt: 'd6'.repeat(32) as Hex, scope: scopeOfRole('admin') }
      },
      ADA.signingSecret as Hex
    );
    await inboxHolds({ id: 'sgn_kim', userId: KIM.person, payload: request });
    try {
      /* RED WHEN: a read of the chain that failed for a request stops the roster though it leaves out no seat the chain holds. */
      const read = await readOn(BO, {
        ...acmeReads,
        invitedSeats: async (asked) => {
          if (asked.includes('d4'.repeat(32))) throw new Error('the indexer did not answer');
          return acmeReads.invitedSeats(asked);
        }
      });
      const active = (r: typeof read) => r.account.signers.filter((x) => x.status === 'active').map((x) => x.id);
      expect(active(read)).toEqual(active(named));
    } finally {
      await inboxHolds();
      chains.set(CO, was);
    }
  });
});
