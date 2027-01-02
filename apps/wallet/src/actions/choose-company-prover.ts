/**
 * Files where the company's payments are proved, chosen by one admin alone: on each person's device, at the company's own
 * proof server, or at a hosted service. It ends done only once the choice in force, as recorded, is the one made here.
 */
import type { ActIntent } from 'midnight-identity/profile/request';
import { canonical, type Hex, signingPublicKeyOf } from 'vaults-core/core/crypto.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import {
  COMPANY_PROVER_RECORD,
  type CompanyProver,
  companyProverOf,
  provingServiceNamed,
  sealCompanyProver
} from 'vaults-core/midnight/company-prover-record.js';
import { serviceAddressRefusal } from 'vaults-core/midnight/company-service-record.js';
import { companyRecordEntry } from 'vaults-core/midnight/record-manifest.js';
import { CompanyKeyBeingChanged } from 'vaults-web-shared/company-key-here.js';
import { companyProverHere, type NextProverVersion, PROVER_STATE } from 'vaults-web-shared/company-prover-here.js';
import { mayFileHere } from 'vaults-web-shared/may-file-here.js';
import { readersIn } from 'vaults-web-shared/vault-page-doors.js';
import type { VaultBuilderClient } from 'vaults-web-shared/vault-worker-client.js';

import { chainTimeOf } from './chain-time.js';
import { type CompanyChain, type CompanyReach, companyReachFor, keptReach } from './company-reach.js';
import { companyRecordFiledHere } from './company-record-filed.js';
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
import { UPKEEP_CHECK, upkeepShown, upkeepSteps } from './upkeep.js';

/** What the act reads the company with, and how it asks a server whether it proves. */
export interface ChooseCompanyProverReach {
  readonly chain: () => CompanyChain;
  readonly builder: () => VaultBuilderClient;
  /** The network this wallet is on, which a hosted service's address is read for. */
  readonly network: string;
  /**
   * Why the server at an address does not answer as a proof server of this ledger, or null when it does, asked before
   * the choice is signed; absent, no server is asked.
   */
  readonly proverAnswers?: (at: string, signal: AbortSignal) => Promise<string | null>;
  /** Stands in for the wallet's own read of the company, in tests. */
  readonly reachFor?: (ctx: StepContext) => Promise<CompanyReach>;
}

const why = (key: string, values?: Readonly<Record<string, string | number>>): Words => ({
  key: `act.choose-company-prover.why.${key}`,
  ...(values === undefined ? {} : { values })
});
const line = (key: string, values?: Readonly<Record<string, string>>): ShownLine => ({
  key: `act.choose-company-prover.shown.${key}`,
  from: values === undefined ? 'action' : 'page',
  ...(values === undefined ? {} : { values })
});

/** The choice the page names with where it is proved, or why it is none a company can make now. */
const chosenIn = (
  { fields }: ActIntent,
  network: string
): { readonly choice: CompanyProver; readonly at: string | null; readonly name: string } | Words => {
  const { prover, at, service } = fields;
  if ((at !== undefined && prover !== 'own') || (service !== undefined && prover !== 'hosted'))
    return why('not-a-choice');
  if (prover === 'own') {
    const refused = serviceAddressRefusal(at);
    if (refused !== null) return why('not-an-address', { says: refused });
  }
  const choice = companyProverOf({
    prover,
    ...(at === undefined ? {} : { at }),
    ...(service === undefined ? {} : { id: service })
  });
  if (choice === null) return why('not-a-choice');
  if (choice.prover === 'device') return { choice, at: null, name: '' };
  const named = provingServiceNamed(choice, network);
  return named.at === null ? why('not-offered', { service: named.name }) : { choice, ...named };
};

/** What the window says of the choice before the passkey: for a service, all it will be given. */
const shownOf = (intent: ActIntent, network: string): readonly ShownLine[] => {
  const chosen = chosenIn(intent, network);
  if ('key' in chosen) return [{ ...line('not-a-choice'), from: 'page' }];
  if (chosen.at === null) return [{ ...line('device'), from: 'page' }, line('device-after')];
  return [
    line(chosen.choice.prover, { at: chosen.at, name: chosen.name }),
    line('sees'),
    line('secret'),
    line('who-runs-it'),
    line('cannot'),
    line('device-after')
  ];
};

/** Files `choice` as the next version, signed at the chain's time over the version that stands, and gives its digest. */
async function filedHere(r: CompanyReach, choice: CompanyProver, next: NextProverVersion): Promise<Hex> {
  const directory = async () => next.here;
  const not = await mayFileHere(directory, signingPublicKeyOf(r.seat.signingSecret as Hex), COMPANY_PROVER_RECORD.kind);
  if (not !== null) throw new StepRefused(why(not.why === 'role' ? 'role-may-not-file' : 'seat-not-believed'));
  const signers = await readersIn(directory).signers();
  if (!signers.some((s) => s.id.toLowerCase() === r.leaf.toLowerCase()))
    throw new StepRefused(why('seat-not-believed'));
  const signedAt = await chainTimeOf(r)().catch((e: unknown) => {
    throw new StepRefused(why('no-chain-time', { says: messageOf(e) }), codeOfError(e));
  });
  let sealing: ReturnType<CompanyReach['companyKeys']['sealing']>;
  try {
    sealing = r.companyKeys.sealing();
  } catch (e) {
    if (e instanceof CompanyKeyBeingChanged)
      throw new StepRefused(why('key-being-changed', { says: e.because.replace(/\.$/u, '') }), codeOfError(e));
    throw e;
  }
  const { version, over } = next;
  const rec = sealCompanyProver({
    company: r.accountId,
    version,
    sealing,
    choice: { choice, signedAt, over },
    signers
  });
  await companyRecordFiledHere(r, rec, why);
  return companyRecordEntry(rec).digest;
}

const NOT_RECORDED: Words = Object.freeze({ key: 'act.choose-company-prover.left.not-recorded' });

/** Whether the choice in force, read again after the records were anchored, is the one filed here as `mine`. */
async function inForceHere(ctx: StepContext, r: CompanyReach, choice: CompanyProver, mine: Hex): Promise<StepEnd> {
  const now = await companyProverHere(r);
  if (now.unread !== null) {
    ctx.tell({ state: PROVER_STATE.unread });
    ctx.show(NOT_RECORDED);
    return 'not-finished';
  }
  if (now.recorded === mine) {
    if (now.inForce !== null && canonical(now.inForce.choice) === canonical(choice)) {
      ctx.tell({ state: PROVER_STATE.inForce });
      return 'done';
    }
    if (now.notUsed?.why === 'before-a-removal') throw new StepRefused(why('before-a-removal'));
    if (now.notUsed !== null && now.notUsed.why !== 'over-another-choice') throw new StepRefused(why('too-late'));
  } else if (now.waiting?.digest === mine) {
    ctx.tell({ state: PROVER_STATE.notRecorded });
    ctx.show(NOT_RECORDED);
    return 'not-finished';
  }
  throw new StepRefused(why('another-recorded'));
}

/** Choosing where the company's payments are proved, in the wallet: one window, one passkey, one admin. */
export function chooseCompanyProverAction(reach: ChooseCompanyProverReach): ActionDefinition {
  const { proverAnswers, network } = reach;
  return Object.freeze({
    headline: 'act.choose-company-prover.headline',
    shown: async (intent: ActIntent): Promise<readonly ShownLine[]> => [
      ...shownOf(intent, network),
      line('one-admin'),
      line('sealed'),
      ...upkeepShown(),
      line('nothing-else')
    ],
    checks: [
      { key: 'act.choose-company-prover.check.address' },
      ...(proverAnswers === undefined ? [] : [{ key: 'act.choose-company-prover.check.answers' }]),
      { key: 'act.choose-company-prover.check.seat' },
      { key: 'act.choose-company-prover.check.read' },
      UPKEEP_CHECK
    ],
    check: async (intent) => {
      if ((intent.fields['record'] ?? '') === '') return why('not-a-company');
      const chosen = chosenIn(intent, network);
      return 'key' in chosen ? chosen : null;
    },
    steps: (intent) => {
      const read = keptReach(
        reach.reachFor ?? ((c: StepContext) => companyReachFor(c, reach.chain(), reach.builder(), (k) => why(k)))
      );
      const chosen = () => {
        const it = chosenIn(intent, network);
        if ('key' in it) throw new StepRefused(it);
        return it;
      };
      let mine: Hex | null = null;
      const seat: ActionStep = {
        title: { key: 'act.choose-company-prover.step.seat' },
        run: async (ctx) => {
          await read.at(ctx);
        }
      };
      const file: ActionStep = {
        title: { key: 'act.choose-company-prover.step.file' },
        run: async (ctx) => {
          const { choice, at } = chosen();
          const silent = at === null ? null : ((await proverAnswers?.(at, ctx.signal)) ?? null);
          if (silent !== null) throw new StepRefused(why('not-answering', { says: silent }));
          const r = await read.at(ctx);
          const { next, unread } = await companyProverHere(r, { toFile: true });
          if (next === null) throw new StepRefused(why('unread', { says: unread ?? '' }));
          mine = await filedHere(r, choice, next);
        }
      };
      const recorded: ActionStep = {
        title: { key: 'act.choose-company-prover.step.recorded' },
        run: async (ctx) => (mine === null ? 'not-run' : inForceHere(ctx, await read.at(ctx), chosen().choice, mine))
      };
      const upkeep = upkeepSteps({ reach: read.at, renew: read.renew }, {});
      return [seat, upkeep.first, file, upkeep.last, recorded];
    }
  } satisfies ActionDefinition);
}
