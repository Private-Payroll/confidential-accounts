/** A vault's secret run as the company's proposals hold it: the record a raise seals, what a signer's device opens
 * from it, and its record written down once the vault takes money under the new secret. */
import { keyOf, type KeysHeld } from 'vaults-core/core/company-key.js';
import { type Hex, HEX64, type Sealed } from 'vaults-core/core/crypto.js';
import { parseCanonical, unseal } from 'vaults-core/core/crypto.js';
import {
  proposalFilingRefusal,
  raiseByOf,
  raiseMayStillLandAt,
  sealVaultSecretProposal,
  VAULT_SECRET
} from 'vaults-core/core/proposal-filing.js';
import { openRecord } from 'vaults-core/core/sealed-records.js';
import type { SealedProposal } from 'vaults-core/core/types.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { SECRET_COPY_CELLS } from 'vaults-core/midnight/on-chain-seal.js';

import { refusedBeforeSending } from './hand-over.js';
import { ownCopyAmong } from './own-copy-opened.js';
import type { CreateVaultDoors } from './vault-doors.js';
import { readTheSecretBack, type RunSecret } from './vault-pool-opened.js';
import { theVaultReadForItsStart } from './vault-read-here.js';
import { ownChainSecret, recordSecretsOf } from './vault-secret-to-spend.js';
import {
  carriedOutWrittenDown,
  raiseMayStillLand,
  standingNow,
  type StartRound,
  type StartStanding,
  ZERO_HEX
} from './vault-start-steps.js';
import { AnotherSecretOpen, VaultStartOwed } from './vault-start-stops.js';
import type { SecretRunOnTheWire } from './vault-worker-client.js';

/** The summary each secret run's record is sealed with: setting a new vault up, or replacing its secret. */
export const FIRST_SECRET_SUMMARY = 'Finish setting up a new vault';
export const NEW_SECRET_SUMMARY = "Replace the vault's secret";

/** True for a run that sets a vault's first secret: it replaces no commitment. */
export const replacesNothing = (previous: string | undefined): boolean =>
  previous === undefined || /^0*$/u.test(previous);

/**
 * A vault's secret run in the form its record is sealed in. The secret and the run's nonce are never in the record. The
 * run's public parts go to the service only after the call that set the secret has put them on the chain.
 */
export const secretRunRound = (
  doors: CreateVaultDoors,
  vault: Hex,
  run: SecretRunOnTheWire,
  round: {
    readonly proposal: string;
    readonly payload: string;
    readonly named: string;
    readonly salt: string;
    readonly opensAt: string;
    readonly closesAt: string;
  },
  summary: string
): StartRound => {
  const first = replacesNothing(run.previous);
  const previous = first ? {} : { previous: String(run.previous).toLowerCase() as Hex };
  return {
    what: first ? 'raising its first secret' : 'raising its new secret',
    called: first ? 'first secret run' : 'secret run',
    raised: 'run',
    chainId: round.proposal,
    digest: round.payload,
    salt: round.salt,
    named: round.named,
    parts: {
      root: String(run.root).toLowerCase(),
      opensAt: String(round.opensAt),
      closesAt: String(round.closesAt),
      salt: String(run.salt).toLowerCase(),
      nonce: String(run.nonce).toLowerCase(),
      copiesRoot: String(run.copiesRoot).toLowerCase(),
      count: String(run.count),
      ...previous
    },
    seal: (key) =>
      sealVaultSecretProposal({
        accountId: doors.proposals.accountId,
        viewingKey: key,
        summary,
        run: {
          vault,
          root: run.root as Hex,
          payees: String(run.payees),
          opensAt: String(round.opensAt),
          closesAt: String(round.closesAt),
          ...previous,
          copies: run.copies.map((c) => ({
            reader: String(c.reader).toLowerCase() as Hex,
            parts: c.parts.map((p) => String(p).toLowerCase() as Hex)
          }))
        },
        change: { asset: run.asset, amount: 0n, batchDigest: ZERO_HEX as Hex, salt: round.salt as Hex },
        proposedBy: doors.me.signerId
      })
  };
};

/** A record of one of a vault's start rounds or secret runs, as this device opens it. */
interface StartRecordOpened {
  readonly kind: string;
  readonly vault: string;
  /** A run's window. */
  readonly window?: { readonly opensAt: bigint; readonly closesAt: bigint };
  /** The commitment a secret run replaces; absent for a first secret. */
  readonly previous?: Hex;
  /** Every reader's sealed copy of a secret run's secret; absent in a record sealed before runs carried them. */
  readonly copies?: readonly { readonly reader: Hex; readonly parts: readonly Hex[] }[];
  /** For the adoption of a vault the company retired, the proposal that retired it, which the adoption is made from. */
  readonly again?: Hex;
}

const copiesIn = (x: unknown): StartRecordOpened['copies'] | null => {
  if (!Array.isArray(x)) return null;
  const copies = x.map((c: { reader?: unknown; parts?: unknown }) => {
    const parts = Array.isArray(c?.parts) ? c.parts.filter((p: unknown): p is Hex => typeof p === 'string') : [];
    return typeof c?.reader === 'string' &&
      HEX64.test(c.reader) &&
      Array.isArray(c.parts) &&
      c.parts.length === SECRET_COPY_CELLS &&
      parts.length === SECRET_COPY_CELLS &&
      parts.every((p) => HEX64.test(p))
      ? { reader: c.reader, parts }
      : null;
  });
  const whole = copies.filter((c) => c !== null);
  return whole.length === copies.length ? whole : null;
};

/** A record of a vault's start opened with the company's keys; null for one this device cannot open, or whose
 * `previous` or copies are not of the shape a raise seals. */
export const startRecordOpened = (keys: KeysHeld, rec: SealedProposal): StartRecordOpened | null => {
  try {
    const key = keyOf(keys, rec.keyEpoch);
    const envelope = openRecord<{ kind: string; sealedPayload: Sealed }>('proposals', rec.accountId, rec.sealed, key);
    const body = parseCanonical<{
      vault?: unknown;
      opensAt?: unknown;
      closesAt?: unknown;
      previous?: unknown;
      copies?: unknown;
      again?: unknown;
    }>(unseal(envelope.sealedPayload, key));
    if (typeof body.vault !== 'string') return null;
    const digits = (x: unknown): x is string => typeof x === 'string' && /^[0-9]{1,20}$/u.test(x);
    const window =
      digits(body.opensAt) && digits(body.closesAt)
        ? { opensAt: BigInt(body.opensAt), closesAt: BigInt(body.closesAt) }
        : undefined;
    if (body.previous !== undefined && (typeof body.previous !== 'string' || !HEX64.test(body.previous))) return null;
    if (body.again !== undefined && (typeof body.again !== 'string' || !HEX64.test(body.again))) return null;
    const copies = body.copies === undefined ? undefined : copiesIn(body.copies);
    if (copies === null) return null;
    return {
      kind: envelope.kind,
      vault: body.vault.toLowerCase(),
      ...(window === undefined ? {} : { window }),
      ...(body.previous === undefined ? {} : { previous: body.previous as Hex }),
      ...(copies === undefined ? {} : { copies }),
      ...(body.again === undefined ? {} : { again: body.again as Hex })
    };
  } catch {
    /* A record this device cannot open is passed over, as one of another kind is. */
    return null;
  }
};

/**
 * This signer's own copy, from the chain, of the last secret whose copies were all written. Null when there is none
 * this device can open.
 */
const ownCopyLastWritten = async (doors: CreateVaultDoors, vault: Hex): Promise<Hex | null> => {
  if (doors.builder.ownChainCopy === undefined) return null;
  try {
    const { view } = await theVaultReadForItsStart(doors, vault);
    return view.state === undefined ? null : (await ownChainSecret(doors, vault, view.state, 'copies-written')).secret;
  } catch {
    /* A chain that cannot be read gives no copy: the records' secrets stand alone, and the carry names what it lacks. */
    return null;
  }
};

/** Every secret this device holds for the vault: the records' (oldest first), then its own copy on the chain of the
 * last secret whose copies were all written. Empty when neither gives one. */
export async function heldSecretsOf(doors: CreateVaultDoors, vault: Hex): Promise<readonly Hex[]> {
  const filed = await recordSecretsOf(doors, vault);
  const own = await ownCopyLastWritten(doors, vault);
  return own === null || filed.includes(own) ? filed : [...filed, own];
}

/**
 * The secret a run sets, opened from this signer's own sealed copy in its record. A record with no copies is a first
 * secret's, read back from the company's records. Null when this signer has no copy, or it does not open.
 */
export async function runSecretOfTheRecord(
  doors: CreateVaultDoors,
  vault: Hex,
  opened: StartRecordOpened
): Promise<RunSecret | null> {
  if (opened.copies === undefined) {
    if (!replacesNothing(opened.previous)) throw new Error("the run's record holds no sealed copy of its secret");
    return readTheSecretBack(doors, vault);
  }
  const secret = ownCopyAmong(doors.me, vault, opened.copies);
  if (secret === null) return null;
  return {
    secret,
    readers: opened.copies.map((c) => c.reader),
    ...(opened.previous === undefined ? {} : { previous: opened.previous }),
    earlier: await heldSecretsOf(doors, vault)
  };
}

/**
 * **A SECRET RUN THIS DEVICE MAY STILL ACT ON**: open on the account, inside its window, and raised after the last
 * removal the account counted. The one rule every step that approves, carries or relies on a run reads.
 */
export const runLive = (
  run: { readonly open: boolean; readonly inWindow: boolean; readonly beforeARemoval: boolean } | null | undefined
): boolean => run != null && run.open && run.inWindow && !run.beforeARemoval;

/** A step of checking the company's open proposals; any failure refuses, naming that they could not be checked. */
async function proposalsChecked<T>(vault: Hex, step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (e) {
    throw refusedBeforeSending(
      new VaultStartOwed(
        vault,
        `the company's proposals could not be checked against the chain, so no secret run was raised (${messageOf(e)}). Nothing was sent.`
      )
    );
  }
}

/** Where a secret run stands at the block `at` was read at, with `secret` and a run's `window`: the run's identity over that window. */
const standingOver = async (
  doors: CreateVaultDoors,
  vault: Hex,
  at: StartStanding,
  secret: RunSecret,
  window: { readonly opensAt: bigint; readonly closesAt: bigint }
) => {
  const read = (
    await doors.builder.startStanding({
      vault,
      account: at.chain.account,
      accountState: at.chain.accountState,
      vaultState: at.chain.vaultState,
      now: at.now.toString(),
      secret: secret.secret,
      readers: secret.readers,
      ...(secret.previous === undefined ? {} : { previous: secret.previous }),
      window: { opensAt: window.opensAt.toString(), closesAt: window.closesAt.toString() }
    })
  ).standing.secret;
  /* Asked with a secret, the worker always reads where its run stands; an answer without it is no answer. */
  if (read === undefined) throw new Error("the chain's answer did not say where that run stands");
  return read;
};

/** The run is set, or the account holds it under `id` (over any window, not only the run it reports): its raise landed. */
export const landedOrSet = (n: StartStanding, id: string): boolean =>
  n.standing.secret?.set === true ||
  [...(n.standing.secret?.landed ?? []), n.standing.secret?.run?.proposal ?? ''].some(
    (x) => x.toLowerCase() === id.toLowerCase()
  );

/**
 * The company's proposals open for this vault's secret runs that this device opens and believes, with their window.
 * Throws as the service's read did; each caller says what it was reading for.
 */
async function secretRecordsOpen(doors: CreateVaultDoors, vault: Hex) {
  const p = doors.proposals;
  const open = (await p.service.sealedProposals(p.accountId)).filter(
    (r) => r.accountId === p.accountId && (r.status === 'open' || r.status === 'approved')
  );
  return open.flatMap((rec) => {
    const opened = proposalFilingRefusal(p.accountId, rec) !== null ? null : startRecordOpened(p.companyKeys, rec);
    return opened === null ||
      opened.kind !== VAULT_SECRET ||
      opened.vault !== vault.toLowerCase() ||
      opened.window === undefined
      ? []
      : [{ rec, opened, window: opened.window }];
  });
}

/**
 * An earlier run of this secret that still counts: open on the chain (`live`), or able to reach it; null for none. One
 * that can no longer land is skipped, not withdrawn, so a signer who left cannot hold anything up.
 */
export async function secretRunStillStanding(
  doors: CreateVaultDoors,
  vault: Hex,
  at: StartStanding,
  secret: RunSecret,
  onChain: string | null
): Promise<{
  readonly window: { readonly opensAt: bigint; readonly closesAt: bigint };
  readonly live: boolean;
} | null> {
  const first = replacesNothing(secret.previous);
  const called = first ? 'first secret run' : 'secret run';
  let open: Awaited<ReturnType<typeof secretRecordsOpen>>;
  try {
    open = await secretRecordsOpen(doors, vault);
  } catch (e) {
    throw new VaultStartOwed(
      vault,
      `the company's proposals could not be read, so raising its ${first ? 'first' : 'new'} secret was not sent (${messageOf(e)}).`
    );
  }
  for (const { rec, window } of open) {
    /* A record whose run is not this secret's names another raise, and is passed over below. */
    const s = await proposalsChecked(vault, () => standingOver(doors, vault, at, secret, window));
    const raise = s.raise;
    if (
      raise === undefined ||
      raise.proposal.toLowerCase() !== String(rec.chainId).toLowerCase() ||
      raise.payload.toLowerCase() !== String(rec.digest).toLowerCase()
    )
      continue;
    const r = s.run;
    if (r != null && r.proposal.toLowerCase() === raise.proposal.toLowerCase() && runLive(r))
      return { window, live: true };
    if (rec.raisedAt || String(rec.chainId).toLowerCase() === onChain?.toLowerCase()) continue;
    const heldNow = async (): Promise<boolean> =>
      landedOrSet(await standingNow(doors, vault, secret), String(rec.chainId));
    if (await raiseMayStillLand(doors, vault, rec, { called, raised: 'run' }, heldNow)) return { window, live: false };
  }
  return null;
}

/**
 * Refuses a new secret while a run for another one is open on the chain or may still land, so that the signers approve
 * that run instead. Pass null to ask before a secret is made. @throws AnotherSecretOpen naming that run
 */
export async function noOtherRunStanding(
  doors: CreateVaultDoors,
  vault: Hex,
  at: StartStanding,
  secret: RunSecret | null
): Promise<void> {
  const nowMs = doors.clock?.() ?? Date.now();
  let open: Awaited<ReturnType<typeof secretRecordsOpen>>;
  try {
    open = await secretRecordsOpen(doors, vault);
  } catch (e) {
    throw refusedBeforeSending(
      new VaultStartOwed(
        vault,
        `the company's proposals could not be read, so no secret run was raised (${messageOf(e)}). Nothing was sent.`
      )
    );
  }
  for (const { rec, opened, window } of open) {
    if (opened.copies === undefined) continue;
    /* A run with no copy of its secret this signer opens is not one this device can approve, so it holds nothing up here. */
    const other = await proposalsChecked(vault, () => runSecretOfTheRecord(doors, vault, opened));
    if (other === null || other.secret === secret?.secret.toLowerCase()) continue;
    const s = await proposalsChecked(vault, () => standingOver(doors, vault, at, other, window));
    if (s.set || s.raise?.proposal.toLowerCase() !== String(rec.chainId).toLowerCase()) continue;
    const landed = s.landed.some((x) => x.toLowerCase() === String(rec.chainId).toLowerCase());
    const until = new Date(Number(window.closesAt) * 1000).toISOString();
    if (landed && runLive(s.run)) {
      throw refusedBeforeSending(
        new AnotherSecretOpen(
          vault,
          `the company's proposals hold ${rec.id}, another run setting a new secret for this vault, open on the ` +
            `chain until ${until}, so no other is raised beside it. Nothing was sent. Approve or carry that one; once it is carried, or its ` +
            'time has passed, pressing again raises this one.'
        )
      );
    }
    const raiseBy = raiseByOf(rec.createdAt, 'run');
    if (!landed && raiseMayStillLandAt(raiseBy, nowMs)) {
      throw new AnotherSecretOpen(
        vault,
        `the company's proposals hold ${rec.id}, another run setting a new secret for this vault, whose raise ` +
          `may still reach the chain until ${new Date(Number(raiseBy) * 1000).toISOString()}, so no other is raised beside it. Nothing was ` +
          'sent. Approve it once the chain holds it, or press again after that time.'
      );
    }
  }
}

/**
 * Marks each open record of this vault's secret run as carried out, once the chain shows the secret set and every copy
 * written. A record the service refuses does not stop the others.
 * @returns null when all were marked or none is open, else a sentence naming each that was not
 */
export async function secretWrittenDown(
  doors: CreateVaultDoors,
  vault: Hex,
  at: StartStanding,
  secret: RunSecret
): Promise<string | null> {
  const run = at.run;
  if (doors.proposals.carried === undefined || run === undefined || at.standing.secret?.started !== true) return null;
  const first = replacesNothing(secret.previous);
  let open: Awaited<ReturnType<typeof secretRecordsOpen>>;
  try {
    open = await secretRecordsOpen(doors, vault);
  } catch (e) {
    return (
      `The vault's ${first ? 'first secret run' : 'secret run'} is carried out on the chain, and the company's proposals could not be read to write it down: ` +
      `${messageOf(e).replace(/\.$/u, '')}. Pressing again writes it down.`
    );
  }
  const refused: string[] = [];
  for (const { rec, window } of open) {
    const raise = (
      await standingOver(doors, vault, at, secret, window).catch(() => {
        /* Not made again with this secret: another secret's record, not written down here. */
        return undefined;
      })
    )?.raise;
    if (raise === undefined || raise.proposal.toLowerCase() !== String(rec.chainId).toLowerCase()) continue;
    const no = await carriedOutWrittenDown(
      doors,
      vault,
      secretRunRound(doors, vault, run, raise, first ? FIRST_SECRET_SUMMARY : NEW_SECRET_SUMMARY)
    );
    if (no !== null) refused.push(`${rec.id}: ${no}`);
  }
  return refused.length === 0 ? null : refused.join(' ');
}
