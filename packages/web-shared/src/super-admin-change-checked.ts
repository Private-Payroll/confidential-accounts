/** A change of the super admins read against the chain: what a file must say, which contracts it moves and which other
 * keys hold, and the signatures that count on each. */
import { sha256 } from '@noble/hashes/sha2.js';
import { othersHold, superAdminChangeBytes } from 'midnight-identity/profile/committee-sign';
import {
  type AccountAddress,
  type CompanyLabel,
  readAccountAddress,
  readCompanyLabel
} from 'midnight-identity/profile/company-label';
import type { ContractAuthority } from 'midnight-identity/profile/contract-authority';
import { contractNamed } from 'midnight-identity/profile/contract-named';
import { type SuperAdminChangeOnTheWire } from 'midnight-identity/profile/request';
import { toHex } from 'vaults-core/core/crypto.js';
import { sameCommittee, sameCommitteeKey } from 'vaults-core/midnight/vault-committee.js';

import {
  authorityHere,
  type SuperAdminChangeInProgress,
  type SuperAdminsSeen,
  superAdminsSeenHere
} from './committee-here.js';
import { refusedBeforeSending } from './hand-over.js';
import {
  type ProposalFile,
  proposalFileRefusal,
  signatureListRefusal,
  type SuperAdminSignature
} from './proposal-file.js';
import type { Key, SuperAdminDoors } from './super-admin-change-doors.js';

type CommitteeHeld = { readonly committee: readonly Key[]; readonly threshold: number };

export const isSuperAdminFile = (file: ProposalFile): boolean =>
  (file.change as { kind?: unknown } | undefined)?.kind === 'super-admins';

/** The change's identity: the hash of its bytes. */
export const superAdminChangeId = (
  company: string,
  account: string,
  salt: string,
  change: SuperAdminChangeOnTheWire
): string => toHex(sha256(superAdminChangeBytes(company, account, salt, change)));

/**
 * The keys a change of the super admins adds: those on the committee it installs that are missing from the chain's
 * committee of some contract still to move. The chain's committees are read, never taken from the file.
 */
export const joiningKeys = (
  committee: readonly Key[],
  holders: readonly { readonly committee: readonly Key[] }[]
): readonly Key[] => committee.filter((k) => holders.some((h) => !h.committee.some((x) => sameCommitteeKey(x, k))));

/** Why nothing goes further while joining keys are missing, in words for the person. */
export const joinsHeld = (n: number): string =>
  `${n} joining key${n === 1 ? ' has' : 's have'} not signed the change with ${n === 1 ? 'its' : 'their'} own key`;

/** The update one contract is moved by: the committee installed, signed at the counter the chain holds it at. */
const updateBytes = (
  doors: Pick<SuperAdminDoors, 'ledger'>,
  address: string,
  counter: bigint,
  change: CommitteeHeld
): Promise<Uint8Array> =>
  doors.ledger.updateBytes({
    vault: address,
    counter,
    to: { committee: change.committee, threshold: change.threshold }
  });

/*
 * The signatures that count for one contract now. Each is made over the update at the contract's present counter, by a
 * key at a place on its present committee, and verifies there; one per place, in increasing order.
 */
export async function countedFor(
  doors: Pick<SuperAdminDoors, 'ledger'>,
  change: CommitteeHeld,
  address: string,
  now: ContractAuthority,
  signatures: readonly SuperAdminSignature[]
): Promise<readonly { readonly index: number; readonly signature: Key }[]> {
  const data = await updateBytes(doors, address, now.counter, change);
  const byIndex = new Map<number, Key>();
  for (const s of signatures) {
    if (s.address.toLowerCase() !== address || s.counter !== now.counter.toString() || byIndex.has(s.index)) continue;
    const key = now.committee[s.index];
    if (key === undefined) continue;
    if (await doors.ledger.signedBy(key, data, s.signature))
      byIndex.set(s.index, { tag: s.signature.tag, value: s.signature.value });
  }
  return [...byIndex].sort(([a], [b]) => a - b).map(([index, signature]) => ({ index, signature }));
}

/** Where one contract of a change of the super admins stands, as this device read it off the chain. */
export interface SuperAdminContractStanding {
  readonly contract: 'account' | 'vault';
  readonly address: string;
  /** `current`, `waiting`, `ready`, `moved` (its counter moved, so the old signatures are spent), `unreadable`, or
   * `not-held`: a vault other keys hold, which these super admins can never move and which holds nothing else back. */
  readonly state: 'current' | 'waiting' | 'ready' | 'moved' | 'unreadable' | 'not-held';
  readonly have: number;
  readonly required: number;
  readonly why: string | null;
}

/** Where a change of the super admins stands, read on this device: every device reads the same from the chain and the file. */
export interface SuperAdminChangeProgress {
  /** The super admins and the company's contracts as this device shows them, the change in progress included. */
  readonly seen: SuperAdminsSeen;
  /** Joining keys, read from each contract's committee on the chain, that have not signed the change themselves: no wallet signs, nothing counts ready and nothing is sent while any is listed. */
  readonly joinsMissing: readonly Key[];
  readonly contracts: readonly SuperAdminContractStanding[];
  /** Every vault of the company other keys hold on the chain, named by the change or not: it stays as it is. */
  readonly notHeld: readonly string[];
  /** Whether every contract still to move may be sent now, and at least one is. */
  readonly ready: boolean;
  /** True once every contract these super admins hold has the change's committee, read from the chain now. */
  readonly done: boolean;
  /** Why it goes no further yet, in words for the person; null when nothing holds it back. */
  readonly held: string | null;
}

/** One contract a change names, as this device read it: `confirmed` when the account's lists or the company's own records here show it is the company's. */
interface NamedContract {
  readonly contract: 'account' | 'vault';
  readonly address: string;
  /** The counter the change names for it. */
  readonly counter: string;
  readonly authority: ContractAuthority | null;
  readonly why: string | null;
  readonly current: boolean;
  readonly confirmed: boolean;
  /** Other keys hold it on the chain than the committee the change replaces or installs. */
  readonly notHeld: boolean;
}

/** The change in progress as `superAdminsHere` compares contracts with it. */
const inProgressOf = (change: SuperAdminChangeOnTheWire): SuperAdminChangeInProgress => ({
  committee: change.committee.map((k) => ({ tag: k.tag, value: k.value.toLowerCase() })),
  threshold: change.threshold,
  contracts: change.contracts.map((c) => ({ address: c.address, counter: BigInt(c.counter) }))
});

/** Whether a vault is held by other keys than the super admins a change replaces: they can never sign for it, so it is
 * named to the person and stops nothing. */
export const heldByOthers = (
  now: CommitteeHeld | null,
  change: CommitteeHeld & { readonly from: CommitteeHeld }
): boolean => now !== null && othersHold(now, change);

/** How a person is told which contract is meant, by its place on the account as the wallet's window counts it. */
export const contractSaid = (contracts: SuperAdminsSeen['contracts'], address: string): string => {
  const account = contracts.find((c) => c.contract === 'account')?.address ?? '';
  const listed = contracts.filter((c) => c.foundBy.some((by) => by === 'adopted' || by === 'retired'));
  return contractNamed(
    listed.map((c) => c.address),
    account,
    address
  );
};

/** The company and account a file names, read as a wallet takes them, or refused. */
export function companyOf(file: Pick<ProposalFile, 'company' | 'account'>): {
  company: CompanyLabel;
  account: AccountAddress;
} {
  const company = readCompanyLabel(file.company);
  const account = readAccountAddress(file.account?.toLowerCase());
  if (company === null || account === null)
    throw new Error("the company is not named by its label and its account's address. Nothing was built or sent");
  return { company, account };
}

/* The change a file carries, its shape, its identity and its joining keys' signatures checked. */
async function changeInTheFile(doors: Pick<SuperAdminDoors, 'ledger'>, file: ProposalFile) {
  const why = proposalFileRefusal(file);
  if (why !== null) throw new Error(`${why}. Nothing was built or sent`);
  const change = file.change;
  if (change.kind !== 'super-admins')
    throw refusedBeforeSending(
      new Error('what our service holds is not a change of the super admins. Nothing was built or sent')
    );
  const { company, account } = companyOf(file);
  if (superAdminChangeId(company, account, file.salt, change) !== file.chainId.toLowerCase()) {
    throw new Error(
      'what our service holds is not the change that was signed. Nothing was built or sent. Do not approve it; ask the super admin who raised it'
    );
  }
  const bytes = superAdminChangeBytes(company, account, file.salt, change);
  for (const j of file.joined ?? []) {
    if (!change.committee.some((x) => sameCommitteeKey(x, j.key)))
      throw new Error(
        'what our service holds carries a signature from a key the change does not add. Nothing was built or sent. Do not approve it'
      );
    if (!(await doors.ledger.joinedBy(bytes, j.key, j.signature))) {
      throw new Error(
        "what our service holds is not the change that was signed: a joining key's signature is not over it. Nothing was built or sent. Do not approve it; ask its holder to sign the change again"
      );
    }
  }
  return { company, account, change, bytes };
}

/* The change is the account's next only while the account sits at its raised counter under the committee it replaces, or
 * has just taken it: a change that ran or was turned down is never taken again. */
function refuseUnlessNext(seen: SuperAdminsSeen, change: SuperAdminChangeOnTheWire): void {
  const raisedAt = BigInt(change.contracts[0]!.counter);
  const atFrom = sameCommittee(seen.superAdmins, change.from) && seen.superAdmins.counter === raisedAt;
  const atTo =
    sameCommittee(seen.superAdmins, { committee: change.committee, threshold: change.threshold }) &&
    seen.superAdmins.counter === raisedAt + 1n;
  if (!atFrom && !atTo) {
    throw new Error(
      "the company's account, as your wallet's indexer shows it, is not held by the committee this change says it replaces, at the counter " +
        'it was raised at, nor by the committee it installs one counter on. Nothing was built or sent. Do not approve it; ask the super admin who raised it'
    );
  }
}

/* The vaults a change leaves out, all of them other keys'. One these super admins hold could still take an update signed
 * for an earlier change, so nothing goes further with it left out. */
function leftOutOf(seen: SuperAdminsSeen, change: SuperAdminChangeOnTheWire): SuperAdminsSeen['contracts'] {
  const inTheChange = new Set(change.contracts.map((c) => c.address.toLowerCase()));
  const leftOut = seen.contracts.filter((c) => !c.current && !inTheChange.has(c.address.toLowerCase()));
  const unread = leftOut.find((c) => c.authority === null);
  if (unread !== undefined) {
    throw new Error(
      `the chain could not be asked who holds ${contractSaid(seen.contracts, unread.address)}, so nothing was signed or sent. Try again in a minute`
    );
  }
  const missing = leftOut.filter((c) => !heldByOthers(c.authority, change));
  if (missing.length > 0) {
    throw new Error(
      `this change leaves out ${missing.map((c) => contractSaid(seen.contracts, c.address)).join(' and ')}, which is not held by ` +
        'the committee the change installs. Every change names every contract the super admins hold. Nothing was signed or sent. Do not approve it; ' +
        'ask the super admin who raised it to raise a change that names every contract'
    );
  }
  return leftOut;
}

/* A file's change checked against the chain at the person's own indexer: its shape, identity and joining signatures,
 * and the account held by the committee it replaces at its counter, or the one it installs one counter on. */
export async function superAdminChangeAgainstTheChain(
  doors: Pick<SuperAdminDoors, 'chain' | 'ledger' | 'createdByTheCompany' | 'seats'>,
  file: ProposalFile,
  mine: Key | null
) {
  const { company, account, change, bytes } = await changeInTheFile(doors, file);
  const seen = await superAdminsSeenHere(doors.chain, {
    account,
    createdByTheCompany: doors.createdByTheCompany,
    inProgress: inProgressOf(change),
    seats: doors.seats,
    ownWalletKey: mine
  });
  refuseUnlessNext(seen, change);
  const leftOut = leftOutOf(seen, change);
  const found = new Map(seen.contracts.map((c) => [c.address, c]));
  const to = { committee: change.committee, threshold: change.threshold };
  /* A contract with nothing left to move: it holds the change's committee past the counter the change named for it, or
   * held it before with too few of the replaced super admins on it to sign. */
  const movedTo = (a: ContractAuthority | null, raised: string): boolean =>
    a !== null &&
    sameCommittee(a, to) &&
    (a.counter > BigInt(raised) || othersHold(a, { committee: [], threshold: 0, from: change.from }));
  const named: NamedContract[] = [];
  for (const c of change.contracts) {
    const f = found.get(c.address);
    if (f !== undefined) {
      named.push({
        contract: f.contract,
        address: f.address,
        counter: c.counter,
        authority: f.authority,
        why: f.why,
        current: movedTo(f.authority, c.counter),
        confirmed: true,
        notHeld: f.contract === 'vault' && heldByOthers(f.authority, change)
      });
      continue;
    }
    const authority = await authorityHere(doors.chain, c.address);
    named.push({
      contract: c.contract,
      address: c.address,
      counter: c.counter,
      authority,
      confirmed: false,
      notHeld: heldByOthers(authority, change),
      why: authority === null ? 'the indexer your wallet names holds no contract there that can be read' : null,
      current: movedTo(authority, c.counter)
    });
  }
  const holders = named.flatMap((c) => (c.authority === null || c.current || c.notHeld ? [] : [c.authority]));
  const joining = joiningKeys(change.committee, holders);
  const joinsMissing = joining.filter((k) => !(file.joined ?? []).some((j) => sameCommitteeKey(j.key, k)));
  /* Those the change does not name are other keys' too: any other stopped above. */
  const notHeld = [...named.filter((c) => c.notHeld), ...leftOut].map((c) => c.address);
  return { company, account, change, bytes, seen, named, joining, joinsMissing, notHeld };
}

/* The signatures the file carries and, where the service hands any over in a shape that reads, the service's too. */
export async function signaturesHandedIn(
  doors: Pick<SuperAdminDoors, 'service'>,
  file: ProposalFile
): Promise<SuperAdminSignature[]> {
  let fromService: readonly SuperAdminSignature[] = [];
  if (doors.service?.collected !== undefined) {
    try {
      const got = await doors.service.collected();
      if (Array.isArray(got) && signatureListRefusal(got) === null) fromService = got;
    } catch {
      /* the service's signatures are a convenience: without them, the file's are counted alone */
    }
  }
  return [...(file.signatures ?? []), ...fromService];
}

/* Where each contract the change names stands, and the signatures counted for each one still to move. */
export async function standingsCounted(
  doors: Pick<SuperAdminDoors, 'ledger'>,
  change: SuperAdminChangeOnTheWire,
  named: readonly NamedContract[],
  joinsMissing: readonly Key[],
  all: readonly SuperAdminSignature[]
) {
  const standing = new Map<string, SuperAdminContractStanding>();
  const counted = new Map<string, readonly { readonly index: number; readonly signature: Key }[]>();
  for (const c of named) {
    if (c.authority === null) {
      standing.set(c.address, {
        contract: c.contract,
        address: c.address,
        state: 'unreadable',
        have: 0,
        required: 0,
        why: c.why
      });
      continue;
    }
    if (c.current) {
      standing.set(c.address, {
        contract: c.contract,
        address: c.address,
        state: 'current',
        have: 0,
        required: 0,
        why: null
      });
      continue;
    }
    if (c.notHeld) {
      standing.set(c.address, {
        contract: c.contract,
        address: c.address,
        state: 'not-held',
        have: 0,
        required: c.authority.threshold,
        why: 'other keys hold it on the chain, so these super admins cannot change it'
      });
      continue;
    }
    const list = await countedFor(doors, change, c.address, c.authority, all);
    counted.set(c.address, list);
    const moved = c.authority.counter.toString() !== c.counter;
    const enough = list.length >= c.authority.threshold;
    standing.set(c.address, {
      contract: c.contract,
      address: c.address,
      have: list.length,
      required: c.authority.threshold,
      /* Signatures on an update never make it ready while a joining key has not signed the change. */
      state: enough && joinsMissing.length === 0 ? 'ready' : moved && !enough ? 'moved' : 'waiting',
      why:
        enough && joinsMissing.length > 0
          ? "it has its super admins' signatures, and waits for every joining key to sign the change with its own key"
          : !c.confirmed
            ? "it is not one this device can confirm as the company's, so it is signed and sent from a device holding the company's records"
            : moved && list.length < c.authority.threshold
              ? 'it was changed since the change was raised, so its update must be signed again at its counter now'
              : null
    });
  }
  return { standing, counted };
}
