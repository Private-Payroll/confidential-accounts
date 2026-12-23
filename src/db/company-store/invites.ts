/** A company's invitations, and the token lookup an invitee reaches them by. */
import type { InvitationKind } from 'vaults-core/core/invitation.js';
import type { Invite } from 'vaults-core/core/types.js';
import { z } from 'zod';

import type { CompanyScope, CompanyWrite } from '../company-store.js';
import { bodyOf, claimFor, readAll, readHeld, readVersioned, writeVersioned } from './versioned.js';

const invite = bodyOf<Invite>(
  'invitation',
  z.object({ token: z.string(), accountId: z.string(), kind: z.string(), createdAt: z.string() })
);
const handover = bodyOf<Invite['handover']>('handover', z.object({ ephemeral: z.string() }).nullable());

const write = (s: CompanyWrite, i: Invite, builtOn: number): Promise<number> =>
  writeVersioned(
    s,
    { table: 'invites', keys: { token: i.token }, columns: { subject_id: i.subjectId ?? null }, born: true },
    i,
    builtOn
  );

/** One invitation by its kept token, or null. */
const getInvite = (s: CompanyScope, token: string): Promise<Invite | null> =>
  readVersioned(s, 'invites', { token }, invite);

/** The invitation its token names, or null when there is none or it carries no acceptance to check a link against. */
export const invitationIn = async (s: CompanyScope, token: string): Promise<Invite | null> => {
  const row = await getInvite(s, token);
  return row !== null && typeof row.acceptanceHash === 'string' ? row : null;
};

/**
 * Writes an invitation on the version read (0 for a new one); an overwrite keeps the handover already held.
 * @throws VersionMoved when the invitation moved; an Error when its token is another company's.
 */
export const putInvite = async (s: CompanyWrite, i: Invite, builtOn: number): Promise<number> => {
  const stored = builtOn === 0 ? null : await getInvite(s, i.token);
  const { handover: _given, ...rest } = i;
  const written = await write(s, stored === null ? i : { ...rest, handover: stored.handover ?? null }, builtOn);
  if (!(await claimFor(s, 'invitation_tokens', { token: i.token })))
    throw new Error("this invitation's token is another company's, so it was not written.");
  return written;
};

/** The company's invitations, in the order they were made. */
export const listInvites = (s: CompanyScope): Promise<Invite[]> => readAll(s, 'invites', ['born', 'token'], invite);

/**
 * Sets or clears the handover an invitation keeps, on the version of it read; false when the company keeps no such invitation.
 * @throws VersionMoved when the invitation moved.
 */
export const setHandover = async (
  s: CompanyWrite,
  token: string,
  given: Invite['handover'],
  builtOn: number
): Promise<boolean> => {
  const held = await readHeld(s.sql, 'invites', { company: s.company, token }, invite);
  if (held === null) return false;
  await write(s, { ...held.body, handover: given ?? null }, builtOn);
  return true;
};

/** For each person asked, the handover waiting on the company's newest invitation of a kind made for them, or null. */
export const handoversFor = async (
  s: CompanyScope,
  subjectIds: readonly string[],
  kind: InvitationKind
): Promise<Invite['handover'][]> => {
  const waiting = new Map(
    z
      .array(z.object({ subject_id: z.string(), handover }))
      .parse(
        await s.sql`
        SELECT DISTINCT ON (subject_id) subject_id, body -> 'handover' AS handover FROM invites
        WHERE company = ${s.company} AND subject_id = ANY(${subjectIds}) AND body ->> 'kind' = ${kind}
          AND jsonb_typeof(body -> 'handover') = 'object'
        ORDER BY subject_id, body ->> 'createdAt' DESC`
      )
      .map((r) => [r.subject_id, r.handover] as const)
  );
  return subjectIds.map((id) => waiting.get(id) ?? null);
};
