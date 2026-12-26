/** Every call a person's own wallet sends the test company's chain, taken as the chain takes it. */
import type { Unproven } from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import { z } from 'zod';

import { anchorCallOf } from '../testing/an-anchor-call-as-a-test-chain-reads-it.js';
import { acmeChain, chains, CO } from './a-company-of-two-seats.test-support.js';
import {
  atTheThreshold,
  events,
  governedCallOrRecoveryTaken,
  theInviteeTakesTheSeatHere,
  txRead,
  VAULT_CALL,
  vaultCallTaken,
  vaultDeployTaken
} from './a-company-whose-signers-change-on-the-chain.test-support.js';

/** A vault's deploy or a step of its start as a person's own wallet reads what was built for it; null for any other call. */
export const vaultStepRead = (raw: string): Unproven | null => {
  const bytes = Buffer.from(raw, 'base64');
  const sent: unknown = JSON.parse(bytes.toString('utf8'));
  return typeof sent === 'object' && sent !== null && ('vaultCall' in sent || 'transaction' in sent)
    ? txRead(bytes)
    : null;
};

/** A seat an invitee's wallet takes with its own proof, as a test's worker builds the call. */
const SEAT_TAKEN = z.looseObject({
  circuit: z.literal('seatInvited'),
  proposal: z.string(),
  leaf: z.string(),
  threshold: z.string(),
  coinPublicKey: z.string(),
  addressSalt: z.string()
});

/** The seat taken as the account takes it, and the threshold the invitation sets written, the seat bar never below it. */
const seatTakenAsProved = (sent: unknown): void => {
  const p = SEAT_TAKEN.parse(sent);
  theInviteeTakesTheSeatHere(p.proposal, p, p.leaf);
  if (p.threshold === '0') return;
  chains.set(CO, atTheThreshold(chains.get(CO)!, Number(p.threshold)));
};

/** A call a wallet sends: a vault's deploy, a step of a vault's start, an anchor, an invited seat, a governed call or a recovery; no proof is checked. */
export const takenFromTheOwnWallet = async (tx: string): Promise<void> => {
  const sent: unknown = JSON.parse(Buffer.from(tx, 'base64').toString('utf8'));
  if (typeof sent === 'object' && sent !== null && 'vaultCall' in sent) {
    vaultCallTaken(VAULT_CALL.parse(sent));
    return;
  }
  if (typeof sent === 'object' && sent !== null && 'transaction' in sent) {
    vaultDeployTaken(tx);
    return;
  }
  const circuit = typeof sent === 'object' && sent !== null && 'circuit' in sent ? sent.circuit : undefined;
  if (circuit === 'anchor') {
    const { previous, batch, held, tag } = anchorCallOf(tx);
    acmeChain.move(previous, batch, held, tag);
    events.push('anchored');
    return;
  }
  if (circuit === 'seatInvited') {
    seatTakenAsProved(sent);
    return;
  }
  await governedCallOrRecoveryTaken(tx);
};
