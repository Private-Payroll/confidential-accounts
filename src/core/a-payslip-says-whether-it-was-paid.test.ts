/**
 * Each payslip says "paid", "not yet" or "cannot tell" from what the payee's own device read, and only its payee can open it; runs drawn and raised as a device does, the chain read stood in for.
 */

import { newWords } from 'midnight-identity';
import type { CompanyLabel } from 'midnight-identity/profile/company-label';
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import postgres from 'postgres';
import {
  canonical,
  type Hex,
  newSymmetricKey,
  randomBytes,
  seal,
  toHex,
  unseal,
  unwrapKey,
  utf8,
  wrapKey
} from 'vaults-core/core/crypto.js';
import { SimulatedLedger } from 'vaults-core/core/ledger.js';
import { payslipKeypairForWallet } from 'vaults-core/core/payslip-key.js';
import {
  blindingWithPayslip,
  NotYourPayslip,
  openPayslip,
  payslipDigestOf,
  type SealedPayslip
} from 'vaults-core/core/payslip-open.js';
import { SLIP_BYTES } from 'vaults-core/core/run-drawing.js';
import { legEmployees, openSealedRun, payRecordsOf } from 'vaults-core/core/run-legs.js';
import type { RosterEmployee, SealedRun } from 'vaults-core/core/types.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import type { PayoutTree } from 'vaults-core/midnight/payout-tree.js';
import { buildRetryRun, buildRun, paidMovementOfLeaf, payoutLeafOf } from 'vaults-core/midnight/payout-tree.js';
import { payeeSecretsAt, receiptSecretsAt } from 'vaults-core/midnight/run-keys.js';
import { registryWithTestPrivateForms } from 'vaults-core/testing/assets.js';
import { payeeFor } from 'vaults-core/testing/payees.js';
import { vaultDetails } from 'vaults-core/testing/vault-details.js';
import { type Fetch, fetchMyPayslips, paymentsOnTheChain } from 'vaults-web-shared/my-payslips.js';
import { movementOfPayslip, type PayslipCircuits } from 'vaults-web-shared/payslip-movement.js';
import type { ChainReader } from 'vaults-web-shared/payslip-worker-client.js';
import { describe, expect, it } from 'vitest';

import { CompanyStore } from '../db/company-store.js';
import { PostgresStore } from '../db/postgres-store.js';
import type { CompanyWriteScopeOf } from '../db/scopes.js';
import { deployedAt } from '../testing/an-account-harness.js';
import { freshDatabase } from '../testing/fresh-store.js';
import {
  aLegRaisedHere,
  aRunDrawnHere,
  type CompanyHere,
  payeeHere,
  payingStateOf
} from '../testing/payslips-of-a-run-drawn-here.js';
import { AccountService } from './account-service.js';
import { companyUnderLabel } from './company-address.js';
import { PayrollService } from './payroll.js';

/** The compiled contracts' own circuits, as the device's reader calls them. */
const CIRCUITS: PayslipCircuits = { details: vaultDetails, leafOf: payoutLeafOf, movementOf: paidMovementOfLeaf };
/** Every slip's address taken as confirmed by the payee's wallet; what an unconfirmed one reads is pinned elsewhere. */
const CONFIRMED = () => true;

import { OTHER_TEST_TOKEN, TEST_TOKEN } from 'vaults-core/testing/assets.js';

const ORIGIN = 'https://payroll.example';
/** Inside every window these runs are raised with. */
const NOW = 1_800_000_000;
const CLOSES = 1_800_086_400;
const INDEXER = {
  indexerUri: 'https://indexer.example/api/v4/graphql',
  indexerWsUri: 'wss://indexer.example/api/v4/graphql/ws'
};
const VAULT = toHex(new Uint8Array(32).fill(0xa1));

/** The registry the service pays from here, and so the one the page reads a slip's token from. */
const REGISTRY = registryWithTestPrivateForms();
const harness = async () => {
  const { sql, url } = await freshDatabase();
  const store = await PostgresStore.open(sql);
  const ledger = new SimulatedLedger(MidnightCommitments);
  const accounts = new AccountService(store, ledger, MidnightCommitments);
  const payroll = new PayrollService(store);
  /* The people every company's devices admitted, as their records read. */
  const people: RosterEmployee[] = [];
  /* The scope of every company made here, from the check that made it. */
  const scopes: CompanyWriteScopeOf[] = [];
  return { store, sql, url, ledger, accounts, payroll, people, scopes };
};
type H = Awaited<ReturnType<typeof harness>>;

/** Every run the store keeps, of every company. */
const everyRunKept = async (h: H): Promise<SealedRun[]> =>
  (await Promise.all(h.scopes.map((scope) => h.store.at(scope).read((r) => r.listRuns())))).flat();

const company = async (h: H, name = 'Acme') => {
  const created = await h.accounts.create(
    name,
    [{ name: 'Ada', role: 'admin' as const }],
    1,
    undefined,
    drawCompanyLabel()
  );
  h.scopes.push(created.scope);
  const rec = await h.accounts.require(created.scope);
  await deployedAt(h, created.scope, { addressSource: 'chain' });
  return {
    accountId: created.account.id,
    scope: created.scope,
    viewingKey: created.viewingKey,
    by: created.secrets[0]!.signerId,
    address: String(rec.contractAddress).toLowerCase(),
    label: rec.companyLabel!,
    here: {
      accountId: created.account.id,
      viewingKey: created.viewingKey as Hex,
      label: rec.companyLabel! as CompanyLabel,
      registry: REGISTRY,
      ...payingStateOf((await h.ledger.fetch(created.account.id, 0))!.sealedState, created.viewingKey as Hex)
    } satisfies CompanyHere
  };
};
type C = Awaited<ReturnType<typeof company>>;

let people = 0;

/** Admitted on the company's device, with whatever public key their code named, worked out from `keyFrom`. */
const hireHereWithKey = (h: H, c: C, who: string, publicKey: Hex, keyFrom: string, asset = TEST_TOKEN) => {
  people += 1;
  const person = payeeHere(c.here, {
    name: who,
    email: `${who.toLowerCase()}${people}@acme.example`,
    asset,
    baseAmount: 100_00n,
    address: payeeFor(people.toString(16).padStart(2, '0').repeat(32), 'undeployed'),
    payslipKey: publicKey,
    keyFrom
  });
  h.people.push(person);
  return person.id;
};
const hireHere = (h: H, c: C, who: string, asset = TEST_TOKEN) => {
  const keys = payslipKeypairForWallet(newWords(), c.label, ORIGIN);
  return { id: hireHereWithKey(h, c, who, keys.publicKey, c.label, asset), keys };
};
/** The company's account now, which a run drawn or a leg raised names. */
const accountNow = async (h: H, c: C): Promise<string | null> =>
  (await companyUnderLabel(h.store, c.label))?.account ?? null;
/** The period's run, drawn on a signer's device over the people it admitted; its id. */
const drawHere = async (h: H, c: C, period: string): Promise<string> =>
  aRunDrawnHere(
    h.store.at(c.scope),
    c.here,
    period,
    h.people.filter((p) => p.accountId === c.accountId),
    await accountNow(h, c)
  );
/** One leg of a run already drawn, raised as a signer's device raises it, with real material. */
const raiseLegHere = async (h: H, c: C, runId: string, asset?: string): Promise<PayoutTree> =>
  aLegRaisedHere(h.store.at(c.scope), c.here, runId, h.people, {
    ...(asset === undefined ? {} : { asset }),
    opensAt: BigInt(NOW),
    closesAt: BigInt(CLOSES),
    vault: VAULT,
    account: await accountNow(h, c)
  });
/** The period's run, drawn and raised on a signer's device. */
const raiseHere = async (h: H, c: C, period: string): Promise<{ runId: string; material: PayoutTree }> => {
  const runId = await drawHere(h, c, period);
  return { runId, material: await raiseLegHere(h, c, runId) };
};

/** The months this file's runs are drawn for, newest first, which is how a payee's page asks for them. */
const PERIODS = ['2026-09', '2026-08', '2026-07'] as const;

/** What a payee's device does: asks for every slip of the company's months, newest first, and keeps those its key opens. */
const slipsOf = async (
  h: H,
  label: string,
  secret: Hex,
  periods: readonly string[] = PERIODS
): Promise<SealedPayslip[]> =>
  (await Promise.all(periods.map((period) => h.payroll.payslipsOf(label, period)))).flat().filter((s) => {
    try {
      openPayslip(s, secret);
      return true;
    } catch (e) {
      if (!(e instanceof NotYourPayslip)) throw e;
      return false;
    }
  });

/** What the device read at one company address: its completed payments, or `null` when it could not read. */
type Record = (company: string) => Hex[] | null;

// The wire as the page meets it: slips from the service's own `payslipsOf`, `serviceSays` a list of completed payments
// the contract does not hold, `paid` what the device's own read answers; every request and read is kept.
type Wired = Fetch & { reader: ChainReader; reads: { company: string; movements: Hex[] }[] };
const wire = (h: H, paid: Record, opts: { everyCompany?: boolean; serviceSays?: Hex[] } = {}) => {
  const seen: { url: string; body: string; init: RequestInit | undefined }[] = [];
  const reads: Wired['reads'] = [];
  const reader: ChainReader = {
    recorded: async (indexer, at, payments) => {
      expect(indexer).toEqual(INDEXER);
      /* What the device's worker does: each payment's recorded value, built with the contracts' own circuits. */
      const movements = payments.map((p) => movementOfPayslip(CIRCUITS, p));
      reads.push({ company: at, movements });
      const list = paid(at);
      if (list === null) return null;
      const held = new Set(list.map((m) => m.toLowerCase()));
      return movements.map((m) => held.has(m.toLowerCase()));
    }
  };
  const fetcher: Fetch = async (url, init) => {
    const body = init?.body ? String(init.body) : '';
    seen.push({ url, body, init });
    if (url.startsWith('/api/payslips?')) {
      const q = new URLSearchParams(url.slice('/api/payslips?'.length));
      const period = q.get('period')!;
      const labels = opts.everyCompany
        ? [
            ...new Set(
              (await Promise.all(h.scopes.map((scope) => h.store.at(scope).read((r) => r.getAccount()))))
                .map((a) => a?.companyLabel)
                .filter((l) => typeof l === 'string')
                .map(String)
            )
          ]
        : [q.get('company')!];
      return new Response(
        JSON.stringify((await Promise.all(labels.map((l) => h.payroll.payslipsOf(l, period)))).flat())
      );
    }
    if (url.startsWith('/api/payslips/paid?')) {
      /* The service's word. RED WHEN the page believes it. */
      return new Response(JSON.stringify({ known: true, movements: opts.serviceSays ?? [] }));
    }
    return new Response('{}', { status: 404 });
  };
  return { fetcher: Object.assign(fetcher, { reader, reads }) as Wired, seen, reads };
};

const listOf =
  (movements: Hex[]): Record =>
  () =>
    movements;

/** What the page shows for each of this person's slips, by period, read at `now`. */
const shown = async (
  fetcher: Wired,
  keys: { secret: Hex; publicKey: Hex },
  from: C,
  now = NOW,
  /* The accounts the payee's wallet read the label off; left out, the account the company has now. */
  openedFor: string[] = [from.address]
) => {
  const opened = [];
  for (const period of PERIODS) opened.push(...(await fetchMyPayslips(keys, from.label, period, fetcher)).opened);
  const chain = await paymentsOnTheChain(opened, fetcher.reader, INDEXER, CONFIRMED, now, REGISTRY, openedFor);
  return Object.fromEntries(opened.map((s) => [s.period, chain.get(s)]));
};

describe('each payslip says whether it was paid, from the chain', () => {
  it('A PAID PAYSLIP READS "RECORDED AS PAID", AN UNPAID ONE "NOT YET" - WHATEVER THE SERVICE SAYS', async () => {
    const h = await harness();
    const c = await company(h);
    const dana = hireHere(h, c, 'Dana');
    const eli = hireHere(h, c, 'Eli');
    const { material } = await raiseHere(h, c, '2026-08');
    /* Dana is first on the leg and Eli second, which is the order the leaves are in. */
    const paidDana = paidMovementOfLeaf(material.leaves[0]!);
    const { fetcher } = wire(h, listOf([toHex(randomBytes(32)), paidDana.toUpperCase()]), {
      serviceSays: [paidDana, paidMovementOfLeaf(material.leaves[1]!)]
    });
    // RED WHEN the receipt is sealed with another person's leaf, or the page looks for other than its own recorded value.
    expect(await shown(fetcher, dana.keys, c)).toEqual({ '2026-08': 'paid' });
    // RED WHEN the page takes the service's list of completed payments: Eli would read paid for a payment the contract does not hold.
    expect(await shown(fetcher, eli.keys, c)).toEqual({ '2026-08': 'not-yet' });
  });

  it('A CHAIN THAT COULD NOT BE READ READS "CANNOT TELL", NEVER "NOT YET"', async () => {
    const h = await harness();
    const c = await company(h);
    const dana = hireHere(h, c, 'Dana');
    await raiseHere(h, c, '2026-08');
    const unreadable: [string, Record][] = [
      ['the contract could not be read', () => null],
      [
        'the reader failed',
        () => {
          throw new TypeError('failed to fetch');
        }
      ]
    ];
    for (const [why, answer] of unreadable) {
      const { fetcher } = wire(h, answer);
      /* RED WHEN any of these is read as an empty list of completed payments. */
      expect(await shown(fetcher, dana.keys, c), why).toEqual({ '2026-08': 'cannot-tell' });
    }
    /* A reader that answers for a different number of payments than it was asked about. */
    const { fetcher } = wire(h, listOf([]));
    const short: ChainReader = { recorded: async () => [] };
    const mine = await fetchMyPayslips(dana.keys, c.label, '2026-08', fetcher);
    expect(
      (await paymentsOnTheChain(mine.opened, short, INDEXER, CONFIRMED, NOW, REGISTRY, [c.address])).get(
        mine.opened[0]!
      )
    ).toBe('cannot-tell');
    // RED WHEN a wallet that named no indexer, or a page with no reader, reads as not paid: nothing was read at all.
    expect(
      (await paymentsOnTheChain(mine.opened, fetcher.reader, null, CONFIRMED, NOW, REGISTRY, [c.address])).get(
        mine.opened[0]!
      )
    ).toBe('cannot-tell');
    expect(
      (await paymentsOnTheChain(mine.opened, null, INDEXER, CONFIRMED, NOW, REGISTRY, [c.address])).get(mine.opened[0]!)
    ).toBe('cannot-tell');
    expect(fetcher.reads).toEqual([]);
  });

  it('A RECEIPT THAT NAMES NO COMPANY ADDRESS READS "CANNOT TELL"', async () => {
    const h = await harness();
    const c = await company(h);
    const dana = hireHere(h, c, 'Dana');
    await raiseHere(h, c, '2026-08');
    const { fetcher, seen } = wire(h, listOf([]));
    const [slip] = (await fetchMyPayslips(dana.keys, c.label, '2026-08', fetcher)).opened;
    /* The run was raised while the company had no address to read the record at. */
    const noAddress = { ...slip!, receipt: { ...slip!.receipt!, company: null } };
    /* RED WHEN a receipt with nowhere to ask reads as not paid. */
    expect(
      (await paymentsOnTheChain([noAddress], fetcher.reader, INDEXER, CONFIRMED, NOW, REGISTRY, [c.address])).get(
        noAddress
      )
    ).toBe('cannot-tell');
    expect(fetcher.reads).toEqual([]);
    expect(seen.some((r) => r.url.startsWith('/api/payslips/paid'))).toBe(false);
  });

  it("TWO COMPANIES' SLIPS OF ONE RUN ID EACH READ THEIR OWN COMPANY'S ANSWER", async () => {
    const h = await harness();
    const c = await company(h);
    const other = await company(h, 'Globex');
    const dana = hireHere(h, c, 'Dana');
    const { material } = await raiseHere(h, c, '2026-08');
    /* The payment is recorded at the first company's account only; the payee's wallet opened both. */
    const paidAt = paidMovementOfLeaf(material.leaves[0]!);
    const { fetcher } = wire(h, (at) => (at === c.address ? [paidAt] : []));
    const [slip] = (await fetchMyPayslips(dana.keys, c.label, '2026-08', fetcher)).opened;
    /* Another company copies the run id onto a slip of its own, naming its own account. */
    const copied = {
      ...slip!,
      issuedBy: other.label,
      receipt: { ...slip!.receipt!, label: other.label, company: other.address }
    };
    const read = await paymentsOnTheChain([slip!, copied], fetcher.reader, INDEXER, CONFIRMED, NOW, REGISTRY, [
      c.address,
      other.address
    ]);
    /* RED WHEN the answers are keyed by run id alone: one company's answer is read for the other's slip. */
    expect([read.size, read.get(slip!), read.get(copied)]).toEqual([2, 'paid', 'not-yet']);
    expect(fetcher.reads.map((r) => r.company).sort()).toEqual([c.address, other.address].sort());
  });

  it('A RECEIPT ANSWERS ONLY FOR THE SLIP IT WAS SEALED WITH', async () => {
    const h = await harness();
    const c = await company(h);
    const dana = hireHere(h, c, 'Dana');
    await raiseHere(h, c, '2026-08');
    await raiseHere(h, c, '2026-09');
    const [sep, aug] = await slipsOf(h, c.label, dana.keys.secret);
    expect(openPayslip(aug!, dana.keys.secret).receipt?.runId).toBe(aug!.runId);
    // The service moves August's receipt onto September's slip. RED WHEN the receipt is not bound to its run.
    const swapped = { ...sep!, receipt: aug!.receipt };
    expect(openPayslip(swapped, dana.keys.secret).receipt).toBeNull();
    expect(openPayslip(sep!, dana.keys.secret).receipt?.runId).toBe(sep!.runId);
  });

  it('A SLIP NOT YET RAISED CARRIES A RECEIPT THAT NAMES NO PAYMENT, AND ASKS NOTHING', async () => {
    const h = await harness();
    const c = await company(h);
    const dana = hireHere(h, c, 'Dana');
    await drawHere(h, c, '2026-08');
    const { fetcher, seen } = wire(h, listOf([]));
    const mine = await fetchMyPayslips(dana.keys, c.label, '2026-08', fetcher);
    /* RED WHEN a draft goes out with no receipt, which tells the store its leg is not raised. */
    expect(mine.sealed[0]!.receipt).not.toBeNull();
    expect(mine.opened[0]!.receipt).toBeNull();
    expect(
      (await paymentsOnTheChain(mine.opened, fetcher.reader, INDEXER, CONFIRMED, NOW, REGISTRY, [c.address])).size
    ).toBe(0);
    expect(fetcher.reads).toEqual([]);
    expect(seen.some((r) => r.url.startsWith('/api/payslips/paid'))).toBe(false);
  });
});

describe('nothing the page sends names which payment it opened', () => {
  it('NO REQUEST CARRIES THE LEAF, THE RECORDED VALUE OR THE SECRET', async () => {
    const h = await harness();
    const c = await company(h);
    const dana = hireHere(h, c, 'Dana');
    hireHere(h, c, 'Eli');
    const { material } = await raiseHere(h, c, '2026-08');
    const { fetcher, seen } = wire(h, listOf([paidMovementOfLeaf(material.leaves[0]!)]));
    expect(await shown(fetcher, dana.keys, c)).toEqual({ '2026-08': 'paid' });

    const secretsOf = material.leaves.flatMap((l) => [l, paidMovementOfLeaf(l)]);
    expect(seen.length).toBeGreaterThan(0);
    for (const r of seen) {
      const said = (r.url + ' ' + r.body + ' ' + JSON.stringify(r.init?.headers ?? {})).toLowerCase();
      // The sign-in rides on every request, to this page's own origin only. RED WHEN it is sent to any origin, or left off.
      expect(r.init?.credentials, r.url).toBe('same-origin');
      /* RED WHEN the page asks about its own payment by its leaf or its recorded value. */
      for (const s of secretsOf) expect(said, r.url).not.toContain(s.toLowerCase());
      expect(said).not.toContain(dana.keys.secret.toLowerCase());
    }
    // RED WHEN the page asks the service whether anything was paid: it reads the contract on this device, by the company's address.
    expect(seen.filter((r) => r.url.startsWith('/api/payslips/paid'))).toEqual([]);
    expect(fetcher.reads.map((r) => r.company)).toEqual([c.address]);
    /* And the receipt reaches the service only as ciphertext. */
    const stored = JSON.stringify(await everyRunKept(h));
    for (const s of secretsOf) expect(stored).not.toContain(s.toLowerCase());
  });
});

describe('a company cannot put a payslip on the page of somebody who did not accept it', () => {
  it("A SLIP SEALED TO A STRANGER'S KEY IS NOT SENT AS THE COMPANY'S THEY ASKED FOR, AND NOT SHOWN IF IT IS", async () => {
    const h = await harness();
    const acme = await company(h, 'Acme');
    const dana = hireHere(h, acme, 'Dana');
    await drawHere(h, acme, '2026-08');

    // Another company learns Dana's payslip key for Acme and admits a record carrying it, sealing the handover to its own inbox.
    const other = await company(h, 'Other');
    hireHereWithKey(h, other, 'Dana', dana.keys.publicKey, other.label);
    await drawHere(h, other, '2026-09');
    /* The control: its slip really is sealed to Dana's key and opens with it. */
    expect(
      (await slipsOf(h, other.label, dana.keys.secret)).map((s) => openPayslip(s, dana.keys.secret).payslip.period)
    ).toEqual(['2026-09']);

    /* RED WHEN the service sends another company's slips as the company asked for. */
    expect((await slipsOf(h, acme.label, dana.keys.secret)).map((s) => s.period)).toEqual(['2026-08']);
    expect(await h.payroll.payslipsOf(acme.label, '2026-09')).toEqual([]);
    const honest = wire(h, listOf([]));
    expect(Object.keys(await shown(honest.fetcher, dana.keys, acme))).toEqual(['2026-08']);

    // A company claiming Dana's key came from Acme's label is stopped at admission, which the device admission tests hold.
    expect(Object.keys(await shown(honest.fetcher, dana.keys, acme))).toEqual(['2026-08']);

    /* And a service that sends it anyway: RED WHEN the page shows a slip naming another company. */
    const careless = wire(h, listOf([]), { everyCompany: true });
    const august = await fetchMyPayslips(dana.keys, acme.label, '2026-08', careless.fetcher);
    expect(august.opened.map((s) => s.period)).toEqual(['2026-08']);
    const september = await fetchMyPayslips(dana.keys, acme.label, '2026-09', careless.fetcher);
    expect(september.opened).toEqual([]);
    expect(september.refused).toBe(1);
  });
});

describe("a company's month is every slip of its own runs for that month, and nothing says whose", () => {
  it("ONE COMPANY'S MONTH OUT OF MANY: ITS OWN SLIPS ONLY, AND NOTHING BESIDE A SLIP NAMES A PERSON, A KEY OR A LABEL", async () => {
    const h = await harness();
    const companies: C[] = [];
    for (let i = 0; i < 12; i++) companies.push(await company(h, `Co ${i}`));
    for (const c of companies) {
      hireHere(h, c, 'Someone');
      await drawHere(h, c, '2026-07');
    }
    const target = companies[5]!;
    const dana = hireHere(h, target, 'Dana');
    await drawHere(h, target, '2026-08');
    await drawHere(h, target, '2026-09');
    /* RED WHEN another company's slips, or another month's, are sent as this company's month. */
    expect(await h.payroll.payslipsOf(target.label, '2026-07')).toHaveLength(1);
    expect(await h.payroll.payslipsOf(target.label, '2026-08')).toHaveLength(2);
    expect((await slipsOf(h, target.label, dana.keys.secret)).map((s) => s.period)).toEqual(['2026-09', '2026-08']);
    expect(await slipsOf(h, companies[4]!.label, dana.keys.secret)).toEqual([]);
    /* RED WHEN anything the service keeps or sends of a slip names its person, its key or its label. */
    const kept = JSON.stringify(await everyRunKept(h)).toLowerCase();
    const sent = JSON.stringify(
      await Promise.all(PERIODS.map((p) => h.payroll.payslipsOf(target.label, p)))
    ).toLowerCase();
    for (const v of [dana.id, dana.keys.publicKey, target.label]) {
      expect(kept).not.toContain(v.toLowerCase());
      expect(sent).not.toContain(v.toLowerCase());
    }
    expect(await h.payroll.payslipAddressesOf(target.label)).toEqual([
      { label: target.label, account: target.address }
    ]);
  });

  it('A COMPANY THAT MOVES IS FOUND BY ITS LABEL AT ITS ACCOUNT NOW, AND A STORE OPENED AGAIN ANSWERS THE SAME', async () => {
    const h = await harness();
    const c = await company(h);
    const dana = hireHere(h, c, 'Dana');
    await drawHere(h, c, '2026-08');
    expect(await h.payroll.payslipAddressesOf(c.label)).toEqual([{ label: c.label, account: c.address }]);
    const moved = 'cd'.repeat(32);
    await deployedAt(h, c.scope, { contractAddress: moved });
    /* RED WHEN the lookup answers with the account the company had before. */
    expect(await h.payroll.payslipAddressesOf(c.label)).toEqual([{ label: c.label, account: moved }]);
    /* RED WHEN an account's address finds a company: the lookup is by label alone. */
    expect(await h.payroll.payslipAddressesOf(moved)).toEqual([]);
    expect(await h.payroll.payslipAddressesOf(c.address)).toEqual([]);
    /* The slip sealed before the move is still the company's month. */
    expect((await slipsOf(h, c.label, dana.keys.secret)).map((s) => s.period)).toEqual(['2026-08']);
    /* A store opened again on its own pool answers from what the database keeps, not from what the first one held. */
    const pool = postgres(h.url, { max: 1, onnotice: () => undefined });
    try {
      const again = await PostgresStore.open(pool);
      expect(await again.runsUnderLabel(c.label, '2026-08')).toHaveLength(1);
      expect(await again.accountUnderLabel(c.label)).toEqual(await again.at(c.scope).read((r) => r.deployOf()));
      expect(await (await CompanyStore.open(pool)).companyOfLabel(c.label)).toBe(c.accountId);
    } finally {
      await pool.end();
    }
  });
});

describe('a payment that can no longer be made does not say "not yet"', () => {
  it('PAST THE END OF ITS WINDOW, AN UNRECORDED PAYMENT READS "CANNOT TELL"', async () => {
    const h = await harness();
    const c = await company(h);
    const dana = hireHere(h, c, 'Dana');
    await raiseHere(h, c, '2026-08');
    const { fetcher } = wire(h, listOf([]));
    const [slip] = (await fetchMyPayslips(dana.keys, c.label, '2026-08', fetcher)).opened;
    /* The receipt carries the end of the window it can be paid in, sealed with it. */
    expect(slip!.receipt!.until).toBe(CLOSES);
    expect(await shown(fetcher, dana.keys, c, CLOSES - 1)).toEqual({ '2026-08': 'not-yet' });
    // RED WHEN a payment nothing can still make reads "not yet" for good: the window has closed and no retry names Dana.
    expect(await shown(fetcher, dana.keys, c, CLOSES)).toEqual({ '2026-08': 'cannot-tell' });
    /* A receipt that does not say when its window ends is never "not yet" either. */
    const noWindow = { ...slip!, receipt: { ...slip!.receipt!, until: null } };
    expect(
      (await paymentsOnTheChain([noWindow], fetcher.reader, INDEXER, CONFIRMED, NOW, REGISTRY, [c.address])).get(
        noWindow
      )
    ).toBe('cannot-tell');
  });
});

describe('what a payslip names cannot be changed by whoever holds the store', () => {
  it("A COMPANY LABEL A SERVICE WRITES BESIDE THE SEAL IS IGNORED, AND ANOTHER COMPANY'S SLIP SENT AS ONE ASKED FOR IS REFUSED", async () => {
    const h = await harness();
    const acme = await company(h, 'Acme');
    const dana = hireHere(h, acme, 'Dana');
    await drawHere(h, acme, '2026-08');
    const [real] = await slipsOf(h, acme.label, dana.keys.secret);
    expect(openPayslip(real!, dana.keys.secret).issuedBy).toBe(acme.label);
    // The slip was sealed naming Acme; a service writes another label beside it. RED WHEN the page believes anything beside the seal.
    const other = 'co_' + 'ef'.repeat(32);
    const relabelled = { ...real!, issuedBy: other };
    expect(openPayslip(relabelled, dana.keys.secret).issuedBy).toBe(acme.label);
    /* A service that sends Acme's slips, labelled beside the seal, when asked for the other company's. */
    const w = wire(h, listOf([])).fetcher;
    const liar: Fetch = async (url, init) => {
      if (!url.startsWith('/api/payslips?')) return w(url, init);
      const answered = await w(url.replace(encodeURIComponent(other), encodeURIComponent(acme.label)), init);
      return new Response(JSON.stringify((await answered.json()).map((p: typeof real) => ({ ...p, issuedBy: other }))));
    };
    /* Asked for the other company's slips, the page refuses Acme's slip sent as one. */
    const mine = await fetchMyPayslips(dana.keys, other, '2026-08', liar);
    expect(mine.opened).toEqual([]);
    expect(mine.refused).toBe(1);
  });

  it('A RECEIPT FROM A COMPANY WITH NO ADDRESS IS THE SAME LENGTH AS ONE FROM A COMPANY WITH ONE', async () => {
    const h = await harness();
    const c = await company(h);
    const dana = hireHere(h, c, 'Dana');
    const a = await drawHere(h, c, '2026-08');
    /* The same company, for a while with no address to read a record at. */
    await deployedAt(h, c.scope, { contractAddress: 'none yet' });
    const b = await drawHere(h, c, '2026-09');
    const lengthOf = async (runId: string) =>
      (await h.store.at(c.scope).read((r) => r.getRun(runId)))!.payslips.map((p) => JSON.stringify(p.receipt).length);
    // RED WHEN a receipt naming no company is written shorter: the store could tell which receipts point at no record.
    expect(await lengthOf(b)).toEqual(await lengthOf(a));
    // Raised there, the receipt opens to one naming no company and says it cannot tell. RED WHEN the stand-in is read as an address.
    await raiseLegHere(h, c, b);
    expect(await lengthOf(b)).toEqual(await lengthOf(a));
    const { fetcher } = wire(h, listOf([]));
    const sep = (await slipsOf(h, c.label, dana.keys.secret)).find((p) => p.runId === b)!;
    const opened = openPayslip(sep, dana.keys.secret);
    expect(opened.receipt).not.toBeNull();
    expect(opened.receipt!.company).toBeNull();
    expect(
      (await paymentsOnTheChain([opened], fetcher.reader, INDEXER, CONFIRMED, NOW, REGISTRY, [c.address])).get(opened)
    ).toBe('cannot-tell');
    expect(fetcher.reads).toEqual([]);
  });
});

describe('the device builds the value it looks for from what the payee holds, and a forged receipt or slip reads "not yet"', () => {
  /** A receipt as sealed, opened to its plain text: every field it carries, and nothing parsed away. */
  const receiptText = async (h: H, who: { keys: { secret: Hex; publicKey: Hex } }, from: string): Promise<string> => {
    const [sealed] = await slipsOf(h, from, who.keys.secret);
    const r = sealed!.receipt!;
    return unseal(r.sealed, unwrapKey(r.wrapped, who.keys.secret));
  };

  it('A RECEIPT NAMING A PAID COLLEAGUE\'S NONCE AND BLINDING READS "NOT YET"', async () => {
    const h = await harness();
    const c = await company(h);
    const dana = hireHere(h, c, 'Dana');
    const eli = hireHere(h, c, 'Eli');
    const { material } = await raiseHere(h, c, '2026-08');
    /* Eli, second on the leg, was paid. Dana was not. */
    const { fetcher } = wire(h, listOf([paidMovementOfLeaf(material.leaves[1]!)]));
    const [danas] = (await fetchMyPayslips(dana.keys, c.label, '2026-08', fetcher)).opened;
    const [elis] = (await fetchMyPayslips(eli.keys, c.label, '2026-08', fetcher)).opened;
    /* The control: Eli's own slip, with his own receipt, reads paid. */
    expect(
      (await paymentsOnTheChain([elis!], fetcher.reader, INDEXER, CONFIRMED, NOW, REGISTRY, [c.address])).get(elis!)
    ).toBe('paid');
    // The service seals Eli's secrets onto Dana's slip. RED WHEN what the page looks for does not bind the payee's own address.
    const forged = {
      ...danas!,
      receipt: { ...danas!.receipt!, nonce: elis!.receipt!.nonce, blinding: elis!.receipt!.blinding }
    };
    expect(
      (await paymentsOnTheChain([forged], fetcher.reader, INDEXER, CONFIRMED, NOW, REGISTRY, [c.address])).get(forged)
    ).toBe('not-yet');
  });

  it('A FORGED AMOUNT OR TOKEN READS "NOT YET", NEVER "RECORDED AS PAID"', async () => {
    const h = await harness();
    const c = await company(h);
    const dana = hireHere(h, c, 'Dana');
    const { material } = await raiseHere(h, c, '2026-08');
    const { fetcher } = wire(h, listOf([paidMovementOfLeaf(material.leaves[0]!)]));
    const [slip] = (await fetchMyPayslips(dana.keys, c.label, '2026-08', fetcher)).opened;
    const read = async (s: typeof slip) =>
      (await paymentsOnTheChain([s!], fetcher.reader, INDEXER, CONFIRMED, NOW, REGISTRY, [c.address])).get(s!);
    expect(await read(slip)).toBe('paid');
    /* RED WHEN the amount is left out of what the device builds: a slip saying more reads paid. */
    expect(await read({ ...slip!, payslip: { ...slip!.payslip, amount: slip!.payslip.amount + 1n } })).toBe('not-yet');
    /* RED WHEN the token is left out: a slip naming another asset reads paid. */
    expect(await read({ ...slip!, payslip: { ...slip!.payslip, asset: OTHER_TEST_TOKEN } })).toBe('not-yet');
  });

  it('A SLIP WHOSE ADDRESS THE WALLET DID NOT CONFIRM READS "CANNOT TELL" AND ASKS NOTHING', async () => {
    const h = await harness();
    const c = await company(h);
    const dana = hireHere(h, c, 'Dana');
    const { material } = await raiseHere(h, c, '2026-08');
    for (const recorded of [[paidMovementOfLeaf(material.leaves[0]!)], []]) {
      const { fetcher } = wire(h, listOf(recorded));
      const [slip] = (await fetchMyPayslips(dana.keys, c.label, '2026-08', fetcher)).opened;
      /* RED WHEN an unconfirmed address is asked about: it reads paid, or "not yet". */
      expect(
        (await paymentsOnTheChain([slip!], fetcher.reader, INDEXER, () => false, NOW, REGISTRY, [c.address])).get(slip!)
      ).toBe('cannot-tell');
      /* A confirmation that throws is no confirmation. */
      expect(
        (
          await paymentsOnTheChain(
            [slip!],
            fetcher.reader,
            INDEXER,
            () => {
              throw new Error('x');
            },
            NOW,
            REGISTRY,
            [c.address]
          )
        ).get(slip!)
      ).toBe('cannot-tell');
      expect(fetcher.reads).toEqual([]);
    }
  });

  it('EVERY RECEIPT IS ONE LENGTH AND CARRIES A NONCE AND A BLINDING, NEVER A SALT, A PATH OR A LEAF', async () => {
    const h = await harness();
    const c = await company(h);
    const dana = hireHere(h, c, 'Dana');
    const eli = hireHere(h, c, 'Eli');
    const { material } = await raiseHere(h, c, '2026-08');
    await drawHere(h, c, '2026-09');
    const lengths = (await everyRunKept(h)).flatMap((r) => r.payslips.map((p) => JSON.stringify(p.receipt).length));
    /* RED WHEN a raised receipt and a stand-in differ in length. */
    expect(new Set(lengths).size).toBe(1);
    const text = await receiptText(h, dana, c.label);
    /* RED WHEN a field is added to the receipt, or the old leaf and value come back. */
    expect(Object.keys(JSON.parse(text)).sort()).toEqual(['blinding', 'company', 'label', 'nonce', 'runId', 'until']);
    /* RED WHEN a leaf of the leg, or the value recorded when it is paid, reaches the receipt. */
    for (const leaf of material.leaves) {
      for (const v of [leaf, paidMovementOfLeaf(leaf)]) {
        expect(text.toLowerCase()).not.toContain(v.toLowerCase());
        expect((await receiptText(h, eli, c.label)).toLowerCase()).not.toContain(v.toLowerCase());
      }
    }
  });
});

describe("each payment carries its payslip's fingerprint, which only the payslip's holder can check", () => {
  /** A slip as the drawing device seals it: the canonical text padded to one length, under a fresh key wrapped to `to`. */
  const slipSealedTo = (contents: object, to: Hex): Pick<SealedPayslip, 'slip' | 'wrapped'> => {
    const text = canonical(contents);
    const key = newSymmetricKey();
    return { slip: seal(text + ' '.repeat(SLIP_BYTES - utf8(text).length), key), wrapped: wrapKey(key, to) };
  };

  it('A RUN REBUILT FROM ITS SEALED RECORD GIVES THE SAME ROOT, EACH LEAF HOLDING ITS PAYSLIP DIGEST', async () => {
    const h = await harness();
    const c = await company(h);
    const dana = hireHere(h, c, 'Dana');
    hireHere(h, c, 'Eli');
    const { runId, material } = await raiseHere(h, c, '2026-08');
    const run = openSealedRun((await h.store.at(c.scope).read((r) => r.getRun(runId)))!, c.here.viewingKey);
    const [leg, payout] = Object.entries(run.payout!)[0]!;
    const identity = { accountId: c.accountId, runId: payout.runId, payKeyEpoch: payout.payKeyEpoch };
    const rootOf = (records: typeof payout.records) =>
      buildRun(identity, payout.facts, vaultDetails, { key: c.here.payKey, records: [...records!] }, TEST_TOKEN).tree
        .root;
    // RED WHEN the digests are not kept in the run's record: an approver's rebuild gives another root.
    expect(rootOf(payout.records)).toBe(material.root);
    expect(rootOf(payRecordsOf(run, legEmployees(run, leg)))).toBe(material.root);
    // RED WHEN a digest is not the one of the text sealed in its payee's slip.
    const [sealed] = await slipsOf(h, c.label, dana.keys.secret);
    const text = unseal(sealed!.slip, unwrapKey(sealed!.wrapped, dana.keys.secret));
    expect(payout.records![0]!.payslipDigest).toBe(payslipDigestOf(text));
    // RED WHEN the leaves do not depend on the payslips' digests.
    expect(rootOf(payout.records!.map(({ payslipDigest: _d, ...rest }) => rest))).not.toBe(material.root);
  });

  it('A SLIP THE STORE SWAPS FOR ANOTHER, SEALED TO THE SAME PAYEE BESIDE THE SAME RECEIPT, READS "NOT YET"', async () => {
    const h = await harness();
    const c = await company(h);
    const dana = hireHere(h, c, 'Dana');
    const { material } = await raiseHere(h, c, '2026-08');
    const { fetcher } = wire(h, listOf([paidMovementOfLeaf(material.leaves[0]!)]));
    const read = async (s: SealedPayslip) => {
      const opened = openPayslip(s, dana.keys.secret);
      return (await paymentsOnTheChain([opened], fetcher.reader, INDEXER, CONFIRMED, NOW, REGISTRY, [c.address])).get(
        opened
      );
    };
    const [sealed] = await slipsOf(h, c.label, dana.keys.secret);
    expect(await read(sealed!)).toBe('paid');
    // RED WHEN the blinding is not folded with the slip: one with the same pay and one word changed reads paid.
    const { payslip } = openPayslip(sealed!, dana.keys.secret);
    expect(await read({ ...sealed!, ...slipSealedTo({ ...payslip, name: 'Mallory' }, dana.keys.publicKey) })).toBe(
      'not-yet'
    );
  });

  it("A PAYEE WITH NO PAYSLIP IS PAID AT THE RECEIPT'S BLINDING; ONE WITH A SLIP AT IT FOLDED WITH THE SLIP'S DIGEST", () => {
    const identity = { accountId: 'acc_a', runId: 'run_a:leg', payKeyEpoch: 0 };
    const digest = toHex(randomBytes(32));
    const records = [
      { person: 'emp_a', month: '2026-08', kind: 'salary', occurrence: 0 },
      { person: 'emp_b', month: '2026-08', kind: 'salary', occurrence: 0, payslipDigest: digest }
    ];
    const pay = { key: toHex(randomBytes(32)), records };
    const [bare, slipped] = payeeSecretsAt(identity, pay, [0, 1]);
    const [bareReceipt, slippedReceipt] = receiptSecretsAt(identity, pay, [0, 1]);
    // RED WHEN a payee with no slip is folded with anything, or the receipt carries the folded blinding.
    expect(bare).toEqual(bareReceipt);
    expect(slipped!.nonce).toBe(slippedReceipt!.nonce);
    // RED WHEN the digest is left out of the leaf's blinding.
    expect(slipped!.blinding).toBe(blindingWithPayslip(slippedReceipt!.blinding, digest));
    expect(slipped!.blinding).not.toBe(slippedReceipt!.blinding);
    // RED WHEN a digest that is not 32 bytes of lower-case hex is folded in.
    expect(() => payeeSecretsAt(identity, { ...pay, records: [{ ...records[1]!, payslipDigest: 'AB' }] }, [0])).toThrow(
      /payslip digest/
    );
  });

  it("A RETRY RAISED UNDER A NEWER PAY KEY FOLDS EACH PAYEE'S PAYSLIP DIGEST INTO THE PAYOUT BLINDING AS THE LEG DID", () => {
    const identity = { accountId: 'acc_a', runId: 'run_a:leg', payKeyEpoch: 0 };
    const facts = [1, 2, 3].map((i) => ({
      payee: payeeFor(toHex(new Uint8Array(32).fill(i)), 'undeployed'),
      token: TEST_TOKEN,
      amount: BigInt(i * 1_000)
    }));
    const digests = facts.map(() => toHex(randomBytes(32)));
    const records = digests.map((payslipDigest, i) => ({
      person: `emp_${i}`,
      month: '2026-08',
      kind: 'salary',
      occurrence: 0,
      payslipDigest
    }));
    const newer = { payKeyEpoch: 1, key: toHex(randomBytes(32)), detailsOf: vaultDetails };
    const original = buildRun(identity, facts, vaultDetails, { key: toHex(randomBytes(32)), records }, TEST_TOKEN);
    const retry = buildRetryRun(original, [2, 0], newer);
    const underNewer = { ...identity, payKeyEpoch: newer.payKeyEpoch };
    const unfolded = receiptSecretsAt(underNewer, { key: newer.key, records }, [2, 0]);
    /* RED WHEN: a retry under a newer key leaves out the payslip digest the leg folded, so its payee's own check cannot match it. */
    expect(retry.payeeArgs(0).blinding).toBe(blindingWithPayslip(unfolded[0]!.blinding, digests[2]!));
    expect(retry.payeeArgs(1).blinding).toBe(blindingWithPayslip(unfolded[1]!.blinding, digests[0]!));
    expect(retry.payeeArgs(0).blinding).not.toBe(unfolded[0]!.blinding);
    /* RED WHEN: the retry's leaves do not depend on the digests, so a payee's slip is not bound to their payment. */
    const bare = records.map(({ payslipDigest: _d, ...rest }) => rest);
    const bareOriginal = buildRun(
      identity,
      facts,
      vaultDetails,
      { key: toHex(randomBytes(32)), records: bare },
      TEST_TOKEN
    );
    expect(buildRetryRun(bareOriginal, [2, 0], newer).tree.root).not.toBe(retry.tree.root);
  });
});
