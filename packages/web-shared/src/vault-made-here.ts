/** A new vault made on this device: kept here before anybody is asked to pay for it, sent, and found again by a later
 * press, so an answer lost on the way never makes a second one the person was not told of. */
import type { RecordsOfOne } from 'midnight-identity/store';
import type { Hex } from 'vaults-core/core/crypto.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { canNoLongerLand } from 'vaults-core/midnight/intent-lifetime.js';
import { type Committee, sameCommittee } from 'vaults-core/midnight/vault-committee.js';
import type { VaultDeployExpectations } from 'vaults-core/wiring/deploy-and-handover-submission.js';

import { handedOver, RECORDED_ALREADY, refusedBeforeSending, saysNothingWasSent } from './hand-over.js';
import {
  type InFlightOpener,
  type Kept,
  type KeptOnThisDevice,
  RecordNotReadHere,
  sealedOnThisDevice
} from './in-flight-on-this-device.js';
import { type PayerAskedBefore, payerKeptOn, whyNoPayerIsAsked } from './payer-asked-before.js';
import { theCommitteeAVaultIsBornHeldBy } from './vault-born-held-here.js';
import type { CreateVaultDoors } from './vault-doors.js';
import { seatRefusalIn } from './vault-start-steps.js';
import {
  NOT_BUILT,
  START_READ_STOP,
  VaultLeftUnfinished,
  VaultNotBuilt,
  VaultNotTheCompanys,
  VaultsNotLookedAt,
  VaultStartOwed
} from './vault-start-stops.js';
import { notesAsThisDeviceReadsThem } from './vault-step-reads.js';
import { nameFiledFor, vaultsNotFinished } from './vaults-not-finished.js';

/**
 * The vault this device last made for a company, one for each company. It goes only when the chain shows the vault
 * adopted or its adoption raised, or when a later vault takes its place after the person was told of this one.
 */
export interface VaultMadeHere extends PayerAskedBefore {
  readonly vault: Hex;
  /** Its deploy, proved (base64): the very bytes every press sends. */
  readonly transaction: string;
  /** Until when that deploy can land, epoch ms, read from its bytes. */
  readonly landsBy: number;
  /** Who it was made to be held by. */
  readonly holders: Committee;
  /** What the person called it, filed once the chain shows it. */
  readonly name?: string;
  readonly description?: string;
  /** Set once the person was told this vault cannot be used, so the next press makes another. */
  readonly toldUnusable?: true;
}

export type VaultsMadeHere = KeptOnThisDevice<VaultMadeHere>;

/** Where this device keeps the vault this person last made for each company. */
export const vaultsMadeHere = (records: RecordsOfOne, me: InFlightOpener): VaultsMadeHere =>
  sealedOnThisDevice<VaultMadeHere>(records, me, 'vault-made');

/** What a new vault is made with. */
export interface VaultMaking {
  /** Where this device keeps the vault it made, under the address of the company's account. */
  readonly records: VaultsMadeHere;
  /** What the wallet holds the deploy to before anybody is asked for its fee. */
  readonly expected: (holders: Committee) => Promise<VaultDeployExpectations>;
  /** Every proposal the company's account holds open, by its identity, as this wallet's own indexer shows it. */
  readonly openRounds: () => Promise<readonly string[]>;
}

interface NameGiven {
  readonly name: string;
  readonly description: string;
}

/** The vault a press goes on with. */
interface VaultToStart {
  readonly vault: Hex;
  /** The name to file for it: its own, as it was made, over one given for this press. */
  readonly info: NameGiven | undefined;
  /** It was made by an earlier press. */
  readonly madeBefore: boolean;
}

type Making = CreateVaultDoors & { readonly making: VaultMaking };

const slotOf = (doors: CreateVaultDoors): Hex => String(doors.account).toLowerCase() as Hex;

const notBuilt = (code: ConstructorParameters<typeof VaultNotBuilt>[0], why: string): Error =>
  refusedBeforeSending(new VaultNotBuilt(code, `No vault was built: ${why} Nothing was sent.`));

const NOT_KEPT = (e: unknown): Error =>
  notBuilt(
    NOT_BUILT.notKeptHere,
    `this device could not read or keep its record of the vaults it makes (${messageOf(e).replace(/\.$/u, '')}).`
  );

const MADE_ELSEWHERE = (): Error =>
  notBuilt(
    NOT_BUILT.madeElsewhere,
    'another window of this browser started making a vault for this company a moment ago. Finish there first.'
  );

/** The vault kept here. One that cannot be read is told as a look that failed, unless the press goes on without it. */
const keptHere = async (doors: Making, goesOn: boolean): Promise<Kept<VaultMadeHere> | null> => {
  try {
    return await doors.making.records.get(slotOf(doors));
  } catch (e) {
    if (!(e instanceof RecordNotReadHere)) throw NOT_KEPT(e);
    if (goesOn) return null;
    throw new VaultsNotLookedAt(slotOf(doors), messageOf(e));
  }
};

type Standing =
  | { readonly of: 'shown' }
  | { readonly of: 'on-its-way'; readonly blockTime: number }
  | { readonly of: 'never-landed' };

/** Where a kept vault stands on the chain. The newest block's time is read before the vault is looked for, so a vault not
 * found is said never to have landed only by a block past its end. @throws VaultStartOwed when either is not read */
async function standingOf(doors: Making, kept: VaultMadeHere): Promise<Standing> {
  try {
    if (doors.chainTime === undefined) throw new Error("this page cannot read the chain's time");
    const blockTime = await doors.chainTime();
    if (!Number.isFinite(blockTime)) throw new Error("the chain's time was not read");
    if ((await notesAsThisDeviceReadsThem(doors, kept.vault)).onChain) return { of: 'shown' };
    return canNoLongerLand(kept.landsBy, blockTime) ? { of: 'never-landed' } : { of: 'on-its-way', blockTime };
  } catch (e) {
    throw refusedBeforeSending(
      new VaultStartOwed(
        kept.vault,
        `this wallet made this vault earlier and could not read the chain for it just now (${messageOf(e).replace(/\.$/u, '')}). ` +
          'Nothing more was made or sent. Try again in a minute.',
        START_READ_STOP.chainUnread
      )
    );
  }
}

/** Marks the vault kept here as one the person was told cannot be used, so the next press makes another. */
export async function toldItCannotBeUsed(doors: CreateVaultDoors, vault: Hex): Promise<void> {
  const records = doors.making?.records;
  try {
    const kept = (await records?.get(slotOf(doors))) ?? null;
    if (kept === null || kept.vault !== vault) return;
    const { claim, ...record } = kept;
    await records?.update(slotOf(doors), claim, { ...record, toldUnusable: true });
  } catch {
    /* Not marked: the next press reads the same refusal and says it again. */
  }
}

/** Lets the vault kept here go once the chain shows it adopted, or its adoption raised: the proposal is then its record. */
export async function letGoOnceTheChainHoldsIt(doors: CreateVaultDoors, vault: Hex): Promise<void> {
  const records = doors.making?.records;
  try {
    const kept = (await records?.get(slotOf(doors))) ?? null;
    if (kept !== null && kept.vault === vault) await records?.forget(slotOf(doors), kept.claim);
  } catch {
    /* Kept a while longer: the next press finds the vault on the chain and carries it on. */
  }
}

/** A vault's record under this press's own claim, and what the hand-over is told of an earlier press. */
interface AboutToSend {
  readonly claim: string;
  readonly record: VaultMadeHere;
  readonly heldBefore: boolean;
  readonly payerNotAsked?: string;
  /** Puts back what this device kept before this press, when nothing was sent. */
  readonly undone: () => Promise<unknown>;
}

/** Refused before a fee is spent on a vault this seat could not then have adopted. */
async function refuseASeatThatMayNotRaise(doors: Making): Promise<void> {
  const may = seatRefusalIn(doors.proposals, await doors.proposals.directory());
  if (may !== null) throw notBuilt(may.code, may.says);
}

/** Sends a kept vault's deploy, its fee kept track of on its record; one that did not go out is looked for once.
 * @throws what the send said when nothing was sent, the record undone; VaultStartOwed when it may still land */
async function sentFromHere(
  doors: Making,
  { claim, record, heldBefore, payerNotAsked, undone }: AboutToSend
): Promise<void> {
  const slot = slotOf(doors);
  const { records } = doors.making;
  const chainNow = async (): Promise<number | null> =>
    (await doors.chainTime?.().catch(() => {
      /* A time not read makes the fee's end the deploy's own, which is later. */
      return null;
    })) ?? null;
  const payer = payerKeptOn(record, {
    landsBy: record.landsBy,
    chainTime: chainNow,
    keep: (said) => records.update(slot, claim, said)
  });
  doors.progress?.('sending the vault');
  try {
    const expect = await doors.making.expected(record.holders).catch((e: unknown) => {
      throw refusedBeforeSending(
        new Error(`this wallet could not check the vault before sending it (${messageOf(e)})`)
      );
    });
    await handedOver(doors.handOver, {
      tx: record.transaction,
      call: { kind: 'vault-deploy', contract: record.vault, circuit: 'deploy', account: doors.account, expect },
      before: RECORDED_ALREADY,
      shown: async () => (await notesAsThisDeviceReadsThem(doors, record.vault)).onChain,
      kept: {
        heldBefore,
        ...(payerNotAsked === undefined ? {} : { payerNotAsked }),
        feeAdded: payer.feeAdded,
        payerSaidNo: payer.payerSaidNo
      }
    });
  } catch (e) {
    if (!heldBefore && !payer.asked() && saysNothingWasSent(e)) {
      await undone().catch(() => {
        /* Left behind, it is read as never landed once a block is past its end. */
      });
      throw e;
    }
    const [there] = await Promise.allSettled([notesAsThisDeviceReadsThem(doors, record.vault)]);
    if (there.status === 'fulfilled' && there.value.onChain) return;
    throw new VaultStartOwed(record.vault, `the vault may have been sent (${messageOf(e).replace(/\.$/u, '')}).`);
  }
}

/** A new vault built, kept in the place of `instead` or where none is kept, and sent. */
async function madeAndSent(
  doors: Making,
  info: NameGiven | undefined,
  instead: Kept<VaultMadeHere> | null
): Promise<VaultToStart> {
  const holders = await theCommitteeAVaultIsBornHeldBy(doors);
  if (doors.builder.bornHeldVault === undefined)
    throw notBuilt(NOT_BUILT.pageOutOfDate, 'this page cannot build one. Reload it to get the current version.');
  doors.progress?.('building the vault');
  const built = await doors.builder.bornHeldVault({ account: doors.account, holders });
  const record: VaultMadeHere = {
    vault: built.vault.toLowerCase() as Hex,
    transaction: built.tx,
    landsBy: built.landsBy,
    holders,
    ...(info === undefined ? {} : { name: info.name, description: info.description })
  };
  const slot = slotOf(doors);
  const { records } = doors.making;
  const claim = await (
    instead === null ? records.claim(slot, record) : records.reclaim(slot, instead.claim, record)
  ).catch((e: unknown) => {
    throw NOT_KEPT(e);
  });
  if (claim === null) throw MADE_ELSEWHERE();
  await sentFromHere(doors, {
    claim,
    record,
    heldBefore: false,
    undone: async () => {
      if (instead === null) return records.forget(slot, claim);
      const { claim: _earlier, ...before } = instead;
      return records.reclaim(slot, claim, before);
    }
  });
  return { vault: record.vault, info, madeBefore: false };
}

/** A vault kept here and not on the chain yet, its same deploy sent again, so no second vault comes of it.
 * @throws VaultNotTheCompanys when the super admins it was made to be held by are no longer the company's */
async function sentAgain(doors: Making, kept: Kept<VaultMadeHere>, blockTime: number): Promise<void> {
  const { claim: earlier, ...record } = kept;
  await refuseASeatThatMayNotRaise(doors);
  if (!sameCommittee(record.holders, await theCommitteeAVaultIsBornHeldBy(doors))) {
    await toldItCannotBeUsed(doors, record.vault);
    throw new VaultNotTheCompanys(
      record.vault,
      "The vault made here earlier is not on the chain yet, and your company's super admins changed since it was made, " +
        'so it cannot be used if it lands. No money goes into it; create a new vault.'
    );
  }
  const claim = await doors.making.records.reclaim(slotOf(doors), earlier, record).catch((e: unknown) => {
    throw NOT_KEPT(e);
  });
  if (claim === null) throw MADE_ELSEWHERE();
  const payerNotAsked = whyNoPayerIsAsked(record, blockTime);
  await sentFromHere(doors, {
    claim,
    record,
    heldBefore: true,
    undone: async () => undefined,
    ...(payerNotAsked === undefined ? {} : { payerNotAsked })
  });
}

/**
 * Stops making a vault while another is unfinished (`VaultLeftUnfinished` names them) or the look for one failed
 * (`VaultsNotLookedAt`). `beside` is the person's yes: the vault they were told of; the account after a failed look.
 */
async function refuseUnlessTold(
  doors: Making,
  keptHereStill: VaultMadeHere | null,
  beside: string | undefined
): Promise<void> {
  doors.progress?.('checking the committee');
  await refuseASeatThatMayNotRaise(doors);
  const { waiting: found, unread } = await vaultsNotFinished(doors);
  const others = found.filter((v) => v !== keptHereStill?.vault);
  /* One made to be held by super admins the company no longer has can never be finished, so it is not offered. */
  const mine =
    keptHereStill !== null && sameCommittee(keptHereStill.holders, await theCommitteeAVaultIsBornHeldBy(doors));
  const waiting = [...(mine ? [keptHereStill.vault] : []), ...others];
  const [first] = waiting;
  if (first === undefined) {
    if (unread === null || beside === slotOf(doors)) return;
    throw new VaultsNotLookedAt(slotOf(doors), unread);
  }
  if (beside !== undefined && waiting.some((v) => v === beside)) return;
  const names = await Promise.all(
    waiting.map(async (v) => (v === keptHereStill?.vault ? (keptHereStill.name ?? null) : nameFiledFor(doors, v)))
  );
  throw new VaultLeftUnfinished(first, names[0] ?? null, names.slice(1), waiting.slice(1));
}

const ownName = (kept: VaultMadeHere): NameGiven | undefined =>
  kept.name === undefined ? undefined : { name: kept.name, description: kept.description ?? '' };

/**
 * The vault a press goes on with: the one an earlier press made here and the chain does not yet show adopted, or a new
 * one, kept here and sent.
 * @param asked.finishing the vault to carry on, when the press names one
 * @param asked.beside the unfinished vault they chose to make another beside; the account where the look for one failed
 * @throws VaultLeftUnfinished when another vault of the company is not finished and the person has not said which they want
 */
export async function vaultToStart(
  doors: CreateVaultDoors,
  asked: {
    readonly info?: NameGiven | undefined;
    readonly finishing?: Hex | undefined;
    readonly beside?: Hex | undefined;
  }
): Promise<VaultToStart> {
  const { info, finishing } = asked;
  const { making } = doors;
  if (making === undefined || doors.again !== undefined) {
    if (finishing !== undefined) return { vault: finishing, info, madeBefore: true };
    throw notBuilt(NOT_BUILT.pageOutOfDate, 'this page cannot make one. Reload it to get the current version.');
  }
  const here: Making = { ...doors, making };
  const beside = asked.beside?.toLowerCase();
  /* A press that names the vault to finish needs nothing of the record, and a person told of a failed look may go on. */
  const kept = await keptHere(here, finishing !== undefined || beside === slotOf(here));
  if (finishing !== undefined && kept?.vault !== finishing.toLowerCase())
    return { vault: finishing, info, madeBefore: true };
  const at =
    kept === null || (kept.toldUnusable === true && finishing === undefined) ? null : await standingOf(here, kept);
  if (at?.of === 'never-landed' && finishing !== undefined)
    throw notBuilt(
      NOT_BUILT.neverLanded,
      'the vault made here earlier never reached the chain, and no longer can. Create it again.'
    );
  /* What was kept here and is still to be finished: under the name asked for now, it is the one this press is about. */
  const waits = kept === null || at === null || at.of === 'never-landed' ? null : kept;
  if (
    finishing === undefined &&
    (waits === null || beside !== undefined || (waits.name ?? '') !== (info?.name ?? ''))
  ) {
    await refuseUnlessTold(here, waits, beside);
    return madeAndSent(here, info, kept);
  }
  if (kept === null || at === null)
    throw notBuilt(NOT_BUILT.neverLanded, 'the vault made here earlier cannot be used.');
  if (at.of === 'on-its-way') await sentAgain(here, kept, at.blockTime);
  return { vault: kept.vault, info: ownName(kept) ?? info, madeBefore: true };
}
