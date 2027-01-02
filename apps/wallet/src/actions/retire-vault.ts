/**
 * Retires a vault from the person's own wallet. The vault itself carries it out, at the company's threshold. Each
 * approving wallet first reads and shows what the vault holds and the runs open on it.
 */
import { readVaultAddress } from 'midnight-identity/profile/company-label';
import type { ActIntent } from 'midnight-identity/profile/request';
import type { Hex } from 'vaults-core/core/crypto.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { nothingWasSentBy } from 'vaults-web-shared/governed-call-on-device.js';
import { governedCallServiceThrough } from 'vaults-web-shared/governed-call-through-the-view.js';
import { depositsInFlight } from 'vaults-web-shared/private-deposit-in-flight.js';
import { ApprovalNotOwed } from 'vaults-web-shared/proposal-approved-on-device.js';
import { seatHereIn } from 'vaults-web-shared/vault-notes-here.js';
import { paymentsInFlight } from 'vaults-web-shared/vault-payment-in-flight.js';
import {
  approveRetireHere,
  carryRetireHere,
  type RetireDoors,
  retireFoundHere,
  type RetireGivesUp,
  retireGivesUpHere,
  type RetireNamed,
  retireRaisedHere,
  RetireRefused
} from 'vaults-web-shared/vault-retire-round.js';
import { VaultStartOwed } from 'vaults-web-shared/vault-start-stops.js';
import type { VaultBuilderClient } from 'vaults-web-shared/vault-worker-client.js';

import { VAULT_CIRCUITS_THE_WALLET_PROVES } from '../chain/account-circuits.js';
import { type CompanyReach, companyReachFor, keptReach } from './company-reach.js';
import {
  type ActionDefinition,
  type ActionStep,
  codeOfError,
  type ShownLine,
  type StepContext,
  StepRefused,
  type Words
} from './definition.js';
import { type Handed, handOverMarked } from './hand-over-in-the-wallet.js';
import { retired } from './holders-moved-here.js';
import { type ApprovalStop, approving, type CarryOut, carryStep, type ProposalKind } from './proposal-kinds.js';
import { ActionStopped } from './run.js';
import type { StartKindsReach } from './start-kinds.js';
import { UPKEEP_CHECK, upkeepShown, upkeepSteps } from './upkeep.js';
import { vaultDoorsFor } from './vault-doors-here.js';
import { vaultCalled } from './vault-named.js';

export interface RetireVaultReach extends StartKindsReach {
  readonly builder: () => VaultBuilderClient;
  /** Stands in for reading the company and this seat, for the tests. */
  readonly reachFor?: (ctx: StepContext) => Promise<CompanyReach>;
}

/** What the page is told the retire got to. */
export const RETIRE_STATE = {
  waiting: 'waiting-for-approvals',
  atItsBar: 'ready-to-carry',
  carried: 'carried-out'
} as const;

const why = (key: string, values?: Readonly<Record<string, string | number>>): Words => ({
  key: `act.retire-vault.why.${key}`,
  ...(values === undefined ? {} : { values })
});
const KIND_WHY: Readonly<Record<string, string>> = { closed: 'carried-out', counted: 'already-counted' };
const kindWhy = (stop: ApprovalStop | string, values?: Readonly<Record<string, string | number>>): Words =>
  why(KIND_WHY[stop] ?? stop, values);
const vaultOf = (intent: ActIntent): Hex | null => {
  const v = readVaultAddress(intent.fields['vault']);
  return v === null ? null : (String(v).toLowerCase() as Hex);
};
const namedOf = (intent: ActIntent): RetireNamed => ({ vault: vaultOf(intent)!, proposal: intent.fields['proposal']! });

/**
 * The doors a retire uses. Each marks `handed` once it hands a call over. `proves` says whether this wallet holds the
 * proving key for a vault circuit.
 */
export function retireDoorsFor(
  ctx: StepContext,
  r: CompanyReach,
  reach: RetireVaultReach,
  handed: Handed
): RetireDoors {
  if (reach.indexerHttp === undefined) {
    throw new StepRefused(
      why('not-raised', { says: 'This wallet does not know the indexer it reads a vault at. Nothing was sent.' })
    );
  }
  const d = vaultDoorsFor(ctx, r, { pause: reach.pause, indexerHttp: reach.indexerHttp });
  const service = governedCallServiceThrough(r.stepView);
  return {
    ...d,
    handOver: handOverMarked(d.handOver, handed),
    proves: (circuit) => VAULT_CIRCUITS_THE_WALLET_PROVES.includes(circuit),
    ...(service.closed === undefined ? {} : { closedSent: service.closed.bind(service) }),
    inFlight: {
      deposits: depositsInFlight(r.onDevice, d.me),
      payments: paymentsInFlight(r.onDevice, d.me),
      seatHere: () => seatHereIn(d.proposals.directory, r.seat.signingSecret)
    }
  };
}

/**
 * Turns a failed retire into the page's words, starting with a capital. After a hand-over, the error's own "Press
 * again" is cut, because the page's line already says it.
 */
const stoppedAs = (e: unknown, handed: Handed, notSent: string): never => {
  if (e instanceof StepRefused || e instanceof ActionStopped) throw e;
  const words = e instanceof VaultStartOwed ? e.why : messageOf(e);
  const sent = !(!handed.over || nothingWasSentBy(e) || e instanceof RetireRefused);
  const said = sent ? words.replace(/\s*Press again\b.*$/su, '') : words;
  const says = said.charAt(0).toUpperCase() + said.slice(1);
  throw new StepRefused(why(sent ? 'may-be-sent' : notSent, { says }), codeOfError(e));
};

/** What every retire shows first, whether it is raised or approved: the vault, what is checked, and what goes ahead of it. */
const retireShown = (intent: ActIntent): readonly ShownLine[] => [
  vaultCalled(intent),
  { key: 'act.retire-vault.shown.checks', from: 'action' }
];

/** One side of what the vault holds, as the confirm line names it. */
const SIDE: Readonly<Record<RetireGivesUp['money']['notes'], string>> = {
  holds: 'holds',
  none: 'none',
  unread: 'unread'
};

/** The lines an approver confirms: what the vault holds on each side and the runs open on it, as this wallet read them. */
const givesUpLines = (up: RetireGivesUp): Words[] => [
  { key: `act.retire-vault.confirm.private.${SIDE[up.money.notes]}` },
  { key: `act.retire-vault.confirm.public.${SIDE[up.money.public]}` },
  up.openRuns === null
    ? { key: 'act.retire-vault.confirm.runs-unread' }
    : { key: 'act.retire-vault.confirm.runs', values: { runs: up.openRuns } }
];

/**
 * A vault's retire as a kind of the one approval: opened from the company's records, made again from its vault and
 * salt, and carried out by the vault itself at the company's threshold.
 */
export function retireVaultKind(reach: RetireVaultReach): ProposalKind {
  const carryOut: CarryOut = (ctx, r, intent, _round, handed) =>
    carryRetireOnce(ctx, r, namedOf(intent), handed, reach);
  const kind: ProposalKind = {
    fields: ['vault'],
    changesTheCompany: true,
    /* What the retire gives up is read by this wallet and confirmed by the person before the approval is sent. */
    readsFirst: true,
    shown: async (intent): Promise<readonly ShownLine[]> => [
      ...retireShown(intent),
      { key: 'act.retire-vault.shown.approve', from: 'action' }
    ],
    check: (intent) => (vaultOf(intent) === null ? why('not-a-vault') : null),
    opened: async (ctx, r, intent) => {
      const handed: Handed = { over: false };
      try {
        const doors = retireDoorsFor(ctx, r, reach, handed);
        const named = namedOf(intent);
        const found = await retireFoundHere(doors, named);
        const up = await retireGivesUpHere(doors, named.vault);
        return { id: found.rec.id, chainId: found.round.chainId, read: up, confirm: givesUpLines(up) };
      } catch (e) {
        return stoppedAs(e, handed, 'not-approved');
      }
    },
    needed: (onChain, held) => Math.max(onChain.needed ?? 0, held.approvals),
    approve: async (ctx, r, intent, _round, handed) => {
      let done: Awaited<ReturnType<typeof approveRetireHere>>;
      try {
        done = await approveRetireHere(retireDoorsFor(ctx, r, reach, handed), namedOf(intent));
      } catch (e) {
        return stoppedAs(e, handed, 'not-approved');
      }
      if (done !== 'approved') throw new ApprovalNotOwed(done === 'counted' ? 'counted' : 'carried-out');
    },
    stateAt: (atItsBar) => (atItsBar ? RETIRE_STATE.atItsBar : RETIRE_STATE.waiting),
    carry: (here, read, intent) => [
      carryStep(kind, intent, read, here, { key: 'act.retire-vault.step.carry' }, carryOut)
    ],
    carries: (intent) => ({ kind: 'retire-vault', move: retired(vaultOf(intent)!), vault: vaultOf(intent)! }),
    why: kindWhy
  };
  return kind;
}

/**
 * Raises a retire from this wallet. The person first confirms what the vault holds. The raise counts as this seat's
 * approval, and the retire is carried out at once when that meets the company's threshold.
 */
export function retireVaultAction(reach: RetireVaultReach): ActionDefinition {
  return Object.freeze({
    headline: 'act.retire-vault.headline',
    shown: async (intent: ActIntent): Promise<readonly ShownLine[]> => [
      ...retireShown(intent),
      { key: 'act.retire-vault.shown.raise', from: 'action' as const },
      ...upkeepShown(),
      { key: 'act.retire-vault.shown.nothing-else', from: 'action' as const }
    ],
    checks: [{ key: 'act.retire-vault.check.on-its-way' }, { key: 'act.retire-vault.check.seat' }, UPKEEP_CHECK],
    check: async (intent) => {
      if (intent.fields['record'] === undefined) return why('not-a-company');
      return vaultOf(intent) === null ? why('not-a-vault') : null;
    },
    steps: (intent) => {
      const kind = retireVaultKind(reach);
      const read = keptReach(
        reach.reachFor ?? ((c: StepContext) => companyReachFor(c, reach.chain(), reach.builder(), (k) => why(k)))
      );
      const here = approving();
      const upkeep = upkeepSteps({ reach: read.at, renew: read.renew }, {});
      /*
       * Raising counts as this seat's approval, so the person confirms what the retire gives up before the upkeep or
       * the raise writes anything.
       */
      const seat: ActionStep = {
        title: { key: 'act.retire-vault.step.seat' },
        run: async (ctx) => {
          const r = await read.at(ctx);
          const handed: Handed = { over: false };
          let lines: Words[];
          try {
            lines = givesUpLines(await retireGivesUpHere(retireDoorsFor(ctx, r, reach, handed), vaultOf(intent)!));
          } catch (e) {
            return stoppedAs(e, handed, 'not-raised');
          }
          await ctx.confirm(lines);
        }
      };
      const raise: ActionStep = {
        title: { key: 'act.retire-vault.step.raise' },
        run: async (ctx) => {
          const r = await read.at(ctx);
          const handed: Handed = { over: false };
          let raised: Awaited<ReturnType<typeof retireRaisedHere>>;
          try {
            const doors = retireDoorsFor(ctx, r, reach, handed);
            raised = await retireRaisedHere(doors, vaultOf(intent)!);
          } catch (e) {
            return stoppedAs(e, handed, 'not-raised');
          }
          if (raised.said !== null) ctx.tell({ said: 'proposal-not-written-down' });
          const { found } = raised;
          here.round = { id: found.rec.id, chainId: found.round.chainId };
          here.standing = found.onChain;
          here.needed = kind.needed(found.onChain, await r.holders(), intent);
          const atItsBar = here.needed !== null && found.onChain.approvals >= here.needed;
          ctx.tell({
            state: atItsBar ? RETIRE_STATE.atItsBar : RETIRE_STATE.waiting,
            approvals: found.onChain.approvals,
            needed: here.needed ?? 0
          });
          /*
           * A retire another signer already raised goes on from here: nothing is sent, and it takes no approval from
           * this seat.
           */
          return handed.over ? 'done' : 'not-needed';
        }
      };
      /* The retire carried out is the one the raise step found, whatever the page named. */
      const carry = carryStep(
        kind,
        intent,
        read,
        here,
        { key: 'act.retire-vault.step.carry' },
        (ctx, r, _intent, round, handed) =>
          carryRetireOnce(ctx, r, { vault: vaultOf(intent)!, proposal: round.id }, handed, reach)
      );
      return [seat, upkeep.first, raise, carry, upkeep.last];
    }
  } satisfies ActionDefinition);
}

/** Carries the retire the company's record names out, or says it waits for approvals; the page is told which. */
async function carryRetireOnce(
  ctx: StepContext,
  r: CompanyReach,
  named: RetireNamed,
  handed: Handed,
  reach: RetireVaultReach
): Promise<void | { readonly state: string }> {
  let out: Awaited<ReturnType<typeof carryRetireHere>>;
  try {
    out = await carryRetireHere(retireDoorsFor(ctx, r, reach, handed), named);
  } catch (e) {
    return stoppedAs(e, handed, 'not-carried');
  }
  if (out.said !== null) ctx.tell({ said: 'proposal-not-written-down' });
  if (out.state === 'waiting') return { state: RETIRE_STATE.waiting };
  return undefined;
}
