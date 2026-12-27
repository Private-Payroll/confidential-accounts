/**
 * A ledger may not be selected over records that do not say who wrote them: the product's write paths, driven over the test double, mark what they write, and the running selection cannot write at all.
 */
import type { Server } from 'node:http';

import express from 'express';
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import { openAccount, sealAccount } from 'vaults-core/core/account.js';
import { type Hex } from 'vaults-core/core/crypto.js';
import type { Ledger } from 'vaults-core/core/ledger.js';
import { SimulatedCommitments, SimulatedLedger } from 'vaults-core/core/ledger.js';
import { decideList, provenanceOf, refuseSelectionOverHistory } from 'vaults-core/core/provenance.js';
import { assembledRun } from 'vaults-core/core/run-drawing.js';
import { signRunFiling } from 'vaults-core/core/run-filing.js';
import { sealedRunOf } from 'vaults-core/core/run-legs.js';
import { runEntry, signManifestEntry } from 'vaults-core/midnight/record-manifest.js';
import { portOf } from 'vaults-core/testing/port-of.js';
import { directorySeats } from 'vaults-web-shared/testing/directory-seats.js';
import { beforeEach, describe, expect, it } from 'vitest';

import { AccountService } from '../core/account-service.js';
import { PostgresStore } from '../db/postgres-store.js';
import type { CompanyWriteScopeOf } from '../db/scopes.js';
import { writtenBy } from '../db/store-network.js';
import { companyCheck } from '../server/readers-route.js';
import { runRoutes } from '../server/run-routes.js';
import { directoryOf } from '../server/seat-directory-route.js';
import { freshDatabase } from '../testing/fresh-store.js';
import { keptNowIn } from '../testing/kept-now.js';
import { signedInByTheTestHeader } from '../testing/signed-in-here.js';
import { wiring } from './selection.js';

/** The value, or a failure that says one was missing: an index that finds nothing is a broken test, not a value to carry on with. */
function present<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('expected a value here, and there was none');
  return value;
}

const SIGNERS = [
  { name: 'Ada', role: 'admin' as const, userId: 'usr_ada' },
  { name: 'Blake', role: 'approver' as const },
  { name: 'Cleo', role: 'approver' as const }
];

/** The real services over the test double's ledger and scheme together, never one of each, since the running selection cannot write. */
const world = async () => {
  const chosen = { name: 'simulated' as const, commitments: SimulatedCommitments };
  const { sql } = await freshDatabase();
  const store = await PostgresStore.open(sql);
  const ledger: Ledger = new SimulatedLedger(chosen.commitments);
  const accounts = new AccountService(store, ledger, chosen.commitments);
  const held = new Map<string, CompanyWriteScopeOf>();
  return { chosen, sql, store, ledger, accounts, held, keptNow: keptNowIn(() => store, held) };
};

/** A run filed the way a signer's device files one, through the service's own run route, which is what marks it. */
const aRunFiledByADevice = async (
  w: Awaited<ReturnType<typeof world>>,
  made: {
    account: { id: string };
    viewingKey: string;
    secrets: readonly { signingSecret: string }[];
    scope: CompanyWriteScopeOf;
  },
  period: string
): Promise<string> => {
  const company = made.account.id;
  const secret = present(made.secrets[0]).signingSecret as Hex;
  const seats = directorySeats();
  await seats.claimOn(w.store.at(made.scope), company, 'usr_ada', secret, 0x51);
  const run = assembledRun({ runId: 'run_drawnHere01x', accountId: company, period, employees: [], payslips: [] });
  const filing = signRunFiling(company, sealedRunOf(run, made.viewingKey as Hex, 0), secret);
  const app = express();
  app.use(
    runRoutes({
      signedIn: signedInByTheTestHeader(() => w.sql),
      member: companyCheck,
      store: w.store,
      wiring: () => w.ledger.wiring,
      directoryOf: (scope) => directoryOf(w.store, seats.directoryChain, scope)
    })
  );
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const r = await fetch(`http://127.0.0.1:${portOf(server)}/api/accounts/${company}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-person': 'usr_ada' },
      body: JSON.stringify({ run: filing, entries: [signManifestEntry(company, runEntry(company, filing, 1), secret)] })
    });
    expect(r.status).toBe(201);
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }
  return run.id;
};

/** The same product handed a ledger reporting a different word, so a write path that restates a literal is told apart from one that asks. */
const claiming = (inner: Ledger, word: 'simulated' | 'chain'): Ledger =>
  new Proxy(inner, {
    get(target, prop, recv) {
      if (prop === 'wiring') return word;
      const v = Reflect.get(target, prop, recv);
      return typeof v === 'function' ? v.bind(target) : v;
    }
  }) as Ledger;

describe('the selection and the ledger say the same word', () => {
  it('THE NAME ON THE SELECTION IS THE NAME THE LEDGER REPORTS FOR ITSELF', () => {
    // RED WHEN the selection's name and its ledger's word drift: records are marked from the ledger and a company's list is
    // judged from the selection.
    const chosen = wiring();
    // The running selection cannot build a ledger; product.test.ts holds the pair where the set is assembled.
    expect(chosen.name).toBe('chain');
    expect(() => chosen.createLedger()).toThrow(/has not resolved a deployment/);
  });

  // RED WHEN a selection can write without a deployment: the running product then could produce an unmarked record.
  it('THE RUNNING SELECTION CANNOT WRITE A RECORD AT ALL, MARKED OR NOT', () => {
    expect(() => wiring().createLedger()).toThrow();
  });

  it('the word is one of the two this product can write down', () => {
    // RED WHEN `name` widens back to a free string, which every reader would classify as `unknown`.
    expect(['simulated', 'chain']).toContain(wiring().name);
  });
});

describe('what the running product writes', () => {
  let w: Awaited<ReturnType<typeof world>>;
  beforeEach(async () => {
    w = await world();
  });

  it('A COMPANY IS MARKED BY THE LEDGER THAT OPENED IT, ON THE STORED RECORD', async () => {
    // RED WHEN `create` stops stamping the stored record from the ledger: a company's list is decided before any viewing key is supplied.
    const made = await w.accounts.create('Acme', SIGNERS, 2, undefined, drawCompanyLabel());
    expect((await w.store.at(made.scope).read((r) => r.getAccount()))!.wiring).toBe(w.ledger.wiring);
  });

  it('AND THE MARKER SURVIVES A RE-SEAL, BECAUSE A DROPPED MARKER READS AS NOT KNOWN', async () => {
    // RED WHEN `sealAccount` stops copying the mark: a field not carried is gone after the next roster edit, for good.
    // The value is put back independently of the path, so a line writing nothing cannot agree with itself.
    const made = await w.accounts.create('Acme', SIGNERS, 2, undefined, drawCompanyLabel());
    w.held.set(made.account.id, made.scope);
    const stored = (await w.store.at(made.scope).read((r) => r.getAccount()))!;
    await w.keptNow.account({ ...stored, wiring: 'chain' });

    const reopened = openAccount((await w.store.at(made.scope).read((r) => r.getAccount()))!, made.viewingKey);
    const resealed = sealAccount(reopened, made.viewingKey, []);
    expect(resealed.wiring).toBe('chain');
  });

  it('the store records which ledgers have written to it, and an unmarked write as unknown', async () => {
    // RED WHEN the row is filled from the running selection rather than the records, or an unmarked write is not noted.
    const made = await w.accounts.create('Acme', SIGNERS, 2, undefined, drawCompanyLabel());
    expect(await writtenBy(w.sql)).toEqual([w.ledger.wiring]);

    /* Another company, with no label of its own: a label is one company's. */
    const { companyLabel: _label, ...stored } = (await w.store.at(made.scope).read((r) => r.getAccount()))!;
    await w.keptNow.account({ ...stored, id: 'acc_older', wiring: null });
    expect(await writtenBy(w.sql)).toEqual([w.ledger.wiring, 'unknown']);
  });

  it('AN EMPTY STORE CLAIMS NOTHING, WHICH IS WHAT A FILE WRITTEN BEFORE MARKING LOOKS LIKE', async () => {
    // RED WHEN the empty store is seeded with the running selection, making every old record read as this ledger's.
    expect(await writtenBy((await freshDatabase()).sql)).toEqual([]);
  });
});

describe('the refusal a selection meets', () => {
  it('RECORDS THIS PRODUCT WRITES TODAY WOULD NOT REFUSE A CHAIN SELECTION', async () => {
    // RED WHEN any write on the product's own creation route stops marking: the gate before a selection moves.
    const w = await world();
    const made = await w.accounts.create('Acme', SIGNERS, 2, undefined, drawCompanyLabel());
    await aRunFiledByADevice(w, made, '2026-08');

    const kept = w.store.at(made.scope);
    const everything = [
      (await kept.read((r) => r.getAccount()))!,
      ...(await kept.read((r) => r.listProposals())),
      ...(await kept.read((r) => r.listRuns()))
    ];
    expect(everything.length).toBeGreaterThan(1);
    expect(everything.every((r) => provenanceOf(r) !== 'unknown')).toBe(true);
    expect(refuseSelectionOverHistory('chain', await writtenBy(w.sql))).toBeNull();
  });

  it('A SINGLE UNRECORDED RECORD REFUSES A CHAIN SELECTION, SO THE GATE ABOVE CAN FAIL', async () => {
    // RED WHEN a rewrite of a record with no marker is not noted; the control for the case above.
    const w = await world();
    const made = await w.accounts.create('Acme', SIGNERS, 2, undefined, drawCompanyLabel());
    w.held.set(made.account.id, made.scope);
    await w.keptNow.account({ ...(await w.store.at(made.scope).read((r) => r.getAccount()))!, wiring: null });

    expect(await writtenBy(w.sql)).toContain('unknown');
    expect(refuseSelectionOverHistory('chain', await writtenBy(w.sql))).not.toBeNull();
  });

  it("AND A COMPANY IS NEVER SHOWN AN UNRECORDED RUN BESIDE A CHAIN'S", async () => {
    // RED WHEN the list rule stops refusing a mixture, or the store stops carrying the markers the rule reads.
    const w = await world();
    const made = await w.accounts.create('Acme', SIGNERS, 2, undefined, drawCompanyLabel());
    const run = await aRunFiledByADevice(w, made, '2026-08');

    // One run this product wrote and one that says nothing about itself, the pair a store carried across ledgers would hold.
    w.held.set(made.account.id, made.scope);
    const kept = (await w.store.at(made.scope).read((r) => r.getRun(run)))!;
    await w.keptNow.run({ ...kept, id: 'run_older', wiring: null });
    await w.keptNow.run({ ...kept, id: 'run_onchain', wiring: 'chain' });

    const verdict = decideList(wiring().name, await w.store.at(made.scope).read((r) => r.listRuns()));
    expect(verdict.listed).toBe(false);
    if (verdict.listed) throw new Error('unreachable');
    expect(verdict.counts.chain).toBe(1);
    expect(verdict.counts.unknown).toBe(1);
  });
});

describe('the marker follows the ledger, not a literal in the write path', () => {
  // With one wiring in existence every case above compares `simulated` with `simulated`; these watch a write path stop asking.
  const worldClaiming = async (word: 'simulated' | 'chain') => {
    /* The double again, and the proxy changes the word it reports and nothing else. */
    const { sql } = await freshDatabase();
    const store = await PostgresStore.open(sql);
    const ledger = claiming(new SimulatedLedger(SimulatedCommitments), word);
    const accounts = new AccountService(store, ledger, SimulatedCommitments);
    return { sql, store, accounts };
  };

  it("A COMPANY OPENED BY A LEDGER CALLING ITSELF A CHAIN IS MARKED AS A CHAIN'S", async () => {
    // RED WHEN: `create` writes the word 'simulated' rather than asking the ledger.
    const w = await worldClaiming('chain');
    const made = await w.accounts.create('Acme', SIGNERS, 2, undefined, drawCompanyLabel());
    expect((await w.store.at(made.scope).read((r) => r.getAccount()))!.wiring).toBe('chain');
    expect(await writtenBy(w.sql)).toEqual(['chain']);
  });
});
