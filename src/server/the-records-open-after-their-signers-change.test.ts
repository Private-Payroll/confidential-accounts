/**
 * The company's records still open after its signers change: a batch is judged by the directory as it was anchored with it.
 * Over real HTTP with the service's manifest and directory; the chain is the test's, one head moved only by a call naming it.
 */
import { identityFromSecret } from 'midnight-identity';
import { type RecordsKeyStatement, signRecordsKey } from 'midnight-identity/profile/records-key';
import { type Hex } from 'vaults-core/core/crypto.js';
import type { Role } from 'vaults-core/core/types.js';
import type { ManifestEntryBody } from 'vaults-core/midnight/record-manifest.js';
import type { RecordsHeld } from 'vaults-core/midnight/records-held.js';
import { type DirectoryFiling, type RetireChange } from 'vaults-core/midnight/seat-directory.js';
import { anchorTheRecordsHere, seatAsAnchoredHere } from 'vaults-web-shared/records-anchored-here.js';
import { recordsHeldHere } from 'vaults-web-shared/records-held-here.js';
import { manifestServiceOf, serviceSource, treeServiceOf } from 'vaults-web-shared/records-source.js';
import { type AnchorDoorsBare, throughAView } from 'vaults-web-shared/testing/anchor-doors-through-a-view.js';
import { anchoredEntering, anchorFunctions, anchorSentInATest } from 'vaults-web-shared/testing/record-tree-double.js';
import { theWalletSends } from 'vaults-web-shared/testing/the-persons-wallet-sends.js';
import { foundingRecordsOver } from 'vaults-web-shared/testing/writes-over-a-send.js';
import { type DirectoryBelieved, directoryHere } from 'vaults-web-shared/vault-page-doors.js';
import { describe, expect, it } from 'vitest';

import { anchorCallOf } from '../testing/an-anchor-call-as-a-test-chain-reads-it.js';
import {
  acmeChain,
  acmeDirectoryWithItsFold,
  acmeReads,
  aCompanyOfTwoSeats,
  ADA,
  ADDRESS,
  apiAs,
  aRecordFiledBy,
  BO,
  carriedOnTheChain,
  chains,
  CO,
  heldByMoreThanOneKey,
  LABEL,
  readCompany,
  type Seat,
  sendAs
} from './a-company-of-two-seats.test-support.js';

aCompanyOfTwoSeats();

const doorsOf = (s: Seat): AnchorDoorsBare => ({
  accountId: CO,
  material: {
    signingSecret: s.signingSecret as Hex,
    blinding: '22'.repeat(32) as Hex,
    scope: '33'.repeat(32) as Hex
  },
  manifest: manifestServiceOf(serviceSource(apiAs(s.person), CO)),
  tree: treeServiceOf(serviceSource(apiAs(s.person), CO)),
  directory: () => acmeDirectoryWithItsFold(),
  directoryFilings: async () => await readCompany((reads) => reads.directoryFilingsOf()),
  onChain: acmeChain.onChain,
  service: {
    callState: async () => ({ account: ADDRESS, accountState: acmeChain.head(), parameters: '', blockHash: 'b' }),
    sealedProposals: async (company) => await readCompany((reads) => reads.listProposals(), company),
    foundingRecords: foundingRecordsOver(apiAs(s.person), CO)
  },
  handOver: theWalletSends(async (tx) => {
    const { previous, batch, held, tag } = anchorCallOf(tx);
    acmeChain.move(previous, batch, held, tag);
  }),
  builder: { ...anchorFunctions, anchor: anchorSentInATest }
});
/** A record filed and entered by `s`, as its device does. */
const filed = async (s: Seat, id: string): Promise<ManifestEntryBody> => {
  const entry = await aRecordFiledBy(s, id, s === BO ? 'proposal' : 'policy');
  await s.entered.enter([entry]);
  return entry;
};
/** The next directory version, filed by `by`: a retirement at the account's approvals, its removal carried by the chain. */
const changed = async (change: { kind: 'retire'; seat: string; statement: RecordsKeyStatement }, by: Seat) => {
  const version = (await readCompany((reads) => reads.directoryFilingsOf())).length + 1;
  const retirement: RetireChange = { ...change, threshold: 1 };
  const filing: DirectoryFiling = { company: CO, version, change: carriedOnTheChain(CO, retirement) };
  const r = await sendAs(by.person)(`/api/accounts/${CO}/directory/${version}`, {
    method: 'POST',
    body: JSON.stringify(filing)
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
};
/** Acme's directory as a device believes it, replayed from these filings rather than the ones the service keeps, before its records are read. */
const acmeDirectoryFrom = (filings: readonly DirectoryFiling[]) =>
  directoryHere({
    accountId: CO,
    label: LABEL,
    ...acmeReads,
    anchored: anchoredEntering(CO),
    filings: async () => filings,
    attested: async () => []
  });

/** What Ada's device holds now of the three records the seats filed. */
const ASKED = {
  records: ['prp_filed_by_bo', 'pol_filed_by_ada', 'pol_filed_by_ada_later'].map((id) => ({
    store: 'company' as const,
    kind: id.startsWith('prp') ? 'proposal' : 'policy',
    id
  }))
};
const heldNow = async () => (await recordsHeldHere(doorsOf(ADA), ASKED)).records;
/** The newest version a read holds of a record, with the digest it holds it at. */
const newestOf = (f: RecordsHeld, key: string) => {
  const v = f.history.get(key)?.at(-1);
  return v === undefined ? undefined : { version: v.version, digest: v.digest };
};

describe('A SIGNER REMOVED OR RETIRED AFTER IT ANCHORED AND FILED', () => {
  it('EVERY BATCH STILL OPENS, AND WHAT EACH ANCHORED IS STILL ANCHORED', async () => {
    const bos = await filed(BO, 'prp_filed_by_bo');
    const adas = await filed(ADA, 'pol_filed_by_ada');
    /* After the batch Ada's seat founded Acme with: Bo, an approver, anchors the next batch; Ada, an admin, the one after. */
    expect((await anchorTheRecordsHere(throughAView(doorsOf(BO)))).anchored).toBeGreaterThan(0);
    const later = await filed(ADA, 'pol_filed_by_ada_later');
    expect((await anchorTheRecordsHere(throughAView(doorsOf(ADA)))).anchored).toBeGreaterThan(0);
    const opensBoth = async (why: string) => {
      const f = await heldNow();
      expect(f.stopped, why).toBeNull();
      expect(f.reached.seq + 1, why).toBe(3);
      expect(newestOf(f, 'company:proposal:prp_filed_by_bo'), why).toEqual({ version: 1, digest: bos.digest });
      expect(newestOf(f, 'company:policy:pol_filed_by_ada'), why).toEqual({ version: 1, digest: adas.digest });
      expect(newestOf(f, 'company:policy:pol_filed_by_ada_later'), why).toEqual({ version: 1, digest: later.digest });
    };
    await opensBoth('before anything changes');

    /* RED WHEN: a retired seat's filings are judged by its boundary now - Ada retires naming no last version of anything, Bo still seated beside her. */
    const adasStatement = signRecordsKey(
      identityFromSecret(new Uint8Array(32).fill(ADA.n)),
      LABEL,
      ADDRESS,
      new Uint8Array(32).fill(ADA.n + 100),
      ADA.seat
    );
    await changed({ kind: 'retire', seat: ADA.seat, statement: adasStatement }, ADA);
    await opensBoth('Ada retired');

    /* RED WHEN: a batch is judged by whether its seat is on the account now - Bo is removed from it. */
    chains.set(CO, {
      ...chains.get(CO)!,
      seats: { ...chains.get(CO)!.seats, committee: [ADA.committeeKey], seats: [ADA.seat] }
    });
    await opensBoth('Bo removed from the account');
  });

  it('A DIRECTORY SERVED WITH OTHER BYTES THAN THE VERSION ANCHORED WITH A BATCH STOPS THE CHECK AT THAT BATCH, AS NOT GIVEN', async () => {
    const served = await readCompany((reads) => reads.directoryFilingsOf());
    /* The service serves Ada's retirement in place of Bo's claim: the directory's version 2 is now another filing. */
    const otherBytes = [served[0]!, { ...served[2]!, version: 2 }, ...served.slice(2)];
    const lying = async () => acmeDirectoryFrom(otherBytes);
    /* A device that checks the records from the first header: Acme held by more than one key, none of its runs vouching. */
    const f = (await heldByMoreThanOneKey(() => recordsHeldHere({ ...doorsOf(ADA), directory: lying }, ASKED))).records;
    /*
     * RED WHEN: a batch is judged by a directory whose versions are not the bytes anchored with it: the first batch naming
     * version 2, after Acme's founding batch. The header is honest; the directory it was judged by was not given whole.
     */
    expect(f.stopped).toMatchObject({ stop: 'not-given', seq: 1 });
    /* And a device reading that directory with the company's records checked refuses it outright. */
    await expect(
      directoryHere({
        accountId: CO,
        label: LABEL,
        ...acmeReads,
        filings: async () => otherBytes,
        attested: async () => []
      })
    ).rejects.toThrow(/served with other bytes at version 2, which the company's records anchor on chain/u);
  });
});

describe('BY THE DIRECTORY AS ANCHORED, A SEAT THAT COULD NOT FILE OR ANCHOR THEN IS NOT BELIEVED', () => {
  /* The directory at the version anchored with a batch: Ada an admin who had retired, Bo an approver. */
  const ada = '0a'.repeat(32) as Hex;
  const bo = '0b'.repeat(32) as Hex;
  const seat = (s: string, key: Hex, role: Role, retired: true | null) => ({
    seat: s,
    person: s,
    signingKey: key,
    wrappingKey: 'ab'.repeat(32),
    committeeKey: { tag: 'schnorr', value: '7a'.repeat(32) },
    role,
    retired
  });
  const then = {
    dir: {
      company: CO,
      version: 1,
      seats: [seat('ada', ada, 'admin', true), seat('bo', bo, 'approver', null)]
    },
    digests: ['d1'.repeat(32) as Hex]
  };
  const notRead = (what: string) => new Error(`the check under test reads no ${what}`);
  /* The directory as a check reads it: only the version anchored is served, and every other read refuses by name. */
  const here: DirectoryBelieved = {
    get dir(): DirectoryBelieved['dir'] {
      throw notRead('directory as it stands now');
    },
    get holders(): DirectoryBelieved['holders'] {
      throw notRead('holders');
    },
    get leafOf(): DirectoryBelieved['leafOf'] {
      throw notRead('leaf of an opening');
    },
    get retiredOnChain(): DirectoryBelieved['retiredOnChain'] {
      throw notRead('retirement the chain recorded');
    },
    get another(): DirectoryBelieved['another'] {
      throw notRead('seat with another wrapping key');
    },
    at: (v: number) => (v === 1 ? then : null)
  };
  const asAnchored = { version: 1, digests: new Map([[1, 'd1'.repeat(32) as Hex]]) };
  const entry = (kind: string, id: string, version: number) =>
    ({ store: 'company', kind, id, version, digest: 'ee'.repeat(32) }) as ManifestEntryBody;

  it('A BATCH ANCHORED BY A SEAT ALREADY RETIRED THEN STOPS THE CHECK; ONE BY A SEAT THAT MAY ANCHOR OPENS', () => {
    /* RED WHEN: a seat that had retired when its batch was anchored is believed as its anchor. */
    expect(seatAsAnchoredHere(here, asAnchored, ada)).toBeNull();
    expect(seatAsAnchoredHere(here, asAnchored, bo)).toBe('bo');
  });

  it("AN ENTRY OF A KIND ITS FILER'S ROLE THEN MAY NOT FILE IS NOT BELIEVED", () => {
    /* RED WHEN: an approver's policy is believed because the key is a seat's - the role it held then files no policy. */
    expect(seatAsAnchoredHere(here, asAnchored, bo, entry('policy', 'pol_two', 1))).toBeNull();
    expect(seatAsAnchoredHere(here, asAnchored, bo, entry('proposal', 'prp_two', 1))).toBe('bo');
  });

  it('NO ENTRY OF A SEAT ALREADY RETIRED IN THE DIRECTORY ITS BATCH WAS ANCHORED WITH IS BELIEVED', () => {
    /* RED WHEN: a retired seat's entry is believed in a batch anchored after its retirement, which follows its carry. */
    expect(seatAsAnchoredHere(here, asAnchored, ada, entry('policy', 'pol_one', 2))).toBeNull();
    expect(seatAsAnchoredHere(here, asAnchored, ada, entry('policy', 'pol_three', 1))).toBeNull();
  });
});
