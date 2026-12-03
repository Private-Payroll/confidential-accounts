/** A payee opens their own payslips, and only theirs, with the key their wallet works out from the company label each slip names. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('midnight-identity/network', async (original) =>
  (await import('../testing/a-test-network.js')).aBuildForTheTestNetwork(original)
);
import { newWords } from 'midnight-identity';
import { type CompanyLabel, drawCompanyLabel, readCompanyLabel } from 'midnight-identity/profile/company-label';

import { partVersionsOf } from '../db/postgres-store.js';
import { registryWithTestPrivateForms } from '../testing/assets.js';
import { TEST_TOKEN } from '../testing/assets.js';
import { freshStore } from '../testing/fresh-store.js';
import { payeeFor } from '../testing/payees.js';
import { aRunDrawnHere, type CompanyHere, payeeHere, payingStateOf } from '../testing/payslips-of-a-run-drawn-here.js';
import { AccountService } from './account.js';
import type { AssetRegistry } from './assets.js';
import { companyForOffer } from './company-address.js';
import type { Hex } from './crypto.js';
import { SimulatedCommitments, SimulatedLedger } from './ledger.js';
import { PayrollService } from './payroll.js';
import { payslipKeypairForWallet } from './payslip-key.js';
import { NOT_YOUR_PAYSLIP, openPayslip, type SealedPayslip } from './payslip-open.js';
import type { RosterEmployee, SealedAccount } from './types.js';

/** The value, or a failure that says one was missing: an index that finds nothing is a broken test, not a value to carry on with. */
function present<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('expected a value here, and there was none');
  return value;
}

const ORIGIN = 'https://payroll.example';

const harness = async (registry: AssetRegistry = registryWithTestPrivateForms()) => {
  const store = await freshStore();
  const ledger = new SimulatedLedger(SimulatedCommitments);
  const accounts = new AccountService(store, ledger, SimulatedCommitments);
  const payroll = new PayrollService(store);
  /* The people every company's devices admitted, as their records read. */
  const people: RosterEmployee[] = [];
  return { store, ledger, accounts, payroll, people, registry };
};
type H = Awaited<ReturnType<typeof harness>>;

/** Writes where the company's account is, as its deploy writes it. */
const deployedAt = async (h: H, id: string, at: Partial<Pick<SealedAccount, 'contractAddress' | 'addressSource'>>) => {
  const kept = await h.accounts.require(id);
  await h.store.writeDeploy(
    id,
    { contractAddress: kept.contractAddress, addressSource: kept.addressSource, ...at },
    partVersionsOf(kept).deploy
  );
};

/** What a payee's device does: asks for every slip of the company's months, in the order given, and keeps those its key opens. */
const slipsOpenedBy = async (
  h: H,
  label: string,
  periods: readonly string[],
  secret: string
): Promise<SealedPayslip[]> =>
  (await Promise.all(periods.map((period) => h.payroll.payslipsOf(label, period)))).flat().filter((s) => {
    try {
      openPayslip(s, secret);
      return true;
    } catch (e) {
      if (!(e instanceof Error) || e.message !== NOT_YOUR_PAYSLIP) throw e;
      return false;
    }
  });
const BOTH = ['2026-09', '2026-08'] as const;

/** A company with a label, which is what a payslip key is derived from, and an account from a chain. */
const company = async (h: H) => {
  const { account, viewingKey } = await h.accounts.create(
    'Acme',
    [{ name: 'Ada', role: 'admin' as const }],
    1,
    undefined,
    drawCompanyLabel()
  );
  const rec = await h.accounts.require(account.id);
  await deployedAt(h, account.id, { addressSource: 'chain' });
  return {
    accountId: account.id,
    viewingKey,
    address: String(rec.contractAddress).toLowerCase(),
    label: rec.companyLabel!,
    here: {
      accountId: account.id,
      viewingKey: viewingKey as Hex,
      label: rec.companyLabel!,
      registry: h.registry,
      ...payingStateOf((await h.ledger.fetch(account.id, 0))!.sealedState, viewingKey as Hex)
    } satisfies CompanyHere
  };
};
type C = Awaited<ReturnType<typeof company>>;

/** Admitted on the company's device, from a code naming their own wallet's key for `keyFrom` (none, for a record made before codes named one). */
const hireHere = (
  h: H,
  c: C,
  who: string,
  amount: bigint,
  words: string[],
  keyFrom: CompanyLabel | null,
  byte: string
) => {
  const keys = payslipKeypairForWallet(words, keyFrom ?? c.label, ORIGIN);
  const person = payeeHere(c.here, {
    name: who,
    email: `${who.toLowerCase()}@acme.example`,
    asset: TEST_TOKEN,
    baseAmount: amount,
    address: payeeFor(byte.repeat(32), 'undeployed'),
    payslipKey: keys.publicKey,
    keyFrom
  });
  h.people.push(person);
  return { id: person.id, keys };
};
/** The period's run, drawn on a signer's device over the people it admitted; its id. */
const drawHere = async (h: H, c: C, period: string): Promise<string> =>
  aRunDrawnHere(
    h.store,
    c.here,
    period,
    h.people.filter((p) => p.accountId === c.accountId),
    (await companyForOffer(h.store, c.accountId))?.account ?? null
  );

describe("an employee sees each payment made to them, and nobody else's", () => {
  let h: H;
  beforeEach(async () => {
    h = await harness();
  });

  it("THE SLIPS FOR ONE KEY ARE THAT PERSON'S, AND THEY OPEN WITH IT", async () => {
    const c = await company(h);
    const dana = hireHere(h, c, 'Dana', 6_200_00n, newWords(), c.label, 'a1');
    const eli = hireHere(h, c, 'Eli', 4_800_00n, newWords(), c.label, 'b2');
    await drawHere(h, c, '2026-08');
    await drawHere(h, c, '2026-09');

    /* RED WHEN the company's month is not every slip of its runs for it: one for each person. */
    expect(await h.payroll.payslipsOf(c.label, '2026-08')).toHaveLength(2);
    const danas = await slipsOpenedBy(h, c.label, BOTH, dana.keys.secret);
    /* RED WHEN Dana's key opens anything but her own two slips. */
    expect(danas.map((s) => s.period)).toEqual(['2026-09', '2026-08']);
    for (const s of danas) {
      const opened = openPayslip(s, dana.keys.secret);
      expect(opened.payslip.name).toBe('Dana');
      expect(opened.payslip.amount).toBe(6_200_00n);
      expect(opened.payslip.asset).toBe(TEST_TOKEN);
      expect(opened.payslip.period).toBe(s.period);
      expect(opened.issuedBy).toBe(c.label);
      /* And a colleague's key opens none of them. */
      expect(() => openPayslip(s, eli.keys.secret)).toThrow(NOT_YOUR_PAYSLIP);
    }
    /* Eli's are Eli's. */
    expect(
      (await slipsOpenedBy(h, c.label, BOTH, eli.keys.secret)).map((s) => openPayslip(s, eli.keys.secret).payslip.name)
    ).toEqual(['Eli', 'Eli']);
    /* A key nobody was hired with opens nothing. */
    expect(await slipsOpenedBy(h, c.label, BOTH, payslipKeypairForWallet(newWords(), c.label, ORIGIN).secret)).toEqual(
      []
    );
  });

  it('WHAT THE SERVICE HANDS OVER IS CIPHERTEXT: NO NAME, NO AMOUNT, NO SECRET, AND NOTHING SAYING WHOSE', async () => {
    const c = await company(h);
    const dana = hireHere(h, c, 'Dana Whitfield', 6_200_00n, newWords(), c.label, 'a1');
    await drawHere(h, c, '2026-08');
    const handed = await h.payroll.payslipsOf(c.label, '2026-08');
    /* RED WHEN the slip is handed over opened, or with anything beside the run's own facts. */
    expect(handed).toHaveLength(1);
    expect(Object.keys(present(handed[0])).sort()).toEqual([
      'period',
      'receipt',
      'runId',
      'settledAt',
      'slip',
      'status',
      'wiring',
      'wrapped'
    ]);
    /* A draft has not been raised, so its receipt names no payment yet. */
    expect(openPayslip(present(handed[0]), dana.keys.secret).receipt).toBeNull();
    const text = JSON.stringify(handed);
    expect(text).not.toContain('Dana Whitfield');
    expect(text).not.toContain(dana.keys.secret);
    /* RED WHEN a slip handed over names its person, the key it is sealed to or the label it names. */
    for (const v of [dana.id, dana.keys.publicKey, c.label]) expect(text).not.toContain(v);
  });

  it('EVERY SLIP SEALS TO ONE SIZE, WHATEVER THE NAME AND THE AMOUNT, SO ITS SIZE SAYS NEITHER', async () => {
    const c = await company(h);
    hireHere(h, c, 'Al', 3_000_00n, newWords(), c.label, 'a1');
    hireHere(h, c, 'Bartholomew Featherstonehaugh', 30_000_00n, newWords(), c.label, 'b2');
    hireHere(h, c, 'Cy Ng-Oyelaran-Vasquez de la Torre', 300_000_00n, newWords(), c.label, 'c3');
    await drawHere(h, c, '2026-08');
    const handed = await h.payroll.payslipsOf(c.label, '2026-08');
    expect(handed).toHaveLength(3);
    /* RED WHEN: a slip's sealed length follows the person's name or the digits of their pay. */
    expect(new Set(handed.map((s) => s.slip.body.length)).size).toBe(1);
    expect(new Set(handed.map((s) => JSON.stringify(s.wrapped).length)).size).toBe(1);
    /* RED WHEN: a slip too long to hide its length among the others is sealed anyway. */
    const d = await company(h);
    hireHere(h, d, 'N'.repeat(1100), 1_00n, newWords(), d.label, 'd4');
    await expect(drawHere(h, d, '2026-08')).rejects.toThrow(/more than the 1024 every payslip is sealed at/u);
  });
});

describe('a payslip still opens after its company moves to a new address', () => {
  it('EACH SLIP NAMES THE LABEL ITS KEY CAME FROM, AND THE LABEL FINDS THE ACCOUNT THE COMPANY HAS NOW', async () => {
    const h = await harness();
    const c = await company(h);
    const words = newWords();
    const dana = hireHere(h, c, 'Dana', 6_200_00n, words, c.label, 'a1');
    await drawHere(h, c, '2026-08');

    /* The company moves. */
    const moved = 'cd'.repeat(32);
    await deployedAt(h, c.accountId, { contractAddress: moved });
    await drawHere(h, c, '2026-09');

    // A payee who knows the company by its label is told the account carrying it now. RED WHEN it answers the old account, or another company's.
    const other = await company(h);
    expect(await h.payroll.payslipAddressesOf(c.label)).toEqual([{ label: c.label, account: moved }]);
    /* RED WHEN an account's address finds a company: the lookup is by label alone. */
    expect(await h.payroll.payslipAddressesOf(moved)).toEqual([]);
    expect(await h.payroll.payslipAddressesOf(c.address)).toEqual([]);

    // Both slips, sealed before and after the move, name the label Dana's key came from. RED WHEN a slip names anything the move changed.
    const all = await slipsOpenedBy(h, c.label, BOTH, dana.keys.secret);
    expect(all.map((s) => [s.period, openPayslip(s, dana.keys.secret).issuedBy])).toEqual([
      ['2026-09', c.label],
      ['2026-08', c.label]
    ]);
    for (const s of all) {
      const fromTheWallet = payslipKeypairForWallet(
        words,
        readCompanyLabel(openPayslip(s, dana.keys.secret).issuedBy)!,
        ORIGIN
      );
      expect(openPayslip(s, fromTheWallet.secret).payslip.name).toBe('Dana');
      /* The key for another company's label is a different key, and opens neither. */
      expect(() => openPayslip(s, payslipKeypairForWallet(words, other.label, ORIGIN).secret)).toThrow(
        NOT_YOUR_PAYSLIP
      );
    }
  });

  it("THE LABEL IS THE ONE THE PAYEE'S DEVICE NAMED, EVEN IF THE COMPANY MOVED BEFORE ADMITTING THEM", async () => {
    const h = await harness();
    const c = await company(h);
    hireHere(h, c, 'Dana', 1_00n, newWords(), c.label, 'a1');
    await drawHere(h, c, '2026-08');
    const words = newWords();
    /* The company moves between Eli's acceptance, from a code naming the label his key came from, and the admission. */
    await deployedAt(h, c.accountId, { contractAddress: 'ef'.repeat(32) });
    const eli = hireHere(h, c, 'Eli', 1_00n, words, c.label, 'b2');
    await drawHere(h, c, '2026-09');
    /* RED WHEN the slip names anything but the label the payee's key was worked out from. */
    const [slip] = await slipsOpenedBy(h, c.label, ['2026-09'], eli.keys.secret);
    const issuedBy = openPayslip(present(slip), eli.keys.secret).issuedBy;
    expect(issuedBy).toBe(c.label);
    expect(
      openPayslip(present(slip), payslipKeypairForWallet(words, readCompanyLabel(issuedBy)!, ORIGIN).secret).payslip
        .name
    ).toBe('Eli');
  });

  it("A HANDOVER WITH NO LABEL IS TAKEN AS THE COMPANY'S LABEL, AND KEEPS IT AFTER A MOVE", async () => {
    const h = await harness();
    const c = await company(h);
    const words = newWords();
    const old = hireHere(h, c, 'Dana', 1_00n, words, null, 'a1');
    await deployedAt(h, c.accountId, { contractAddress: 'ef'.repeat(32) });
    await drawHere(h, c, '2026-09');
    /* RED WHEN the slip names the account's address rather than the label the key came from. */
    const [slip] = await slipsOpenedBy(h, c.label, ['2026-09'], old.keys.secret);
    expect(openPayslip(present(slip), old.keys.secret).issuedBy).toBe(c.label);
    expect(openPayslip(present(slip), old.keys.secret).payslip.name).toBe('Dana');
  });
});
