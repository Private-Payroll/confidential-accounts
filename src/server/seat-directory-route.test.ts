/**
 * The seat directory and a company's own records, over real HTTP: both routes in a throwaway app behind a stand-in for the sign-in and the member gate.
 * The store holds one company; the chain is a stand-in the test sets, and every entry is signed by a real wallet's committee key.
 */

import express from 'express';
import { identityFromSecret } from 'midnight-identity';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import {
  type DirectoryEntryStatement,
  type RecordsKeyStatement,
  signDirectoryEntry,
  signRecordsKey
} from 'midnight-identity/profile/records-key';
import { keyCheckOf, sealedPrevious } from 'vaults-core/core/company-key.js';
import {
  type Hex,
  newSigningKeypair,
  newSymmetricKey,
  newWrappingKeypair,
  seal,
  sign,
  wrapKey
} from 'vaults-core/core/crypto.js';
import { invitationIdOf, newInvitationToken } from 'vaults-core/core/invitation.js';
import type { SignerRole } from 'vaults-core/core/roles.js';
import { ROSTER_ID } from 'vaults-core/core/roster-record.js';
import { openSeatProof, type SeatOpening } from 'vaults-core/core/seat-opening.js';
import { scopeOfRole } from 'vaults-core/core/seat-rights.js';
import type { SealedAccount } from 'vaults-core/core/types.js';
import { believedDirectory } from 'vaults-core/midnight/directory-replayed.js';
import { companyRecordEntry, signedWithItsEntry } from 'vaults-core/midnight/record-manifest.js';
import { retirementDigestOf } from 'vaults-core/midnight/retirement-digest.js';
import {
  type SealedCompanyRecord,
  toCompanyWire,
  verifiedCompanyFiler
} from 'vaults-core/midnight/sealed-record-wire.js';
import {
  asAMember,
  type ChainHolders,
  companyRecordKey,
  directoryChangeMessage,
  type DirectoryEntry,
  directoryEntryMade,
  type DirectoryFiling,
  FILING_REFUSAL,
  proofsOpenedWith,
  type RetireChange,
  type RetiredOnChain,
  type RotateChange
} from 'vaults-core/midnight/seat-directory.js';
import { aSealedAccount } from 'vaults-core/testing/a-sealed-account-of-members.js';
import { bodyField, bodyList } from 'vaults-core/testing/answer-body.js';
import { accountAddressFrom, companyLabelFrom } from 'vaults-core/testing/branded-ids.js';
import { portOf } from 'vaults-core/testing/port-of.js';
import { fileTheOwedDirectoryEntry, type OwedEntryFiled } from 'vaults-web-shared/directory-filed-here.js';
import { HttpCompanyRecordStore } from 'vaults-web-shared/http-company-record-store.js';
import type { InvitationSend as WireSend } from 'vaults-web-shared/invitation-refusals.js';
import { type OwedDirectoryEntry } from 'vaults-web-shared/keyring-blob.js';
import type { FreshJudge } from 'vaults-web-shared/sealed-store-reach.js';
import { FilingNotBelieved, RecordWithheld } from 'vaults-web-shared/sealed-store-refusals.js';
import { leafOfTheContract, leavesOfTheContract, seatOpenedFor } from 'vaults-web-shared/testing/directory-seats.js';
import { noRetirementOnChain } from 'vaults-web-shared/testing/directory-seats.js';
import {
  invitedAsRaised,
  invitedLeafOfTheTestChain,
  invitedSeatsOfTheTestChain,
  proposalIdentityOfTheContract,
  proposalMadeByHere
} from 'vaults-web-shared/testing/invitation-approved.js';
import { heldFiledBy } from 'vaults-web-shared/testing/record-tree-double.js';
import { readRoutesOver, readRoutesOverSend } from 'vaults-web-shared/testing/service-routes-in-memory.js';
import { storeReachOver, viewOver } from 'vaults-web-shared/testing/writes-over-a-send.js';
import { type DirectoryBelieved, directoryJudge } from 'vaults-web-shared/vault-page-doors.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { StoredLabelUnreadable } from '../core/company-address.js';
import { CompanyReadsAt } from '../db/company-at.js';
import { partVersionsOf, type PostgresStore } from '../db/postgres-store.js';
import type { PostgresCompanyRecords } from '../db/vault-records.js';
import { copiesOf } from '../midnight/seat-directory.test-support.js';
import { aServiceMethodOf } from '../testing/a-service-method.js';
import { aDatabaseForThisFile } from '../testing/fresh-store.js';
import { keptNowIn } from '../testing/kept-now.js';
import { theMembersScope } from '../testing/scopes-through-their-checks.js';
import { signedInByTheTestHeader } from '../testing/signed-in-here.js';
import { companyRecordsRoutes } from './company-records-route.js';
import { companyCheck } from './readers-route.js';
import { type DirectoryChainRead, directoryOf, seatDirectoryRoutes } from './seat-directory-route.js';

const CO = 'acc_route';
const OTHER = 'acc_other';
/** A company where a member enters a seat that is not theirs first. */
const SQUAT = 'acc_squat';
/** A company made with no account on the chain. */
const NONE = 'acc_none';
/** The company's viewing key: every member's device holds it, and the server never does. */
const VIEWING = '5e'.repeat(32) as Hex;
const LABEL = companyLabelFrom(`co_${'c1'.repeat(32)}`);
/** The company's account, as this service records it and every wallet here signs for it. */
const ADDRESS = accountAddressFrom('c0'.repeat(32));

interface Seat {
  person: string;
  seat: string;
  signing: { secret: Hex; publicKey: Hex };
  entry: DirectoryEntry;
  committeeKey: { tag: string; value: string };
  opening: SeatOpening;
  statement: DirectoryEntryStatement;
}
/** `person`'s seat; every seat but the founding one carries the invitation the seat `invitedBy` signed for its person, at `role`. */
const seatOf = (
  person: string,
  n: number,
  invitedBy?: { signing: { secret: Hex } },
  role: SignerRole = 'admin'
): Seat => {
  const identity = identityFromSecret(new Uint8Array(32).fill(n));
  const signing = newSigningKeypair();
  const committeeKey = committeeKeyFor(identity, LABEL) as { tag: string; value: string };
  /* The seat as a seating device makes it: its leaf commits to this wallet key, and its opening shows that. */
  const { seat, opening } = seatOpenedFor(committeeKey, n, role === 'admin' ? undefined : scopeOfRole(role));
  const statement = signDirectoryEntry(
    identity,
    LABEL,
    ADDRESS,
    new Uint8Array(32).fill(n + 100),
    signing.publicKey,
    seat
  );
  return {
    person,
    seat,
    signing,
    committeeKey,
    opening,
    statement,
    entry: directoryEntryMade({
      company: CO,
      person,
      committeeKey,
      signed: statement,
      opening,
      signingSecret: signing.secret,
      viewingKey: VIEWING,
      ...(invitedBy === undefined
        ? {}
        : {
            invited: invitedAsRaised(
              {
                company: CO,
                invitation: invitationIdOf(newInvitationToken()),
                person,
                name: person,
                role,
                leaf: seat as Hex
              },
              invitedBy.signing.secret
            )
          })
    })
  };
};
const ADA = seatOf('ada', 1);
/** Bo, invited by Ada's seat as an approver. */
const BO = seatOf('bo', 2, ADA, 'approver');
const CY = seatOf('cy', 3, ADA);
/** Every seat's own records-key statement, signed by its wallet for the key its entry names, as the roster carries it. */
const everySeatAttested = async () =>
  [ADA, BO, CY].map((s, i) => ({
    committeeKey: s.committeeKey,
    statement: signRecordsKey(
      identityFromSecret(new Uint8Array(32).fill(i + 1)),
      LABEL,
      ADDRESS,
      new Uint8Array(32).fill(i + 101),
      s.seat
    )
  }));

/* A label is one company's alone: the companies beside the first carry labels of their own. */
const accountOf = (id: string, members: string[], keyEpoch = 0, label: string = LABEL): SealedAccount =>
  aSealedAccount(id, members, {
    createdAt: 'now',
    keyEpoch,
    signerCount: 3,
    sealedRoster: { iv: '', tag: '', body: '' },
    companyLabel: companyLabelFrom(label),
    contractAddress: 'c0'.repeat(32)
  });

let base = '';
let server: ReturnType<express.Express['listen']>;
const db = aDatabaseForThisFile();
const store = (): PostgresStore => db().store;
const keptNow = keptNowIn(store);
/** Ada's scope of `company`, as the company check makes it for her request. */
const adasScope = (company = CO) => theMembersScope(db().sql, 'ada', company);
/** The company's records as the service keeps them, on this file's database. */
const records = (): PostgresCompanyRecords => db().records;
/** The records of `company`, read and filed under Ada's scope of it. */
const recordsUnderAda = async (company = CO) => records().under(await adasScope(company));
/** The directory filings `company` holds, read in Ada's scope of it. */
const filingsOf = async (company = CO) =>
  store()
    .at(await adasScope(company))
    .read((reads) => reads.directoryFilingsOf());
/** Every version of the proposals the device reads here, entered by the seat that filed it: nothing anchored yet, each judged by the directory the device reads. */
const filedHere = async (directory: DirectoryBelieved) =>
  heldFiledBy(
    CO,
    (
      await Promise.all(['p1', 'p3', 'p4', 'p9'].map(async (id) => (await recordsUnderAda()).versions('proposal', id)))
    ).flat(),
    [ADA, BO, CY].map((s) => s.signing.secret),
    undefined,
    directory
  );
/* The chain as the server reads it: the test sets who is seated and the approvals. */
let chain: ChainHolders | null = null;
/** Whether the server's read of the chain fails, as an indexer that is down does. */
let chainDown = false;
/** The digest each company's account recorded for a seat's retirement as it carried the seat's removal, by company and seat. */
const recorded = new Map<string, string>();
const onChainOf =
  (company: string): RetiredOnChain =>
  (seat) =>
    recorded.get(`${company}:${seat}`) ?? null;
/** `filing`'s retirement, its seat's removal carried by the chain. */
const carried = (filing: DirectoryFiling & { change: RetireChange }): DirectoryFiling => {
  const { seat, statement, threshold } = filing.change;
  recorded.set(`${filing.company}:${seat}`, retirementDigestOf(filing.company, seat, { statement, threshold }));
  return filing;
};
/** The server's read of the chain: of the seats asked about, those the test has seated, and what it recorded for each. */
const chainRead: DirectoryChainRead = async (id, seats) => {
  if (chainDown) throw new Error('indexer down');
  return chain === null
    ? null
    : {
        ...chain,
        seats: { ...chain.seats, seats: chain.seats.seats.filter((s) => seats.includes(s)) },
        retiredOnChain: (seat) => (seats.includes(seat) ? onChainOf(id)(seat) : null)
      };
};

beforeAll(async () => {
  await keptNow.account(accountOf(CO, ['ada', 'bo', 'cy']));
  await keptNow.account(accountOf(OTHER, ['eve'], 0, `co_${'e1'.repeat(32)}`));
  await keptNow.account(accountOf(SQUAT, ['ada', 'mal'], 0, `co_${'e2'.repeat(32)}`));
  const app = express();
  const signedIn = signedInByTheTestHeader(() => db().sql);
  const member = companyCheck;
  app.use(
    seatDirectoryRoutes({
      signedIn,
      member,
      store: store(),
      chain: chainRead
    })
  );
  app.use(
    companyRecordsRoutes({
      signedIn,
      member,
      records: records(),
      store: store(),
      directoryOf: (scope) => directoryOf(store(), chainRead, scope)
    })
  );
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  base = `http://127.0.0.1:${portOf(server)}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const sendAs =
  (person: string | null): WireSend =>
  async (path, init) => {
    const r = await fetch(base + path, {
      method: init.method,
      ...(init.body === undefined ? {} : { body: init.body }),
      headers: { 'content-type': 'application/json', ...(person ? { 'x-test-person': person } : {}) }
    });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
/** `sendAs`, the way a device's view reads through it: the directory and the reads of many records are this server's, the newest versions entered are not kept here. */
const viewedSend = (person: string | null): WireSend =>
  readRoutesOverSend(sendAs(person), { directory: true, joined: true, newest: 'none-entered' });
const file = (person: string, filing: DirectoryFiling) =>
  sendAs(person)(`/api/accounts/${filing.company}/directory/${filing.version}`, {
    method: 'PUT',
    body: JSON.stringify(filing)
  });
const claimOf = (s: Seat, version: number, company = CO): DirectoryFiling => ({
  company,
  version,
  change: { kind: 'claim', entry: s.entry }
});
/* The account holding `seats`; its committee - the super admins - is the first seat's key alone. */
const seated = (seats: Seat[], approvals = 2, seatBar = approvals): ChainHolders => ({
  seats: { committee: [seats[0]!.committeeKey], threshold: 1, seats: seats.map((s) => s.seat) },
  approvals,
  seatBar
});

describe('THE SEAT DIRECTORY ROUTE', () => {
  it('A COMPANY WHOSE ACCOUNT THE CHAIN DOES NOT SHOW NOW IS TOLD TO TRY AGAIN; ONE WITH NO ACCOUNT AT ALL, TO CREATE A NEW ONE', async () => {
    chain = null;
    const none = await file('ada', claimOf(ADA, 1));
    /* RED WHEN: a seat is entered for a company the chain does not show. */
    expect(none.status).toBe(409);
    expect(none.body).toMatchObject({ refused: 'no-account' });
    /* RED WHEN: a person whose account the chain could not be read for just now is told to throw the company away. */
    expect(String(bodyField(none.body, 'error'))).toMatch(/Try again in a minute/);
    expect(String(bodyField(none.body, 'error'))).not.toMatch(/Create a new company/);
    expect(await filingsOf()).toEqual([]);
    await keptNow.account({
      ...accountOf(NONE, ['ada'], 0, `co_${'e3'.repeat(32)}`),
      contractAddress: null
    } as SealedAccount);
    const noAddress = await file('ada', claimOf(ADA, 1, NONE));
    /* RED WHEN: a company with no account address is not told to create a new company. */
    expect(noAddress.body).toMatchObject({
      refused: 'no-account',
      error: expect.stringMatching(/has no account on the chain.*Create a new company/)
    });
  });

  it('A COMPANY WHOSE STORED LABEL IS NOT A LABEL IS REFUSED AS A SERVER ERROR, NEVER READ AS AN EMPTY DIRECTORY', async () => {
    chain = seated([ADA]);
    const broken = 'acc_broken_label';
    await keptNow.account(accountOf(broken, ['ada'], 0, `co_${'e9'.repeat(32)}`));
    await db().owner`UPDATE company_profile SET body = jsonb_set(body, '{companyLabel}', '"co_not_a_label"')
      WHERE company = ${broken}`;
    /* RED WHEN: a stored label that does not parse reads as no label, so the directory answers empty. */
    await expect(directoryOf(store(), chainRead, await adasScope(broken))).rejects.toBeInstanceOf(
      StoredLabelUnreadable
    );
    /* RED WHEN: the route answers the broken record as a chain it could not read, or as a company with no account. */
    expect((await file('ada', claimOf(ADA, 1, broken))).status).toBe(500);
  });

  it('A FILING IS JUDGED FROM ONE READ OF THE COMPANY, SO ITS FACTS COME FROM ONE VERSION OF THE ACCOUNT', async () => {
    // RED WHEN: the directory PUT reads the company in more than one read, so a change between them mixes two versions.
    chain = seated([ADA]);
    const once = 'acc_one_read';
    await keptNow.account(accountOf(once, ['ada'], 0, `co_${'e7'.repeat(32)}`));
    const reads = vi.spyOn(CompanyReadsAt.prototype, 'read');
    try {
      /* Ada's entry was signed for another company's label, so the filing is judged in full and then refused. */
      expect((await file('ada', claimOf(ADA, 1, once))).status).toBe(422);
      expect(reads).toHaveBeenCalledTimes(1);
    } finally {
      reads.mockRestore();
    }
  });

  it("THE SERVER KEEPS EVERY CLAIM ON A SEAT WITHOUT OPENING ONE: A SQUATTER FILED FIRST KEEPS NOBODY OUT, AND A MEMBER'S DEVICE BELIEVES THE TRUE HOLDER", async () => {
    /* Mal's key is the account's committee; Mal, a member, enters Ada's seat with her own wallet and filing key and Ada's opening. */
    const MAL = seatOf('mal', 7);
    chain = { seats: { committee: [MAL.committeeKey], threshold: 1, seats: [ADA.seat] }, approvals: 2, seatBar: 2 };
    const malsWallet = identityFromSecret(new Uint8Array(32).fill(7));
    const forAdasSeat = directoryEntryMade({
      company: SQUAT,
      person: 'mal',
      committeeKey: MAL.committeeKey,
      opening: ADA.opening,
      signingSecret: MAL.signing.secret,
      viewingKey: VIEWING,
      signed: signDirectoryEntry(
        malsWallet,
        LABEL,
        ADDRESS,
        new Uint8Array(32).fill(107),
        MAL.signing.publicKey,
        ADA.seat
      )
    });
    const squatted = await file('mal', { company: SQUAT, version: 1, change: { kind: 'claim', entry: forAdasSeat } });
    /* RED WHEN: the server judges an entry's wallet key - it would need the proof opened, which it never holds the key for. */
    expect(squatted.status).toBe(201);
    const adas = directoryEntryMade({
      company: SQUAT,
      person: 'ada',
      committeeKey: ADA.committeeKey,
      signed: ADA.statement,
      opening: ADA.opening,
      signingSecret: ADA.signing.secret,
      viewingKey: VIEWING
    });
    /* RED WHEN: the server refuses the true holder's claim because another claim on the seat came first. */
    expect((await file('ada', { company: SQUAT, version: 2, change: { kind: 'claim', entry: adas } })).status).toBe(
      201
    );
    /* RED WHEN: a member's device believes the squatter, or does not believe the true holder filed after it. */
    const member = asAMember(
      proofsOpenedWith(SQUAT, [VIEWING]),
      leafOfTheContract,
      ADA.seat,
      onChainOf(SQUAT),
      invitedLeafOfTheTestChain,
      proposalMadeByHere
    );
    expect(
      believedDirectory(SQUAT, await filingsOf(SQUAT), LABEL, ADDRESS, member).seats.map((x) => [x.seat, x.person])
    ).toEqual([[ADA.seat, 'ada']]);
  });

  it("EACH SEAT FILES ITS OWN ENTRY; ANOTHER'S ENTRY AND ONE FOR A SEAT NOT SEATED ARE REFUSED", async () => {
    chain = seated([ADA, BO, CY]);
    expect((await file('ada', claimOf(ADA, 1))).status).toBe(201);
    /* RED WHEN: a signed-in person files somebody else's entry. */
    expect((await file('ada', claimOf(BO, 2))).body).toMatchObject({ refused: 'not-your-entry' });
    /* RED WHEN: a filing at a version already taken is filed. */
    expect((await file('bo', claimOf(BO, 1))).status).toBe(409);
    /* RED WHEN: a signer whose wallet key is not on the committee is refused: Bo's is on none. */
    expect((await file('bo', claimOf(BO, 2))).status).toBe(201);
    /* Cy's key is on the committee, and his seat is no longer held. */
    chain = {
      seats: { committee: [ADA, BO, CY].map((x) => x.committeeKey), threshold: 3, seats: [ADA.seat, BO.seat] },
      approvals: 2,
      seatBar: 2
    };
    /* RED WHEN: a seat the account does not hold now is entered. */
    expect((await file('cy', claimOf(CY, 3))).body).toMatchObject({ refused: 'seat-not-seated' });
    /* RED WHEN: somebody who is not a member reaches the directory at all. */
    expect((await sendAs('eve')(`/api/accounts/${CO}/directory`, { method: 'GET' })).status).toBe(404);
    const served = await sendAs('bo')(`/api/accounts/${CO}/directory`, { method: 'GET' });
    expect(bodyList(served.body, 'filings').map((f) => bodyField(f, 'version'))).toEqual([1, 2]);
  });

  it("A READER THE SIGNERS GRANTED READS THE COMPANY'S DIRECTORY UNDER ITS GRANT, AND NO OTHER COMPANY'S", async () => {
    const scope = await adasScope();
    const kept = await store()
      .at(scope)
      .read((r) => r.getAccount());
    await store()
      .at(scope)
      .write((ops) =>
        ops.writeReaders({ sequence: 1, userIds: ['quill'], kinds: { quill: [] } }, partVersionsOf(kept!).readers)
      );
    const versions = async (person: string) =>
      bodyList((await sendAs(person)(`/api/accounts/${CO}/directory`, { method: 'GET' })).body, 'filings').map((f) =>
        bodyField(f, 'version')
      );
    expect(await versions('ada')).not.toEqual([]);
    /* RED WHEN: the reader's directory is read under another company's scope than the one its grant names. */
    expect(await versions('quill')).toEqual(await versions('ada'));
    expect((await sendAs('quill')(`/api/accounts/${OTHER}/directory`, { method: 'GET' })).status).toBe(404);
  });

  it("THE SERVER FILES A RETIREMENT ONLY AS ITS OWN READ OF THE CHAIN RECORDS IT; A MEMBER'S DEVICE BELIEVES IT THE SAME WAY", async () => {
    /* The carry took Bo's leaf off the account before any retirement of it is filed. */
    chain = seated([ADA], 2);
    const change = (version: number, threshold = 2) => ({
      company: CO,
      version,
      change: { kind: 'retire', seat: BO.seat, threshold } as const
    });
    /* RED WHEN: the server files a retirement its own read of the chain records no carried removal for. */
    expect((await file('ada', change(3))).body).toMatchObject({ refused: 'retirement-not-carried' });
    expect((await file('ada', carried(change(3)))).status).toBe(201);
    const member = (onChain: RetiredOnChain) =>
      asAMember(
        proofsOpenedWith(CO, [VIEWING]),
        leafOfTheContract,
        ADA.seat,
        onChain,
        invitedLeafOfTheTestChain,
        proposalMadeByHere
      );
    const now = { approvals: 2, seatBar: 2, seats: [ADA.seat], committee: [ADA.committeeKey] };
    const retiredHere = async (onChain: RetiredOnChain) =>
      believedDirectory(CO, await filingsOf(), LABEL, ADDRESS, member(onChain), now).seats.find(
        (s) => s.seat === BO.seat
      )!.retired;
    expect(await retiredHere(onChainOf(CO))).toBe(true);
    /* RED WHEN: a member's device believes a retirement its own read of the chain does not record. */
    const another = retirementDigestOf(CO, BO.seat, { threshold: 3 });
    expect(await retiredHere(() => another)).toBeNull();
  });

  it("THE SERVER FILES A RETIREMENT ITS READ OF THE CHAIN RECORDS BELOW THE SEAT BAR: ITS THRESHOLD IS THE APPROVING DEVICES' TO JUDGE", async () => {
    /* One approval is the account's threshold; the policy bar it stores makes a change of who is seated need two. */
    chain = seated([ADA], 1, 2);
    const version = (await filingsOf()).length + 1;
    /* Bo retired again, which no device believes twice: nothing a later case reads changes. */
    const retirement2 = (threshold: number) =>
      carried({
        company: CO,
        version,
        change: { kind: 'retire', seat: BO.seat, threshold }
      });
    /* RED WHEN: the server refuses a carried retirement at the account's threshold, below the seat bar, so the removal never finishes. */
    expect((await file('ada', retirement2(1))).status).toBe(201);
  });

  it('THE SERVER FILES A RETIREMENT WITH NO STATEMENT, OR WITH ONE IN ITS SHAPE FOR THE LEAVING SEAT, AND JUDGES NOT WHOSE WALLET SIGNED IT', async () => {
    /* Companies of their own, so no other case reads their directory. */
    const LEAVER = 'acc_leaver';
    const NONE_HELD = 'acc_leaver_none';
    await keptNow.account(accountOf(LEAVER, ['ada', 'bo'], 0, `co_${'e5'.repeat(32)}`));
    await keptNow.account(accountOf(NONE_HELD, ['ada', 'bo'], 0, `co_${'e4'.repeat(32)}`));
    chain = seated([ADA], 1);
    const retirement = (statement: RecordsKeyStatement | undefined, company = LEAVER): DirectoryFiling =>
      carried({
        company,
        version: 1,
        change: {
          kind: 'retire',
          seat: BO.seat,
          threshold: 1,
          ...(statement === undefined ? {} : { statement })
        }
      });
    const signedBy = (n: number, seat: string) =>
      signRecordsKey(
        identityFromSecret(new Uint8Array(32).fill(n)),
        LABEL,
        ADDRESS,
        new Uint8Array(32).fill(n + 100),
        seat
      );
    /* RED WHEN: the server refuses a retirement for a leaving seat no roster holds a statement for, so that signer can never be removed. */
    expect((await file('ada', retirement(undefined, NONE_HELD))).status).toBe(201);
    /* RED WHEN: the server files a retirement whose statement is for another seat, or not in its shape. */
    expect((await file('ada', retirement(signedBy(1, ADA.seat)))).body).toMatchObject({
      refused: 'statement-not-the-leavers'
    });
    expect((await file('ada', retirement({ ...signedBy(2, BO.seat), signature: 'zz' }))).body).toMatchObject({
      refused: 'statement-not-the-leavers'
    });
    /* The control: the server holds no wallet key, so a statement in its shape is filed whoever signed it, and each member's device judges that. */
    expect((await file('ada', retirement(signedBy(1, BO.seat)))).status).toBe(201);
  });

  it("THE SERVER KEEPS A CHANGE OF THE COMPANY'S KEY IN ITS SHAPE, SIGNED BY ONE SEAT THE CHAIN HOLDS, AT THE NEXT VERSION, AND JUDGES NO EPOCH", async () => {
    /* A company of its own, so no other case reads its directory. */
    const ROT = 'acc_rotate';
    await keptNow.account(accountOf(ROT, ['ada', 'bo', 'mal'], 0, `co_${'e6'.repeat(32)}`));
    chain = seated([ADA, BO], 1);
    const entryIn = (s: Seat) =>
      directoryEntryMade({
        company: ROT,
        person: s.person,
        committeeKey: s.committeeKey,
        signed: s.statement,
        opening: s.opening,
        signingSecret: s.signing.secret,
        viewingKey: VIEWING
      });
    expect(
      (await file('ada', { company: ROT, version: 1, change: { kind: 'claim', entry: entryIn(ADA) } })).status
    ).toBe(201);
    expect((await file('bo', { company: ROT, version: 2, change: { kind: 'claim', entry: entryIn(BO) } })).status).toBe(
      201
    );
    const key = newSymmetricKey();
    /* An epoch and a retirement no device would believe: the server judges neither. */
    const rotate = (by: Seat[], over: object = {}, signedFor = 3): DirectoryFiling => {
      const unsigned: Omit<RotateChange, 'signatures'> = {
        kind: 'rotate',
        epoch: 7,
        keyCheck: keyCheckOf(ROT, 7, key),
        after: 1,
        wraps: copiesOf(key, [ADA, BO]),
        previous: sealedPrevious(key, VIEWING),
        previousPayKey: VIEWING,
        waiting: [],
        ...over
      };
      const message = directoryChangeMessage(ROT, signedFor, unsigned);
      return {
        company: ROT,
        version: 3,
        change: {
          ...unsigned,
          // @ts-expect-error a change of key signed by any number of seats, not only its one filer, is the invalid input
          signatures: by.map((s) => ({ publicKey: s.signing.publicKey, signature: sign(message, s.signing.secret) }))
        }
      };
    };
    /* RED WHEN: the server keeps a change of key whose signature is over another version. */
    expect((await file('ada', rotate([ADA], {}, 4))).body).toMatchObject({ refused: 'not-signed' });
    /* RED WHEN: the server keeps a change of key not in its shape, or signed by more than its one filer. */
    expect((await file('ada', rotate([ADA], { keyCheck: 'zz' }))).body).toMatchObject({ refused: 'not-a-change' });
    expect((await file('ada', rotate([ADA, BO]))).body).toMatchObject({ refused: 'not-a-change' });
    /* RED WHEN: the server keeps a change of key signed by a key that holds no entry, or by a seat the chain no longer holds. */
    expect((await file('mal', rotate([seatOf('mal', 7)]))).body).toMatchObject({ refused: 'filer-not-seated' });
    chain = seated([ADA], 1);
    expect((await file('bo', rotate([BO]))).body).toMatchObject({ refused: 'filer-not-seated' });
    chain = seated([ADA, BO], 1);
    /* RED WHEN: the server has no branch for a change of key, or judges its epoch or the retirement it follows. */
    const kept = await file('bo', rotate([BO]));
    expect(kept.status).toBe(201);
    expect((await filingsOf(ROT)).map((f) => f.change.kind)).toEqual(['claim', 'claim', 'rotate']);
  });
});

describe("A COMPANY'S OWN RECORDS, FILED BY ITS SEATS", () => {
  const reader = newWrappingKeypair();
  const record = (over: Partial<SealedCompanyRecord> = {}): SealedCompanyRecord => {
    const key = newSymmetricKey();
    return {
      company: CO,
      kind: 'proposal',
      id: 'p1',
      version: 1,
      keyEpoch: 0,
      sealed: seal('{"kind":"proposal"}', key),
      wrapped: [{ signerId: reader.publicKey, wrapped: wrapKey(key, reader.publicKey) }],
      ...over
    };
  };
  const put = (person: string, rec: SealedCompanyRecord, signer: Hex) =>
    sendAs(person)(`/api/accounts/${rec.company}/records/${rec.kind}/${rec.id}/${rec.version}`, {
      method: 'PUT',
      body: JSON.stringify(toCompanyWire(signedWithItsEntry(rec, signer)))
    });

  it('A SEAT FILES A RECORD AT THE NEXT VERSION, AND THE SERVER JUDGES NO KEY EPOCH', async () => {
    expect((await put('ada', record(), ADA.signing.secret)).status).toBe(201);
    /* RED WHEN: a version that is not the next is filed. */
    /* RED WHEN: a refusal's reason is carried in a field the page's store does not read, so the person sees no reason. */
    expect((await put('ada', record({ version: 3 }), ADA.signing.secret)).body).toMatchObject({
      refused: 'not-the-next-version',
      error: expect.stringMatching(/next version of this record is 2/)
    });
    expect((await put('ada', record({ version: 1 }), ADA.signing.secret)).body).toMatchObject({
      refused: 'version-already-filed',
      error: expect.stringMatching(/already filed/)
    });
    /*
     * The server judges no change of the company's key, so its own count of the company's key epoch decides nothing.
     * RED WHEN: a record sealed under a key epoch other than the one the server holds for the company is refused.
     */
    await keptNow.account(accountOf(CO, ['ada', 'bo', 'cy'], 2));
    try {
      expect((await put('ada', record({ id: 'p7', keyEpoch: 1 }), ADA.signing.secret)).status).toBe(201);
      expect((await put('ada', record({ id: 'p7', version: 2, keyEpoch: 3 }), ADA.signing.secret)).status).toBe(201);
    } finally {
      await keptNow.account(accountOf(CO, ['ada', 'bo', 'cy']));
    }
  });

  it("REFUSES ANOTHER COMPANY'S MEMBER, A KEY SIGNED IN ANOTHER'S SESSION, AND A SIGNATURE MOVED TO ANOTHER RECORD; JUDGES NO ROLE", async () => {
    /* RED WHEN: a member of another company files into this one. */
    expect((await put('eve', record({ id: 'p2' }), ADA.signing.secret)).status).toBe(404);
    /* RED WHEN: a filing signed by one person is accepted in another's session. */
    expect((await put('bo', record({ id: 'p2' }), ADA.signing.secret)).body).toMatchObject({ refused: 'no-entry' });
    /* RED WHEN: the server judges a role: Bo is an approver now, and his run is kept; whether a run is his to file is every member's device's to say. */
    expect((await put('bo', record({ kind: 'run', id: 'r1' }), BO.signing.secret)).status).toBe(201);
    expect((await put('bo', record({ id: 'p3' }), BO.signing.secret)).status).toBe(201);
    /* RED WHEN: the signature does not cover the record's id, so it can be moved onto another. */
    const signed = signedWithItsEntry(record({ id: 'p4' }), ADA.signing.secret);
    const moved = { ...signed, id: 'p5' };
    const r = await sendAs('ada')(`/api/accounts/${CO}/records/proposal/p5/1`, {
      method: 'PUT',
      body: JSON.stringify(toCompanyWire(moved))
    });
    expect(r.body).toMatchObject({ refused: 'not-signed' });
    /* RED WHEN: the signature does not cover the company, the kind, the version or the key epoch, so it can be moved onto another of them. */
    expect(verifiedCompanyFiler(signed)).toBe(ADA.signing.publicKey);
    for (const [what, over] of [
      ['company', { company: OTHER }],
      ['kind', { kind: 'run' }],
      ['version', { version: 2 }],
      ['key epoch', { keyEpoch: 1 }]
    ] as const) {
      expect(verifiedCompanyFiler({ ...signed, ...over } as SealedCompanyRecord), what).toBeNull();
    }
  });

  it('FILES NO ROSTER, UNDER ITS OWN ID OR ANY OTHER: A ROSTER IS FILED ONLY AS A SIGNER IS ADMITTED OR GIVES THEIR VAULT KEYS', async () => {
    for (const id of [ROSTER_ID, 'others']) {
      const r = await put('ada', record({ kind: 'roster', id }), ADA.signing.secret);
      /* RED WHEN: a member files a roster through the general record route, past the checks of the roster's own routes. */
      expect([r.status, bodyField(r.body, 'refused')]).toEqual([405, 'not-this-route']);
      expect(await (await recordsUnderAda()).versions('roster', id)).toEqual([]);
    }
  });

  it('THE DEVICE BELIEVES ONLY A VERSION A SEAT IT BELIEVES FILED, CHECKED AFRESH FOR EVERY READ, AND REFUSES TAMPERED BYTES', async () => {
    let reads = 0;
    const holders = async () => {
      reads += 1;
      const c = seated([ADA, BO]);
      return {
        ...c.seats,
        approvals: c.approvals,
        vaultThresholds: [],
        policyBar: null,
        seatBar: c.seatBar,
        adoptedVaults: [],
        founding: ADA.seat,
        foundingCommittee: [ADA.committeeKey],
        account: ADDRESS
      };
    };
    const judge = directoryJudge({
      accountId: CO,
      label: LABEL,
      viewingKey: VIEWING,
      holders,
      attested: everySeatAttested,
      filings: async () => await filingsOf(),
      anchored: filedHere,
      leaves: leavesOfTheContract,
      retiredOnChain: noRetirementOnChain,
      proposalIdentity: proposalIdentityOfTheContract,
      invitedSeats: invitedSeatsOfTheTestChain
    });
    const device = new HttpCompanyRecordStore(CO, storeReachOver(viewedSend('ada'), CO), ADA.signing.secret, judge);
    expect((await device.get('proposal', 'p1'))!.version).toBe(1);
    expect((await device.versions('proposal', 'p3')).map((v) => v.version)).toEqual([1]);
    /* RED WHEN: one read's view of who holds the company is kept for the next. */
    expect(reads).toBe(2);
    /* A store that hands back a version filed by nobody the directory names is not believed. */
    await (await recordsUnderAda()).put(signedWithItsEntry(record({ id: 'p9' }), newSigningKeypair().secret));
    /* RED WHEN: a record a seat did not sign is believed because the server served it. */
    await expect(device.get('proposal', 'p9')).rejects.toBeInstanceOf(FilingNotBelieved);
    /* RED WHEN: a version is believed from a seat whose own wallet has not attested the records key its entry names. */
    const boUnattested: FreshJudge = directoryJudge({
      accountId: CO,
      label: LABEL,
      viewingKey: VIEWING,
      holders,
      attested: async () => (await everySeatAttested()).filter((x) => x.statement.seat !== BO.seat),
      filings: async () => await filingsOf(),
      anchored: filedHere,
      leaves: leavesOfTheContract,
      retiredOnChain: noRetirementOnChain,
      proposalIdentity: proposalIdentityOfTheContract,
      invitedSeats: invitedSeatsOfTheTestChain
    });
    await expect(
      new HttpCompanyRecordStore(CO, storeReachOver(viewedSend('ada'), CO), ADA.signing.secret, boUnattested).get(
        'proposal',
        'p3'
      )
    ).rejects.toBeInstanceOf(FilingNotBelieved);
    expect(
      (await new HttpCompanyRecordStore(CO, storeReachOver(viewedSend('ada'), CO), ADA.signing.secret, judge).get(
        'proposal',
        'p3'
      ))!.version
    ).toBe(1);
    /* RED WHEN: a check made without a fresh answer from the wallet believes anything. */
    const noAnswer: FreshJudge = directoryJudge({
      accountId: CO,
      label: LABEL,
      viewingKey: VIEWING,
      holders: async () => {
        throw new Error('the wallet did not answer');
      },
      attested: everySeatAttested,
      filings: async () => await filingsOf(),
      anchored: filedHere,
      leaves: leavesOfTheContract,
      retiredOnChain: noRetirementOnChain,
      proposalIdentity: proposalIdentityOfTheContract,
      invitedSeats: invitedSeatsOfTheTestChain
    });
    await expect(
      new HttpCompanyRecordStore(CO, storeReachOver(viewedSend('ada'), CO), ADA.signing.secret, noAnswer).get(
        'proposal',
        'p1'
      )
    ).rejects.toThrow(/could not be checked/);
    /* RED WHEN: bytes changed after filing are believed. */
    const tampered: WireSend = async () => {
      const w = toCompanyWire((await (await recordsUnderAda()).get('proposal', 'p1'))!);
      return {
        status: 200,
        body: { kind: 'proposal', id: 'p1', filed: { ...w, body: w.body.replace('"version":1', '"version":1 ') } }
      };
    };
    await expect(
      new HttpCompanyRecordStore(
        CO,
        storeReachOver(readRoutesOverSend(tampered, { directory: 'empty', newest: 'none-entered' }), CO),
        ADA.signing.secret,
        judge
      ).get('proposal', 'p1')
    ).rejects.toThrow(/digest/);
  });

  it('EACH READ ASKS ITS JUDGE FOR THE ONE RECORD IT READS, SO THAT RECORD IS WHAT IS PROVEN AGAINST THE ANCHOR', async () => {
    const holders = async () => {
      const c = seated([ADA, BO]);
      return {
        ...c.seats,
        approvals: c.approvals,
        vaultThresholds: [],
        policyBar: null,
        seatBar: c.seatBar,
        adoptedVaults: [],
        founding: ADA.seat,
        foundingCommittee: [ADA.committeeKey],
        account: ADDRESS
      };
    };
    const judge = directoryJudge({
      accountId: CO,
      label: LABEL,
      viewingKey: VIEWING,
      holders,
      attested: everySeatAttested,
      filings: async () => await filingsOf(),
      anchored: filedHere,
      leaves: leavesOfTheContract,
      retiredOnChain: noRetirementOnChain,
      proposalIdentity: proposalIdentityOfTheContract,
      invitedSeats: invitedSeatsOfTheTestChain
    });
    const asked: unknown[] = [];
    const asking: FreshJudge = async (a) => {
      asked.push(a);
      return judge(a);
    };
    const device = new HttpCompanyRecordStore(CO, storeReachOver(viewedSend('ada'), CO), ADA.signing.secret, asking);
    await device.get('proposal', 'p1');
    await device.versions('proposal', 'p3');
    /* RED WHEN: a read asks for nothing, or for another record than the one it reads - what it judges was never proven for it. */
    expect(asked).toEqual([
      { records: [{ store: 'company', kind: 'proposal', id: 'p1' }] },
      { records: [{ store: 'company', kind: 'proposal', id: 'p3' }] }
    ]);
  });
});

describe('THE SERVER BELIEVES THE DIRECTORY A DEVICE BELIEVES, AGAINST THE CHAIN NOW', () => {
  const reader = newWrappingKeypair();
  const record = (id: string, kind: SealedCompanyRecord['kind'] = 'proposal'): SealedCompanyRecord => {
    const key = newSymmetricKey();
    return {
      company: CO,
      kind,
      id,
      version: 1,
      keyEpoch: 0,
      sealed: seal(`{"kind":"${kind}"}`, key),
      wrapped: [{ signerId: reader.publicKey, wrapped: wrapKey(key, reader.publicKey) }]
    };
  };
  const put = (person: string, rec: SealedCompanyRecord, signer: Hex) =>
    sendAs(person)(`/api/accounts/${rec.company}/records/${rec.kind}/${rec.id}/${rec.version}`, {
      method: 'PUT',
      body: JSON.stringify(toCompanyWire(signedWithItsEntry(rec, signer)))
    });
  /** What a device whose wallet reads the chain as the server does now says of a version `seat` filed. */
  const deviceSays = async (seat: Seat, rec: SealedCompanyRecord): Promise<string | null> => {
    const c = chain!;
    const signed = signedWithItsEntry(rec, seat.signing.secret);
    const judge = await directoryJudge({
      accountId: CO,
      label: LABEL,
      viewingKey: VIEWING,
      attested: everySeatAttested,
      filings: async () => await filingsOf(),
      holders: async () => ({
        ...c.seats,
        approvals: c.approvals,
        vaultThresholds: [],
        policyBar: null,
        seatBar: c.seatBar,
        adoptedVaults: [],
        founding: ADA.seat,
        foundingCommittee: [ADA.committeeKey],
        account: ADDRESS
      }),
      /* The version as the seat filed it, entered by that seat: what is asked is only who may file it. */
      anchored: async (directory) => heldFiledBy(CO, [signed], [seat.signing.secret], undefined, directory),
      leaves: leavesOfTheContract,
      retiredOnChain: noRetirementOnChain,
      proposalIdentity: proposalIdentityOfTheContract,
      invitedSeats: invitedSeatsOfTheTestChain
    })();
    return judge(seat.signing.publicKey, rec.kind, companyRecordKey(rec.kind, rec.id), companyRecordEntry(signed));
  };
  const before = () => chain;
  let kept: ChainHolders | null = null;
  beforeAll(() => {
    kept = before();
  });
  afterAll(() => {
    chain = kept;
  });

  /* RED WHEN: the server does not ask the chain whether the filing seat is held now, so it keeps what no device believes. */
  it('a seat the chain no longer holds files nothing - and no device believes it; a seated signer whose key is on no committee files', async () => {
    const both = [ADA.seat, BO.seat];
    const p = record('t1');
    chain = {
      seats: { committee: [ADA.committeeKey, BO.committeeKey], threshold: 2, seats: [ADA.seat] },
      approvals: 2,
      seatBar: 2
    };
    expect((await put('bo', p, BO.signing.secret)).body).toMatchObject({ refused: 'seat-not-seated' });
    expect(await deviceSays(BO, p)).toBe(FILING_REFUSAL['seat-not-seated']);
    expect(await (await recordsUnderAda()).get('proposal', 't1')).toBeNull();
    /* Bo's seat held, his key on no committee. RED WHEN: a signer whose wallet key is not on the committee is refused, by the server or a device. */
    chain = { seats: { committee: [ADA.committeeKey], threshold: 1, seats: both }, approvals: 2, seatBar: 2 };
    expect(await deviceSays(BO, p)).toBeNull();
    expect((await put('bo', p, BO.signing.secret)).status).toBe(201);
  });

  /** A device reading the chain as the server does now, holding `signed` as entered by `seat`, and a service that keeps nothing of it. */
  const readingWith = (signed: SealedCompanyRecord, seat: Seat) => {
    const c = chain!;
    const judge = directoryJudge({
      accountId: CO,
      label: LABEL,
      viewingKey: VIEWING,
      attested: everySeatAttested,
      filings: async () => await filingsOf(),
      holders: async () => ({
        ...c.seats,
        approvals: c.approvals,
        vaultThresholds: [],
        policyBar: null,
        seatBar: c.seatBar,
        adoptedVaults: [],
        founding: ADA.seat,
        foundingCommittee: [ADA.committeeKey],
        account: ADDRESS
      }),
      anchored: async (directory) => heldFiledBy(CO, [signed], [seat.signing.secret], undefined, directory),
      leaves: leavesOfTheContract,
      retiredOnChain: noRetirementOnChain,
      proposalIdentity: proposalIdentityOfTheContract,
      invitedSeats: invitedSeatsOfTheTestChain
    });
    return new HttpCompanyRecordStore(CO, storeReachOver(viewedSend('ada'), CO), ADA.signing.secret, judge);
  };

  it('A RUN THE SERVICE KEEPS NOTHING OF IS WITHHELD ONLY WHEN A SEAT THAT MAY FILE A RUN ENTERED IT', async () => {
    chain = {
      seats: { committee: [ADA.committeeKey, BO.committeeKey], threshold: 2, seats: [ADA.seat, BO.seat] },
      approvals: 2,
      seatBar: 2
    };
    /* Bo is an approver at two approvals: he files proposals and no run. */
    expect(
      (await directoryOf(store(), chainRead, await adasScope())).dir.seats.find((x) => x.seat === BO.seat)!.role
    ).toBeNull();
    const byBo = signedWithItsEntry(record('t5', 'run'), BO.signing.secret);
    /* RED WHEN: the entry of a seat whose role may not file a run counts as the company naming one - the read judged by a directory where every filer is an admin. */
    await expect(readingWith(byBo, BO).get('run', 't5')).resolves.toBeNull();
    const byAda = signedWithItsEntry(record('t6', 'run'), ADA.signing.secret);
    /* RED WHEN: a run Ada's seat entered and the service does not give is read as absent. */
    await expect(readingWith(byAda, ADA).get('run', 't6')).rejects.toBeInstanceOf(RecordWithheld);
  });

  /* RED WHEN: a record is filed, or a seat believed, when the chain could not be read or shows no account. */
  it('a chain that cannot be read decides nothing, and an account the chain does not show has no seat', async () => {
    chainDown = true;
    try {
      await expect(directoryOf(store(), chainRead, await adasScope())).rejects.toThrow(/indexer down/);
      const down = await put('ada', record('t4'), ADA.signing.secret);
      expect([down.status, bodyField(down.body, 'error')]).toEqual([
        503,
        expect.stringMatching(/could not be decided.*indexer down/)
      ]);
    } finally {
      chainDown = false;
    }
    chain = null;
    const none = await directoryOf(store(), chainRead, await adasScope());
    expect([none.dir.seats, none.chain]).toEqual([[], null]);
    expect((await put('ada', record('t4'), ADA.signing.secret)).body).toMatchObject({ refused: 'no-entry' });
    expect(await (await recordsUnderAda()).get('proposal', 't4')).toBeNull();
  });
});

describe("A SIGNER'S DIRECTORY ENTRY IS KEPT ON THEIR DEVICE UNTIL THE DIRECTORY TAKES IT, AND FILED THEN WITH NO PRESS", () => {
  /** Cy's device, speaking to the route as the page's `api` does: an answer that is not a success is thrown. */
  const cysApi = async (path: string, init?: RequestInit) => {
    const r = await sendAs('cy')(path, {
      method: aServiceMethodOf(init),
      ...(init?.body === undefined ? {} : { body: String(init.body) })
    });
    if (r.status >= 300) throw new Error(String(bodyField(r.body, 'error') ?? r.status));
    return r.body;
  };
  /** Cy's device's view of the company: the directory is this server's, the newest versions entered are not kept here. */
  const cysView = () => viewOver(readRoutesOver(cysApi, { directory: true, newest: 'none-entered' }), CO);
  let kept: OwedDirectoryEntry | null = null;
  const owed = {
    read: () => kept,
    settle: async () => {
      kept = null;
    }
  };
  /** Cy's filing key and the company's viewing key, as his device holds them once he is admitted. */
  const cysKeys = async () => ({ signingSecret: CY.signing.secret, viewingKey: VIEWING });
  /** The seat the company's account was deployed with, as Cy's wallet reads it: Ada's. */
  const adaFounded = async () => ADA.seat;
  let before: ChainHolders | null = null;
  beforeAll(() => {
    before = chain;
  });
  afterAll(() => {
    chain = before;
  });

  /* RED WHEN: an entry the directory refuses is let go, so it is never filed; or one it takes is kept and filed again; or filing it needs a press. */
  it('a refusal leaves it owed; once the chain holds the seat it is filed and let go', async () => {
    /* The invitation Cy accepted, kept on his device with his entry. */
    const CYS_INVITATION = openSeatProof(CO, CY.entry.proof, VIEWING)!.invited!;
    /* An entry kept with no opening of its seat is never filed: nothing would prove its key. */
    kept = { person: 'cy', company: LABEL, signed: { committeeKey: CY.committeeKey, entry: CY.statement } };
    expect(await fileTheOwedDirectoryEntry(CO, owed, cysKeys, adaFounded, cysView())).toMatchObject({
      notYet: expect.stringMatching(/holds no opening of its seat/)
    });
    kept = {
      person: 'cy',
      company: LABEL,
      signed: { committeeKey: CY.committeeKey, entry: CY.statement },
      opening: CY.opening,
      invited: CYS_INVITATION
    };
    /* RED WHEN: an entry is filed before this device can seal it for the company's members - an invitee not admitted yet - or let go then. */
    expect(await fileTheOwedDirectoryEntry(CO, owed, async () => null, adaFounded, cysView())).toMatchObject({
      notYet: expect.stringMatching(/cannot open the company's key yet/)
    });
    expect(kept).not.toBeNull();
    const filings = (await filingsOf()).length;
    /* Cy's seat is not held yet. */
    chain = {
      seats: { committee: [ADA.committeeKey], threshold: 1, seats: [ADA.seat, BO.seat] },
      approvals: 2,
      seatBar: 2
    };
    const notYet: OwedEntryFiled = await fileTheOwedDirectoryEntry(CO, owed, cysKeys, adaFounded, cysView());
    expect(notYet).toMatchObject({ notYet: expect.stringMatching(/not one the company's account holds now/) });
    expect(kept).not.toBeNull();
    expect((await filingsOf()).length).toBe(filings);
    /* Cy's seat held, his wallet on no committee: the entry is filed with the opening that proves his key. */
    chain = {
      seats: { committee: [ADA.committeeKey], threshold: 1, seats: [ADA.seat, BO.seat, CY.seat] },
      approvals: 2,
      seatBar: 2
    };
    expect(await fileTheOwedDirectoryEntry(CO, owed, cysKeys, adaFounded, cysView())).toBe('filed');
    expect(kept).toBeNull();
    expect(
      (await directoryOf(store(), chainRead, await adasScope())).dir.seats.find((x) => x.seat === CY.seat)?.person
    ).toBe('cy');
    expect(await fileTheOwedDirectoryEntry(CO, owed, cysKeys, adaFounded, cysView())).toBe('nothing-owed');
    /* RED WHEN: an entry already in the directory is filed a second time rather than let go. */
    kept = {
      person: 'cy',
      company: LABEL,
      signed: { committeeKey: CY.committeeKey, entry: CY.statement },
      opening: CY.opening,
      invited: CYS_INVITATION
    };
    expect(await fileTheOwedDirectoryEntry(CO, owed, cysKeys, adaFounded, cysView())).toBe('already-there');
    expect(kept).toBeNull();
    expect((await filingsOf()).length).toBe(filings + 1);
  });
});
