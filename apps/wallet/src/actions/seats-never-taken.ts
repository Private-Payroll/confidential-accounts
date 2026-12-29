/** Lets go of the seats the saved keys keep on a company for invitations nobody took and nobody can take any more. */
import { type Hex, HEX64 } from 'vaults-core/core/crypto.js';

import { seatAt } from '../keyring/seat-at.js';
import { madeAgain, neverTaken, pastItsOffer, type SeatsLookedFor } from '../keyring/seat-never-taken.js';
import { ActionStopped } from './action-run-shapes.js';
import { chainTimeOf } from './chain-time.js';
import type { CompanyReach } from './company-reach.js';
import type { ActKeyring, StepContext } from './definition.js';

type Company = Pick<CompanyReach, 'accountId' | 'label' | 'account' | 'builder' | 'chain'>;

const NONE: SeatsLookedFor = new Map();

/** The company's kept seats that were never taken. The chain is asked only for a seat that could go: a block's time
 * first, then who is seated and what each invitation seated, both read after that block. */
async function neverTakenOn(keyring: ActKeyring, held: StepContext['held'], c: Company): Promise<SeatsLookedFor> {
  const opened = keyring.open();
  if (opened.readOnly === true) return NONE;
  const keys = opened.read();
  const { MidnightCommitments } = await import('vaults-core/midnight/commitments.js');
  const kept = Object.entries(keys.pendingSeats ?? {}).flatMap(([key, p]) => {
    const { seat, joining } = p;
    const proposal = String(p.invited?.terms.proposal ?? '').toLowerCase();
    if (
      p.accountId !== c.accountId ||
      joining?.expiresAt === undefined ||
      joining.label !== c.label ||
      joining.account.toLowerCase() !== c.account.toLowerCase() ||
      seat === undefined ||
      ![proposal, p.scope.toLowerCase()].every((x) => HEX64.test(x))
    )
      return [];
    const made = seatAt(held.identity, c.label, seat, p.scope as Hex, MidnightCommitments);
    return madeAgain(keys, key, made) ? [{ key, proposal, made }] : [];
  });
  if (kept.length === 0) return NONE;
  const blockTime = await chainTimeOf(c)();
  const over = kept.filter((s) => pastItsOffer(keys, s.key, blockTime));
  if (over.length === 0) return NONE;
  const [holders, took] = await Promise.all([
    c.chain.holders(c.account, c.label),
    c.builder.invitedSeats({
      account: c.account,
      indexer: c.chain.indexer,
      proposals: over.map((s) => s.proposal)
    })
  ]);
  if (!('seats' in holders)) return NONE;
  return new Map(
    over
      .map(({ key, proposal, made }) => [key, { made, blockTime, seats: holders.seats, took: took[proposal] }] as const)
      .filter(([key, read]) => neverTaken(keys, key, read))
  );
}

/** Names, for the run to let go of, each seat kept on this company that was never taken; a seat whose reads fail stays, and the act goes on. */
export async function seatsNeverTakenLetGo(ctx: Pick<StepContext, 'keyring' | 'held'>, c: Company): Promise<void> {
  const { keyring } = ctx;
  if (keyring?.letSeatsGo === undefined) return;
  const found = await neverTakenOn(keyring, ctx.held, c).catch((e: unknown): SeatsLookedFor => {
    if (e instanceof ActionStopped) throw e;
    return NONE; /* the seat stays, and the next act on the company looks again */
  });
  if (found.size > 0) keyring.letSeatsGo(found);
}
