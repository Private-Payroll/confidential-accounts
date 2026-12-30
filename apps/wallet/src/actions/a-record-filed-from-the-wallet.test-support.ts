/* A company a wallet test files one record of: its seats, a service that keeps what is filed, and the reach over both. */
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import type { ActIntent } from 'midnight-identity/profile/request';
import { type Hex, newSigningKeypair, unwrapKey } from 'vaults-core/core/crypto.js';
import { recordsKeypairFrom } from 'vaults-core/midnight/company-nonce-secret.js';
import { openedWithTheCompanyKey } from 'vaults-core/midnight/company-service-record.js';
import type { HeldVersion } from 'vaults-core/midnight/records-held.js';
import {
  type CompanyRecordKind,
  fromCompanyWire,
  type SealedCompanyRecord,
  toCompanyWire
} from 'vaults-core/midnight/sealed-record-wire.js';
import { accountAddressFrom } from 'vaults-core/testing/branded-ids.js';
import { CompanyKeyBeingChanged } from 'vaults-web-shared/company-key-here.js';
import { aWorkerAnswering } from 'vaults-web-shared/testing/a-worker-that-answers-only-what-a-test-hands-it.js';

import {
  aChainServing,
  aCompanyKeyHere,
  aCompanyReachServing,
  aDirectorySeat,
  aDirectoryWith,
  aStepContext,
  judgesServing
} from './a-company-reach.test-support.js';
import type { CompanyReach } from './company-reach.js';
import { pinnedIn } from './seats-the-words-make.test-support.js';
import { viewOverItsApi } from './step-views.test-support.js';

export const LABEL = drawCompanyLabel();
export const ACCOUNT = 'c0'.repeat(32);
export const COMPANY_KEY: Hex = '0c'.repeat(32);

/** The company's key at epoch 0, which every seat holds. */
export const keyAtZero = (epoch: number): Hex => {
  if (epoch !== 0) throw new Error(`this device does not hold the company's key at epoch ${epoch}`);
  return COMPANY_KEY;
};

/** One seat: its leaf, signing keys, and the company key its own wallet derives, whose records key it is wrapped to. */
export const seatOf = (
  company: string,
  n: number,
  role: 'admin' | 'approver' | null = null,
  heldAt: (epoch: number) => Hex = keyAtZero
) => {
  const signing = newSigningKeypair();
  const companyKey = String(n).padStart(2, '0').repeat(32);
  const records = recordsKeypairFrom(new Uint8Array(Buffer.from(companyKey, 'hex')));
  const leaf = `a${n}`.repeat(32);
  return {
    leaf,
    signing,
    companyKey,
    role,
    entry: aDirectorySeat(leaf, {
      person: `usr_${n}`,
      signingKey: signing.publicKey.toLowerCase(),
      wrappingKey: records.publicKey,
      /* One wallet is one vote, so each seat is its own wallet. */
      committeeKey: { tag: 'schnorr', value: leaf },
      role,
      retired: null
    }),
    opener: {
      signerId: leaf,
      keyOf: (w: Parameters<typeof unwrapKey>[0]) => unwrapKey(w, records.secret),
      companyCopy: openedWithTheCompanyKey(company, heldAt)
    }
  };
};
export type Seat = ReturnType<typeof seatOf>;

/** The company's service: every version filed, as the wire carries it, and the versions entered in its records. */
export const aService = () => ({
  filed: [] as SealedCompanyRecord[],
  entered: [] as number[],
  digests: new Map<number, string>(),
  puts: 0,
  /* How many filings the service keeps without the entry sent with them, and how many entries sent alone it refuses, from the next. */
  loseEntries: 0,
  failEntries: 0,
  /* The versions it serves as other bytes. */
  altered: new Map<number, SealedCompanyRecord>(),
  versionsFail: false,
  /* What happens at the service just before it takes the next filing: another seat filing first, in a race. */
  beforePut: null as (() => Promise<void>) | null,
  /* How the service answers the next filing instead of taking it, when set. */
  putAnswer: null as { status: number; body: { error: string } } | null,
  /* The versions the company's records anchor, as the directory read gives them. */
  anchored: new Map<string, HeldVersion[]>(),
  /* The time of the network's newest block, which is also when every version above was anchored. */
  chainTime: Date.parse('2026-12-01T09:00:00.000Z')
});
export type Service = ReturnType<typeof aService>;

/** The company as this device reads it: the seats in its directory, those the chain holds, and the bar a policy change needs. */
export interface Company {
  readonly directory: Seat['entry'][];
  readonly onChain: string[];
  readonly bar: number;
  /** Why this device seals nothing new now, as the company's keys say while a removal waits for the key to change. */
  readonly notSealing?: string;
}

/** The record a test files: its kind and id, and the company it is filed under. */
export interface RecordFiled {
  readonly company: string;
  readonly kind: CompanyRecordKind;
  readonly id: string;
}

const statusOf = (message: string, status: number, extra: object = {}) =>
  Object.assign(new Error(message), { status }, extra);

/** The company's reach as seat `me` holds it, over the service `s`, every door a test does not stand in refusing by name. */
export const reachOf = (record: RecordFiled, me: Seat, s: Service, co: Company): CompanyReach => {
  const { company, kind, id } = record;
  const path = `/api/accounts/${company}/records/${kind}/${id}`;
  const versions = () => s.filed.map((v) => toCompanyWire(s.altered.get(v.version) ?? v));
  const entries = () =>
    s.entered.map((version) => ({
      store: 'company' as const,
      kind,
      id,
      version,
      digest: s.digests.get(version) ?? '',
      filedBy: {
        publicKey: s.filed.find((v) => v.version === version)?.filedBy?.publicKey ?? me.signing.publicKey,
        signature: ''
      }
    }));
  return viewOverItsApi(
    aCompanyReachServing({
      accountId: company,
      label: LABEL,
      account: accountAddressFrom(ACCOUNT),
      leaf: me.leaf,
      companyKey: me.companyKey,
      opener: me.opener,
      builder: aWorkerAnswering({
        accountPresence: async () => ({ held: true, blockHeight: 1, blockTime: s.chainTime, ttl: 0 })
      }),
      seat: {
        signerId: me.leaf,
        signingSecret: me.signing.secret,
        wrappingSecret: '02'.repeat(32),
        blinding: '03'.repeat(32),
        scope: 'cc'.repeat(32)
      },
      companyKeys: {
        ...aCompanyKeyHere(),
        keyAt: keyAtZero,
        sealing: () => {
          if (co.notSealing !== undefined) throw new CompanyKeyBeingChanged(co.notSealing);
          return { key: COMPANY_KEY, epoch: 0 };
        }
      },
      /* The record's versions as the step's view reads them: every version the service holds. */
      records: async (asked) => {
        if (s.versionsFail) throw statusOf('the service answered 503', 503);
        return asked.map((r) => (r.kind === kind && r.id === id ? { versions: versions() } : null));
      },
      api: async (p: string, init?: RequestInit) => {
        if (p === `/api/accounts/${company}/manifest/entries` && init?.method === 'POST') {
          if (s.failEntries > 0) {
            s.failEntries -= 1;
            throw statusOf('the service answered 503', 503);
          }
          const body: { entries: { version: number; digest: string }[] } = JSON.parse(String(init.body));
          for (const e of body.entries) {
            s.entered.push(e.version);
            s.digests.set(e.version, e.digest);
          }
          return {};
        }
        if (p.startsWith(`${path}/`) && /^\d+$/u.test(p.slice(path.length + 1)) && init?.method === 'PUT') {
          const before = s.beforePut;
          s.beforePut = null;
          await before?.();
          if (s.putAnswer !== null) throw statusOf(s.putAnswer.body.error, s.putAnswer.status, s.putAnswer);
          s.puts += 1;
          const wire: { digest: string } = JSON.parse(String(init.body));
          const rec = fromCompanyWire(wire, { company, kind, id }).sealed;
          if (rec.version !== s.filed.length + 1) {
            throw statusOf('version already filed', 409, { body: { refused: 'version-already-filed' } });
          }
          s.filed.push(rec);
          /* Written with the entry it carries, as the service writes the two. */
          if (s.loseEntries > 0) s.loseEntries -= 1;
          else if (rec.entry !== undefined) {
            s.entered.push(rec.entry.version);
            s.digests.set(rec.entry.version, rec.entry.digest);
          }
          return { filed: true, version: rec.version, digest: wire.digest };
        }
        /* Every version of the record, as the store reads a version told taken back through the step's view. */
        if (p === `/api/accounts/${company}/records/read` && init?.method === 'POST') {
          const body: { records: { kind: string; id: string }[] } = JSON.parse(String(init.body));
          return {
            records: body.records.map((r) =>
              r.kind === kind && r.id === id
                ? { kind: r.kind, id: r.id, versions: versions() }
                : { kind: r.kind, id: r.id, filed: null }
            )
          };
        }
        throw statusOf(`not served here: ${p}`, 500);
      },
      judges: judgesServing({
        directoryHereFor: () => async () => {
          const base = await aDirectoryWith(company, co.directory);
          return {
            ...base,
            at: () => ({ dir: base.dir, digests: [] }),
            holders: { ...base.holders, seats: co.onChain, approvals: co.bar, seatBar: co.bar },
            records: {
              ...base.records,
              history: s.anchored,
              held: () => ({ ...base.holders, seats: co.onChain, approvals: co.bar, seatBar: co.bar }),
              notYetAnchored: entries(),
              landedOf: async () => ({ at: s.chainTime, recoveredSince: false }),
              reached: { seq: 4, head: 'ab'.repeat(32), root: 'cd'.repeat(32), dirVersion: 1 }
            }
          };
        },
        filingJudgeFor: () => async () => () => null
      })
    })
  );
};

/** The act's request for the company, with the fields it names. */
export const intentOf = (
  name: ActIntent['name'],
  company: string,
  fields: Readonly<Record<string, string>> = {}
): ActIntent => ({
  name,
  fields: { record: company, company: LABEL, account: ACCOUNT, ...fields }
});

/** A step's context over the saved keys that pin only the company, and what the step told the page. */
export const ctxOf = (i: ActIntent) => {
  const told: Record<string, unknown>[] = [];
  const ctx = aStepContext({
    intent: i,
    steps: 4,
    tell: (x) => {
      told.push(x);
    },
    keys: pinnedIn({ accounts: {} }, LABEL, ACCOUNT),
    call: async () => ({ status: 404, body: {} })
  });
  return { ctx, told };
};

/** The doors an act takes beside the company's reach: a chain and a vault worker nothing here reaches. */
export const actDoors = (reachFor: () => Promise<CompanyReach>) => ({
  chain: () => aChainServing({}),
  builder: () => aWorkerAnswering({}),
  pause: async () => undefined,
  reachFor
});
