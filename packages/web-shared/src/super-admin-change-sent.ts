/** A change of who holds a company's contracts sent from a super admin's own wallet: the account first, then each vault
 * they hold, every one read on the chain before it is sent and believed only once the chain shows it. */
import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
import type { ContractAuthority } from 'midnight-identity/profile/contract-authority';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { authorityWithItsShape } from 'vaults-core/midnight/contract-authority-read.js';
import { sameCommittee, sameCommitteeKey } from 'vaults-core/midnight/vault-committee.js';

import { authorityHere, superAdminsHere } from './committee-here.js';
import type { FromTheChainDoors } from './governance-from-the-chain.js';
import { handedOver, type HandOver, saysNothingWasSent, THE_CHAIN_IS_THE_RECORD } from './hand-over.js';
import type { ProposalFile, SuperAdminSignature } from './proposal-file.js';
import {
  contractSaid,
  countedFor,
  heldByOthers,
  superAdminChangeAgainstTheChain
} from './super-admin-change-checked.js';
import type { Key, SuperAdminDoors } from './super-admin-change-doors.js';
import { CHANGE_STOP, SuperAdminChangeStopped } from './super-admin-change-stops.js';
import { watchedOnTheChain } from './watched-on-the-chain.js';

interface CommitteeAsked {
  readonly committee: readonly Key[];
  readonly threshold: number;
}

/** The signatures that count for one contract, one a place, in increasing order of place. */
type Counted = readonly { readonly index: number; readonly signature: Key }[];

/** What the person is shown before anybody pays: who joins and leaves, how many must then sign, and what stays as it is. */
export interface SuperAdminChangeShown {
  readonly joins: readonly Key[];
  readonly leaves: readonly Key[];
  readonly threshold: number;
  readonly keys: number;
  /** The contracts about to be sent, as a person is told them. */
  readonly sending: readonly string[];
  /** The vaults other keys hold, which these super admins cannot change. */
  readonly notHeld: readonly string[];
}

/** What sending asks of the wallet it runs in. */
export interface SuperAdminSendDoors
  extends Pick<SuperAdminDoors, 'chain' | 'ledger'>, Pick<FromTheChainDoors, 'watch'> {
  readonly handOver: HandOver;
  /** One contract's update, proved, as base64; null when its signatures fall short. */
  readonly build: (update: {
    readonly authority: ContractAuthority;
    readonly address: string;
    readonly to: CommitteeAsked;
    readonly signatures: Counted;
  }) => Promise<string | null>;
  /** Shows the person what is about to be sent, and resolves on their yes. */
  readonly shown: (change: SuperAdminChangeShown) => Promise<void>;
}

/** What was left when the send ended, each as a person is told it; both empty once every contract changed. */
export interface SuperAdminChangeSent {
  /** How many contracts this press changed. */
  readonly changed: number;
  /** Contracts still to change: they wait for the signatures of those who hold them. */
  readonly left: readonly string[];
  readonly notHeld: readonly string[];
}

interface ToSend {
  readonly contract: 'account' | 'vault';
  readonly address: string;
  readonly said: string;
  readonly authority: ContractAuthority;
  readonly signatures: Counted;
}

interface Plan {
  readonly to: CommitteeAsked;
  readonly from: CommitteeAsked;
  readonly toSend: readonly ToSend[];
  readonly notHeld: readonly string[];
}

const says = (e: unknown): string => messageOf(e).replace(/\.\s*$/u, '');

const enoughOrStopped = (c: ToSend): ToSend => {
  if (c.signatures.length < c.authority.threshold)
    throw new SuperAdminChangeStopped(CHANGE_STOP.notEnough, {
      contract: c.said,
      have: c.signatures.length,
      needed: c.authority.threshold
    });
  return c;
};

/** What a change the super admins raised still has to send: nothing until every contract they hold has its signatures. */
async function planOfAChange(doors: SuperAdminSendDoors, file: ProposalFile): Promise<Plan> {
  let read: Awaited<ReturnType<typeof superAdminChangeAgainstTheChain>>;
  try {
    read = await superAdminChangeAgainstTheChain({ ...doors, createdByTheCompany: [], seats: [] }, file, null);
  } catch (e) {
    throw new SuperAdminChangeStopped(CHANGE_STOP.notThisChange, { says: says(e) });
  }
  const { change, seen, named, joinsMissing, notHeld } = read;
  const said = (address: string): string => contractSaid(seen.contracts, address);
  const listed = new Set(seen.contracts.map((c) => c.address));
  const toSend: ToSend[] = [];
  for (const c of named) {
    /* A contract the account does not list is never this company's to send for, whoever named it. */
    if (!listed.has(c.address) || c.current || c.notHeld) continue;
    if (c.authority === null) throw new SuperAdminChangeStopped(CHANGE_STOP.unread, { contract: said(c.address) });
    const signatures = await countedFor(doors, change, c.address, c.authority, file.signatures ?? []);
    toSend.push({
      contract: c.contract,
      address: c.address,
      said: said(c.address),
      authority: c.authority,
      signatures
    });
  }
  if (toSend.length > 0 && joinsMissing.length > 0)
    throw new SuperAdminChangeStopped(CHANGE_STOP.joinsMissing, { count: joinsMissing.length });
  return {
    to: { committee: change.committee, threshold: change.threshold },
    from: change.from,
    toSend: toSend
      .map(enoughOrStopped)
      .sort((a, b) => Number(a.contract !== 'account') - Number(b.contract !== 'account')),
    notHeld: notHeld.filter((a) => listed.has(a)).map(said)
  };
}

/** The vaults that do not follow the committee holding the account yet: each is sent once those who hold it have signed. */
async function planOfFollowing(
  doors: SuperAdminSendDoors,
  account: string,
  signatures: readonly SuperAdminSignature[]
): Promise<Plan> {
  const seen = await superAdminsHere(doors.chain, { account, createdByTheCompany: [], inProgress: null }).catch(
    (e: unknown) => {
      throw new SuperAdminChangeStopped(CHANGE_STOP.notThisChange, { says: says(e) });
    }
  );
  const to: CommitteeAsked = { committee: seen.superAdmins.committee, threshold: seen.superAdmins.threshold };
  const toSend: ToSend[] = [];
  let short: ToSend | null = null;
  for (const c of seen.contracts) {
    if (c.current) continue;
    const said = contractSaid(seen.contracts, c.address);
    if (c.authority === null) throw new SuperAdminChangeStopped(CHANGE_STOP.unread, { contract: said });
    const counted = await countedFor(doors, to, c.address, c.authority, signatures);
    const one: ToSend = { contract: c.contract, address: c.address, said, authority: c.authority, signatures: counted };
    if (counted.length >= c.authority.threshold) toSend.push(one);
    else short ??= one;
  }
  if (toSend.length === 0 && short !== null) enoughOrStopped(short);
  return { to, from: toSend[0]?.authority ?? to, toSend, notHeld: [] };
}

/**
 * Sends one contract's update and waits until the chain shows it. If the counter did not move while the update can
 * still land, it says the contract may still change, never that the update failed.
 */
async function sentAndShown(doors: SuperAdminSendDoors, to: CommitteeAsked, c: ToSend): Promise<void> {
  const { address, authority } = c;
  const movedNow = async (): Promise<ContractAuthority | null> => {
    const now = await authorityHere(doors.chain, address);
    return now !== null && now.counter > authority.counter ? now : null;
  };
  let failed: unknown = null;
  try {
    const tx = await doors.build({ authority, address, to, signatures: c.signatures });
    if (tx === null) enoughOrStopped({ ...c, signatures: [] });
    await handedOver(doors.handOver, {
      tx: tx ?? '',
      call: {
        kind: 'committee-change',
        contract: address,
        circuit: 'committee-change',
        expect: {
          address,
          to: { committee: [...to.committee], threshold: to.threshold },
          onChain: authorityWithItsShape(authority),
          contract: c.contract
        }
      },
      before: THE_CHAIN_IS_THE_RECORD,
      shown: async () => (await movedNow()) !== null
    });
  } catch (e) {
    if (e instanceof SuperAdminChangeStopped) throw e;
    failed = e;
  }
  const nothingWent = failed !== null && saysNothingWasSent(failed);
  const now = nothingWent ? await movedNow() : await watchedOnTheChain(doors, movedNow);
  if (now === null) {
    throw new SuperAdminChangeStopped(nothingWent ? CHANGE_STOP.notSent : CHANGE_STOP.mayBeSent, {
      contract: c.said,
      says: failed === null ? 'the network has not shown it yet' : says(failed)
    });
  }
  if (!sameCommittee(now, to)) throw new SuperAdminChangeStopped(CHANGE_STOP.changedElsewhere, { contract: c.said });
}

/**
 * Sends what is left of a change of who holds the company's contracts, or, with no `change`, brings its vaults to the
 * committee holding its account. Every contract is taken from the account's own lists on the chain, retired vaults too.
 * @throws SuperAdminChangeStopped with what stopped it, before anything is sent or after some of it was
 */
export async function superAdminChangeSent(
  doors: SuperAdminSendDoors,
  asked: {
    readonly company: CompanyLabel;
    readonly account: AccountAddress;
    readonly change: ProposalFile | null;
    readonly signatures: readonly SuperAdminSignature[];
  }
): Promise<SuperAdminChangeSent> {
  const { change, account } = asked;
  const plan =
    change === null
      ? await planOfFollowing(doors, account, asked.signatures)
      : await planOfAChange(doors, { ...change, signatures: asked.signatures });
  if (plan.toSend.length > 0) {
    await doors.shown({
      joins: plan.to.committee.filter((k) => !plan.from.committee.some((x) => sameCommitteeKey(x, k))),
      leaves: plan.from.committee.filter((k) => !plan.to.committee.some((x) => sameCommitteeKey(x, k))),
      threshold: plan.to.threshold,
      keys: plan.to.committee.length,
      sending: plan.toSend.map((c) => c.said),
      notHeld: plan.notHeld
    });
    for (const c of plan.toSend) await sentAndShown(doors, plan.to, c);
  }
  /* Said from the chain as it stands now, by the account's own lists: a vault adopted meanwhile is among those left. */
  const after = await superAdminsHere(doors.chain, {
    account,
    createdByTheCompany: [],
    inProgress: { ...plan.to, contracts: [] }
  });
  const replacing = { ...plan.to, from: plan.from };
  const behind = after.contracts.filter((c) => !c.current);
  const others = change === null ? [] : behind.filter((c) => heldByOthers(c.authority, replacing));
  return {
    changed: plan.toSend.length,
    left: behind.filter((c) => !others.includes(c)).map((c) => contractSaid(after.contracts, c.address)),
    notHeld: others.map((c) => contractSaid(after.contracts, c.address))
  };
}
