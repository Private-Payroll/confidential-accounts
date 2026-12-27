/** Creating a company's vault as one action in the person's wallet, which builds, proves, seals and signs all of it;
 * this page names the company, makes the service calls, and turns where the action ended into a state or reason. */
import { readAccountAddress } from 'midnight-identity/profile/company-label';
import { rosterEntryRefusal, type RosterWitnesses } from 'vaults-core/core/roster-record.js';
import type { SealedAccount } from 'vaults-core/core/types.js';
import { type OpenedVaultKeysOffer, rosterVaultKeys } from 'vaults-core/core/vault-keys.js';
import { READER_REFUSAL, rosterRefusalOf } from 'vaults-core/midnight/secret-readers.js';
import type { CompanyKeyHere } from 'vaults-web-shared/company-key-here.js';
import { actOnACompanyInTheWallet, canOpenCompanies, openKeysWithWallet } from 'vaults-web-shared/keyring.js';
import { type BelievedAccount, provedSeatsOf } from 'vaults-web-shared/roster-here.js';
import { type VaultInfoGiven } from 'vaults-web-shared/vault-created-and-started.js';
import { readersIn } from 'vaults-web-shared/vault-page-doors.js';
import { SAID, type SaidCode, START_STOP, type StartStopCode } from 'vaults-web-shared/vault-start-stops.js';

import { FAULT, Fault } from '../faults.js';
import { readVaultName } from './company-vaults-read.js';
import {
  companyKeysFor,
  companyKeysQuietlyFor,
  directoryHereFor,
  namedIn,
  openedHere,
  openedQuietly,
  type PageView,
  sealedIn
} from './filing-judge.js';
import { keyringFor, keysOnTheWayIn } from './keyring-person.js';
import { ACT_REFUSAL, ACTED, type ActRefusal, refusalOf } from './refusals.js';
import { ACCOUNT_ORIGIN } from './session.js';
import { offersOpenHere } from './vault-keys.js';
import { LIST } from './view-asks.js';

/**
 * Where creating a vault has got to, from the step the wallet is on (`stageOfTheStep`): `building` while it builds,
 * sends and starts the vault, `checking` on every step before and after that, and `done` once it has ended.
 */
export const CREATING = { checking: 'checking', building: 'building', done: 'done' } as const;
export type Creating = (typeof CREATING)[keyof typeof CREATING];

/**
 * The wallet's actions as their entries name them, and the keys of what the create-vault action tells this page when
 * it ends; compared and sent, never shown.
 */
const WALLET = {
  createVault: 'create-vault',
  giveVaultKeys: 'give-vault-keys',
  vault: 'vault',
  said: 'said',
  stopped: 'stopped',
  unfinished: 'unfinished',
  round: 'round',
  approvals: 'approvals',
  needed: 'needed',
  adoption: 'adoption',
  firstSecret: 'first-secret'
} as const;

/**
 * The stage a step of the wallet's create-vault action is shown as: its last two steps are the vault built, sent and
 * started, then the company's records filed again, so the step before the last is the vault's own.
 */
const stageOfTheStep = (at: { readonly step: number; readonly steps: number }): Creating =>
  at.step === at.steps - 1 ? CREATING.building : CREATING.checking;

export { SAID };
export type { SaidCode };

/**
 * What creating a vault, or carrying one on, came to. `said` names each thing the press could not leave in the
 * company's records (its name, or a setup proposal) for the page to word; the vault carries on without them.
 */
export type VaultCreated =
  | { of: typeof ACTED.done; vault: string; said?: readonly SaidCode[] }
  /** Sent and not started: finishing it carries on, unless `stopped` says otherwise. `called` is an unfinished vault's name,
   * `unfinished` how many there are when several, and `unseen` that a step was sent and not confirmed. */
  | {
      of: typeof STARTING.owed;
      vault: string;
      stopped?: StartStopped;
      called?: string;
      unfinished?: number;
      unseen?: true;
    }
  /** One round of its start waits for other signers' approvals: which, and how many it has and needs. */
  | {
      of: typeof STARTING.awaiting;
      vault: string;
      round: 'adoption' | 'first-secret';
      approvals: number;
      needed: number;
      said?: readonly SaidCode[];
    }
  | { of: typeof ACTED.refused; why: ActRefusal };

/** A vault sent whose start is not finished, or waits on other signers. */
export const STARTING = { owed: 'start-owed', awaiting: 'awaiting-approvals' } as const;

/**
 * What stopped a start, and what resolves it, said on the screen in its own words: the wallet or the directory read
 * again, the wallet asked again, the signers set up or changed, or nothing a press can clear (`pressingAgainCanClear`).
 */
export const STOPPED = {
  wallet: 'wallet',
  walletAsk: 'wallet-ask',
  directory: 'directory',
  signers: 'signers',
  mismatch: 'mismatch',
  tooFewApprovers: 'too-few-approvers',
  readersCannotOpen: 'readers-cannot-open',
  anotherSecret: 'another-secret',
  readBackOnly: 'read-back-only',
  earlierVault: 'earlier-vault',
  othersNotRead: 'others-not-read'
} as const;
export type StartStopped = (typeof STOPPED)[keyof typeof STOPPED];
/* An adoption a removal outran is closed and raised again by the setter, so a stop never ends there. */
const STOPPED_BY: Record<Exclude<StartStopCode, typeof START_STOP.adoptionStale>, StartStopped> = {
  [READER_REFUSAL.walletReadNothing]: STOPPED.wallet,
  [READER_REFUSAL.directoryUnread]: STOPPED.directory,
  [READER_REFUSAL.keysNotGiven]: STOPPED.signers,
  [READER_REFUSAL.notSigned]: STOPPED.mismatch,
  [READER_REFUSAL.seatNotHeld]: STOPPED.signers,
  [READER_REFUSAL.rosterNotTheChains]: STOPPED.mismatch,
  [READER_REFUSAL.readerNotASigner]: STOPPED.mismatch,
  [READER_REFUSAL.signerLeftOut]: STOPPED.mismatch,
  [READER_REFUSAL.vaultNotTheCompanys]: STOPPED.mismatch,
  [START_STOP.walletNotAnswered]: STOPPED.walletAsk,
  [START_STOP.tooFewApprovers]: STOPPED.tooFewApprovers,
  [START_STOP.readersCannotOpen]: STOPPED.readersCannotOpen,
  [START_STOP.anotherSecret]: STOPPED.anotherSecret,
  [START_STOP.readBackOnly]: STOPPED.readBackOnly,
  [START_STOP.leftUnfinished]: STOPPED.earlierVault,
  [START_STOP.othersNotRead]: STOPPED.othersNotRead
};

/** Whether finishing the set-up again can clear this stop: not where the vault cannot be set up as it stands. */
export const pressingAgainCanClear = (stopped: StartStopped | undefined): boolean =>
  stopped !== STOPPED.mismatch && stopped !== STOPPED.anotherSecret && stopped !== STOPPED.readBackOnly;

/** Whether a vault can be created now, and if not, why, each said on the screen in its own words. */
export const READY = {
  /** This person's vault keys are given, and no signer's keys are refused. */
  ready: 'ready',
  /** This person has not given their vault keys yet. */
  yoursMissing: 'yours-missing',
  /** A signer's keys are refused against the account. */
  rosterRefused: 'roster-refused',
  /** The company has no contract on the chain, or no label this device can read it by, yet. */
  notOnChain: 'not-on-chain',
  /** The keys saved for this person are not open in this tab: their wallet opens them when they approve. */
  locked: 'locked'
} as const;
type Ready = (typeof READY)[keyof typeof READY];
export type Readiness = { of: Ready } | { of: typeof ACTED.refused; why: ActRefusal };

type Opened = {
  /** The page's view of the company, which everything here was read through. */
  view: PageView;
  sealed: SealedAccount;
  keys: NonNullable<Awaited<ReturnType<typeof keysOnTheWayIn>>>;
  roster: () => Promise<BelievedAccount>;
  /**
   * The company's keys as this device believes them (`companyKeysFor`), read through the view at each call: the view
   * keeps them, so nothing here holds them past its end, and a call once it ended is refused (`ViewEnded`).
   */
  companyKeys(): Promise<CompanyKeyHere>;
};

/** Keys saved for the person that are not open in this tab, and a read that does not ask the wallet to open them. */
const LOCKED = READY.locked;

/**
 * The company as this device opens it for this person, or why not, never with a seat's secret. The wallet is asked to
 * open the saved keys only when `open` says so (a press); a read says they are not open yet (`LOCKED`).
 */
export async function openedForAVault(
  personId: string,
  view: PageView,
  open: boolean
): Promise<Opened | ActRefusal | typeof LOCKED> {
  if (ACCOUNT_ORIGIN === '') return ACT_REFUSAL.notSetUp;
  if (!(await keyringFor(personId))) return ACT_REFUSAL.notSignedIn;
  if (!canOpenCompanies(view.company)) {
    if (!open) return LOCKED;
    await openKeysWithWallet(ACCOUNT_ORIGIN);
  }
  const sealed = await sealedIn(view);
  const keys = await keysOnTheWayIn(view.company);
  if (keys === null) return ACT_REFUSAL.noKeysHere;
  const roster = async () => {
    const account = await (open ? openedHere : openedQuietly)(view, sealed);
    /* The keys for this company were found just above, so it opens; a company that does not is a fault in this code. */
    if (account === null) throw new Fault(FAULT.vaultCompanyDidNotOpen);
    return account;
  };
  const { signingPublicKey } = keys;
  return {
    view,
    sealed,
    keys,
    roster,
    companyKeys() {
      return (open ? companyKeysFor : companyKeysQuietlyFor)(view, sealed, { signingPublicKey });
    }
  };
}

/** Whether a vault can be created now, from what this device believes, never the service's committee: this person's
 * keys are given and `rosterRefusalOf` passes; signers not set up are given later. */
export async function readVaultReadiness(personId: string, view: PageView): Promise<Readiness> {
  try {
    const o = await openedForAVault(personId, view, false);
    if (o === LOCKED) return { of: READY.locked };
    if (typeof o === 'string') return { of: ACTED.refused, why: o };
    const companyLabel = o.sealed.companyLabel;
    const accountAddress = readAccountAddress(o.sealed.contractAddress);
    const authority: unknown = await view.authority();
    const answered: { company?: unknown } = typeof authority === 'object' && authority !== null ? authority : {};
    const offChain = answered.company === null;
    if (offChain || typeof companyLabel !== 'string' || accountAddress === null) return { of: READY.notOnChain };
    const [named, served] = await Promise.all([o.roster(), o.view.list(LIST.vaultKeyOffers)]);
    const believed = await o.companyKeys();
    const offers = offersOpenHere(view.company, served, believed, companyLabel, accountAddress);
    /*
     * The roster as pressing Create would fold it: a signer with no keys takes those of their own open offer, only one
     * the fold would take (`rosterEntryRefusal`) and counted only if their own signing key signed it (`rosterVaultKeys`).
     */
    const withOffers = (taken: (s: BelievedAccount['signers'][number], offer: OpenedVaultKeysOffer) => boolean) => ({
      ...named,
      signers: named.signers.map((s) => {
        const offer =
          s.vaultKeys === undefined || s.vaultKeys === null
            ? offers.get((s.leafCommitment ?? '').toLowerCase())
            : undefined;
        return offer === undefined || !taken(s, offer) ? s : { ...s, vaultKeys: offer.keys };
      })
    });
    const readFor = (roster: typeof named) =>
      directoryHereFor(o.view, companyLabel, accountAddress, believed, async () => roster)();
    const before = await readFor(withOffers(() => true));
    const witnesses: RosterWitnesses = {
      accountId: view.company,
      label: companyLabel,
      account: accountAddress,
      seatsOnTheChain: before.holders.seats,
      directory: provedSeatsOf(before.dir.seats),
      own: null,
      retired: before.dir.seats.filter((x) => x.retired !== null).map((x) => x.seat)
    };
    let dropped = false;
    const takenByTheFold = (s: BelievedAccount['signers'][number], offer: OpenedVaultKeysOffer): boolean => {
      const taken =
        rosterEntryRefusal(
          {
            ...s,
            vaultKeys: offer.keys,
            directoryEntry: { committeeKey: offer.entry.committeeKey, statement: offer.entry.statement }
          },
          witnesses
        ) === null;
      dropped = dropped || !taken;
      return taken;
    };
    const offered = withOffers(takenByTheFold);
    /* An offer the fold would refuse attests nothing: the directory is read again without it. */
    const here = dropped ? await readFor(offered) : before;
    const readers = await readersIn(async () => here).signers();
    const keyed = new Map(rosterVaultKeys(offered).map((r) => [r.signerId, r.keys]));
    const given = (s: BelievedAccount['signers'][number]): boolean => {
      const reader = readers.find((x) => x.id.toLowerCase() === (s.leafCommitment ?? '').toLowerCase());
      return reader !== undefined && (keyed.get(s.id) ?? null) !== null;
    };
    /* The first secret's own check of the signers against the account, over the roster as it would then stand. */
    const refused = rosterRefusalOf({
      company: companyLabel,
      account: accountAddress,
      roster: rosterVaultKeys(offered),
      seats: { seats: here.holders.seats },
      directory: { seats: here.dir.seats, leafOf: here.leafOf }
    });
    const mine = named.signers.find((s) => s.status === 'active' && s.id === o.keys.signerId);
    if (mine === undefined || !given(mine)) return { of: READY.yoursMissing };
    return { of: refused === null ? READY.ready : READY.rosterRefused };
  } catch (e) {
    return { of: ACTED.refused, why: refusalOf(e) };
  }
}

/** What a stopped start of a vault is told as, by the code the wallet's action ended with. */
const STOPPED_BY_CODE = new Map<string, StartStopped>(Object.entries(STOPPED_BY));
const SAID_CODES = new Set<string>(Object.values(SAID));

/**
 * Creates a vault born held by the company's committee, or with `resume` carries on starting that vault: one action in
 * the person's wallet, which builds, proves and signs every step; this page reads back only where it got to.
 */
async function run(
  personId: string,
  view: PageView,
  onStage: (stage: Creating) => void,
  resume?: string,
  info?: VaultInfoGiven,
  over: { readonly retired?: string; readonly beside?: string } = {}
): Promise<VaultCreated> {
  try {
    if (ACCOUNT_ORIGIN === '') return { of: ACTED.refused, why: ACT_REFUSAL.notSetUp };
    if (!(await keyringFor(personId))) return { of: ACTED.refused, why: ACT_REFUSAL.notSignedIn };
    const named = await namedIn(view);
    if (named === null) return { of: ACTED.refused, why: ACT_REFUSAL.didNotFinish };
    onStage(CREATING.checking);
    const called = resume === undefined ? null : await readVaultName(personId, view, resume);
    const ended = await actOnACompanyInTheWallet(
      {
        name: WALLET.createVault,
        ...named,
        ...(resume === undefined ? {} : { vault: resume.toLowerCase(), ...(called === null ? {} : { called }) }),
        ...(info === undefined ? {} : { title: info.name.trim(), about: info.description.trim() }),
        ...over
      },
      ACCOUNT_ORIGIN,
      { onStep: (at) => onStage(stageOfTheStep(at)) }
    );
    const told = ended.outcome ?? {};
    const toldVault = told[WALLET.vault],
      toldSaid = told[WALLET.said];
    const vault = typeof toldVault === 'string' ? toldVault : null;
    const said =
      typeof toldSaid === 'string' ? { said: toldSaid.split(',').filter((c): c is SaidCode => SAID_CODES.has(c)) } : {};
    if (ended.of === 'stopped') {
      if (vault === null) return { of: ACTED.refused, why: ACT_REFUSAL.didNotFinish };
      const stopCode = told[WALLET.stopped];
      const stopped = typeof stopCode === 'string' ? STOPPED_BY_CODE.get(stopCode) : undefined;
      if (stopped === undefined)
        return { of: STARTING.owed, vault, ...(ended.unconfirmed > 0 ? { unseen: true as const } : {}) };
      const earlier = stopped === STOPPED.earlierVault ? await readVaultName(personId, view, vault) : null;
      const unfinished = told[WALLET.unfinished];
      return {
        of: STARTING.owed,
        vault,
        stopped,
        ...(earlier === null ? {} : { called: earlier }),
        ...(typeof unfinished === 'number' && unfinished > 1 ? { unfinished } : {})
      };
    }
    if (vault === null) return { of: ACTED.refused, why: ACT_REFUSAL.didNotFinish };
    onStage(CREATING.done);
    const round = told[WALLET.round];
    if (round === WALLET.adoption || round === WALLET.firstSecret) {
      /* The wallet tells each count as a number; one it did not tell is none. */
      const count = (of: string): number => {
        const n = told[of];
        return typeof n === 'number' ? n : 0;
      };
      return {
        of: STARTING.awaiting,
        vault,
        round,
        approvals: count(WALLET.approvals),
        needed: count(WALLET.needed),
        ...said
      };
    }
    return { of: ACTED.done, vault, ...said };
  } catch (e) {
    return { of: ACTED.refused, why: refusalOf(e) };
  }
}

/**
 * Asks the person's wallet to read their saved keys for this tab, in one window, so their companies open here.
 * Resolves done, or the refusal: no wallet set up, nobody signed in, or the wallet declined.
 */
export async function openYourKeys(
  personId: string
): Promise<{ of: typeof ACTED.done } | { of: typeof ACTED.refused; why: ActRefusal }> {
  if (ACCOUNT_ORIGIN === '') return { of: ACTED.refused, why: ACT_REFUSAL.notSetUp };
  try {
    if (!(await keyringFor(personId))) return { of: ACTED.refused, why: ACT_REFUSAL.notSignedIn };
    await openKeysWithWallet(ACCOUNT_ORIGIN);
    return { of: ACTED.done };
  } catch (e) {
    return { of: ACTED.refused, why: refusalOf(e) };
  }
}

/**
 * CREATE A VAULT for the company, held by the company's committee from its deploy, as one action in the person's
 * wallet. `info`, when given, is the vault's name and description, filed in the company's records right after the deploy.
 * @param beside An unfinished vault the person was told of and chose to make this one beside.
 */
export const createVault = (
  personId: string,
  view: PageView,
  onStage: (stage: Creating) => void,
  info?: VaultInfoGiven,
  beside?: string
): Promise<VaultCreated> => run(personId, view, onStage, undefined, info, beside === undefined ? {} : { beside });

/**
 * Carries on setting up the vault `vault`, sent and not started, from any signer's wallet, which approves its adoption
 * and first secret with this signer's own keys once every key that secret is sealed to checks out.
 * @param info The vault's name and description, filed first for a vault none was filed for; one filed already is kept.
 */
export const finishStarting = (
  personId: string,
  view: PageView,
  vault: string,
  onStage: (stage: Creating) => void,
  info?: VaultInfoGiven
): Promise<VaultCreated> => run(personId, view, onStage, vault, info);

/**
 * Adopts again the vault `vault`, retired under the record `retired` and still holding money, from any signer's
 * wallet, so every way of paying out of the vault opens again.
 */
export const adoptAgain = (
  personId: string,
  view: PageView,
  vault: string,
  retired: string,
  onStage: (stage: Creating) => void
): Promise<VaultCreated> => run(personId, view, onStage, vault, undefined, { retired });

/**
 * Gives this person's vault keys to the company on their own: one action in their wallet, which signs their records
 * key and directory entry, files the entry and offers the company their seat's vault keys.
 */
export async function giveYourVaultKeys(
  personId: string,
  view: PageView
): Promise<{ of: typeof ACTED.done } | { of: typeof ACTED.refused; why: ActRefusal }> {
  try {
    if (ACCOUNT_ORIGIN === '') return { of: ACTED.refused, why: ACT_REFUSAL.notSetUp };
    if (!(await keyringFor(personId))) return { of: ACTED.refused, why: ACT_REFUSAL.notSignedIn };
    const named = await namedIn(view);
    if (named === null) return { of: ACTED.refused, why: ACT_REFUSAL.didNotFinish };
    const ended = await actOnACompanyInTheWallet({ name: WALLET.giveVaultKeys, ...named }, ACCOUNT_ORIGIN);
    return ended.of === 'done' ? { of: ACTED.done } : { of: ACTED.refused, why: ACT_REFUSAL.didNotFinish };
  } catch (e) {
    return { of: ACTED.refused, why: refusalOf(e) };
  }
}
