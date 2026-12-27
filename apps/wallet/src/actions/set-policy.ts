/** A vault's spending policy, and the approvals any policy change needs, raised from the person's own wallet: checked, filed
 * and raised with the person's seat, and carried out once the chain counts the approvals it needs. */
import type { ActIntent } from 'midnight-identity/profile/request';
import { type Asset, type AssetId, type AssetRegistry, assets as theAssets } from 'vaults-core/core/assets.js';
import { type Hex, HEX64, signingPublicKeyOf } from 'vaults-core/core/crypto.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import {
  POLICY_BANDS,
  type PolicyOpeningOnTheWire,
  policyTermsFromWire,
  policyTermsToWire,
  SPENDING_POLICY_KIND
} from 'vaults-core/midnight/spending-policy-record.js';
import type { GovernedOutcome } from 'vaults-web-shared/company-change-on-device.js';
import { nothingWasSentBy, withCompanyKeys } from 'vaults-web-shared/governed-call-on-device.js';
import { mayFileHere } from 'vaults-web-shared/may-file-here.js';
import { PolicyNotOpenedHere, setSpendingPolicyOnDevice } from 'vaults-web-shared/spending-policy-here.js';
import type { VaultBuilderClient } from 'vaults-web-shared/vault-worker-client.js';

import { type CompanyChain, type CompanyReach, companyReachFor, keptReach } from './company-reach.js';
import {
  type ActionDefinition,
  type ActionStep,
  codeOfError,
  type ShownLine,
  type StepContext,
  StepRefused,
  type Words
} from './definition.js';
import { type Handed } from './hand-over-in-the-wallet.js';
import {
  policyBarKind,
  policyBarOnDevice,
  policyDoorsFor,
  type PolicyKindsReach,
  spendingPolicyKind,
  termsShown
} from './policy-kinds.js';
import { approving, onTheChain, type ProposalKind } from './proposal-kinds.js';
import { ActionStopped } from './run.js';
import { UPKEEP_CHECK, upkeepShown, upkeepSteps } from './upkeep.js';
import { vaultCalled, vaultNameToConfirm } from './vault-named.js';

/** What the two acts need of the wallet beyond the company: the chain, the worker, a pause between reads, the currencies it knows. */
export interface SetPolicyReach extends PolicyKindsReach {
  readonly chain: () => CompanyChain;
  readonly builder: () => VaultBuilderClient;
  /** Stands in for reading the company in a test; the wallet reads it from the saved keys. */
  readonly reachFor?: (ctx: StepContext) => Promise<CompanyReach>;
}

/** The two acts, named as the proposals they raise are sealed. */
export type SetPolicyAct = 'set-spending-policy' | 'set-policy-bar';

/** Where the change stands once raised: waiting for approvals, or at its bar for this wallet to carry out. */
export const SET_POLICY_STATE = { waiting: 'waiting-for-approvals', atItsBar: 'ready-to-carry' } as const;

const said = messageOf;
const WHOLE = /^[1-9][0-9]{0,8}$/u;
const BAND = /^([0-9]{1,39}):([1-9][0-9]{0,8})$/u;
const whyOf =
  (act: SetPolicyAct) =>
  (key: string, values?: Readonly<Record<string, string | number>>): Words => ({
    key: `act.${act}.why.${key}`,
    ...(values === undefined ? {} : { values })
  });

/** A spending policy as the page asks it: the vault, its currency, and four bands written `ceiling:approvals`, checked as the contract takes them. */
interface PolicyAsked {
  readonly vault: string;
  readonly asset: Asset;
  readonly terms: PolicyOpeningOnTheWire['terms'];
}

export const policyAskedOf = (intent: ActIntent, registry: AssetRegistry): PolicyAsked | Words => {
  const f = intent.fields;
  const why = whyOf('set-spending-policy');
  const vault = (f['vault'] ?? '').toLowerCase();
  const asset = registry.find((f['token'] ?? '') as AssetId);
  if (asset === null) return why('not-a-known-currency');
  const bands = (f['bands'] ?? '').split(',').map((b) => BAND.exec(b));
  if (!HEX64.test(vault) || bands.length !== POLICY_BANDS || bands.some((m) => m === null)) return why('not-a-policy');
  try {
    const terms = policyTermsToWire(
      policyTermsFromWire({
        bands: bands.map((m) => ({ ceiling: m![1]!, approvals: m![2]! })),
        periodLimit: f['periodLimit'],
        periodStart: f['periodStart'],
        periodLength: f['periodLength']
      })
    );
    termsShown(terms, asset);
    return { vault, asset, terms };
  } catch (e) {
    if (e instanceof PolicyNotOpenedHere || e instanceof StepRefused) return why('not-a-policy');
    throw e;
  }
};

const barAskedOf = (intent: ActIntent): number | Words =>
  WHOLE.test(intent.fields['bar'] ?? '') ? Number(intent.fields['bar']) : whyOf('set-policy-bar')('not-a-bar');

/** Refuses a spending policy from a seat whose role may not set one, or that the company's directory does not hold or
 * believe. Asked before anything is filed and again before each send, when `after` says what may already stand. */
const mayRaiseAPolicyHere = async (r: CompanyReach, after?: Handed): Promise<void> => {
  const directory = r.judges.directoryHereFor(r.accountId, r.label, r.account, r.companyKeys, r.roster);
  const no = await mayFileHere(directory, signingPublicKeyOf(r.seat.signingSecret as Hex), SPENDING_POLICY_KIND);
  if (no === null) return;
  const why = whyOf('set-spending-policy');
  if (after !== undefined)
    throw new StepRefused(why(after.over ? 'may-not-set-after-sending' : 'may-not-set-after-filing'));
  throw new StepRefused(
    why(no.why === 'role' ? 'may-not-set' : no.why === 'no-seat' ? 'seat-not-in-directory' : 'seat-not-believed')
  );
};

/**
 * Refuses a spending policy for a vault the company's account on the chain has not adopted, as this wallet reads the
 * account: the chain would never carry it out. Nothing is filed or raised.
 */
const refuseAVaultNotAdopted = async (r: CompanyReach, vault: string): Promise<void> => {
  const adopted = (await r.holders()).adoptedVaults.some((v) => v.toLowerCase() === vault);
  if (!adopted) throw new StepRefused(whyOf('set-spending-policy')('not-adopted'));
};

/** A refusal of the shared code's, or one that stopped after something was handed over to be sent, in this act's words. */
const stoppedAs = (e: unknown, handed: Handed, why: ReturnType<typeof whyOf>): never => {
  if (e instanceof StepRefused || e instanceof ActionStopped) throw e;
  if (e instanceof PolicyNotOpenedHere) throw new StepRefused(why('refused', { says: said(e) }), codeOfError(e));
  throw new StepRefused(
    why(!handed.over || nothingWasSentBy(e) ? 'not-raised' : 'may-be-sent', { says: said(e) }),
    codeOfError(e)
  );
};

/** The raise itself, through the shared code, stopped before the carrying out; a policy is filed as this seat's version first. */
const raisedHere = async (
  act: SetPolicyAct,
  reach: SetPolicyReach,
  ctx: StepContext,
  r: CompanyReach,
  intent: ActIntent,
  handed: Handed
): Promise<GovernedOutcome> => {
  const why = whyOf(act);
  if (act === 'set-policy-bar') {
    const bar = barAskedOf(intent);
    if (typeof bar !== 'number') throw new StepRefused(bar);
    const seats = (await r.holders()).seats.length;
    if (bar > seats) throw new StepRefused(why('too-many', { bar, seats }));
    return policyBarOnDevice(reach, ctx, r, bar, handed, { stopBeforeCarry: true });
  }
  const a = policyAskedOf(intent, reach.assets ?? theAssets);
  if ('key' in a) throw new StepRefused(a);
  await mayRaiseAPolicyHere(r);
  await refuseAVaultNotAdopted(r, a.vault);
  return setSpendingPolicyOnDevice(
    policyDoorsFor(r, reach, ctx, handed, { files: true }),
    withCompanyKeys(
      {
        vault: a.vault,
        asset: a.asset.code,
        terms: a.terms,
        stopBeforeCarry: true,
        before: () => mayRaiseAPolicyHere(r, handed)
      },
      r.companyKeys
    )
  );
};

/** One change of policy: read, the owed upkeep, checked and raised, carried out at its approvals as an approval carries it
 * (`spendingPolicyKind`, `policyBarKind`) with the terms read back from the records, and the anchor. */
export function setPolicyAction(reach: SetPolicyReach, act: SetPolicyAct): ActionDefinition {
  const why = whyOf(act);
  const asked = (intent: ActIntent): Words | null => {
    const a = act === 'set-policy-bar' ? barAskedOf(intent) : policyAskedOf(intent, reach.assets ?? theAssets);
    return typeof a === 'object' && 'key' in a ? a : null;
  };
  return Object.freeze({
    headline: `act.${act}.headline`,
    shown: async (intent: ActIntent): Promise<readonly ShownLine[]> => [
      ...shownAsked(act, intent, reach.assets ?? theAssets),
      { key: `act.${act}.shown.checks`, from: 'action' as const },
      { key: `act.${act}.shown.raise`, from: 'action' as const },
      { key: `act.${act}.shown.public`, from: 'action' as const },
      ...upkeepShown(),
      { key: `act.${act}.shown.nothing-else`, from: 'action' as const }
    ],
    checks: [{ key: `act.${act}.check.seat` }, { key: `act.${act}.check.change` }, UPKEEP_CHECK],
    check: async (intent) => ((intent.fields['record'] ?? '') === '' ? why('not-a-company') : asked(intent)),
    steps: (intent) => {
      const kind: ProposalKind = act === 'set-policy-bar' ? policyBarKind(reach) : spendingPolicyKind(reach);
      const read = keptReach(
        reach.reachFor ?? ((c: StepContext) => companyReachFor(c, reach.chain(), reach.builder(), (k) => why(k)))
      );
      const here = approving();
      let filed: ActIntent = intent;
      const seat: ActionStep = {
        title: { key: `act.${act}.step.seat` },
        run: async (ctx) => {
          const r = await read.at(ctx);
          const { vault } = intent.fields;
          const lines = vault === undefined ? [] : await vaultNameToConfirm(r, vault, intent);
          if (lines.length > 0) await ctx.confirm(lines);
        }
      };
      const upkeep = upkeepSteps({ reach: read.at, renew: read.renew }, {});
      const raise: ActionStep = {
        title: { key: `act.${act}.step.raise` },
        run: async (ctx) => {
          const r = await read.at(ctx);
          const no = asked(intent);
          if (no !== null) throw new StepRefused(no);
          const handed: Handed = { over: false };
          let out: GovernedOutcome;
          try {
            out = await raisedHere(act, reach, ctx, r, intent, handed);
          } catch (e) {
            return stoppedAs(e, handed, why);
          }
          if (out.round === null)
            throw new StepRefused(
              why('not-raised', { says: 'The company holds no record of the proposal raised. Nothing more was sent.' })
            );
          filed = { ...intent, fields: { ...intent.fields, proposal: out.round.id } } as ActIntent;
          here.round = { id: out.round.id, chainId: String(out.round.chainId).toLowerCase() };
          if (act === 'set-spending-policy')
            here.round = { ...here.round, read: await readBack(ctx, kind, r, filed, why) };
          const now = await onTheChain(r, here.round.chainId);
          here.standing = now ?? null;
          here.needed = now === undefined ? null : kind.needed(now, await r.holders(), filed);
          ctx.tell({
            state: out.state === 'ready-to-carry' ? SET_POLICY_STATE.atItsBar : SET_POLICY_STATE.waiting,
            proposal: out.round.id,
            ...(now === undefined ? {} : { approvals: now.approvals }),
            ...(here.needed === null ? {} : { needed: here.needed })
          });
        }
      };
      const carry: ActionStep = {
        title: { key: `act.${act}.step.carry` },
        run: async (ctx) => {
          return here.round === null ? 'not-needed' : kind.carry!(here, read, filed)[0]!.run(ctx);
        }
      };
      return [seat, upkeep.first, raise, carry, upkeep.last];
    }
  } satisfies ActionDefinition);
}

/** The policy just raised, read back from the company's records with this seat's keys, as an approval reads it. */
async function readBack(
  ctx: StepContext,
  kind: ProposalKind,
  r: CompanyReach,
  filed: ActIntent,
  why: ReturnType<typeof whyOf>
): Promise<unknown> {
  try {
    return (await kind.opened(ctx, r, filed)).read;
  } catch (e) {
    if (e instanceof ActionStopped) throw e;
    throw new StepRefused(why('raised-not-read', { proposal: filed.fields['proposal'] ?? '' }), codeOfError(e));
  }
}

/** What the page asks, as this wallet shows it before the passkey: the change and its terms in the currency's own units. */
function shownAsked(act: SetPolicyAct, intent: ActIntent, registry: AssetRegistry): ShownLine[] {
  if (act === 'set-policy-bar') {
    const bar = intent.fields['bar'] ?? '';
    return [
      { key: 'act.approve-policy.shown.bar', values: { bar }, from: 'page' },
      { key: 'act.approve-policy.shown.bar-every-signer', values: { bar }, from: 'action' },
      { key: 'act.approve-policy.shown.bar-below-a-band', from: 'action' }
    ];
  }
  const a = policyAskedOf(intent, registry);
  if ('key' in a) return [{ key: 'act.set-spending-policy.shown.not-a-policy', from: 'page' }];
  return [
    vaultCalled(intent, true),
    { key: 'act.set-spending-policy.shown.policy', values: { token: a.asset.symbol }, from: 'page' },
    ...termsShown(a.terms, a.asset).map((l): ShownLine => ({ ...l, from: 'page' }))
  ];
}
