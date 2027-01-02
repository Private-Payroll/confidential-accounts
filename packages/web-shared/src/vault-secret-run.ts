/**
 * A VAULT'S SECRET RUN ON THIS DEVICE: raised, approved, set and each seat's copy written, each once the chain shows
 * the step before; sealed to the seats the account holds now, under the keys they published, as the wallet reads them.
 */
import { type Hex } from 'vaults-core/core/crypto.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { openNonceSecrets } from 'vaults-core/midnight/company-nonce-secret.js';
import type { SecretReader } from 'vaults-core/midnight/on-chain-seal.js';
import { READER_REFUSAL, type SeatsAsTheWalletRead } from 'vaults-core/midnight/secret-readers.js';
import { secretRunWindowFrom } from 'vaults-core/midnight/secret-run-window.js';
import type { SealedPool } from 'vaults-core/midnight/vault-pool.js';

import { startVaultNonceSecretAgainOnThisDevice } from './deposit-on-device.js';
import { handedOver, refusedBeforeSending, saysNothingWasSent, THE_CHAIN_IS_THE_RECORD } from './hand-over.js';
import { nonceSecretOpenerOf } from './own-copy-opened.js';
import { removalsOnTheChainHere } from './removals-on-the-chain.js';
import { sealingKeysHere } from './sealing-keys-here.js';
import type { CreateVaultDoors } from './vault-doors.js';
import {
  openCompanyVaultPool,
  openedHere,
  type RunSecret,
  type SecretReadBack,
  theChainWins
} from './vault-pool-opened.js';
import { theVaultReadForItsStart } from './vault-read-here.js';
import { everyReaderChecksOut, thisSignersCopyOpens } from './vault-secret-readers-checked-here.js';
import {
  FIRST_SECRET_SUMMARY,
  heldSecretsOf,
  landedOrSet,
  NEW_SECRET_SUMMARY,
  noOtherRunStanding,
  replacesNothing,
  runLive,
  secretRunRound,
  secretRunStillStanding,
  secretWrittenDown
} from './vault-secret-run-record.js';
import {
  accountStep,
  approvedHere,
  asTheWalletReadIt,
  buildOrOwe,
  nothingMoves,
  proposedAndWrittenDown,
  raisedAndShown,
  sent,
  shownNow,
  standingNow,
  type StartStanding,
  untilTheChainShows,
  ZERO_HEX
} from './vault-start-steps.js';
import { START_STOP, type VaultCreated, VaultStartOwed } from './vault-start-stops.js';
import type { SecretRunOnTheWire } from './vault-worker-client.js';

/** A run of the secret run as the account holds it, as a vault's start reads it. */
type RunOnChain = NonNullable<NonNullable<StartStanding['standing']['secret']>['run']>;

/**
 * A run's window. Once a read of the chain names it, the read is about that run, whatever other runs the chain holds.
 */
type Window = { readonly opensAt: bigint; readonly closesAt: bigint };
const windowOf = (r: { readonly opensAt: string | bigint; readonly closesAt: string | bigint }): Window => ({
  opensAt: BigInt(r.opensAt),
  closesAt: BigInt(r.closesAt)
});

/** How a step names the secret it sets. */
const named = (secret: RunSecret): string => (replacesNothing(secret.previous) ? 'its first secret' : 'its new secret');

/** Who a vault's secret is sealed to now: each seat the account holds, as this signer's own wallet reads them, that
 * published a sealing key there, with that key; never a list the service hands over. */
export async function readersNow(doors: CreateVaultDoors, vault: Hex): Promise<readonly SecretReader[]> {
  let read: SeatsAsTheWalletRead | null;
  try {
    read = await doors.secretReaders.read(vault);
  } catch (e) {
    throw refusedBeforeSending(
      new VaultStartOwed(
        vault,
        `your wallet did not say who holds the company and this vault (${messageOf(e)}). Nothing was sent.`,
        START_STOP.walletNotAnswered
      )
    );
  }
  if (read === null) {
    throw new VaultStartOwed(
      vault,
      "your wallet has not read who holds this company's account on the chain, so nothing was sent.",
      READER_REFUSAL.walletReadNothing
    );
  }
  return sealingKeysHere(doors, vault, read.seats, 'pass-over');
}

/** What the builder makes the run again from, to check the proposal it proves is the one this device made. */
const madeOf = (vault: Hex, secret: RunSecret, r: { readonly opensAt: string; readonly closesAt: string }) => ({
  kind: 'vault-secret' as const,
  vault,
  secret: secret.secret,
  readers: [...secret.readers],
  ...(replacesNothing(secret.previous) ? {} : { previous: secret.previous }),
  opensAt: r.opensAt,
  closesAt: r.closesAt
});

/**
 * The run's public copies tree kept in this signer's own wallet, before this device raises or approves it, so the copies
 * can be written from here whatever the service holds. Never the secret. A wallet that cannot keep it stops the step.
 */
async function runKeptHere(doors: CreateVaultDoors, vault: Hex, run: SecretRunOnTheWire): Promise<void> {
  if (doors.secretKeptHere?.keepRun === undefined) return;
  try {
    await doors.secretKeptHere.keepRun(vault, {
      vault: run.vault,
      commitment: run.commitment,
      copies: run.copies,
      previous: run.previous
    });
  } catch (e) {
    throw refusedBeforeSending(
      new VaultStartOwed(
        vault,
        `this wallet could not keep the run's sealed copies (${messageOf(e)}), so it was neither ` +
          'raised nor approved. Nothing was sent.'
      )
    );
  }
}

/** Every signer's sealed copy of the vault's secret written, one call each, and the vault read started once the last is. */
export async function everyCopyWritten(
  doors: CreateVaultDoors,
  vault: Hex,
  from: StartStanding,
  run: SecretRunOnTheWire,
  secret: RunSecret
): Promise<StartStanding> {
  let at = from;
  doors.progress?.('writing the sealed copies');
  for (let place = 0; place < run.copies.length; place += 1) {
    if (at.standing.secret!.written[place] === true) continue;
    const { tx } = await buildOrOwe(vault, 'writing a sealed copy of its secret', () =>
      doors.builder.writeSecretCopy({
        vault,
        run,
        place,
        state: at.chain.vaultState,
        parameters: at.chain.parameters
      })
    );
    const written = (n: StartStanding) => n.standing.secret?.written[place] === true;
    await sent(vault, 'writing a sealed copy of its secret', () =>
      handedOver(doors.handOver, {
        tx,
        call: { kind: 'vault-copy', contract: vault, circuit: 'writeSecretCopy' },
        before: THE_CHAIN_IS_THE_RECORD,
        shown: shownNow(doors, vault, written, secret)
      })
    );
    at = await untilTheChainShows(doors, vault, 'writing a sealed copy of its secret', written, secret);
  }
  if (at.standing.secret?.started !== true) {
    at = await untilTheChainShows(
      doors,
      vault,
      'the last sealed copy',
      (n) => n.standing.secret?.started === true,
      secret
    );
  }
  return at;
}

/**
 * Refuses when the records no longer hold this first secret as their newest, which would leave deposits unbuildable.
 * A replacement is filed only once the chain holds it, so it is not asked.
 */
export async function stillTheNewestFiled(
  doors: CreateVaultDoors,
  vault: Hex,
  secret: Pick<RunSecret, 'secret'>,
  what: string
): Promise<void> {
  let newest: string | null = null;
  const opener = nonceSecretOpenerOf(doors.me);
  try {
    const filed = await doors.records('nonce-secret').get(vault);
    if (filed !== null) {
      const opened = openNonceSecrets(filed, vault, opener);
      newest = opened.secrets[opened.secrets.length - 1] ?? null;
    }
  } catch {
    newest = null;
  }
  if (newest === null || newest.toLowerCase() !== secret.secret.toLowerCase()) {
    throw new VaultStartOwed(
      vault,
      `the company's records no longer hold the secret this device was about to use, so ${what} ` +
        'was not sent: another device may have set a fresh one up meanwhile. Finish setting it up again.'
    );
  }
}

/** Files a fresh first secret as the next version after the one read back, once every key it is wrapped to checks out. */
async function startTheSecretAgain(
  doors: CreateVaultDoors,
  vault: Hex,
  filed: SealedPool,
  beforeFiling: (readers: readonly Hex[]) => Promise<void>
): Promise<SecretReadBack> {
  const { view, refusal } = await theVaultReadForItsStart(doors, vault);
  if (refusal !== null) throw new VaultStartOwed(vault, refusal);
  const removals = await removalsOnTheChainHere(doors, vault);
  const readers = await readersNow(doors, vault);
  await beforeFiling(readers.map((r) => r.seat));
  try {
    const made = await startVaultNonceSecretAgainOnThisDevice(
      vault,
      readers,
      doors.records,
      new Set(view.everCreated ?? []),
      filed,
      removals
    );
    return openedHere(doors, vault, made, true);
  } catch (e) {
    const owed = new VaultStartOwed(vault, `a fresh secret could not be filed for it (${messageOf(e)}).`);
    throw saysNothingWasSent(e) ? refusedBeforeSending(owed) : owed;
  }
}

/**
 * Raises the secret run once: never beside another signer's run that may still set a secret, nor while the chain holds
 * one open. The tree of copies is kept in this wallet first. Returns where the start stands once the chain holds it.
 */
async function secretRunRaisedHere(
  doors: CreateVaultDoors,
  vault: Hex,
  secret: RunSecret,
  from: StartStanding,
  summary: string
): Promise<{ readonly at: StartStanding; readonly said: string | null; readonly window: Window }> {
  const run = from.run!;
  const found = from.standing.secret!.run;
  if (found !== null && runLive(found)) return { at: from, said: null, window: windowOf(found) };
  const standing = await secretRunStillStanding(doors, vault, from, secret, found?.proposal ?? null);
  /* A run of this secret raised after the last removal stands open on the chain, beside the one reported: it is read by its window. */
  if (standing?.live === true)
    return { at: await standingNow(doors, vault, secret, standing.window), said: null, window: standing.window };
  await noOtherRunStanding(doors, vault, from, secret);
  const first = replacesNothing(secret.previous);
  const window = standing?.window ?? secretRunWindowFrom(from.now, !first);
  const fresh = await standingNow(doors, vault, secret, window);
  const raise = fresh.standing.secret?.raise;
  if (raise === undefined) throw new VaultStartOwed(vault, `${named(secret)} run could not be made.`);
  if (first) await stillTheNewestFiled(doors, vault, secret, 'its first secret run');
  await runKeptHere(doors, vault, run);
  const id = raise.proposal;
  const raised = (n: StartStanding): boolean => landedOrSet(n, id);
  /* The secret goes only to the call built here (`made`); the record is sealed from the run's public parts and copies. */
  const { at, said } = await raisedAndShown(
    doors,
    vault,
    secretRunRound(doors, vault, run, raise, summary),
    {
      order: {
        circuit: 'propose',
        run: {
          root: run.root,
          payees: run.payees,
          opensAt: raise.opensAt,
          closesAt: raise.closesAt,
          vault,
          required: '0'
        },
        half: nothingMoves(run.asset, raise.salt),
        proposal: raise.proposal
      },
      opened: {
        chainId: raise.proposal,
        digest: raise.payload,
        vault: raise.named,
        salt: raise.salt,
        summary,
        half: { assetId: run.asset, changeAmount: '0', changeBatchDigest: ZERO_HEX },
        made: madeOf(vault, secret, raise)
      },
      heldNow: async () => landedOrSet(await standingNow(doors, vault, secret), id),
      shown: shownNow(doors, vault, raised, secret, window)
    },
    () => untilTheChainShows(doors, vault, `raising ${named(secret)}`, raised, secret, window)
  );
  return { at, said, window };
}

/** This seat's approval of the run, the copies tree kept in this wallet first; where it stands once the chain counts it. */
export async function secretRunApprovedHere(
  doors: CreateVaultDoors,
  vault: Hex,
  at: StartStanding,
  secret: RunSecret,
  r: RunOnChain,
  summary: string
): Promise<StartStanding> {
  const run = at.run!;
  await runKeptHere(doors, vault, run);
  const approved = (n: StartStanding) =>
    n.standing.secret?.set === true ||
    (n.standing.secret?.run?.proposal === r.proposal && n.standing.secret.run.approvedHere === true);
  await accountStep(
    doors,
    vault,
    at.chain,
    { circuit: 'approve', proposal: r.proposal },
    {
      chainId: r.proposal,
      digest: r.payload,
      vault: r.named,
      salt: r.salt,
      summary,
      half: { assetId: run.asset, changeAmount: '0', changeBatchDigest: ZERO_HEX },
      made: madeOf(vault, secret, r)
    },
    `approving ${named(secret)}`,
    shownNow(doors, vault, approved, secret, windowOf(r))
  );
  return untilTheChainShows(doors, vault, `approving ${named(secret)}`, approved, secret, windowOf(r));
}

/**
 * Sets the vault's secret under its approved run; a replacement carries the secret the vault last had every copy written for.
 * With none of those held here nothing is sent, and a signer who holds one carries the run.
 */
export async function secretSetHere(
  doors: CreateVaultDoors,
  vault: Hex,
  at: StartStanding,
  secret: RunSecret,
  r: Pick<RunOnChain, 'proposal' | 'opensAt' | 'closesAt'>
): Promise<StartStanding> {
  const what = `setting ${named(secret)}`;
  const earlier = at.standing.secret?.earlier;
  if ((earlier === undefined && !replacesNothing(secret.previous)) || (earlier != null && 'unheld' in earlier)) {
    throw refusedBeforeSending(
      new VaultStartOwed(
        vault,
        `${what} was not sent: the vault last had every copy written for a secret this device does not ` +
          'hold, and a new secret must carry it. Nothing was sent. A signer whose company records or own copy on the chain hold that secret ' +
          'carries the run instead.'
      )
    );
  }
  const run = at.run!;
  const isSet = (n: StartStanding) => n.standing.secret?.set === true;
  const { tx } = await buildOrOwe(vault, what, () =>
    doors.builder.setNonceSecret({
      vault,
      account: at.chain.account,
      run,
      secret: secret.secret,
      ...(earlier != null && 'secret' in earlier ? { earlier: earlier.secret } : {}),
      proposal: r.proposal,
      opensAt: r.opensAt,
      closesAt: r.closesAt,
      chain: {
        blockHash: at.chain.blockHash,
        vaultState: at.chain.vaultState,
        zswapState: at.chain.zswapState,
        parameters: at.chain.parameters,
        accountState: at.chain.accountState
      }
    })
  );
  await sent(vault, what, () =>
    handedOver(doors.handOver, {
      tx,
      call: { kind: 'vault-secret', contract: vault, circuit: 'setNonceSecret', account: at.chain.account },
      before: THE_CHAIN_IS_THE_RECORD,
      shown: shownNow(doors, vault, isSet, secret)
    })
  );
  return untilTheChainShows(doors, vault, what, isSet, secret);
}

type Awaiting = Extract<VaultCreated, { readonly state: 'awaiting-approvals' }>['awaiting'];

/** A new vault's first secret set: raised only from a secret made in this press or one the chain already holds, then approved and set. */
async function firstSecretSetHere(
  doors: CreateVaultDoors,
  vault: Hex,
  from: StartStanding,
  secret: SecretReadBack,
  readers: readonly Hex[],
  sayIt: (s: string | null) => void
): Promise<{ readonly at: StartStanding } | { readonly awaiting: Awaiting }> {
  let at = from;
  const run = at.run!;
  thisSignersCopyOpens(doors, vault, secret, run, readers);
  await everyReaderChecksOut(
    doors,
    vault,
    run.copies.map((c) => String(c.reader))
  );
  let found = at.standing.secret!.run;
  if (!runLive(found)) {
    if (!secret.madeHere) {
      throw refusedBeforeSending(
        new VaultStartOwed(
          vault,
          "its first secret run would be raised with a secret read back from the company's " +
            'records, which nothing on the chain vouches for. Nothing was sent.',
          START_STOP.readBackOnly
        )
      );
    }
    const raised = await secretRunRaisedHere(doors, vault, secret, at, FIRST_SECRET_SUMMARY);
    sayIt(raised.said);
    at = raised.at;
    found = at.standing.secret!.run;
    /* Read by the raised run's own window; a run raised before a removal is never approved or set from here. */
    if (found?.beforeARemoval === true) {
      throw refusedBeforeSending(
        new VaultStartOwed(
          vault,
          'the chain reads this first secret run as raised before a signer was removed, so it is neither ' +
            'approved nor set from this device. Nothing was sent. Pressing again raises it afresh, sealed to the signers there are now.'
        )
      );
    }
  }
  if (
    !at.standing.secret!.set &&
    found !== null &&
    found.approvals < found.needed &&
    !approvedHere(vault, found, 'its first secret')
  ) {
    at = await secretRunApprovedHere(doors, vault, at, secret, found, FIRST_SECRET_SUMMARY);
    found = at.standing.secret!.run;
  }
  if (at.standing.secret!.set) return { at };
  if (found === null) throw new VaultStartOwed(vault, 'its first secret run is not on the chain.');
  if (found.approvals < found.needed) {
    doors.progress?.('waiting for approvals');
    return {
      awaiting: {
        round: 'first-secret',
        proposal: found.proposal as Hex,
        approvals: found.approvals,
        needed: found.needed
      }
    };
  }
  await stillTheNewestFiled(doors, vault, secret, 'its first secret');
  /* Read afresh right before the secret is set, not only before the run was raised: a signer may have left since. */
  await everyReaderChecksOut(
    doors,
    vault,
    run.copies.map((c) => String(c.reader))
  );
  return { at: await secretSetHere(doors, vault, at, secret, found) };
}

/**
 * Finishes a new vault's secret: pool, secret, first run, every sealed copy; a step the chain already shows is passed over.
 * Answers null once the vault takes money, or the approvals its run waits for.
 */
export async function secretStartedHere(
  doors: CreateVaultDoors,
  vault: Hex,
  sayIt: (s: string | null) => void
): Promise<Awaiting | null> {
  /* From here on the vault must be one the account itself has adopted, as the wallet reads it: never the service's row. */
  await asTheWalletReadIt(doors, vault);
  const checked = (filedTo: readonly Hex[]) => everyReaderChecksOut(doors, vault, filedTo);
  let secret = await openCompanyVaultPool(
    doors,
    vault,
    checked,
    () => readersNow(doors, vault),
    (candidate, state) => doors.builder.secretIsTheVaults({ vault, state, secret: candidate }),
    () => removalsOnTheChainHere(doors, vault)
  );
  doors.progress?.('setting the secret');
  let at = await standingNow(doors, vault, secret);
  const first = at.standing.secret;
  if (!secret.madeHere && first !== undefined && !first.set && !first.another && !runLive(first.run)) {
    /* No open run of the signers commits to a secret read back that the vault has not taken: a fresh one replaces it. */
    secret = await startTheSecretAgain(doors, vault, secret.filed, checked);
    at = await standingNow(doors, vault, secret);
  }
  const readers = (await readersNow(doors, vault)).map((r) => r.seat);
  const missing = readers.filter((r) => !secret.readers.some((k) => k.toLowerCase() === r.toLowerCase()));
  if (missing.length > 0) {
    throw refusedBeforeSending(
      new VaultStartOwed(
        vault,
        `${missing.length} signer(s) cannot open the vault's filed secret, so their sealed ` +
          'copies would be missing. Nothing was sent.',
        START_STOP.readersCannotOpen
      )
    );
  }
  const run = at.run;
  if (run === undefined || at.standing.secret === undefined)
    throw new VaultStartOwed(vault, 'its first secret run could not be made.');
  if (at.standing.secret.another) {
    throw refusedBeforeSending(
      new VaultStartOwed(
        vault,
        "it already holds a secret other than the one the company's records hold, so its " +
          'first secret is not set again. Nothing was sent.',
        START_STOP.anotherSecret
      )
    );
  }
  /* A first secret run the chain holds in its window for this secret is written down and entered, whatever else it shows. */
  const held = at.standing.secret.run;
  if (held !== null && runLive(held))
    sayIt(await proposedAndWrittenDown(doors, vault, secretRunRound(doors, vault, run, held, FIRST_SECRET_SUMMARY)));
  if (!at.standing.secret.set) {
    const done = await firstSecretSetHere(doors, vault, at, secret, readers, sayIt);
    if ('awaiting' in done) return done.awaiting;
    at = done.at;
  }
  /* The chain wins: the records' newest version is made the one whose secret the vault now holds. */
  if ((await theChainWins(doors, vault, at.chain.vaultState)) === 'none-names-it') {
    throw refusedBeforeSending(
      new VaultStartOwed(
        vault,
        "the vault holds a secret that no version of the company's records you can open holds, " +
          'so no money can be put in or paid out with it. Nothing was sent.'
      )
    );
  }
  if (!at.standing.secret!.rootIsThisRuns) {
    throw refusedBeforeSending(
      new VaultStartOwed(
        vault,
        "the sealed copies its signers approved are not the ones made from the company's " +
          'filed secret now. Nothing was sent.'
      )
    );
  }
  at = await everyCopyWritten(doors, vault, at, run, secret);
  sayIt(await secretWrittenDown(doors, vault, at, secret));
  await doors.secretKeptHere?.drop(vault, secret.secret, run.commitment);
  return null;
}

/**
 * Raises a run replacing the vault's secret with `secret`, sealed to the seats the directory believes now; approving and setting are each signer's own press.
 * Refuses a vault with no secret yet, a secret it already holds, and a run while another signer's may still set one.
 */
export async function raiseASecretRunHere(
  doors: CreateVaultDoors,
  vault: Hex,
  secret: Hex
): Promise<{ readonly at: StartStanding; readonly said: string | null; readonly run: RunSecret }> {
  const readers = (await readersNow(doors, vault)).map((r) => r.seat);
  const earlier = await heldSecretsOf(doors, vault);
  const asRead = await standingNow(doors, vault, { secret, readers, earlier });
  const held = asRead.standing.secret?.held ?? ZERO_HEX;
  if (replacesNothing(held)) {
    throw refusedBeforeSending(
      new VaultStartOwed(
        vault,
        'the vault holds no secret yet, so none is replaced: its first secret is set by finishing setting it ' +
          'up. Nothing was sent.'
      )
    );
  }
  if (asRead.standing.secret?.set === true) {
    throw refusedBeforeSending(
      new VaultStartOwed(vault, 'the vault already holds this secret, so no run is raised for it. Nothing was sent.')
    );
  }
  const run: RunSecret = { secret, readers, previous: held.toLowerCase() as Hex, earlier };
  const at = await standingNow(doors, vault, run);
  if (at.run === undefined || at.standing.secret === undefined)
    throw new VaultStartOwed(vault, 'its new secret run could not be made.');
  thisSignersCopyOpens(doors, vault, run, at.run, readers);
  await everyReaderChecksOut(
    doors,
    vault,
    at.run.copies.map((c) => String(c.reader))
  );
  return { ...(await secretRunRaisedHere(doors, vault, run, at, NEW_SECRET_SUMMARY)), run };
}
