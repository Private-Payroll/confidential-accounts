/**
 * Files the company's choice of service: ours, its own at an https address, or none. Each filing is one seat asking. A
 * choice is in force once as many seated signers as a policy change needs have filed it.
 */
import type { ActIntent } from 'midnight-identity/profile/request';
import { canonical, type Hex, signingPublicKeyOf } from 'vaults-core/core/crypto.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import {
  COMPANY_SERVICE_RECORD,
  type CompanyService,
  companyServiceOf,
  openCompanyService,
  sealCompanyService,
  serviceAddressRefusal,
  type ServiceAsked,
  serviceAsked,
  type ServiceOpener
} from 'vaults-core/midnight/company-service-record.js';
import { companyRecordEntry } from 'vaults-core/midnight/record-manifest.js';
import { type SealedCompanyRecord, verifiedCompanyFiler } from 'vaults-core/midnight/sealed-record-wire.js';
import { CompanyKeyBeingChanged } from 'vaults-web-shared/company-key-here.js';
import { mayFileHere } from 'vaults-web-shared/may-file-here.js';
import { type DirectoryHere, readersIn } from 'vaults-web-shared/vault-page-doors.js';
import type { VaultBuilderClient } from 'vaults-web-shared/vault-worker-client.js';

import { enteredFor } from './company-doors-of-the-step.js';
import { type CompanyChain, type CompanyReach, companyReachFor, keptReach } from './company-reach.js';
import { companyRecordFiledHere } from './company-record-filed.js';
import { companyServiceFiledHere, type ServiceFiled } from './company-service-read.js';
import {
  type ActionDefinition,
  type ActionStep,
  codeOfError,
  type ShownLine,
  type StepContext,
  StepRefused,
  type Words
} from './definition.js';
import { ActionStopped } from './run.js';
import { UPKEEP_CHECK, upkeepShown, upkeepSteps } from './upkeep.js';

/** What the wallet reads the company with: its own chain and builder, and its pause. */
export interface ChooseCompanyServiceReach {
  readonly chain: () => CompanyChain;
  readonly builder: () => VaultBuilderClient;
  readonly pause: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Stands in for the wallet's own read of the company, in tests. */
  readonly reachFor?: (ctx: StepContext) => Promise<CompanyReach>;
}

/** Where the choice this seat filed stands, as the action tells the page. */
export const CHOOSE_SERVICE_STATE = { inForce: 'in-force', waiting: 'waiting-for-signers' } as const;

const why = (key: string, values?: Readonly<Record<string, string | number>>): Words => ({
  key: `act.choose-company-service.why.${key}`,
  ...(values === undefined ? {} : { values })
});

/** The choice the page named, or why it names none a company can make; the address is judged as every reader judges it. */
export const choiceOf = (intent: ActIntent): CompanyService | Words => {
  const f = intent.fields;
  const service = f['service'];
  if (service === 'own') {
    const refused = serviceAddressRefusal(f['at']);
    if (refused !== null) return why('not-an-address', { says: refused });
  } else if (f['at'] !== undefined) {
    return why('address-without-own');
  }
  const choice = companyServiceOf(service === 'own' ? { service, at: f['at'] } : { service });
  return choice ?? why('not-a-choice');
};

/** The choice in plain words, as the window shows it before the passkey. */
const shownChoice = (intent: ActIntent): ShownLine => {
  const service = intent.fields['service'] ?? '';
  if (service === 'ours' || service === 'none')
    return { key: `act.choose-company-service.shown.${service}`, from: 'page' };
  if (service === 'own')
    return { key: 'act.choose-company-service.shown.own', values: { at: intent.fields['at'] ?? '' }, from: 'page' };
  return { key: 'act.choose-company-service.shown.not-a-choice', values: { service }, from: 'page' };
};

/** Whether this seat can open a version and finds exactly `choice` in it. */
const asks = (rec: SealedCompanyRecord, opener: ServiceOpener, choice: CompanyService): boolean => {
  try {
    return canonical(openCompanyService(rec, opener)) === canonical(choice);
  } catch {
    return false;
  }
};

/**
 * Files `choice` as the next version, sealed to the company's key and every signer believed seated. A seat that may not
 * file is refused first. If its own earlier filing of this choice was never entered, that one is entered instead.
 */
async function filedHere(r: CompanyReach, choice: CompanyService, filed: ServiceFiled): Promise<ServiceAsked> {
  const read = r.judges.directoryHereFor(r.accountId, r.label, r.account, r.companyKeys, r.roster);
  let once: Promise<DirectoryHere> | null = null;
  const directory = (): Promise<DirectoryHere> => (once ??= read());
  const signingSecret = r.seat.signingSecret as Hex;
  const not = await mayFileHere(directory, signingPublicKeyOf(signingSecret), COMPANY_SERVICE_RECORD.kind);
  if (not !== null) throw new StepRefused(why(not.why === 'role' ? 'role-may-not-file' : 'seat-not-believed'));
  const signers = await readersIn(directory).signers();
  if (!signers.some((s) => s.id.toLowerCase() === r.leaf.toLowerCase()))
    throw new StepRefused(why('seat-not-believed'));
  const filer = signingPublicKeyOf(signingSecret).toLowerCase() as Hex;
  const own = filed.unentered;
  if (own !== undefined && verifiedCompanyFiler(own)?.toLowerCase() === filer && asks(own, r.opener, choice)) {
    try {
      await enteredFor(r).enter([companyRecordEntry(own)]);
    } catch (e) {
      if (e instanceof ActionStopped) throw e;
      throw new StepRefused(why('not-entered', { says: messageOf(e) }), codeOfError(e));
    }
    return serviceAsked([...filed.versions, { version: own.version, filer, choice }], filed.needed)!;
  }
  let sealing: ReturnType<CompanyReach['companyKeys']['sealing']>;
  try {
    sealing = r.companyKeys.sealing();
  } catch (e) {
    if (e instanceof CompanyKeyBeingChanged)
      throw new StepRefused(why('key-being-changed', { says: e.because.replace(/\.$/u, '') }), codeOfError(e));
    throw e;
  }
  const rec = sealCompanyService({ company: r.accountId, version: filed.highest + 1, sealing, choice, signers });
  await companyRecordFiledHere(r, rec, why);
  return serviceAsked([...filed.versions, { version: rec.version, filer, choice }], filed.needed)!;
}

/**
 * Chooses the company's service, in one window with one passkey. The wallet reads the company and this seat, does the
 * upkeep the company owes, files this seat's choice, and ends with the upkeep's anchor.
 */
export function chooseCompanyServiceAction(reach: ChooseCompanyServiceReach): ActionDefinition {
  return Object.freeze({
    headline: 'act.choose-company-service.headline',
    shown: async (intent: ActIntent): Promise<readonly ShownLine[]> => [
      shownChoice(intent),
      { key: 'act.choose-company-service.shown.bar', from: 'action' },
      { key: 'act.choose-company-service.shown.sealed', from: 'action' },
      ...upkeepShown(),
      { key: 'act.choose-company-service.shown.nothing-else', from: 'action' }
    ],
    checks: [
      { key: 'act.choose-company-service.check.address' },
      { key: 'act.choose-company-service.check.seat' },
      { key: 'act.choose-company-service.check.read' },
      UPKEEP_CHECK
    ],
    check: async (intent) => {
      if ((intent.fields['record'] ?? '') === '') return why('not-a-company');
      const choice = choiceOf(intent);
      return 'key' in choice ? choice : null;
    },
    steps: (intent) => {
      const read = keptReach(
        reach.reachFor ?? ((c: StepContext) => companyReachFor(c, reach.chain(), reach.builder(), (k) => why(k)))
      );
      const seat: ActionStep = {
        title: { key: 'act.choose-company-service.step.seat' },
        run: async (ctx) => {
          await read.at(ctx);
        }
      };
      const upkeep = upkeepSteps({ reach: read.at, renew: read.renew }, {});
      const file: ActionStep = {
        title: { key: 'act.choose-company-service.step.file' },
        run: async (ctx) => {
          const choice = choiceOf(intent);
          if ('key' in choice) throw new StepRefused(choice);
          const r = await read.at(ctx);
          const got = await companyServiceFiledHere(r);
          if ('unread' in got && got.fileOver === undefined) throw new StepRefused(why('unread', { says: got.unread }));
          const filed = 'unread' in got ? got.fileOver! : got;
          const asked = await filedHere(r, choice, filed);
          ctx.tell({
            state: asked.by >= asked.needed ? CHOOSE_SERVICE_STATE.inForce : CHOOSE_SERVICE_STATE.waiting,
            filed: asked.by,
            needed: asked.needed
          });
          return asked.by >= asked.needed ? 'done' : 'needs-approvals';
        }
      };
      return [seat, upkeep.first, file, upkeep.last];
    }
  } satisfies ActionDefinition);
}
