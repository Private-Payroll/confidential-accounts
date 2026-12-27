/** How this device replays a company's directory for one read: every entry judged as a member, and replays kept and gone on from. */
import { keyCheckOf, keyOf } from 'vaults-core/core/company-key.js';
import { canonical, type Hex, HEX64 } from 'vaults-core/core/crypto.js';
import {
  approvedInvitationOf,
  approvedInvitationRefusal,
  proposalsTheirSaltsMake,
  seatInvitationRefusal,
  type SignedSeatInvitation
} from 'vaults-core/core/invitation.js';
import type { LeafOf, SeatOpening } from 'vaults-core/core/seat-opening.js';
import { type DirectoryReplayed, directoryReplayed } from 'vaults-core/midnight/directory-replayed.js';
import { directoryEntry } from 'vaults-core/midnight/record-manifest.js';
import { digestOfBody } from 'vaults-core/midnight/sealed-record-wire.js';
import {
  type AccountHeld,
  asAMember,
  type Directory,
  type DirectoryFiling,
  type EntryJudge,
  proofsOpenedWith,
  type RetiredOnChain
} from 'vaults-core/midnight/seat-directory.js';
import { seatsWithAnotherRecordsKey } from 'vaults-core/midnight/seat-records-keys.js';

import { directoryReplaysInMemory, type KeptReplay } from './directory-replays-kept.js';
import { keysByPurpose } from './keys-by-purpose.js';
import { isPurposeWraps, purposeKeysAt } from './purpose-wraps.js';
import { seatsTakenAsked } from './seat-not-read-on-the-chain.js';
import type { DirectoryBelieved, DirectoryHereDeps, HeldAsAnchored } from './vault-page-doors.js';

/** The parts of an opening its leaf is made from, as one key. */
const leafKeyOf = (o: Pick<SeatOpening, 'publicKey' | 'blinding' | 'scope'>): string =>
  `${String(o.publicKey).toLowerCase()}:${String(o.blinding).toLowerCase()}:${String(o.scope).toLowerCase()}`;

/** Why no seat of a directory is believed when the chain could not be read for the seats its signer invitations' proposals took. */
/**
 * What the account recorded for each seat a retirement in `filings` names, and each seat claimed there that is not in
 * `seated`, read once for this read: the answer by seat, and by filing the entry a replay kept is matched by.
 */
const retirementsOnChain = async (
  deps: Pick<DirectoryHereDeps, 'retiredOnChain'>,
  filings: readonly DirectoryFiling[],
  seated: readonly string[]
): Promise<{ retiredOnChain: RetiredOnChain; entryAt: (index: number) => string | null | undefined }> => {
  /* A seat out of its shape is asked of nobody: its retirement is refused by its shape alone. */
  const seatAt = filings.map((f) =>
    f?.change?.kind === 'retire' && typeof f.change.seat === 'string' ? f.change.seat.toLowerCase() : undefined
  );
  const seatedNow = new Set(seated.map((s) => s.toLowerCase()));
  const offChain = filings.map((f) =>
    f?.change?.kind === 'claim' && typeof f.change.entry?.statement?.seat === 'string'
      ? f.change.entry.statement.seat.toLowerCase()
      : undefined
  );
  const seats = [
    ...new Set(
      [...seatAt, ...offChain.filter((s) => s !== undefined && !seatedNow.has(s))].filter(
        (s): s is string => s !== undefined && HEX64.test(s)
      )
    )
  ];
  const read = seats.length === 0 ? new Map<string, string | null>() : await deps.retiredOnChain(seats);
  if (seats.some((s) => !read.has(s))) {
    throw new Error(
      "this device could not read what the company's account recorded for each retirement in its directory, so no seat in it " +
        'is believed. Reload the page'
    );
  }
  const entryOf = (seat: string): string | null => read.get(seat.toLowerCase())?.toLowerCase() ?? null;
  return {
    retiredOnChain: entryOf,
    entryAt: (i) => {
      const seat = seatAt[i];
      return seat === undefined ? undefined : entryOf(seat);
    }
  };
};

/**
 * Whether `held` lacks a key of the company: its first, or that of a change of it the directory believes. Those changes are
 * signed by seats this device believes, so a service cannot make one up. A key a later change replaced is held by nobody who stays.
 */
const lacksAKeyOf =
  (held: DirectoryHereDeps['viewingKey']) =>
  (dir: Directory): boolean => {
    const changes = dir.rotations ?? [];
    const replaced = (epoch: number) =>
      changes.some((later) => later.replaces !== undefined && later.replaces < epoch && epoch < later.epoch);
    return [null, ...changes.filter((change) => !replaced(change.epoch))].some((change) => {
      const epoch = change?.epoch ?? 0;
      try {
        if (isPurposeWraps(held)) return purposeKeysAt(held, epoch).keyFor('roster', dir.company) === null;
        const key = keyOf(held, epoch);
        return change !== null && keyCheckOf(dir.company, epoch, key) !== change.keyCheck;
      } catch {
        // No key at that epoch opens here, which is what is asked.
        return true;
      }
    });
  };

const SEATS_NOT_READ =
  'this page could not check the network for the seat each signer invitation took, so it shows no signers from that list. Nothing was changed. Reload the page';

/**
 * How this device judges every entry as a member: each opening's leaf and each invitation's seat are asked once for the
 * whole read, so the replay stays synchronous and an opening it did not ask about proves nothing.
 * @throws SeatNotReadOnTheChain when the chain's history of the seats those invitations took cannot be read.
 */
export const memberHere = async (
  deps: Pick<
    DirectoryHereDeps,
    'leaves' | 'retiredOnChain' | 'accountId' | 'viewingKey' | 'invitedSeats' | 'proposalIdentity'
  >,
  filings: readonly DirectoryFiling[],
  /** The seat the account's deploy seated, as the person's own wallet read it: the one entry believed without an invitation. */
  founding: string | null,
  /** The seats the account holds now, as the person's own wallet read them. */
  seatedNow: readonly string[]
): Promise<{
  judge: EntryJudge;
  leafOf: LeafOf;
  leafAt: (index: number) => string | null | undefined;
  entryAt: (index: number) => string | null | undefined;
  retiredOnChain: RetiredOnChain;
}> => {
  const proofOf = proofsOpenedWith(deps.accountId, keysByPurpose(deps.viewingKey).everyEpoch());
  const openings = new Map<string, SeatOpening>();
  const openedAt: (string | undefined)[] = [];
  const raised: SignedSeatInvitation[] = [];
  for (const f of filings) {
    const invited = f?.change?.kind === 'claim' ? proofOf(f.change.entry)?.invited : undefined;
    const approved =
      invited === undefined || seatInvitationRefusal(invited) !== null ? undefined : approvedInvitationOf(invited);
    if (approved !== undefined && approvedInvitationRefusal(approved, null) === null) raised.push(approved);
    const o = f?.change?.kind === 'claim' ? proofOf(f.change.entry)?.opening : undefined;
    openedAt.push(o === undefined ? undefined : leafKeyOf(o));
    if (o !== undefined) openings.set(leafKeyOf(o), o);
  }
  const proposals = new Set(raised.map((i) => i.terms.proposal!.toLowerCase()));
  const asked = [...openings.values()];
  const leaves = asked.length === 0 ? [] : await deps.leaves(asked);
  if (!Array.isArray(leaves) || leaves.length !== asked.length) {
    throw new Error(
      "this device could not work out the leaves of its company's seats, so no seat in its directory is believed. Reload the page"
    );
  }
  const made = new Map(
    asked.map((o, i) => [leafKeyOf(o), typeof leaves[i] === 'string' ? leaves[i]!.toLowerCase() : null])
  );
  const leafOf: LeafOf = (o) => made.get(leafKeyOf(o)) ?? null;
  const leafAt = (i: number) => (openedAt[i] === undefined ? undefined : (made.get(openedAt[i]!) ?? null));
  /* A history that cannot be read stops the read, so an invited seat is never left out for a read not made. */
  const seated = proposals.size === 0 ? {} : await seatsTakenAsked(deps.invitedSeats, [...proposals], SEATS_NOT_READ);
  const invitedLeafOf = (proposal: string): string | null => {
    const leaf = Object.hasOwn(seated, proposal) ? seated[proposal] : null;
    return typeof leaf === 'string' ? leaf.toLowerCase() : null;
  };
  const proposalMadeBy = await proposalsTheirSaltsMake(raised, deps.proposalIdentity);
  const { retiredOnChain, entryAt } = await retirementsOnChain(deps, filings, seatedNow);
  return {
    judge: asAMember(
      proofOf,
      leafOf,
      founding,
      retiredOnChain,
      invitedLeafOf,
      proposalMadeBy,
      lacksAKeyOf(deps.viewingKey)
    ),
    leafOf,
    leafAt,
    entryAt,
    retiredOnChain
  };
};

/** The replays of each company's directory this page keeps, for a read given no `kept` of its own. */
const replaysKeptHere = directoryReplaysInMemory();

type HoldersHere = Awaited<ReturnType<DirectoryHereDeps['holders']>>;
type MemberHere = Awaited<ReturnType<typeof memberHere>>;

/**
 * The replays of `filings` this read makes, each gone on from the longest replay `kept` of the same filings judged the
 * same way.
 */
export function replaysOf(
  deps: DirectoryHereDeps,
  filings: readonly DirectoryFiling[],
  holders: HoldersHere,
  founding: string | null,
  member: MemberHere
) {
  const { judge, leafAt, entryAt } = member;
  /* Who holds the account now, and the approvals a change of who is seated needs on it, as the person's own wallet read them. */
  const now: AccountHeld = { approvals: holders.approvals, seats: holders.seats, seatBar: holders.seatBar };
  const kept = deps.kept ?? replaysKeptHere;
  const judged = digestOfBody(
    canonical({
      company: deps.accountId,
      label: deps.label,
      account: holders.account,
      founding,
      keys: keysByPurpose(deps.viewingKey)
        .everyEpoch()
        .map((k) => k.keyFor('roster', deps.accountId))
    })
  );
  const digests: Hex[] = [];
  const digestAt = (i: number): Hex => (digests[i] ??= directoryEntry(filings[i]!).digest as Hex);
  /* What a version is judged by: its filing, who held the account as it was judged (or the chain now), and its entry's leaf. */
  const markAt = (i: number, asAnchored: HeldAsAnchored | undefined): string => {
    const h = asAnchored?.(i + 1);
    return canonical([
      digestAt(i),
      h === null ? 'unknown' : h === undefined ? { now } : { held: h },
      leafAt(i) ?? null,
      entryAt(i) ?? null
    ]);
  };
  /*
   * The first `n` filings replayed against `asAnchored`, gone on from the longest replay kept of them; `keep` keeps it as
   * it stood after `keepAt`, called only once the directory served is found whole.
   */
  const replayOf = (
    n: number,
    asAnchored: HeldAsAnchored | undefined,
    keepAt?: number
  ): { replayed: DirectoryReplayed; keep: () => void } => {
    const marks = filings.slice(0, n).map((_, i) => markAt(i, asAnchored));
    const from: KeptReplay | null = kept.longest(deps.accountId, judged, marks);
    const replayed = directoryReplayed(
      deps.accountId,
      filings.slice(0, n),
      deps.label,
      holders.account,
      judge,
      now,
      asAnchored,
      {
        ...(from === null ? {} : { from: from.state }),
        ...(keepAt === undefined || keepAt < 1 ? {} : { keepAt })
      }
    );
    const state = replayed.kept;
    return {
      replayed,
      keep: () => {
        if (state !== undefined && state.upTo > (from?.state.upTo ?? 0))
          kept.keep(deps.accountId, { judged, marks: marks.slice(0, state.upTo), state });
      }
    };
  };
  return { now, digestAt, markAt, replayOf };
}

/** The directory `dir` as believed, with what it was at each version (`at`), each replay made once in this read. */
export function believedIn(
  deps: DirectoryHereDeps,
  filings: readonly DirectoryFiling[],
  holders: HoldersHere,
  attested: Awaited<ReturnType<DirectoryHereDeps['attested']>>,
  member: Pick<MemberHere, 'leafOf' | 'retiredOnChain'>,
  replays: ReturnType<typeof replaysOf>
): (dir: Directory, asAnchored?: HeldAsAnchored) => DirectoryBelieved {
  const { digestAt, markAt, replayOf } = replays;
  /* `at`'s answers in this read, by version and what each version was judged by. */
  const atThisRead = new Map<string, Directory>();
  return (dir, asAnchored) => {
    const at = (version: number, held: HeldAsAnchored | undefined = asAnchored) => {
      if (version < 0 || version > filings.length) return null;
      const asked = canonical([version, filings.slice(0, version).map((_, i) => markAt(i, held))]);
      let then = atThisRead.get(asked);
      if (then === undefined) {
        then = replayOf(version, held).replayed.dir;
        atThisRead.set(asked, then);
      }
      return { dir: then, digests: filings.slice(0, version).map((_, i) => digestAt(i)) };
    };
    return {
      dir,
      holders,
      leafOf: member.leafOf,
      retiredOnChain: member.retiredOnChain,
      another: seatsWithAnotherRecordsKey(dir, deps.label, holders.account, attested),
      at
    };
  };
}
