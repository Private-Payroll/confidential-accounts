/* A change of the super admins, raised, joined, approved and finished on a device: the approvals are wallets' signatures
 * on each contract's maintenance update, counted only where they verify on the chain; no seat's secret is read. */
import { type SuperAdminChangeOnTheWire, whyNotInstallable } from 'midnight-identity/profile/request';
import { toHex } from 'vaults-core/core/crypto.js';
import { sameCommittee, sameCommitteeKey } from 'vaults-core/midnight/vault-committee.js';

import {
  type CommitteeWarning,
  committeeWarning,
  type SuperAdminsSeen,
  superAdminsSeenHere
} from './committee-here.js';
import { refusedBeforeSending } from './hand-over.js';
import {
  PROPOSAL_FILE_FORMAT,
  type ProposalFile,
  proposalFileRefusal,
  signatureListRefusal,
  type SuperAdminSignature
} from './proposal-file.js';
import {
  companyOf,
  contractSaid,
  countedFor,
  heldByOthers,
  isSuperAdminFile,
  joiningKeys,
  joinsHeld,
  signaturesHandedIn,
  standingsCounted,
  superAdminChangeAgainstTheChain,
  superAdminChangeId,
  type SuperAdminChangeProgress
} from './super-admin-change-checked.js';
import type { Key, SuperAdminDoors } from './super-admin-change-doors.js';

/** What the person asks to change: the committee every contract of the company is to hold, in order, and its threshold. */
export interface SuperAdminsAskedFor {
  readonly change: { readonly kind: 'super-admins'; readonly committee: readonly Key[]; readonly threshold: number };
  /** The company's label, which every wallet derives its key for the company from. */
  readonly company: string;
  /** The company's account, by its address. */
  readonly account: string;
  readonly summary: string;
}

export interface SuperAdminChangeRaised {
  /** The file to hand to the joining keys' holders and the other super admins. Nothing was sent. */
  readonly file: ProposalFile;
  readonly seen: SuperAdminsSeen;
  /** Keys the change puts on any contract it names, read from each one's committee on the chain: each must sign it with its own key before any wallet signs an update. */
  readonly joining: readonly Key[];
  /** Said, never refused: one key left, one of several enough, or every key needed (`committeeWarning`). */
  readonly warnings: readonly CommitteeWarning[];
}

export interface SuperAdminChangeApproved extends SuperAdminChangeProgress {
  /** The file with this device's signatures added, to hand on. */
  readonly file: ProposalFile;
  /** Whether this person's wallet was asked: false when they hold no place, at the chain's counter, on any contract still to move. */
  readonly asked: boolean;
}

/** Raises a change of the super admins on this device, as a file to hand to every joining key's holder and the super
 * admins: the committee passes the install rule, the person is a super admin on the chain, every contract is named. */
export async function raiseSuperAdminChange(
  doors: SuperAdminDoors,
  input: SuperAdminsAskedFor
): Promise<SuperAdminChangeRaised> {
  const { company, account } = companyOf({ company: input.company, account: input.account });
  const to = {
    committee: input.change.committee.map((k) => ({ tag: k.tag, value: k.value.toLowerCase() })),
    threshold: input.change.threshold
  };
  const notInstallable = whyNotInstallable(to);
  if (notInstallable !== null) throw new Error(`${notInstallable} Nothing was raised`);
  const mine = await doors.wallet.key({ company, account });
  const seen = await superAdminsSeenHere(doors.chain, {
    account,
    createdByTheCompany: doors.createdByTheCompany,
    inProgress: null,
    seats: doors.seats,
    ownWalletKey: mine
  });
  if (!seen.iAmOne) {
    throw new Error(
      "the key your wallet gives for this company is not on the committee holding its account, as your wallet's indexer shows it, " +
        'so you are not one of its super admins and cannot raise a change of them. Nothing was raised'
    );
  }
  const unreadable = seen.contracts.find((c) => c.authority === null);
  if (unreadable !== undefined) {
    throw new Error(
      `the chain could not be asked who holds ${contractSaid(seen.contracts, unreadable.address)}, so a change ` +
        "cannot name every contract of the company. Nothing was raised. Try again when your wallet's indexer can read it"
    );
  }
  const replacing = { ...to, from: seen.superAdmins };
  const held = seen.contracts.filter((c) => c.contract === 'account' || !heldByOthers(c.authority, replacing));
  const moving = held.filter((c) => c.authority !== null && !sameCommittee(c.authority, to));
  if (moving.length === 0)
    throw new Error('every contract of this company already holds that committee. Nothing was raised');
  /* Every contract is named, the account first: landing the change moves every counter, so no update signed for an
   * earlier change can still land on any of them. */
  const named = seen.contracts;
  const change: SuperAdminChangeOnTheWire = {
    kind: 'super-admins',
    from: {
      committee: seen.superAdmins.committee.map((k) => ({ tag: k.tag, value: k.value })),
      threshold: seen.superAdmins.threshold
    },
    committee: to.committee,
    threshold: to.threshold,
    contracts: named.map((c) => ({
      contract: c.contract,
      address: c.address,
      counter: c.authority!.counter.toString()
    }))
  };
  const random = doors.random ?? ((n: number) => crypto.getRandomValues(new Uint8Array(n)));
  const salt = toHex(random(32));
  const file: ProposalFile = {
    format: PROPOSAL_FILE_FORMAT,
    company,
    account,
    change,
    salt,
    chainId: superAdminChangeId(company, account, salt, change),
    summary: input.summary,
    joined: [],
    signatures: []
  };
  const why = proposalFileRefusal(file);
  if (why !== null) throw new Error(`${why}. Nothing was raised`);
  const warning = committeeWarning(to);
  return {
    file,
    seen,
    joining: joiningKeys(
      to.committee,
      held.map((c) => c.authority!)
    ),
    warnings: warning === null ? [] : [warning]
  };
}

/** A joining key's holder signs the change with that key on their own device, after the file is checked against the
 * chain and their wallet shows who joins and leaves; returns the file to hand on, nothing is sent. */
export async function joinFromAFile(doors: SuperAdminDoors, file: ProposalFile): Promise<ProposalFile> {
  if (!isSuperAdminFile(file))
    throw new Error("only a change of the super admins is joined with a key's own signature. Nothing was signed");
  const { company, account } = companyOf(file);
  const mine = await doors.wallet.key({ company, account });
  const { change, bytes, joining } = await superAdminChangeAgainstTheChain(doors, file, mine);
  if (!joining.some((k) => sameCommitteeKey(k, mine))) {
    throw new Error(
      'the key your wallet gives for this company is not one this change adds, so there is nothing for you to sign as a joining key. Nothing was signed'
    );
  }
  const signed = await doors.wallet.signJoin({ company, account, salt: file.salt, change, bytes });
  if (
    !sameCommitteeKey(signed.signer, mine) ||
    !(await doors.ledger.joinedBy(bytes, mine, signed.signature.toLowerCase()))
  ) {
    throw refusedBeforeSending(
      new Error(
        'the wallet did not sign this change with the key it gives for this company, so nothing was added. Nothing was sent'
      )
    );
  }
  return {
    ...file,
    joined: [
      ...(file.joined ?? []).filter((j) => !sameCommitteeKey(j.key, mine)),
      { key: { tag: mine.tag, value: mine.value.toLowerCase() }, signature: signed.signature.toLowerCase() }
    ]
  };
}

/** A super admin's one press: once every joining key signed, their wallet signs every update their key may sign on
 * the chain, and where the change then stands is read (`superAdminChangeStands`): nothing is sent from here. */
export async function approveSuperAdminChange(
  doors: SuperAdminDoors,
  file: ProposalFile
): Promise<SuperAdminChangeApproved> {
  const { company, account } = companyOf(file);
  const mine = await doors.wallet.key({ company, account });
  const { change, bytes, named, joinsMissing } = await superAdminChangeAgainstTheChain(doors, file, mine);
  if (joinsMissing.length > 0) {
    throw new Error(
      `${joinsHeld(joinsMissing.length)}, so your wallet is not asked to sign any contract's update: a key nobody holds is never put on ` +
        "the company's contracts. Hand the file to each joining key's holder first. Nothing was signed or sent"
    );
  }
  const held = file.signatures ?? [];
  const toSign: { contract: 'account' | 'vault'; address: string; counter: string }[] = [];
  for (const c of named) {
    if (c.authority === null || c.current || !c.confirmed || c.notHeld) continue;
    const counted = new Set((await countedFor(doors, change, c.address, c.authority, held)).map((s) => s.index));
    const places = c.authority.committee.flatMap((k, i) => (sameCommitteeKey(k, mine) && !counted.has(i) ? [i] : []));
    if (places.length > 0)
      toSign.push({ contract: c.contract, address: c.address, counter: c.authority.counter.toString() });
  }
  let next = file;
  if (toSign.length > 0) {
    const signed = await doors.wallet.signUpdates({
      company,
      account,
      salt: file.salt,
      change,
      bytes,
      joined: file.joined ?? [],
      contracts: toSign
    });
    if (!sameCommitteeKey(signed.signer, mine))
      throw refusedBeforeSending(
        new Error(
          'the wallet signed with a key other than the one it gives for this company, so nothing was kept. Nothing was sent'
        )
      );
    const added = signed.signatures.map((s) => ({
      address: s.address.toLowerCase(),
      counter: s.counter,
      index: s.seat,
      signature: { tag: s.signature.tag, value: s.signature.value }
    }));
    const listed = signatureListRefusal(added);
    if (listed !== null) throw new Error(`the wallet's answer could not be read: ${listed}. Nothing was kept or sent`);
    const fresh = (s: SuperAdminSignature) =>
      !added.some((a) => a.address === s.address && a.counter === s.counter && a.index === s.index);
    next = { ...file, signatures: [...held.filter(fresh), ...added] };
  }
  return { file: next, asked: toSign.length > 0, ...(await superAdminChangeStands(doors, next)) };
}

/** Where a change of the super admins stands, read from the chain and the signatures kept: this device sends nothing, a
 * super admin's wallet does. */
export async function superAdminChangeStands(
  doors: SuperAdminDoors,
  file: ProposalFile
): Promise<SuperAdminChangeProgress> {
  if (!isSuperAdminFile(file))
    throw refusedBeforeSending(new Error('only a change of the super admins is read this way. Nothing was sent'));
  const { company, account } = companyOf(file);
  const mine = await doors.wallet.key({ company, account }).catch(() => {
    /* The key only marks which super admin is this person: where the change stands is read without it. */
    return null;
  });
  const { change, seen, named, joinsMissing, notHeld } = await superAdminChangeAgainstTheChain(doors, file, mine);
  const all = await signaturesHandedIn(doors, file);
  const { standing } = await standingsCounted(doors, change, named, joinsMissing, all);
  const contracts = named.map((c) => standing.get(c.address)!);
  const pending = contracts.filter((c) => c.state !== 'current' && c.state !== 'not-held');
  const ready = joinsMissing.length === 0 && pending.length > 0 && pending.every((c) => c.state === 'ready');
  const held =
    pending.length === 0 || ready
      ? null
      : joinsMissing.length > 0
        ? `${joinsHeld(joinsMissing.length)}, so nothing is sent: a key nobody holds is never put on the company's contracts`
        : pending.some((c) => c.state === 'unreadable')
          ? "the chain could not be asked who holds one of the company's vaults, so nothing is sent yet. Try again in a minute"
          : "not every contract still to move has enough of its super admins' signatures, so nothing is sent yet";
  return { seen, joinsMissing, contracts, notHeld, ready, done: pending.length === 0, held };
}

/* What a change of the super admins asks of its device is kept in its own file. */
export {
  heldByOthers,
  isSuperAdminFile,
  joiningKeys,
  type SuperAdminChangeProgress,
  type SuperAdminContractStanding
} from './super-admin-change-checked.js';
export type { SuperAdminDoors } from './super-admin-change-doors.js';
