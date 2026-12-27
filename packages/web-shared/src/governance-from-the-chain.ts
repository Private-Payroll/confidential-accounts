/** Governance while the company's records are stopped: a proposal handed between signers as a file, checked against
 * the chain at the person's own wallet's indexer, and never read from the company's service. */
import { assetIdHex, NO_ASSET } from 'vaults-core/core/assets.js';
import { commit } from 'vaults-core/core/crypto.js';
import { raiseByOf } from 'vaults-core/core/proposal-filing.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import type { ResumesFrom } from 'vaults-core/midnight/record-tree.js';

import { sameGovernance } from './governance-compared.js';
import type { GovernanceOnTheWire, OpenedRound, RoundOnChain, SignerMaterial } from './governed-call-builder.js';
import { refusedBeforeSending } from './hand-over.js';
import { ApprovalNotOwed } from './proposal-approved-on-device.js';
import { PROPOSAL_FILE_FORMAT, type ProposalFile, proposalFileRefusal } from './proposal-file.js';
import {
  approveSuperAdminChange,
  isSuperAdminFile,
  raiseSuperAdminChange,
  type SuperAdminChangeApproved,
  type SuperAdminChangeRaised,
  type SuperAdminDoors,
  type SuperAdminsAskedFor
} from './super-admin-change.js';
import type { AccountCallChainOnTheWire, VaultBuilderClient } from './vault-worker-client.js';
import { LANDED_WITHIN_MS, watchedOnTheChain } from './watched-on-the-chain.js';

export * from './proposal-file.js';
export {
  joinFromAFile,
  joiningKeys,
  type SuperAdminChangeApproved,
  type SuperAdminChangeProgress,
  type SuperAdminChangeRaised,
  superAdminChangeStands,
  type SuperAdminContractStanding,
  type SuperAdminDoors,
  type SuperAdminsAskedFor
} from './super-admin-change.js';

/** A signers' governance change asked for, with what the proposal file says of it. */
type SignersAsk = {
  readonly change: GovernanceOnTheWire;
  readonly summary: string;
  readonly resumesFrom?: ResumesFrom;
  readonly raisedAt?: string;
  /** The salt to raise it with, where the change binds something made with it; else a fresh one. */
  readonly salt?: string;
};

/** What a proposal read from the chain and from a file asks of this device. */
export interface FromTheChainDoors {
  /** The company, as its records name it. */
  readonly accountId: string;
  /** The company's account on chain, as the person's own wallet reads who holds it. */
  readonly account: string;
  /** This signer's own three, from the keyring this device opened. */
  readonly material: SignerMaterial;
  /** The indexer the person's own wallet names: the one place the chain is read. */
  readonly indexer: { readonly indexerUri: string; readonly indexerWsUri: string };
  readonly builder: Pick<
    VaultBuilderClient,
    'proposalIdentity' | 'governedCall' | 'roundsOnChain' | 'accountCallChain'
  >;
  /** How a proved call is sent: through the service, which pays its fee, else through the person's own wallet, which
   * pays, once the person, told why, chooses it (`chosen`). */
  readonly send: {
    readonly service?: (tx: string) => Promise<unknown>;
    readonly ownWallet?: {
      readonly send: (tx: string) => Promise<unknown>;
      /** Asks the person, in these words, whether their own wallet sends the call and pays its fee; true when they choose it. */
      readonly chosen: (why: string) => Promise<boolean>;
    };
  };
  /** How a call sent is watched for on the chain: every `everyMs`, for `withinMs` (`LANDED_EVERY_MS`, `LANDED_WITHIN_MS`). */
  readonly watch?: {
    readonly everyMs?: number;
    readonly withinMs?: number;
    readonly sleep?: (ms: number) => Promise<void>;
  };
  readonly random?: (n: number) => Uint8Array;
}

/** Which way a call went: through the company's service, or through the person's own wallet. */
export type SentBy = 'service' | 'own-wallet';

/** Said when a change of the super admins reaches a step that only a signers' proposal takes, or the reverse. */
const NOT_A_SIGNERS_PROPOSAL =
  "this is a change of the super admins, which is approved with each super admin's own wallet and never " +
  "held open, approved or counted on the company's account as a signers' proposal";

/** The wait, as it is said to the person. */
const withinSaid = (ms: number): string => {
  const [n, unit] = ms % 60_000 === 0 ? [ms / 60_000, 'minute'] : [Math.ceil(ms / 1000), 'second'];
  return `${n} ${unit}${n === 1 ? '' : 's'}`;
};

/**
 * A call this device proved, sent, and believed sent only when the chain shows it, so a service answering "sent" can
 * never stop the call; when the service fails or the chain does not show it in time, the person may send it themselves.
 * @param went what the chain shows of the call, null while it shows nothing
 * @throws Error in words that say what to do, when no way sends it
 */
export async function sentFromHere<T>(
  doors: Pick<FromTheChainDoors, 'send' | 'watch'>,
  tx: string,
  went: () => Promise<T | null>
): Promise<{ readonly sentBy: SentBy; readonly went: T }> {
  const withinMs = doors.watch?.withinMs ?? LANDED_WITHIN_MS;
  let why: string;
  if (doors.send.service === undefined) {
    why = "the company's service is not asked to send this call";
  } else {
    /* The service's answer is never waited on: a service that never answers stops nothing. */
    let answered = false;
    let serviceSaid: string | null = null;
    let handed: Promise<unknown>;
    try {
      handed = doors.send.service(tx);
    } catch (e) {
      handed = Promise.reject(e);
    }
    void handed.then(
      () => {
        answered = true;
      },
      (e: unknown) => {
        answered = true;
        serviceSaid = messageOf(e);
      }
    );
    const seen = await watchedOnTheChain(doors, went, () => serviceSaid !== null);
    if (seen !== null) return { sentBy: 'service', went: seen };
    why =
      serviceSaid !== null
        ? `the company's service did not send the call (${serviceSaid})`
        : answered
          ? `the company's service said it sent the call, but the chain, as your wallet's indexer shows it, did not show it within ${withinSaid(withinMs)}`
          : `the company's service did not answer within ${withinSaid(withinMs)}, and the chain, as your wallet's indexer shows it, does not show the call`;
  }
  const own = doors.send.ownWallet;
  if (own === undefined)
    throw new Error(`${why}, and no wallet is connected to send it instead. Connect your wallet, then try again`);
  if (!(await own.chosen(`${why}. Your own wallet can send it instead, and pay its fee`))) {
    throw new Error(
      `${why}, and you chose not to send it from your own wallet, so nothing more was sent. ` +
        'Try again later, or send it from your own wallet'
    );
  }
  try {
    await own.send(tx);
  } catch (e) {
    throw new Error(
      `${why}, and your wallet did not send it either (${messageOf(e)}). ` +
        'Check that your wallet holds enough to pay the fee, then try again',
      { cause: e }
    );
  }
  const seen = await watchedOnTheChain(doors, went);
  if (seen === null) {
    throw new Error(
      `your wallet sent the call, but the chain, as your wallet's indexer shows it, did not show it within ${withinSaid(withinMs)}. ` +
        'Wait a few minutes and read the company again before sending anything again'
    );
  }
  return { sentBy: 'own-wallet', went: seen };
}

/** What a call to the account alone is built on, read at the indexer the person's own wallet names, and never from the company's service. */
export async function callStateHere(
  doors: Pick<FromTheChainDoors, 'account' | 'indexer' | 'builder'>
): Promise<AccountCallChainOnTheWire & { readonly account: string }> {
  const chain = await doors.builder.accountCallChain({ account: doors.account, indexer: doors.indexer });
  if (chain === null) {
    throw new Error(
      "the indexer your wallet names does not hold the company's account yet. Wait for your wallet to catch up, then try again"
    );
  }
  return { ...chain, account: doors.account };
}

/**
 * Where a proposal stands, read from the account's history at the indexer the person's own wallet names. With `seat`,
 * this device's signing secret, it also says whether the chain holds that seat's approval of it (`approvedHere`).
 */
async function standingOnTheChain(
  doors: Pick<FromTheChainDoors, 'account' | 'indexer' | 'builder'>,
  chainId: string,
  seat?: string
): Promise<RoundOnChain> {
  const rounds = await doors.builder.roundsOnChain({
    account: doors.account,
    indexer: doors.indexer,
    chainIds: [chainId],
    ...(seat === undefined ? {} : { seat })
  });
  return rounds[chainId.toLowerCase()] ?? { held: 'never', approvals: 0 };
}

const hexOf = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/* The deadline a raise from the chain carries, as no record of it is written down: a recovery's own last time to be
 * carried out, and for any other change a governance raise's deadline from now. */
const raiseByFromTheChain = (change: GovernanceOnTheWire): string =>
  change.kind === 'recover-anchor' ? change.latest : raiseByOf(new Date().toISOString(), 'governance');

/** The proposal as this device makes it again from the change and its salt, with the account's own functions. */
async function openedFrom(
  doors: Pick<FromTheChainDoors, 'builder'>,
  change: GovernanceOnTheWire,
  salt: string,
  summary: string
): Promise<OpenedRound> {
  const identity = await doors.builder.proposalIdentity(change, salt);
  return {
    chainId: identity.chainId,
    digest: identity.digest,
    vault: identity.noVault,
    salt,
    summary,
    governance: change,
    half: { assetId: assetIdHex(NO_ASSET), changeAmount: '0', changeBatchDigest: commit('', '') }
  };
}

const asksSuperAdmins = (input: SignersAsk | SuperAdminsAskedFor): input is SuperAdminsAskedFor =>
  input.change.kind === 'super-admins';

/** A governance change raised from this device without the company's records, built on the account's state at the
 * wallet's indexer and sent; returns the file to hand to the other signers. */
export async function raiseFromTheChain(
  doors: FromTheChainDoors,
  input: SignersAsk
): Promise<{ readonly file: ProposalFile; readonly sentBy: SentBy }>;
export async function raiseFromTheChain(
  doors: SuperAdminDoors,
  input: SuperAdminsAskedFor
): Promise<SuperAdminChangeRaised>;
export async function raiseFromTheChain(
  doors: FromTheChainDoors | SuperAdminDoors,
  input: SignersAsk | SuperAdminsAskedFor
): Promise<{ readonly file: ProposalFile; readonly sentBy: SentBy } | SuperAdminChangeRaised> {
  if (asksSuperAdmins(input)) return raiseSuperAdminChange(superAdminDoorsOf(doors), input);
  return raiseSignersProposal(signersDoorsOf(doors), input);
}

async function raiseSignersProposal(
  doors: FromTheChainDoors,
  input: SignersAsk
): Promise<{ readonly file: ProposalFile; readonly sentBy: SentBy }> {
  const random = doors.random ?? ((n: number) => crypto.getRandomValues(new Uint8Array(n)));
  const salt = input.salt ?? hexOf(random(32));
  const opened = {
    ...(await openedFrom(doors, input.change, salt, input.summary)),
    raiseBy: raiseByFromTheChain(input.change)
  };
  const file: ProposalFile = {
    format: PROPOSAL_FILE_FORMAT,
    company: doors.accountId,
    account: doors.account.toLowerCase(),
    change: input.change,
    salt,
    chainId: opened.chainId.toLowerCase(),
    summary: input.summary,
    ...(input.resumesFrom === undefined ? {} : { resumesFrom: input.resumesFrom }),
    ...(input.raisedAt === undefined ? {} : { raisedAt: input.raisedAt })
  };
  const why = proposalFileRefusal(file);
  if (why !== null) throw refusedBeforeSending(new Error(`${why}. Nothing was sent`));
  const chain = await callStateHere(doors);
  const { tx } = await doors.builder.governedCall({
    account: chain.account,
    material: doors.material,
    chain,
    opened,
    order: {
      circuit: 'propose',
      governance: input.change,
      proposal: opened.chainId,
      half: {
        assetId: opened.half!.assetId,
        assetBlinding: hexOf(random(32)),
        proposalSalt: salt,
        changeAmount: '0',
        changeBatchDigest: opened.half!.changeBatchDigest
      }
    }
  });
  /* Sent when the chain holds the proposal: open, or already acted on. */
  const { sentBy } = await sentFromHere(doors, tx, async () =>
    (await standingOnTheChain(doors, file.chainId)).held === 'never' ? null : true
  );
  return { file, sentBy };
}

/** A file's proposal this device may act on now, made again from its change and salt and held open on the chain.
 * @throws Error for another company's file, an identity its change and salt do not make, or a proposal not open */
async function fileAgainstTheChain(
  doors: FromTheChainDoors,
  file: ProposalFile
): Promise<{ opened: OpenedRound; standing: RoundOnChain; change: GovernanceOnTheWire }> {
  const why = proposalFileRefusal(file);
  if (why !== null) throw new Error(`${why}. Nothing was built or sent`);
  if (file.change.kind === 'super-admins') throw new Error(`${NOT_A_SIGNERS_PROPOSAL}. Nothing was built or sent`);
  if (file.company !== doors.accountId || file.account.toLowerCase() !== doors.account.toLowerCase()) {
    throw new Error(
      'this file is for another company than the one open on this page. Nothing was built or sent. Open the company the file names, then open the file there'
    );
  }
  const opened = await openedFrom(doors, file.change, file.salt, file.summary);
  if (opened.chainId.toLowerCase() !== file.chainId.toLowerCase() || !sameGovernance(opened.governance!, file.change)) {
    throw new Error(
      'the change and the salt in this file make another proposal than the one it names. Nothing was built or sent. Do not approve it; ask the signer who raised it'
    );
  }
  const standing = await standingOnTheChain(doors, file.chainId);
  if (standing.held !== 'open') {
    throw new Error(
      standing.held === 'never'
        ? "the chain, as your wallet's indexer shows it, does not hold this proposal: it was never raised, or has not reached the indexer yet. Nothing was built or sent. Wait a minute, then try again"
        : 'the chain no longer holds this proposal open: it was carried out or withdrawn. Nothing was built or sent'
    );
  }
  return { opened, standing, change: file.change };
}

/**
 * A file's proposal approved from this device, once checked against the chain and the change's own `check`.
 * @throws ApprovalNotOwed('counted') when the chain already counts this seat's approval, with nothing built or sent
 */
export async function approveFromAFile(
  doors: FromTheChainDoors,
  file: ProposalFile,
  check: (file: ProposalFile) => Promise<void>
): Promise<{ readonly sentBy: SentBy; readonly approvalsBefore: number }>;
export async function approveFromAFile(doors: SuperAdminDoors, file: ProposalFile): Promise<SuperAdminChangeApproved>;
export async function approveFromAFile(
  doors: FromTheChainDoors | SuperAdminDoors,
  file: ProposalFile,
  check?: (file: ProposalFile) => Promise<void>
): Promise<{ readonly sentBy: SentBy; readonly approvalsBefore: number } | SuperAdminChangeApproved> {
  if (isSuperAdminFile(file)) return approveSuperAdminChange(superAdminDoorsOf(doors), file);
  if (check === undefined)
    throw new Error('this proposal has no check of its own to be approved with. Nothing was built or sent');
  return approveSignersProposal(signersDoorsOf(doors), file, check);
}

async function approveSignersProposal(
  doors: FromTheChainDoors,
  file: ProposalFile,
  check: (file: ProposalFile) => Promise<void>
): Promise<{ readonly sentBy: SentBy; readonly approvalsBefore: number }> {
  const { opened, standing, change } = await fileAgainstTheChain(doors, file);
  await check(file);
  /* Whether this seat's approval is already counted is the chain's answer, read for this seat, before anything is built. */
  const seat = doors.material.signingSecret;
  const mine = await standingOnTheChain(doors, file.chainId, seat);
  if (mine.approvedHere === undefined) {
    throw new Error(
      'whether your approval of this proposal is already counted was not read from the chain, so nothing was built or sent. ' +
        'Reload the page and try again'
    );
  }
  if (mine.approvedHere) throw new ApprovalNotOwed('counted');
  const chain = await callStateHere(doors);
  const { tx } = await doors.builder.governedCall({
    account: chain.account,
    material: doors.material,
    chain,
    opened,
    order: {
      circuit: 'approve',
      proposal: opened.chainId,
      of: { governance: change, proposalSalt: file.salt }
    }
  });
  /* Sent once the chain holds this seat's own approval, never a count another seat could raise, or the proposal closed. */
  const { sentBy } = await sentFromHere(doors, tx, async () => {
    const now = await standingOnTheChain(doors, file.chainId, seat);
    return now.held !== 'open' || now.approvedHere === true ? true : null;
  });
  return { sentBy, approvalsBefore: standing.approvals };
}

/** A file's proposal, checked against the chain, for a carrying out the caller builds: what it is, and where it stands. */
export const fileCheckedAgainstTheChain = fileAgainstTheChain;

/** Where a file's proposal stands now, at the indexer the person's own wallet names. */
export const standingNow = standingOnTheChain;

/* ── A CHANGE OF THE SUPER ADMINS ─────────────────────────────────────────── */

function superAdminDoorsOf(doors: FromTheChainDoors | SuperAdminDoors): SuperAdminDoors {
  if (!('wallet' in doors) || !('ledger' in doors))
    throw new Error(`${NOT_A_SIGNERS_PROPOSAL}. Nothing was built or sent`);
  return doors;
}

function signersDoorsOf(doors: FromTheChainDoors | SuperAdminDoors): FromTheChainDoors {
  if (!('material' in doors) || !('builder' in doors)) {
    throw new Error(
      "this is a signers' proposal, which a signer's own keys raise and approve on the company's account; a super admin's wallet " +
        'alone never does. Nothing was built or sent'
    );
  }
  return doors;
}
