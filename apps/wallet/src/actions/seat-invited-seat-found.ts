/** Which of this wallet's seats an invitation takes on a company, and what the company already names. */
import type { PendingSeat, SavedAccountKeys } from '../../../../packages/web-shared/src/keyring-blob.js';
import type { Answered } from '../../../../packages/web-shared/src/records-source.js';
import { type Hex, signingPublicKeyOf } from '../../../../src/core/crypto.js';
import type { Inviter, SignerOffer } from '../../../../src/core/invitation.js';
import type { SeatOpening } from '../../../../src/core/seat-opening.js';
import type { RightsRecord } from '../../../../src/core/seat-rights.js';
import { storedSignerLeaf } from '../../../../src/core/signer-leaf.js';
import type { StepContext } from './definition.js';
import { ActionStopped } from './run.js';
import { fieldOf, refuse } from './seat-invited-reach.js';

/** The most seats one wallet looks through for one company before it gives up finding a free one. */
export const MOST_SEATS = 64;

/** A signer's offer made by address, which is the only kind this action takes. */
export type ByAddressOffer = SignerOffer & { readonly byAddress: NonNullable<SignerOffer['byAddress']> };

/** Whether a signer's offer was made by address. */
export const isByAddress = (offer: SignerOffer): offer is ByAddressOffer => offer.byAddress !== undefined;

/** The offer as this wallet opened it, from the service with the link's token or from the seat it kept, and the invitation's id and acceptance. */
export interface Opened {
  readonly offer: ByAddressOffer;
  readonly inbox: Hex;
  readonly inviter: Inviter | undefined;
  readonly label: string;
  readonly account: string;
  readonly invitation: Hex;
  readonly acceptance: Hex;
}

/** The seat this wallet takes for the company: which of its seats it is, its keys, its opening and its leaf. */
export interface Seat {
  readonly n: number;
  readonly signingSecret: Hex;
  readonly wrappingSecret: Hex;
  readonly blinding: Hex;
  readonly scope: Hex;
  /** The rights record `scope` commits to, from the invitation's role and vaults; absent for an admin on every vault. */
  readonly rights?: RightsRecord;
  readonly opening: SeatOpening;
  readonly leaf: Hex;
}

/** A kept seat's leaf, made again from what was kept. */
export const leafOfKept = (p: PendingSeat, C: Parameters<typeof storedSignerLeaf>[1]): string =>
  storedSignerLeaf({ signingSecret: p.signingSecret, blinding: p.blinding, scope: p.scope }, C).toLowerCase();

/**
 * The leaf of the seat these saved keys hold on the company when the chain no longer seats it, or null: a seat the chain
 * still holds, or one saved with no scope whose leaf cannot be worked out, is still this wallet's seat there.
 */
export const leafTheChainLeft = (
  held: SavedAccountKeys | undefined,
  onChain: ReadonlySet<string>,
  C: Parameters<typeof storedSignerLeaf>[1]
): string | null => {
  if (held === undefined || typeof held.scope !== 'string') return null;
  const leaf = storedSignerLeaf(
    { signingSecret: held.signingSecret, blinding: held.blinding, scope: held.scope as Hex },
    C
  ).toLowerCase();
  return onChain.has(leaf) ? null : leaf;
};

/**
 * The company's directory as served, for a seat the chain already removed; refused, never read as empty, when it cannot
 * be read. It can only make this wallet set aside saved keys that sign for nothing on the chain, or refuse.
 */
export const directoryServed = async (ctx: StepContext, company: string): Promise<readonly unknown[]> => {
  try {
    return await ctx.invitations.filings(company);
  } catch (e) {
    if (e instanceof ActionStopped) throw e;
    return refuse('directory-not-read');
  }
};

/** The words for an invitation the service says is closed, by the reason it gives: none of them is cured by trying again. */
const CLOSED_INVITATION: Readonly<Record<string, string>> = {
  withdrawn: 'withdrawn',
  expired: 'expired',
  used: 'used'
};

/** A seat number tried for this company: the secret it signs with and the leaf it makes at the invitation's rights and at all vaults. */
export interface Tried {
  readonly signingSecret: Hex;
  readonly leaf: Hex;
  readonly leafAtAll: Hex;
}

/** Which of the tried leaves and signing keys the company's directory already names; any answer but a list refuses. */
export const namedByTheCompany = async (
  ctx: StepContext,
  o: Opened,
  tried: readonly Tried[]
): Promise<ReadonlySet<string>> => {
  const leaves = [...new Set(tried.flatMap((d) => [d.leaf, d.leafAtAll]))];
  const keys = tried.map((d) => signingPublicKeyOf(d.signingSecret).toLowerCase());
  let answer: Answered;
  try {
    answer = await ctx.invitations.seatsNamed(o.invitation, { acceptance: o.acceptance, leaves, keys });
  } catch {
    return refuse('no-slots');
  }
  const leavesNamed = fieldOf(answer.body, 'leaves');
  const keysNamed = fieldOf(answer.body, 'keys');
  const closed = answer.status === 410 ? CLOSED_INVITATION[String(fieldOf(answer.body, 'refused'))] : undefined;
  if (closed !== undefined) return refuse(closed);
  if (answer.status !== 200 || !Array.isArray(leavesNamed) || !Array.isArray(keysNamed)) return refuse('no-slots');
  return new Set([...leavesNamed, ...keysNamed].map((x) => String(x).toLowerCase()));
};
