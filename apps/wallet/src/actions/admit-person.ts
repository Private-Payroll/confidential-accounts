/**
 * Admits an employee or a vendor with this wallet's seat. It checks the fingerprint they read out, or their wallet's
 * signed claim of a public address. Their record is the one this device believes, never just what the service lists.
 */
import { NETWORK } from 'midnight-identity/network';
import { typedAddressIsShielded } from 'midnight-identity/profile/address-claim';
import { tidyFingerprint } from 'midnight-identity/profile/fingerprint';
import type { ActIntent } from 'midnight-identity/profile/request';
import { type AssetRegistry, assets as theAssets } from 'vaults-core/core/assets.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import type { NetworkName } from 'vaults-core/midnight/network.js';
import { readAfterEntering, recordEnteredHere } from 'vaults-web-shared/carried-entries-entered.js';
import { withCompanyKeys } from 'vaults-web-shared/governed-call-on-device.js';
import { InvitationRefused } from 'vaults-web-shared/invitation-refusals.js';
import {
  AdmissionNotRead,
  admitHere,
  type PeopleDevice,
  type PersonHere,
  PersonNotChanged,
  readPeopleHere
} from 'vaults-web-shared/people-on-device.js';
import type { RecordsEntered } from 'vaults-web-shared/record-entered-here.js';
import { signedClaimRefusal } from 'vaults-web-shared/signed-claim-refusal.js';
import type { VaultBuilderClient } from 'vaults-web-shared/vault-worker-client.js';
import {
  admitVendorHere,
  readVendorsHere,
  type VendorHere,
  VendorNotChanged
} from 'vaults-web-shared/vendors-on-device.js';

import { enteredFor, listsOfTheStep } from './company-doors-of-the-step.js';
import { type CompanyChain, type CompanyReach, companyReachFor, keptReach, writesOfTheStep } from './company-reach.js';
import {
  type ActionDefinition,
  type ActionStep,
  type ShownLine,
  type StepContext,
  StepRefused,
  type Words
} from './definition.js';
import { ActionStopped } from './run.js';
import { UPKEEP_CHECK, upkeepShown, upkeepSteps } from './upkeep.js';

/** What the admit action reads the company with: the wallet's own chain and builder. */
export interface AdmitPersonReach {
  readonly chain: () => CompanyChain;
  readonly builder: () => VaultBuilderClient;
  readonly network?: NetworkName;
  readonly assets?: AssetRegistry;
  /** Stands in for the wallet's own read of the company, in tests. */
  readonly reachFor?: (ctx: StepContext) => Promise<CompanyReach>;
}

/** Where the admission got to, as the action tells the page. */
export const ADMIT_PERSON_STATE = { admitted: 'admitted', alreadyAdmitted: 'already-admitted' } as const;

const why = (key: string, values?: Readonly<Record<string, string | number>>): Words => ({
  key: `act.admit-person.why.${key}`,
  ...(values === undefined ? {} : { values })
});
type PayeeKind = 'employee' | 'vendor';
const isKind = (x: string | undefined): x is PayeeKind => x === 'employee' || x === 'vendor';

/**
 * The company as the shared people and vendor code needs it, built from the wallet's own read. A filing names the
 * person signed in on the page as the one who admitted, so this refuses when the page names nobody.
 */
export async function peopleDeviceFor(
  ctx: StepContext,
  r: CompanyReach,
  network: NetworkName,
  registry: AssetRegistry,
  refuse: (key: string) => never,
  entered: RecordsEntered = enteredFor(r)
): Promise<PeopleDevice> {
  const signedInAs = ctx.person ?? refuse('no-person');
  return {
    company: withCompanyKeys(
      {
        id: r.accountId,
        name: (await r.roster()).name,
        label: r.label,
        account: r.account,
        keyEpoch: r.companyKeys.epoch
      },
      r.companyKeys
    ),
    signingSecret: r.seat.signingSecret,
    signedInAs,
    view: listsOfTheStep(r),
    writes: writesOfTheStep(r),
    directory: r.judges.directoryHereFor(r.accountId, r.label, r.account, r.companyKeys, r.roster),
    network,
    claimRefusal: signedClaimRefusal,
    registry,
    entered
  };
}

/**
 * Finds the employee or vendor the page named, in the records this device believes. Refuses one it does not believe or
 * cannot find.
 */
export async function personNamedHere(
  d: PeopleDevice,
  kind: 'employee' | 'vendor',
  id: string,
  refuse: (key: string) => never
): Promise<
  { readonly kind: 'employee'; readonly here: PersonHere } | { readonly kind: 'vendor'; readonly here: VendorHere }
> {
  if (kind === 'employee') {
    const read = await readPeopleHere(d);
    if (read.notBelieved.includes(id)) return refuse('not-believed');
    const here = [...read.people, ...read.notPayable.map((n) => n.here)].find((p) => p.person.id === id);
    return here === undefined ? refuse('not-found') : { kind, here };
  }
  const read = await readVendorsHere(d);
  if (read.notBelieved.includes(id)) return refuse('not-believed');
  const here = [...read.vendors, ...read.notPayable.map((n) => n.here)].find((v) => v.vendor.id === id);
  return here === undefined ? refuse('not-found') : { kind, here };
}

/**
 * `personNamedHere`, trying once more when the person's record is not believed: a lost entry is first entered again,
 * with the signature of the seat that filed it.
 */
export const personNamedEntering = (
  r: Pick<CompanyReach, 'accountId' | 'stepView'>,
  d: PeopleDevice,
  kind: 'employee' | 'vendor',
  id: string,
  refuse: (key: string) => never
): ReturnType<typeof personNamedHere> => {
  let notBelieved = false;
  return readAfterEntering(
    () =>
      personNamedHere(d, kind, id, (key) => {
        notBelieved = key === 'not-believed';
        return refuse(key);
      }),
    () => notBelieved,
    () =>
      recordEnteredHere(
        { accountId: r.accountId, view: r.stepView.current() },
        kind === 'employee' ? 'person' : 'vendor',
        id
      )
  );
};

/** The action that admits, with this wallet's seat, an employee or vendor whose wallet handed over its code. */
export function admitPersonAction(reach: AdmitPersonReach): ActionDefinition {
  const network = reach.network ?? NETWORK;
  const registry = reach.assets ?? theAssets;
  const refuse = (key: string): never => {
    throw new StepRefused(why(key));
  };
  return Object.freeze({
    headline: 'act.admit-person.headline',
    shown: async (intent: ActIntent): Promise<readonly ShownLine[]> => {
      const f = intent.fields;
      return [
        { key: 'act.admit-person.shown.kind', values: { kind: f['kind'] ?? '' }, from: 'page' },
        { key: 'act.admit-person.shown.name', values: { name: f['personName'] ?? '' }, from: 'page' },
        f['fingerprint'] === undefined
          ? { key: 'act.admit-person.shown.by-claim', from: 'action' }
          : { key: 'act.admit-person.shown.fingerprint', values: { fingerprint: f['fingerprint'] }, from: 'page' },
        { key: 'act.admit-person.shown.checks', from: 'action' },
        { key: 'act.admit-person.shown.admit', from: 'action' },
        ...upkeepShown(),
        { key: 'act.admit-person.shown.nothing-else', from: 'action' }
      ];
    },
    checks: [
      { key: 'act.admit-person.check.seat' },
      { key: 'act.admit-person.check.record' },
      { key: 'act.admit-person.check.handed-over' },
      UPKEEP_CHECK
    ],
    check: async (intent) => {
      const f = intent.fields;
      if (!isKind(f['kind']) || (f['person'] ?? '') === '' || (f['personName'] ?? '') === '')
        return why('not-a-person');
      if (f['fingerprint'] !== undefined && tidyFingerprint(f['fingerprint']) === null) return why('not-a-fingerprint');
      return null;
    },
    steps: (intent) => {
      const read = keptReach(
        reach.reachFor ?? ((c: StepContext) => companyReachFor(c, reach.chain(), reach.builder(), (k) => why(k)))
      );
      const seat: ActionStep = {
        title: { key: 'act.admit-person.step.seat' },
        run: async (ctx) => {
          await read.at(ctx);
        }
      };
      const upkeep = upkeepSteps({ reach: read.at, renew: read.renew }, {});
      const admit: ActionStep = {
        title: { key: 'act.admit-person.step.admit' },
        run: async (ctx) => {
          const f = intent.fields;
          const kind = isKind(f['kind']) ? f['kind'] : refuse('not-a-person');
          const fingerprint = f['fingerprint'];
          const r = await read.at(ctx);
          const d = await peopleDeviceFor(ctx, r, network, registry, refuse, enteredFor(r));
          try {
            const found = await personNamedEntering(r, d, kind, f['person']!, refuse);
            const rec = found.kind === 'employee' ? found.here.person : found.here.vendor;
            if (rec.name !== f['personName']) refuse('not-as-shown');
            const done =
              found.kind === 'employee'
                ? found.here.person.status === 'active'
                : (found.here.vendor.payeeCode ?? null) !== null;
            if (done) {
              ctx.tell({ state: ADMIT_PERSON_STATE.alreadyAdmitted });
              return 'not-needed';
            }
            const typed = rec.invitedAddress ?? null;
            const byClaim = typed !== null && !typedAddressIsShielded(typed);
            if (byClaim && fingerprint !== undefined) refuse('fingerprint-not-checked');
            if (!byClaim && fingerprint === undefined) refuse('no-fingerprint');
            if (found.kind === 'employee') await admitHere(d, found.here, fingerprint ?? '');
            else await admitVendorHere(d, found.here, fingerprint ?? '');
          } catch (e) {
            if (e instanceof StepRefused || e instanceof ActionStopped) throw e;
            if (e instanceof PersonNotChanged || e instanceof VendorNotChanged)
              throw new StepRefused(why('not-admitted', { says: messageOf(e) }));
            /* A read the admission rests on that failed filed nothing: said as that read, never as a filing refused. */
            if (e instanceof AdmissionNotRead) throw new StepRefused(why('not-admitted', { says: messageOf(e) }));
            if (e instanceof InvitationRefused) throw new StepRefused(why('not-filed', { says: messageOf(e) }));
            throw new StepRefused(why('not-admitted', { says: messageOf(e) }));
          }
          read.renew();
          ctx.tell({ state: ADMIT_PERSON_STATE.admitted });
        }
      };
      return [upkeep.first, seat, admit, upkeep.last];
    }
  } satisfies ActionDefinition);
}
