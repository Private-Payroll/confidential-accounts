/** A vault start's proposal record: whether its raise may still land, withdrawn when it cannot, written down afresh,
 * and each step sent. */
import { sealingWith } from '../../../src/core/company-key.js';
import { type Hex, signingPublicKeyOf } from '../../../src/core/crypto.js';
import { DEVICE_RAISE_VERSION } from '../../../src/core/device-raise.js';
import { newProposalId, raiseByOf, signProposalFiling } from '../../../src/core/proposal-filing.js';
import type { SealedProposal } from '../../../src/core/types.js';
import { messageOf } from '../../../src/core/what-was-thrown.js';
import { proposalEntry } from '../../../src/midnight/record-manifest.js';
import { handedOver, refusedBeforeSending } from './hand-over.js';
import type { CreateVaultDoors, VaultStartProposals } from './vault-doors.js';
import type { StartRound } from './vault-start-steps.js';
import { sentNothing, VaultStartOwed } from './vault-start-stops.js';

/** Sends one step; a refusal or an answer lost on the way is the start not finished, naming why. */
export async function sent(vault: Hex, what: string, send: () => Promise<unknown>): Promise<void> {
  try {
    await send();
  } catch (e) {
    const why = messageOf(e);
    throw new VaultStartOwed(
      vault,
      sentNothing(e)
        ? `${what} was not sent (${why}).`
        : `${what} may have been sent and the answer was lost (${why}). Wait a minute before creating it again.`
    );
  }
}

/**
 * Whether a raise written down before may still land by its record's deadline: by this device's clock first, then by
 * the chain's time, then where the chain stands, so no record is taken for dead while the chain may still take it.
 * @throws VaultStartOwed, with nothing sent, when that cannot be told yet or the chain now holds the raise
 */
export async function raiseMayStillLand(
  doors: CreateVaultDoors,
  vault: Hex,
  rec: SealedProposal,
  { called, raised: kind }: Pick<StartRound, 'called' | 'raised'>,
  heldNow: () => Promise<boolean>
): Promise<boolean> {
  const byMs = Number(raiseByOf(rec.createdAt, kind)) * 1000;
  if ((doors.clock?.() ?? Date.now()) < byMs) return true;
  const raised = `the raise of the vault's ${called} written down as ${rec.id} could reach the chain only before ${new Date(byMs).toISOString()}`;
  if (doors.chainTime === undefined) {
    throw new VaultStartOwed(
      vault,
      `${raised}, and this page cannot read the chain's time to tell whether that has passed. Nothing was ` +
        'sent. Reload the page to get the current version, and press again.'
    );
  }
  const chainNow = await doors.chainTime().then(
    (t) => (Number.isFinite(t) ? t : null),
    () => {
      /* a time not read is said below; nothing is sent */ return null;
    }
  );
  if (chainNow === null) {
    throw new VaultStartOwed(
      vault,
      `${raised}, and the chain's time could not be read just now to tell whether that has passed. Nothing ` +
        'was sent. Press again in a minute.'
    );
  }
  if (chainNow < byMs) {
    throw refusedBeforeSending(
      new VaultStartOwed(
        vault,
        `the raise of the vault's ${called} written down as ${rec.id} may still reach the chain until ` +
          `${new Date(byMs).toISOString()}: the newest block the wallet's indexer shows is before that time, though this device's clock ` +
          "is past it, as when the indexer is behind or this device's clock is ahead. Nothing was sent. Press again after that time."
      )
    );
  }
  let held: boolean;
  try {
    held = await heldNow();
  } catch (e) {
    if (e instanceof VaultStartOwed) throw e;
    throw refusedBeforeSending(
      new VaultStartOwed(
        vault,
        `${raised}, and where the chain stands could not be read again after its time (${String(messageOf(e)).replace(
          /\.$/u,
          ''
        )}). Nothing was sent. Press again in a minute.`
      )
    );
  }
  if (held) {
    throw refusedBeforeSending(
      new VaultStartOwed(
        vault,
        `the chain now shows the vault's ${called} written down as ${rec.id} raised, so it is neither withdrawn ` +
          'nor raised again. Nothing was sent. Press again to carry on with it.'
      )
    );
  }
  return false;
}

/** This seat's own record whose raise can no longer land, withdrawn before another is raised in its place; another
 * signer's record, or one not withdrawn, stops the press with nothing sent. */
export async function withdrawnForGood(
  doors: CreateVaultDoors,
  vault: Hex,
  rec: SealedProposal,
  { called, raised }: Pick<StartRound, 'called' | 'raised'>
): Promise<void> {
  const p = doors.proposals;
  const own = signingPublicKeyOf(p.signingSecret).toLowerCase();
  const dead =
    `the raise of the vault's ${called} written down as ${rec.id} can no longer reach the chain: the chain's time has reached ` +
    `${new Date(Number(raiseByOf(rec.createdAt, raised)) * 1000).toISOString()}, and it lands only in a block before that time`;
  if (rec.filedBy?.publicKey.toLowerCase() !== own) {
    throw refusedBeforeSending(
      new VaultStartOwed(
        vault,
        `${dead}. Another signer wrote it down, so this device neither withdraws it nor raises another beside ` +
          "it. Nothing was sent. Once that signer withdraws it from the company's proposals, pressing again raises it afresh."
      )
    );
  }
  if (p.service.cancel === undefined) {
    throw refusedBeforeSending(
      new VaultStartOwed(
        vault,
        `${dead}, and this page cannot withdraw it, so no other is raised beside it. Nothing was sent. Reload ` +
          'the page to get the current version, and press again.'
      )
    );
  }
  let after: Awaited<ReturnType<NonNullable<VaultStartProposals['service']['cancel']>>>;
  try {
    after = await p.service.cancel(rec.id, { filer: own });
  } catch (e) {
    throw refusedBeforeSending(
      new VaultStartOwed(
        vault,
        `${dead}, and the company's proposals did not withdraw it (${messageOf(e).replace(
          /\.$/u,
          ''
        )}), so no other is raised beside it. Nothing was sent. Press again in a minute.`
      )
    );
  }
  if (after.status !== 'cancelled') {
    throw refusedBeforeSending(
      new VaultStartOwed(
        vault,
        `${dead}, and the company's proposals did not mark it withdrawn, so no other is raised beside it. ` +
          'Nothing was sent. Press again in a minute.'
      )
    );
  }
}

/** A record of the proposal written down afresh by this seat, before or with its raise (`tx`); without a raise, one
 * that cannot be sealed or kept now is a sentence for the press (`notWrittenDown`). */
export async function writtenDownAfresh(
  doors: CreateVaultDoors,
  vault: Hex,
  round: StartRound,
  at: { readonly writtenAt: string; readonly tx: string | undefined; readonly notWrittenDown: (why: string) => string }
): Promise<ReturnType<typeof proposalEntry> | string> {
  const p = doors.proposals;
  const chainId = round.chainId.toLowerCase();
  const { writtenAt, tx, notWrittenDown } = at;
  const filed = (): {
    readonly filing: ReturnType<typeof signProposalFiling>;
    readonly body: Parameters<VaultStartProposals['service']['file']>[1];
  } => {
    const sealing = sealingWith(p.companyKeys, 0);
    const filing = signProposalFiling(
      p.accountId,
      {
        id: newProposalId(),
        digest: round.digest.toLowerCase() as Hex,
        chainId: chainId as Hex,
        keyEpoch: sealing.epoch,
        createdAt: writtenAt,
        sealed: round.seal(sealing.key)
      },
      p.signingSecret
    );
    return {
      filing,
      body: {
        proposal: filing,
        salt: round.salt.toLowerCase(),
        ...(round.named === undefined ? {} : { vault: round.named.toLowerCase() }),
        ...(tx === undefined ? {} : { tx, version: DEVICE_RAISE_VERSION })
      }
    };
  };
  let made: ReturnType<typeof filed>;
  if (tx === undefined) {
    /* The chain holds it already: a record that cannot be sealed or kept now is written down on the next press. */
    try {
      made = filed();
      await p.service.file(p.accountId, made.body);
    } catch (e) {
      return notWrittenDown(`${messageOf(e)}`.replace(/\.$/u, ''));
    }
  } else {
    try {
      made = filed();
    } catch (e) {
      throw refusedBeforeSending(
        new VaultStartOwed(
          vault,
          `${round.what} could not be sealed on this device (${messageOf(e)}). Nothing was sent.`
        )
      );
    }
    const raised = tx;
    const recordOnly = {
      proposal: made.body.proposal,
      salt: made.body.salt,
      ...(made.body.vault === undefined ? {} : { vault: made.body.vault })
    };
    await sent(vault, round.what, () =>
      handedOver(doors.handOver, {
        tx: raised,
        call: { kind: 'account-call', contract: doors.account, circuit: 'propose' },
        viaService: () => p.service.file(p.accountId, made.body),
        before: () => p.service.file(p.accountId, recordOnly),
        after: async () => undefined
      })
    );
  }
  return proposalEntry(p.accountId, made.filing);
}
