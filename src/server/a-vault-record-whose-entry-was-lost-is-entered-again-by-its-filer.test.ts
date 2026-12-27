/*
 * A vault's record is filed first and entered in the company's records second. Cut between the two, the seat that filed
 * it enters it again at its next press and goes on; no other seat does, and nothing a service serves in its place is.
 */
import express from 'express';
import { type Hex, signingPublicKeyOf } from 'vaults-core/core/crypto.js';
import { signManifestEntry, vaultRecordEntry } from 'vaults-core/midnight/record-manifest.js';
import type { RecordsHeld } from 'vaults-core/midnight/records-held.js';
import { signFiling, toWire, type WireRecord } from 'vaults-core/midnight/sealed-record-wire.js';
import type { SealedPool } from 'vaults-core/midnight/vault-pool.js';
import { sealPool } from 'vaults-core/midnight/vault-pool.js';
import { HttpSealedPoolStore } from 'vaults-web-shared/http-sealed-pool-store.js';
import type { InvitationSend } from 'vaults-web-shared/invitation-refusals.js';
import { mayEnterItsOwnHere } from 'vaults-web-shared/own-filing-unentered.js';
import type { ManifestService } from 'vaults-web-shared/record-entered-here.js';
import { anchorTheRecordsHere } from 'vaults-web-shared/records-anchored-here.js';
import { manifestServiceOf, serviceSource, treeServiceOf } from 'vaults-web-shared/records-source.js';
import { FilingNotBelieved } from 'vaults-web-shared/sealed-store-refusals.js';
import { type AnchorDoorsBare, throughAView } from 'vaults-web-shared/testing/anchor-doors-through-a-view.js';
import { anchorFunctions, anchorSentInATest } from 'vaults-web-shared/testing/record-tree-double.js';
import { readRoutesOverSend } from 'vaults-web-shared/testing/service-routes-in-memory.js';
import { theWalletSends } from 'vaults-web-shared/testing/the-persons-wallet-sends.js';
import { foundingRecordsOver, storeReachOver } from 'vaults-web-shared/testing/writes-over-a-send.js';
import { aPrivatePaymentOut, VAULT as PAID_FROM } from 'vaults-web-shared/vault-operation.test-support.js';
import { directoryHere, type DirectoryHereDeps, directoryJudge } from 'vaults-web-shared/vault-page-doors.js';
import { payPrivatelyFromCompanyVault } from 'vaults-web-shared/vault-pay-privately-and-merge.js';
import { beforeAll, describe, expect, it } from 'vitest';

import { anchorCallOf } from '../testing/an-anchor-call-as-a-test-chain-reads-it.js';
import {
  acmeChain,
  acmeDirectoryDeps,
  acmeDirectoryWithItsFold,
  aCompanyOfTwoSeats,
  ADA,
  ADDRESS,
  apiAs,
  BO,
  chains,
  CO,
  entriesHeld,
  EVE,
  fileDatabaseOwner,
  keptNow,
  type Seat,
  sendAs,
  vaultRecords,
  vaultStoreOf
} from './a-company-of-two-seats.test-support.js';
import { vaultRecordsRoutes } from './vault-records-route.js';

aCompanyOfTwoSeats((app, { signedIn, member }) => {
  app.use('/api/accounts/:id/vaults/:vault/records', signedIn, member, express.json({ limit: '1mb' }));
  app.use('/api/accounts/:id/vault-records', signedIn, member);
  app.use(vaultRecordsRoutes({ records: vaultRecords, mayTouch: async () => true }));
});

const JOURNAL = 'payment-journal' as const;
const keyOf = (s: Seat): Hex => signingPublicKeyOf(s.signingSecret as Hex);
const signers = [ADA, BO].map((s) => ({ id: s.seat, wrappingPublicKey: s.statement.wrappingKey }));
type Kind = Exclude<WireRecord, 'nonce-secret'>;
let vaults = 0;
/** A vault no other case filed a record of. */
const aVault = (): Hex => (0xe000 + (vaults += 1)).toString(16).repeat(16) as Hex;

/** One version of a vault's record as `by` signs it; two made for one version hold other bytes. */
const signed = (by: Seat, vault: string, version: number, record: Kind = JOURNAL): SealedPool => {
  const sealed =
    record === JOURNAL
      ? sealPool(vault, { attempts: [] }, signers, version, record)
      : sealPool(vault, { notes: [] }, signers, version, record);
  return signFiling(record, sealed, by.signingSecret as Hex);
};
/** Filed by its store and never entered: the press was cut between the two. */
const filedOnly = async (rec: SealedPool, record: WireRecord = JOURNAL): Promise<SealedPool> => {
  await vaultStoreOf(record).put(rec.vault, rec);
  return rec;
};

/** Filed and entered from another page of Ada's, so this page keeps nothing of it. */
const enteredElsewhere = async (rec: SealedPool): Promise<void> => {
  await filedOnly(rec);
  const entry = signManifestEntry(CO, vaultRecordEntry(JOURNAL, rec), ADA.signingSecret as Hex);
  await manifestServiceOf(serviceSource(apiAs('ada'), CO)).enter(CO, [entry]);
};

const anchoredByAda = () => {
  const doors: AnchorDoorsBare = {
    accountId: CO,
    manifest: manifestServiceOf(serviceSource(apiAs('ada'), CO)),
    tree: treeServiceOf(serviceSource(apiAs('ada'), CO)),
    material: {
      signingSecret: ADA.signingSecret as Hex,
      blinding: '22'.repeat(32) as Hex,
      scope: '33'.repeat(32) as Hex
    },
    directory: () => acmeDirectoryWithItsFold(),
    directoryFilings: async () => await keptNow.at(CO).read((r) => r.directoryFilingsOf()),
    onChain: acmeChain.onChain,
    service: {
      callState: async () => ({ account: ADDRESS, accountState: acmeChain.head(), parameters: '', blockHash: 'b' }),
      sealedProposals: async (c) => await keptNow.at(c).read((r) => r.listProposals()),
      foundingRecords: foundingRecordsOver(apiAs('ada'), CO)
    },
    handOver: theWalletSends(async (tx) => {
      const { previous, batch, held, tag } = anchorCallOf(tx);
      acmeChain.move(previous, batch, held, tag);
    }),
    builder: { ...anchorFunctions, anchor: anchorSentInATest }
  };
  return anchorTheRecordsHere(throughAView(doors));
};

interface Press {
  /** What a service answers as every version of the record, in place of what it holds. */
  readonly served?: readonly SealedPool[];
  readonly record?: WireRecord;
  readonly stops?: () => Promise<string | null>;
  /** What this device holds of the company's records, changed as a case says. */
  readonly held?: (r: RecordsHeld) => Partial<RecordsHeld>;
  /** Whether what this press files is kept and the service's answer to it never arrives. */
  readonly answersLost?: true;
}
/** `by`'s device at one press: its store of a vault's record, and each version it entered from there. */
const pressOf = (by: Seat, o: Press = {}) => {
  const record = o.record ?? JOURNAL;
  const entered: number[] = [];
  const { served } = o;
  const send: InvitationSend =
    served === undefined
      ? async (path, init) => {
          const answer = await sendAs(by.person)(path, init);
          if (o.answersLost === true && init.method === 'PUT') throw new Error('the connection dropped');
          return answer;
        }
      : readRoutesOverSend(
          async (path) =>
            path.endsWith('/versions')
              ? { status: 200, body: { record, versions: served.map((r) => toWire(record, r)) } }
              : { status: 200, body: { record, filed: toWire(record, served.at(-1)!) } },
          { directory: 'empty', newest: 'none-entered' }
        );
  const deps = acmeDirectoryDeps();
  const read: DirectoryHereDeps = {
    ...deps,
    attested: async () =>
      (await deps.attested()).map((a, i) => ({
        ...a,
        signer: { name: ['Ada', 'Bo'][i]!, signingPublicKey: keyOf([ADA, BO][i]!) }
      })),
    anchored: async (directory, asked) => {
      const r = await deps.anchored(directory, asked);
      return { ...r, ...o.held?.(r) };
    }
  };
  const reach = storeReachOver(send, CO);
  /* What a served press entered would reach the company's own manifest, whatever the service answers its reads with. */
  const own = served === undefined ? reach.manifest : manifestServiceOf(serviceSource(apiAs(by.person), CO));
  const manifest: ManifestService = {
    newest: own.newest,
    enter: async (company, entries) => {
      await own.enter(company, entries);
      entered.push(...entries.map((e) => e.version));
    }
  };
  const store = new HttpSealedPoolStore(
    record,
    { ...reach, manifest, ...(o.stops === undefined ? {} : { stops: o.stops }) },
    by.signingSecret as Hex,
    directoryJudge(read)
  );
  return { store, entered, read };
};
/** A press refused with the version not believed, and nothing entered by it, through either read of the record. */
const refusedAndNothingEntered = async (by: Seat, vault: string, o: Press): Promise<void> => {
  const { store, entered } = pressOf(by, o);
  await expect(store.get(vault)).rejects.toBeInstanceOf(FilingNotBelieved);
  await expect(store.versions(vault)).rejects.toBeInstanceOf(FilingNotBelieved);
  expect(entered).toEqual([]);
};

beforeAll(async () => {
  await anchoredByAda();
});

describe('A PAYMENT CUT AFTER ITS JOURNAL LINE WAS FILED AND BEFORE IT WAS ENTERED', () => {
  it("IS MADE BY THE SAME SEAT'S NEXT PRESS, ONCE, WITH NOTHING SENT BY THE PRESS THAT WAS CUT", async () => {
    const { setUp, landsWhenSent, order } = aPrivatePaymentOut();
    const t = await setUp();
    let sent = 0;
    const lands = landsWhenSent();
    const doorsOver = (o: Press) => {
      const d = t.doors({
        payout: async (v, tx) => {
          sent += 1;
          return lands.payout!(v, tx);
        }
      });
      const press = pressOf(ADA, o);
      const records = (r: WireRecord) => (r === JOURNAL ? press.store : d.records(r));
      return { d: { ...d, records }, entered: press.entered };
    };
    /* The journal line is filed whole and its answer never comes back, then its entry is lost by the service. */
    const cut = doorsOver({ answersLost: true });
    await expect(payPrivatelyFromCompanyVault(cut.d, order())).rejects.toThrow(/was not confirmed filed/u);
    await fileDatabaseOwner()`DELETE FROM manifest_entries WHERE company = ${CO} AND record_key = ${`vault:${JOURNAL}:${PAID_FROM}`} AND version = ${1}`;
    /* RED WHEN: a payment is sent before the line that says it was attempted is known to be filed. */
    expect([sent, (await vaultStoreOf(JOURNAL).versions(PAID_FROM)).length]).toEqual([0, 1]);
    const next = doorsOver({});
    await payPrivatelyFromCompanyVault(next.d, order());
    /* RED WHEN: the next press refuses the journal its own seat filed, so nothing leaves that vault again. */
    expect(sent).toBe(1);
    expect(next.entered).toEqual([1]);
    expect((await entriesHeld(CO)).filter((e) => e.id === PAID_FROM).map((e) => e.version)).toEqual([1, 2]);
  });
});

describe("A VAULT'S RECORD FILED AND NEVER ENTERED", () => {
  it.each(['pool', 'deposit-journal', JOURNAL] as const)(
    'IS ENTERED BY THE SEAT THAT FILED IT WHERE IT READS ITS %s, ITS NEWEST OR EVERY VERSION, AND EVERY SEAT THEN READS IT',
    async (record) => {
      for (const read of ['get', 'versions'] as const) {
        const vault = aVault();
        await filedOnly(signed(ADA, vault, 1, record), record);
        const ada = pressOf(ADA, { record });
        await ada.store[read](vault);
        /* RED WHEN: a record whose entry was lost is refused to the seat that filed it, through the read it makes. */
        expect(ada.entered).toEqual([1]);
        expect((await pressOf(BO, { record }).store.get(vault))?.version).toBe(1);
        await ada.store[read](vault);
        expect(ada.entered).toEqual([1]);
      }
    }
  );

  it('IS REFUSED TO EVERY OTHER SEAT, WHICH ENTERS NOTHING AND IS TOLD WHOSE ACTION ENTERS IT', async () => {
    const vault = aVault();
    await filedOnly(signed(ADA, vault, 1));
    await refusedAndNothingEntered(BO, vault, {});
    /* RED WHEN: the person is told only that whoever filed it does something. */
    const says = /entered the next time Ada acts for the company in their own wallet, and nobody else can enter it/u;
    await expect(pressOf(BO).store.get(vault)).rejects.toThrow(says);
    await expect(pressOf(BO).store.versions(vault)).rejects.toThrow(says);
  });

  it('IS NOT ENTERED BY A SEAT WHOSE REMOVAL IS APPROVED, AND THE READ SAYS WHY', async () => {
    const vault = aVault();
    await filedOnly(signed(ADA, vault, 1));
    const leaving = pressOf(ADA, { stops: async () => 'a removal of this seat is approved' });
    await expect(leaving.store.get(vault)).rejects.toThrow(/a removal of this seat is approved/u);
    const listed = await leaving.store.versionsBelieved(vault);
    expect(listed.refused[0]?.why).toMatch(/a removal of this seat is approved/u);
    /* RED WHEN: a seat that is leaving enters one more record. */
    expect(leaving.entered).toEqual([]);
  });

  it('IS NOT ENTERED BY A SEAT THE CHAIN NO LONGER HOLDS, NOR BY ONE WHOSE ROLE FILES NO SUCH RECORD', async () => {
    const [vault, bos] = [aVault(), aVault()];
    await filedOnly(signed(ADA, vault, 1));
    const reader = pressOf(ADA);
    const here = await directoryHere(reader.read, { records: [{ store: 'vault', kind: JOURNAL, id: vault }] });
    const read = { store: 'vault', kind: JOURNAL, id: vault, version: 1, digest: '5a'.repeat(32) as Hex } as const;
    const own = keyOf(ADA);
    const may = (h: typeof here): boolean =>
      mayEnterItsOwnHere(h, own, own, JOURNAL, `vault:${vault}:${JOURNAL}`, read);
    expect(may(here)).toBe(true);
    /* RED WHEN: a version is entered before the company's first anchor, which its founding seat alone makes. */
    expect(may({ ...here, records: { ...here.records, reached: { ...here.records.reached, seq: -1 } } })).toBe(false);
    const records = { ...here.records, stopped: { stop: 'not-given', seq: 1, what: 'its header' } as const };
    /* RED WHEN: a version is entered past a batch this device could not open. */
    expect(may({ ...here, records })).toBe(false);
    /* RED WHEN: a version past its seat's last kept one is entered. */
    expect(may({ ...here, records: { ...here.records, leaving: new Map([[own.toLowerCase(), {}]]) } })).toBe(false);
    const held = chains.get(CO)!;
    chains.set(CO, { ...held, seats: { ...held.seats, committee: [BO.committeeKey], seats: [BO.seat] } });
    try {
      /* RED WHEN: a seat gone from the account enters what it filed. */
      await refusedAndNothingEntered(ADA, vault, {});
      /* RED WHEN: people are told to wait for a signer who has left. */
      await expect(pressOf(BO).store.get(vault)).rejects.toThrow(/no longer holds/u);
    } finally {
      chains.set(CO, held);
    }
    /* RED WHEN: whose signature it is decides alone, whatever the seat may file. */
    await refusedAndNothingEntered(EVE, bos, { served: [signed(EVE, bos, 1)] });
  });
});

describe('WHAT A SERVICE SERVES IN PLACE OF A VERSION IS NEVER ENTERED', () => {
  it('NOT A VERSION THE RECORDS PASSED, NOT ONE OF TWO WITH A NUMBER, ANCHORED OR WAITING', async () => {
    const vault = aVault();
    const one = signed(ADA, vault, 1);
    const other = signed(ADA, vault, 1);
    expect(other.sealed).not.toEqual(one.sealed);
    await enteredElsewhere(one);
    /* RED WHEN: a second version under a number the records name, waiting for its anchor, is entered over the first. */
    await refusedAndNothingEntered(ADA, vault, { served: [other] });
    await anchoredByAda();
    /* RED WHEN: other bytes for an anchored version are entered. */
    await refusedAndNothingEntered(ADA, vault, { served: [other] });
    for (const version of [2, 3]) await enteredElsewhere(signed(ADA, vault, version));
    /* RED WHEN: a version signed by this seat and passed by a newer entered one is entered. */
    await refusedAndNothingEntered(ADA, vault, { served: [one, signed(ADA, vault, 2)] });
    await anchoredByAda();
    await refusedAndNothingEntered(ADA, vault, { served: [one] });
  });

  it('NOT ONE THE SERVICE SERVES WHILE HIDING THE ENTRY THIS PAGE MADE OF THAT VERSION OR A NEWER ONE', async () => {
    const vault = aVault();
    await pressOf(ADA).store.put(vault, signed(ADA, vault, 1));
    const hidden = { held: () => ({ notYetAnchored: [] }) };
    /* RED WHEN: a waiting entry the service stops listing lets other bytes of its version in. */
    await refusedAndNothingEntered(ADA, vault, { ...hidden, served: [signed(ADA, vault, 1)] });
  });

  it("NOT ONE OF ANOTHER VAULT, ANOTHER KIND OF RECORD OR ANOTHER KEY'S", async () => {
    const [vault, another] = [aVault(), aVault()];
    const moved = pressOf(ADA, { served: [signed(ADA, another, 1)] });
    await expect(moved.store.get(vault)).rejects.toThrow(/DIFFERENT vault/u);
    /* RED WHEN: a record signed as one kind is entered as another. */
    await refusedAndNothingEntered(ADA, vault, { served: [signed(ADA, vault, 1, 'pool')] });
    await refusedAndNothingEntered(ADA, vault, { served: [signed(EVE, vault, 1)] });
    const { filedBy, ...bare } = signed(ADA, vault, 1);
    /* RED WHEN: a version naming this seat is entered though its signature is over other bytes. */
    await refusedAndNothingEntered(ADA, vault, {
      served: [{ ...bare, sealed: signed(ADA, vault, 1).sealed, filedBy: filedBy! }]
    });
    expect(moved.entered).toEqual([]);
  });

  it('NOTHING, WHERE THE RECORDS CANNOT BE READ TO THE HEAD THE CHAIN HOLDS', async () => {
    const vault = aVault();
    await filedOnly(signed(ADA, vault, 1));
    const stopped = { stop: 'not-given', seq: 1, what: 'its header' } as const;
    /* RED WHEN: a version is entered past a batch this device could not open, which may name a newer one. */
    await refusedAndNothingEntered(ADA, vault, { held: () => ({ stopped }) });
  });
});
