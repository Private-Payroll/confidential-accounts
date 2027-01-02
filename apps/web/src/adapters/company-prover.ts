/* Where a company's payments are proved, as the page reads it and asks the wallet to change it. */
import { NETWORK } from 'midnight-identity/network';
import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
import type { Hex } from 'vaults-core/core/crypto.js';
import {
  COMPANY_PROVER_RECORD,
  type CompanyProver,
  HOSTED_PROVERS,
  type ProvingService,
  provingServiceNamed
} from 'vaults-core/midnight/company-prover-record.js';
import { serviceAddressRefusal } from 'vaults-core/midnight/company-service-record.js';
import type { CompanyKeyHere } from 'vaults-web-shared/company-key-here.js';
import { companyProverHere, companyProversBefore, PROVER_STATE } from 'vaults-web-shared/company-prover-here.js';
import { serviceOpenerFor, type ServiceReach } from 'vaults-web-shared/company-service-here.js';
import { mayFileHere } from 'vaults-web-shared/may-file-here.js';
import { MINUTES_FOR_ONE_CALL } from 'vaults-web-shared/minutes-for-one-call.js';
import {
  chooseProverInTheWallet,
  proposalOutcomeOf,
  type ProverAsked,
  rotateVaultSecretsInTheWallet,
  rotationOutcomeOf,
  RUN_FORM,
  type RunForm
} from 'vaults-web-shared/proposal-in-the-wallet.js';
import type { ActOutcome } from 'vaults-web-shared/wallet-act.js';

import type { PageView } from './filing-judge.js';
import { namedBefore } from './named-before.js';
import { type ActRefusal, refusalOf } from './refusals.js';
import { serviceReachIn } from './service-acts.js';
import { ACCOUNT_ORIGIN, stepsTo } from './session.js';

export {
  HOSTED_PROVERS,
  MINUTES_FOR_ONE_CALL,
  PROVER_STATE,
  type ProverAsked,
  RUN_FORM,
  type RunForm,
  serviceAddressRefusal
};
export type { CompanyProver, ProvingService };

type Here = Awaited<ReturnType<typeof companyProverHere>>;

/** What a screen is told of where the company's payments are proved. */
export interface ProverSaid {
  readonly inForce: Here['inForce'];
  readonly notUsed: Here['notUsed'];
  readonly waiting: Here['waiting'];
  readonly unread: Here['unread'];
  /**
   * Whether a new choice may be filed. It may be even when the last one could not be read, as long as its number and
   * digest are known.
   */
  readonly mayFile: boolean;
  /** This person's seat, to say a choice is theirs; null where it is not known. */
  readonly you: string | null;
  /** Whether this person's seat may choose; null where the directory was not read. */
  readonly mayChoose: boolean | null;
  /** The services used earlier, without the one in force; read only when this is called. */
  readonly before: () => ReturnType<typeof companyProversBefore>;
}

/** The service in force, or null where payments are proved on the device of who pays. */
export const serviceInUse = (said: ProverSaid | undefined): ProvingService | null => {
  const choice = said?.inForce?.choice;
  return choice === undefined || choice.prover === 'device' ? null : choice;
};

/** The three places a payment can be proved, by the wallet's word for each. */
export const PROVER_PICK = { device: 'device', own: 'own', hosted: 'hosted' } as const;

/** The value that stands for `choice` in the list of places; for a hosted service, its id. */
export const pickOf = (choice: CompanyProver): string =>
  choice.prover === PROVER_PICK.hosted ? choice.id : choice.prover;

/** What the wallet is asked for when `pick` is chosen, with the address typed for the company's own server. */
export const askedOf = (pick: string, at: string): ProverAsked =>
  pick === PROVER_PICK.own
    ? { prover: PROVER_PICK.own, at }
    : pick === PROVER_PICK.device
      ? { prover: PROVER_PICK.device }
      : { prover: PROVER_PICK.hosted, service: pick };

/** The choice an ask would file. */
export const choiceOf = (asked: ProverAsked): CompanyProver =>
  asked.prover === PROVER_PICK.hosted ? { prover: PROVER_PICK.hosted, id: asked.service } : asked;

/** A service by the name people know it by and its address on this network, or null where it has none here. */
export const serviceNamed = (service: ProvingService): { readonly name: string; readonly at: string | null } =>
  provingServiceNamed(service, NETWORK);

/** The company's choice as the page's own read of the company finds it, asking for no key of this seat's own. */
export async function proverOfTheRead(
  companyKeys: CompanyKeyHere,
  o: {
    readonly view: PageView;
    readonly label: CompanyLabel;
    readonly account: AccountAddress;
    readonly roster: ServiceReach['roster'];
    readonly directory: Parameters<typeof serviceReachIn>[1]['directory'];
    readonly ownKey: Hex;
  }
): Promise<ProverSaid> {
  const { view, directory, ownKey } = o;
  /* The copy sealed to the company's key opens here; this page holds no wrapping key of a seat. */
  const opener = serviceOpenerFor(view.company, '', () => '' as Hex, companyKeys);
  const reach = serviceReachIn(view, {
    directory,
    label: o.label,
    account: o.account,
    companyKeys,
    roster: o.roster,
    opener
  });
  const { inForce, notUsed, waiting, unread, next } = await companyProverHere(reach);
  let you: string | null = null;
  let mayChoose: boolean | null = null;
  try {
    const here = await directory();
    you = here.dir.seats.find((s) => s.signingKey.toLowerCase() === ownKey)?.seat ?? null;
    mayChoose = (await mayFileHere(directory, ownKey, COMPANY_PROVER_RECORD.kind)) === null;
  } catch {
    /* A directory that cannot be read offers no change, and says nothing of who may make one. */
  }
  const chosen = inForce?.choice ?? null;
  return {
    inForce,
    notUsed,
    waiting,
    unread,
    mayFile: unread === null || next !== null,
    you,
    mayChoose,
    before: () => companyProversBefore(reach, chosen)
  };
}

/** Why a choice the wallet was asked to file did not stand, as the page tells it. */
export const PROVER_WHY = {
  anotherFirst: 'another-first',
  anotherRecorded: 'another-recorded',
  notAnswering: 'not-answering',
  tooLate: 'too-late',
  notAdmin: 'not-admin',
  unread: 'unread',
  keyBeingChanged: 'key-being-changed',
  stopped: 'stopped',
  other: 'other'
} as const;
export type ProverWhy = (typeof PROVER_WHY)[keyof typeof PROVER_WHY];

const WHY_OF_CODE: Readonly<Record<string, ProverWhy>> = {
  'filed-meanwhile': PROVER_WHY.anotherFirst,
  'another-recorded': PROVER_WHY.anotherRecorded,
  'not-answering': PROVER_WHY.notAnswering,
  'too-late': PROVER_WHY.tooLate,
  'role-may-not-file': PROVER_WHY.notAdmin,
  'seat-not-believed': PROVER_WHY.notAdmin,
  unread: PROVER_WHY.unread,
  'key-being-changed': PROVER_WHY.keyBeingChanged
};

const CODE = /^act\.choose-company-prover\.why\.([a-z-]+)$/u;

const proverWhyOf = (refused: string | undefined): ProverWhy => {
  if (refused === undefined) return PROVER_WHY.stopped;
  const code = CODE.exec(refused)?.[1] ?? '';
  return Object.hasOwn(WHY_OF_CODE, code) ? WHY_OF_CODE[code]! : PROVER_WHY.other;
};

export const PROVER_ACTED = { said: 'said', stopped: 'stopped', refused: 'refused' } as const;

export type ProverActed =
  | { readonly of: typeof PROVER_ACTED.said; readonly state: string }
  | { readonly of: typeof PROVER_ACTED.stopped; readonly why: ProverWhy }
  | { readonly of: typeof PROVER_ACTED.refused; readonly why: ActRefusal };

/* The wallet tells where the choice stands even when the act did not end done, and that is what the page says. */
const proverActedOf = (ended: ActOutcome): ProverActed => {
  const { state } = proposalOutcomeOf(ended);
  if (state !== null) return { of: PROVER_ACTED.said, state };
  return ended.of === 'done'
    ? { of: PROVER_ACTED.said, state: PROVER_STATE.unread }
    : { of: PROVER_ACTED.stopped, why: proverWhyOf(ended.refused) };
};

/** Files where the company's payments are proved through the wallet. The page reads the company again after it. */
export async function chooseProver(
  personId: string,
  view: PageView,
  asked: ProverAsked,
  onStep?: (step: number, steps: number) => void
): Promise<ProverActed> {
  try {
    const named = await namedBefore(personId, view);
    if (typeof named === 'string') return { of: PROVER_ACTED.refused, why: named };
    return proverActedOf(await chooseProverInTheWallet({ ...named, ...asked }, ACCOUNT_ORIGIN, stepsTo(onStep)));
  } catch (e) {
    return { of: PROVER_ACTED.refused, why: refusalOf(e) };
  }
}

export const SECRET_ACTED = {
  secret: 'secret',
  raised: 'raised',
  open: 'open',
  unfinished: 'unfinished',
  refused: 'refused'
} as const;

export type SecretActed =
  | { readonly of: Exclude<(typeof SECRET_ACTED)[keyof typeof SECRET_ACTED], 'refused'> }
  | { readonly of: typeof SECRET_ACTED.refused; readonly why: ActRefusal };

const ALREADY_OPEN = 'act.rotate-vault-secrets.why.already-open';

const secretActedOf = (ended: ActOutcome): SecretActed => {
  if (ended.of !== 'done' && ended.refused === ALREADY_OPEN) return { of: SECRET_ACTED.open };
  const { vaults } = rotationOutcomeOf(ended);
  if (vaults?.rotated === 1) return { of: SECRET_ACTED.secret };
  return { of: vaults?.awaiting === 1 ? SECRET_ACTED.raised : SECRET_ACTED.unfinished };
};

/** Asks the person's wallet for a new secret for one vault, though nothing is owed. */
export async function giveNewVaultSecret(
  personId: string,
  view: PageView,
  vault: string,
  onStep?: (step: number, steps: number) => void
): Promise<SecretActed> {
  try {
    const named = await namedBefore(personId, view, vault);
    if (typeof named === 'string') return { of: SECRET_ACTED.refused, why: named };
    const ask = { ...named, vault: vault.toLowerCase() };
    return secretActedOf(await rotateVaultSecretsInTheWallet(ask, ACCOUNT_ORIGIN, stepsTo(onStep)));
  } catch (e) {
    return { of: SECRET_ACTED.refused, why: refusalOf(e) };
  }
}
