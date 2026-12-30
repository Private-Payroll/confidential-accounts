import { canonical } from 'vaults-core/core/crypto.js';
import {
  type CompanyService,
  companyServiceOf,
  serviceAddressRefusal,
  serviceAsked,
  serviceInForce,
  type ServiceVersion
} from 'vaults-core/midnight/company-service-record.js';
import type { CompanyKeyHere } from 'vaults-web-shared/company-key-here.js';
import {
  companyServiceFiledHere,
  serviceOpenerOfSigner,
  type ServiceReach
} from 'vaults-web-shared/company-service-here.js';
import {
  chooseServiceInTheWallet,
  SERVICE_STATE,
  type ServiceAsked,
  serviceOutcomeOf
} from 'vaults-web-shared/proposal-in-the-wallet.js';
import type { ActOutcome } from 'vaults-web-shared/wallet-act.js';

import type { PageView } from './filing-judge.js';
import { namedBefore } from './named-before.js';
import { type ActRefusal, refusalOf, SEAT_REFUSALS } from './refusals.js';
import { ACCOUNT_ORIGIN, stepsTo } from './session.js';
import { seatAndRecordsHere } from './vault-private-money.js';

export { SERVICE_STATE };

export const SERVICE_READ = { read: 'read', unread: 'unread', refused: 'refused' } as const;

/** One signer who has filed the choice being asked for: the seat they hold, and whether it is this device's own. */
export interface ServiceFiler {
  readonly seat: string;
  readonly you: boolean;
}

/** What the page shows of the company's choice: the one in force, the one being asked for and who has filed it, or why none can be read. */
export type ServiceHeld =
  | {
      readonly of: typeof SERVICE_READ.read;
      readonly inForce: CompanyService;
      readonly unchosen: string | null;
      readonly asked: {
        readonly choice: CompanyService;
        readonly filers: readonly ServiceFiler[];
        readonly needed: number;
      } | null;
    }
  | { readonly of: typeof SERVICE_READ.unread; readonly why: string; readonly canFileOver: boolean }
  | { readonly of: typeof SERVICE_READ.refused; readonly why: ActRefusal };

/** The filers of the newest choice asked for, as `serviceAsked` counts them: every seat that filed that same choice since it last changed. */
function filersOf(versions: readonly ServiceVersion[]): readonly string[] {
  let said: string | null = null;
  let by = new Set<string>();
  for (const v of [...versions].sort((a, b) => a.version - b.version)) {
    if (v.filer === null) continue;
    const now = canonical(v.choice);
    if (said === null || now !== said) {
      said = now;
      by = new Set();
    }
    by.add(v.filer.toLowerCase());
  }
  return [...by];
}

type ServiceRead = Awaited<ReturnType<typeof companyServiceFiledHere>>;
/** The part only a read that failed carries. */
const UNREAD = 'unread';
/** Whether the shared read could not read the company's service, which it says with why. */
const wasUnread = (got: ServiceRead): got is Extract<ServiceRead, { readonly unread: string }> =>
  UNREAD in got && typeof got.unread === 'string';

/** How the shared readers of the company's own records reach them here: through the view alone, for reads only. */
export const serviceReachIn = (
  view: PageView,
  here: Omit<ServiceReach, 'accountId' | 'records' | 'judges'> & {
    readonly directory: ReturnType<ServiceReach['judges']['directoryHereFor']>;
  }
): ServiceReach => {
  const { directory, ...rest } = here;
  return {
    accountId: view.company,
    records: (asked) => view.records(asked),
    judges: { directoryHereFor: () => directory },
    ...rest
  };
};

/** Reads the company's choice of service as the wallet reads it, from the page's own seat and the company's directory. */
export async function readService(personId: string, view: PageView): Promise<ServiceHeld> {
  try {
    const here = await seatAndRecordsHere(personId, view);
    if (typeof here === 'string') return { of: SERVICE_READ.refused, why: here };
    const companyKeys: CompanyKeyHere = here.viewingKey;
    const reach = serviceReachIn(view, {
      directory: here.directory,
      label: here.company,
      account: here.account,
      companyKeys,
      roster: async () => here.opened,
      opener: serviceOpenerOfSigner(view.company, here.mine, companyKeys)
    });
    const got = await companyServiceFiledHere(reach);
    if (wasUnread(got)) return { of: SERVICE_READ.unread, why: got.unread, canFileOver: got.fileOver !== undefined };
    const seats = (await here.directory()).dir.seats;
    const own = seats.find((s) => s.seat === here.leaf)?.signingKey.toLowerCase();
    const inForce = serviceInForce(got.versions, got.needed);
    const asked = serviceAsked(got.versions, got.needed);
    return {
      of: SERVICE_READ.read,
      inForce: inForce.choice,
      unchosen: inForce.unchosen ?? null,
      asked:
        asked === null
          ? null
          : {
              choice: asked.choice,
              needed: asked.needed,
              filers: filersOf(got.versions).map((key) => ({
                seat: seats.find((s) => s.signingKey.toLowerCase() === key)?.seat ?? key,
                you: key === own
              }))
            }
    };
  } catch (e) {
    return { of: SERVICE_READ.refused, why: refusalOf(e) };
  }
}

/* What the wallet's act can stop with, as the page tells it. Each is worded in `locales/pages/service`, as `service.why.` and the code. */
export const SERVICE_WHY = {
  seat: 'seat',
  notAsAsked: 'not-as-asked',
  mayNotFile: 'may-not-file',
  seatNotBelieved: 'seat-not-believed',
  keyBeingChanged: 'key-being-changed',
  filedMeanwhile: 'filed-meanwhile',
  notFiled: 'not-filed',
  notEntered: 'not-entered',
  unread: 'unread',
  stopped: 'stopped',
  other: 'other'
} as const;
export type ServiceWhy = (typeof SERVICE_WHY)[keyof typeof SERVICE_WHY];

const WHY_OF_CODE: Readonly<Record<string, ServiceWhy>> = {
  ...Object.fromEntries(SEAT_REFUSALS.map((c) => [c, SERVICE_WHY.seat] as const)),
  'not-an-address': SERVICE_WHY.notAsAsked,
  'address-without-own': SERVICE_WHY.notAsAsked,
  'not-a-choice': SERVICE_WHY.notAsAsked,
  'role-may-not-file': SERVICE_WHY.mayNotFile,
  'seat-not-believed': SERVICE_WHY.seatNotBelieved,
  'key-being-changed': SERVICE_WHY.keyBeingChanged,
  'filed-meanwhile': SERVICE_WHY.filedMeanwhile,
  'not-filed': SERVICE_WHY.notFiled,
  'not-entered': SERVICE_WHY.notEntered,
  unread: SERVICE_WHY.unread
};

/** Stops after which the choice may already be filed, so the page reads it again and says so. */
const PARTLY: ReadonlySet<ServiceWhy> = new Set<ServiceWhy>([
  SERVICE_WHY.notEntered,
  SERVICE_WHY.stopped,
  SERVICE_WHY.other
]);

const CODE = /^act\.choose-company-service\.why\.([a-z-]+)$/u;

function serviceWhyOf(refused: string | undefined): ServiceWhy {
  if (refused === undefined) return SERVICE_WHY.stopped;
  const code = CODE.exec(refused)?.[1];
  return code !== undefined && Object.prototype.hasOwnProperty.call(WHY_OF_CODE, code)
    ? WHY_OF_CODE[code]!
    : SERVICE_WHY.other;
}

export const SERVICE_ACTED = { done: 'done', stopped: 'stopped', refused: 'refused', problem: 'problem' } as const;

/** What is wrong with a choice asked of the page, before the wallet is asked: no such choice, or an address that cannot be one. */
export const SERVICE_PROBLEM = { notAChoice: 'not-a-choice', notAnAddress: 'not-an-address' } as const;
type ServiceProblem = (typeof SERVICE_PROBLEM)[keyof typeof SERVICE_PROBLEM];

/** The three services a company can choose, by the wallet's word for each, compared and sent, never shown. */
export const SERVICE_CHOICE = { ours: 'ours', own: 'own', none: 'none' } as const;

export type ServiceActed =
  | {
      readonly of: typeof SERVICE_ACTED.done;
      readonly state: string | null;
      readonly filed: number | null;
      readonly needed: number | null;
    }
  | {
      readonly of: typeof SERVICE_ACTED.stopped;
      readonly why: ServiceWhy;
      readonly partial: boolean;
      readonly handedOver: boolean;
    }
  | { readonly of: typeof SERVICE_ACTED.refused; readonly why: ActRefusal }
  | { readonly of: typeof SERVICE_ACTED.problem; readonly problem: ServiceProblem };

function actedOf(ended: ActOutcome): ServiceActed {
  if (ended.of === SERVICE_ACTED.done) return { of: SERVICE_ACTED.done, ...serviceOutcomeOf(ended) };
  const why = serviceWhyOf(ended.refused);
  return {
    of: SERVICE_ACTED.stopped,
    why,
    partial: PARTLY.has(why),
    handedOver: ended.unconfirmed > 0
  };
}

/** The wallet's own refusals of a choice, held here first so a page that is asked for nonsense never opens the wallet. */
function problemWith(asked: ServiceAsked): ServiceProblem | null {
  if (asked.service === SERVICE_CHOICE.own)
    return serviceAddressRefusal(asked.at) === null ? null : SERVICE_PROBLEM.notAnAddress;
  return companyServiceOf({ service: asked.service }) === null ? SERVICE_PROBLEM.notAChoice : null;
}

/** Files the company's choice of service through the wallet. The page then reads it again; what it shows is that read, not this act's count. */
export async function chooseService(
  personId: string,
  view: PageView,
  asked: ServiceAsked,
  onStep?: (step: number, steps: number) => void
): Promise<ServiceActed> {
  const wrong = problemWith(asked);
  if (wrong !== null) return { of: SERVICE_ACTED.problem, problem: wrong };
  try {
    const named = await namedBefore(personId, view);
    if (typeof named === 'string') return { of: SERVICE_ACTED.refused, why: named };
    return actedOf(await chooseServiceInTheWallet({ ...named, ...asked }, ACCOUNT_ORIGIN, stepsTo(onStep)));
  } catch (e) {
    return { of: SERVICE_ACTED.refused, why: refusalOf(e) };
  }
}
