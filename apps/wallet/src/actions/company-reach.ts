/**
 * What an action on a company reads the company with, in the wallet: nothing the page names is believed until the wallet's
 * own chain read agrees, every service answer is judged here, and the seat's secrets and company key never leave it.
 */
import type { Identity } from 'midnight-identity/keys/derivation';
import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
import type { AccountHoldersRead, AccountPaymentFacts, AccountRoleEntry } from 'midnight-identity/profile/records-key';
import { REQUEST_SCHEMA, type UnlockRequest } from 'midnight-identity/profile/request';
import { unlockKeyFor } from 'midnight-identity/profile/unlock';

import { anchorHeadsKept } from '../../../../packages/web-shared/src/builder-answers-kept.js';
import type { GovernanceDoors } from '../../../../packages/web-shared/src/company-change-on-device.js';
import {
  companyJudges,
  openAccountWith,
  type OpenedAccount,
  seatsAdmittedWith
} from '../../../../packages/web-shared/src/company-judges.js';
import type { CompanyKeyHere } from '../../../../packages/web-shared/src/company-key-here.js';
import type { ViewHeld } from '../../../../packages/web-shared/src/company-view.js';
import { withCompanyKeys } from '../../../../packages/web-shared/src/governed-call-on-device.js';
import { governedCallServiceThrough } from '../../../../packages/web-shared/src/governed-call-through-the-view.js';
import { type HandOver, serviceNotReached } from '../../../../packages/web-shared/src/hand-over.js';
import {
  type AccountKeys,
  type Keyring,
  type SavedAccountKeys,
  withNewSeat
} from '../../../../packages/web-shared/src/keyring-blob.js';
import type { ListsView } from '../../../../packages/web-shared/src/people-read-here.js';
import { signerMaterialOf } from '../../../../packages/web-shared/src/private-state.js';
import {
  manifestFollowing,
  type ManifestService,
  recordsEnteredFor
} from '../../../../packages/web-shared/src/record-entered-here.js';
import type { CompanyRecordAsked, CompanyWrites } from '../../../../packages/web-shared/src/records-source.js';
import {
  AccountNotServed,
  type RosterDoors,
  RosterNotBelieved
} from '../../../../packages/web-shared/src/roster-here.js';
import { firstFiledThrough } from '../../../../packages/web-shared/src/roster-through-the-view.js';
import type { CompanyRecordsHere } from '../../../../packages/web-shared/src/run-rebuilt-here.js';
import { treeKeptHere } from '../../../../packages/web-shared/src/tree-kept-in-the-browser.js';
import { deviceSignerFrom } from '../../../../packages/web-shared/src/vault-page-doors.js';
import type {
  AccountCallChainOnTheWire,
  VaultBuilderClient
} from '../../../../packages/web-shared/src/vault-worker-client.js';
import {
  vaultsReadInTheView,
  type VaultsReadOnce
} from '../../../../packages/web-shared/src/vaults-read-in-the-view.js';
import { SERVED, servedOr } from '../../../../src/core/company-records-served.js';
import { type Hex, HEX64, randomBytes, signingPublicKeyOf, toHex, unwrapKey } from '../../../../src/core/crypto.js';
import { newProposalId } from '../../../../src/core/proposal-filing.js';
import type { SealedAccount, SealedProposal } from '../../../../src/core/types.js';
import { type ServiceOpener } from '../../../../src/midnight/company-service-record.js';
import type { OwnCopyOpener } from '../../../../src/midnight/on-chain-seal.js';
import { payKeyCircuitsHere } from '../../../../src/midnight/pay-key-commitment.js';
import type { OwnPayKeyOpener } from '../../../../src/midnight/pay-key-wraps.js';
import type { OwnWalletDoors } from '../chain/sent-straight-to-the-chain.js';
import { companyAnchorsOnChain, holdersOn, ownChainReadsOf, rolesOn } from '../chain/view-doors.js';
import { FOUNDING_SEAT } from '../keyring/founding-seat.js';
import { ownCopyOpenerFor, ownPayKeyOpenerFor } from '../keyring/own-copy-opener.js';
import { approversHere, runsOutrunHere } from './approvers-here.js';
import { pinTheJoiner } from './company-pin.js';
import {
  companyReachHead,
  entryOwedThroughTheReach,
  pinRefusal,
  type RegistryEntryDoors,
  seatOfThePin
} from './company-reach-head.js';
import { companyServiceHere, serviceOpenerFor, type ServiceRead } from './company-service-read.js';
import { type StepContext, StepRefused, type Words } from './definition.js';
import { type Handed, handOverFor, handOverMarked, sponsorFor } from './hand-over-in-the-wallet.js';
import { stopsFor } from './leaving-read-in-the-wallet.js';
import { payKeysOnTheChainFor, type paymentRecordOf, paymentRecordOnce } from './payments-on-the-chain.js';
import { policiesInTheWallet } from './policy-doors-in-the-wallet.js';

/** The wallet's own reads of the chain an action on a company needs, none of them through the page. */
export interface CompanyChain {
  /** Who holds the account now, or why it could not be read, as this wallet's indexer shows it. */
  holders(account: AccountAddress, label: CompanyLabel): Promise<AccountHoldersRead | Words>;
  /** The account's state and the chain's parameters at one block, for a call built on them. */
  callState(account: AccountAddress): Promise<AccountCallChainOnTheWire | null>;
  /** The account's record of payments, read once from this wallet's indexer, answering which of any entries it holds
   * and which pay keys are sealed to `leaf`. */
  payments?(
    account: AccountAddress,
    label: CompanyLabel
  ): Promise<((entries: readonly string[], leaf?: string) => AccountPaymentFacts) | Words>;
  /** What the account holds under each of these keys, as this wallet's indexer shows it; a vault's spending policy is read from it. */
  roles?(
    account: AccountAddress,
    label: CompanyLabel,
    keys: readonly string[]
  ): Promise<readonly AccountRoleEntry[] | Words>;
  /** The indexer this wallet reads the chain through. */
  readonly indexer: { readonly indexerUri: string; readonly indexerWsUri: string };
  /** The person's own wallet, which pays the fee of a call sent straight to the chain. Absent, no call goes that way. */
  readonly ownWallet?: (identity: Identity, account: number) => OwnWalletDoors;
  /** How this wallet reaches the service the company hosts itself, when the company chose one; absent, the browser's own. */
  readonly ownServiceSend?: typeof fetch;
  /** The network and the account builder this person's entry in the private registry is written with; absent, none is named owed. */
  readonly registryEntry?: RegistryEntryDoors;
}

/**
 * Everything a step reads a company with, from the wallet's own reads and keys, read for that one step through its
 * view of the company (`keptReach`).
 */
export interface CompanyReach {
  readonly accountId: string;
  readonly label: CompanyLabel;
  readonly account: AccountAddress;
  /** This person's seat on the company, as their saved keys hold it. */
  readonly seat: SavedAccountKeys & { readonly scope: Hex };
  /** The seat's leaf, worked out here from its own secrets, and seated on the chain. */
  readonly leaf: Hex;
  /** The company's key this wallet derives for the person, hex. */
  readonly companyKey: Hex;
  /** Opens this seat's sealed copies of a vault's secret, with the sealing key only this wallet derives. */
  readonly ownCopy: OwnCopyOpener;
  /** Opens a pay key sealed to this seat at the account, on the chain or in a change of the company's key. */
  readonly ownPayKey: OwnPayKeyOpener;
  /** The account's record of payments off the chain, read once for the whole reach. */
  readonly paymentRecord: () => ReturnType<typeof paymentRecordOf>;
  /** The step's one view of the company: the judges, the anchor and the record stores read and write through it. */
  readonly stepView: ViewHeld<AccountHoldersRead>;
  /** The company's records read through the step's view: every version of a record asked with `every`. */
  readonly records: (asked: readonly CompanyRecordAsked[]) => Promise<readonly unknown[]>;
  readonly holders: () => Promise<AccountHoldersRead>;
  readonly judges: ReturnType<typeof companyJudges>;
  readonly sealed: SealedAccount;
  /** The company's key this seat was given, opened with the seat's own wrapping secret from the company's record. */
  readonly served: () => Hex;
  readonly companyKeys: CompanyKeyHere;
  readonly roster: () => Promise<OpenedAccount>;
  readonly builder: VaultBuilderClient;
  /** The step's vaults, read together once for the step and kept in its view, for every standing read of a vault. */
  readonly vaultsHere: VaultsReadOnce;
  readonly chain: CompanyChain;
  /** Where every call this action finishes is handed over (`handOverFor`); absent, through our service. */
  readonly handOver?: HandOver;
  /** The company's choice of service as this wallet read it (`companyServiceHere`), or why it could not be read. */
  readonly service?: ServiceRead;
  /** Opens this seat's copy of a version of the company's choice of service, for an act that reads its versions. */
  readonly opener: ServiceOpener;
}

/** The company's key this wallet derives for the person and this company, as it releases it to a page that asks. */
export const companyKeyOf = (
  ctx: Pick<StepContext, 'held' | 'asker'>,
  label: CompanyLabel,
  account: AccountAddress
): Hex => {
  const ask: UnlockRequest = {
    schema: REQUEST_SCHEMA,
    kind: 'unlock',
    requester: ctx.asker,
    purpose: '',
    nonce: 'act',
    expiresAt: 0,
    company: label,
    account
  };
  const key = unlockKeyFor(ctx.held.identity, ask);
  try {
    return toHex(key) as Hex;
  } finally {
    key.fill(0);
  }
};

/** The company's account as the step's view reads it, refused by name when the service served something that is not one. */
const accountServed = async (read: () => Promise<unknown>): Promise<SealedAccount> =>
  servedOr(SERVED.account, await read(), (cause) => new AccountNotServed({ cause }));

/*
 * A seat this wallet kept as waiting for this company, once the chain holds its leaf and the company's key is wrapped to
 * it: its keys under the id that wrap names; null when there is none, or the service does not yet let this person read it.
 */
async function admittedFromWaiting(
  view: CompanyReach['stepView'],
  held: Keyring,
  accountId: string,
  seats: readonly string[],
  builder: VaultBuilderClient
): Promise<AccountKeys | null> {
  const onChain = new Set(seats.map((x) => x.toLowerCase()));
  for (const p of Object.values(held.pendingSeats ?? {})) {
    if (p.accountId !== accountId || typeof p.scope !== 'string' || !HEX64.test(p.scope.toLowerCase())) continue;
    const leaf = (
      await builder.ownSeat({ signingSecret: p.signingSecret, blinding: p.blinding, scope: p.scope })
    ).toLowerCase();
    if (!onChain.has(leaf)) continue;
    let rec: SealedAccount;
    try {
      rec = await accountServed(() => view.current().account());
    } catch (e) {
      if (serviceNotReached(e)) throw e;
      return null;
    }
    const mine = rec.wrappedKeys.find((w) => {
      try {
        unwrapKey(w, p.wrappingSecret);
        return true;
      } catch {
        return false;
      }
    });
    if (mine === undefined) return null;
    const { accountId: _company, signingPublicKey: _key, joining: _joining, ...keys } = p;
    return { ...keys, signerId: mine.signerId };
  }
  return null;
}

/**
 * The refusal when the service cannot be reached for what only it holds (the sealed account, this seat's keys, the
 * roster): nothing can be built without them, so nothing is signed or sent.
 */
export const RECORDS_UNREACHED: Words = Object.freeze({ key: 'act.reach.why.service-unreached' });

/* A read of what only the company's service holds: when the service cannot be reached, the action is refused in words. */
const onlyTheServiceHolds = async <T>(read: () => Promise<T>): Promise<T> => {
  try {
    return await read();
  } catch (e) {
    if (serviceNotReached(e)) throw new StepRefused(RECORDS_UNREACHED);
    throw e;
  }
};

/**
 * The roster this device believes, or none while it believes none (`RosterNotBelieved`), for a read that believes the
 * directory without it; any other failure (the service not reached, the view ended, the action stopped) is thrown.
 */
export const rosterOrNone =
  (roster: () => Promise<Pick<OpenedAccount, 'signers'>>) => async (): Promise<Pick<OpenedAccount, 'signers'>> => {
    try {
      return await roster();
    } catch (e) {
      if (e instanceof RosterNotBelieved) return { signers: [] };
      throw e;
    }
  };

/** What the judges and the step's view are opened with: the company, this seat's keys and the wallet's own reads. */
interface Opening {
  readonly accountId: string;
  readonly label: CompanyLabel;
  readonly account: AccountAddress;
  readonly chain: CompanyChain;
  readonly builder: VaultBuilderClient;
  readonly companyKey: Hex;
  readonly seat: SavedAccountKeys;
  readonly ownPayKey: OwnPayKeyOpener;
  readonly paymentRecord: CompanyReach['paymentRecord'];
  readonly leaf: Hex;
  readonly view: CompanyReach['stepView'];
  readonly refuse: (key: string) => never;
}

/** A sealed account as the judges hand it: its id and the company key wrapped for each signer. */
type SealedAccountKeys = {
  readonly id: string;
  readonly wrappedKeys: readonly ({ readonly signerId?: unknown } & Parameters<typeof unwrapKey>[0])[];
};

/** The judges of the company's filings, every read of theirs through the step's view of the company. */
function judgesThrough(
  o: Opening
): Pick<CompanyReach, 'judges'> & { readonly servedKeyFor: (rec: SealedAccountKeys) => Hex } {
  const servedKeyFor = (rec: SealedAccountKeys): Hex => {
    if (rec.id !== o.accountId) throw new Error('that is not the company this action is on.');
    const wrapped = rec.wrappedKeys.find((w) => w.signerId === o.seat.signerId);
    if (wrapped === undefined) throw new Error("your seat has not been given the company's key yet.");
    return unwrapKey(wrapped, o.seat.wrappingSecret) as Hex;
  };
  const shown = { signerId: o.seat.signerId, signingPublicKey: signingPublicKeyOf(o.seat.signingSecret).toLowerCase() };
  const view = (id: string) => {
    if (id !== o.accountId) throw new Error('that is not the company this action is on.');
    return o.view.current();
  };
  const doors = { view, keysFor: (id: string) => (id === o.accountId ? shown : null), servedKeyFor };
  const judges = companyJudges({
    ...doors,
    indexer: async () => o.chain.indexer,
    builder: async () => o.builder,
    released: (id) => (id === o.accountId ? o.companyKey : null),
    askReleased: async (id) => (id === o.accountId ? o.companyKey : null),
    payKeyOpened: async (id, copy) => (id === o.accountId ? o.ownPayKey(copy.sealed) : null),
    payKeyCircuits: payKeyCircuitsHere,
    chainPayKeys: async (id) => (id === o.accountId ? payKeysOnTheChainFor(o)() : []),
    treeKept: () => treeKeptHere(),
    openAccount: (...a) => openAccountWith(doors, ...a),
    seatsAdmittedFor: (...a) => seatsAdmittedWith(doors, ...a),
    noAccount: () => o.refuse('not-on-chain')
  });
  return { judges, servedKeyFor };
}

/**
 * The step's view of the company: who holds it through this wallet's own chain read, the anchors and heads through the
 * wallet's builder and indexer, the device's own stores, and the directory with its records as the judges believe it.
 */
export const viewOfTheStep = (
  ctx: Pick<StepContext, 'viewFor'>,
  o: Omit<Opening, 'view' | 'companyKey' | 'seat' | 'ownPayKey' | 'paymentRecord' | 'leaf' | 'refuse'>,
  later: { judges?: CompanyReach['judges']; roster?: () => Promise<OpenedAccount>; filer?: string },
  first?: Promise<AccountHoldersRead>
): CompanyReach['stepView'] => {
  let firstRead = first;
  const judges = (): CompanyReach['judges'] =>
    later.judges ??
    (() => {
      throw new Error('the company was read before its judges were opened.');
    })();
  /* Before the reach has opened its roster, the directory is believed without one, as it is to open the company's keys. */
  const roster = rosterOrNone(() => (later.roster ?? (async () => ({ signers: [] })))());
  return ctx.viewFor(
    o.accountId,
    {
      holders: () => {
        const read = firstRead ?? holdersOn(o.chain, o.account, o.label)();
        firstRead = undefined;
        return read;
      },
      onChain: () => companyAnchorsOnChain(o.builder, o.account, o.chain.indexer),
      builder: {
        anchorHeads: anchorHeadsKept(o.builder),
        retiredSeatKeys: (seats) => o.builder.retiredSeatKeys(seats)
      },
      roles: rolesOn(o.chain, o.account, o.label),
      kept: () => treeKeptHere(),
      /* This seat's filing key, once the reach has found the seat: its own entries a header filed again carries. */
      filer: () => later.filer ?? null,
      chain: ownChainReadsOf(o.chain, o.account),
      directory: async (view) => {
        const found = await judges().keysFoundFor(o.accountId, await accountServed(() => view.account()));
        return judges().directoryWithItsRecordsFor(o.accountId, o.label, o.account, found, roster)();
      }
    },
    (view, asked) => judges().heldReaderFor(o.accountId, o.account)(view, asked)
  );
};

/**
 * Reads the company the action names for one step through its one view, refusing (`StepRefused`) a pin, seat, label or
 * chain read that does not agree; a seat kept only as waiting becomes the company's seat once the roster names it.
 */
export async function companyReachFor(
  ctx: StepContext,
  chain: CompanyChain,
  builder: VaultBuilderClient,
  why: (key: string) => Words
): Promise<CompanyReach> {
  const refuse = (key: string): never => {
    throw new StepRefused(why(key));
  };
  const leafOfSeat = async (s: { signingSecret: string; blinding: string; scope: string }): Promise<Hex> =>
    (await builder.ownSeat({ signingSecret: s.signingSecret, blinding: s.blinding, scope: s.scope })).toLowerCase();
  /* Who holds the company is read off the chain before anything is asked of the page; the view starts from that read. */
  let first: Promise<AccountHoldersRead> | undefined;
  const firstRead = (label: CompanyLabel, account: AccountAddress): Promise<AccountHoldersRead> =>
    (first ??= holdersOn(chain, account, label)());
  const head = await companyReachHead(ctx, refuse, {
    seats: async (l, a) => (await firstRead(l, a)).seats,
    leafOf: leafOfSeat,
    chain
  });
  const { accountId, keyring } = head;
  const held = keyring.open().read();
  const read = await firstRead(head.label, head.account);
  const later: { judges?: CompanyReach['judges']; roster?: () => Promise<OpenedAccount>; filer?: string } = {};
  const view = viewOfTheStep(
    ctx,
    { accountId, label: head.label, account: head.account, chain, builder },
    later,
    first
  );
  const kept = held.accounts[accountId];
  const admitted =
    kept === undefined
      ? await onlyTheServiceHolds(() => admittedFromWaiting(view, held, accountId, read.seats, builder))
      : null;
  const saved: SavedAccountKeys = kept ?? admitted ?? refuse('no-seat');
  const scope = typeof saved.scope === 'string' && HEX64.test(saved.scope) ? (saved.scope as Hex) : refuse('no-seat');
  const seat = { ...saved, scope };
  await seatOfThePin(ctx.held.identity, head, seat, refuse);
  const leaf = await leafOfSeat(seat);
  if (!read.seats.some((s) => s.toLowerCase() === leaf)) refuse('seat-not-held');
  return await openedOver(ctx, { head, chain, builder, view, later, seat, leaf, admitted, seats: read.seats, refuse });
}

/** What the reach has read and chosen once the seat is held, for the part of it that opens the company's records. */
interface Seated {
  readonly head: Awaited<ReturnType<typeof companyReachHead>>;
  readonly chain: CompanyChain;
  readonly builder: VaultBuilderClient;
  readonly view: CompanyReach['stepView'];
  readonly later: { judges?: CompanyReach['judges']; roster?: () => Promise<OpenedAccount>; filer?: string };
  readonly seat: SavedAccountKeys & { readonly scope: Hex };
  readonly leaf: Hex;
  readonly admitted: AccountKeys | null;
  readonly seats: readonly string[];
  readonly refuse: (key: string) => never;
}

/** The company's writes through the step's view, refused for any company but the step's own. */
export const writesOfTheStep =
  (r: Pick<CompanyReach, 'accountId' | 'stepView'>): CompanyWrites =>
  async (company, w) => {
    if (company !== r.accountId)
      throw new Error(
        `a write for another company (${company}) was asked through this company's view; nothing was written.`
      );
    return (await r.stepView.current().write([w]))[0];
  };

/** The company's records opened over the seat the reach holds: its key, judges, sealed record, roster and service. */
async function openedOver(ctx: StepContext, o: Seated): Promise<CompanyReach> {
  const { head, chain, builder, view, later, seat, leaf, admitted, refuse } = o;
  const { accountId, label, account, keyring } = head;
  later.filer = signingPublicKeyOf(seat.signingSecret).toLowerCase();
  const companyKey = companyKeyOf(ctx, label, account);
  const ownCopy = ownCopyOpenerFor(ctx.held.identity, label, seat.seat ?? FOUNDING_SEAT, leaf);
  const ownPayKey = ownPayKeyOpenerFor(ctx.held.identity, label, seat.seat ?? FOUNDING_SEAT, {
    account: account.toLowerCase() as Hex,
    leaf
  });
  const paymentRecord = paymentRecordOnce({ chain, account, label });
  const { judges, servedKeyFor } = judgesThrough({
    accountId,
    label,
    account,
    chain,
    builder,
    companyKey,
    seat,
    ownPayKey,
    paymentRecord,
    leaf,
    view,
    refuse
  });
  later.judges = judges;
  const sealed = await onlyTheServiceHolds(() => accountServed(() => view.current().account()));
  if (
    sealed?.id !== accountId ||
    sealed.companyLabel !== label ||
    String(sealed.contractAddress).toLowerCase() !== account
  )
    refuse('not-a-company');
  const companyKeys = await onlyTheServiceHolds(() => judges.companyKeysFor(accountId, sealed, seat));
  const roster = async (): Promise<OpenedAccount> =>
    (await judges.openedHere(await accountServed(() => view.current().account()))) ?? refuse('roster-not-opened');
  later.roster = roster;
  if (admitted !== null) {
    /*
     * A seat kept as waiting is kept as this company's seat once the roster names it active with the leaf the chain
     * holds; then its company is pinned when the person confirmed it (`pinTheJoiner`).
     */
    const named = (await onlyTheServiceHolds(roster)).signers.find(
      (x) => x.id === admitted.signerId && x.status === 'active'
    );
    if (named === undefined || String(named.leafCommitment).toLowerCase() !== leaf) refuse('no-seat');
    await keyring.keep((k) => withNewSeat(k, accountId, admitted));
    const pending = Object.values(keyring.open().read().pendingSeats ?? {}).find(
      (p) => p.accountId === accountId && p.signingSecret === admitted.signingSecret
    );
    if (pending !== undefined) await pinTheJoiner(ctx, pending, leaf, o.seats, account);
  }
  entryOwedThroughTheReach(ctx, chain, head, { ...seat, leaf }, o.seats);
  /*
   * The company's choice of service is opened with the records key this seat's device holds from the company key, or with
   * the company's key at the version's epoch; the keys stay here and the record gets only the opened copy.
   */
  const signer = deviceSignerFrom(leaf, companyKey);
  const opener = serviceOpenerFor(
    accountId,
    signer.signerId,
    (wrapped) => unwrapKey(wrapped, signer.wrappingSecret) as Hex,
    companyKeys
  );
  const records = (asked: readonly CompanyRecordAsked[]): Promise<readonly unknown[]> => view.current().records(asked);
  const service = await companyServiceHere(
    { accountId, records, judges, label, account, companyKeys, roster, opener },
    ctx
  );
  return Object.freeze({
    accountId,
    label,
    account,
    seat,
    leaf,
    companyKey,
    ownCopy,
    ownPayKey,
    paymentRecord,
    holders: () => view.current().holders(),
    judges,
    sealed,
    served: () => servedKeyFor(sealed),
    companyKeys,
    roster,
    builder,
    chain,
    service,
    opener,
    stepView: view,
    records,
    vaultsHere: vaultsReadInTheView(() => view.current(), builder),
    handOver: handOverFor(
      ctx,
      chain,
      service,
      Date.now,
      sponsorFor(ctx.intent, (w) => writesOfTheStep({ accountId, stepView: view })(accountId, w))
    )
  });
}

/**
 * The company as each step of an action reads it: `at` checks the pin, then reads it once per step through that step's
 * view, so nothing read in one step is relied on in the next; `renew` ends the step's read.
 */
export function keptReach(readFor: (ctx: StepContext) => Promise<CompanyReach>) {
  let step: { readonly ctx: StepContext; readonly read: Promise<CompanyReach> } | null = null;
  /* The pin check runs before any reach it is handed, so a reach that skips the head is held to the pin too. */
  const held = async (ctx: StepContext): Promise<CompanyReach> => {
    const refused = pinRefusal(ctx);
    if (refused !== null) throw new StepRefused({ key: `act.${ctx.intent.name}.why.${refused}` });
    return readFor(ctx);
  };
  return {
    at: (ctx: StepContext): Promise<CompanyReach> => {
      if (step === null || step.ctx !== ctx) step = { ctx, read: held(ctx) };
      const mine = step;
      mine.read.catch(() => {
        if (step === mine) step = null;
      });
      return mine.read;
    },
    renew: (): void => {
      const was = step;
      step = null;
      was?.read.then(
        (r) => r.stepView.current().end('the step reads the company again'),
        () => undefined
      );
    }
  };
}

/** The company's lists, records and hand-overs, each read through the step's view as it is when asked. */
export const listsOfTheStep = (r: Pick<CompanyReach, 'stepView'>): ListsView =>
  Object.freeze<ListsView>({
    list: (kind) => r.stepView.current().list(kind),
    records: (asked) => r.stepView.current().records(asked),
    handovers: (people) => r.stepView.current().handovers(people),
    vendorHandovers: (vendors) => r.stepView.current().vendorHandovers(vendors)
  });

/** The company's proposals, as the step's view lists them. */
export const proposalsInTheView = (r: Pick<CompanyReach, 'stepView'>) => async (): Promise<SealedProposal[]> => {
  const listed: unknown = await r.stepView.current().list('proposals');
  return servedOr(
    SERVED.proposals,
    listed,
    (cause) => new Error("the service did not answer with the company's proposals", { cause })
  );
};

/** The company's payroll runs as the service serves them through the step's view, refused when it answers something else. */
export const runsInTheView = (r: Pick<CompanyReach, 'stepView'>) => async () =>
  servedOr(
    SERVED.runs,
    await r.stepView.current().list('runs'),
    (cause) => new Error("the service did not answer with the company's payroll runs", { cause })
  );

/** The step's view's manifest, following the view the step holds now: what is entered through it moves the view's baseline. */
export const manifestOfTheStep = (r: Pick<CompanyReach, 'stepView'>): ManifestService => manifestFollowing(r.stepView);

/** What this seat files is entered as it files it, signed with its own key, through the step's view; nothing more once a removal of its seat is approved (`stopsFor`). */
export const enteredFor = (r: CompanyReach) =>
  recordsEnteredFor(manifestOfTheStep(r), r.accountId, r.seat.signingSecret, stopsFor(r));

/**
 * The company's records as a change to who is seated reads them, the spending policies read and never filed; a payroll
 * run's own records are refused if asked.
 */
export const governanceRecordsFor = (r: CompanyReach): CompanyRecordsHere => {
  const notRead = (what: string) => (): never => {
    throw new Error(`a change to who is seated reads no ${what}.`);
  };
  return {
    directory: r.judges.directoryHereFor(r.accountId, r.label, r.account, r.companyKeys, r.roster),
    people: notRead('person of the company'),
    state: (id) => firstFiledThrough(r.stepView, r.accountId, 'state', id),
    runs: runsInTheView(r),
    proposals: proposalsInTheView(r),
    roundsOnChain: (chainIds) =>
      r.builder.roundsOnChain({ account: r.account, indexer: r.chain.indexer, chainIds, seat: r.seat.signingSecret }),
    payments: {
      paidOnceOf: notRead('payment'),
      paidMovementOf: notRead('payment'),
      read: notRead('payment'),
      payKeyCircuits: {
        earlierSecretOf: notRead('pay key'),
        payKeyCommitmentOf: notRead('pay key'),
        assetBlindingOf: notRead('pay key')
      }
    },
    roundIdentity: { runPayload: notRead('payroll run'), proposalIdOf: notRead('payroll run') },
    policy: notRead('payroll policy'),
    /* `detailsOf` is a table, not a call: each entry refuses, as `open` and `treeOf`, its only readers, do. */
    oneOffs: {
      at: notRead('one-off payment'),
      keys: r.companyKeys,
      detailsOf: { shielded: notRead('one-off payment'), unshielded: notRead('one-off payment') },
      open: notRead('one-off payment'),
      treeOf: notRead('one-off payment')
    },
    /* Read, never filed: a removal counts each vault's approvers at the top band of its policies in force. */
    spendingPolicies: policiesInTheWallet(r)
  };
};

/**
 * The doors a change to who is seated is raised and approved through, from this wallet's own reach: each send marked in
 * `handed`, the chain read by this wallet, and nothing the page says believed.
 */
export function governanceDoorsFor(
  r: CompanyReach,
  sleep: (ms: number) => Promise<void>,
  handed: Handed = { over: false },
  o: { readonly waitMs?: number; readonly everyMs?: number } = {}
): GovernanceDoors & { readonly roster: RosterDoors } {
  const service = governedCallServiceThrough(r.stepView);
  const marked =
    <A extends unknown[], R>(f: (...a: A) => Promise<R>) =>
    (...a: A): Promise<R> => {
      handed.over = true;
      return f(...a);
    };
  const entered = enteredFor(r);
  return {
    service: {
      ...service,
      file: (accountId, body) => {
        if (body.tx !== undefined) handed.over = true;
        return service.file!(accountId, body);
      },
      approve: marked(service.approve),
      send: marked(service.send),
      ...(service.carry === undefined ? {} : { carry: marked(service.carry) }),
      ...(service.cancel === undefined ? {} : { cancel: marked(service.cancel) }),
      /* Not marked: `closed` only has the service record a proposal already closed on the chain; it sends nothing to it. */
      ...(service.closed === undefined ? {} : { closed: service.closed })
    },
    builder: r.builder,
    material: signerMaterialOf(r.seat),
    accountId: r.accountId,
    records: governanceRecordsFor(r),
    leaves: r.judges.leavesFor(r.account),
    handOver: handOverMarked(r.handOver, handed),
    sleep,
    ...(o.waitMs === undefined ? {} : { waitMs: o.waitMs }),
    ...(o.everyMs === undefined ? {} : { everyMs: o.everyMs }),
    filing: {
      seat: r.leaf,
      keyEpoch: r.companyKeys.epoch,
      salt: () => toHex(randomBytes(32)),
      newId: () => newProposalId(),
      entered
    },
    approvers: () => approversHere(r, () => runsOutrunHere(r)),
    vaultName: (vault) => vault,
    roster: withCompanyKeys(
      {
        accountId: r.accountId,
        signingSecret: r.seat.signingSecret as Hex,
        label: r.label,
        account: r.account,
        reads: r.judges.rosterReadsFor(r.accountId, r.label, r.account),
        entered,
        view: r.stepView
      },
      r.companyKeys
    )
  };
}
