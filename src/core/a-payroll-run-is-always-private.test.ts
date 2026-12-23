/** A person can be recorded as a public payee and a run pays each person in the form their address is, never the other way. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TEST_NETWORK_COLOUR } from '../testing/a-test-network.js';
vi.mock('midnight-identity/network', async (original) =>
  (await import('../testing/a-test-network.js')).aBuildForTheTestNetwork(original)
);
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import { addressFingerprint } from 'midnight-identity/profile/fingerprint';
import { assets, NO_ASSET, privateForm, symbolOf } from 'vaults-core/core/assets.js';
import { NIGHT } from 'vaults-core/core/assets.js';
import { fromHex, toHex } from 'vaults-core/core/crypto.js';
import { SimulatedCommitments, SimulatedLedger } from 'vaults-core/core/ledger.js';
import { entryKindOf, payrollPayee, privacyOf, transferFacts, transferOf } from 'vaults-core/core/movement.js';
import { assembledRun } from 'vaults-core/core/run-drawing.js';
import { sealedRunOf } from 'vaults-core/core/run-legs.js';
import { recipientOf } from 'vaults-core/midnight/payee-address.js';
import type { PaymentFacts } from 'vaults-core/midnight/payout-tree.js';
import { buildRun } from 'vaults-core/midnight/payout-tree.js';
import type { RunIdentity } from 'vaults-core/midnight/run-keys.js';
import { payeeFor, unshieldedPayeeFor } from 'vaults-core/testing/payees.js';
import { payFor } from 'vaults-core/testing/payees.js';
import { vaultDetails } from 'vaults-core/testing/vault-details.js';

import { freshStore } from '../testing/fresh-store.js';
import { AccountService } from './account-service.js';
import { PayrollService } from './payroll.js';

const NETWORK = 'undeployed' as const;

const harness = async () => {
  const store = await freshStore();
  const accounts = new AccountService(store, new SimulatedLedger(SimulatedCommitments), SimulatedCommitments);
  const payroll = new PayrollService(store);
  return { store, accounts, payroll };
};

const SIGNERS = [
  { name: 'Ada', role: 'admin' as const },
  { name: 'Blake', role: 'approver' as const },
  { name: 'Cleo', role: 'approver' as const }
];

describe('the door, the refusal, and the record', () => {
  let h: Awaited<ReturnType<typeof harness>>;
  beforeEach(async () => {
    h = await harness();
  });

  const company = async () => {
    const made = await h.accounts.create('Acme', SIGNERS, 2, undefined, drawCompanyLabel());
    return made;
  };

  it('§2 BOTH KINDS COME BACK AS THEY WENT IN, AND A PAYEE OF NEITHER KIND IS REFUSED BY NAME', () => {
    const pub = unshieldedPayeeFor('e5'.repeat(32), NETWORK);
    /* RED WHEN: a public payee is refused, or handed back as anything but itself. */
    expect(payrollPayee('Robin', pub)).toBe(pub);
    /* RED WHEN: a payee that is neither kind reaches a run builder unrefused. */
    expect(() => payrollPayee('Robin', Object.assign({}, pub, { kind: 'dust' }))).toThrow(
      /^Robin is set up to be paid at an address that is neither private nor public\.$/
    );
  });

  it('§2 NO FLAG RELAXES IT, PINNED ON THE SHAPE RATHER THAN ON GOOD INTENTIONS', () => {
    // RED WHEN the rule gains a switch: an options argument or a flag changes its arity.
    expect(payrollPayee.length).toBe(2);
  });

  const publicTransfer = () =>
    transferOf({
      accountId: 'acct_1',
      payee: unshieldedPayeeFor('c3'.repeat(32), NETWORK),
      asset: NIGHT,
      amount: 250_000n,
      privacy: 'public',
      reference: 'Bright Supplies, August',
      createdBy: 'usr_founder',
      employees: [],
      at: new Date('2026-08-29T09:00:00.000Z')
    });

  it('§3 A TRANSFER IS A TRANSFER IN THE RECORD, AND THERE IS NOTHING TO SET IT TO', () => {
    // RED WHEN a transfer can be logged as a payroll; `entryKindOf` is the only bridge to the ledger's vocabulary.
    const t = publicTransfer();
    expect(t.movement).toBe('transfer');
    expect(entryKindOf(t.movement)).toBe('transfer');
    expect(entryKindOf('payroll')).toBe('payroll');
    expect(t.privacy).toBe('public');
    expect(t.reference).toBe('Bright Supplies, August');
    expect(t.proposalId).toBeNull();
  });

  it('§3 A TRANSFER NEVER APPEARS IN PAYROLL HISTORY', async () => {
    const { account, viewingKey, scope } = await company();
    const run = assembledRun({
      runId: 'run_august',
      accountId: account.id,
      period: '2026-08',
      employees: [],
      payslips: []
    });
    await h.store.at(scope).write((ops) => ops.putRun(sealedRunOf(run, viewingKey, 0), 0));
    publicTransfer();

    /* Payroll history is runs. A transfer is not one, and cannot become one. */
    const runs = await h.store.at(scope).read((r) => r.listRuns());
    expect(runs).toHaveLength(1);
    expect(runs.map((r) => r.id).some((id) => id.startsWith('trf_'))).toBe(false);
  });

  it('§3 THE TOGGLE CANNOT DISAGREE WITH THE ADDRESS', () => {
    // A disagreement between the chosen and the actual form is refused naming both, never quietly corrected.
    expect(() =>
      transferOf({
        accountId: 'acct_1',
        payee: unshieldedPayeeFor('c3'.repeat(32), NETWORK),
        asset: NIGHT,
        amount: 1n,
        privacy: 'private',
        reference: 'r',
        createdBy: 'usr_founder',
        employees: []
      })
    ).toThrow(/set to private and the address is a public one/);
  });

  it('§3 WHETHER AN ASSET HAS A PRIVATE FORM IS A FUNCTION, AND IT ANSWERS FOR EVERY ASSET', () => {
    // Read off the row: an asset with a private token has one to send; NIGHT never does, the rest not until a converter exists.
    for (const asset of assets.all()) {
      const form = privateForm(asset);
      /* RED WHEN the answer stops following the row it is read off. */
      expect(form.of, asset.symbol).toBe(asset.ledger.shielded === null ? 'not-yet' : 'available');
      if (form.of === 'not-yet') {
        /* RED WHEN the reason names the token by its hex rather than the symbol a person reads. */
        expect(form.why).toContain(asset.symbol);
        expect(form.why).not.toContain(asset.code);
        expect(form.why).not.toContain('—');
        expect(form.why).not.toMatch(/shielded|unshielded|token|wrap/i);
      }
    }
    // RED WHEN a real asset answers `available`: a screen would offer a private payment the settlement cannot make.
    expect(
      assets
        .all()
        .filter((a) => privateForm(a).of === 'available')
        .map((a) => a.code)
    ).toEqual([TEST_NETWORK_COLOUR]);
    // RED WHEN whether an asset has a private form is decided by anything but its own row: a list of codes, a named test asset or a second field.
    for (const asset of assets.all()) {
      const gained = { ...asset, ledger: { ...asset.ledger, shielded: 'e1'.repeat(32) } };
      const lost = { ...asset, ledger: { ...asset.ledger, shielded: null } };
      expect(privateForm(gained).of, `${asset.code} with a private token`).toBe('available');
      expect(privateForm(lost).of, `${asset.code} without one`).toBe('not-yet');
    }
    expect(privateForm(assets.require(NIGHT))).toEqual({
      of: 'not-yet',
      /* RED WHEN the reason beside a public-only token stops saying, in plain words, that anyone can read who is paid and how much. */
      why: "NIGHT can only be paid publicly. Anyone can read the recipient's address and the amount."
    });
    // RED WHEN the reason stops saying what the public side publishes, or promises a converter.
    for (const asset of assets.all()) {
      const form = privateForm(asset);
      if (form.of === 'not-yet') {
        expect(form.why).not.toMatch(/being built|will open later|coming soon/i);
      }
    }
    /* RED WHEN a token the registry does not know, or the marker that is no token, is named to a person in other words than the app's own. */
    expect([symbolOf(NO_ASSET), symbolOf('ef'.repeat(32)), symbolOf(NIGHT)]).toEqual([
      'a token this app does not know',
      'a token this app does not know',
      'NIGHT'
    ]);
  });

  it('§3 A PUBLIC TRANSFER TO SOMEBODY ON THE ROSTER IS REFUSED, WHICH IS THE OTHER HALF OF THE RULE', () => {
    // The rule is about who the payee is: a one-off transfer to an employee's own address would publish them, so the roster is required.
    const employee = unshieldedPayeeFor('c3'.repeat(32), NETWORK);
    expect(() =>
      transferOf({
        accountId: 'acct_1',
        payee: employee,
        asset: NIGHT,
        amount: 1n,
        privacy: 'public',
        reference: 'August bonus',
        createdBy: 'usr_founder',
        employees: [employee]
      })
    ).toThrow(/^this address is on the payroll roster\. Pay them through payroll instead\.$/);

    // Somebody not on the roster is paid publicly without objection: it is the company's own money going where it chose.
    expect(
      transferOf({
        accountId: 'acct_1',
        payee: unshieldedPayeeFor('99'.repeat(32), NETWORK),
        asset: NIGHT,
        amount: 1n,
        privacy: 'public',
        reference: 'Vendor',
        createdBy: 'usr_founder',
        employees: [employee]
      }).privacy
    ).toBe('public');
  });

  it('§3 A TRANSFER CANNOT BE MINTED NAMING AN APPROVAL ROUND IT DOES NOT HAVE', () => {
    // RED WHEN a transfer can be made already naming somebody else's approved round, misattributing it in the log.
    expect(publicTransfer().proposalId).toBeNull();
    // Pinned by the typechecker: if `proposalId` returns to `TransferSpec`, the directive below becomes unused and `tsc` fails.
    const made = transferOf({
      accountId: 'acct_1',
      payee: unshieldedPayeeFor('99'.repeat(32), NETWORK),
      asset: NIGHT,
      amount: 1n,
      privacy: 'public',
      reference: 'Vendor',
      createdBy: 'usr_founder',
      employees: [],
      // @ts-expect-error a transfer cannot be minted already naming an approval round
      proposalId: 'prop_someone_elses'
    });
    expect(made.proposalId).toBeNull();
  });

  it('§3 PRIVATE OR PUBLIC IS READ OFF THE ADDRESS AND NEVER ASKED FOR', () => {
    expect(privacyOf(payeeFor('a1'.repeat(32), NETWORK))).toBe('private');
    expect(privacyOf(unshieldedPayeeFor('c3'.repeat(32), NETWORK))).toBe('public');
  });

  it('§5 A PUBLIC ADDRESS HAS A STABLE FINGERPRINT, AND IT IS NOT THE PRIVATE ONE', () => {
    // RED WHEN a public address has no fingerprint, a different one twice, or not the code shape everything downstream compares.
    const vendor = unshieldedPayeeFor('c3'.repeat(32), NETWORK);
    const employee = payeeFor('a1'.repeat(32), NETWORK);

    const once = addressFingerprint(vendor.bech32);
    expect(addressFingerprint(vendor.bech32)).toBe(once);
    expect(once).toBeTruthy();
    expect(once).not.toBe(addressFingerprint(employee.bech32));

    // Case does not change it: a customer types a code off a screen however they like.
    expect(addressFingerprint(vendor.bech32.toUpperCase())).toBe(once);
  });

  it('§6 A RUN BUILT FOR A PUBLIC PAYEE COMMITS UNDER THE PUBLIC DERIVATION', () => {
    // The leaf must match the public derivation and not the private one for the same 32 bytes in the two key spaces,
    // so a difference means the separation held, not that the inputs differed.
    const bytes = 'c3'.repeat(32);
    const vendor = unshieldedPayeeFor(bytes, NETWORK);
    const facts: PaymentFacts[] = [
      {
        payee: vendor,
        token: NIGHT,
        amount: 250_000n
      }
    ];
    const identity: RunIdentity = { accountId: 'acct_1', runId: 'run_s12', payKeyEpoch: 0 };

    const run = buildRun(identity, facts, vaultDetails, payFor(facts), NIGHT);
    const args = run.payeeArgs(0);

    expect(recipientOf(args.payee)).toBe(bytes);
    expect(args.details).toBe(
      toHex(
        vaultDetails.unshielded(
          fromHex(recipientOf(vendor)),
          fromHex(facts[0]!.token),
          facts[0]!.amount,
          fromHex(args.blinding)
        )
      )
    );
    expect(args.details).not.toBe(
      toHex(vaultDetails.shielded(fromHex(bytes), fromHex(facts[0]!.token), facts[0]!.amount, fromHex(args.blinding)))
    );
  });

  it('§6 A TRANSFER BECOMES A ONE-PAYEE RUN, ON CIRCUITS THAT ALREADY EXIST', () => {
    // A transfer is a run with one payee; `transferFacts` is the one call turning the record into what `buildRun` takes.
    const t = publicTransfer();
    const facts = transferFacts(t);
    expect(facts.payee).toBe(t.payee);
    expect(facts.amount).toBe(250_000n);

    const run = buildRun(
      { accountId: t.accountId, runId: t.id, payKeyEpoch: 0 },
      [facts],
      vaultDetails,
      payFor([facts]),
      t.asset
    );
    expect(run.facts).toHaveLength(1);
    expect(run.payeeArgs(0).payee.kind).toBe('unshielded');
  });
});
