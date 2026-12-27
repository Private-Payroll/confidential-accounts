import { type CompanyKeys } from 'vaults-core/core/company-key.js';
import { servedAccountOf } from 'vaults-core/core/company-records-served.js';
import { type Hex, signingPublicKeyOf } from 'vaults-core/core/crypto.js';
import { payKeyCircuitsHere } from 'vaults-core/midnight/pay-key-commitment.js';
import { entryIdOf } from 'vaults-core/midnight/record-manifest.js';
import { GENESIS, transitionRefusal, transitionStopSaid, UNOPENED } from 'vaults-core/midnight/record-tree.js';
import { directoryEntryMade, proofsOpenedWith } from 'vaults-core/midnight/seat-directory.js';
import { companyJudges, openAccountWith, seatsAdmittedWith } from 'vaults-web-shared/company-judges.js';
import { companyKeyHere, CompanyKeyNotOpened } from 'vaults-web-shared/company-key-here.js';
import { rotateTheCompanyKeyHere } from 'vaults-web-shared/company-key-sealed.js';
import { companyViewFor } from 'vaults-web-shared/company-view.js';
import { keysByPurpose } from 'vaults-web-shared/keys-by-purpose.js';
import { payKeyReleasedHere, releasedPayKeyOpener } from 'vaults-web-shared/own-copy-opened.js';
import { payKeyCopiesIn } from 'vaults-web-shared/pay-key-copies-asked.js';
import { anchorTheRecordsHere } from 'vaults-web-shared/records-anchored-here.js';
import { RecordsNotReadYet } from 'vaults-web-shared/records-as-anchored.js';
import { recoveryRefusal } from 'vaults-web-shared/records-recovered-here.js';
import { serviceSource } from 'vaults-web-shared/records-source.js';
import { removeSignerOnDevice } from 'vaults-web-shared/signer-removed-on-device.js';
import { aWorkerAnswering } from 'vaults-web-shared/testing/a-worker-that-answers-only-what-a-test-hands-it.js';
import { throughAView } from 'vaults-web-shared/testing/anchor-doors-through-a-view.js';
import { anchorFunctions } from 'vaults-web-shared/testing/record-tree-double.js';
import { treeKeptInMemory } from 'vaults-web-shared/tree-kept-here.js';
import { directoryHere, directoryWithItsRecordsHere } from 'vaults-web-shared/vault-page-doors.js';
import { beforeAll, describe, expect, it } from 'vitest';

import {
  acmeDirectoryDeps,
  acmeReads,
  entriesHeld,
  headersHeld,
  keptNow,
  readCompany
} from './a-company-of-two-seats.test-support.js';
import {
  acmeChain,
  aCompanyWhoseSignersChange,
  ADA,
  ADDRESS,
  anchorDoorsOf,
  api,
  BO,
  chains,
  CO,
  committeeKeyOfLeaf,
  companyKeyDoorsOf,
  CY,
  deviceOf,
  ID,
  KEY,
  LABEL,
  type Seat,
  seatOf,
  sendAs
} from './a-company-whose-signers-change-on-the-chain.test-support.js';

/**
 * A signer seated after the company's key changed has an entry sealed under the new key, and anchors. A device that has not
 * opened that key yet cannot tell who anchored: it is told to open it, never that the batch is false.
 */

aCompanyWhoseSignersChange();

const inserted = { keys: null as CompanyKeys | null };
/** The keys Ada's device holds once her wallet opened the new one. */
const allKeys = (): CompanyKeys => inserted.keys!;
/** Dee, invited by Ada, whose entry is sealed under the key in force once the key has changed. */
const invited = seatOf('dee', 4, LABEL, ADDRESS, CO, ADA);

const deeSeated = async (): Promise<Seat> => {
  const proof = proofsOpenedWith(CO, keysByPurpose(KEY).everyEpoch())(invited.entry)!;
  const entry = directoryEntryMade({
    company: CO,
    person: 'dee',
    committeeKey: invited.committeeKey,
    signed: invited.statement,
    opening: proof.opening,
    signingSecret: invited.signingSecret as Hex,
    viewingKey: allKeys().key,
    invited: proof.invited!
  });
  committeeKeyOfLeaf.set(invited.seat, invited.committeeKey);
  const held = chains.get(CO)!;
  chains.set(CO, {
    ...held,
    seats: {
      ...held.seats,
      committee: [...held.seats.committee, invited.committeeKey],
      seats: [...held.seats.seats, invited.seat]
    }
  });
  const account = (await readCompany((r) => r.getAccount()))!;
  await keptNow.account({ ...account, memberUserIds: [...account.memberUserIds, 'dee'] });
  const version = (await readCompany((r) => r.directoryFilingsOf())).length + 1;
  const filed = await sendAs('dee')(`/api/accounts/${CO}/directory/${version}`, {
    method: 'POST',
    body: JSON.stringify({ company: CO, version, change: { kind: 'claim', entry } })
  });
  expect(filed.status, JSON.stringify(filed.body)).toBe(201);
  return { ...invited, entry };
};

beforeAll(async () => {
  const remove = { viewingKey: KEY, leaf: CY.seat, name: 'cy' };
  expect(await removeSignerOnDevice(deviceOf(ADA), remove)).toMatchObject({ state: 'waiting-for-approvals' });
  expect(await removeSignerOnDevice(deviceOf(BO), remove)).toMatchObject({ state: 'done' });
  const directory = () => directoryHere(acmeDirectoryDeps());
  expect(
    await rotateTheCompanyKeyHere(
      {
        ...companyKeyDoorsOf(BO),
        accountId: CO,
        material: { signingSecret: BO.signingSecret },
        records: { directory },
        leaving: async () => new Set()
      },
      { leaf: CY.seat }
    )
  ).toMatchObject({ state: 'rotated', epoch: 1 });
  inserted.keys = (await companyKeyHere({
    ...companyKeyDoorsOf(ADA),
    accountId: CO,
    material: { signingSecret: ADA.signingSecret },
    records: { directory }
  })) as CompanyKeys;
  const dee = await deeSeated();
  await anchorTheRecordsHere(
    throughAView({
      ...anchorDoorsOf(dee),
      directory: () => directoryWithItsRecordsHere({ ...acmeDirectoryDeps([ADA, BO, dee]), viewingKey: allKeys() })
    })
  );
}, 170_000);

type PageViewOfAda = ReturnType<Parameters<typeof companyJudges>[0]['view']>;

/**
 * Ada's page in a browser that holds nothing of the company; `opens` is whether her wallet opens her copy of the new key.
 * `opened` is what the press that opens the company does: one question, with the copies the page hands in.
 */
const aFreshPageOfAda = (opens: boolean) => {
  const asked: boolean[] = [];
  const handed = new Set<string>();
  let held: ReturnType<typeof releasedPayKeyOpener> | undefined;
  const opener = companyKeyDoorsOf(ADA).payKeyOpened;
  const walletAsked = async (copies: ReturnType<typeof payKeyCopiesIn>): Promise<void> => {
    asked.push(true);
    const gave: Record<string, string> = {};
    for (const c of copies) {
      handed.add(c.sealed);
      const key = opens ? await opener({ seat: c.seat, sealed: c.sealed as Hex }, true) : null;
      if (key !== null) gave[c.sealed] = key;
    }
    held = releasedPayKeyOpener(copies, gave);
  };
  let opened: PageViewOfAda | null = null;
  const view = (): PageViewOfAda => {
    if (opened === null) throw new Error('the page reads nothing before its view is open');
    return opened;
  };
  const doors = {
    view,
    keysFor: () => ({
      signerId: ID['ada']!,
      signingPublicKey: signingPublicKeyOf(ADA.signingSecret as Hex).toLowerCase()
    }),
    servedKeyFor: () => KEY
  };
  const judges = companyJudges({
    ...doors,
    payKeyCircuits: payKeyCircuitsHere,
    indexer: async () => ({ indexerUri: 'http://indexer.test', indexerWsUri: 'ws://indexer.test' }),
    builder: async () =>
      aWorkerAnswering({
        anchorHeads: anchorFunctions.anchorHeads,
        invitedSeats: ({ proposals }) => acmeReads.invitedSeats(proposals),
        proposalIdentity: acmeReads.proposalIdentity,
        seatOpenings: async ({ openings }) => ({
          openings: (
            await acmeReads.leaves(openings.map((o) => ({ ...o, walletKey: { tag: '', value: '' }, salt: '' })))
          ).map((leaf) => ({ leaf, tag: null }))
        })
      }),
    released: () => null,
    askReleased: async () => null,
    payKeyOpened: async (_company, copy, ask) =>
      payKeyReleasedHere(copy, {
        held: () => held,
        asked: (x) => handed.has(x),
        ask: ask ? walletAsked : null
      }),
    treeKept: () => treeKeptInMemory(),
    openAccount: (...a) => openAccountWith(doors, ...a),
    seatsAdmittedFor: (...a) => seatsAdmittedWith(doors, ...a),
    noAccount: () => {
      throw new Error('the test company has an account on the chain');
    }
  });
  const viewOpened = (): PageViewOfAda =>
    companyViewFor(
      serviceSource(api('ada'), CO),
      {
        holders: () => acmeReads.holders(),
        onChain: acmeChain.onChain,
        /* The account's retirement entries, asked under the seat itself in place of the key the account makes of it. */
        roles: async (seats) => {
          const read = await acmeReads.retiredOnChain(seats);
          return { roles: seats.map((key) => ({ key, value: read.get(key) ?? null })) };
        },
        builder: { anchorHeads: anchorFunctions.anchorHeads, retiredSeatKeys: async (seats) => [...seats] }
      },
      judges.heldReaderFor(CO, ADDRESS)
    );
  opened = viewOpened();
  const sealed = async () => servedAccountOf(await api('ada')(`/api/accounts/${CO}`));
  return {
    asked,
    opened: async (filingKey: string | null) => {
      await walletAsked(payKeyCopiesIn(await readCompany((r) => r.directoryFilingsOf()), filingKey));
      /* The page ends its view and opens another as the wallet releases the company's key. */
      opened = viewOpened();
    },
    quietly: async () => judges.openedQuietlyHere(await sealed()),
    keysQuietly: async () =>
      judges.companyKeysFor(CO, await sealed(), { signingPublicKey: doors.keysFor().signingPublicKey }, 'not-opened'),
    keysOnAPress: async () =>
      judges.companyKeysFor(CO, await sealed(), { signingPublicKey: doors.keysFor().signingPublicKey })
  };
};

const reading = (viewingKey: Hex | CompanyKeys) =>
  directoryWithItsRecordsHere({ ...acmeDirectoryDeps([ADA, BO, invited]), viewingKey });

describe('A SIGNER SEATED AFTER THE KEY CHANGED, WHO ANCHORED', () => {
  it('is read on a device that holds the new key, and stops one that does not as unreadable, with nothing believed past it', async () => {
    const whole = await reading(allKeys());
    expect(whole.records.stopped).toBeNull();
    expect(whole.dir.seats.map((x) => x.person)).toContain('dee');
    const early = await reading(KEY);
    /* RED WHEN: a batch whose signer's entry this device cannot open is called false. */
    expect(early.records.stopped).toEqual({
      stop: 'unreadable',
      seq: whole.records.reached.seq,
      anchoredBy: invited.statement.signingKey
    });
    expect(transitionStopSaid(early.records.stopped!)).toMatch(/Open the company with your wallet/u);
    /* RED WHEN: a signer whose entry is not opened is believed, or the read goes past the batch. */
    expect(early.dir.seats.map((x) => x.person)).not.toContain('dee');
    expect(early.records.reached.seq).toBe(whole.records.reached.seq - 1);
    await expect(directoryHere({ ...acmeDirectoryDeps([ADA, BO, invited]), viewingKey: KEY })).rejects.toThrow(
      /cannot be read past/u
    );
  });

  it('is still called false on a device that holds every key and cannot open that entry', async () => {
    /* Every key is held at its epoch, but the entry is tried with the first alone, so it does not open under a key held. */
    const held: CompanyKeys = { ...allKeys(), epoch: 0, key: KEY, keyAt: (epoch) => allKeys().keyAt(epoch) };
    /* RED WHEN: a device that holds the keys takes a false batch for one it cannot read yet. */
    expect((await reading(held)).records.stopped).toMatchObject({
      stop: 'dishonest',
      anchoredBy: invited.statement.signingKey
    });
  });

  it('stops a batch where only its filer or only its anchoring signer is not opened, and false still where the header disproves itself', async () => {
    const header = (await headersHeld(CO))[0]!;
    const entries = await entriesHeld(CO);
    const judged = (given: unknown, unopened: 'filer' | 'anchor' = 'filer') =>
      transitionRefusal({
        company: CO,
        before: GENESIS,
        header: given,
        entry: (id) => entries.find((e) => entryIdOf(e) === id),
        priorChain: () => undefined,
        seatOf: (_key, entry) => ((entry === undefined) === (unopened === 'anchor') ? UNOPENED : 'ada')
      });
    /* RED WHEN: a filing by a signer whose entry this device cannot open is called false, or believed. */
    expect(judged(header)).toEqual({ stop: 'unreadable', seq: 0, anchoredBy: ADA.entry.statement.signingKey });
    /* RED WHEN: a batch is believed whose filers are all read and whose anchoring signer is not. */
    expect(judged(header, 'anchor')).toEqual({
      stop: 'unreadable',
      seq: 0,
      anchoredBy: ADA.entry.statement.signingKey
    });
    /* RED WHEN: a header false by itself is told as one to wait for. */
    expect(judged({ ...header, seq: 4 })).toMatchObject({ stop: 'dishonest' });
  });

  it('is never a reason to give the batch up by a recovery', async () => {
    const { records } = await reading(KEY);
    const { reached, stopped } = records;
    /* RED WHEN: a device that has not opened the key raises or approves a recovery over a batch the others read. */
    expect(
      recoveryRefusal(
        { reached, stop: stopped, serviceUnreached: false },
        { seq: reached.seq, head: reached.head, root: reached.root }
      )
    ).toMatch(/has not opened a key of the company/u);
  });

  it("a founding signer's fresh page is told to open the company with their wallet, and opens it once the wallet is asked", async () => {
    const page = aFreshPageOfAda(true);
    /* RED WHEN: a fresh browser says the read failed, with nothing the person can do. */
    await expect(page.quietly()).rejects.toBeInstanceOf(CompanyKeyNotOpened);
    /* RED WHEN: a page load asks the wallet by itself. */
    expect(page.asked).toEqual([]);
    const keys = await page.keysOnAPress();
    expect([keys.epoch, keys.key]).toEqual([1, allKeys().key]);
    expect(page.asked.length).toBeGreaterThan(0);
  });

  it('opens on the page after the one press that opens the company, on a browser new to it, with one question', async () => {
    const page = aFreshPageOfAda(true);
    await expect(page.quietly()).rejects.toBeInstanceOf(CompanyKeyNotOpened);
    /* A browser new to the company does not know which seat is its own, so it hands every seat's copy. */
    await page.opened(null);
    /* RED WHEN: the page still says the company is not opened after the wallet opened it. */
    expect((await page.keysQuietly()).key).toBe(allKeys().key);
    expect((await page.keysOnAPress()).epoch).toBe(1);
    /* RED WHEN: an act after the press asks the wallet a second time for what it already gave. */
    expect(page.asked).toHaveLength(1);
    /* RED WHEN: a reload, which holds nothing, is not offered the press again. */
    await expect(aFreshPageOfAda(true).quietly()).rejects.toBeInstanceOf(CompanyKeyNotOpened);
  });

  it('a page whose wallet was asked and had no copy is told to wait, not to open the company again', async () => {
    const page = aFreshPageOfAda(false);
    await page.opened(ADA.entry.statement.signingKey);
    /* RED WHEN: somebody whose wallet holds no copy is asked for the same press for ever. */
    await expect(page.quietly()).rejects.toBeInstanceOf(RecordsNotReadYet);
    expect(page.asked).toHaveLength(1);
  });

  it('a wallet that holds no copy of the new key is told to wait for one, never that the batch is false', async () => {
    const told = await aFreshPageOfAda(false)
      .keysOnAPress()
      .catch((e: unknown) => e);
    /* RED WHEN: somebody waiting for their seat is told the company's records are not honest. */
    expect(told).toBeInstanceOf(RecordsNotReadYet);
    expect(String(told)).toMatch(/wait until a signer admits you/u);
    expect(String(told)).not.toMatch(/not honest/u);
  });
});
