/**
 * Removes a signer from the wallet, with or without a new threshold. This wallet checks it first from its own read of
 * the chain. The shared code (`removeSignerOnDevice`) then raises, approves and carries it out.
 */
import type { AccountGovernance } from 'midnight-identity/profile/records-key';
import type { ActIntent } from 'midnight-identity/profile/request';
import { type Hex, HEX64 as LEAF } from 'vaults-core/core/crypto.js';
import { isSignerRole, type SignerRole } from 'vaults-core/core/roles.js';
import { removalRefusal } from 'vaults-core/core/vault-approvers.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import type { ThresholdChangeSteps } from 'vaults-web-shared/company-change-on-device.js';
import type { RoundChangeOnTheWire } from 'vaults-web-shared/governed-call-builder.js';
import { nothingWasSentBy, withCompanyKeys } from 'vaults-web-shared/governed-call-on-device.js';
import { ApprovalNotOwed, WithdrawnWhileSent } from 'vaults-web-shared/proposal-approved-on-device.js';
import { removalApproversHere } from 'vaults-web-shared/removal-approvers-here.js';
import { openTheRoundHere } from 'vaults-web-shared/round-opened-here.js';
import { removalsOpenHere } from 'vaults-web-shared/seats-leaving-here.js';
import {
  type RemovalDoors,
  type RemovalOutcome,
  removeSignerOnDevice
} from 'vaults-web-shared/signer-removed-on-device.js';
import type { VaultBuilderClient } from 'vaults-web-shared/vault-worker-client.js';

import { approversHere, runsOutrunHere } from './approvers-here.js';
import { governanceRecordsFor } from './company-doors-of-the-step.js';
import { type CompanyChain, type CompanyReach, companyReachFor, keptReach } from './company-reach.js';
import {
  type ActionDefinition,
  type ActionStep,
  codeOfError,
  type ShownLine,
  type StepContext,
  type StepEnd,
  StepRefused,
  type Words
} from './definition.js';
import { type Handed } from './hand-over-in-the-wallet.js';
import { removed } from './holders-moved-here.js';
import {
  type ApprovalStop,
  approving,
  type CarryOut,
  carryStep,
  onTheChain,
  type ProposalKind,
  type RoundHere
} from './proposal-kinds.js';
import { provedAtSaid } from './proved-at-said.js';
import { removalDoorsFor } from './removal-doors.js';
import { finishTheRemoval, removalUnfinishedIn, secretsChangedAfter } from './removal-finished-here.js';
import { removalReachFor, rosterForARemovalHere, UNREAD_SEAT_NAME } from './roster-for-a-removal.js';
import { ActionStopped } from './run.js';
import { UPKEEP_CHECK, upkeepShown, upkeepSteps } from './upkeep.js';
import type { VaultsChangedTold } from './vault-secrets-changed-here.js';

/**
 * Runs once a removal is carried out on the chain and the company's key change was tried, on the company read again. It
 * returns how many vaults ended in each state. The removal stands whatever this returns or throws.
 */
export type AfterRemovalCarried = (
  ctx: StepContext,
  r: CompanyReach,
  removed: { readonly leaf: Hex }
) => Promise<VaultsChangedTold>;

/**
 * Run when a removal is about to be carried out, before anything of it is sent: refuses (`RemovalRefused`) a removal
 * that would leave a vault's private money openable by no signer who stays.
 */
export type BeforeRemovalCarried = (
  ctx: StepContext,
  r: CompanyReach,
  leaving: { readonly leaf: Hex }
) => Promise<void>;

/** What the removal reads: the company's chain and builder, the wallet's pause, and the hooks around carrying it out. */
export interface RemoveSignerReach {
  readonly chain: () => CompanyChain;
  readonly builder: () => VaultBuilderClient;
  readonly pause: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly waitMs?: number;
  readonly everyMs?: number;
  /** Tests stand in the company read here; the wallet reads it from the chain and the keyring. */
  readonly reachFor?: (ctx: StepContext) => Promise<CompanyReach>;
  /** Run once the chain has carried a removal out (`AfterRemovalCarried`): changes the vault secrets the signer who left holds. */
  readonly afterCarried: AfterRemovalCarried;
  /** Run before a removal is carried out (`BeforeRemovalCarried`): refuses one that would strand a vault's secret. */
  readonly beforeCarried: BeforeRemovalCarried;
}

/** Where the page is told the removal got to. */
export const REMOVE_SIGNER_STATE = {
  waiting: 'waiting-for-approvals',
  atItsBar: 'ready-to-carry',
  carried: 'carried-out'
} as const;

/** A removal the chain would refuse, or one that would leave a vault unable to pay: refused before anything is built. */
export class RemovalRefused extends Error {
  readonly nothingWasSent = true;
  constructor(why: string) {
    super(`${why.charAt(0).toUpperCase()}${why.slice(1)} Nothing was sent.`);
    this.name = 'RemovalRefused';
  }
}

const why = (key: string, values?: Readonly<Record<string, string | number>>): Words => ({
  key: `act.remove-signer.why.${key}`,
  ...(values === undefined ? {} : { values })
});
const said = (e: unknown): string => messageOf(e);
const WHOLE = /^(0|[1-9][0-9]{0,8})$/u;

type Asked = { readonly leaf: Hex; readonly threshold: number; readonly becomes?: SignerRole };

/** The leaf to remove and the threshold to leave the company at, as the page named them: 0 or none keeps the one in force. */
const askedOf = (intent: ActIntent): Asked | Words => {
  const leaf = intent.fields['leaf'] ?? '';
  const threshold = intent.fields['threshold'] ?? '0';
  if (!LEAF.test(leaf) || !WHOLE.test(threshold)) return why('not-a-removal');
  /* Only a change of role names the role the seat becomes; the page's own removal never does. */
  const becomes = intent.fields['becomes'];
  return { leaf: leaf as Hex, threshold: Number(threshold), ...(isSignerRole(becomes) ? { becomes } : {}) };
};

/** Whether a proposal this wallet opened removes exactly the leaf asked, at exactly the threshold asked. */
const isAsked = (g: RoundChangeOnTheWire | undefined, a: Asked): boolean =>
  g !== undefined &&
  g.kind === 'remove-signer' &&
  g.leaf.toLowerCase() === a.leaf &&
  Number(g.threshold ?? '0') === a.threshold;

/**
 * Refuses (`RemovalRefused`) a removal the chain would refuse or that would leave a vault unable to pay. It counts from
 * the chain, the roster as a removal reads it, and every open run a removal has outrun.
 */
export const refuseARemovalHere = async (r: CompanyReach, a: Asked): Promise<void> => {
  const rr = removalReachFor(r, a.leaf);
  const [roster, held] = await Promise.all([
    removalApproversHere(
      {
        approvers: () => approversHere(rr, () => runsOutrunHere(rr), { removal: true }),
        records: governanceRecordsFor(rr),
        accountId: r.accountId
      },
      r.companyKeys
    ),
    r.holders()
  ]);
  const no = removalRefusal(
    roster,
    { seats: held.seats, approvals: held.approvals, policyBar: held.policyBar },
    a.leaf,
    a.threshold
  );
  if (no !== null) throw new RemovalRefused(no);
};

/**
 * The name on the seat a removal takes, from the company's list of signers this wallet opened. The person confirms it.
 */
type Leaving = { readonly name: string };

/**
 * Finds whose seat `a` takes, in the list of signers this wallet opens, and the lines the person confirms. A seat the
 * list has no name for is shown by fixed words and its leaf. A leaf the list does not hold is refused.
 */
const leavingRead = async (
  r: CompanyReach,
  a: Asked,
  whyOf: (k: string, v?: Readonly<Record<string, string>>) => Words
): Promise<{ read: Leaving; confirm: Words[]; over: Words }> => {
  const roster = await rosterForARemovalHere(r, a.leaf);
  const leaving = roster.leavingUnread
    ? { name: UNREAD_SEAT_NAME }
    : roster.signers.find((x) => String(x.leafCommitment ?? '').toLowerCase() === a.leaf);
  if (leaving === undefined || typeof leaving.name !== 'string')
    throw new StepRefused(whyOf('no-such-seat', { leaf: a.leaf }));
  const named: { readonly confirm: string; readonly over: string; readonly values: Readonly<Record<string, string>> } =
    roster.leavingUnread
      ? {
          confirm: 'act.remove-signer.confirm.removing-unread',
          over: 'act.remove-signer.over.removing-unread',
          values: { leaf: a.leaf }
        }
      : {
          confirm: 'act.remove-signer.confirm.removing',
          over: 'act.remove-signer.over.removing',
          values: { name: leaving.name, leaf: a.leaf }
        };
  return {
    read: { name: leaving.name },
    over: { key: named.over, values: named.values },
    confirm: [
      { key: named.confirm, values: named.values },
      ...(await provedAtSaid(r, a.leaf, roster.signers)),
      a.threshold === 0
        ? { key: 'act.remove-signer.shown.keeps-the-threshold' }
        : { key: 'act.remove-signer.shown.threshold', values: { threshold: a.threshold } }
    ]
  };
};

/**
 * The line the window adds when an earlier removal of this seat was closed without being carried out. It only informs:
 * if the read fails no line is added, since the device checks the removal before every send.
 */
const withdrawnBeforeOf = async (doors: RemovalDoors, r: CompanyReach, a: Asked): Promise<Words[]> => {
  let ids: string[];
  try {
    ids = (await removalsOpenHere(doors, r.companyKeys, false))
      .filter((x) => x.leaf === a.leaf && x.status === 'cancelled')
      .map((x) => x.id);
  } catch (e) {
    if (e instanceof ActionStopped) throw e;
    /*
     * Ignored on purpose: this read only adds words to the Confirm, and must not hold up a removal nothing else holds
     * up.
     */
    return [];
  }
  return ids.length === 0
    ? []
    : [{ key: 'act.remove-signer.confirm.withdrawn-before', values: { proposals: ids.join(', ') } }];
};

/** The name the person confirmed, as the first step read it. Refused when nothing was read. */
const leavingOf = (round: RoundHere, whyOf: (k: string, v?: Readonly<Record<string, string>>) => Words): Leaving => {
  const read = round.read;
  if (typeof read !== 'object' || read === null || !('name' in read) || typeof read.name !== 'string') {
    throw new StepRefused(whyOf('not-read'));
  }
  return { name: read.name };
};

/** The wallet's doors for the removal of `leaf`, with the roster read as that removal reads it (`removalReachFor`). */
const doorsOf = (
  r: CompanyReach,
  reach: Pick<RemoveSignerReach, 'pause' | 'waitMs' | 'everyMs'>,
  ctx: StepContext,
  handed: Handed,
  leaf: Hex
) =>
  removalDoorsFor(removalReachFor(r, leaf), (ms) => reach.pause(ms, ctx.signal), handed, {
    ...(reach.waitMs === undefined ? {} : { waitMs: reach.waitMs }),
    ...(reach.everyMs === undefined ? {} : { everyMs: reach.everyMs })
  });

/**
 * Runs the shared code's removal, which checks the company before every send. `leaving` is the name the person
 * confirmed, read once in the first step. The raise seals it in its summary, and it is not read again here.
 */
const onDevice = async (
  doors: RemovalDoors,
  r: CompanyReach,
  a: Asked,
  leaving: Leaving,
  steps: ThresholdChangeSteps
): Promise<RemovalOutcome> =>
  removeSignerOnDevice(
    doors,
    withCompanyKeys(
      {
        leaf: a.leaf,
        name: leaving.name,
        newThreshold: a.threshold,
        ...steps,
        ...(a.becomes === undefined
          ? {}
          : {
              summary: `Change ${leaving.name}'s role to ${a.becomes}: remove them as a signer, then invite them again`
            })
      },
      r.companyKeys
    )
  );

/** Turns an error into a refusal whose words fit what had been handed over by then. */
const stoppedAs = (
  e: unknown,
  handed: Handed,
  notSent: string,
  whyOf: (k: string, v?: Readonly<Record<string, string>>) => Words
): never => {
  if (e instanceof StepRefused || e instanceof ActionStopped) throw e;
  if (e instanceof RemovalRefused) throw new StepRefused(whyOf('refused', { says: said(e) }), codeOfError(e));
  throw new StepRefused(
    whyOf(!handed.over || nothingWasSentBy(e) ? notSent : 'may-be-sent', { says: said(e) }),
    codeOfError(e)
  );
};

/**
 * Carries the removal out, then changes the vault secrets on the company read again and tells the page how each ended;
 * a change that could not start is told as `not-started`, and the step ends by what is left of it.
 */
const carryOutFor =
  (reach: Pick<RemoveSignerReach, 'pause' | 'waitMs' | 'everyMs' | 'afterCarried' | 'beforeCarried'>): CarryOut =>
  async (ctx, r, intent, round, handed, renewed) => {
    const a = askedOf(intent);
    if ('key' in a) throw new StepRefused(a);
    try {
      await reach.beforeCarried(ctx, r, { leaf: a.leaf });
    } catch (e) {
      return stoppedAs(e, handed, 'not-carried', why);
    }
    const out = await onDevice(doorsOf(r, reach, ctx, handed, a.leaf), r, a, leavingOf(round, why), {
      approveOnly: round.chainId,
      carryOnly: true
    });
    if (out.state !== 'done') {
      throw Object.assign(
        new Error(
          "the company's records do not show this removal at the approvals it needs yet, so it was not carried out."
        ),
        { nothingWasSent: true }
      );
    }
    ctx.tell({ rotation: out.rotation?.state ?? 'not-tried' });
    /* The chain has carried the removal out, so nothing here undoes or hides it. */
    const end = await secretsChangedAfter(ctx, reach.afterCarried, renewed, { leaf: a.leaf });
    return { end };
  };

const KIND_WHY: Readonly<Record<string, string>> = { closed: 'carried-out', counted: 'already-counted' };

/** What the window shows of the removal asked: the leaf, and the threshold it leaves the company at. */
const removalShown = (intent: ActIntent): ShownLine[] => {
  const threshold = intent.fields['threshold'] ?? '0';
  return [
    { key: 'act.remove-signer.shown.leaf', values: { leaf: intent.fields['leaf'] ?? '' }, from: 'page' },
    threshold === '0'
      ? { key: 'act.remove-signer.shown.keeps-the-threshold', from: 'page' }
      : { key: 'act.remove-signer.shown.threshold', values: { threshold }, from: 'page' },
    { key: 'act.remove-signer.shown.retirement', from: 'action' },
    { key: 'act.remove-signer.shown.other-changes', from: 'action' },
    { key: 'act.remove-signer.shown.open-runs', from: 'action' },
    { key: 'act.remove-signer.shown.checks', from: 'action' },
    { key: 'act.remove-signer.shown.vault-secrets', from: 'action' }
  ];
};

/**
 * A removal as a kind of the one approval. It must remove exactly the leaf, at the threshold, that the page showed.
 * Before anything is sent, the seat is named from the signers' list this wallet opens.
 */
export function removalKind(
  reach: Pick<RemoveSignerReach, 'pause' | 'waitMs' | 'everyMs' | 'afterCarried' | 'beforeCarried'>
): ProposalKind {
  const kindWhy = (stop: ApprovalStop | string, values?: Readonly<Record<string, string | number>>): Words =>
    why(KIND_WHY[stop] ?? stop, values);
  const kind: ProposalKind = {
    fields: ['leaf'],
    changesTheCompany: true,
    readsFirst: true,
    shown: async (intent): Promise<readonly ShownLine[]> => [
      { key: 'act.remove-signer.shown.proposal', values: { proposal: intent.fields['proposal'] ?? '' }, from: 'page' },
      ...removalShown(intent),
      { key: 'act.remove-signer.shown.named-here', from: 'action' },
      { key: 'act.remove-signer.shown.approve', from: 'action' }
    ],
    check: (intent) => {
      const a = askedOf(intent);
      return 'key' in a ? a : null;
    },
    opened: async (ctx, r, intent) => {
      const a = askedOf(intent);
      if ('key' in a) throw new StepRefused(a);
      const id = intent.fields['proposal']!;
      const doors = doorsOf(r, reach, ctx, { over: false }, a.leaf);
      let governance: RoundChangeOnTheWire | undefined;
      let chainId: string;
      let summary: string;
      try {
        const opened = await openTheRoundHere(
          doors.service,
          r.accountId,
          id,
          r.companyKeys,
          false,
          doors.records,
          doors.leaves,
          false,
          'remove-signer'
        );
        governance = opened.governance;
        chainId = opened.chainId;
        summary = opened.summary;
      } catch (e) {
        if (e instanceof ActionStopped) throw e;
        throw new StepRefused(kindWhy('not-approved', { says: said(e) }), codeOfError(e));
      }
      if (!isAsked(governance, a)) throw new StepRefused(kindWhy('not-as-shown'));
      /* Whose seat it is comes from the company's list of signers as this wallet opened it, never from the page. */
      const { read, confirm, over } = await leavingRead(r, a, kindWhy);
      ctx.show(over);
      /* The name the raising seat filed it under, so a removal raised as a change of role is seen as one. */
      return {
        id,
        chainId,
        read,
        confirm: [...confirm, { key: 'act.remove-signer.confirm.named', values: { summary } }]
      };
    },
    needed: (round, held: AccountGovernance) => Math.max(round.needed ?? 0, held.approvals, held.seatBar),
    approve: async (ctx, r, intent, round, handed) => {
      const a = askedOf(intent);
      if ('key' in a) throw new StepRefused(a);
      try {
        await onDevice(doorsOf(r, reach, ctx, handed, a.leaf), r, a, leavingOf(round, kindWhy), {
          approveOnly: round.chainId,
          stopBeforeCarry: true
        });
      } catch (e) {
        if (e instanceof ApprovalNotOwed || e instanceof WithdrawnWhileSent) throw e;
        stoppedAs(e, handed, 'not-approved', kindWhy);
      }
    },
    stateAt: (atItsBar) => (atItsBar ? REMOVE_SIGNER_STATE.atItsBar : REMOVE_SIGNER_STATE.waiting),
    carry: (here, read, intent) => [
      carryStep(kind, intent, read, here, { key: 'act.remove-signer.step.carry' }, carryOutFor(reach))
    ],
    carries: (intent) => {
      const a = askedOf(intent);
      if ('key' in a) throw new StepRefused(a);
      return { kind: 'removal', move: removed(a.leaf, a.threshold) };
    },
    why: kindWhy
  };
  return kind;
}

/**
 * The act a removal is the first half of. Its `lines` join the removal's one question, and `confirmed` runs once the
 * person says yes.
 */
export interface RemovalWithin {
  readonly lines: () => readonly Words[];
  readonly confirmed: (ctx: StepContext) => Promise<void>;
}

/**
 * The removal action: reads the company, asks the person to confirm whose seat it takes, runs the upkeep, checks and
 * raises the removal, carries it out in the one carry step, and runs the upkeep again.
 */
export function removeSignerAction(reach: RemoveSignerReach, within?: RemovalWithin): ActionDefinition {
  return Object.freeze({
    headline: 'act.remove-signer.headline',
    shown: async (intent: ActIntent): Promise<readonly ShownLine[]> => [
      ...removalShown(intent),
      { key: 'act.remove-signer.shown.raise', from: 'action' as const },
      ...upkeepShown(),
      { key: 'act.remove-signer.shown.nothing-else', from: 'action' as const }
    ],
    checks: [
      { key: 'act.remove-signer.check.seat' },
      { key: 'act.remove-signer.check.chain' },
      { key: 'act.remove-signer.check.vaults' },
      UPKEEP_CHECK
    ],
    check: async (intent) => {
      if (intent.fields['record'] === undefined) return why('not-a-company');
      const a = askedOf(intent);
      return 'key' in a ? a : null;
    },
    steps: (intent) => {
      const kind = removalKind(reach);
      const read = keptReach(
        reach.reachFor ?? ((c: StepContext) => companyReachFor(c, reach.chain(), reach.builder(), (k) => why(k)))
      );
      const here = approving();
      /* The name the person confirmed in the first step, before anything is sent. The raise seals this name. */
      let leaving: Leaving | null = null;
      /*
       * Set when the chain already carried this removal out and nobody finished it. The action then finishes it and
       * raises nothing.
       */
      let finishing = false;
      let finished: StepEnd = 'done';
      const seat: ActionStep = {
        title: { key: 'act.remove-signer.step.seat' },
        run: async (ctx) => {
          const r = await read.at(ctx);
          const a = askedOf(intent);
          if ('key' in a) throw new StepRefused(a);
          finishing = within === undefined && (await removalUnfinishedIn(r, a.leaf));
          if (finishing) {
            await ctx.confirm([
              { key: 'act.remove-signer.confirm.finishing', values: { leaf: a.leaf } },
              { key: 'act.remove-signer.shown.vault-secrets' }
            ]);
            return;
          }
          /* A removal the chain would refuse, or a roster that cannot be read, is refused here, before the person is asked to confirm it. */
          let named: Awaited<ReturnType<typeof leavingRead>>;
          try {
            await refuseARemovalHere(r, a);
            named = await leavingRead(r, a, (k, v) => why(k === 'no-such-seat' ? 'no-such-seat-to-raise' : k, v));
          } catch (e) {
            return stoppedAs(e, { over: false }, 'not-raised', why);
          }
          await ctx.confirm([
            ...(within?.lines() ?? []),
            ...named.confirm,
            ...(await withdrawnBeforeOf(doorsOf(r, reach, ctx, { over: false }, a.leaf), r, a))
          ]);
          await within?.confirmed(ctx);
          leaving = named.read;
        }
      };
      const upkeep = upkeepSteps({ reach: read.at, renew: read.renew }, {});
      const raise: ActionStep = {
        title: { key: 'act.remove-signer.step.raise' },
        run: async (ctx) => {
          const r = await read.at(ctx);
          const a = askedOf(intent);
          if ('key' in a) throw new StepRefused(a);
          const handed: Handed = { over: false };
          if (finishing) {
            try {
              finished = await finishTheRemoval(ctx, read, reach, a.leaf, handed);
            } catch (e) {
              return stoppedAs(e, handed, 'not-finished', why);
            }
            ctx.tell({ state: REMOVE_SIGNER_STATE.carried });
            return 'not-needed';
          }
          let out: RemovalOutcome;
          try {
            if (leaving === null) throw new StepRefused(why('not-read-to-raise'));
            out = await onDevice(doorsOf(r, reach, ctx, handed, a.leaf), r, a, leaving, { stopBeforeCarry: true });
          } catch (e) {
            return stoppedAs(e, handed, 'not-raised', why);
          }
          if (out.round === null)
            throw new StepRefused(
              why('not-raised', { says: 'The company holds no record of the removal raised. Nothing more was sent.' })
            );
          here.round = { id: out.round.id, chainId: String(out.round.chainId).toLowerCase(), read: leaving };
          const now = await onTheChain(r, here.round.chainId);
          const held: AccountGovernance = await r.holders();
          here.standing = now ?? null;
          here.needed = now === undefined ? null : kind.needed(now, held, intent);
          ctx.tell({
            state: out.state === 'ready-to-carry' ? REMOVE_SIGNER_STATE.atItsBar : REMOVE_SIGNER_STATE.waiting,
            ...(now === undefined ? {} : { approvals: now.approvals }),
            ...(here.needed === null ? {} : { needed: here.needed })
          });
        }
      };
      const carrying = carryStep(kind, intent, read, here, { key: 'act.remove-signer.step.carry' }, carryOutFor(reach));
      /* A removal carried out before ends here as its finishing did; only the proposing of it was not needed. */
      const carry: ActionStep = {
        title: carrying.title,
        run: async (ctx) => (finishing ? finished : carrying.run(ctx))
      };
      return [seat, upkeep.first, raise, carry, upkeep.last];
    }
  } satisfies ActionDefinition);
}
