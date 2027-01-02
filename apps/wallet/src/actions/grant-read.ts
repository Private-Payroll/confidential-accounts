/**
 * Gives or takes away read access, signed with this seat: from a reader's join code, or from the key to take away. It
 * is in force once signers at the seat bar have signed it. Taking access away then changes the company's key too.
 */
import { readCompanyLabel } from 'midnight-identity/profile/company-label';
import { readerCodeFingerprint } from 'midnight-identity/profile/fingerprint';
import { type JoinCode, type ReaderParts, readJoinCode } from 'midnight-identity/profile/join-code';
import type { ActIntent } from 'midnight-identity/profile/request';
import { canonical, type Hex, HEX64 } from 'vaults-core/core/crypto.js';
import { isReaderRole } from 'vaults-core/core/roles.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { type GrantEntry, grantEntryOf } from 'vaults-core/midnight/grants-record.js';
import { VaultPoolVersionAlreadyFiled } from 'vaults-core/midnight/vault-pool.js';
import { rotateTheCompanyKeyHere } from 'vaults-web-shared/company-key-sealed.js';
import {
  type GrantsAsked,
  type GrantsChangeFiled,
  grantsChangeFiledHere,
  type GrantsFilingDoors,
  GrantsNotFiled,
  grantsWrappedAgainHere
} from 'vaults-web-shared/grants-filed-here.js';
import { HttpCompanyRecordStore } from 'vaults-web-shared/http-company-record-store.js';
import { grantsHere, grantsReadWith } from 'vaults-web-shared/purpose-wraps.js';
import { readsJoinedIn } from 'vaults-web-shared/sealed-store-reach.js';
import { deviceSignerFrom, readersIn } from 'vaults-web-shared/vault-page-doors.js';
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
import { stopsFor } from './leaving-read-in-the-wallet.js';
import { ActionStopped } from './run.js';
import { UPKEEP_CHECK, upkeepShown, upkeepSteps } from './upkeep.js';
import { rotationDoorsIn } from './upkeep-rotation-doors.js';

export interface GrantReadReach {
  readonly chain: () => CompanyChain;
  readonly builder: () => VaultBuilderClient;
  /** A test's reach in place of the wallet's own (`companyReachFor`). */
  readonly reachFor?: (ctx: StepContext) => Promise<CompanyReach>;
  /** The entries of the grants in force as the seat reads them; replaceable so a test can name them. */
  readonly inForceFor?: (r: CompanyReach) => Promise<readonly GrantEntry[]>;
}

/** Where the change stands once filed: in force, or waiting for the other signers' wallets. */
export const GRANT_READ_STATE = { inForce: 'in-force', waiting: 'waiting-for-signers' } as const;

const why = (key: string, values?: Readonly<Record<string, string | number>>): Words => ({
  key: `act.grant-read.why.${key}`,
  ...(values === undefined ? {} : { values })
});
const CODE_REFUSED = {
  'not-a-code': 'not-a-code',
  'not-signed': 'code-not-signed',
  'another-company': 'code-another-company'
} as const;

const isReaderCode = (code: JoinCode): code is JoinCode & { readonly parts: ReaderParts } =>
  code.parts.kind === 'reader';

/**
 * Reads the reader's code the page hands over, for the company it names. Refuses a code the reader's own wallet did not
 * sign for this company, and says why.
 */
export const readerCodeOf = (intent: ActIntent): (JoinCode & { readonly parts: ReaderParts }) | Words => {
  const label = readCompanyLabel(intent.fields['company']);
  if (label === null) return why('not-a-company');
  const code = readJoinCode(String(intent.fields['code'] ?? ''), label);
  if (typeof code === 'string') return why(CODE_REFUSED[code]);
  return isReaderCode(code) ? code : why('not-a-reader-code');
};

/**
 * The change the page asks for: give access from a reader's code, or take it away from a recipient; or why it is
 * neither.
 */
export const grantAskedOf = (intent: ActIntent): GrantsAsked | Words => {
  const f = intent.fields;
  if (f['away'] !== undefined) {
    if (f['code'] !== undefined) return why('not-a-choice');
    const recipient = String(f['recipient'] ?? '').toLowerCase();
    if (!HEX64.test(recipient)) return why('not-a-key');
    return f['away'] === 'yes' ? { takeAway: recipient } : why('not-a-choice');
  }
  if (f['recipient'] !== undefined) return why('key-from-the-code');
  const role = f['role'];
  if (!isReaderRole(role)) return why('not-a-reader-role');
  const code = readerCodeOf(intent);
  if ('key' in code) return code;
  return { give: grantEntryOf({ recipient: code.parts.readerKey, person: code.person, role }) };
};

/**
 * The doors for reading and filing grants from this wallet. The grant versions and the filing both go through the
 * step's view; the directory and this seat's keys come from the same read of the company.
 */
export const grantsFilingDoorsIn = (r: CompanyReach): GrantsFilingDoors => {
  const directory = r.judges.directoryHereFor(r.accountId, r.label, r.account, r.companyKeys, r.roster);
  const me = deviceSignerFrom(r.leaf, r.companyKey);
  const secret = r.seat.signingSecret as Hex;
  return {
    accountId: r.accountId,
    versions: grantsReadWith((asked) => r.stepView.current().records(asked), r.accountId),
    directory,
    me: { signerId: me.signerId, wrappingSecret: me.wrappingSecret as Hex },
    signingSecret: secret,
    keys: r.companyKeys,
    seats: () => readersIn(directory).signers(),
    file: async (rec) => {
      await new HttpCompanyRecordStore(
        r.accountId,
        readsJoinedIn(r.stepView, stopsFor(r)),
        secret,
        r.judges.filingJudgeFor(r.accountId, r.label, r.account, r.companyKeys, r.roster)
      ).put(rec);
    }
  };
};

/** Files the change. A failure is refused in this act's own words. */
async function filedHere(r: CompanyReach, asked: GrantsAsked): Promise<GrantsChangeFiled> {
  try {
    return await grantsChangeFiledHere(grantsFilingDoorsIn(r), asked);
  } catch (e) {
    if (e instanceof ActionStopped) throw e;
    if (e instanceof VaultPoolVersionAlreadyFiled) throw new StepRefused(why('filed-meanwhile'), codeOfError(e));
    if (e instanceof GrantsNotFiled) throw new StepRefused(why('not-filed', { says: messageOf(e) }), codeOfError(e));
    throw new StepRefused(why('not-filed', { says: messageOf(e) }), codeOfError(e));
  }
}

/**
 * Once taking access away is in force, changes the company's key and wraps the remaining grants to the new one. True
 * when both were done here.
 */
async function keyChangedAfter(ctx: StepContext, read: ReturnType<typeof keptReach>): Promise<boolean> {
  try {
    const r = await read.at(ctx);
    const rotated = await rotateTheCompanyKeyHere(await rotationDoorsIn(r));
    if (rotated.state !== 'rotated' && rotated.state !== 'rotated-elsewhere') return false;
    read.renew();
    const now = await read.at(ctx);
    return (await grantsWrappedAgainHere(grantsFilingDoorsIn(now))).state !== 'not-wrapped';
  } catch (e) {
    if (e instanceof ActionStopped) throw e;
    /*
     * The page is told this was not done here. The next action of any signer who stays changes the key and wraps the
     * grants, in its upkeep.
     */
    return false;
  }
}

/**
 * Hands the readers in force to the service, which keeps them only once the signatures reach the bar. True when the
 * service kept them.
 */
async function readersHandedIn(r: CompanyReach, filed: GrantsChangeFiled): Promise<boolean> {
  try {
    await r.stepView.current().write([{ to: 'readers', body: filed.readers }]);
    return true;
  } catch (e) {
    if (e instanceof ActionStopped) throw e;
    /*
     * The page is told the list was not kept. Any signer can hand it in again by filing the same change from their
     * wallet.
     */
    return false;
  }
}

/**
 * The readers a give would replace: entries with the same key or the same person, other than this very grant. Once the
 * give is in force, the company's key is changed.
 */
export const readersReplacedBy = (inForce: readonly GrantEntry[], give: GrantEntry): readonly GrantEntry[] =>
  inForce.filter(
    (e) => (e.recipient === give.recipient || e.person === give.person) && canonical(e) !== canonical(give)
  );

/**
 * Before anything is signed, shows the person which readers the give replaces and that the company's key will change.
 * It goes on only once they confirm.
 */
export async function confirmWhatAGiveReplaces(
  ctx: Pick<StepContext, 'confirm'>,
  inForce: readonly GrantEntry[],
  give: GrantEntry
): Promise<void> {
  const replaced = readersReplacedBy(inForce, give);
  if (replaced.length === 0) return;
  await ctx.confirm([
    ...replaced.map((e) => ({
      key: 'act.grant-read.confirm.replaces',
      values: { person: e.person, recipient: e.recipient, role: e.role }
    })),
    { key: 'act.grant-read.confirm.key-changes' }
  ]);
}

/** The entries of the grants in force as this seat believes them; refused with the read's own words when they cannot be read. */
async function inForceHere(r: CompanyReach): Promise<readonly GrantEntry[]> {
  try {
    return (await grantsHere(grantsFilingDoorsIn(r))).inForce?.grants.entries ?? [];
  } catch (e) {
    if (e instanceof ActionStopped) throw e;
    throw new StepRefused(why('not-filed', { says: messageOf(e) }), codeOfError(e));
  }
}

const shownAsk = (intent: ActIntent): ShownLine => {
  const asked = grantAskedOf(intent);
  if ('key' in asked) return { key: 'act.grant-read.shown.not-a-grant', from: 'page' };
  if (!('give' in asked))
    return { key: 'act.grant-read.shown.take-away', values: { recipient: asked.takeAway }, from: 'page' };
  const code = readerCodeOf(intent);
  const fingerprint = 'key' in code ? '' : readerCodeFingerprint(code);
  return {
    key: `act.grant-read.shown.give.${asked.give.role}`,
    values: { person: asked.give.person, recipient: asked.give.recipient, fingerprint },
    from: 'page'
  };
};

/** The wallet action that signs a change to the company's read grants. */
export function grantReadAction(reach: GrantReadReach): ActionDefinition {
  return Object.freeze({
    headline: 'act.grant-read.headline',
    shown: async (intent: ActIntent): Promise<readonly ShownLine[]> => [
      shownAsk(intent),
      { key: 'act.grant-read.shown.bar', from: 'action' },
      { key: 'act.grant-read.shown.reads', from: 'action' },
      ...upkeepShown(),
      { key: 'act.grant-read.shown.service-told', from: 'action' },
      { key: 'act.grant-read.shown.nothing-else', from: 'action' }
    ],
    checks: [{ key: 'act.grant-read.check.ask' }, { key: 'act.grant-read.check.seat' }, UPKEEP_CHECK],
    check: async (intent) => {
      if ((intent.fields['record'] ?? '') === '') return why('not-a-company');
      const asked = grantAskedOf(intent);
      return 'key' in asked ? asked : null;
    },
    steps: (intent) => {
      const read = keptReach(
        reach.reachFor ?? ((c: StepContext) => companyReachFor(c, reach.chain(), reach.builder(), (k) => why(k)))
      );
      const seat: ActionStep = {
        title: { key: 'act.grant-read.step.seat' },
        run: async (ctx) => {
          const r = await read.at(ctx);
          const asked = grantAskedOf(intent);
          if ('give' in asked)
            await confirmWhatAGiveReplaces(ctx, await (reach.inForceFor ?? inForceHere)(r), asked.give);
        }
      };
      const upkeep = upkeepSteps({ reach: read.at, renew: read.renew }, {});
      const file: ActionStep = {
        title: { key: 'act.grant-read.step.file' },
        run: async (ctx) => {
          const asked = grantAskedOf(intent);
          if ('key' in asked) throw new StepRefused(asked);
          const r = await read.at(ctx);
          const filed = await filedHere(r, asked);
          if (filed.state === 'waiting-for-signers') {
            ctx.tell({ state: GRANT_READ_STATE.waiting, filed: filed.by, needed: filed.needed });
            return 'needs-approvals';
          }
          const kept = await readersHandedIn(r, filed);
          if (!kept) ctx.show({ key: 'act.grant-read.left.readers-not-kept' });
          const closed = !filed.takesAway || (await keyChangedAfter(ctx, read));
          if (!closed) ctx.show({ key: 'act.grant-read.left.key-not-changed' });
          ctx.tell({ state: GRANT_READ_STATE.inForce, filed: filed.by, needed: filed.needed });
          return kept && closed ? 'done' : 'not-finished';
        }
      };
      return [seat, upkeep.first, file, upkeep.last];
    }
  } satisfies ActionDefinition);
}
