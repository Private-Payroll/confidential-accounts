/**
 * A round of a vault's start, or a run replacing its secret, approved or carried out by a signer who did not raise
 * it.
 */
import type { Hex } from 'vaults-core/core/crypto.js';
import { ADOPT_VAULT, proposalFilingRefusal, VAULT_SECRET } from 'vaults-core/core/proposal-filing.js';
import { becauseOf } from 'vaults-core/core/refused-because.js';
import type { SealedProposal } from 'vaults-core/core/types.js';
import { refuseLeavingAVaultShort } from 'vaults-core/core/vault-approvers.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';

import { refusedBeforeSending, saysNothingWasSent } from './hand-over.js';
import { ADOPTED_AGAIN_SINCE, adoptionAlreadyClosed } from './vault-adopt-again.js';
import { whyNotBornHeldHere } from './vault-born-held-here.js';
import type { CreateVaultDoors } from './vault-doors.js';
import { kindAsked, listedHere } from './vault-page-doors.js';
import type { RunSecret } from './vault-pool-opened.js';
import { everyReaderChecksOut, thisSignersCopyOpens } from './vault-secret-readers-checked-here.js';
import {
  everyCopyWritten,
  readersNow,
  secretRunApprovedHere,
  secretSetHere,
  stillTheNewestFiled
} from './vault-secret-run.js';
import {
  FIRST_SECRET_SUMMARY,
  NEW_SECRET_SUMMARY,
  replacesNothing,
  runLive,
  runSecretOfTheRecord,
  secretWrittenDown,
  startRecordOpened
} from './vault-secret-run-record.js';
import {
  accountStep,
  adoptionApproved,
  adoptionRound,
  approvedHere,
  carriedOutWrittenDown,
  closedStep,
  isAdopted,
  shownNow,
  standingNow,
  type StartStanding,
  untilTheChainShows
} from './vault-start-steps.js';
import {
  ADOPTION_CLOSED,
  START_STOP,
  type StartReadStopCode,
  type StartStopCode,
  VaultNotTheCompanys,
  VaultStartOwed
} from './vault-start-stops.js';

/* ------------------------------------------------------------ a round of a vault's start, approved by another signer */

/**
 * The two kinds of round the one approval names: a vault's adoption, and a secret run (`first-secret`, its name on the
 * wire, for the vault's first secret and for every one replacing it).
 */
export type StartRoundKind = 'adoption' | 'first-secret';

/** A round of a vault's start, named by its vault and by the company's record of it. */
export interface StartRoundNamed {
  readonly vault: Hex;
  readonly round: StartRoundKind;
  /** The company's record of the proposal, by its name at the service. */
  readonly proposal: string;
}

/**
 * **A ROUND OF A VAULT'S START THIS DEVICE DOES NOT APPROVE OR CARRY OUT**, and why, in a sentence that says what
 * resolves it. Whether anything was sent is the caller's to say, from what it handed over.
 */
export class StartRoundRefused extends Error {
  constructor(
    why: string,
    readonly stoppedAt?: StartStopCode | StartReadStopCode
  ) {
    super(why);
    this.name = 'StartRoundRefused';
  }
}

/**
 * The proposal as this device found it: its identity on the chain, where the chain shows its start, and whether it
 * is done.
 */
interface StartRoundFound {
  /** The doors to read and act with: for a re-adoption, carrying the proposal that retired the vault. */
  readonly doors: CreateVaultDoors;
  readonly chainId: Hex;
  readonly at: StartStanding;
  readonly secret?: RunSecret;
  readonly done: boolean;
  /** A secret run's secret is set on the vault; `done` only once every signer's sealed copy is written too. */
  readonly set?: boolean;
}

/** A stop of the start's own, said as the proposal's refusal; anything else is left as it is. */
const asRefused = (e: unknown): unknown => {
  if (!(e instanceof VaultStartOwed)) return e;
  const refused = new StartRoundRefused(e.why, e.stoppedAt);
  return saysNothingWasSent(e) ? refusedBeforeSending(refused) : refused;
};

/** Closes the adoption a removal outran, waits for the chain to show it closed, then stops: nothing is built on it. */
async function closedBecauseOutrun(doors: CreateVaultDoors, vault: Hex, at: StartStanding): Promise<never> {
  const closing = 'closing its adoption, outrun by a removal';
  const closed = (n: StartStanding) => !n.standing.adoption.open;
  await closedStep(doors, vault, at.chain, at.standing.adoption.proposal, closing, shownNow(doors, vault, closed));
  await untilTheChainShows(doors, vault, closing, closed);
  throw new StartRoundRefused(ADOPTION_CLOSED, START_STOP.adoptionStale);
}

type Opened = NonNullable<ReturnType<typeof startRecordOpened>>;

const notThisOne = (called: string): StartRoundRefused =>
  refusedBeforeSending(
    new StartRoundRefused(
      `the company's record under that name is not the ${called} of this vault ` +
        "as this device makes it from the chain and the company's records. Nothing was sent. Do not approve it."
    )
  );

/**
 * The named round's record, read through the company's directory and opened with its keys; refused if it is not this
 * vault's.
 */
async function recordOpened(
  doors: CreateVaultDoors,
  named: StartRoundNamed
): Promise<{ readonly rec: SealedProposal; readonly opened: Opened }> {
  const p = doors.proposals;
  const called = named.round === 'adoption' ? 'adoption' : 'secret run';
  let rec: SealedProposal | undefined;
  try {
    const [served, here] = await Promise.all([
      p.service.sealedProposals(p.accountId),
      p.directory(kindAsked('proposal'))
    ]);
    rec = listedHere(here, 'proposal', served, 'proposal').find(
      (r) => r.id === named.proposal && r.accountId === p.accountId
    );
  } catch (e) {
    throw refusedBeforeSending(
      new StartRoundRefused(
        `the company's proposals could not be read (${messageOf(e).replace(/\.$/u, '')}). Nothing was sent. Reload the page and try again.`
      )
    );
  }
  if (rec?.status === 'cancelled') {
    throw refusedBeforeSending(
      new StartRoundRefused(
        `the company's records hold this ${called} of the vault withdrawn, so it is neither approved nor carried out. ` +
          `Nothing was sent. Reload the page: a ${called} still standing is listed open.`
      )
    );
  }
  const opened =
    rec === undefined || proposalFilingRefusal(p.accountId, rec) !== null
      ? null
      : startRecordOpened(p.companyKeys, rec);
  const kind = named.round === 'adoption' ? ADOPT_VAULT : VAULT_SECRET;
  if (
    rec === undefined ||
    opened === null ||
    opened.kind !== kind ||
    opened.vault !== named.vault.toLowerCase() ||
    (named.round === 'first-secret' && opened.window === undefined)
  ) {
    throw refusedBeforeSending(
      new StartRoundRefused(
        `the company's records hold no ${called} of this vault under that name that this device can open and believe. ` +
          'Nothing was sent. Reload the page.'
      )
    );
  }
  return { rec, opened };
}

/**
 * Refuses a vault not in use yet that today's super admins have not held since its first transaction. A vault the chain
 * shows the company retired is judged by who holds it now instead.
 */
async function heldFromTheStart(doors: CreateVaultDoors, vault: Hex, at: StartStanding): Promise<void> {
  let why: string | null;
  try {
    why = await whyNotBornHeldHere(doors, vault, { again: at.standing.retired });
  } catch (e) {
    /* Read before this device sent anything of it, whoever made the vault. */
    if (e instanceof VaultStartOwed) throw refusedBeforeSending(e);
    if (!(e instanceof VaultNotTheCompanys)) throw e;
    throw refusedBeforeSending(new StartRoundRefused(e.message));
  }
  if (why === null) return;
  throw refusedBeforeSending(
    new StartRoundRefused(
      `${why} Nothing was sent. Do not approve it: whoever set this vault up creates a new one in its place.`
    )
  );
}

/** The vault's adoption as the chain shows it, once it is the one the record names. */
async function adoptionFound(
  doors: CreateVaultDoors,
  vault: Hex,
  rec: SealedProposal,
  opened: Opened
): Promise<StartRoundFound> {
  const at = await standingNow(doors, vault);
  const a = at.standing.adoption;
  if (
    a.proposal.toLowerCase() !== String(rec.chainId).toLowerCase() ||
    a.payload.toLowerCase() !== String(rec.digest).toLowerCase()
  )
    throw notThisOne('adoption');
  if (
    opened.again !== undefined &&
    !at.standing.adopted &&
    (await adoptionAlreadyClosed(doors, vault, a.proposal.toLowerCase() as Hex))
  ) {
    throw refusedBeforeSending(new StartRoundRefused(ADOPTED_AGAIN_SINCE));
  }
  if (!at.standing.adopted) await heldFromTheStart(doors, vault, at);
  return { doors, chainId: a.proposal.toLowerCase() as Hex, at, done: at.standing.adopted };
}

/**
 * The secret run as the chain shows it, once it is the one the record names and this signer's copy opens its secret.
 */
async function secretRunFound(
  doors: CreateVaultDoors,
  vault: Hex,
  rec: SealedProposal,
  opened: Opened
): Promise<StartRoundFound> {
  let secret: RunSecret | null;
  try {
    secret = await runSecretOfTheRecord(doors, vault, opened);
  } catch (e) {
    throw refusedBeforeSending(
      new StartRoundRefused(
        `this device cannot open the run's secret (${messageOf(e).replace(/\.$/u, '')}), ` +
          'so it cannot check the run that sets it. Nothing was sent.'
      )
    );
  }
  if (secret === null) {
    throw refusedBeforeSending(
      new StartRoundRefused(
        "this device cannot open the run's secret (the run seals no copy of it that the key your own recovery " +
          "words give opens; it is raised again once your seat is one the company's directory believes), so it cannot check the run that sets it. Nothing was sent."
      )
    );
  }
  const at = await standingNow(doors, vault, secret, opened.window);
  const raise = at.standing.secret?.raise;
  if (
    raise === undefined ||
    raise.proposal.toLowerCase() !== String(rec.chainId).toLowerCase() ||
    raise.payload.toLowerCase() !== String(rec.digest).toLowerCase()
  )
    throw notThisOne('secret run');
  if (!at.standing.everStarted) {
    if (!at.standing.adopted)
      throw refusedBeforeSending(
        new StartRoundRefused(
          "the chain does not show this vault among those the company's account has adopted, so its first secret is " +
            'neither approved nor set. Nothing was sent. Approve its adoption first.'
        )
      );
    await heldFromTheStart(doors, vault, at);
  }
  return {
    doors,
    chainId: raise.proposal.toLowerCase() as Hex,
    at,
    secret,
    done: at.standing.secret?.started === true,
    set: at.standing.secret?.set === true
  };
}

/**
 * The proposal named, found from the company's record of it and the chain; a record that is not this vault's round
 * is refused.
 */
async function startRoundFoundHere(asked: CreateVaultDoors, named: StartRoundNamed): Promise<StartRoundFound> {
  const vault = named.vault.toLowerCase() as Hex;
  const { rec, opened } = await recordOpened(asked, named);
  const doors = opened.again === undefined ? asked : { ...asked, again: opened.again };
  try {
    return named.round === 'adoption'
      ? await adoptionFound(doors, vault, rec, opened)
      : await secretRunFound(doors, vault, rec, opened);
  } catch (e) {
    throw asRefused(e);
  }
}

/** The proposal written down as carried out, once the chain shows it done: why not, or null. */
const writtenDownOnceDone = async (
  doors: CreateVaultDoors,
  vault: Hex,
  round: StartRoundKind,
  found: StartRoundFound
): Promise<string | null> => {
  if (round === 'adoption')
    return carriedOutWrittenDown(
      doors,
      vault,
      adoptionRound(doors, vault, found.at.standing.adoption, 'Add a new vault to the company')
    );
  return secretWrittenDown(doors, vault, found.at, found.secret!);
};

/**
 * The proposal named, opened for the one approval: its chain identity, and `said` why a proposal the chain shows
 * done was not written down, or null.
 */
export async function startRoundOpenedHere(
  doors: CreateVaultDoors,
  named: StartRoundNamed
): Promise<{ readonly chainId: Hex; readonly said: string | null }> {
  const found = await startRoundFoundHere(doors, named);
  doors = found.doors;
  return {
    chainId: found.chainId,
    said: found.done ? await writtenDownOnceDone(doors, named.vault.toLowerCase() as Hex, named.round, found) : null
  };
}

/**
 * Refuses an adoption that would leave a vault with fewer signers who may approve its runs than its bar
 * (`refuseLeavingAVaultShort`).
 */
const noVaultLeftShort = async (doors: CreateVaultDoors, vault: Hex): Promise<void> => {
  try {
    refuseLeavingAVaultShort(await doors.approvers(), { kind: 'adopt', vault }, doors.vaultName);
  } catch (e) {
    throw refusedBeforeSending(new StartRoundRefused(`${becauseOf(e)} Nothing was sent.`, START_STOP.tooFewApprovers));
  }
};

/**
 * The checks before a secret run is approved or carried out: no other secret held, the run open and in its window,
 * no removal since.
 */
async function secretRunChecked(
  doors: CreateVaultDoors,
  vault: Hex,
  found: StartRoundFound
): Promise<NonNullable<StartStanding['standing']['secret']>['run'] & object> {
  const s = found.at.standing.secret!;
  if (s.another) {
    throw refusedBeforeSending(
      new StartRoundRefused(
        "the vault already holds a secret that is neither this run's nor the one it replaces, so this run's " +
          'secret is not set. Nothing was sent.',
        START_STOP.anotherSecret
      )
    );
  }
  const r = s.run;
  if (r === null || r.proposal.toLowerCase() !== found.chainId || !r.open) {
    throw refusedBeforeSending(
      new StartRoundRefused(
        'the chain holds this secret run open no more, or never held it. Nothing was sent. Reload the page.'
      )
    );
  }
  if (!r.inWindow) {
    throw new StartRoundRefused(
      'the time this secret run could be carried out in has passed, so it is not approved. Nothing was ' +
        'sent. Raising it again, from a device that holds its secret, makes the run afresh.'
    );
  }
  if (r.beforeARemoval) {
    throw refusedBeforeSending(
      new StartRoundRefused(
        "a signer was removed after this secret run was raised, so it would seal the vault's secret to the seats " +
          'held then, and this device neither approves nor carries it. Nothing was sent. Raising the run again seals it to the signers ' +
          'there are now.'
      )
    );
  }
  /* Each part of `runLive` is refused above in its own words; this holds the steps to the one rule if a part is added. */
  if (!runLive(r))
    throw refusedBeforeSending(
      new StartRoundRefused('this secret run is not one this device may act on now. Nothing was sent. Reload the page.')
    );
  await readersChecked(doors, vault, found);
  return r;
}

/**
 * Who the secret is sealed to: every seat can open it, this signer's copy opens, each reader is a seat the account
 * holds.
 */
async function readersChecked(doors: CreateVaultDoors, vault: Hex, found: StartRoundFound): Promise<void> {
  const run = found.at.run!;
  const secret = found.secret!;
  const readers = (await readersNow(doors, vault)).map((r) => r.seat);
  const missing = readers.filter((k) => !secret.readers.some((x) => x.toLowerCase() === k.toLowerCase()));
  if (missing.length > 0) {
    throw refusedBeforeSending(
      new StartRoundRefused(
        `${missing.length} signer(s) cannot open the run's secret, so their sealed copies would be ` +
          'missing. Nothing was sent.',
        START_STOP.readersCannotOpen
      )
    );
  }
  thisSignersCopyOpens(doors, vault, secret, run, readers);
  await everyReaderChecksOut(
    doors,
    vault,
    run.copies.map((c) => String(c.reader))
  );
  if (replacesNothing(secret.previous)) await stillTheNewestFiled(doors, vault, secret, 'its first secret');
}

/** Every signer's sealed copy of a secret the vault already holds, written, after the checks of who it is sealed to. */
async function copiesOfASetSecretWritten(
  doors: CreateVaultDoors,
  vault: Hex,
  found: StartRoundFound,
  from: StartStanding
): Promise<StartStanding> {
  await readersChecked(doors, vault, found);
  if (from.standing.secret?.rootIsThisRuns !== true) {
    throw new StartRoundRefused(
      "the sealed copies the signers approved are not the ones made from the run's secret now, " +
        'so none is written. The secret is set.'
    );
  }
  return everyCopyWritten(doors, vault, from, from.run!, found.secret!);
}

/**
 * This seat's approval of a round another signer raised, after every check the start makes; an adoption a removal
 * outran is closed on the chain and refused.
 */
export async function approveStartRoundHere(
  doors: CreateVaultDoors,
  named: StartRoundNamed
): Promise<'approved' | 'counted' | 'carried-out'> {
  const vault = named.vault.toLowerCase() as Hex;
  const found = await startRoundFoundHere(doors, named);
  doors = found.doors;
  if (found.done || found.set === true) return 'carried-out';
  try {
    if (named.round === 'adoption') {
      const a = found.at.standing.adoption;
      if (a.stale) await closedBecauseOutrun(doors, vault, found.at);
      if (!a.open)
        throw refusedBeforeSending(
          new StartRoundRefused('the chain holds no adoption of this vault raised. Nothing was sent. Reload the page.')
        );
      await noVaultLeftShort(doors, vault);
      if (approvedHere(vault, a, 'its adoption')) return 'counted';
      const governance = { kind: 'adopt-vault', vault } as const;
      await accountStep(
        doors,
        vault,
        found.at.chain,
        { circuit: 'approve', proposal: a.proposal, of: { governance, proposalSalt: a.salt } },
        {
          chainId: a.proposal,
          digest: a.payload,
          vault: a.named,
          salt: a.salt,
          summary: 'Add a new vault to the company',
          governance
        },
        'approving its adoption',
        shownNow(doors, vault, adoptionApproved)
      );
      await untilTheChainShows(doors, vault, 'approving its adoption', adoptionApproved);
      return 'approved';
    }
    const r = await secretRunChecked(doors, vault, found);
    const secret = found.secret!;
    if (approvedHere(vault, r, replacesNothing(secret.previous) ? 'its first secret' : 'its new secret'))
      return 'counted';
    await secretRunApprovedHere(
      doors,
      vault,
      found.at,
      secret,
      r,
      replacesNothing(secret.previous) ? FIRST_SECRET_SUMMARY : NEW_SECRET_SUMMARY
    );
    return 'approved';
  } catch (e) {
    throw asRefused(e);
  }
}

/**
 * A round carried out once the chain counts its approvals, with the checks of `approveStartRoundHere`; `waiting`
 * when it does not yet.
 */
export async function carryStartRoundHere(
  doors: CreateVaultDoors,
  named: StartRoundNamed
): Promise<{ readonly state: 'carried-out' | 'waiting'; readonly said: string | null }> {
  const vault = named.vault.toLowerCase() as Hex;
  const found = await startRoundFoundHere(doors, named);
  doors = found.doors;
  try {
    let at = found.at;
    if (!found.done && named.round === 'adoption') {
      const a = at.standing.adoption;
      if (a.stale) await closedBecauseOutrun(doors, vault, at);
      if (!a.open)
        throw refusedBeforeSending(
          new StartRoundRefused('the chain holds no adoption of this vault raised. Nothing was sent. Reload the page.')
        );
      if (a.approvals < a.needed) return { state: 'waiting', said: null };
      await noVaultLeftShort(doors, vault);
      await accountStep(
        doors,
        vault,
        at.chain,
        { circuit: 'adopt', vault, proposal: a.proposal, proposalSalt: a.salt },
        {
          chainId: a.proposal,
          digest: a.payload,
          vault: a.named,
          salt: a.salt,
          summary: 'Add a new vault to the company',
          governance: { kind: 'adopt-vault', vault }
        },
        'adopting it',
        shownNow(doors, vault, isAdopted)
      );
      at = await untilTheChainShows(doors, vault, 'adopting it', isAdopted);
    } else if (!found.done && found.set === true) {
      at = await copiesOfASetSecretWritten(doors, vault, found, at);
    } else if (!found.done) {
      const r = await secretRunChecked(doors, vault, found);
      if (r.approvals < r.needed) return { state: 'waiting', said: null };
      at = await secretSetHere(doors, vault, at, found.secret!, r);
      at = await copiesOfASetSecretWritten(doors, vault, found, at);
    }
    const said =
      named.round === 'adoption'
        ? await carriedOutWrittenDown(
            doors,
            vault,
            adoptionRound(doors, vault, at.standing.adoption, 'Add a new vault to the company')
          )
        : await secretWrittenDown(doors, vault, at, found.secret!);
    return { state: 'carried-out', said };
  } catch (e) {
    throw asRefused(e);
  }
}

/**
 * A secret run the vault already holds, finished: every sealed copy still owed is written; null when the vault holds
 * another secret.
 */
export async function finishedSecretRunHere(
  doors: CreateVaultDoors,
  named: StartRoundNamed
): Promise<{ readonly state: 'carried-out'; readonly said: string | null } | null> {
  if (named.round !== 'first-secret') return null;
  const vault = named.vault.toLowerCase() as Hex;
  const found = await startRoundFoundHere(doors, named);
  doors = found.doors;
  if (found.set !== true) return null;
  try {
    const at = found.done ? found.at : await copiesOfASetSecretWritten(doors, vault, found, found.at);
    return { state: 'carried-out', said: await secretWrittenDown(doors, vault, at, found.secret!) };
  } catch (e) {
    throw asRefused(e);
  }
}
