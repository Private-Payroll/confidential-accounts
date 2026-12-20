/** Creating a company's vault from a signer's own device: built held by the company's committee, read as it was
 * born, then started on the chain one step at a time, each step passed over once the chain shows it. */
import type { AccountHolders } from 'midnight-identity/profile/records-key';
import { whyNotInstallable } from 'midnight-identity/profile/request';

import { NO_ASSET } from '../../../src/core/assets.js';
import type { Hex } from '../../../src/core/crypto.js';
import { refuseLeavingAVaultShort } from '../../../src/core/vault-approvers.js';
import { messageOf } from '../../../src/core/what-was-thrown.js';
import type { Committee } from '../../../src/midnight/vault-committee.js';
import { vaultInfoTidied } from '../../../src/midnight/vault-info-record.js';
import type { OpenedRound } from './governed-call-builder.js';
import { refusedBeforeSending } from './hand-over.js';
import { ReadRanOutOfTime } from './read-bound.js';
import { type CreateVaultDoors, type VaultChainView } from './vault-doors.js';
import { fileVaultInfoHere, VaultInfoChanged, VaultInfoRefused } from './vault-info-filed-here.js';
import { circuitsOfARead, NO_VAULT_YET, readHere } from './vault-read-here.js';
import { secretStartedHere } from './vault-secret-run.js';
import {
  accountStep,
  adoptionRound,
  approvedHere,
  carriedOutWrittenDown,
  closedStep,
  NOT_READ_IN_TIME,
  nothingMoves,
  proposedAndWrittenDown,
  RAN_OUT,
  type SeatRefusal,
  seatRefusalIn,
  standingNow,
  type StartRound,
  type StartStanding,
  untilReadHere,
  untilTheChainShows,
  ZERO_HEX
} from './vault-start-steps.js';
import {
  NOT_BUILT,
  type NotBuiltCode,
  SAID,
  type SaidCode,
  sentNothing,
  START_READ_STOP,
  START_STOP,
  type VaultCreated,
  VaultNotReadHere,
  VaultNotTheCompanys,
  VaultStartOwed
} from './vault-start-stops.js';
import { notesAsThisDeviceReadsThem } from './vault-step-reads.js';

/** What a new vault is called and what it is for, as the person creating it gives them. */
export interface VaultInfoGiven {
  readonly name: string;
  readonly description: string;
}

/**
 * **NO VAULT WAS BUILT, AND NOTHING WAS SENT.** Thrown by `createCompanyVault`
 * for a press it refuses before building: its `code` is the kind of refusal.
 */
export class VaultNotBuilt extends Error {
  constructor(
    readonly code: NotBuiltCode,
    why: string
  ) {
    super(why);
    this.name = 'VaultNotBuilt';
  }
}

/**
 * The committee a new vault is born held by: the one holding the company's account, at its threshold, as this signer's
 * own wallet reads it; refused only when no contract may be held by it.
 */
async function theCommitteeAVaultIsBornHeldBy(doors: CreateVaultDoors): Promise<Committee> {
  let holders: AccountHolders;
  try {
    /* Read before the vault exists, so the wallet is asked about the account the vault will be pinned to. */
    holders = (await doors.onChain(doors.account as string as Hex)).holders;
  } catch (e) {
    throw new VaultNotBuilt(
      NOT_BUILT.committeeUnread,
      `your wallet could not say who holds your company's account (${messageOf(e)}), so no vault was built.`
    );
  }
  const committee: Committee = {
    committee: holders.committee.map((k) => ({ tag: k.tag, value: k.value })),
    threshold: holders.threshold
  };
  const notInstallable = whyNotInstallable(committee);
  if (notInstallable !== null)
    throw new VaultNotBuilt(NOT_BUILT.committeeNotInstallable, `no vault was built: ${notInstallable}`);
  return committee;
}

/** A read that did not answer within SERVICE_READ_BOUND_MS, on its own or as the cause of a vault not read here. */
const ranOutOfTime = (e: unknown): boolean =>
  e instanceof ReadRanOutOfTime || (e instanceof VaultNotReadHere && e.cause instanceof ReadRanOutOfTime);

/**
 * The vault as it was born, read here before its start: deployed held by the company's committee at counter 0, on this
 * build's circuits, writing nothing; a vault adopted again is read against the committee holding the company now.
 */
async function readBornHeld(doors: CreateVaultDoors, vault: Hex): Promise<void> {
  doors.progress?.('waiting for the chain');
  let deployedWith: BornHeldReadWith | undefined;
  const asDeployed = await untilReadHere(doors, async () => {
    let v: VaultChainView;
    try {
      v = await notesAsThisDeviceReadsThem(doors, vault);
    } catch (e) {
      if (ranOutOfTime(e)) return RAN_OUT;
      throw new VaultStartOwed(
        vault,
        `the chain could not be read for it on this device (${messageOf(e)}).`,
        START_READ_STOP.chainUnread
      );
    }
    if (!v.onChain) return null;
    deployedWith ??= await bornHeldReadWith(doors, vault);
    try {
      return await doors.builder.vaultAsDeployed!({
        vault,
        account: doors.account,
        ...deployedWith,
        ...(doors.again === undefined ? {} : { again: true })
      });
    } catch (e) {
      if (ranOutOfTime(e)) return RAN_OUT;
      throw e;
    }
  });
  if (asDeployed === RAN_OUT)
    throw new VaultStartOwed(vault, `it was sent, and ${NOT_READ_IN_TIME}`, START_READ_STOP.chainUnread);
  if (asDeployed === null) throw new VaultStartOwed(vault, 'it was sent and the chain has not shown it yet.');
  if (asDeployed.refusal !== null) {
    const why = asDeployed.refusal.replace(/ Nothing was sent\.$/u, '');
    throw new VaultNotTheCompanys(
      vault,
      doors.again !== undefined
        ? why
        : `${why} This vault is not set up and no money is put into it; create a new vault.`
    );
  }
}

type BornHeldReadWith = {
  readonly indexer: { readonly indexerUri: string; readonly indexerWsUri: string };
  readonly holders: Committee;
};

/** The indexer and committee a vault's deploy is read against, once the chain shows the vault; refuses before any read of the deploy when this device has no reader for it, or the indexer or the committee cannot be named. */
async function bornHeldReadWith(doors: CreateVaultDoors, vault: Hex): Promise<BornHeldReadWith> {
  if (doors.builder.vaultAsDeployed === undefined) {
    throw new VaultNotTheCompanys(
      vault,
      'this device cannot read how this vault was created, so it is not set up from here and ' +
        'no money is put into it. Reload the page and try again; if it still cannot be read, create a new vault.'
    );
  }
  const indexer = await doors.indexer();
  if (indexer === null) {
    throw new VaultStartOwed(
      vault,
      'your wallet did not say which indexer it reads the chain through, so this device cannot ' +
        'read how the vault was created.'
    );
  }
  const holders = await theCommitteeAVaultIsBornHeldBy(doors).catch((e: unknown) => {
    if (e instanceof VaultNotBuilt) {
      throw new VaultStartOwed(
        vault,
        "your wallet could not say which committee holds your company's account, so this device cannot " +
          'read how the vault was created.'
      );
    }
    throw e;
  });
  return { indexer, holders };
}

/**
 * Creates a vault born held by the company's committee, reads it as born and starts it; `resume` carries on one already
 * sent, and `info` is checked first and filed only once the vault is read as the company's.
 * @throws VaultNotBuilt before anything is sent, VaultStartOwed or VaultNotTheCompanys naming the vault after.
 */
export async function createCompanyVault(
  doors: CreateVaultDoors,
  resume?: Hex,
  info?: VaultInfoGiven
): Promise<VaultCreated> {
  let tidied: VaultInfoGiven | undefined;
  if (info !== undefined) {
    try {
      tidied = vaultInfoTidied(info);
    } catch (e) {
      throw refusedBeforeSending(
        new VaultInfoRefused(`No vault was built: ${messageOf(e)} Nothing was sent.`, { cause: e })
      );
    }
  }
  let vault = resume;
  if (vault === undefined) {
    doors.progress?.('checking the committee');
    /* Refused before the deploy, so a seat that could not raise the vault's adoption spends no fee on a vault it cannot start. */
    const may = await seatMayRaise(doors);
    if (may !== null)
      throw refusedBeforeSending(new VaultNotBuilt(may.code, `No vault was built: ${may.says} Nothing was sent.`));
    const holders = await theCommitteeAVaultIsBornHeldBy(doors);
    if (doors.builder.bornHeldVault === undefined) {
      throw new VaultNotBuilt(
        NOT_BUILT.pageOutOfDate,
        'this page cannot build a vault held by the company from the start. Reload it to get the current version.'
      );
    }
    doors.progress?.('building the vault');
    const built = await doors.builder.bornHeldVault({ account: doors.account, holders });
    doors.progress?.('sending the vault');
    try {
      vault = (await doors.service.deploy(built.tx)).vault;
    } catch (e) {
      if (sentNothing(e)) throw e;
      throw new VaultStartOwed(built.vault as Hex, `the vault may have been sent (${messageOf(e)}).`);
    }
    /* The vault carried on is the one this device built and sent, never another address the service answers with. */
    if (String(vault).toLowerCase() !== String(built.vault).toLowerCase()) {
      throw new VaultStartOwed(
        built.vault as Hex,
        'the service answered with another vault than the one this device sent, so ' +
          'nothing is carried on with that one.'
      );
    }
  }
  const sentVault: Hex = vault;
  try {
    await readBornHeld(doors, sentVault);
    if (tidied !== undefined) doors.progress?.('filing the name');
    const notNamed = tidied === undefined ? null : await vaultInfoFiledOnceItIsTheCompanys(doors, sentVault, tidied);
    const done = await startCompanyVault(doors, sentVault);
    if (notNamed === null) return done;
    return {
      ...done,
      said: [notNamed.says, ...(done.said ?? [])],
      saidCodes: [notNamed.code, ...(done.saidCodes ?? []).filter((c) => c !== notNamed.code)]
    };
  } catch (e) {
    /* The vault exists from here on: whatever else fails names it, so the page offers to carry it on and never to create another. */
    if (e instanceof VaultStartOwed || e instanceof VaultNotTheCompanys) throw e;
    throw new VaultStartOwed(sentVault, messageOf(e));
  }
}

/** Files a new vault's name and description as `fileVaultInfoHere` does; never throws: a name not filed is said. */
async function vaultInfoFiledOnceItIsTheCompanys(
  doors: CreateVaultDoors,
  vault: Hex,
  info: VaultInfoGiven
): Promise<{ readonly says: string; readonly code: SaidCode } | null> {
  const notFiled = (why: string): { readonly says: string; readonly code: SaidCode } => ({
    says: `This vault was created without its name and description: ${why} An admin names it later.`,
    code: SAID.nameNotFiled
  });
  if (doors.vaultInfo === undefined)
    return notFiled('this page cannot file them. Reload it to get the current version.');
  const p = doors.proposals;
  try {
    await fileVaultInfoHere(
      {
        accountId: p.accountId,
        companyKeys: p.companyKeys,
        signingSecret: p.signingSecret,
        directory: p.directory,
        entered: p.entered,
        records: doors.vaultInfo
      },
      { vault, name: info.name, description: info.description, over: null }
    );
    return null;
  } catch (e) {
    if (e instanceof VaultInfoChanged) {
      return {
        says: 'This vault already has a name, given before this press, so the one given here was not filed.',
        code: SAID.nameGivenBefore
      };
    }
    const why = messageOf(e)
      .replace(/^This vault's name was not filed: /u, '')
      .replace(/\s*Nothing was filed\.\s*$/u, '')
      .replace(/([^.])$/u, '$1.');
    return notFiled(why);
  }
}

/** Why this seat may not raise a proposal of the company's, or null: a seat this device believes with a role that may file. */
async function seatMayRaise(doors: CreateVaultDoors): Promise<SeatRefusal | null> {
  const here = await doors.proposals.directory();
  return seatRefusalIn(doors.proposals, here);
}

/**
 * Refuses a start, before anything is raised, for a vault or account not on this build's circuits, or whose read does
 * not say: the account would otherwise adopt a vault this app never starts.
 */
async function refuseCircuitsNotThisBuilds(doors: CreateVaultDoors, vault: Hex): Promise<void> {
  const read = await untilReadHere(doors, async () => {
    try {
      return await readHere(doors, vault, doors.account);
    } catch (e) {
      if (ranOutOfTime(e)) return RAN_OUT;
      if (e instanceof VaultNotReadHere) throw new VaultStartOwed(vault, e.message, START_READ_STOP.chainUnread);
      throw e;
    }
  });
  if (read === RAN_OUT)
    throw refusedBeforeSending(
      new VaultStartOwed(vault, `${NOT_READ_IN_TIME} Nothing was sent.`, START_READ_STOP.chainUnread)
    );
  if (read === null) throw refusedBeforeSending(new VaultStartOwed(vault, `${NO_VAULT_YET} Nothing was sent.`));
  if (!read.onChain) throw refusedBeforeSending(new VaultStartOwed(vault, `${NO_VAULT_YET} Nothing was sent.`));
  const circuits = circuitsOfARead(read);
  if (circuits !== null) throw refusedBeforeSending(new VaultStartOwed(vault, `${circuits.why} Nothing was sent.`));
}

/** The vault started from what the chain shows: each step raised once the chain shows the one before, so a press resumes. */
async function startCompanyVault(doors: CreateVaultDoors, vault: Hex): Promise<VaultCreated> {
  /* ---- a. the company's account adopts the vault ---- */
  doors.progress?.('adopting the vault');
  await refuseCircuitsNotThisBuilds(doors, vault);
  /* What this press could not leave written down of the two setup proposals, said with whatever the press comes to; every sentence here is of that one kind. */
  const said: string[] = [];
  const sayIt = (sentence: string | null): void => {
    if (sentence !== null && !said.includes(sentence)) said.push(sentence);
  };
  const saying = (): { readonly said?: readonly string[]; readonly saidCodes?: readonly SaidCode[] } =>
    said.length === 0 ? {} : { said: [...said], saidCodes: [SAID.proposalNotWrittenDown] };
  const waiting = await adoptedHere(doors, vault, sayIt);
  if (waiting !== null) return { vault, state: 'awaiting-approvals', awaiting: waiting, ...saying() };

  /* ---- b to d. the pool, the nonce secret, its first run set and every sealed copy written ---- */
  const awaiting = await secretStartedHere(doors, vault, sayIt);
  if (awaiting !== null) return { vault, state: 'awaiting-approvals', awaiting, ...saying() };
  doors.progress?.('done');
  return { vault, state: 'started', ...saying() };
}

type Awaiting = NonNullable<Awaited<ReturnType<typeof secretStartedHere>>>;

/** The company's account adopts the vault, or what the adoption still awaits. */
async function adoptedHere(
  doors: CreateVaultDoors,
  vault: Hex,
  sayIt: (sentence: string | null) => void
): Promise<Awaiting | null> {
  let at = await standingNow(doors, vault);
  const adoption = adoptionRound(doors, vault, at.standing.adoption, 'Add a new vault to the company');
  /* Whatever the chain shows, the adoption it holds is written down and entered. */
  if (at.standing.adopted || at.standing.adoption.open) sayIt(await proposedAndWrittenDown(doors, vault, adoption));
  if (!at.standing.adopted) {
    const a = at.standing.adoption;
    const governance = { kind: 'adopt-vault', vault } as const;
    const opened: OpenedRound = {
      chainId: a.proposal,
      digest: a.payload,
      vault: a.named,
      salt: a.salt,
      summary: 'Add a new vault to the company',
      governance
    };
    /* The chain never carries out or raises again an adoption past its time or raised before a removal: closed first. */
    if (a.open && (a.expired === true || a.stale)) {
      const closing =
        a.expired === true ? 'closing its adoption, past its time' : 'closing its adoption, outrun by a removal';
      await closedStep(doors, vault, at.chain, a.proposal, closing);
      at = await untilTheChainShows(doors, vault, closing, (n) => n.standing.adopted || !n.standing.adoption.open);
    }
    /* No adoption this device raises, approves or carries out leaves the new vault, or any other, unable to pay. */
    try {
      refuseLeavingAVaultShort(await doors.approvers(), { kind: 'adopt', vault }, doors.vaultName);
    } catch (e) {
      throw refusedBeforeSending(
        new VaultStartOwed(
          vault,
          `${messageOf(e).replace(/ Nothing was approved\.$/u, '')} Nothing was sent.`,
          START_STOP.tooFewApprovers
        )
      );
    }
    at = await raisedUnlessOpen(doors, vault, at, adoption, opened, sayIt);
    /* The raise counted as its raiser's approval when the raiser may approve, so this seat approves only when the chain does not count it yet. */
    if (
      !at.standing.adopted &&
      at.standing.adoption.approvals < at.standing.adoption.needed &&
      !approvedHere(vault, at.standing.adoption, 'its adoption')
    ) {
      await accountStep(
        doors,
        vault,
        at.chain,
        'adoption',
        { circuit: 'approve', proposal: a.proposal, of: { governance, proposalSalt: a.salt } },
        opened,
        'approving its adoption'
      );
      at = await untilTheChainShows(
        doors,
        vault,
        'approving its adoption',
        (n) => n.standing.adopted || n.standing.adoption.approvedHere === true
      );
    }
    if (!at.standing.adopted) {
      const now = at.standing.adoption;
      if (now.approvals < now.needed) {
        doors.progress?.('waiting for approvals');
        return { round: 'adoption', proposal: a.proposal as Hex, approvals: now.approvals, needed: now.needed };
      }
      await accountStep(
        doors,
        vault,
        at.chain,
        'adoption',
        { circuit: 'adopt', vault, proposal: a.proposal, proposalSalt: a.salt },
        opened,
        'adopting it'
      );
      await untilTheChainShows(doors, vault, 'adopting it', (n) => n.standing.adopted);
    }
  }
  sayIt(await carriedOutWrittenDown(doors, vault, adoption));
  return null;
}

/** The adoption raised when the chain does not hold it open, and the standing once it does. */
async function raisedUnlessOpen(
  doors: CreateVaultDoors,
  vault: Hex,
  at: StartStanding,
  adoption: StartRound,
  opened: OpenedRound,
  sayIt: (sentence: string | null) => void
): Promise<StartStanding> {
  const noAsset = NO_ASSET;
  const a = at.standing.adoption;
  const governance = { kind: 'adopt-vault', vault } as const;
  let now = at;
  if (!a.open) {
    sayIt(
      await proposedAndWrittenDown(doors, vault, adoption, {
        order: {
          circuit: 'propose',
          adoption: governance,
          half: nothingMoves(noAsset, a.salt),
          proposal: a.proposal
        },
        opened: { ...opened, half: { assetId: noAsset, changeAmount: '0', changeBatchDigest: ZERO_HEX } },
        heldNow: async () => {
          const n = await standingNow(doors, vault);
          return n.standing.adopted || n.standing.adoption.open;
        }
      })
    );
    now = await untilTheChainShows(
      doors,
      vault,
      'raising its adoption',
      (n) => n.standing.adoption.open || n.standing.adopted
    );
  }
  return now;
}
