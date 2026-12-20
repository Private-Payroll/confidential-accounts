/** How one filing of a company's seat directory is judged and applied, on a device or at the service. */
import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
import { directoryEntrySignedBy, recordsKeySignedBy } from 'midnight-identity/profile/records-key';

import { type Hex, verify } from '../core/crypto.js';
import {
  approvedInvitationOf,
  approvedInvitationRefusal,
  seatInvitationMessage,
  seatInvitationRefusal
} from '../core/invitation.js';
import { isReaderRole, isRole, mayInvite } from '../core/roles.js';
import { type SeatProof, walletKeyProvedBy } from '../core/seat-opening.js';
import {
  countedRightsOf,
  invitedSeatRightsOf,
  NO_VAULT_COUNTED,
  seatScopeRefusal,
  vaultsOfferedRefusal
} from '../core/seat-rights.js';
import type { SeatRights } from '../core/vault-approvers.js';
import { exactly, HEX64, HEX128, rotateShaped } from './directory-change-shape.js';
import { NO_RETIREMENT, recordedIs, retirementTermsOf } from './retirement-digest.js';
import {
  type AccountHeld,
  type ChainHolders,
  type CommitteeKey,
  type Directory,
  directoryChangeMessage,
  type DirectoryEntry,
  type DirectoryFiling,
  type DirectoryRefusalCode,
  DirectoryRefused,
  type DirectoryRotation,
  entryFilingRefusal,
  type EntryJudge,
  type RetireChange,
  type RotateChange,
  seatsGivenTheKey
} from './seat-directory.js';
import { signerSeatOf } from './seat-held-now.js';
import { signaturesRefusal as signaturesOver } from './seat-quorum.js';

/**
 * Why a member's device does not believe the invitation an entry carries, or null: it must name the proposal the
 * approvers approved and the seat that proposal took, signed by a seat held here that may invite and offer those vaults.
 */
const invitationRefusalOf = (
  dir: Directory,
  entry: DirectoryEntry,
  proof: SeatProof,
  judge: Extract<EntryJudge, { by: 'a-member' }>
): DirectoryRefusalCode | null => {
  /* A seat is entered only at a known role, the founding seat's too, or what it may file would be unknown. */
  if (proof.invited != null && !isRole(proof.invited.terms?.role)) return 'role-not-known';
  const founding = judge.founding;
  if (founding !== null && entry.statement.seat.toLowerCase() === founding) return null;
  const invited = proof.invited;
  /* An invitation its seat signed for a reader role is refused for that, since a reader is never seated on the chain. */
  if (
    invited !== undefined &&
    isReaderRole(invited.terms?.role) &&
    verify(seatInvitationMessage(invited.terms), invited.signature, invited.signedBy)
  )
    return 'reader-not-seated';
  if (invited === undefined || seatInvitationRefusal(invited) !== null || invited.terms.company !== dir.company)
    return 'not-invited';
  const seat = entry.statement.seat.toLowerCase();
  const approved = approvedInvitationOf(invited);
  if (approved !== invited && seatInvitationRefusal(approved) !== null) return 'not-the-invitation-it-replaces';
  const t = approved.terms;
  const took = t.proposal === undefined ? null : (judge.invitedLeafOf?.(t.proposal.toLowerCase()) ?? null);
  const why = approvedInvitationRefusal(
    approved,
    { chainId: judge.proposalMadeBy?.(approved) ?? null },
    { leaf: seat, took }
  );
  if (why !== null) return why === 'another-leaf' ? 'invited-another-leaf' : 'not-the-approved-invitation';
  if (t.leaf !== undefined && invited.terms.person !== entry.person) return 'invited-someone-else';
  /* The seat's leaf commits to exactly the rights its role gives on the vaults its invitation names, and no more. */
  if (seatScopeRefusal(invited.terms.role, invited.terms.vaults, proof.opening.scope) !== null)
    return 'rights-not-the-roles';
  const inviter = dir.seats.find((x) => x.signingKey.toLowerCase() === invited.signedBy.toLowerCase());
  if (inviter === undefined || inviter.retired !== null) return 'inviter-not-seated';
  if (!mayInvite(inviter)) return 'inviter-may-not-invite';
  if (vaultsOfferedRefusal(inviter.rights ?? NO_VAULT_COUNTED, invited.terms.vaults) !== null)
    return 'vaults-beyond-the-inviter';
  /* A re-issue is believed only as signed by a seat held here, retired or not, whose role may invite. */
  if (approved === invited) return null;
  const first = dir.seats.find((x) => x.signingKey.toLowerCase() === approved.signedBy.toLowerCase());
  return first !== undefined && mayInvite(first) ? null : 'not-the-invitation-it-replaces';
};

/** What a believed seat may approve: its invitation's role's rights on the vaults it names, or the founding seat's scope. */
const rightsBelievedOf = (proof: SeatProof): SeatRights =>
  proof.invited === undefined
    ? countedRightsOf(proof.opening.scope, null)
    : invitedSeatRightsOf(proof.invited.terms, proof.opening.scope);

const sameKey = (a: CommitteeKey, b: CommitteeKey): boolean =>
  a.tag === b.tag && a.value.toLowerCase() === b.value.toLowerCase();

/**
 * The proof an entry carries on a member's device, or why it is not believed: it opens, its wallet signed the statement,
 * and its opening proves that wallet key for the seat.
 */
const proofRefusalOf = (
  label: CompanyLabel,
  account: AccountAddress,
  entry: DirectoryEntry,
  judge: Extract<EntryJudge, { by: 'a-member' }>
): { readonly proof: SeatProof } | DirectoryRefusalCode => {
  const proof = judge.proofOf(entry);
  if (proof === null) return 'entry-not-opened';
  if (!directoryEntrySignedBy(label, account, proof.committeeKey, { ...entry.statement, signature: proof.signature }))
    return 'entry-not-signed';
  const proved = walletKeyProvedBy(proof.opening, entry.statement.seat, judge.leafOf);
  if (proved === null || !sameKey(proved, proof.committeeKey)) return 'key-not-in-its-leaf';
  return { proof };
};

/** Whether every signature on a directory change verifies over the version it was signed for, and names a key once. */
const signaturesRefusal = (company: string, change: RotateChange, version: number): DirectoryRefusalCode | null => {
  const { signatures, ...unsigned } = change;
  return signaturesOver(directoryChangeMessage(company, version, unsigned), signatures);
};

const STATEMENT_KEYS = ['recordsKey', 'seat', 'signature'];
/** Whether a retirement's statement has a records-key statement's shape, for the seat it retires; not its signature. */
const statementShapedFor = (statement: unknown, seat: string): boolean =>
  typeof statement === 'object' &&
  statement !== null &&
  exactly(statement, STATEMENT_KEYS) &&
  'recordsKey' in statement &&
  typeof statement.recordsKey === 'string' &&
  HEX64.test(statement.recordsKey) &&
  'seat' in statement &&
  statement.seat === seat &&
  'signature' in statement &&
  typeof statement.signature === 'string' &&
  HEX128.test(statement.signature);

/** What a filing is judged against; `chain` is given where the service files it, null where a filing is replayed. */
export interface FilingContext {
  readonly label: CompanyLabel;
  /** The company's account, as the one applying the filing holds it: an entry signed for any other is refused. */
  readonly account: AccountAddress;
  readonly chain: ChainHolders | null;
  readonly who?: { readonly person: string; readonly members: readonly string[] };
  /** Replayed only: who holds the account now, as this device's wallet read it; a change is held to its seats and bar. */
  readonly now?: AccountHeld;
  /** Replayed only, for an anchored version: who held the account as its first anchor call ran, in place of `now`. */
  readonly anchored?: AccountHeld;
  /** Who is judging each entry: the server, which never opens its proof, or a member's device, which must. */
  readonly judge: EntryJudge;
}

/**
 * A change of the company's key, applied or refused: the service checks its shape, signature and seated filer, a device
 * also its filer's role, epoch, retirement and wraps; whether a copy opens only its seat can tell.
 */
const rotationApplied = (dir: Directory, version: number, change: RotateChange, ctx: FilingContext): Directory => {
  if (!rotateShaped(change)) throw new DirectoryRefused('not-a-change');
  const bad = signaturesRefusal(dir.company, change, version);
  if (bad !== null) throw new DirectoryRefused(bad);
  const filer = change.signatures[0].publicKey.toLowerCase();
  if (ctx.judge.by === 'the-server') {
    const seat = signerSeatOf(dir, ctx.chain?.seats ?? null, filer);
    if (seat === 'no-account') throw new DirectoryRefused('no-account');
    if (typeof seat === 'string') throw new DirectoryRefused('filer-not-seated');
    return { ...dir, version };
  }
  const by = dir.seats.find((x) => x.signingKey === filer);
  if (by === undefined) throw new DirectoryRefused('filer-not-seated');
  if (by.retired !== null) throw new DirectoryRefused('seat-retired');
  const seatedBy = ctx.chain !== null ? ctx.chain.seats.seats : (ctx.anchored?.seats ?? ctx.now?.seats);
  if (seatedBy !== undefined && !seatedBy.includes(by.seat)) throw new DirectoryRefused('filer-not-seated');
  if (!mayInvite(by)) throw new DirectoryRefused('filer-may-not-rotate');
  const rotations = dir.rotations ?? [];
  const last = rotations[rotations.length - 1];
  const epoch = last?.epoch ?? 0;
  if (change.epoch !== epoch + 1) throw new DirectoryRefused('not-the-next-epoch');
  const retiredAt = dir.seats.flatMap((x) => (x.retired !== null && x.retiredAt !== undefined ? [x.retiredAt] : []));
  const newest = retiredAt.length === 0 ? undefined : Math.max(...retiredAt);
  if (change.replaces !== undefined) {
    if (change.repairs !== undefined || change.replaces >= epoch) throw new DirectoryRefused('not-the-next-epoch');
    const replaces = change.replaces;
    const cleared = rotations
      .filter((r) => r.epoch > replaces)
      .every((r) => {
        const filedBy = dir.seats.find((x) => x.seat === r.by);
        return (
          filedBy !== undefined &&
          filedBy.retired !== null &&
          filedBy.retiredAt !== undefined &&
          filedBy.retiredAt > r.version &&
          (seatedBy === undefined || !seatedBy.includes(filedBy.seat))
        );
      });
    if (!cleared) throw new DirectoryRefused('replaces-a-change-still-held');
  }
  if (change.repairs !== undefined) {
    if (change.repairs !== epoch) throw new DirectoryRefused('not-a-repair');
    /* A repair follows the retirement its epoch did, so a newer retirement still waits for a change of its own. */
    if (change.after !== (last?.after ?? 0) || (newest !== undefined && newest > (last?.version ?? 0)))
      throw new DirectoryRefused('no-retirement-since');
  } else {
    if (newest === undefined || change.after !== newest || newest <= (last?.version ?? 0))
      throw new DirectoryRefused('no-retirement-since');
  }
  // A seat the account stopped holding before the anchor, with no retirement filed, is left out: else it reads every later key.
  const heldThen = ctx.chain !== null ? ctx.chain.seats.seats : ctx.anchored?.seats;
  const staying = new Set(seatsGivenTheKey(dir.seats, heldThen).map((x) => x.seat));
  const wrapped = new Set(change.wraps.map((w) => w.seat));
  if (
    wrapped.size !== change.wraps.length ||
    wrapped.size !== staying.size ||
    [...wrapped].some((x) => !staying.has(x))
  ) {
    throw new DirectoryRefused('wraps-not-the-seats');
  }
  if (new Set(change.waiting).size !== change.waiting.length) throw new DirectoryRefused('not-a-change');
  const rotation: DirectoryRotation = Object.freeze({
    version,
    epoch: change.epoch,
    keyCheck: change.keyCheck,
    after: change.after,
    ...(change.repairs === undefined ? {} : { repairs: change.repairs }),
    ...(change.replaces === undefined ? {} : { replaces: change.replaces }),
    by: by.seat
  });
  return { ...dir, version, rotations: Object.freeze([...rotations, rotation]) };
};

/** A seat's retirement, believed only where the chain recorded this retirement's digest as it carried the seat's removal. */
const retirementApplied = (
  dir: Directory,
  filing: DirectoryFiling,
  change: RetireChange,
  ctx: FilingContext
): Directory => {
  const atTheServer = ctx.judge.by === 'the-server';
  const target = dir.seats.find((x) => x.seat === change.seat);
  if (!atTheServer && target === undefined) throw new DirectoryRefused('no-such-seat');
  if (!atTheServer && target!.retired !== null) throw new DirectoryRefused('seat-retired');
  if (typeof change.seat !== 'string' || !HEX64.test(change.seat)) throw new DirectoryRefused('not-a-change');
  const terms = retirementTermsOf(change);
  if (terms === null) throw new DirectoryRefused('not-a-change');
  if (change.statement !== undefined && !statementShapedFor(change.statement, change.seat)) {
    throw new DirectoryRefused('statement-not-the-leavers');
  }
  const recorded = ctx.judge.retiredOnChain(change.seat);
  const heldSeats = ctx.chain !== null ? ctx.chain.seats.seats : (ctx.anchored ?? ctx.now)?.seats;
  // While the account holds the seat, as it was anchored or as it is filed, any mark it carries is an earlier removal's.
  if (heldSeats?.includes(change.seat) === true) throw new DirectoryRefused('seat-still-held');
  // A removal carried with no retirement keeps nothing.
  const empty = recorded?.toLowerCase() === NO_RETIREMENT && terms.statement === undefined && heldSeats !== undefined;
  if (!empty && !recordedIs(dir.company, change.seat, terms, recorded)) {
    throw new DirectoryRefused('retirement-not-carried');
  }
  if (atTheServer) return { ...dir, version: filing.version };
  /*
   * The statement is believed only as the leaving seat's own wallet signed it, under the wallet key its entry proved,
   * naming the records key its entry wraps to, so what it filed up to its removal's raise stays readable.
   */
  if (
    change.statement !== undefined &&
    (target!.committeeKey === undefined ||
      change.statement.recordsKey !== target!.wrappingKey ||
      !recordsKeySignedBy(ctx.label, ctx.account, target!.committeeKey, change.statement))
  ) {
    throw new DirectoryRefused('statement-not-the-leavers');
  }
  return {
    ...dir,
    version: filing.version,
    seats: dir.seats.map((x) =>
      x !== target
        ? x
        : {
            ...x,
            retired: true,
            retiredAt: filing.version,
            ...(change.statement === undefined ? {} : { retiredStatement: Object.freeze({ ...change.statement }) })
          }
    )
  };
};

/**
 * One filing applied to the directory as it stands, or refused with `DirectoryRefused`: the service's check before it
 * files where `chain` is given, a replay where it is null, each entry judged as `judge` says.
 */
export const applyFiling = (dir: Directory, filing: DirectoryFiling, ctx: FilingContext): Directory => {
  if (typeof filing !== 'object' || filing === null || typeof filing.change !== 'object' || filing.change === null) {
    throw new DirectoryRefused('not-a-change');
  }
  if (filing.company !== dir.company) throw new DirectoryRefused('not-this-company');
  if (filing.version !== dir.version + 1) throw new DirectoryRefused('not-the-next-version');
  const change = filing.change;
  if (change.kind === 'claim') {
    const entry = change.entry;
    const filed = entryFilingRefusal(dir.company, ctx.account, entry);
    if (filed !== null) throw new DirectoryRefused(filed);
    if (ctx.who !== undefined) {
      if (entry.person !== ctx.who.person) throw new DirectoryRefused('not-your-entry');
      if (!ctx.who.members.includes(entry.person)) throw new DirectoryRefused('not-a-member');
    }
    const s = entry.statement;
    if (ctx.chain !== null && !ctx.chain.seats.seats.includes(s.seat)) throw new DirectoryRefused('seat-not-seated');
    /*
     * Only a member's device opens the proof and picks between entries: the first whose proof proves holds the seat.
     * The server keeps every entry on what it can read, so no entry filed first can keep the seat's own out.
     */
    let proof: SeatProof | undefined;
    if (ctx.judge.by === 'a-member') {
      const proved = proofRefusalOf(ctx.label, ctx.account, entry, ctx.judge);
      if (typeof proved === 'string') throw new DirectoryRefused(proved);
      proof = proved.proof;
      /* A seat goes to the person a seat of this company invited: every entry but the founding seat's carries that invitation. */
      const uninvited = invitationRefusalOf(dir, entry, proof, ctx.judge);
      if (uninvited !== null) throw new DirectoryRefused(uninvited);
      /*
       * A retired seat gives up its person, wallet and records key, so who left can be seated again under a new leaf;
       * its leaf and filing key stay its own, since the versions inside its boundary are judged by them.
       */
      const holding = dir.seats.filter((x) => x.retired === null);
      if (dir.seats.some((x) => x.seat === s.seat)) throw new DirectoryRefused('seat-taken');
      const p = proof;
      if (
        dir.seats.some((x) => x.signingKey === s.signingKey || x.signingKey === s.wrappingKey) ||
        holding.some((x) => x.wrappingKey === s.signingKey || x.wrappingKey === s.wrappingKey) ||
        /* One wallet holds one seat: a second entry whose proof names a wallet key another entry's proves is refused. */
        holding.some((x) => x.committeeKey !== undefined && sameKey(x.committeeKey, p.committeeKey))
      ) {
        throw new DirectoryRefused('key-taken');
      }
      if (holding.some((x) => x.person === entry.person)) throw new DirectoryRefused('person-has-a-seat');
    }
    return {
      ...dir,
      version: filing.version,
      seats: [
        ...dir.seats,
        {
          /* Entered at the role its invitation gives, which no later change alters; the founding seat's is unset. */
          seat: s.seat,
          person: entry.person,
          signingKey: s.signingKey as Hex,
          wrappingKey: s.wrappingKey as Hex,
          role: proof?.invited?.terms.role ?? null,
          retired: null,
          ...(proof === undefined
            ? {}
            : {
                rights: rightsBelievedOf(proof),
                committeeKey: { tag: proof.committeeKey.tag, value: proof.committeeKey.value.toLowerCase() },
                opening: Object.freeze({ ...proof.opening, walletKey: Object.freeze({ ...proof.opening.walletKey }) })
              })
        }
      ]
    };
  }
  if (change.kind === 'rotate') return rotationApplied(dir, filing.version, change, ctx);
  if (change.kind !== 'retire') throw new DirectoryRefused('not-a-change');
  return retirementApplied(dir, filing, change, ctx);
};
