/* The wallet actions that each need a company of their own to be counted on (a recovery, a new vault's creation, a vault's retirement, a one-off payment, where payments are proved), counted at the first size and at twice it. */
// First: it registers the mocks, and what is loaded before them keeps the real modules.
import './company-harness.test-support.js';

import { beforeAll, vi } from 'vitest';

import { acmeChain, ORIGIN } from '../../../../src/server/a-company-of-two-seats.test-support.js';
import { ADA, BO } from '../../../../src/server/a-company-whose-signers-change-on-the-chain.test-support.js';
import { ON_THEIR_OWN_ACTION_PINS, ON_THEIR_OWN_CARRIED_PINS } from './action-count-set-up-pins.test-support.js';
import { countedAtBothSizes } from './action-counts.test-support.js';
import { runsOfThisCountFile } from './actions-each-count-file-runs.test-support.js';
import { aCompanyOf, type Company, type IntentCount, runIntent, runUpkeep } from './company-harness.test-support.js';
import { readerCodeFrom } from './own-wallet-double.test-support.js';
import { FILE_FIELDS } from './recovery.js';
import { pinnedIn } from './seats-the-words-make.test-support.js';
import { vaultStartsFinished, withVaultStatesOnTheChain } from './vault-starts-finished.test-support.js';

/** The actions counted here, each on a company of its own. */
export const COUNTED_ALONE: readonly string[] = [
  'recovery',
  'create-vault',
  'retire-vault',
  'one-off-payment',
  'grant-read',
  'choose-company-prover'
];

let landedAlone = 0;
/* Stops the company's records for its devices: both seats' devices read up to the chain's head, then an anchor lands that no device filed with the service. */
const recordsStoppedIn = async (company: Company): Promise<void> => {
  await runUpkeep(company, ADA.person);
  await runUpkeep(company, BO.person);
  landedAlone += 1;
  acmeChain.landAt((0xe0 + landedAlone).toString(16).repeat(32));
};

/* A recovery raised from the founding seat's wallet on a company whose records are stopped, approved from the second seat's
 * wallet, then carried out from the raiser's, the one wallet holding the header the approvals name. */
const recovered = async (company: Company): Promise<IntentCount> => {
  await recordsStoppedIn(company);
  const latest = String(Math.floor(Date.now() / 1000) + 86_400);
  const raised = await runIntent(
    'recovery',
    { name: 'recovery', fields: { ...company.fields, step: 'raise', latest } },
    company,
    ADA.person
  );
  const file = Object.fromEntries(FILE_FIELDS.map((k) => [k, String(raised.told[k])]));
  await runIntent(
    'approve-proposal',
    { name: 'approve-proposal', fields: { ...company.fields, kind: 'recovery', ...file } },
    company,
    BO.person
  );
  const carried = await runIntent(
    'recovery',
    { name: 'recovery', fields: { ...company.fields, step: 'carry', ...file } },
    company,
    ADA.person
  );
  if (carried.told['state'] !== 'carried-out')
    throw new Error(`the recovery approved was ${String(carried.told['state'])}, not carried out`);
  /* The carrier's wallet files the recovery's header again first: no other wallet holds it. */
  await runUpkeep(company, ADA.person);
  await runUpkeep(company, BO.person);
  return raised;
};

/* The founding seat's wallet holds the company as the one it created, as the wallet that created the company does. */
const heldAsCreated = (company: Company): void => {
  const ada = company.wallet(ADA.person);
  ada.kept = pinnedIn(ada.kept, company.fields.company, company.fields.account, 'created');
};

/*
 * The founding seat gives its vault keys from its own wallet, so the roster holds its keys and directory entry before a
 * vault is created: each creation counted after it is the one every later creation is, which offers nothing.
 */
const keysGivenByTheFoundingSeat = async (company: Company): Promise<void> => {
  heldAsCreated(company);
  await runIntent('give-vault-keys', { name: 'give-vault-keys', fields: company.fields }, company, ADA.person);
};

/*
 * A new vault created from the founding seat's own wallet: built, deployed through the service and read back as deployed,
 * then its adoption raised. The account asks more approvals than the raise counts, so the action ends waiting for them.
 */
const vaultCreated = async (company: Company): Promise<IntentCount> => {
  heldAsCreated(company);
  const made = await runIntent('create-vault', { name: 'create-vault', fields: company.fields }, company, ADA.person);
  if (made.told['round'] !== 'adoption')
    throw new Error(
      `the new vault ${String(made.told['vault'])} was left at ${JSON.stringify(made.told)}, not waiting for its adoption's approvals`
    );
  return made;
};

globalThis.fetch = withVaultStatesOnTheChain(globalThis.fetch.bind(globalThis));

/* A vault started as the product starts it, created from the founding seat's wallet and adopted from the second seat's, then its first secret's run raised and approved. Hands back the vault. */
const vaultStarted = async (company: Company): Promise<string> => {
  const made = await vaultCreated(company);
  await vaultStartsFinished(company);
  return String(made.told['vault']);
};

/* A new vault created once the one created before it is finished: while one is not, no other is made unasked. */
const aVaultMoreCreated = async (company: Company): Promise<IntentCount> => {
  await vaultStartsFinished(company);
  return vaultCreated(company);
};

/* A started vault's retirement raised from the founding seat's own wallet; the account asks more approvals than the raise counts. */
const retireRaised = async (company: Company): Promise<IntentCount> => {
  const vault = await vaultStarted(company);
  return runIntent('retire-vault', { name: 'retire-vault', fields: { ...company.fields, vault } }, company, ADA.person);
};

/*
 * A reader of its own at each size given the accountant's read from the founding seat's wallet, by the code the reader's
 * own wallet signs; the company asks two approvals, so the change to its readers waits for a second seat's signature.
 */
const readGranted = async (company: Company, at: 0 | 1): Promise<IntentCount> => {
  const person = `usr_reader${at + 1}`;
  const code = readerCodeFrom(150 + at, {
    company: company.fields.company,
    account: company.fields.account,
    person,
    origin: ORIGIN
  });
  const given = await runIntent(
    'grant-read',
    { name: 'grant-read', fields: { ...company.fields, code, role: 'accountant' } },
    company,
    ADA.person
  );
  if (given.told['state'] !== 'waiting-for-signers')
    throw new Error(`the read given was left at ${JSON.stringify(given.told)}, not waiting for a second seat`);
  return given;
};

/* The ledger's own major version, which is all a wallet reads of the answer. */
const LEDGER = 9;
const PROVER = 'https://prover.acme.example';
/* The company's own proof server as a wallet asks whether it is one: it answers its version, and is asked nothing else. */
const proverAnswering = () => {
  const own = globalThis.fetch;
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (at, init) => {
    const { origin, pathname } = new URL(at instanceof Request ? at.url : at);
    if (origin !== PROVER) return own(at, init);
    if (pathname !== '/version') throw new Error(`the proof server is asked only its version here, not ${pathname}`);
    return new Response(`${LEDGER}.0.0`);
  });
};

/* The founding seat's wallet chooses the company's own proof server, recorded and in force once the act ends. */
const proverChosen = async (company: Company): Promise<IntentCount> => {
  const prover = proverAnswering();
  const chosen = await runIntent(
    'choose-company-prover',
    {
      name: 'choose-company-prover',
      fields: { ...company.fields, prover: 'own', at: PROVER }
    },
    company,
    ADA.person
  ).finally(() => prover.mockRestore());
  if (chosen.told['state'] !== 'in-force')
    throw new Error(`the choice was left at ${JSON.stringify(chosen.told)}, not in force`);
  return chosen;
};

/**
 * Counts the one action of the ones counted here that the count file at `url` lists, on a company of its own, at its
 * first size and at twice it. Call it where the file's tests are declared, once.
 */
export function countedOnACompanyOfItsOwn(url: string): void {
  const listed = runsOfThisCountFile(url);
  if (listed.length !== 1)
    throw new Error(
      `a count file of an action counted on a company of its own lists one action, not ${listed.join(', ')}`
    );
  const name = listed[0]!;
  const company = aCompanyOf({ people: 3, vendors: 2, vaults: 2, proposals: 1 });
  const every: Readonly<Record<string, (at: 0 | 1) => Promise<IntentCount>>> = {
    recovery: () => recovered(company),
    'create-vault': () => aVaultMoreCreated(company),
    'retire-vault': () => retireRaised(company),
    'one-off-payment': () => company.oneOffRaised(),
    'grant-read': (at) => readGranted(company, at),
    'choose-company-prover': () => proverChosen(company)
  };
  if (!Object.hasOwn(every, name)) throw new Error(`no action counted on a company of its own is named ${name}`);
  if (name === 'create-vault') beforeAll(() => keysGivenByTheFoundingSeat(company), 160_000);
  countedAtBothSizes(
    company,
    { [name]: every[name]! },
    { people: 6, vendors: 4, vaults: 4, proposals: 2 },
    { reads: ON_THEIR_OWN_ACTION_PINS, carried: ON_THEIR_OWN_CARRIED_PINS },
    [
      {
        name: 'ON_THEIR_OWN_ACTION_PINS',
        about: 'The actions counted each on a company of its own, on the company at its first size.',
        of: 'reads',
        only: COUNTED_ALONE
      },
      {
        name: 'ON_THEIR_OWN_CARRIED_PINS',
        about:
          "The records the service's answers to each step of an action counted on a company of its own carried, on the company at its first size.",
        of: 'carried',
        only: COUNTED_ALONE
      }
    ]
  );
}
