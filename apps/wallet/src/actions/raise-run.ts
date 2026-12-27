import type { ActIntent } from 'midnight-identity/profile/request';
import { type AssetRegistry, assets as theAssets, formatAmount } from 'vaults-core/core/assets.js';
import { fromHex, type Hex, randomBytes, signingPublicKeyOf, toHex } from 'vaults-core/core/crypto.js';
import { legChoiceOf, legEmployees, legOf, listOfRun } from 'vaults-core/core/run-legs.js';
import type { PayrollRun } from 'vaults-core/core/types.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { buildRetryRun, buildRun, rootOfPayments } from 'vaults-core/midnight/payout-tree.js';
import type { RecordReadAt } from 'vaults-web-shared/company-view.js';
import {
  nothingWasSentBy,
  type RoundOnThePage,
  theRoundAsked,
  withCompanyKeys
} from 'vaults-web-shared/governed-call-on-device.js';
import { governedCallServiceThrough } from 'vaults-web-shared/governed-call-through-the-view.js';
import { serviceNotReached } from 'vaults-web-shared/hand-over.js';
import type { LegRaiseDoors } from 'vaults-web-shared/leg-raise-doors.js';
import { payrollRoundsHere } from 'vaults-web-shared/payroll-rounds-here.js';
import {
  raiseRetryOnDevice,
  raiseRunOnDevice,
  sendRaiseFromDevice,
  sendRetryFromDevice
} from 'vaults-web-shared/payroll-run-on-device.js';
import { ApprovalNotOwed, approveOnDevice } from 'vaults-web-shared/proposal-approved-on-device.js';
import { openTheRoundHere } from 'vaults-web-shared/round-opened-here.js';
import {
  drawnFromIn,
  fileRunDrawnHere,
  type RunDrawDoors,
  runDrawnHere,
  samePeopleAsDrawn
} from 'vaults-web-shared/run-drawn-here.js';
import { keptRunHere, proposalsListedHere } from 'vaults-web-shared/run-rebuilt-here.js';

import { enteredFor } from './company-doors-of-the-step.js';
import { type CompanyReach, companyReachFor, keptReach, RECORDS_UNREACHED } from './company-reach.js';
import {
  companyRecordsFor,
  type CompanyRecordsInTheWallet,
  type PureCircuits,
  pureCircuits
} from './company-records-in-the-wallet.js';
import {
  type ActionDefinition,
  type ActionStep,
  type ShownLine,
  type StepContext,
  StepRefused,
  type Words
} from './definition.js';
import { type Handed } from './hand-over-in-the-wallet.js';
import { oneOffNeeded, type OneOffPaymentReach } from './one-off-payment.js';
import { governedDoorsFor, raiseDoorsFor } from './one-off-payment-doors.js';
import { type ApprovalStop, onTheChain, type ProposalKind } from './proposal-kinds.js';
import { saidWhetherProposingApproves } from './proposing-approves.js';
import { ActionStopped } from './run.js';
import {
  FORMS,
  isShown,
  partOf,
  raiseRunWhy,
  type RunAsked,
  runAskedOf,
  runNotAsShown,
  type RunShown,
  runShownLines,
  runShownOf,
  SECONDS,
  windowOpenRefusal
} from './run-shown.js';
import { UPKEEP_CHECK, upkeepShown, upkeepSteps } from './upkeep.js';
import { vaultCalled } from './vault-named.js';

/*
 * A payroll run raised in the wallet in one window and one passkey: drawn here when the page names none and confirmed, then
 * raised (or a written-down proposal sent again) only when it pays exactly what was shown, its window opening after now.
 */

/** What a payroll run raised in the wallet may reach beyond the one-off payment's doors. */
export type RaiseRunReach = OneOffPaymentReach & {
  readonly reachFor?: (ctx: StepContext) => Promise<CompanyReach>;
};

const said = (e: unknown): string => messageOf(e).replace(/\.\s*$/u, '');

export const RAISE_RUN_STATE = { raised: 'raised' } as const;

/** The doors a run is raised through: the one-off's raise doors, the one records door, a fresh salt for every raise, and the account's own circuits. */
export function raiseRunDoorsFor(
  ctx: StepContext,
  r: CompanyReach,
  reach: RaiseRunReach,
  records: CompanyRecordsInTheWallet,
  pure: PureCircuits,
  handed: Handed
): LegRaiseDoors {
  const base = raiseDoorsFor(ctx, r, reach, records, pure, handed);
  return {
    ...base,
    records,
    filing: {
      ...base.filing,
      salt: () => toHex(randomBytes(32)),
      newId: () => {
        const id = base.filing.newId();
        ctx.tell({ proposal: id });
        return id;
      }
    },
    company: { account: r.account, label: r.label },
    runs: {
      detailsOf: pure.details,
      buildRun,
      buildRetryRun,
      rootOfPayments,
      runPayload: pure.account.runPayload,
      proposalIdOf: pure.account.proposalIdOf,
      retrySaltOf: pure.account.retrySaltOf,
      noVault: pure.account.noVault
    }
  };
}

/**
 * The doors a run is drawn and filed through: the company's records as this wallet reads them, sealed under the company key
 * in the step's view, and this seat's filing key, so the run read back is checked as this seat's own filing.
 */
const drawnHere = (
  r: CompanyReach,
  reach: RaiseRunReach,
  records: CompanyRecordsInTheWallet
): { readonly doors: RunDrawDoors; readonly filer: string } => ({
  doors: withCompanyKeys(
    {
      view: r.stepView,
      accountId: r.accountId,
      keyEpoch: r.companyKeys.epoch,
      signingSecret: r.seat.signingSecret as Hex,
      company: { account: r.account, label: r.label },
      records,
      by: r.leaf,
      registry: reach.assets ?? theAssets,
      now: () => new Date(reach.now()).toISOString(),
      entered: enteredFor(r)
    },
    r.companyKeys
  ),
  filer: signingPublicKeyOf(r.seat.signingSecret as Hex).toLowerCase()
});

/** A run drawn in the window, not yet filed, and what the person confirmed of it: the leg the page asked for, with the people and total the draw gave it. */
interface DrawnAndConfirmed {
  readonly run: PayrollRun;
  readonly shown: RunShown;
  /** The people's or vendors' records the draw read, at the versions it read them: the filing stops if any changed since. */
  readonly drawnFrom: readonly RecordReadAt[];
}

/**
 * What the person confirms of a run drawn in the window, in plain lines: the run, its list, month, vault, currency, form,
 * people and total, those in other legs, each person set aside and why, the window, and what Confirm and Stop do.
 */
const drawnLines = (
  run: PayrollRun,
  shown: RunShown & Pick<RunAsked, 'opensAt' | 'closesAt'>,
  registry: AssetRegistry,
  vault: Words
): Words[] => {
  const asset = registry.find(shown.asset);
  const privately = shown.form === 'shielded';
  const others = run.employees.length - shown.payees;
  return [
    { key: 'act.raise-run.confirm.drawn', values: { run: run.id } },
    { key: shown.list === 'vendors' ? 'act.raise-run.confirm.list-vendors' : 'act.raise-run.confirm.list-employees' },
    { key: 'act.raise-run.confirm.period', values: { period: shown.period } },
    vault,
    asset === null
      ? {
          key: privately ? 'act.raise-run.confirm.token-raw-private' : 'act.raise-run.confirm.token-raw-public',
          values: { token: shown.asset }
        }
      : {
          key: privately ? 'act.raise-run.confirm.token-private' : 'act.raise-run.confirm.token-public',
          values: { symbol: asset.symbol }
        },
    { key: 'act.raise-run.confirm.payees', values: { payees: shown.payees } },
    asset === null
      ? { key: 'act.raise-run.confirm.total-raw', values: { total: shown.total.toString(), token: shown.asset } }
      : {
          key: 'act.raise-run.confirm.total',
          values: { shown: formatAmount(shown.total, asset), symbol: asset.symbol }
        },
    ...(others > 0 ? [{ key: 'act.raise-run.confirm.others', values: { others } }] : []),
    ...(run.skips?.people ?? []).map((p) => ({
      key: 'act.raise-run.confirm.set-aside',
      values: { name: p.name, why: p.waiting }
    })),
    ...(shown.opensAt === undefined || shown.closesAt === undefined
      ? []
      : [
          {
            key: 'act.raise-run.confirm.window',
            values: {
              opensAt: new Date(Number(shown.opensAt) * 1000).toISOString(),
              closesAt: new Date(Number(shown.closesAt) * 1000).toISOString()
            }
          }
        ]),
    { key: 'act.raise-run.confirm.ask' }
  ];
};

const refusedAfter = (e: unknown, handed: Handed): never => {
  if (e instanceof StepRefused || e instanceof ActionStopped) throw e;
  throw new StepRefused(
    raiseRunWhy(!handed.over || nothingWasSentBy(e) ? 'not-raised' : 'raise-may-be-sent', { says: said(e) })
  );
};

/** The approvals the run's vault needs read from the chain, or null when the chain does not hold it yet. */
const neededOnTheChain = async (
  r: CompanyReach,
  chainId: string,
  vault: string
): Promise<{ approvals: number; needed: number | null } | null> => {
  const now = await onTheChain(r, chainId.toLowerCase());
  if (now === undefined || now.held === 'never') return null;
  return { approvals: now.approvals, needed: oneOffNeeded(now, await r.holders(), vault) };
};

export function raiseRunAction(reach: RaiseRunReach): ActionDefinition {
  const registry = reach.assets ?? theAssets;
  return Object.freeze({
    headline: 'act.raise-run.headline',
    shown: async (intent: ActIntent): Promise<readonly ShownLine[]> => {
      const f = intent.fields;
      return [
        ...(f['proposal'] === undefined
          ? []
          : [{ key: 'act.raise-run.shown.resend', values: { proposal: f['proposal'] }, from: 'page' as const }]),
        ...runShownLines(intent, registry, 'act.raise-run.shown', f['run'] === undefined),
        ...(f['opensAt'] === undefined ||
        f['closesAt'] === undefined ||
        !SECONDS.test(f['opensAt']) ||
        !SECONDS.test(f['closesAt'])
          ? []
          : [
              {
                key: 'act.raise-run.shown.window',
                from: 'page' as const,
                values: {
                  opensAt: new Date(Number(f['opensAt']) * 1000).toISOString(),
                  closesAt: new Date(Number(f['closesAt']) * 1000).toISOString()
                }
              }
            ]),
        ...(f['indices'] === undefined ? [] : [{ key: 'act.raise-run.shown.retry', from: 'action' as const }]),
        ...(f['indices'] !== undefined && FORMS[f['form'] ?? ''] === 'unshielded'
          ? [{ key: 'act.raise-run.shown.public-again', from: 'action' as const }]
          : []),
        ...(f['run'] === undefined
          ? [{ key: 'act.raise-run.shown.draw', from: 'action' as const }]
          : [{ key: 'act.raise-run.shown.matched', from: 'action' as const }]),
        { key: 'act.raise-run.shown.raise', from: 'action' as const },
        ...upkeepShown(),
        { key: 'act.raise-run.shown.nothing-else', from: 'action' as const }
      ];
    },
    checks: [
      { key: 'act.raise-run.check.seat' },
      { key: 'act.raise-run.check.run' },
      { key: 'act.raise-run.check.window' },
      { key: 'act.raise-run.check.vault' },
      UPKEEP_CHECK
    ],
    check: async (intent) => {
      if (intent.fields['record'] === undefined) return raiseRunWhy('not-a-company');
      const asked = runAskedOf(intent);
      if ('key' in asked) return asked;
      return asked.opensAt === undefined ? null : windowOpenRefusal(asked.opensAt, reach.now());
    },
    steps: (intent) => {
      const read = keptReach(
        reach.reachFor ??
          ((c: StepContext) => companyReachFor(c, reach.chain(), reach.builder(), (k) => raiseRunWhy(k)))
      );
      /* The run drawn and confirmed in the seat step, before anything is sent or filed; null when the page names the run. */
      let drawn: DrawnAndConfirmed | null = null;
      const seat: ActionStep = {
        title: {
          key: intent.fields['run'] === undefined ? 'act.raise-run.step.seat-and-confirm' : 'act.raise-run.step.seat'
        },
        run: async (ctx) => {
          const r = await read.at(ctx);
          saidWhetherProposingApproves(ctx, r.seat, intent);
          const asked = runAskedOf(intent);
          if ('key' in asked) throw new StepRefused(asked);
          if (isShown(asked)) return;
          const early = asked.opensAt === undefined ? null : windowOpenRefusal(asked.opensAt, reach.now());
          if (early !== null) throw new StepRefused(early);
          let here: DrawnAndConfirmed;
          try {
            const records = companyRecordsFor(r, reach, await pureCircuits());
            const run = await runDrawnHere(drawnHere(r, reach, records).doors, {
              period: asked.period,
              list: asked.list
            });
            const people = legEmployees(
              run,
              legOf(run, legChoiceOf({ asset: asked.asset, form: asked.form }), registry)
            );
            const shown: RunShown = {
              ...asked,
              run: run.id,
              payees: people.length,
              total: people.reduce((a, e) => a + e.amount, 0n)
            };
            const differs = runNotAsShown(run, { people, retry: false }, shown);
            if (differs !== null) throw new StepRefused(raiseRunWhy('not-as-shown', { says: differs }));
            here = { run, shown, drawnFrom: drawnFromIn(r.stepView.current(), listOfRun(run)) };
          } catch (e) {
            return refusedAfter(e, { over: false });
          }
          await ctx.confirm(
            drawnLines(
              here.run,
              { ...here.shown, opensAt: asked.opensAt, closesAt: asked.closesAt },
              registry,
              vaultCalled(intent)
            )
          );
          drawn = here;
        }
      };
      const upkeep = upkeepSteps({ reach: read.at, renew: read.renew }, {});
      const raise: ActionStep = {
        title: { key: 'act.raise-run.step.raise' },
        run: async (ctx) => {
          const r = await read.at(ctx);
          const fromThePage = runAskedOf(intent);
          if ('key' in fromThePage) throw new StepRefused(fromThePage);
          /* A run to draw is raised only as the person confirmed it in the seat step; nothing else is ever raised in its place. */
          const asked: (RunShown & RunAsked) | null =
            drawn !== null ? { ...fromThePage, ...drawn.shown } : isShown(fromThePage) ? fromThePage : null;
          if (asked === null) throw new ActionStopped('step-failed');
          const early = asked.opensAt === undefined ? null : windowOpenRefusal(asked.opensAt, reach.now());
          if (early !== null) throw new StepRefused(early);
          const handed: Handed = { over: false };
          let round: RoundOnThePage;
          try {
            const pure = await pureCircuits();
            const records = companyRecordsFor(r, reach, pure);
            const drawing = drawn === null ? null : drawnHere(r, reach, records);
            const runId =
              drawn === null || drawing === null
                ? asked.run!
                : (await fileRunDrawnHere(drawing.doors, drawn.run, drawn.drawnFrom)).id;
            ctx.tell({ run: runId, ...(asked.proposal === undefined ? {} : { proposal: asked.proposal }) });
            const { sealed, run } = await keptRunHere(records, r.accountId, runId, r.companyKeys);
            /* A run drawn here is raised only as this seat filed it and the person confirmed it: the same people, each at the same pay. */
            if (drawn !== null && drawing !== null) {
              if (sealed.filedBy?.publicKey.toLowerCase() !== drawing.filer) {
                throw new StepRefused(
                  raiseRunWhy('not-as-shown', {
                    says: "the company's records hold it as filed by another seat than yours"
                  })
                );
              }
              if (!samePeopleAsDrawn(run, drawn.run))
                throw new StepRefused(
                  raiseRunWhy('not-as-shown', { says: 'it pays other people than the run you confirmed' })
                );
            }
            const leg = legOf(run, legChoiceOf({ asset: asked.asset, form: asked.form }), registry);
            const part = partOf(run, leg, asked);
            if (typeof part === 'string') throw new StepRefused(raiseRunWhy('not-as-shown', { says: part }));
            const differs = runNotAsShown(run, part, asked);
            if (differs !== null) throw new StepRefused(raiseRunWhy('not-as-shown', { says: differs }));
            if (asked.proposal !== undefined && part.opensAt !== undefined) {
              const opened = windowOpenRefusal(part.opensAt, reach.now());
              if (opened !== null) throw new StepRefused(opened);
            }
            const doors = raiseRunDoorsFor(ctx, r, reach, records, pure, handed);
            const which = withCompanyKeys({ runId, asset: asked.asset, form: asked.form }, r.companyKeys);
            const window = { vault: asked.vault, opensAt: String(asked.opensAt), closesAt: String(asked.closesAt) };
            round =
              asked.proposal !== undefined
                ? await (part.retry
                    ? sendRetryFromDevice(doors, { ...which, proposalId: asked.proposal })
                    : sendRaiseFromDevice(doors, which))
                : asked.indices !== undefined
                  ? await raiseRetryOnDevice(doors, { ...which, ...window, indices: asked.indices })
                  : await raiseRunOnDevice(doors, { ...which, ...window });
          } catch (e) {
            return refusedAfter(e, handed);
          }
          const standing = await neededOnTheChain(r, round.chainId, asked.vault);
          ctx.tell({
            state: RAISE_RUN_STATE.raised,
            proposal: round.id,
            ...(standing === null
              ? {}
              : { approvals: standing.approvals, ...(standing.needed === null ? {} : { needed: standing.needed }) })
          });
        }
      };
      return [seat, upkeep.first, raise, upkeep.last];
    }
  } satisfies ActionDefinition);
}

const payrollWhy = (stop: ApprovalStop | string, values?: Readonly<Record<string, string | number>>): Words => {
  const key =
    (
      {
        closed: 'run-closed',
        paid: 'run-paid',
        expired: 'run-over',
        counted: 'run-already-counted',
        'not-raised': 'run-not-raised',
        'not-carried': 'not-approved'
      } as Record<string, string>
    )[stop] ?? stop;
  return { key: `act.approve-proposal.why.${key}`, ...(values === undefined ? {} : { values }) };
};

/**
 * A payroll run approved in the wallet (`approve-proposal`, kind `payroll`): found among the rounds this wallet opens and
 * approved only when its leg or retry pays exactly what the page showed (`approveOnDevice`); `pay-run` carries it out.
 */
export function payrollKind(reach: RaiseRunReach): ProposalKind {
  const registry = reach.assets ?? theAssets;
  /* The vault each proposal opened here pays from, as its own sealed record names it and its chain identity binds it: the bar is that vault's. */
  const vaultOf = new Map<string, string>();
  return {
    fields: ['period', 'vault', 'token', 'form', 'payees', 'total'],
    changesTheCompany: false,
    shown: async (intent) => [
      {
        key: 'act.raise-run.shown.resend',
        values: { proposal: intent.fields['proposal'] ?? '' },
        from: 'page' as const
      },
      ...runShownLines(intent, registry, 'act.raise-run.shown'),
      { key: 'act.approve-proposal.shown.run-matched', from: 'action' as const },
      { key: 'act.approve-proposal.shown.run-approve', from: 'action' as const }
    ],
    check: (intent) => {
      const shown = runShownOf(intent);
      return 'key' in shown ? payrollWhy('not-a-run', shown.values) : null;
    },
    opened: async (_ctx, r, intent) => {
      const shown = runShownOf(intent);
      if ('key' in shown) throw new StepRefused(payrollWhy('not-a-run', shown.values));
      const named = intent.fields['proposal']!;
      try {
        const pure = await pureCircuits();
        const records = companyRecordsFor(r, reach, pure);
        const rounds = payrollRoundsHere(await proposalsListedHere(records), r.accountId, r.companyKeys, {
          identity: records.roundIdentity,
          nowInSeconds: BigInt(Math.floor(reach.now() / 1000))
        });
        const round = rounds.find((x) => x.id === named);
        if (round === undefined)
          throw new StepRefused(
            payrollWhy('not-a-run', {
              says: 'the company holds no payroll proposal by that name that this wallet can open'
            })
          );
        if (round.asset.toLowerCase() !== shown.asset.toLowerCase() || (round.form ?? 'shielded') !== shown.form) {
          throw new StepRefused(payrollWhy('not-as-shown', { says: 'it pays in another currency or form' }));
        }
        const { run } = await keptRunHere(records, r.accountId, round.runId, r.companyKeys);
        const leg = legOf(run, legChoiceOf({ asset: round.asset, form: round.form ?? 'shielded' }), registry);
        const part = partOf(run, leg, { proposal: named });
        if (typeof part === 'string') throw new StepRefused(payrollWhy('not-as-shown', { says: part }));
        const differs = runNotAsShown(run, part, shown);
        if (differs !== null) throw new StepRefused(payrollWhy('not-as-shown', { says: differs }));
        const vault = await proposalsVaultHere(r, records, pure, named, round.chainId);
        if (vault !== shown.vault.toLowerCase() || (part.vault !== undefined && vault !== part.vault.toLowerCase())) {
          throw new StepRefused(
            payrollWhy('not-as-shown', { says: 'the proposal pays from another vault than its run names' })
          );
        }
        vaultOf.set(named, vault);
        return { id: named, chainId: round.chainId };
      } catch (e) {
        if (e instanceof StepRefused || e instanceof ActionStopped) throw e;
        if (serviceNotReached(e)) throw new StepRefused(RECORDS_UNREACHED);
        throw new StepRefused(payrollWhy('not-a-run', { says: said(e) }));
      }
    },
    needed: (round, held, intent) => {
      const vault = vaultOf.get(intent.fields['proposal'] ?? '');
      return vault === undefined ? null : oneOffNeeded(round, held, vault);
    },
    approve: async (ctx, r, _intent, round, handed) => {
      const records = companyRecordsFor(r, reach, await pureCircuits());
      try {
        const served = theRoundAsked(
          await governedCallServiceThrough(r.stepView).standing(round.id),
          round.id,
          round.chainId
        );
        await approveOnDevice(
          governedDoorsFor(ctx, r, reach, records, handed),
          withCompanyKeys({ round: { ...served, id: round.id, chainId: round.chainId } }, r.companyKeys)
        );
      } catch (e) {
        if (e instanceof ApprovalNotOwed || e instanceof StepRefused || e instanceof ActionStopped) throw e;
        throw new StepRefused(
          payrollWhy(!handed.over || nothingWasSentBy(e) ? 'not-approved' : 'may-be-sent', { says: said(e) })
        );
      }
    },
    stateAt: (atItsBar, approvedNow) => (atItsBar ? 'ready-to-pay' : approvedNow ? 'approved' : null),
    why: payrollWhy
  };
}

/**
 * The vault a payroll proposal pays from, as its own record names it (`openTheRoundHere`), refused unless its chain
 * identity is the one that vault, its payload and its salt make: the chain pays from this vault, whatever the run says.
 */
async function proposalsVaultHere(
  r: CompanyReach,
  records: CompanyRecordsInTheWallet,
  pure: PureCircuits,
  proposal: string,
  chainId: string
): Promise<string> {
  const opened = await openTheRoundHere(
    governedCallServiceThrough(r.stepView),
    r.accountId,
    proposal,
    r.companyKeys,
    false,
    records,
    r.judges.leavesFor(r.account)
  );
  const made = toHex(
    pure.account.proposalIdOf(fromHex(opened.digest as Hex), fromHex(opened.vault as Hex), fromHex(opened.salt as Hex))
  ).toLowerCase();
  if (opened.chainId.toLowerCase() !== chainId.toLowerCase() || made !== chainId.toLowerCase()) {
    throw new StepRefused(
      payrollWhy('not-as-shown', { says: 'its identity on the chain is not the one its vault, payload and salt make' })
    );
  }
  return opened.vault.toLowerCase();
}
