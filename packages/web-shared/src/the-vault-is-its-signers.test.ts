import { identityFromSecret } from 'midnight-identity';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import {
  type AccountHoldersRead,
  type RecordsKeyStatement,
  seatBarOf,
  signDirectoryEntry,
  signRecordsKey
} from 'midnight-identity/profile/records-key';
import { type Hex, newSigningKeypair, newWrappingKeypair } from 'vaults-core/core/crypto.js';
import { invitationIdOf, newInvitationToken } from 'vaults-core/core/invitation.js';
import type { SeatOpening } from 'vaults-core/core/seat-opening.js';
import {
  openNonceSecrets,
  startNonceSecret,
  startNonceSecretAgain
} from 'vaults-core/midnight/company-nonce-secret.js';
import type { ManifestEntry } from 'vaults-core/midnight/record-manifest.js';
import { assertWireRecord, toWire, type WireRecord } from 'vaults-core/midnight/sealed-record-wire.js';
import { directoryEntryMade, type DirectoryFiling } from 'vaults-core/midnight/seat-directory.js';
import { attemptsFromJournalVersions, PaymentJournalInStore } from 'vaults-core/midnight/vault-journal.js';
import type { Note } from 'vaults-core/midnight/vault-notes.js';
import {
  MemorySealedPoolStore,
  SealedNotePool,
  type SealedPool,
  sealPool,
  VaultRecordPassedOverAbove
} from 'vaults-core/midnight/vault-pool.js';
import { type ASeat, aSeat, readerOf } from 'vaults-core/testing/a-seat-that-opens-its-own-copy.js';
import { accountAddressFrom, companyLabelFrom } from 'vaults-core/testing/branded-ids.js';
import { describe, expect, it } from 'vitest';

import { fileTheChainsSecretAsTheNewest, fileThePoolTheChainHolds } from './deposit-on-device.js';
import { deviceVaultHoldings } from './device-vault-holdings.js';
import { HttpSealedPoolStore } from './http-sealed-pool-store.js';
import type { InvitationSend as WireSend } from './invitation-refusals.js';
import { FilingNotBelieved } from './sealed-store-refusals.js';
import { leavesOfTheContract, seatOpenedFor } from './testing/directory-seats.js';
import { retirementsOnChain } from './testing/directory-seats.js';
import {
  invitedAsRaised,
  invitedSeatsOfTheTestChain,
  proposalIdentityOfTheContract
} from './testing/invitation-approved.js';
import { aCompanysRecords } from './testing/record-tree-double.js';
import { readRoutesOverSend } from './testing/service-routes-in-memory.js';
import { manifestInto, storeReachOver } from './testing/writes-over-a-send.js';
import { type VaultAsTheWalletRead } from './vault-doors.js';
import { directoryJudge } from './vault-page-doors.js';
import { theVaultAsItsSignersHoldIt } from './vault-read-here.js';
import { VaultNotTheCompanys } from './vault-start-stops.js';

/* A vault is one its company's signers hold as the chain shows it; a device builds from its records what the chain names. */
const VAULT = 'ab'.repeat(32) as Hex;
const CO = 'acc_signers';
const LABEL = companyLabelFrom(`co_${'c1'.repeat(32)}`);
/** The company's account, as each signer's wallet reads it and signs for it. */
const ACCOUNT = accountAddressFrom('ac'.repeat(32));
/** The company's viewing key, which a member's device holds and opens every entry's proof with. */
const VIEWING = '5e'.repeat(32) as Hex;

describe("THE VAULT IS ONE ITS COMPANY'S ACCOUNT ADOPTED, AS THE SIGNER'S OWN WALLET READS THE CHAIN", () => {
  const holders = {
    committee: [{ tag: 'schnorr', value: '11'.repeat(32) }],
    threshold: 2,
    seats: ['4a'.repeat(32)],
    approvals: 1,
    vaultThresholds: [],
    policyBar: null,
    seatBar: seatBarOf(1, null),
    adoptedVaults: [VAULT as string],
    founding: '4a'.repeat(32),
    foundingCommittee: [{ tag: 'schnorr', value: '11'.repeat(32) }]
  };
  const read: VaultAsTheWalletRead = { holders };
  const doors = (over: { read?: () => Promise<VaultAsTheWalletRead> } = {}) => ({
    onChain: over.read ?? (async () => read)
  });

  it("a vault the account adopted is the company's, and the step goes on with who holds the account as the wallet read it", async () => {
    expect(await theVaultAsItsSignersHoldIt(doors(), VAULT)).toEqual(holders);
  });

  it("REFUSES A VAULT THE ACCOUNT HAS NOT ADOPTED, WHATEVER THE SERVICE'S ROWS SAY, AND NO READ AT ALL", async () => {
    const unadopted = doors({ read: async () => ({ holders: { ...holders, adoptedVaults: [] } }) });
    /* RED WHEN: a deposit or a payment is made into a vault the account itself never adopted. */
    await expect(theVaultAsItsSignersHoldIt(unadopted, VAULT)).rejects.toThrow(
      /not one your company's account has adopted/
    );
    await expect(theVaultAsItsSignersHoldIt(unadopted, VAULT)).rejects.toBeInstanceOf(VaultNotTheCompanys);
    /* RED WHEN: a step goes on with no read of the chain by the person's own wallet. */
    await expect(
      theVaultAsItsSignersHoldIt(
        doors({
          read: async () => {
            throw new Error('the wallet did not answer');
          }
        }),
        VAULT
      )
    ).rejects.toThrow(/your wallet could not say who holds this vault's company/);
  });
});

/* ------------------------------------------------------------------ the records, believed and filed again */

interface Signer {
  person: string;
  seat: string;
  signing: { secret: Hex; publicKey: Hex };
  committeeKey: { tag: string; value: string };
  companyKey: Uint8Array;
  opening: SeatOpening;
  /** The seat's sealing key, and the opener of its own copies only its wallet holds. */
  own: ASeat;
}
const signerOf = (person: string, n: number): Signer => {
  const identity = identityFromSecret(new Uint8Array(32).fill(n));
  const companyKey = new Uint8Array(32).fill(n + 100);
  const committeeKey = committeeKeyFor(identity, LABEL) as { tag: string; value: string };
  /* The seat as a seating device makes it: its leaf commits to this wallet key, and its opening shows that. */
  const { seat, opening } = seatOpenedFor(committeeKey, n);
  return { person, seat, signing: newSigningKeypair(), committeeKey, companyKey, opening, own: aSeat(n, seat) };
};
const ADA = signerOf('ada', 1);
const BO = signerOf('bo', 2);
const filings: DirectoryFiling[] = [ADA, BO].map((s, i) => {
  const identity = identityFromSecret(new Uint8Array(32).fill(i + 1));
  return {
    company: CO,
    version: i + 1,
    change: {
      kind: 'claim',
      entry: directoryEntryMade({
        company: CO,
        person: s.person,
        committeeKey: s.committeeKey,
        opening: s.opening,
        signingSecret: s.signing.secret,
        viewingKey: VIEWING,
        signed: signDirectoryEntry(identity, LABEL, ACCOUNT, s.companyKey, s.signing.publicKey, s.seat),
        /* Ada's is the founding seat; Bo's entry carries the invitation her seat signed for him. */
        ...(s === ADA
          ? {}
          : {
              invited: invitedAsRaised(
                {
                  company: CO,
                  invitation: invitationIdOf(newInvitationToken()),
                  person: s.person,
                  name: s.person,
                  role: 'admin',
                  leaf: s.seat as Hex
                },
                ADA.signing.secret
              )
            })
      })
    }
  };
});
const seatsNow = (...seated: Signer[]): AccountHoldersRead => ({
  committee: [ADA, BO].map((s) => s.committeeKey),
  threshold: 2,
  seats: seated.map((s) => s.seat),
  approvals: 1,
  vaultThresholds: [],
  policyBar: null,
  seatBar: 1,
  adoptedVaults: [],
  founding: ADA.seat,
  foundingCommittee: [ADA.committeeKey],
  account: ACCOUNT
});
/** The company's records beside each set of stores: every version filed entered by its filer. */
const booksOf = new WeakMap<Map<WireRecord, MemorySealedPoolStore>, ReturnType<typeof aCompanysRecords>>();
const bookOf = (kept: Map<WireRecord, MemorySealedPoolStore>) =>
  booksOf.get(kept) ?? booksOf.set(kept, aCompanysRecords(CO)).get(kept)!;
/** The records route, in memory, as the page's store reaches it: what `who` files is entered with it. */
const routeOver =
  (kept: Map<WireRecord, MemorySealedPoolStore>, who: Signer): WireSend =>
  async (path, init) => {
    const m = path.match(/\/api\/accounts\/[^/]+\/vaults\/([0-9a-f]{64})\/records\/([a-z-]+)(?:\/(versions|\d+))?$/u);
    if (m === null) return { status: 404, body: {} };
    const [vault, record, tail] = [m[1]!, assertWireRecord(m[2]), m[3]];
    const store = kept.get(record) ?? kept.set(record, new MemorySealedPoolStore()).get(record)!;
    if (init.method === 'PUT') {
      const w = JSON.parse(init.body!);
      await store.put(vault, JSON.parse(w.body));
      await bookOf(kept)
        .enteredBy(who.signing.secret)
        .enter(w.entries.map(({ filedBy: _signed, ...body }: ManifestEntry) => body));
      return { status: 201, body: { filed: true, record, version: w.version, digest: w.digest } };
    }
    if (tail === 'versions')
      return {
        status: 200,
        body: { record, versions: (await store.versions(vault)).map((v) => toWire(record, v.sealed)) }
      };
    const r = await store.get(vault);
    return { status: 200, body: { record, filed: r && toWire(record, r) } };
  };
type Attested = { committeeKey: { tag: string; value: string }; statement: RecordsKeyStatement };
/** A seat's own records-key statement, signed by its wallet for the key its directory entry names, as the roster carries it. */
const attestedBy = (s: Signer, n: number): Attested => ({
  committeeKey: s.committeeKey,
  statement: signRecordsKey(identityFromSecret(new Uint8Array(32).fill(n)), LABEL, ACCOUNT, s.companyKey, s.seat)
});
const everySeatAttested: Attested[] = [attestedBy(ADA, 1), attestedBy(BO, 2)];
/** The company's records founded with Ada's and Bo's entries anchored, so a filing anchored later is judged by them. */
const foundedBookOf = (kept: Map<WireRecord, MemorySealedPoolStore>) =>
  booksOf
    .set(
      kept,
      aCompanysRecords(CO, {
        seat: ADA.seat,
        signingSecret: ADA.signing.secret,
        records: [],
        directory: filings,
        account: { approvals: 1, seatBar: 1, seats: [ADA.seat, BO.seat] }
      })
    )
    .get(kept)!;
const deviceOf = (
  who: Signer,
  kept: Map<WireRecord, MemorySealedPoolStore>,
  seated: () => AccountHoldersRead,
  reads: { n: number },
  attested: Attested[] = everySeatAttested,
  served: readonly DirectoryFiling[] = filings
) => {
  /* One view of the company for the whole device, as a step holds it: every store it opens reads and writes through it. */
  const reach = storeReachOver(
    readRoutesOverSend(routeOver(kept, who), { directory: 'empty' }),
    CO,
    manifestInto(bookOf(kept).enteredBy(who.signing.secret))
  );
  return (record: WireRecord) =>
    new HttpSealedPoolStore(
      record,
      reach,
      who.signing.secret,
      directoryJudge({
        accountId: CO,
        label: LABEL,
        viewingKey: VIEWING,
        filings: async () => served,
        attested: async () => attested,
        anchored: bookOf(kept).anchored,
        leaves: leavesOfTheContract,
        /* The chain carried the removal of every seat a retirement served here names. */
        retiredOnChain: retirementsOnChain(
          CO,
          served.flatMap((f) => (f.change.kind === 'retire' ? [f.change] : []))
        ),
        proposalIdentity: proposalIdentityOfTheContract,
        invitedSeats: invitedSeatsOfTheTestChain,
        holders: async () => {
          reads.n += 1;
          return seated();
        }
      })
    );
};
const recordsReader = (s: Signer) => readerOf(s.own);
const newestSecret = (rec: SealedPool, s: Signer) => {
  const o = openNonceSecrets(rec, VAULT, s.own);
  return o.secrets[o.secrets.length - 1]!;
};

describe('AN ENTRY FOR A SEAT NO LONGER SEATED IS REFUSED, ON THE BALANCE READ AND ON A PAYMENT, WITH A FRESH READ EACH TIME', () => {
  it('a pool filed by a seat seated now is read; the same pool, once that seat has left, is refused', async () => {
    const kept = new Map<WireRecord, MemorySealedPoolStore>();
    const wrapping = newWrappingKeypair();
    const signers = async () => [{ id: 'ada', wrappingPublicKey: wrapping.publicKey }];
    let seated = seatsNow(ADA, BO);
    const reads = { n: 0 };
    await new SealedNotePool(
      deviceOf(BO, kept, () => seated, reads)('pool'),
      { signerId: 'ada', wrappingSecret: wrapping.secret },
      signers
    ).create(VAULT, { notes: [] });
    const balance = new SealedNotePool(
      deviceOf(ADA, kept, () => seated, reads)('pool'),
      { signerId: 'ada', wrappingSecret: wrapping.secret },
      signers
    );
    expect((await balance.load(VAULT)).notes).toEqual([]);
    seated = seatsNow(ADA);
    /* RED WHEN: the balance read believes a pool filed by a seat the account no longer holds. */
    await expect(balance.load(VAULT)).rejects.toThrow(/no longer holds, and no retirement names it/);
    /* RED WHEN: a payment's read of the vault's secret believes a version filed by a seat that has left. */
    const secrets = new Map<WireRecord, MemorySealedPoolStore>([['nonce-secret', new MemorySealedPoolStore()]]);
    await deviceOf(
      BO,
      secrets,
      () => seatsNow(ADA, BO),
      reads
    )('nonce-secret').put(VAULT, startNonceSecret(VAULT, [recordsReader(ADA)]));
    await expect(deviceOf(ADA, secrets, () => seated, reads)('nonce-secret').get(VAULT)).rejects.toBeInstanceOf(
      FilingNotBelieved
    );
    /* RED WHEN: who holds the company is read once and kept, rather than asked for every read. */
    expect(reads.n).toBeGreaterThanOrEqual(3);
  });
});

describe('A SEAT WHOSE DIRECTORY ENTRY NAMES ANOTHER KEY THAN ITS WALLET ATTESTED IS NOT BELIEVED', () => {
  it('a pool filed by a seat whose own wallet attested another records key is refused on the read', async () => {
    const kept = new Map<WireRecord, MemorySealedPoolStore>();
    const wrapping = newWrappingKeypair();
    const signers = async () => [{ id: 'ada', wrappingPublicKey: wrapping.publicKey }];
    await new SealedNotePool(
      deviceOf(BO, kept, () => seatsNow(ADA, BO), { n: 0 })('pool'),
      { signerId: 'ada', wrappingSecret: wrapping.secret },
      signers
    ).create(VAULT, { notes: [] });
    /* Bo's wallet attested, in the roster this device opened, a records key that is not the one his directory entry names. */
    const bosIdentity = identityFromSecret(new Uint8Array(32).fill(2));
    const otherKey = signRecordsKey(bosIdentity, LABEL, ACCOUNT, new Uint8Array(32).fill(0x77), BO.seat);
    const attested = [attestedBy(ADA, 1), { committeeKey: BO.committeeKey, statement: otherKey }];
    const read = new SealedNotePool(
      deviceOf(ADA, kept, () => seatsNow(ADA, BO), { n: 0 }, attested)('pool'),
      { signerId: 'ada', wrappingSecret: wrapping.secret },
      signers
    );
    /* RED WHEN: a device believes a seat whose entry names another wrapping key than the records key its own wallet attested. */
    await expect(read.load(VAULT)).rejects.toThrow(/has not attested the records key its directory entry names/);
    /* The control: the same pool, with the statement that names the entry's own key, is read. */
    const same = [
      attestedBy(ADA, 1),
      { committeeKey: BO.committeeKey, statement: signRecordsKey(bosIdentity, LABEL, ACCOUNT, BO.companyKey, BO.seat) }
    ];
    expect(
      (
        await new SealedNotePool(
          deviceOf(ADA, kept, () => seatsNow(ADA, BO), { n: 0 }, same)('pool'),
          { signerId: 'ada', wrappingSecret: wrapping.secret },
          signers
        ).load(VAULT)
      ).notes
    ).toEqual([]);
  });

  it('A SEAT THE ROSTER CARRIES NO STATEMENT FOR, OR ONLY ONE UNDER ANOTHER KEY THAN SIGNED ITS ENTRY, IS REFUSED, NEVER SKIPPED', async () => {
    const kept = new Map<WireRecord, MemorySealedPoolStore>();
    const wrapping = newWrappingKeypair();
    const signers = async () => [{ id: 'ada', wrappingPublicKey: wrapping.publicKey }];
    await new SealedNotePool(
      deviceOf(BO, kept, () => seatsNow(ADA, BO), { n: 0 })('pool'),
      { signerId: 'ada', wrappingSecret: wrapping.secret },
      signers
    ).create(VAULT, { notes: [] });
    const readWith = (attested: Attested[]) =>
      new SealedNotePool(
        deviceOf(ADA, kept, () => seatsNow(ADA, BO), { n: 0 }, attested)('pool'),
        { signerId: 'ada', wrappingSecret: wrapping.secret },
        signers
      ).load(VAULT);
    /* RED WHEN: a seat with no records-key statement is believed: the service left Bo's out of the roster. */
    await expect(readWith([attestedBy(ADA, 1)])).rejects.toThrow(
      /has not attested the records key its directory entry names/
    );
    /* RED WHEN: a statement under a key the service derives, not the one that signed Bo's entry, is taken as Bo's. */
    const derived = identityFromSecret(new Uint8Array(32).fill(0x55));
    const notBos = {
      committeeKey: committeeKeyFor(derived, LABEL) as { tag: string; value: string },
      statement: signRecordsKey(derived, LABEL, ACCOUNT, BO.companyKey, BO.seat)
    };
    await expect(readWith([attestedBy(ADA, 1), notBos])).rejects.toThrow(
      /has not attested the records key its directory entry names/
    );
    /* The control: with every seat's own statement, the same pool is read. */
    expect((await readWith(everySeatAttested)).notes).toEqual([]);
  });
});

describe("A RETIREMENT IS BELIEVED ON THE CHAIN'S MARK, WHATEVER THE ACCOUNT'S THRESHOLD NOW", () => {
  it("a leaver's pool filed after their removal was raised is passed over for the one they anchored, though the retirement names one approval where the account needs two", async () => {
    const retire: DirectoryFiling = {
      company: CO,
      version: 3,
      change: {
        kind: 'retire',
        seat: BO.seat,
        statement: attestedBy(BO, 2).statement,
        threshold: 1
      }
    };
    const kept = new Map<WireRecord, MemorySealedPoolStore>();
    const book = foundedBookOf(kept);
    const wrapping = newWrappingKeypair();
    const signers = async () => [{ id: 'ada', wrappingPublicKey: wrapping.publicKey }];
    const bosRecords = deviceOf(BO, kept, () => seatsNow(ADA, BO), { n: 0 });
    await new SealedNotePool(bosRecords('pool'), { signerId: 'ada', wrappingSecret: wrapping.secret }, signers).create(
      VAULT,
      { notes: [] }
    );
    book.anchorTheFiled(BO.signing.secret);
    book.removalRaisedNow(BO.seat, 1);
    await bosRecords('pool').put(VAULT, sealPool(VAULT, { notes: [] }, await signers(), 2, 'pool'));
    const leftAtTwo = (): AccountHoldersRead => ({ ...seatsNow(ADA), approvals: 2, seatBar: 2 });
    const read = new SealedNotePool(
      deviceOf(ADA, kept, leftAtTwo, { n: 0 }, everySeatAttested, [...filings, retire])('pool'),
      { signerId: 'ada', wrappingSecret: wrapping.secret },
      signers
    );
    /* RED WHEN: a retirement the chain marked is refused for a threshold below the one the account needs now. */
    expect((await read.load(VAULT)).readAt.version).toBe(1);
  });
});

describe("THE CHAIN WINS: THE RECORDS' NEWEST SECRET IS MADE THE ONE THE VAULT'S COMMITMENT NAMES", () => {
  const me = (s: Signer) => ({
    signerId: s.seat,
    wrappingSecret: newWrappingKeypair().secret,
    companyKey: s.companyKey,
    ownCopy: s.own.open
  });

  it("A LEAVER'S VERSION THE CHAIN VOUCHES FOR IS FILED AGAIN BY A SEATED DEVICE, AND THEN READ", async () => {
    const kept = new Map<WireRecord, MemorySealedPoolStore>();
    /* Bo filed the vault's secret, wrapped to both, and has since left. */
    await deviceOf(BO, kept, () => seatsNow(ADA, BO), { n: 0 })('nonce-secret').put(
      VAULT,
      startNonceSecret(VAULT, [recordsReader(ADA), recordsReader(BO)])
    );
    const theChains = newestSecret((await kept.get('nonce-secret')!.get(VAULT))!, ADA);
    const adas = deviceOf(ADA, kept, () => seatsNow(ADA), { n: 0 });
    await expect(adas('nonce-secret').get(VAULT)).rejects.toBeInstanceOf(FilingNotBelieved);
    const found = await fileTheChainsSecretAsTheNewest({
      vault: VAULT,
      me: me(ADA),
      records: adas,
      secretIsTheVaults: (s) => s === theChains
    });
    /* RED WHEN: content the chain vouches for is left refused, or filed again by anybody but this device's own seat. */
    expect(found).toBe('filed-again');
    const read = (await adas('nonce-secret').get(VAULT))!;
    expect(read.version).toBe(2);
    expect(read.filedBy?.publicKey).toBe(ADA.signing.publicKey);
    expect(newestSecret(read, ADA)).toBe(theChains);
  });

  it('ONE THE CHAIN CANNOT VOUCH FOR STAYS REFUSED, AND NOTHING IS FILED', async () => {
    const kept = new Map<WireRecord, MemorySealedPoolStore>();
    await deviceOf(BO, kept, () => seatsNow(ADA, BO), { n: 0 })('nonce-secret').put(
      VAULT,
      startNonceSecret(VAULT, [recordsReader(ADA), recordsReader(BO)])
    );
    const adas = deviceOf(ADA, kept, () => seatsNow(ADA), { n: 0 });
    /* RED WHEN: a version the chain does not name is filed again, so a device builds from it. */
    expect(
      await fileTheChainsSecretAsTheNewest({ vault: VAULT, me: me(ADA), records: adas, secretIsTheVaults: () => false })
    ).toBe('none-names-it');
    expect((await kept.get('nonce-secret')!.versions(VAULT)).length).toBe(1);
    await expect(adas('nonce-secret').get(VAULT)).rejects.toBeInstanceOf(FilingNotBelieved);
  });

  it("WHEN THE RECORDS' NEWEST IS NOT THE SECRET THE CHAIN HOLDS, THE VERSION THE CHAIN NAMES IS FILED AGAIN AS THE NEWEST", async () => {
    const kept = new Map<WireRecord, MemorySealedPoolStore>();
    const adas = deviceOf(ADA, kept, () => seatsNow(ADA, BO), { n: 0 });
    /* Version 1 is the secret the chain holds; a fresh one was filed after it as version 2 and never set. */
    const first = startNonceSecret(VAULT, [recordsReader(ADA), recordsReader(BO)]);
    await adas('nonce-secret').put(VAULT, first);
    await adas('nonce-secret').put(VAULT, startNonceSecretAgain(first, VAULT, [recordsReader(ADA), recordsReader(BO)]));
    const theChains = newestSecret(first, ADA);
    expect(newestSecret((await adas('nonce-secret').get(VAULT))!, ADA)).not.toBe(theChains);
    /* RED WHEN: the records' newest is left disagreeing with the chain, so every deposit and payment refuses. */
    expect(
      await fileTheChainsSecretAsTheNewest({
        vault: VAULT,
        me: me(ADA),
        records: adas,
        secretIsTheVaults: (s) => s === theChains
      })
    ).toBe('filed-again');
    const newest = (await adas('nonce-secret').get(VAULT))!;
    expect([newest.version, newestSecret(newest, ADA)]).toEqual([3, theChains]);
    /* And once it agrees, nothing more is filed. */
    expect(
      await fileTheChainsSecretAsTheNewest({
        vault: VAULT,
        me: me(ADA),
        records: adas,
        secretIsTheVaults: (s) => s === theChains
      })
    ).toBe('the-newest');
    expect((await kept.get('nonce-secret')!.versions(VAULT)).length).toBe(3);
    /* RED WHEN: a re-filed version drops a signer the version the chain names was wrapped to. */
    expect(newestSecret(newest, BO)).toBe(theChains);
  });
});

describe('A PAYMENT THE LEAVING SIGNER CARRIES OUT AFTER THEIR REMOVAL IS RAISED', () => {
  const token = '7e'.repeat(32) as Hex;
  const note = (n: number, value: bigint) => ({
    nonce: n.toString(16).padStart(2, '0').repeat(32) as Hex,
    token,
    value
  });
  const [spent, change, other, made, dep] = [note(1, 100n), note(2, 60n), note(3, 30n), note(4, 5n), note(5, 7n)];
  /** Bo's retirement: what he anchored by his removal's raise, version 1 of the vault's pool, is kept. */
  const retire = (): DirectoryFiling => ({
    company: CO,
    version: 3,
    change: {
      kind: 'retire',
      seat: BO.seat,
      statement: attestedBy(BO, 2).statement,
      threshold: 1
    }
  });
  /** One vault whose pool Bo files before his removal and whose later filings (`after`, `pays`, `deposits`) Ada's device reads with Bo retired. */
  const aVault = async (first: Note[], after: Note[] | null, pays: boolean, deposits?: Note[]) => {
    const kept = new Map<WireRecord, MemorySealedPoolStore>();
    const book = foundedBookOf(kept);
    const wrapping = newWrappingKeypair();
    const signers = async () => [{ id: 'ada', wrappingPublicKey: wrapping.publicKey }];
    const as = { signerId: 'ada', wrappingSecret: wrapping.secret };
    const opener = { id: 'ada', wrappingSecret: wrapping.secret };
    const bosRecords = deviceOf(BO, kept, () => seatsNow(ADA, BO), { n: 0 });
    await new SealedNotePool(bosRecords('pool'), as, signers).create(VAULT, { notes: first });
    /* His first pool is anchored, and his removal is raised over that head; everything after is filed after the raise. */
    book.anchorTheFiled(BO.signing.secret);
    book.removalRaisedNow(BO.seat, 1);
    if (pays) {
      await new PaymentJournalInStore(bosRecords('payment-journal'), VAULT, opener, signers).record(VAULT, {
        spent,
        step: 'payment',
        amount: 40n,
        attemptedAt: '2026-10-16T09:00:00Z'
      });
    }
    /* What his device files after the raise is filed as it is, whatever it holds. */
    if (after !== null)
      await bosRecords('pool').put(VAULT, sealPool(VAULT, { notes: after }, await signers(), 2, 'pool'));
    if (deposits !== undefined)
      await bosRecords('deposit-journal').put(
        VAULT,
        sealPool(VAULT, { notes: deposits }, await signers(), 1, 'deposit-journal')
      );
    const adas = deviceOf(ADA, kept, () => seatsNow(ADA), { n: 0 }, everySeatAttested, [...filings, retire()]);
    return { kept, signers, as, opener, adas };
  };
  const heldIn = (chain: readonly Note[]) => async (n: Note) =>
    chain.some((c) => c.nonce === n.nonce && c.value === n.value);

  it('A POOL THE LEAVER ANCHORED AFTER THE RAISE IS PASSED OVER ONCE THE CHAIN CARRIED THE REMOVAL, BEFORE ANY DEVICE READS THE RETIREMENT', async () => {
    const kept = new Map<WireRecord, MemorySealedPoolStore>();
    const book = foundedBookOf(kept);
    const wrapping = newWrappingKeypair();
    const signers = async () => [{ id: 'ada', wrappingPublicKey: wrapping.publicKey }];
    const as = { signerId: 'ada', wrappingSecret: wrapping.secret };
    const bosRecords = deviceOf(BO, kept, () => seatsNow(ADA, BO), { n: 0 });
    await new SealedNotePool(bosRecords('pool'), as, signers).create(VAULT, { notes: [spent] });
    book.anchorTheFiled(BO.signing.secret);
    book.removalRaisedNow(BO.seat, 1);
    await bosRecords('pool').put(VAULT, sealPool(VAULT, { notes: [change] }, await signers(), 2, 'pool'));
    book.anchorTheFiled(BO.signing.secret);
    const read = await new SealedNotePool(deviceOf(ADA, kept, () => seatsNow(ADA), { n: 0 })('pool'), as, signers).load(
      VAULT
    );
    /* RED WHEN: a version the leaver anchored after the raise is believed until the directory holds the retirement. */
    expect([read.readAt.version, read.notes]).toEqual([1, [spent]]);
  });

  it("ONCE THEY ARE RETIRED, A STAYING SIGNER'S DEVICE READS THE VAULT AS THE CHAIN HOLDS IT: THE CHANGE KEPT, THE SPENT NOTE GONE, THE NEXT POOL FILED UNDER ITS OWN SEAT, AND THE JOURNAL KEEPING THE LEAVER'S LANDED LINE", async () => {
    const { kept, signers, as, opener, adas } = await aVault([spent], [change], true);
    /* RED WHEN: the journal line the leaver wrote after the raise is skipped without a word. */
    expect(await new PaymentJournalInStore(adas('payment-journal'), VAULT, opener, signers).open()).toEqual({
      attempts: [],
      version: 0,
      passedOver: 1
    });
    /* RED WHEN: a rebuild's caller is not told a journal version was passed over and not read. */
    const read = attemptsFromJournalVersions({ payments: await adas('payment-journal').versions(VAULT), opener });
    expect([read.versionsRead, read.passedOver]).toEqual([0, 1]);
    /* RED WHEN: the pool the leaver wrote after the raise stops a staying device reading the version below it. */
    const below = await new SealedNotePool(adas('pool'), as, signers).load(VAULT);
    expect([below.readAt.version, below.notes]).toEqual([1, [spent]]);
    const offered: unknown[] = [];
    const holdingsOn = (fileAgain: boolean) =>
      deviceVaultHoldings({
        chain: async () => ({ onChain: true, notes: ['c2'], notesFromThisBuild: true }),
        pool: async (vault) => (await new SealedNotePool(adas('pool'), as, signers).load(vault)).notes,
        heldCommitmentOf: async (_v, n) => (n.nonce === change.nonce ? 'c2' : 'c1'),
        paymentsFit: async (notes) => {
          offered.push(...notes);
          return { of: 'fits' };
        },
        ...(fileAgain
          ? {
              fileAgain: (vault: Hex, held: (n: Note) => Promise<boolean>) =>
                fileThePoolTheChainHolds({ vault, me: as, records: adas, signers, held })
            }
          : {})
      });
    /* RED WHEN: a staying device sums, or pays from, a pool holding the note the chain no longer holds. */
    expect(await holdingsOn(false).held(VAULT, 'shielded', token)).toMatchObject({ of: 'contradicted' });
    /* RED WHEN: a staying device does not read the vault's total as the chain holds it once the leaver's payment has landed. */
    expect(await holdingsOn(true).held(VAULT, 'shielded', token)).toEqual({ of: 'held', amount: 60n });
    /* RED WHEN: the pool the chain vouches for is not filed again as the next version under the staying signer's own seat. */
    const pools = await kept.get('pool')!.versions(VAULT);
    expect(pools.map((v) => [v.version, v.sealed?.filedBy?.publicKey])).toEqual([
      [1, BO.signing.publicKey],
      [2, BO.signing.publicKey],
      [3, ADA.signing.publicKey]
    ]);
    /* RED WHEN: a payment on a staying device is offered the note the leaver's payment already spent. */
    await holdingsOn(true).fits(VAULT, [{ token, amount: 50n, payee: { kind: 'shielded' } }]);
    expect(offered).toEqual([change]);
    /* RED WHEN: the next journal line a staying device writes drops the leaver's line, which the chain shows landed. */
    await new PaymentJournalInStore(adas('payment-journal'), VAULT, opener, signers).record(VAULT, {
      spent: change,
      step: 'payment',
      amount: 50n,
      attemptedAt: '2026-10-17T09:00:00Z'
    });
    const journal = await new PaymentJournalInStore(adas('payment-journal'), VAULT, opener, signers).open();
    expect([journal.version, journal.attempts.map((a) => a.spent.nonce), journal.passedOver]).toEqual([
      3,
      [spent.nonce, change.nonce],
      0
    ]);
  });

  it("A STAYING DEVICE NEVER FILES A POOL OR A JOURNAL LINE ON TOP OF THE LEAVER'S VERSION: IT IS REFUSED, SAYING WHAT RESOLVES IT, UNTIL WHAT THE CHAIN VOUCHES FOR IS FILED AGAIN", async () => {
    const { signers, as, opener, adas } = await aVault([spent], [change], true);
    const pool = new SealedNotePool(adas('pool'), as, signers);
    const now = await pool.load(VAULT);
    /* RED WHEN: a deposit recorded on a staying device is filed above the leaver's pool, so the change of their payment is in no pool again. */
    await expect(pool.save(VAULT, { notes: [...now.notes, dep] }, now.readAt)).rejects.toBeInstanceOf(
      VaultRecordPassedOverAbove
    );
    await expect(pool.save(VAULT, { notes: [...now.notes, dep] }, now.readAt)).rejects.toThrow(
      /Nothing has been written\. What resolves it: open the vault on this device/u
    );
    /* RED WHEN: a journal line is appended on top of the leaver's line, which then drops out of every later version. */
    await expect(
      new PaymentJournalInStore(adas('payment-journal'), VAULT, opener, signers).record(VAULT, {
        spent: change,
        step: 'payment',
        amount: 5n,
        attemptedAt: '2026-10-17T09:00:00Z'
      })
    ).rejects.toBeInstanceOf(VaultRecordPassedOverAbove);
    const done = await fileThePoolTheChainHolds({
      vault: VAULT,
      me: as,
      records: adas,
      signers,
      held: heldIn([change, dep])
    });
    expect([done.answer, done.journals, done.said]).toEqual(['filed-again', ['payment-journal'], []]);
    /* The deposit is then recorded on the pool the chain vouches for, the change kept. */
    const again = await pool.load(VAULT);
    await pool.save(VAULT, { notes: [...again.notes, dep] }, again.readAt);
    expect((await pool.load(VAULT)).notes).toEqual([change, dep]);
  });

  it('A JOURNAL THAT CANNOT BE FILED AGAIN IS SAID, WITH WHY AND WHAT CLEARS IT, AND IS NOT LISTED AS FILED', async () => {
    const { signers, as, opener, adas } = await aVault([spent], [change], true, [dep]);
    /* This device's filing of both journals is refused; its pool files as before. */
    const refusing = (r: WireRecord) => {
      const store = adas(r);
      if (r !== 'payment-journal' && r !== 'deposit-journal') return store;
      return new Proxy(store, {
        get: (target, key) =>
          key === 'put'
            ? async () => {
                throw new Error('the service refused the filing');
              }
            : typeof Reflect.get(target, key) === 'function'
              ? Reflect.get(target, key).bind(target)
              : Reflect.get(target, key)
      });
    };
    const done = await fileThePoolTheChainHolds({
      vault: VAULT,
      me: as,
      records: refusing,
      signers,
      held: heldIn([change, dep])
    });
    /* RED WHEN: a journal the chain vouches for that could not be filed again is dropped without a word. */
    expect(done.said).toEqual(
      ['payment', 'deposit'].map((which) =>
        expect.stringMatching(
          new RegExp(
            `${which} journal could not be filed again from what ` +
              'the chain vouches for \\(the service refused the filing\\).*the next read of this vault by a seat that may file its records tries again',
            'u'
          )
        )
      )
    );
    expect(done.journals, 'RED WHEN: a journal that was not filed is reported as filed').toEqual([]);
    /* The next read files it, and the line the chain shows landed is kept. */
    expect(
      (await fileThePoolTheChainHolds({ vault: VAULT, me: as, records: adas, signers, held: heldIn([change, dep]) }))
        .journals
    ).toEqual(['payment-journal', 'deposit-journal']);
    expect(
      (await new PaymentJournalInStore(adas('payment-journal'), VAULT, opener, signers).open()).attempts.map(
        (a) => a.spent.nonce
      )
    ).toEqual([spent.nonce]);
  });

  it("A RE-FILE TAKES ONLY WHAT THE CHAIN HOLDS, NOTHING FROM A VERSION THAT IS NOT A POOL, AND SAYS A LANDED PAYMENT'S CHANGE IT CANNOT FIND", async () => {
    /* A version holding a note the chain does not hold: only what the chain holds is filed. */
    const a = await aVault([spent, other], [change, other, made], false);
    expect(
      (
        await fileThePoolTheChainHolds({
          vault: VAULT,
          me: a.as,
          records: a.adas,
          signers: a.signers,
          held: heldIn([change, other])
        })
      ).answer
    ).toBe('filed-again');
    /* RED WHEN: a note the chain does not hold is filed again as the vault's. */
    expect((await new SealedNotePool(a.adas('pool'), a.as, a.signers).load(VAULT)).notes).toEqual([other, change]);
    /* A version naming a note twice is not a pool: nothing is taken from it, and that is said. */
    const b = await aVault([spent, other], [change, other, other], false);
    const dup = await fileThePoolTheChainHolds({
      vault: VAULT,
      me: b.as,
      records: b.adas,
      signers: b.signers,
      held: heldIn([change, other])
    });
    /* RED WHEN: a version counting a note twice is filed again under a staying seat, or passed by without a word. */
    expect(dup.said).toEqual([
      expect.stringMatching(/version 2 of this vault's pool.*names a note more than once, so it is not a pool/u)
    ]);
    expect((await new SealedNotePool(b.adas('pool'), b.as, b.signers).load(VAULT)).notes).toEqual([other]);
    /* A version leaving out the change of the payment its seat's journal names: said, and taken from the line where the chain holds it. */
    const c = await aVault([spent, other], [other], true);
    const missing = await fileThePoolTheChainHolds({
      vault: VAULT,
      me: c.as,
      records: c.adas,
      signers: c.signers,
      held: heldIn([change, other])
    });
    /* RED WHEN: a pool that leaves out a landed payment's change is taken silently, the change then ignored as nobody's. */
    expect(missing.said).toEqual([
      expect.stringMatching(/kept 60 as change, which no pool this device can take holds/u)
    ]);
    const d = await aVault([spent, other], [other], true);
    const fromTheLine = await fileThePoolTheChainHolds({
      vault: VAULT,
      me: d.as,
      records: d.adas,
      signers: d.signers,
      held: heldIn([change, other]),
      changeOf: async () => change
    });
    /* RED WHEN: a change the chain holds, named by a landed payment's line, is left out of the pool filed again. */
    expect(fromTheLine.said).toEqual([expect.stringMatching(/it is taken from the payment journal's line/u)]);
    expect((await new SealedNotePool(d.adas('pool'), d.as, d.signers).load(VAULT)).notes).toEqual([other, change]);
  });
});
