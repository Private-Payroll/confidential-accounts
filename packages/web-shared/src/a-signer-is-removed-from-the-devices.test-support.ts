/** What the tests of a signer's removal share: the chain double, the records double and the service that keeps proposals. */
import type { AccountHoldersRead } from 'midnight-identity/profile/records-key';
import { companyKeyOfPayKey } from 'vaults-core/core/company-key.js';
import {
  fromHex,
  type Hex,
  newSigningKeypair,
  newSymmetricKey,
  parseCanonical,
  type Sealed,
  toHex,
  unseal
} from 'vaults-core/core/crypto.js';
import {
  type RetirementTerms,
  type SignedProposalFiling,
  signProposalFiling
} from 'vaults-core/core/proposal-filing.js';
import { ROSTER_ID } from 'vaults-core/core/roster-record.js';
import { openRecord } from 'vaults-core/core/sealed-records.js';
import type { ProposalStatus, SealedProposal } from 'vaults-core/core/types.js';
import { approverRosterFrom, EVERY_RIGHT } from 'vaults-core/core/vault-approvers.js';
import type { RemovalOnChain } from 'vaults-core/midnight/account-rounds-read.js';
import { newNonceSecret, recordsKeypairFrom } from 'vaults-core/midnight/company-nonce-secret.js';
import { applyFiling } from 'vaults-core/midnight/directory-filing-applied.js';
import { sealPayKeyTo } from 'vaults-core/midnight/on-chain-seal.js';
import { payKeyCircuitsHere, payKeyCommitmentOf } from 'vaults-core/midnight/pay-key-commitment.js';
import {
  directoryEntry,
  type ManifestEntry,
  proposalEntry,
  recordKeyOf
} from 'vaults-core/midnight/record-manifest.js';
import { boundaryKeyOfEntry } from 'vaults-core/midnight/record-manifest.js';
import { kindKeyOf } from 'vaults-core/midnight/records-held.js';
import { NO_RETIREMENT, retirementDigestOf } from 'vaults-core/midnight/retirement-digest.js';
import { COMPANY_RECORD_KINDS, WIRE_RECORDS } from 'vaults-core/midnight/sealed-record-wire.js';
import {
  asAMember,
  type Directory,
  type DirectoryFiling,
  type DirectorySeat,
  emptyDirectory,
  type PayKeyCopy,
  type RotateChange,
  type SeatChange
} from 'vaults-core/midnight/seat-directory.js';
import { aSeat } from 'vaults-core/testing/a-seat-that-opens-its-own-copy.js';
import { accountAddressFrom, companyLabelFrom } from 'vaults-core/testing/branded-ids.js';
import { vi } from 'vitest';

import { retiredBoundariesIn } from './boundary-at-the-raise.js';
import type { GovernedCallOrder, OpenedRound, RoundOnChain } from './governed-call-builder.js';
import type { RoundOnThePage } from './governed-call-on-device.js';
import { pastTheRaisedBoundary } from './record-refused-here.js';
import * as retirementSigned from './retirement-signed-here.js';
import { leavingBoundariesHere } from './seats-leaving-here.js';
import * as seatsLeaving from './seats-leaving-here.js';
import { type RemovalDoors, removeSignerOnDevice } from './signer-removed-on-device.js';
import { recordsHereServing } from './testing/a-device-reads-only-what-a-test-serves.js';
import { enteringInto } from './testing/records-entered.js';
import { theWalletSends } from './testing/the-persons-wallet-sends.js';
import { type DirectoryHere } from './vault-page-doors.js';

export const onDevice = { ...seatsLeaving, ...retirementSigned };

/** A step expected to refuse that did not: the test fails here, naming it. */
export const notARefusal = (): never => {
  throw new Error('the step went ahead where a refusal was expected');
};

/* What each proposal opens as on this device: what its raise sealed, read back with the viewing key. */
const seams = vi.hoisted(() => ({
  opens: async (_proposalId: string, _onlyKind?: string): Promise<OpenedRound> => {
    throw new Error('a proposal was opened before the company was made');
  },
  /* The bands of the spending policies in force, as the company's records and the chain name them: none unless a test sets one. */
  bands: [] as { vault: string; band: number }[]
}));

/** What the test's opened rounds answer a call to open a proposal: `args` are the mocked call's own, the id third. */
export const opensTheRound = (args: readonly unknown[]): Promise<OpenedRound> => {
  const [, , id, , , , , , onlyKind] = args;
  if (typeof id !== 'string' || (onlyKind !== undefined && typeof onlyKind !== 'string'))
    throw new Error('a proposal was opened with no id');
  return seams.opens(id, onlyKind);
};
export const ACC = 'acc_removal';
/** The company's first pay key, and the key at its founding derived from it. */
const FIRST_PAY_KEY = newNonceSecret();
export const KEY = companyKeyOfPayKey(FIRST_PAY_KEY);
const LABEL = companyLabelFrom(`co_${'c3'.repeat(32)}`);
const ACCOUNT = accountAddressFrom('ac'.repeat(32));
const SALT = 'cd'.repeat(32);
const NO_ROOT = '00'.repeat(32);
const NO_SIGNATURE = '00'.repeat(64);
const UNREAD: Sealed = { iv: '00', tag: '00', body: '00' };

interface Person {
  readonly name: string;
  readonly seat: string;
  readonly signing: { secret: Hex; publicKey: Hex };
  readonly n: number;
  readonly released: Hex;
}
/* The digest a removal opened from these terms names, as a device opening it makes it. */
export const digestOf = (leaf: string, terms: RetirementTerms | undefined): string =>
  terms === undefined ? NO_RETIREMENT : retirementDigestOf(ACC, leaf, terms);
/* A removal of `p` raised with no retirement terms. */
export const removalOf = (p: Person) => ({ kind: 'remove-signer', leaf: p.seat, retirement: NO_RETIREMENT }) as const;
/** A signer, with the key their wallet releases for the company, from which their seat's records key comes. */
export const person = (name: string, n: number): Person => ({
  name,
  seat: n.toString(16).padStart(2, '0').repeat(32),
  signing: newSigningKeypair(),
  n,
  released: newSymmetricKey()
});
export const ADA = person('ada', 0xa1);
export const BO = person('bo', 0xb2);
export const CY = person('cy', 0xc3);
/** A leaf the chain holds that nobody ever filed a directory entry for. */
export const DEE = person('dee', 0xd4);

export const seatOf = (p: Person): DirectorySeat => ({
  seat: p.seat,
  person: p.name,
  signingKey: p.signing.publicKey,
  wrappingKey: recordsKeypairFrom(fromHex(p.released)).publicKey,
  committeeKey: { tag: 'schnorr', value: (p.n + 1).toString(16).repeat(32).slice(0, 64) },
  role: 'admin',
  retired: null
});
export const STATEMENT = { recordsKey: 'b2'.repeat(32), seat: BO.seat, signature: '9b'.repeat(64) };
export const POLICY = recordKeyOf({ store: 'company', kind: 'spending-policy', id: 'pol_1' });

/**
 * One company, its chain and its service, shared by every device opened on it: `seated` the people both hold, `bar` the
 * approvals a change of who is seated needs, `onlyOnTheChain` leaves the chain holds with no directory entry.
 */
export const aCompany = (
  o: { seated?: readonly Person[]; bar?: number; onlyOnTheChain?: readonly Person[]; waiting?: boolean } = {}
) => {
  const seated = o.seated ?? [ADA, BO, CY];
  let bar = o.bar ?? 2;
  const log: string[] = [];
  const chain = new Set([...seated, ...(o.onlyOnTheChain ?? [])].map((p) => p.seat));
  /* What the account recorded for each seat's retirement as it carried that seat's removal. */
  const recordedOnChain = new Map<string, string>();
  let dir: Directory = { ...emptyDirectory(ACC), version: seated.length, seats: seated.map(seatOf) };
  /* Each change filed to the directory here, by its version: what the anchor holds the digest of. */
  const filedAt = new Map<number, DirectoryFiling>();
  /* The directory's filings as the service serves them: each change filed here, and an entry at every other version. */
  const filings = (): DirectoryFiling[] =>
    Array.from(
      { length: dir.version },
      (_, i) =>
        filedAt.get(i + 1) ?? {
          company: ACC,
          version: i + 1,
          change: {
            kind: 'claim',
            entry: {
              person: `entry ${i + 1}`,
              statement: { account: ACCOUNT, seat: NO_ROOT, signingKey: NO_ROOT, wrappingKey: NO_ROOT },
              proof: UNREAD,
              signature: NO_SIGNATURE
            }
          }
        }
    );
  /* The newest directory version the anchor holds: every one filed, unless a case leaves the last waiting. */
  let anchored = o.waiting ? dir.version - 1 : dir.version;
  /* Each version of each record, and who filed it: the leaving seat filed version 1 of a spending policy. */
  const history = new Map<string, { version: number; digest: Hex; filedBy: Hex; batch: number; dirVersion: number }[]>([
    [POLICY, [{ version: 1, digest: '01'.repeat(32) as Hex, filedBy: BO.signing.publicKey, batch: 1, dirVersion: 1 }]]
  ]);
  const pending: ManifestEntry[] = [];
  /*
   * The account's history as a clock: each block that takes an anchor or a raise is one tick later (a case may let
   * more time pass, `later`). Each batch leaves its own head: what a removal's raise passes to the chain.
   */
  let clock = 1;
  let batches = 1;
  /* Whether every device's check of the company's records stops short of every head after the first batch's. */
  let checksShort = false;
  /* The head the next raise passes to the chain in place of the one it read, where a case sets one. */
  let raisePasses: string | null = null;
  /* Whether the wallet's indexer holds each proposal raised without reading the block it was raised in. */
  let raiseTimeUnread = false;
  /*
   * Every read of the account's history at the wallet's indexer counted, the count when an approval was last sent, and
   * the one read (by that count) answered without the proposal raised: an indexer that lost the raise between reads.
   */
  let reads = 0;
  let readsAtApproval = 0;
  let losesTheRaiseAt: number | null = null;
  const headOf = (seq: number): string => seq.toString(16).padStart(64, 'e');
  /* Run while the raise is proved and sent, after the raiser read the records: what another device does meanwhile. */
  let whileTheRaiseIsSent: (() => void) | null = null;
  /*
   * Each proposal: where it stands, what it opens as, the account's count of removals and the time it was raised, the
   * approvals the chain's hold says it needed then (`needs`), and the signed filing the service serves for it (`filing`).
   */
  const rounds = new Map<
    string,
    Omit<RoundOnThePage, 'status'> & {
      status: ProposalStatus;
      opened: OpenedRound;
      removals: number;
      onChainAt: number;
      head: string;
      atRaise: { readonly head: string; readonly seatBar: number };
      needs?: number;
      filing?: SignedProposalFiling;
    }
  >();
  /* The account's count of signers removed, and whether the next carrying out fails as a fee paid for nothing. */
  let removals = 0;
  let failsOnce = false;
  /* Whether the account this wallet reads still seats a signer once their removal's proposal closed. */
  let seatStays = false;
  /* Seats the chain holds that the roster this device believes has not admitted: counted by no vault check, and as no admin. */
  const notAdmitted = new Set<string>();
  /* Whether every proposal the service keeps was filed and never raised on the chain. */
  let neverRaised = false;
  /* Whether the service serves each proposal without the filing its raising seat signed. */
  let noFilings = false;
  /* Proposals the chain closed by a withdrawal while the service still lists them open. */
  const withdrawnOnChain = new Set<string>();
  /* What the chain does, once, just before the service is next asked where a proposal stands. */
  let atNextStanding: (() => void) | null = null;
  /* Whether the person's wallet answered without the approvals a change of who is seated needs. */
  let barUnread = false;
  // @ts-expect-error: a wallet may answer without the seat bar (`barUnread`), which a device must refuse
  const holders = (): AccountHoldersRead => ({
    committee: [],
    threshold: 1,
    seats: [...chain],
    approvals: 1,
    vaultThresholds: [],
    policyBar: bar > 1 ? bar : null,
    ...(barUnread ? {} : { seatBar: bar }),
    adoptedVaults: [],
    founding: '',
    foundingCommittee: [],
    account: ACCOUNT
  });
  /* Each removal the chain carried, by the seat it removed, with the head and seat bar at its raise, as the anchors read gives it. */
  const carriedAt = new Map<string, RemovalOnChain[]>();
  const seqOf = (h: string) =>
    Array.from({ length: (checksShort ? 1 : batches) + 1 }, (_, n) => n).find((n) => headOf(n) === h) ?? null;
  const here = (): DirectoryHere => {
    const retired = retiredBoundariesIn(
      dir.seats,
      { removals: Object.fromEntries(carriedAt), seatsNow: [...chain] },
      history,
      seqOf
    );
    return {
      dir,
      holders: holders(),
      another: new Set<string>(),
      refusedAt: new Set<number>(),
      leafOf: () => null,
      retiredOnChain: (seat: string) => recordedOnChain.get(seat) ?? null,
      at: () => null,
      records: {
        head: headOf(batches),
        stopped: null,
        reached: {
          ...(checksShort ? { seq: 1, head: headOf(1) } : { seq: batches, head: headOf(batches) }),
          root: NO_ROOT,
          dirVersion: dir.version
        },
        history,
        notYetAnchored: [...pending],
        ...(retired.boundaries.size === 0 ? {} : { leaving: retired.boundaries }),
        ...(retired.unchecked.size === 0 ? {} : { leftUnchecked: retired.unchecked }),
        seqAtHead: async (h: string) => seqOf(h),
        directory: new Map(
          Array.from(
            { length: anchored },
            (_, i) =>
              [
                i + 1,
                {
                  digest: directoryEntry(filings()[i]!).digest,
                  batch: 1,
                  held: { approvals: 1, signerRoot: NO_ROOT, signers: [] }
                }
              ] as const
          )
        ),
        asked: {
          records: new Set<string>(),
          kinds: new Set([
            ...COMPANY_RECORD_KINDS.map((kind) => kindKeyOf({ store: 'company', kind })),
            ...WIRE_RECORDS.map((kind) => kindKeyOf({ store: 'vault', kind })),
            kindKeyOf({ store: 'run', kind: 'run' }),
            kindKeyOf({ store: 'proposal', kind: 'proposal' })
          ])
        }
      }
    };
  };
  const anchorsWhatIsFiled = () => {
    const batch = (batches += 1);
    clock += 1;
    for (const e of pending.splice(0)) {
      const key = recordKeyOf(e);
      history.set(key, [
        ...(history.get(key) ?? []),
        { version: e.version, digest: e.digest, filedBy: e.filedBy.publicKey, batch, dirVersion: dir.version }
      ]);
    }
  };
  seams.opens = async (id) => rounds.get(id)!.opened;
  /* A retirement filed is judged by the directory's own judge against the chain now, then anchored at once. */
  /* Whether a retirement filed is anchored at once; when not, it is filed and left waiting for the anchor. */
  let retirementAnchored = true;
  const fileTheRetirement = async (change: SeatChange, signedFor: number): Promise<void> => {
    log.push(`file ${change.kind === 'rotate' ? 'rotation' : 'retirement'} ${signedFor}`);
    filedAt.set(signedFor, { company: ACC, version: signedFor, change });
    dir = applyFiling(
      dir,
      { company: ACC, version: signedFor, change },
      {
        label: LABEL,
        account: ACCOUNT,
        chain: null,
        judge: asAMember(
          () => null,
          () => null,
          ADA.seat,
          (seat) => recordedOnChain.get(seat) ?? null
        ),
        now: { approvals: 1, seats: [...chain], seatBar: bar }
      }
    );
    if (!retirementAnchored) return;
    anchored = dir.version;
    log.push('anchor the records');
  };
  let lastOrder: GovernedCallOrder | null = null;
  /* Who approved each proposal on the chain: the chain refuses a second approval from one signer. */
  const approvedBy = new Set<string>();
  const page = (id: string): RoundOnThePage => {
    const { opened: _o, removals: _n, onChainAt: _t, head: _h, ...r } = rounds.get(id)!;
    return r;
  };
  const deviceOf = (
    p: Person,
    d: {
      statement?: typeof STATEMENT | null;
      files?: boolean;
      anchors?: boolean;
      changesTheKey?: boolean;
      keyFiling?: (change: RotateChange, signedFor: number) => Promise<{ version: number; anchor: object }>;
    } = {}
  ) => {
    /* The raise written down and not yet sent: what the chain holds once the wallet sends it. */
    let raising: (() => void) | null = null;
    const doors: RemovalDoors = {
      service: {
        callState: async () => ({ account: ACCOUNT, blockHash: 'b', accountState: 'AS', parameters: 'PP' }),
        sealedProposals: async () =>
          [...rounds.values()].map((r): SealedProposal => ({
            id: r.id,
            accountId: ACC,
            status: r.status,
            digest: NO_ROOT,
            chainId: r.chainId,
            approvalCount: r.approvalCount ?? 0,
            createdAt: '2026-10-16',
            keyEpoch: 0,
            sealed: UNREAD,
            ...(r.raisedAt ? { raisedAt: r.raisedAt } : {}),
            ...(noFilings ? {} : (r.filing ?? {}))
          })),
        file: async (_acc, body) => {
          /* What the raise sealed, read back with the viewing key: the proposal this company now holds. */
          const envelope = openRecord<{ sealedPayload: Sealed; summary: string; kind: string }>(
            'proposals',
            ACC,
            body.proposal.sealed,
            KEY
          );
          const sealed = parseCanonical(unseal(envelope.sealedPayload, KEY)) as {
            leaf: string;
            newThreshold?: number;
            retirement?: RetirementTerms;
          };
          raising = () => {
            log.push(
              `raise remove ${sealed.leaf === BO.seat ? 'bo' : sealed.leaf === DEE.seat ? 'dee' : sealed.leaf}${sealed.newThreshold === undefined ? '' : ` needing ${sealed.newThreshold}`}`
            );
            /* The raise passes the head the chain held as it was built; what lands with it in its block counts at its raise. */
            const head = raisePasses ?? headOf(batches);
            const meanwhile = whileTheRaiseIsSent;
            whileTheRaiseIsSent = null;
            meanwhile?.();
            const atRaise = { head: headOf(batches), seatBar: bar };
            clock += 1;
            rounds.set(body.proposal.id, {
              /* The raise counts as its raiser's approval, as the account's `propose` counts it. */
              id: body.proposal.id,
              chainId: body.proposal.chainId,
              status: 'open',
              approvalCount: 1,
              raisedAt: 'now',
              removals,
              onChainAt: clock,
              head,
              atRaise,
              filing: body.proposal,
              opened: {
                chainId: body.proposal.chainId,
                digest: 'dd'.repeat(32),
                vault: '00'.repeat(32),
                salt: SALT,
                summary: envelope.summary,
                filedBy: body.proposal.filedBy.publicKey,
                /* A change other than a removal is opened as no change this file follows. */
                ...(envelope.kind !== 'remove-signer'
                  ? {}
                  : {
                      governance: {
                        kind: 'remove-signer' as const,
                        leaf: sealed.leaf,
                        ...(sealed.newThreshold === undefined ? {} : { threshold: String(sealed.newThreshold) }),
                        retirement: digestOf(sealed.leaf, sealed.retirement)
                      }
                    }),
                ...(sealed.retirement === undefined ? {} : { retirement: sealed.retirement })
              }
            });
          };
          return { id: body.proposal.id, chainId: body.proposal.chainId, status: 'open' };
        },
        standing: async (id) => {
          const meanwhile = atNextStanding;
          atNextStanding = null;
          meanwhile?.();
          return page(id);
        }
      },
      /* The person's own wallet: the chain takes the call this device last built, or refuses it as the account would. */
      handOver: theWalletSends((_tx, { circuit }) => {
        if (circuit === 'propose') {
          const raise = raising;
          raising = null;
          raise?.();
          return;
        }
        const built = lastOrder !== null && 'proposal' in lastOrder ? String(lastOrder.proposal) : '';
        const r = [...rounds.values()].find((x) => x.chainId === built)!;
        if (circuit === 'approve') {
          readsAtApproval = reads;
          log.push(`approve by ${p.name}`);
          rounds.set(r.id, { ...r, approvalCount: (r.approvalCount ?? 0) + 1 });
          return;
        }
        const removal = lastOrder?.circuit === 'removeSignerAndSetThreshold' ? lastOrder : null;
        /* The account's own checks, in its own order. */
        if (r.status !== 'open' || withdrawnOnChain.has(r.chainId.toLowerCase()))
          throw new Error('there is no open proposal with that id');
        if (r.removals !== removals)
          throw new Error('a signer has been removed or replaced since this was raised; raise it again');
        if (removal !== null && (r.approvalCount ?? 0) < bar) throw new Error('not enough approvals');
        if (removal !== null && !chain.has(removal.leaf)) throw new Error('that signer is not seated on this account');
        if (failsOnce) {
          failsOnce = false;
          log.push('carry failed');
          throw new Error('the fee was paid and nothing was written');
        }
        log.push(
          `carry ${circuit}${removal?.removing ? ' removing' : ''}${removal !== null && removal.threshold !== '0' ? ` needing ${removal.threshold}` : ''}`
        );
        if (removal !== null) {
          if (!seatStays) chain.delete(removal.leaf);
          recordedOnChain.set(removal.leaf, removal.retirement.toLowerCase());
          carriedAt.set(removal.leaf, [{ proposal: r.chainId, ...r.atRaise }]);
          removals += 1;
        }
        rounds.set(r.id, { ...r, status: 'executed' });
      }),
      builder: {
        governedCall: async ({ order, material }) => {
          if (order.circuit === 'approve' && approvedBy.has(`${order.proposal}:${material.signingSecret}`)) {
            throw Object.assign(new Error('you have already approved this proposal'), { name: 'CallNotBuilt' });
          }
          if (order.circuit === 'approve' || order.circuit === 'propose')
            approvedBy.add(`${order.proposal}:${material.signingSecret}`);
          lastOrder = order;
          return { tx: `TX-${order.circuit}` };
        },
        proposalIdentity: async () => ({
          digest: 'dd'.repeat(32),
          chainId: `${(rounds.size + 1).toString(16).padStart(2, '0')}`.repeat(32),
          noVault: '00'.repeat(32)
        })
      },
      material: { signingSecret: p.signing.secret, blinding: '22'.repeat(32), scope: '33'.repeat(32) },
      accountId: ACC,
      records: recordsHereServing({
        directory: async () => here(),
        /* The company's spending policies: the bands in force are stood in (`seams.bands`), none unless a test sets one. */
        spendingPolicies: {
          versions: async () => [],
          me: { signerId: p.seat, wrappingSecret: '00'.repeat(32) },
          file: async () => {
            throw new Error('no policy is filed here');
          },
          keys: async () => {
            throw new Error('no policy is in force here');
          },
          onChain: async (keys: readonly string[]) => new Map(keys.map((k) => [k, null])),
          grantReaders: async () => []
        },
        roundsOnChain: async (ids: readonly string[]) =>
          Object.fromEntries(
            ids.map((id, i) => {
              if (i === 0) reads += 1;
              const r = [...rounds.values()].find((x) => x.chainId.toLowerCase() === id.toLowerCase());
              /* Whether the test's chain holds this seat's approval: its raise or its approval, as this seat's wallet reads its own marker. */
              const approvedHere = [...approvedBy].some(
                (k) => k.toLowerCase() === `${id}:${p.signing.secret}`.toLowerCase()
              );
              const round: RoundOnChain =
                r === undefined || neverRaised || reads === losesTheRaiseAt
                  ? { held: 'never', approvals: 0, approvedHere: false }
                  : /* Withdrawn: the chain reads a closed proposal at its count when it closed, and keeps this seat's approval marker. */
                    withdrawnOnChain.has(id.toLowerCase())
                    ? {
                        held: 'closed',
                        approvals: r.approvalCount ?? 0,
                        raisedAt: r.onChainAt,
                        atRaise: r.atRaise,
                        txRef: id,
                        closedBy: ['cancel'],
                        approvedHere
                      }
                    : r.status === 'executed'
                      ? {
                          held: 'closed',
                          approvals: 0,
                          raisedAt: r.onChainAt,
                          atRaise: r.atRaise,
                          txRef: id,
                          closedBy: ['removeSignerAndSetThreshold'],
                          approvedHere
                        }
                      : {
                          held: 'open',
                          approvals: r.approvalCount ?? 0,
                          ...(raiseTimeUnread ? {} : { raisedAt: r.onChainAt, atRaise: r.atRaise }),
                          txRef: id,
                          ...(r.needs === undefined ? {} : { needed: r.needs }),
                          ...(r.removals !== removals ? { outrun: true as const } : {}),
                          approvedHere
                        };
              return [id.toLowerCase(), round];
            })
          )
      }),
      filing: {
        seat: p.seat,
        keyEpoch: 0,
        salt: () => SALT,
        newId: () => `prp_removal${String(rounds.size + 1).padStart(5, '0')}`,
        entered: enteringInto(async () => undefined)
      },
      approvers: async () =>
        approverRosterFrom({
          threshold: 1,
          vaultThresholds: [],
          seated: [...chain].filter((leaf) => !notAdmitted.has(leaf)).map((leaf) => ({ leaf, rights: EVERY_RIGHT })),
          adoptedVaults: [],
          companyWide: 'cc'.repeat(32)
        }),
      admittedSeats: async () => [...chain].filter((leaf) => !notAdmitted.has(leaf)),
      vaultName: () => 'company-wide runs',
      sleep: async () => undefined,
      waitMs: 3,
      everyMs: 1,
      ...(d.anchors === false
        ? {}
        : {
            anchorDirectory: async () => {
              log.push('anchor the records');
              anchored = dir.version;
              /*
               * Every entry not yet anchored joins the history the anchor holds, in a batch landing one tick later - but none a
               * seat under a raised removal filed past the boundary the raise signed, read as this device reads the removals.
               */
              const leaving = (await leavingBoundariesHere(doors, KEY)).boundaries;
              const batch = (batches += 1);
              clock += 1;
              for (const e of pending.splice(0)) {
                if (pastTheRaisedBoundary(leaving, e.filedBy.publicKey, boundaryKeyOfEntry(e), e.version)) {
                  pending.push(e);
                  continue;
                }
                const key = recordKeyOf(e);
                history.set(key, [
                  ...(history.get(key) ?? []),
                  { version: e.version, digest: e.digest, filedBy: e.filedBy.publicKey, batch, dirVersion: dir.version }
                ]);
              }
            }
          }),
      leaversStatement: async (seat) =>
        seat.seat === BO.seat && d.statement !== undefined && d.statement !== null ? d.statement : null,
      ...(d.files === false ? {} : { directoryChange: fileTheRetirement }),
      /* With `changesTheKey`, this tab holds the key the person's wallet released, and a removal it finishes changes the company's key. */
      ...(d.changesTheKey !== true
        ? {}
        : {
            companyKey: {
              filings: async () => filings(),
              served: async () => KEY,
              payKeyOpened: async (copy: PayKeyCopy) => aSeat(p.n, p.seat).payKeyAt(ACCOUNT as Hex)(copy.sealed),
              payKeyCircuits: payKeyCircuitsHere,
              account: ACCOUNT as Hex,
              onChain: async () => ({
                newest: { epoch: 0, commitment: payKeyCommitmentOf(FIRST_PAY_KEY) },
                openRuns: 0,
                runsPastTheirTime: [],
                seats: [...chain].flatMap((leaf) => {
                  const held = [ADA, BO, CY, DEE].find((x) => x.seat === leaf);
                  if (held === undefined) return [];
                  const { sealingKey } = aSeat(held.n, leaf);
                  const wrap = sealPayKeyTo({
                    account: ACCOUNT as Hex,
                    seat: leaf as Hex,
                    key: FIRST_PAY_KEY,
                    sealingKey
                  });
                  return [{ leaf: leaf as Hex, sealingKey: toHex(sealingKey), wraps: [toHex(wrap)] }];
                })
              }),
              revoked: async () => null,
              file:
                d.keyFiling ??
                (async (change: RotateChange, signedFor: number) => {
                  await fileTheRetirement(change, signedFor);
                  return { version: signedFor, anchor: { anchored: 1 } };
                })
            }
          })
    };
    return {
      doors,
      remove: (who: Person, newThreshold?: number) =>
        removeSignerOnDevice(doors, {
          viewingKey: KEY,
          leaf: who.seat,
          name: who.name,
          ...(newThreshold === undefined ? {} : { newThreshold })
        })
    };
  };
  return {
    log,
    chain,
    deviceOf,
    rounds,
    get dir() {
      return dir;
    },
    set dir(d: Directory) {
      dir = d;
    },
    /** Another change filed to the directory, taking the version a signature was made for. */
    notAdmitted: (who: Person) => {
      notAdmitted.add(who.seat);
    },
    anotherVersion: () => {
      dir = { ...dir, version: dir.version + 1 };
      anchored = dir.version;
    },
    /** The leaving seat files a version of the spending policy after the removal is raised. */
    leaverFilesPool: (version: number) => {
      pending.push({
        store: 'vault',
        kind: 'pool',
        id: 'ff'.repeat(32),
        version,
        digest: '03'.repeat(32),
        filedBy: { publicKey: BO.signing.publicKey, signature: 'aa'.repeat(64) }
      } as ManifestEntry);
    },
    /** The leaving seat files version `version` of the company's roster, not anchored yet. */
    leaverFilesRoster: (version: number) => {
      pending.push({
        store: 'company',
        kind: 'roster',
        id: ROSTER_ID,
        version,
        digest: '04'.repeat(32),
        filedBy: { publicKey: BO.signing.publicKey, signature: 'aa'.repeat(64) }
      } as ManifestEntry);
    },
    /** Another signer's removal carried out on the chain: the account's count of removals moves. */
    anotherRemovalCarried: () => {
      removals += 1;
    },
    /** `leaf`'s removal carried on the chain, which records `retirement` for it, from no device here. */
    removalCarried: (leaf: string, retirement: string) => {
      chain.delete(leaf);
      recordedOnChain.set(leaf, retirement.toLowerCase());
      carriedAt.set(leaf, [{ proposal: 'ee'.repeat(32), head: headOf(batches), seatBar: bar }]);
    },
    /* The raiser withdraws a proposal on the chain; the service has not heard and still lists it open. */
    withdrawnOnTheChain: (chainId: string) => {
      withdrawnOnChain.add(chainId.toLowerCase());
    },
    /* `fn` happens on the chain just before the service is next asked where a proposal stands. */
    meanwhile: (fn: () => void) => {
      atNextStanding = fn;
    },
    /* `who`'s approval of a proposal lands on the chain: its marker and one more in its count. */
    approvalLands: (id: string, who: Person) => {
      const r = rounds.get(id)!;
      approvedBy.add(`${r.chainId}:${who.signing.secret}`);
      rounds.set(id, { ...r, approvalCount: (r.approvalCount ?? 0) + 1 });
    },
    seatStays: (stays: boolean) => {
      seatStays = stays;
    },
    failsOnce: () => {
      failsOnce = true;
    },
    leaverFilesAgain: (version = 2) => {
      pending.push({
        store: 'company',
        kind: 'spending-policy',
        id: 'pol_1',
        version,
        digest: version.toString(16).padStart(2, '0').repeat(32),
        filedBy: { publicKey: BO.signing.publicKey, signature: 'aa'.repeat(64) }
      } as ManifestEntry);
    },
    /** A device anchors everything filed, the leaver's versions included, in a batch landing one tick later; who sent it is not read. */
    anchorsWhatIsFiled,
    /** The company's records and directory as every device here reads them now. */
    here,
    history,
    pending,
    /** What another device does after the raiser read the records and before the raise lands. */
    whileTheRaiseIsSent: (f: () => void) => {
      whileTheRaiseIsSent = f;
    },
    headOf,
    /** The proposals the service keeps were filed there and never raised on the chain. */
    neverRaisedOnTheChain: () => {
      neverRaised = true;
    },
    /** `ms` of block time pass before the next block. */
    later: (ms: number) => {
      clock += ms;
    },
    /** The next raise passes `head` to the chain in place of the one it read. */
    raisePasses: (head: string) => {
      raisePasses = head;
    },
    /** The wallet's indexer holds each proposal raised without reading its block. */
    raiseTimeUnread: () => {
      raiseTimeUnread = true;
    },
    /** The reads of the account's history made so far, and the count when an approval was last sent. */
    reads: () => ({ reads, readsAtApproval }),
    /** The wallet's indexer answers the `n`-th read of the account's history, counted from the first, without the raise. */
    losesTheRaiseAt: (n: number) => {
      losesTheRaiseAt = n;
    },
    /** Every device's check of the company's records stops short of every head after the first batch's. */
    checksShort: () => {
      checksShort = true;
    },
    /** The service serves every proposal without the filing its raising seat signed. */
    servesNoFilings: () => {
      noFilings = true;
    },
    /** The person's wallet answers without the approvals a change of who is seated needs. */
    seatBarUnread: () => {
      barUnread = true;
    },
    /** A retirement filed from here is left filed and not anchored. */
    retirementNotAnchored: () => {
      retirementAnchored = false;
    },
    /** The newest proposal raised has `approvals` on the chain (by default the seat bar), however they were given. */
    approvedOnTheChain: (approvals = bar) => {
      const [id, r] = [...rounds.entries()].at(-1)!;
      rounds.set(id, { ...r, approvalCount: approvals });
    },
    /** The chain's hold for the newest proposal raised says it needed `n` approvals when it was raised. */
    raisedNeeding: (n: number) => {
      const [id, r] = [...rounds.entries()].at(-1)!;
      rounds.set(id, { ...r, needs: n });
    },
    /** The approvals a change of who is seated needs rise on the chain (a threshold or policy bar carried out elsewhere). */
    barRisesTo: (n: number) => {
      bar = n;
    },
    /**
     * `by` raises a proposal on the chain: a run when `governance` is not given, else that change. Its filing is signed by
     * `by`'s filing key, as the service serves it.
     */
    raisedBy: (
      by: Person,
      governance?: OpenedRound['governance'],
      opts: { anchored?: boolean; believedFiler?: boolean } = {}
    ) => {
      clock += 1;
      const n = rounds.size + 1;
      const id = `prp_raisedby${String(n).padStart(4, '0')}`;
      const chainId = (0x70 + n).toString(16).repeat(32);
      const filing = signProposalFiling(
        ACC,
        {
          id,
          digest: 'dd'.repeat(32),
          chainId,
          keyEpoch: 0,
          createdAt: '2026-10-17T00:00:00.000Z',
          sealed: UNREAD
        },
        by.signing.secret
      );
      approvedBy.add(`${chainId}:${by.signing.secret}`);
      rounds.set(id, {
        /* Raised by `by`, whose raise counts as their approval. */
        id,
        chainId,
        status: 'open',
        approvalCount: 1,
        raisedAt: 'now',
        removals,
        onChainAt: clock,
        head: headOf(batches),
        atRaise: { head: headOf(batches), seatBar: bar },
        filing,
        opened: {
          chainId,
          digest: 'dd'.repeat(32),
          vault: (governance === undefined ? 'fa' : '00').repeat(32),
          salt: SALT,
          summary: 'theirs',
          ...(opts.believedFiler === false ? {} : { filedBy: by.signing.publicKey }),
          ...(governance === undefined ? {} : { governance })
        }
      });
      /* With `anchored`, its record is anchored in a batch of its own, which the company's records now reach. */
      if (opts.anchored === true) {
        batches += 1;
        const key = recordKeyOf({ store: 'proposal', kind: 'proposal', id });
        history.set(key, [
          {
            version: 1,
            digest: proposalEntry(ACC, filing).digest as Hex,
            filedBy: by.signing.publicKey,
            batch: batches,
            dirVersion: dir.version
          }
        ]);
      }
      return page(id);
    }
  };
};

export { seams };
