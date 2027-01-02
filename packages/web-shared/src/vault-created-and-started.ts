/** Creating a company's vault from a signer's own device: built held by the company's committee, read as it was
 * born, then started on the chain one step at a time, each step passed over once the chain shows it. */
import { NO_ASSET } from 'vaults-core/core/assets.js';
import type { Hex } from 'vaults-core/core/crypto.js';
import { becauseOf } from 'vaults-core/core/refused-because.js';
import { refuseLeavingAVaultShort } from 'vaults-core/core/vault-approvers.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { vaultInfoTidied } from 'vaults-core/midnight/vault-info-record.js';

import type { OpenedRound } from './governed-call-builder.js';
import { refusedBeforeSending } from './hand-over.js';
import { ranOutOfTime, whyNotBornHeldHere } from './vault-born-held-here.js';
import { type CreateVaultDoors } from './vault-doors.js';
import { fileVaultInfoHere, VaultInfoChanged, VaultInfoNotFiled, VaultInfoRefused } from './vault-info-filed-here.js';
import { letGoOnceTheChainHoldsIt, toldItCannotBeUsed, vaultToStart } from './vault-made-here.js';
import { circuitsOfARead, NO_VAULT_YET, readHere } from './vault-read-here.js';
import { secretStartedHere } from './vault-secret-run.js';
import {
  accountStep,
  adoptionApproved,
  adoptionRaised,
  adoptionRound,
  approvedHere,
  carriedOutWrittenDown,
  closedStep,
  isAdopted,
  NOT_READ_IN_TIME,
  nothingMoves,
  proposedAndWrittenDown,
  raisedAndShown,
  RAN_OUT,
  shownNow,
  standingNow,
  type StartRound,
  type StartStanding,
  untilReadHere,
  untilTheChainShows,
  ZERO_HEX
} from './vault-start-steps.js';
import {
  SAID,
  type SaidCode,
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

/** What one press leaves unsaid in the company's records, each thing once, in the order it was found. */
interface LeftOut {
  readonly says: string;
  readonly code: SaidCode;
}

const CARRIED_ON: LeftOut = {
  says: 'This wallet had already made this vault in an earlier press. It carried on with it and made no second one.',
  code: SAID.carriedOn
};

/** What a press is asked for beside a new vault. */
interface VaultAsked {
  /** The vault to carry on instead of making one. */
  readonly resume?: Hex | undefined;
  /** What to call a new vault, or one carried on that has no name of its own. */
  readonly info?: VaultInfoGiven | undefined;
  /** The unfinished vault the person was told of and chose to make another one beside; or the account's own address, where
   * the look for one could not be finished and they chose to go on. */
  readonly beside?: Hex | undefined;
}

/**
 * The vault as it was born, read here before its start: deployed held by the company's committee at counter 0, on this
 * build's circuits, writing nothing; a vault adopted again is read against the committee holding the company now.
 */
async function readBornHeld(doors: CreateVaultDoors, vault: Hex): Promise<void> {
  doors.progress?.('waiting for the chain');
  const why = await whyNotBornHeldHere(doors, vault, {
    again: doors.again !== undefined,
    shown: async () => (await notesAsThisDeviceReadsThem(doors, vault)).onChain
  });
  if (why === null) return;
  await toldItCannotBeUsed(doors, vault);
  throw new VaultNotTheCompanys(
    vault,
    doors.again !== undefined ? why : `${why} This vault is not set up and no money is put into it; create a new vault.`
  );
}

/** Has our service record the vault, asked again where it did not: nothing on the chain waits for its answer. */
function recordedWithTheService(doors: CreateVaultDoors, vault: Hex) {
  let why: string | null = 'it was not asked';
  return {
    ask: async (): Promise<void> => {
      if (why === null) return;
      try {
        await doors.service.made(vault);
        why = null;
      } catch (e) {
        why = messageOf(e);
      }
    },
    leftOut: (): readonly LeftOut[] =>
      why === null
        ? []
        : [
            {
              says: `The service did not record this vault (${why.replace(/\.$/u, '')}). Pressing again asks it again.`,
              code: SAID.notListed
            }
          ]
  };
}

/**
 * Creates a vault born held by the company's committee, reads it as born and starts it, or carries on the one asked for
 * or left unfinished here; a name is checked first and filed only once the vault is read as the company's.
 * @throws VaultNotBuilt or VaultLeftUnfinished before anything is sent, VaultStartOwed or VaultNotTheCompanys after.
 */
export async function createCompanyVault(doors: CreateVaultDoors, asked: VaultAsked = {}): Promise<VaultCreated> {
  let tidied: VaultInfoGiven | undefined;
  if (asked.info !== undefined) {
    try {
      tidied = vaultInfoTidied(asked.info);
    } catch (e) {
      throw refusedBeforeSending(
        new VaultInfoRefused(`No vault was built: ${messageOf(e)} Nothing was sent.`, { cause: e })
      );
    }
  }
  const { vault, info, madeBefore } = await vaultToStart(doors, {
    info: tidied,
    finishing: asked.resume,
    beside: asked.beside
  });
  try {
    await readBornHeld(doors, vault);
    const service = recordedWithTheService(doors, vault);
    await service.ask();
    if (info !== undefined) doors.progress?.('filing the name');
    const notNamed = info === undefined ? null : await vaultInfoFiledOnceItIsTheCompanys(doors, vault, info);
    const done = await startCompanyVault(doors, vault, service.ask);
    const left: readonly LeftOut[] = [
      ...(madeBefore && asked.resume === undefined ? [CARRIED_ON] : []),
      ...service.leftOut(),
      /* A vault carried on under its own name may have had it filed by the press before. */
      ...(notNamed === null || (notNamed.code === SAID.nameGivenBefore && info !== tidied) ? [] : [notNamed])
    ];
    if (left.length === 0) return done;
    return {
      ...done,
      said: [...left.map((l) => l.says), ...(done.said ?? [])],
      saidCodes: [...new Set([...left.map((l) => l.code), ...(done.saidCodes ?? [])])]
    };
  } catch (e) {
    /* The vault exists from here on: whatever else fails names it, so the page offers to carry it on and never to create another. */
    if (e instanceof VaultStartOwed || e instanceof VaultNotTheCompanys) throw e;
    throw new VaultStartOwed(vault, messageOf(e));
  }
}

/** Files a new vault's name and description as `fileVaultInfoHere` does; never throws: a name not filed is said. */
async function vaultInfoFiledOnceItIsTheCompanys(
  doors: CreateVaultDoors,
  vault: Hex,
  info: VaultInfoGiven
): Promise<LeftOut | null> {
  const notFiled = (why: string): LeftOut => ({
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
    const why = (e instanceof VaultInfoNotFiled ? e.why : becauseOf(e)).replace(/([^.])$/u, '$1.');
    return notFiled(why);
  }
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

/** The vault started from what the chain shows: each step raised once the chain shows the one before, so a press resumes.
 * `recorded` asks our service for the vault's record again, which the secret's own records are filed under. */
async function startCompanyVault(
  doors: CreateVaultDoors,
  vault: Hex,
  recorded: () => Promise<void>
): Promise<VaultCreated> {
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
  await recorded();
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
  if (at.standing.adopted) await letGoOnceTheChainHoldsIt(doors, vault);
  else {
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
      const closed = (n: StartStanding) => n.standing.adopted || !n.standing.adoption.open;
      await closedStep(doors, vault, at.chain, a.proposal, closing, shownNow(doors, vault, closed));
      at = await untilTheChainShows(doors, vault, closing, closed);
    }
    /* No adoption this device raises, approves or carries out leaves the new vault, or any other, unable to pay. */
    try {
      refuseLeavingAVaultShort(await doors.approvers(), { kind: 'adopt', vault }, doors.vaultName);
    } catch (e) {
      throw refusedBeforeSending(
        new VaultStartOwed(vault, `${becauseOf(e)} Nothing was sent.`, START_STOP.tooFewApprovers)
      );
    }
    at = await raisedUnlessOpen(doors, vault, at, adoption, opened, sayIt);
    await letGoOnceTheChainHoldsIt(doors, vault);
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
        { circuit: 'approve', proposal: a.proposal, of: { governance, proposalSalt: a.salt } },
        opened,
        'approving its adoption',
        shownNow(doors, vault, adoptionApproved)
      );
      at = await untilTheChainShows(doors, vault, 'approving its adoption', adoptionApproved);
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
        { circuit: 'adopt', vault, proposal: a.proposal, proposalSalt: a.salt },
        opened,
        'adopting it',
        shownNow(doors, vault, isAdopted)
      );
      await untilTheChainShows(doors, vault, 'adopting it', isAdopted);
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
    const raised = await raisedAndShown(
      doors,
      vault,
      adoption,
      {
        order: {
          circuit: 'propose',
          adoption: governance,
          half: nothingMoves(noAsset, a.salt),
          proposal: a.proposal
        },
        opened: { ...opened, half: { assetId: noAsset, changeAmount: '0', changeBatchDigest: ZERO_HEX } },
        heldNow: async () => adoptionRaised(await standingNow(doors, vault)),
        shown: shownNow(doors, vault, adoptionRaised)
      },
      () => untilTheChainShows(doors, vault, 'raising its adoption', adoptionRaised)
    );
    sayIt(raised.said);
    now = raised.at;
  }
  return now;
}
