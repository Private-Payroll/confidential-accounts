// A waiting seat request let go, checked against the account as it is now, with its invitation, in one transaction.
import type { WaitingSignerWithdrawal } from 'vaults-core/core/invitation.js';
import type { Invite } from 'vaults-core/core/types.js';

import { type CompanyOps, partVersionsOf, versionOf } from '../db/postgres-store.js';
import type { DirectoryNow } from './seat-directory-route.js';

/** A route's answer: its status and body. */
export interface Answer {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

/** The answer when the request or its invitation changed between the read and the write. */
export const WITHDRAWAL_RACED: Answer = {
  status: 409,
  body: {
    refused: 'changed',
    error: 'that seat request changed while it was being withdrawn. Reload the page. Nobody was withdrawn.'
  }
};

/*
 * Lets a waiting seat request go, in the company's transaction: checked against the account as it is now, the request and its
 * invitation written on the versions read. A request whose leaf the chain shows seated is admitted, never let go, unless filed late.
 */
export const letGo = async (
  ops: CompanyOps,
  company: string,
  withdrawal: WaitingSignerWithdrawal,
  invite: Invite | null,
  now: DirectoryNow
): Promise<Answer> => {
  const rec = await ops.getAccount();
  const late = invite?.lateSeatRequests?.some((r) => r.id === withdrawal.signerId) === true;
  if (!late && (now.chain?.seats.seats ?? []).some((x) => x.toLowerCase() === withdrawal.leaf.toLowerCase())) {
    return {
      status: 409,
      body: {
        refused: 'seated-on-the-chain',
        error:
          'that person has already taken their seat on the network, so they cannot be withdrawn. Press Finish adding beside their name to add them. Nobody was withdrawn.'
      }
    };
  }
  if (rec === null || !rec.pendingSigners.some((p) => p.id === withdrawal.signerId)) {
    return {
      status: 409,
      body: {
        refused: 'not-waiting',
        error: 'that person is not waiting for a seat on this company. Reload the page. Nobody was withdrawn.'
      }
    };
  }
  if (invite === null || invite.accountId !== company || (invite.subjectId !== withdrawal.signerId && !late)) {
    return {
      status: 409,
      body: {
        refused: 'not-its-invitation',
        error:
          'the withdrawal names another invitation than the one that seat request answered. Nobody was withdrawn. Reload the page and try again.'
      }
    };
  }
  await ops.writePendingSigners(
    rec.pendingSigners.filter((p) => p.id !== withdrawal.signerId),
    partVersionsOf(rec).pendingSigners
  );
  /* A request filed late is let go alone: the invitation stays open to the person it was made for. */
  if (late) {
    await ops.putInvite(
      { ...invite, lateSeatRequests: invite.lateSeatRequests!.filter((r) => r.id !== withdrawal.signerId) },
      versionOf(invite)
    );
  } else if (!invite.revokedAt) {
    await ops.putInvite({ ...invite, revokedAt: new Date().toISOString() }, versionOf(invite));
  }
  return { status: 200, body: { withdrawn: withdrawal.signerId } };
};
