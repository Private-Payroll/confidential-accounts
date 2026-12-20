/** A signer's device reads a vault's spending policy here, believing a version only as a seat it believes filed it and sealed it to seats it believes. */
import { MOST_ROLES_ASKED } from 'midnight-identity/profile/request';

import type { PolicyOpening } from '../../../contracts/src/witnesses.js';
import { type AssetId, assetIdHex } from '../../../src/core/assets.js';
import { type KeysHeld } from '../../../src/core/company-key.js';
import { canonical, type Hex } from '../../../src/core/crypto.js';
import type { BandInForce } from '../../../src/core/vault-approvers.js';
import { messageOf } from '../../../src/core/what-was-thrown.js';
import { isReaderId } from '../../../src/midnight/grants-record.js';
import { companyRecordEntry, recordKeyOf } from '../../../src/midnight/record-manifest.js';
import { type SealedCompanyRecord, verifiedCompanyFiler } from '../../../src/midnight/sealed-record-wire.js';
import { companyRecordKey, notOnTheChainNow } from '../../../src/midnight/seat-directory.js';
import {
  openSpendingPolicy,
  periodOf,
  PolicyNotOpenedHere,
  policyOpeningFor,
  type PolicyOpeningOnTheWire,
  SPENDING_POLICY_KIND,
  type SpendingPolicySecrets
} from '../../../src/midnight/spending-policy-record.js';
import type { PoolSigner } from '../../../src/midnight/vault-pool.js';
import type { SpendingPolicyKeys } from './governed-call-builder.js';
import { assetBlindingHere, type CompanyRecordsHere } from './run-rebuilt-here.js';
import {
  type DirectoryHere,
  judgeIn,
  kindAsked,
  namedHere,
  readersIn,
  readersOf,
  sealedToARetiredSeat
} from './vault-page-doors.js';
import type { VaultBuilderClient } from './vault-worker-client.js';

/** A vault's spending policies as this device reads and files them: the store's versions, this seat's secrets, the contract's keys, and the chain read through the wallet. */
export interface SpendingPoliciesHere {
  readonly versions: (id: string) => Promise<readonly SealedCompanyRecord[]>;
  readonly file: (rec: SealedCompanyRecord) => Promise<void>;
  /**
   * Many versions filed as one checked batch, each answered on its own in the order given, those filed entered with one
   * entry write; absent, each is filed alone through `file`.
   */
  readonly fileEach?: (recs: readonly SealedCompanyRecord[]) => Promise<readonly PromiseSettledResult<void>[]>;
  readonly me: { readonly signerId: string; readonly wrappingSecret: Hex };
  /** The worker's `spending-policy-keys` ask (`VaultBuilderClient.spendingPolicyKeys`). */
  readonly keys: VaultBuilderClient['spendingPolicyKeys'];
  /**
   * The same ask for many at once (`VaultBuilderClient.spendingPolicyKeysOfEach`), each answered on its own; without it,
   * each is asked through `keys`, one ask each.
   */
  readonly keysOfEach?: VaultBuilderClient['spendingPolicyKeysOfEach'];
  /** For each key asked, lower-cased, what the account's map of roles holds under it, or null for nothing. */
  readonly onChain: (keys: readonly string[]) => Promise<ReadonlyMap<string, string | null>>;
  /** The readers of the read grants in force that read `policy`, as this device believes them: sealed to beside the seats. */
  readonly grantReaders: () => Promise<readonly PoolSigner[]>;
}

/** What reading a vault's policy needs of this device: the company's records, which carry the policies' own doors. */
export interface SpendingPolicyDoors {
  readonly records: CompanyRecordsHere;
  readonly accountId: string;
  readonly viewingKey: KeysHeld;
}

/** Where a vault stands for one currency, as this device read it. */
export type SpendingPolicyStanding =
  /** The vault carries no policy marker: it is paid as it always was, at its approvals, with no bands or limit. */
  | { readonly state: 'none'; readonly keys: SpendingPolicyKeys }
  /** The vault is under a policy, but none for this currency: the chain will charge no run of it, so none is paid. */
  | { readonly state: 'not-for-this-currency'; readonly keys: SpendingPolicyKeys }
  /** The vault's policy for this currency, opened here and making exactly the commitment the chain holds. */
  | {
      readonly state: 'set';
      readonly keys: SpendingPolicyKeys;
      readonly commitment: Hex;
      readonly policy: PolicyOpening;
      readonly opening: PolicyOpeningOnTheWire;
      readonly version: number;
    };

export const policiesOf = (records: CompanyRecordsHere): SpendingPoliciesHere => {
  if (records.spendingPolicies === undefined) {
    throw new PolicyNotOpenedHere(
      "This page cannot read the company's spending policies. Reload the page to get the current version."
    );
  }
  return records.spendingPolicies;
};

/** The account's blinding a currency's key is made with, from its first pay key. */
const blindingHere = async (doors: SpendingPolicyDoors): Promise<string> =>
  assetBlindingHere(doors.records, doors.accountId, doors.viewingKey);

/** The contract's own keys for this vault and currency, with `opening` the commitment it makes, and with `total` too the approvals its band needs. */
export const keysHere = async (
  doors: SpendingPolicyDoors,
  vault: string,
  asset: Hex,
  opening?: PolicyOpeningOnTheWire,
  total?: bigint
): Promise<SpendingPolicyKeys> =>
  policiesOf(doors.records).keys({
    vault: vault.toLowerCase(),
    asset,
    assetBlinding: await blindingHere(doors),
    ...(opening === undefined ? {} : { policy: opening }),
    ...(opening === undefined || total === undefined ? {} : { total: total.toString() })
  });

/** Whether a version leaves out a staying reader of the version before it, judged from the directory and the chain alone so every device agrees. */
const leavesOutAStayingReader = (
  here: DirectoryHere,
  before: SealedCompanyRecord | undefined,
  rec: SealedCompanyRecord
): boolean => {
  if (before === undefined) return false;
  const readers = readersOf(rec);
  const earlier = readersOf(before);
  return here.dir.seats.some(
    (x) =>
      earlier.has(x.seat.toLowerCase()) &&
      x.retired === null &&
      notOnTheChainNow(x, here.holders) === null &&
      !readers.has(x.seat.toLowerCase())
  );
};

/** The versions of one policy's record this device believes: signed by a seat that may file it, sealed to believed seats and to every staying reader of the version before. */
export async function believedVersions(
  doors: SpendingPolicyDoors,
  id: string
): Promise<readonly SealedCompanyRecord[]> {
  return (await versionsHere(doors, id)).believed;
}

/** The versions of one policy's record this device read: those whose filing and readers pass, and of those, those it believes. */
interface VersionsRead {
  readonly judged: readonly SealedCompanyRecord[];
  readonly believed: readonly SealedCompanyRecord[];
}

/** The versions `believedVersions` reads, with `judged` too: those whose filing and readers pass, before the rules about who left and who stays. */
async function versionsHere(doors: SpendingPolicyDoors, id: string): Promise<VersionsRead> {
  const policies = policiesOf(doors.records);
  const [served, here] = await Promise.all([
    policies.versions(id),
    doors.records.directory({ records: [{ store: 'company', kind: SPENDING_POLICY_KIND, id }] })
  ]);
  const judge = judgeIn(here);
  const seats = new Set(here.dir.seats.map((x) => x.seat.toLowerCase()));
  const passed = served.filter(
    (rec) =>
      rec.company === doors.accountId &&
      rec.kind === SPENDING_POLICY_KIND &&
      rec.id === id &&
      judge(
        verifiedCompanyFiler(rec),
        SPENDING_POLICY_KIND,
        companyRecordKey(SPENDING_POLICY_KIND, id),
        companyRecordEntry(rec)
      ) === null &&
      rec.wrapped.length > 0 &&
      rec.wrapped.every((w) => seats.has(String(w.signerId).toLowerCase()) || isReaderId(String(w.signerId)))
  );
  const anchored = new Map(
    (here.records.history.get(recordKeyOf({ store: 'company', kind: SPENDING_POLICY_KIND, id })) ?? []).map(
      (v) => [v.version, v] as const
    )
  );
  const believed: SealedCompanyRecord[] = [];
  for (const rec of [...passed].sort((a, b) => a.version - b.version)) {
    if (sealedToARetiredSeat(here, anchored.get(rec.version) ?? null, rec)) continue;
    if (leavesOutAStayingReader(here, believed[believed.length - 1], rec)) continue;
    believed.push(rec);
  }
  return { judged: passed, believed };
}

/** The seats this device believes now, each to the records key its own entry names: who a new version is sealed to. */
export const believedSigners = async (doors: SpendingPolicyDoors): Promise<readonly PoolSigner[]> => [
  ...(await readersIn(doors.records.directory).signers()),
  ...(await policiesOf(doors.records).grantReaders())
];

/** The commitment an opening makes, by the contract's own function. */
export const commitmentHere =
  (doors: SpendingPolicyDoors, vault: string, asset: Hex) =>
  async (opening: PolicyOpeningOnTheWire): Promise<Hex> => {
    const made = (await keysHere(doors, vault, asset, opening)).commitment;
    if (made === null)
      throw new PolicyNotOpenedHere('This device could not work out what the spending policy commits to.');
    return made;
  };

/** One vault, currency and opening of a policy whose contract keys are made. */
export interface OpeningAsked {
  readonly vault: string;
  readonly asset: Hex;
  readonly opening: PolicyOpeningOnTheWire;
}

/** The contract's keys and commitment for each of `asked`, in one ask of the worker (`keysOfEach`) where it has one, else one ask each. */
const keysOfEachOpening = async (
  doors: SpendingPolicyDoors,
  asked: readonly OpeningAsked[]
): Promise<readonly PromiseSettledResult<SpendingPolicyKeys>[]> => {
  if (asked.length === 0) return [];
  const policies = policiesOf(doors.records);
  const assetBlinding = await blindingHere(doors);
  const pairs = asked.map((a) => ({ vault: a.vault.toLowerCase(), asset: a.asset, assetBlinding, policy: a.opening }));
  return (policies.keysOfEach ?? ((each) => Promise.allSettled(each.map((one) => policies.keys(one)))))(pairs);
};

/** The commitment one key ask made for an opening: refused with the worker's reason, or when none was made. */
const commitmentMade = (m: PromiseSettledResult<SpendingPolicyKeys> | undefined): Hex => {
  if (m?.status === 'rejected') throw m.reason;
  const commitment = m?.value.commitment ?? null;
  if (commitment === null)
    throw new PolicyNotOpenedHere('This device could not work out what the spending policy commits to.');
  return commitment as Hex;
};

/** One version of a policy that opens on this device, with what it opens to. */
interface VersionOpened {
  readonly id: string;
  readonly rec: SealedCompanyRecord;
  readonly secrets: SpendingPolicySecrets;
  readonly policy: PolicyOpening;
}

/** The vault and currency a policy is read for, where the reader knows them. */
interface PolicyOf {
  readonly vault: string;
  readonly asset: Hex;
}

/** The versions of one policy this device opens, in the order the one in force is looked for: believed, newest first, then the judged. */
const versionsOpened = (
  id: string,
  read: VersionsRead,
  me: SpendingPoliciesHere['me'],
  judged: boolean,
  of?: PolicyOf
): VersionOpened[] => {
  const newestFirst = (recs: readonly SealedCompanyRecord[]) => [...recs].sort((a, b) => b.version - a.version);
  const notBelieved = judged ? read.judged.filter((rec) => !read.believed.includes(rec)) : [];
  return [...newestFirst(read.believed), ...newestFirst(notBelieved)].flatMap((rec) => {
    let opened: ReturnType<typeof openSpendingPolicy>;
    try {
      opened = openSpendingPolicy(rec, me);
    } catch {
      /* Not sealed to this seat, so not one this device reads; another version may be. */
      return [];
    }
    const { vault, asset } = opened.secrets;
    if (
      of !== undefined &&
      (vault.toLowerCase() !== of.vault.toLowerCase() || asset.toLowerCase() !== of.asset.toLowerCase())
    )
      return [];
    return [{ id, rec, secrets: opened.secrets, policy: opened.opening }];
  });
};

/** What an opening of one of `versions` commits to, made in one ask of the worker the first time one is wanted. */
export const commitmentsWhenWanted = (
  doors: SpendingPolicyDoors,
  versions: readonly SealedCompanyRecord[],
  vault: string,
  asset: Hex
): ((opening: PolicyOpeningOnTheWire) => Promise<Hex>) => {
  const commitments = async (): Promise<(opening: PolicyOpeningOnTheWire) => Hex> => {
    const openings = versionsOpened('', { judged: [], believed: versions }, policiesOf(doors.records).me, false, {
      vault,
      asset
    }).map((v) => v.secrets.opening);
    const made = await keysOfEachOpening(
      doors,
      openings.map((opening) => ({ vault, asset, opening }))
    );
    const byOpening = new Map(openings.map((o, i) => [canonical(o), made[i]] as const));
    return (opening) => commitmentMade(byOpening.get(canonical(opening)));
  };
  let made: Promise<(opening: PolicyOpeningOnTheWire) => Hex> | null = null;
  return async (opening) => (await (made ??= commitments()))(opening);
};

/** What the account holds under each of `keys`, read through the wallet in parts; a part that fails is asked key by key, so one stops no other. */
const heldOnTheChain = async (
  doors: SpendingPolicyDoors,
  keys: readonly string[]
): Promise<ReadonlyMap<string, PromiseSettledResult<string | null>>> => {
  const policies = policiesOf(doors.records);
  const asked = [...new Map(keys.map((k) => [k.toLowerCase(), k] as const)).values()];
  const parts: string[][] = [];
  for (let i = 0; i < asked.length; i += MOST_ROLES_ASKED) parts.push(asked.slice(i, i + MOST_ROLES_ASKED));
  const held = new Map<string, PromiseSettledResult<string | null>>();
  for (const part of await Promise.allSettled(parts.map((keysOfPart) => policies.onChain(keysOfPart)))) {
    /* A part that failed is not taken: each of its keys is asked alone below. */
    if (part.status === 'fulfilled')
      for (const [k, v] of part.value) held.set(k.toLowerCase(), { status: 'fulfilled', value: v });
  }
  const alone = asked.filter((k) => !held.has(k.toLowerCase()));
  const answered = await Promise.allSettled(
    alone.map(async (k) => (await policies.onChain([k])).get(k.toLowerCase()) ?? null)
  );
  for (const [i, k] of alone.entries()) held.set(k.toLowerCase(), answered[i]!);
  return held;
};

/** The version of policy `id` in force: the first opened here whose keys name it and whose opening makes the chain's commitment. */
const inForceAmong = (
  id: string,
  onChain: string,
  opened: readonly VersionOpened[],
  made: readonly PromiseSettledResult<SpendingPolicyKeys>[]
): VersionOpened | null => {
  for (const [i, o] of opened.entries()) {
    if (o.id !== id) continue;
    const m = made[i];
    if (m === undefined)
      throw new Error('This device was not given the keys of every version of the policy it asked about.');
    if (m.status === 'rejected') throw m.reason;
    if (
      m.value.policyKey.toLowerCase() === id.toLowerCase() &&
      String(m.value.commitment).toLowerCase() === onChain.toLowerCase()
    )
      return o;
  }
  return null;
};

/** What was read of a policy the chain holds a commitment for: that commitment, its versions, and what each opening commits to. */
interface PolicyHeld {
  readonly commitment: string;
  readonly versions: VersionsRead;
  /** What an opening of one of its versions commits to, from the one ask of the worker; refused as `commitmentsWhenWanted` refuses. */
  readonly commitmentOf: (opening: PolicyOpeningOnTheWire) => Hex;
}

/** Where one policy stands: in force, opened by none, not held, or refused with why. */
type PolicyInForce = { readonly id: string } & (
  | ({ readonly state: 'in-force'; readonly version: VersionOpened } & PolicyHeld)
  | ({ readonly state: 'opened-by-none' } & PolicyHeld)
  | { readonly state: 'not-held' }
  | { readonly state: 'refused'; readonly why: unknown }
);

/* One policy's answer from what `policiesInForceHere` read, in the order each read is needed; throws why it is refused. */
const policyAnswered = (
  id: string,
  onChain: PromiseSettledResult<string | null>,
  read: PromiseSettledResult<VersionsRead | null>,
  opened: readonly VersionOpened[],
  made: { readonly l: readonly PromiseSettledResult<SpendingPolicyKeys>[] } | { readonly e: unknown }
): PolicyInForce => {
  if (onChain.status === 'rejected') throw onChain.reason;
  if (onChain.value === null) return { id, state: 'not-held' };
  if (read.status === 'rejected') throw read.reason;
  if ('e' in made) throw made.e;
  const commitmentOf = (opening: PolicyOpeningOnTheWire): Hex =>
    commitmentMade(made.l[opened.findIndex((v) => v.id === id && canonical(v.secrets.opening) === canonical(opening))]);
  const policyHeld = { commitment: onChain.value, versions: read.value!, commitmentOf };
  const found = inForceAmong(id, onChain.value, opened, made.l);
  return found === null
    ? { id, state: 'opened-by-none', ...policyHeld }
    : { id, state: 'in-force', version: found, ...policyHeld };
};

/** The version in force of each spending policy, each answered on its own and found in one ask of the worker however many policies there are. */
export async function policiesInForceHere(
  doors: SpendingPolicyDoors,
  ids: readonly string[],
  o: {
    readonly judged: boolean;
    readonly held?: ReadonlyMap<string, PromiseSettledResult<string | null>>;
    readonly of?: ReadonlyMap<string, PolicyOf>;
  }
): Promise<readonly PolicyInForce[]> {
  const policies = policiesOf(doors.records);
  const held = o.held ?? (await heldOnTheChain(doors, ids));
  const onChain = ids.map(
    (id): PromiseSettledResult<string | null> =>
      held.get(id.toLowerCase()) ?? {
        status: 'rejected',
        reason: new PolicyNotOpenedHere('This device did not ask the chain about every spending policy it reads.')
      }
  );
  const committed = ids.filter((_, i) => {
    const c = onChain[i]!;
    return c.status === 'fulfilled' && c.value !== null;
  });
  /* Every policy the chain holds a commitment for declared at once, so the view proves them in one held read, not one for each. */
  if (committed.length > 0)
    await doors.records.directory({
      records: committed.map((id) => ({ store: 'company' as const, kind: SPENDING_POLICY_KIND, id }))
    });
  const read = await Promise.allSettled(
    ids.map((id, i) => {
      const c = onChain[i]!;
      return c.status === 'fulfilled' && c.value !== null ? versionsHere(doors, id) : Promise.resolve(null);
    })
  );
  const opened = ids.flatMap((id, i) => {
    const r = read[i]!;
    return r.status === 'fulfilled' && r.value !== null
      ? versionsOpened(id, r.value, policies.me, o.judged, o.of?.get(id))
      : [];
  });
  const made = await keysOfEachOpening(
    doors,
    opened.map((v) => ({ vault: v.secrets.vault, asset: v.secrets.asset, opening: v.secrets.opening }))
  ).then(
    (l) => ({ l }),
    (e: unknown) => ({ e })
  );
  return ids.map((id, i) => {
    try {
      return policyAnswered(id, onChain[i]!, read[i]!, opened, made);
    } catch (why) {
      return { id, state: 'refused', why };
    }
  });
}

/** A vault's spending policy for one currency as the chain holds it, opened here: the one place a policy is read on a device. */
export async function spendingPolicyHere(
  doors: SpendingPolicyDoors,
  input: PolicyPair
): Promise<SpendingPolicyStanding> {
  const policies = policiesOf(doors.records);
  const [standing] = await spendingPoliciesHere(doors, [input], (each) =>
    Promise.allSettled(each.map((one) => policies.keys(one)))
  );
  if (standing!.status === 'rejected') throw standing!.reason;
  return standing!.value;
}

/** One vault and currency whose spending policy is read. */
export interface PolicyPair {
  readonly vault: string;
  readonly asset: AssetId;
}

/** The commitment the chain holds for a pair's policy, or where a pair stands that has none: no policy, or none for its currency. */
const committedUnder = (
  keys: SpendingPolicyKeys,
  held: ReadonlyMap<string, string | null>
): string | SpendingPolicyStanding => {
  if ((held.get(keys.onKey.toLowerCase()) ?? null) === null) return { state: 'none', keys };
  return held.get(keys.policyKey.toLowerCase()) ?? { state: 'not-for-this-currency', keys };
};

/** A pair's keys and where the chain stands it, from what the chain holds under its keys; refused with why either was not read. */
const committedFor = (
  m: PromiseSettledResult<SpendingPolicyKeys> | undefined,
  held: ReadonlyMap<string, PromiseSettledResult<string | null>>
): { readonly keys: SpendingPolicyKeys; readonly under: string | SpendingPolicyStanding } => {
  if (m === undefined)
    throw new PolicyNotOpenedHere('This device was not given the keys of every vault and currency it asked about.');
  if (m.status === 'rejected') throw m.reason;
  const values = new Map<string, string | null>();
  for (const key of [m.value.onKey.toLowerCase(), m.value.policyKey.toLowerCase()]) {
    const h = held.get(key);
    if (h === undefined)
      throw new PolicyNotOpenedHere('This device did not ask the chain about every vault and currency it reads.');
    if (h.status === 'rejected') throw h.reason;
    values.set(key, h.value);
  }
  return { keys: m.value, under: committedUnder(m.value, values) };
};

/** Where a pair stands whose policy the chain holds a commitment for: set under the version in force, or refused with why. */
async function standingOf(
  doors: SpendingPolicyDoors,
  pair: PolicyPair,
  keys: SpendingPolicyKeys,
  a: PolicyInForce
): Promise<SpendingPolicyStanding> {
  if (a.state === 'refused') throw a.why;
  if (a.state === 'not-held') return { state: 'not-for-this-currency', keys };
  if (a.state === 'in-force') {
    const { version } = a;
    return {
      state: 'set',
      keys,
      commitment: a.commitment as Hex,
      policy: version.policy,
      opening: version.secrets.opening,
      version: version.rec.version
    };
  }
  const found = await policyOpeningFor(
    a.versions.believed,
    policiesOf(doors.records).me,
    { vault: pair.vault.toLowerCase() as Hex, asset: assetIdHex(pair.asset) as Hex, commitment: a.commitment as Hex },
    a.commitmentOf
  );
  return {
    state: 'set',
    keys,
    commitment: a.commitment as Hex,
    policy: found.opening,
    opening: found.secrets.opening,
    version: found.version
  };
}

/** Every pair's spending policy read together, each answered on its own; a failed ask of the worker refuses every pair with a policy set. */
export async function spendingPoliciesHere(
  doors: SpendingPolicyDoors,
  pairs: readonly PolicyPair[],
  keysOfEach: VaultBuilderClient['spendingPolicyKeysOfEach']
): Promise<readonly PromiseSettledResult<SpendingPolicyStanding>[]> {
  const assetBlinding = await blindingHere(doors);
  const made = await keysOfEach(
    pairs.map((p) => ({ vault: p.vault.toLowerCase(), asset: assetIdHex(p.asset), assetBlinding }))
  );
  const held = await heldOnTheChain(
    doors,
    made.flatMap((m) => (m.status === 'fulfilled' ? [m.value.onKey, m.value.policyKey] : []))
  );
  const committed = pairs.map((_, i) => {
    try {
      return { status: 'fulfilled', value: committedFor(made[i], held) } as const;
    } catch (reason) {
      return { status: 'rejected', reason } as const;
    }
  });
  const set = new Map<string, PolicyOf>();
  for (const [i, c] of committed.entries()) {
    if (c.status === 'fulfilled' && typeof c.value.under === 'string')
      set.set(c.value.keys.policyKey, { vault: pairs[i]!.vault, asset: assetIdHex(pairs[i]!.asset) as Hex });
  }
  const answers = new Map(
    (await policiesInForceHere(doors, [...set.keys()], { judged: false, held, of: set })).map((a) => [a.id, a] as const)
  );
  return Promise.allSettled(
    pairs.map(async (pair, i) => {
      const c = committed[i]!;
      if (c.status === 'rejected') throw c.reason;
      const { keys, under } = c.value;
      return typeof under === 'string' ? standingOf(doors, pair, keys, answers.get(keys.policyKey)!) : under;
    })
  );
}

/** What the raise checks need to know of a run's vault's spending policy, as this device read it for that run. */
export type PolicyForARun =
  /** This device could not read where the vault stands; nothing is raised or approved on a guess. */
  | { readonly state: 'unread'; readonly why: string }
  | { readonly state: 'none' }
  | { readonly state: 'not-for-this-currency' }
  /** The vault's policy for the run's currency: its period, the approvals its band needs and the limit per period. */
  | {
      readonly state: 'set';
      readonly version: number;
      readonly period: bigint | null;
      readonly required: bigint | null;
      readonly periodLimit: bigint;
    };

/** Where a run stands under its vault's spending policy; never throws, what could not be read is `unread` with why. */
export async function policyForARunHere(
  doors: SpendingPolicyDoors,
  run: {
    readonly vault: string;
    readonly asset: AssetId;
    readonly total: bigint;
    readonly opensAt: bigint;
    readonly closesAt: bigint;
  }
): Promise<PolicyForARun> {
  try {
    const standing = await spendingPolicyHere(doors, { vault: run.vault, asset: run.asset });
    if (standing.state !== 'set') return { state: standing.state };
    const band = (await keysHere(doors, run.vault, assetIdHex(run.asset) as Hex, standing.opening, run.total)).required;
    if (band === undefined)
      throw new PolicyNotOpenedHere("This device could not work out the approvals this run's band needs.");
    return {
      state: 'set',
      version: standing.version,
      period: periodOf(standing.policy, { opensAt: run.opensAt, closesAt: run.closesAt }),
      required: band === null ? null : BigInt(band),
      periodLimit: standing.policy.terms.periodLimit
    };
  } catch (e) {
    return {
      state: 'unread',
      why: messageOf(e)
        .replace(/\s*Nothing was built or sent\.\s*$/u, '')
        .replace(/\.?\s*$/u, '')
    };
  }
}

/** The terms of a policy, as a person sets them: four bands, a limit per period, and the periods. */
export type PolicyTermsOnTheWire = PolicyOpeningOnTheWire['terms'];

/** The most approvals any band of `terms` asks for: what the account raises its stored policy bar to once the policy is carried out. */
export const highestBandOf = (terms: PolicyTermsOnTheWire): number =>
  Math.max(...terms.bands.map((b) => Number(b.approvals)));

/** The highest band of every policy in force this device opens; with `strict`, a policy no version opens is refused instead of left out. */
export async function bandsInForceHere(
  here: SpendingPolicyDoors,
  o: { readonly strict?: boolean } = {}
): Promise<readonly BandInForce[]> {
  const ids = namedHere(
    await here.records.directory(kindAsked('company', SPENDING_POLICY_KIND)),
    'company',
    SPENDING_POLICY_KIND
  );
  const out: BandInForce[] = [];
  for (const policy of await policiesInForceHere(here, ids, { judged: false })) {
    if (policy.state === 'refused') throw policy.why;
    if (policy.state === 'in-force')
      out.push({
        vault: policy.version.secrets.vault.toLowerCase(),
        band: highestBandOf(policy.version.secrets.opening.terms)
      });
    else if (policy.state === 'opened-by-none' && o.strict === true) {
      throw new PolicyNotOpenedHere(
        "This device cannot open a spending policy one of the company's vaults holds now, so it cannot " +
          "count who approves that vault's runs at its bands once this change is carried out. A signer who may set spending " +
          'policies and can read it re-seals it from their own device; then try again.'
      );
    }
  }
  return out;
}
