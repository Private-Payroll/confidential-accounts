/** A seat request filed for somebody new to the company, or for a signer whose earlier seat was taken off the chain. */
import type { Invite } from 'vaults-core/core/types.js';

import type { InvitationAt } from '../db/invitation-at.js';
import { CHAIN_UNREAD, type DirectoryNow, holdsASeatNow } from './seat-directory-route.js';
import type { Answer } from './seat-request-let-go.js';

const ALREADY_SEATED: Answer = {
  status: 409,
  body: {
    refused: 'already-on-this-account',
    error: 'that person already holds a seat on this company or waits for one, so no other seat was filed for them.'
  }
};

/**
 * Files the request through its invitation's `link`. A person the company lists as a member is refused only while the
 * chain holds a seat of theirs, read through `directory`: a signer removed, or changing role, is seated again.
 */
export const seatRequestFiled = async (
  link: Pick<InvitationAt, 'fileSeatRequest'>,
  directory: () => Promise<DirectoryNow>,
  pending: Parameters<InvitationAt['fileSeatRequest']>[0],
  read: Invite,
  after: Invite
): Promise<'filed' | 'not-found' | Answer> => {
  const filed = await link.fileSeatRequest(pending, read, after);
  if (filed !== 'already-on-this-account') return filed;
  let now: DirectoryNow;
  try {
    now = await directory();
  } catch (e) {
    return { status: 503, body: { error: CHAIN_UNREAD(e) } };
  }
  if (holdsASeatNow(now, pending.userId)) return ALREADY_SEATED;
  const again = await link.fileSeatRequest(pending, read, after, true);
  return again === 'already-on-this-account' ? ALREADY_SEATED : again;
};
