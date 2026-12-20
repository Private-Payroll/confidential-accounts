/* The wallet actions that act on something the company holds only once it is set up for them; each run sets up its own first, through the product's own functions, so each size of the company acts on a record of its own. */
import type { ActIntent } from 'midnight-identity/profile/request';
import { expect, it } from 'vitest';

import { newSeatKeys } from '../../../../packages/web-shared/src/accept-seat.js';
import { inviteHere } from '../../../../packages/web-shared/src/invitation-on-device.js';
import {
  acceptAsSignerHere,
  openInvitationHere
} from '../../../../packages/web-shared/src/invitation-taken-on-device.js';
import { anchorTheRecordsHere } from '../../../../packages/web-shared/src/records-anchored-here.js';
import { NIGHT } from '../../../../src/core/assets.js';
import { tokenOfLink } from '../../../../src/core/invitation.js';
import { addSignerByAddressIn } from '../../../../src/core/proposal-filing.js';
import { openFromInbox } from '../../../../src/core/sealed-records.js';
import type { PendingSignerPayload } from '../../../../src/core/types.js';
import { MidnightCommitments } from '../../../../src/midnight/commitments.js';
import { ACME, acmeReads, ORIGIN } from '../../../../src/server/a-company-of-two-seats.test-support.js';
import {
  ADA,
  anchorDoorsOf,
  sendAs
} from '../../../../src/server/a-company-whose-signers-change-on-the-chain.test-support.js';
import {
  BO,
  CO,
  committeeKeyOfLeaf,
  CY,
  keptNow,
  KEY,
  theInviteeTakesTheSeatHere
} from '../../../../src/server/a-company-whose-signers-change-on-the-chain.test-support.js';
import { type AJoinersWallet, aJoinersWallet, aWalletSecret } from '../../../../src/testing/a-joiners-wallet.js';
import { throughAView } from '../../../../src/testing/anchor-doors-through-a-view.js';
import { writesOver } from '../../../../src/testing/writes-over-a-send.js';
import {
  AS_MONEY_GROWS_ACTION_PINS,
  AS_MONEY_GROWS_CARRIED_PINS
} from './action-count-money-grows-pins.test-support.js';
import { SET_UP_ACTION_PINS, SET_UP_CARRIED_PINS } from './action-count-set-up-pins.test-support.js';
import {
  carriedNotAsHeldIn,
  countedAtBothSizes,
  differences,
  filedRunsOn,
  readsOf,
  runsOn,
  writesOverAnOldRead
} from './action-counts.test-support.js';
import { noteRan, runsOfThisCountFile } from './actions-each-count-file-runs.test-support.js';
import { askedOtherThan, type CompanyHeld, heldBy, policiesHeld } from './asked-by-kind.test-support.js';
import {
  aCompanyOf,
  addressOfWallet,
  type Company,
  type CompanySize,
  type IntentCount,
  runIntent,
  runUpkeep
} from './company-harness.test-support.js';

/* Refuses a count file's entry that names other actions than the ones its count function runs. */
const onlyThese = (listed: readonly string[], counted: readonly string[]): void => {
  if (listed.length !== counted.length || listed.some((n) => !counted.includes(n))) {
    throw new Error(`this count runs ${counted.join(', ')}, and its file's entry lists ${listed.join(', ')}`);
  }
};

/** The actions counted each on a company of their own, by a count function of their own, not by `setUpRunsOn`. */
export const COUNTED_ON_THEIR_OWN: readonly string[] = ['reissue-invitation'];

/** A person invited to a seat by link, who accepted it from their own wallet and waits for the company to seat them. */
export interface SignerWaiting {
  readonly id: string;
  readonly name: string;
  readonly fingerprint: string;
  readonly leaf: string;
  readonly wallet: AJoinersWallet;
}

let waiting = 0;
/* A person invited to a seat by link by the founding seat, who opens and accepts it with their own wallet's key; then the company's records are anchored. */
const signerWaitingIn = async (): Promise<SignerWaiting> => {
  waiting += 1;
  const person = `usr_waiting${waiting}`;
  const name = `Waiting ${waiting}`;
  const made = await inviteHere(
    ACME,
    ADA,
    'signer',
    { name, role: 'approver', person },
    ORIGIN,
    writesOver(sendAs(ADA.person))
  );
  const wallet = aJoinersWallet(aWalletSecret(), 70 + waiting, MidnightCommitments);
  const seat = await acceptAsSignerHere(
    await openInvitationHere(made.link, sendAs(null)),
    MidnightCommitments,
    {
      newKeys: newSeatKeys,
      seal: async () => undefined,
      promote: async () => undefined
    },
    sendAs(person),
    person,
    async () => wallet.walletKey,
    wallet.seatAddress
  );
  await anchorTheRecordsHere(throughAView(anchorDoorsOf(ADA)));
  const sealed = (await keptNow.at(CO).read((reads) => reads.getAccount()))!.pendingSigners.find(
    (p) => p.id === seat.signerId
  )!.sealed;
  return {
    id: seat.signerId!,
    name,
    fingerprint: seat.fingerprint,
    wallet,
    leaf: openFromInbox<PendingSignerPayload>(sealed, CO, KEY).leafCommitment.toLowerCase()
  };
};

/** Runs the wallet action `name` as the founding seat's wallet, on the company's own fields and `more`. */
const byTheFoundingSeat = (
  company: Company,
  name: ActIntent['name'],
  more: Readonly<Record<string, string>>
): Promise<IntentCount> => runIntent(name, { name, fields: { ...company.fields, ...more } }, company, ADA.person);

/** A person invited to a seat by address, whose seat the chain holds, waiting to be admitted. */
export interface SeatTaken {
  readonly id: string;
  readonly name: string;
  readonly person: string;
  readonly leaf: string;
}

let seated = 0;
/* A person invited by address by the founding seat's wallet, approved by a second seat's wallet, who takes the seat with the link's token, each through the wallet action that does it. */
const seatTakenIn = async (company: Company): Promise<SeatTaken> => {
  seated += 1;
  const name = `seated${seated}`;
  const person = name;
  const before = new Set((await keptNow.at(CO).read((reads) => reads.listProposals())).map((p) => p.id));
  await byTheFoundingSeat(company, 'invite', {
    kind: 'signer',
    personName: name,
    role: 'approver',
    address: addressOfWallet(company.wallet(person))
  });
  const raised = (await keptNow.at(CO).read((reads) => reads.listProposals())).find((p) => !before.has(p.id))!;
  const shown = addSignerByAddressIn(raised, CO, KEY)!;
  const token = tokenOfLink(company.lastLink())!;
  await runIntent(
    'approve-proposal',
    {
      name: 'approve-proposal',
      fields: {
        ...company.fields,
        proposal: raised.id,
        kind: 'add-signer',
        personName: name,
        role: shown.invited.terms.role,
        address: shown.invited.terms.invite!.address,
        scope: shown.invited.terms.invite!.scope,
        coinKey: shown.coinPublicKey!
      }
    },
    company,
    BO.person
  );
  await runIntent('seat-invited', { name: 'seat-invited', fields: { ...company.fields, token } }, company, person);
  const leaf = (await acmeReads.invitedSeats([String(raised.chainId)]))[String(raised.chainId).toLowerCase()]!;
  return { id: company.wallet(person).kept.accounts[CO]!.signerId, name, person, leaf };
};

/* A seat taken as `seatTakenIn` takes it, admitted by the founding seat's wallet, then the new signer's first records-key ask and the founding seat's upkeep; the counts of the admission and the upkeep are handed back. */
const seatAdmittedIn = async (
  company: Company
): Promise<SeatTaken & { readonly admitted: IntentCount; readonly upkeep: IntentCount }> => {
  const s = await seatTakenIn(company);
  const admitted = await byTheFoundingSeat(company, 'admit-signer', { signer: s.id, personName: s.name });
  await runIntent('give-vault-keys', { name: 'give-vault-keys', fields: company.fields }, company, s.person);
  return { ...s, admitted, upkeep: await runUpkeep(company, ADA.person) };
};

/* The upkeep a seat's wallet runs after a signer is admitted, counted as the action it is: one write to each vault's own record, the same reads at every size. */
export const UPKEEP_AFTER_AN_ADMISSION = 'upkeep-after-an-admission';

const VAULT_RECORD_FILED = 'PUT /api/accounts/:record/vaults/:vault/records/:kind/:version';

/* A count whose writes to the vaults' own records are counted for each vault the company holds, so one more or fewer for any vault still shows. */
const filedForEachVault = (c: IntentCount, vaults: number): IntentCount => ({
  ...c,
  steps: c.steps.map((s) => {
    const { [VAULT_RECORD_FILED]: filed, ...routes } = s.routes;
    return filed === undefined
      ? s
      : { ...s, routes, asks: { ...s.asks, 'vault records filed for each vault': filed / vaults } };
  })
});

const COMPANY_RECORD_FILED = 'PUT /api/accounts/:record/records/:kind/:id/:version';
const POLICY_FILED = /\/records\/spending-policy\/[^/]+\/\d+$/u;

/* A count whose writes of the spending policies sealed again are counted for each policy the company holds, one version of each. */
const filedForEachPolicy = (c: IntentCount, policies: number): IntentCount => ({
  ...c,
  steps: c.steps.map((s) => {
    const filed = c.log.filter(
      (l) => l.step === s.step && l.method === 'PUT' && POLICY_FILED.test(l.path.split('?')[0]!)
    ).length;
    if (filed === 0) return s;
    const others = (s.routes[COMPANY_RECORD_FILED] ?? 0) - filed;
    const routes = Object.fromEntries(Object.entries(s.routes).filter(([r]) => r !== COMPANY_RECORD_FILED));
    return {
      ...s,
      routes: others === 0 ? routes : { ...routes, [COMPANY_RECORD_FILED]: others },
      asks: { ...s.asks, 'spending policies filed for each policy': filed / policies }
    };
  })
});

/** One upkeep counted: when, the size the company grows to first (none to stay), how it runs, and its writes' rule. */
interface UpkeepCounted {
  readonly label: string;
  /* The action the upkeep counted is, as the grants of what a read may grow with name it. */
  readonly action: string;
  readonly size: CompanySize | null;
  readonly upkeep: () => Promise<IntentCount>;
  /* Why the vaults' own records the run wrote are not what the upkeep's job holds, or null: given the vaults held and added. */
  readonly writes: (filed: number, vaults: { readonly held: number; readonly added: number }) => string | null;
  /* Whether its reads are held to the upkeep counted before it. */
  readonly heldToTheOneBefore: boolean;
}

/* Counts upkeep runs on `company` as it grows, each holding its writes of the vaults' own records to its rule and its reads and asks to the run before's. */
function upkeepsHeldAsTheyGrow(company: Company, counts: readonly UpkeepCounted[]): void {
  const counted: { readonly count: IntentCount; readonly held: CompanyHeld; readonly vaults: number }[] = [];
  for (const [i, c] of counts.entries()) {
    it(`the upkeep is counted, step by step, ${c.label}`, async () => {
      const vaultsBefore = company.vaults().length;
      if (c.size !== null) await company.growTo(c.size);
      const count = await c.upkeep();
      noteRan(c.action);
      const vaults = { held: company.vaults().length, added: company.vaults().length - vaultsBefore };
      counted.push({ count, held: await heldBy(company), vaults: vaults.held });
      /* RED WHEN: the upkeep writes the vaults' own records other than as many for each vault as its job holds. */
      expect(
        c.writes(
          count.steps.reduce((n, s) => n + (s.routes[VAULT_RECORD_FILED] ?? 0), 0),
          vaults
        )
      ).toBeNull();
      /* RED WHEN: a step writes a record again from an answer it read before its own earlier write of it, or an answer carries other than what the service holds. */
      expect([...writesOverAnOldRead(count.log), ...carriedNotAsHeldIn(count.log)]).toEqual([]);
      if (!c.heldToTheOneBefore) return;
      const was = counted[i - 1]!;
      /* RED WHEN: a read of any step is made a different number of times than at the size before, the vaults' own records written for each vault aside. */
      expect(
        differences(
          'upkeep',
          readsOf(filedForEachVault(was.count, was.vaults)),
          readsOf(filedForEachVault(count, vaults.held)),
          [counts[i - 1]!.label, c.label]
        )
      ).toEqual([]);
      /* RED WHEN: a read that names its records asks more or fewer of a kind than at the size before, other than one more for each one more the company holds where that read is meant to. */
      expect(
        askedOtherThan(c.action, was.count, count, [was.held, counted[i]!.held], [counts[i - 1]!.label, c.label])
      ).toEqual([]);
    });
  }
}

const FIRST: CompanySize = { people: 3, vendors: 2, vaults: 2, proposals: 1 };

/* One of the vaults' own records written for each vault: the seat admitted was given each secret once it published its key. */
const oneForEachVault = (filed: number, vaults: { readonly held: number }): string | null =>
  filed === vaults.held
    ? null
    : `${filed} vault records written for ${vaults.held} vaults, where one for each is written`;

/* Counts the upkeep after an admission at the first size, after growth by vaults alone and after growth by people alone, so a write for each person cannot pass as one for each vault. Call it once, where the file's tests are declared. */
export function upkeepAfterAnAdmissionCountedByWhatGrows(url: string): void {
  onlyThese(runsOfThisCountFile(url), [UPKEEP_AFTER_AN_ADMISSION]);
  const company = aCompanyOf(FIRST);
  const upkeep = async (): Promise<IntentCount> => (await seatAdmittedIn(company)).upkeep;
  upkeepsHeldAsTheyGrow(company, [
    {
      label: 'at the first size',
      action: UPKEEP_AFTER_AN_ADMISSION,
      size: null,
      upkeep,
      writes: oneForEachVault,
      heldToTheOneBefore: false
    },
    {
      label: 'with twice the vaults',
      action: UPKEEP_AFTER_AN_ADMISSION,
      size: { ...FIRST, vaults: 4 },
      upkeep,
      writes: oneForEachVault,
      heldToTheOneBefore: true
    },
    {
      label: 'with twice the people as well',
      action: UPKEEP_AFTER_AN_ADMISSION,
      size: { ...FIRST, vaults: 4, people: 6 },
      upkeep,
      writes: oneForEachVault,
      heldToTheOneBefore: true
    }
  ]);
}

/*
 * The vaults' own records the first upkeep after growth writes for each vault the growth added: none, as each vault is
 * started with a copy of its secret for every seat the roster holds, the seat admitted after the company was made too.
 */
const GIVEN_FOR_EACH_VAULT_ADDED = 0;

/* Counts the first upkeep after the company grows, as an action of its own, at twice and at four times the first size, with a signer admitted first. Call it once, where the file's tests are declared. */
export function upkeepAfterGrowthCounted(url: string): void {
  onlyThese(runsOfThisCountFile(url), [UPKEEP_AFTER_AN_ADMISSION, 'give-vault-keys']);
  const company = aCompanyOf(FIRST);
  const upkeep = (): Promise<IntentCount> => runUpkeep(company, ADA.person);
  const forEachAdded = (filed: number, vaults: { readonly added: number }): string | null =>
    filed === GIVEN_FOR_EACH_VAULT_ADDED * vaults.added
      ? null
      : `${filed} vault records written for ${vaults.added} vaults added, where ${GIVEN_FOR_EACH_VAULT_ADDED} for each are written`;
  upkeepsHeldAsTheyGrow(company, [
    {
      label: 'after a signer is admitted',
      action: UPKEEP_AFTER_AN_ADMISSION,
      size: null,
      upkeep: async () => (await seatAdmittedIn(company)).upkeep,
      writes: oneForEachVault,
      heldToTheOneBefore: false
    },
    {
      label: 'first after the company grows to twice its first size',
      action: 'give-vault-keys',
      size: { people: 6, vendors: 4, vaults: 4, proposals: 2 },
      upkeep,
      writes: forEachAdded,
      heldToTheOneBefore: false
    },
    {
      label: 'first after it grows to four times it',
      action: 'give-vault-keys',
      size: { people: 12, vendors: 8, vaults: 8, proposals: 3 },
      upkeep,
      writes: forEachAdded,
      heldToTheOneBefore: true
    }
  ]);
}

/** Each action that acts on something set up for it first, as run at one size. */
export const setUpRunsOn = (company: Company): Readonly<Record<string, (at: 0 | 1) => Promise<IntentCount>>> => {
  /*
   * A removal of the third seat raised by the founding seat, once, before the first removal counted: a removal raised
   * reads the rounds of the removals open in a call of its own, made once any is open, so every count starts with one open.
   */
  let raised: Promise<IntentCount> | null = null;
  const removalOpen = (): Promise<IntentCount> =>
    (raised ??= byTheFoundingSeat(company, 'remove-signer', { leaf: CY.seat }));
  return Object.freeze({
    [UPKEEP_AFTER_AN_ADMISSION]: async () =>
      filedForEachPolicy(
        filedForEachVault((await seatAdmittedIn(company)).upkeep, company.vaults().length),
        await policiesHeld()
      ),
    'withdraw-waiting-signer': async () => {
      const w = await signerWaitingIn();
      return byTheFoundingSeat(company, 'withdraw-waiting-signer', { signer: w.id, personName: w.name });
    },
    /* Admitting a seat that published its sealing key gives it each vault's secret: one write to each vault's own record. */
    'admit-signer': async () => filedForEachVault((await seatAdmittedIn(company)).admitted, company.vaults().length),
    'remove-signer': async () => {
      const s = await seatAdmittedIn(company);
      await removalOpen();
      return byTheFoundingSeat(company, 'remove-signer', { leaf: s.leaf });
    },
    'change-role': async () => {
      const s = await seatAdmittedIn(company);
      await removalOpen();
      return byTheFoundingSeat(company, 'change-role', {
        leaf: s.leaf,
        role: 'admin',
        address: addressOfWallet(company.wallet(s.person)),
        personName: s.name
      });
    },
    /* A spending policy for one of the company's vaults, in Night: the first vault at the first size, the last at twice it. */
    'set-spending-policy': (at: 0 | 1) =>
      byTheFoundingSeat(company, 'set-spending-policy', {
        vault: company.vaults()[at === 0 ? 0 : company.vaults().length - 1]!,
        token: NIGHT,
        bands: '100:1,500:2,900:2,1000:3',
        periodLimit: '1000',
        periodStart: '0',
        periodLength: '2592000'
      }),
    'raise-waiting-signer': async () => {
      const w = await signerWaitingIn();
      return byTheFoundingSeat(company, 'raise-waiting-signer', {
        signer: w.id,
        personName: w.name,
        readOut: w.fingerprint
      });
    },
    /*
     * A run for the employees admitted, drawn on the device, from the first vault in Night paid in public, for a month of
     * its own at each size: a payee is admitted first, so each run pays someone.
     */
    'raise-run': async (at: 0 | 1) => {
      const p = await company.payeeWaiting();
      await byTheFoundingSeat(company, 'admit-person', {
        kind: 'employee',
        person: p.id,
        personName: p.name,
        fingerprint: p.fingerprint
      });
      const now = Math.floor(Date.now() / 1000);
      return byTheFoundingSeat(company, 'raise-run', {
        period: ['2027-01', '2027-02'][at]!,
        vault: company.vaults()[0]!,
        token: NIGHT,
        form: 'public',
        opensAt: String(now + 3600),
        closesAt: String(now + 86_400)
      });
    }
  });
};

/* Makes a company of the first size and counts the actions the count file at `url` lists, at its first size and at twice it (`sizes`), as `countedAtBothSizes` counts them. Call it once, where the file's tests are declared. */
export function setUpActionsCounted(
  url: string,
  sizes: { readonly first: CompanySize; readonly grown: CompanySize } = {
    first: { people: 3, vendors: 2, vaults: 2, proposals: 1 },
    grown: { people: 6, vendors: 4, vaults: 4, proposals: 2 }
  }
): void {
  const names = runsOfThisCountFile(url);
  const company = aCompanyOf(sizes.first);
  const every = setUpRunsOn(company);
  const runs = Object.fromEntries(Object.entries(every).filter(([n]) => names.includes(n)));
  if (Object.keys(runs).length !== names.length)
    throw new Error(`no action set up for first is named ${names.filter((n) => !Object.hasOwn(every, n)).join(', ')}`);
  const only = [...Object.keys(every), ...COUNTED_ON_THEIR_OWN];
  countedAtBothSizes(company, runs, sizes.grown, { reads: SET_UP_ACTION_PINS, carried: SET_UP_CARRIED_PINS }, [
    {
      name: 'SET_UP_ACTION_PINS',
      about: 'The actions that act on something set up for them first, on the company at its first size.',
      of: 'reads',
      only
    },
    {
      name: 'SET_UP_CARRIED_PINS',
      about:
        "The records the service's answers to each step of an action set up for first carried, on the company at its first size.",
      of: 'carried',
      only
    }
  ]);
}

/* A person invited by link who accepted with their own wallet, raised for a seat by the founding seat's wallet and approved by the second's; the proposal's id on the chain is handed back with them. */
const approvedByLinkIn = async (company: Company): Promise<SignerWaiting & { readonly chainId: string }> => {
  const w = await signerWaitingIn();
  const before = new Set((await keptNow.at(CO).read((reads) => reads.listProposals())).map((p) => p.id));
  await byTheFoundingSeat(company, 'raise-waiting-signer', {
    signer: w.id,
    personName: w.name,
    readOut: w.fingerprint
  });
  const raised = (await keptNow.at(CO).read((reads) => reads.listProposals())).find((p) => !before.has(p.id))!;
  const approved = await runIntent(
    'approve-proposal',
    {
      name: 'approve-proposal',
      fields: {
        ...company.fields,
        proposal: raised.id,
        kind: 'add-signer',
        personName: w.name,
        role: 'approver',
        leaf: w.leaf
      }
    },
    company,
    BO.person
  );
  if (approved.told['state'] !== 'waiting-for-the-invitee')
    throw new Error(
      `the seat raised for ${w.name} was ${String(approved.told['state'])}, not approved for them to take`
    );
  return { ...w, chainId: String(raised.chainId) };
};

/* Counts issuing a seated person's invitation again on a company of its own, at its first size and at twice it, with both invitees seated first. Call it once, where the file's tests are declared. */
export function reissueCounted(url: string): void {
  onlyThese(runsOfThisCountFile(url), COUNTED_ON_THEIR_OWN);
  const company = aCompanyOf({ people: 3, vendors: 2, vaults: 2, proposals: 1 });
  const seatedTwo: SignerWaiting[] = [];
  const reissued = async (at: 0 | 1): Promise<IntentCount> => {
    if (seatedTwo.length === 0) {
      const approved = [await approvedByLinkIn(company), await approvedByLinkIn(company)];
      for (const s of approved) {
        committeeKeyOfLeaf.set(s.leaf, s.wallet.walletKey);
        theInviteeTakesTheSeatHere(s.chainId, s.wallet.holds, s.leaf);
        seatedTwo.push(s);
      }
    }
    const s = seatedTwo[at]!;
    /* The founding seat's upkeep first, uncounted, gives the seats each vault the company has grown by since. */
    await runUpkeep(company, ADA.person);
    return byTheFoundingSeat(company, 'reissue-invitation', { leaf: s.leaf, personName: s.name });
  };
  const only = [...Object.keys(setUpRunsOn(company)), ...COUNTED_ON_THEIR_OWN];
  countedAtBothSizes(
    company,
    { 'reissue-invitation': reissued },
    { people: 6, vendors: 4, vaults: 4, proposals: 1 },
    { reads: SET_UP_ACTION_PINS, carried: SET_UP_CARRIED_PINS },
    [
      {
        name: 'SET_UP_ACTION_PINS',
        about: 'The actions that act on something set up for them first, on the company at its first size.',
        of: 'reads',
        only
      },
      {
        name: 'SET_UP_CARRIED_PINS',
        about:
          "The records the service's answers to each step of an action set up for first carried, on the company at its first size.",
        of: 'carried',
        only
      }
    ]
  );
}

/* The company the counts as money grows run on: a run raised and paid, a one-off payment open and a spending policy set, at its first size and twice each at its grown size. */
const MONEY_FIRST: CompanySize = {
  people: 0,
  vendors: 2,
  vaults: 4,
  proposals: 1,
  runs: 1,
  payments: 1,
  oneOffs: 1,
  policies: 1
};
const MONEY_GROWN: CompanySize = { ...MONEY_FIRST, runs: 2, payments: 2, oneOffs: 2, policies: 2 };
/** Every action a count file counts as the company's money grows: the tables of these counts hold a row for each. */
export const COUNTED_AS_MONEY_GROWS: readonly string[] = [
  'give-vault-keys',
  'invite',
  'change-threshold',
  'admit-person',
  'change-person',
  UPKEEP_AFTER_AN_ADMISSION,
  'withdraw-waiting-signer',
  'admit-signer',
  'raise-waiting-signer',
  'remove-signer',
  'change-role',
  'set-spending-policy',
  'raise-run'
];

/** Counts the actions the count file at `url` lists on a company whose money grows (`MONEY_FIRST`, then `MONEY_GROWN`), into the tables of the counts as money grows. Call it once, where the file's tests are declared. */
export function asMoneyGrowsCounted(url: string): void {
  const names = runsOfThisCountFile(url);
  const company = aCompanyOf(MONEY_FIRST);
  const every = { ...runsOn(company), ...filedRunsOn(company), ...setUpRunsOn(company) };
  const missing = names.filter((n) => !Object.hasOwn(every, n) || !COUNTED_AS_MONEY_GROWS.includes(n));
  if (missing.length > 0) throw new Error(`no action counted as money grows is named ${missing.join(', ')}`);
  const only = COUNTED_AS_MONEY_GROWS;
  countedAtBothSizes(
    company,
    Object.fromEntries(names.map((n) => [n, every[n]!])),
    MONEY_GROWN,
    { reads: AS_MONEY_GROWS_ACTION_PINS, carried: AS_MONEY_GROWS_CARRIED_PINS },
    [
      {
        name: 'AS_MONEY_GROWS_ACTION_PINS',
        about:
          'The actions counted as the company grows its runs, paid runs and one-off payments, on the company at its first size.',
        of: 'reads',
        only
      },
      {
        name: 'AS_MONEY_GROWS_CARRIED_PINS',
        about:
          "The records the service's answers to each step of an action counted as the company grows its runs, paid runs and one-off payments carried, on the company at its first size.",
        of: 'carried',
        only
      }
    ]
  );
}
