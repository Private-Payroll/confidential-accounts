/** A vault's start and its secret, answered in the proving worker and handed back as base64; the seat's signing
 * secret and the vault's secret are kept here by nothing. */
import type { ChargedState } from '@midnight-ntwrk/compact-runtime';
import { fromBase64, toBase64 } from 'vaults-core/core/base64-bytes.js';
import { approvalMarkerOf } from 'vaults-core/midnight/account-rounds-read.js';
import { payoutChainFromWire } from 'vaults-core/midnight/one-block-read.js';
import type { CopiesTreeCircuits } from 'vaults-core/midnight/sealed-copies-tree.js';
import {
  readersOnTheChain,
  type RoundMadeOf,
  type RoundStanding,
  type SecretRun,
  secretRunOf,
  type StartStanding,
  startStandingOf
} from 'vaults-core/midnight/vault-start.js';

import type { VaultBuilderDeps } from './vault-builder.js';
import { buildSetNonceSecret, buildWriteSecretCopy, type SecretRunOnTheWire } from './vault-secret-built.js';
import type { VaultAnswer, VaultAsk } from './vault-worker-client.js';
import type { WorkerDeps } from './vault-worker-entry.js';

/** How far a vault's start has got, as the worker read both ledgers at one block: the adoption, and once the
 * company's record of the secret is read, the first secret run, the secret and each sealed copy. */
export interface StartStandingOnTheWire {
  readonly adopted: boolean;
  readonly removals: number;
  readonly adoption: RoundStanding & RoundMadeOf;
  readonly secret?: {
    readonly set: boolean;
    readonly another: boolean;
    readonly held: string;
    readonly landed: readonly string[];
    readonly earlier?: { readonly secret: string } | { readonly unheld: true } | null;
    readonly rootIsThisRuns: boolean;
    readonly run:
      | (RoundStanding &
          RoundMadeOf & {
            readonly opensAt: string;
            readonly closesAt: string;
            readonly inWindow: boolean;
            readonly beforeARemoval: boolean;
          })
      | null;
    readonly raise?: RoundMadeOf & { readonly proposal: string; readonly opensAt: string; readonly closesAt: string };
    readonly written: readonly boolean[];
    readonly started: boolean;
  };
}

type Asked<K extends VaultAsk['ask']> = Extract<VaultAsk, { ask: K }>;
type Answered<K extends VaultAsk['ask']> = Extract<VaultAnswer, { ask: K }>;

/** The first secret run, as it crosses to the page. */
export const secretRunToWire = (r: SecretRun): SecretRunOnTheWire => ({
  vault: r.vault,
  previous: r.previous,
  commitment: r.commitment,
  copiesRoot: r.copiesRoot,
  count: r.count.toString(),
  edge: r.edge.map((s) => ({ sibling: s.sibling.toString(), goesLeft: s.goesLeft })),
  details: r.details,
  nonce: r.nonce,
  salt: r.salt,
  asset: r.asset,
  root: r.root,
  payees: r.payees.toString(),
  path: r.path.map((s) => ({
    sibling: s.sibling.toString(),
    siblingSum: s.siblingSum.toString(),
    goesLeft: s.goesLeft
  })),
  copies: r.copies.map((c) => ({
    reader: c.reader,
    parts: [...c.parts],
    path: c.path.map((s) => ({ sibling: s.sibling.toString(), goesLeft: s.goesLeft }))
  }))
});

/** Where a vault's start stands, as it crosses to the page. */
export const standingToWire = (s: StartStanding): StartStandingOnTheWire => {
  if (s.secret === undefined) return { adopted: s.adopted, adoption: s.adoption, removals: s.removals };
  const { run, raise, written, ...rest } = s.secret;
  return {
    adopted: s.adopted,
    adoption: s.adoption,
    removals: s.removals,
    secret: {
      ...rest,
      run: run === null ? null : { ...run, opensAt: run.opensAt.toString(), closesAt: run.closesAt.toString() },
      ...(raise === undefined
        ? {}
        : { raise: { ...raise, opensAt: raise.opensAt.toString(), closesAt: raise.closesAt.toString() } }),
      written: [...written]
    }
  };
};

/** How far a vault's start has got, read here from both contracts at one block; with the secret the page opened,
 * the first secret run is made here too, with the contracts' own functions. */
export function startStandingAnswered(d: WorkerDeps, ask: Asked<'start-standing'>): Answered<'start-standing'> {
  const circuits = { vault: d.vault.pureCircuits, account: d.accountPure };
  const ledgerOf = <L>(b64: string, read: (data: ChargedState) => L): L =>
    read(d.runtimeState.deserialize(fromBase64(b64)).data);
  const account = ledgerOf(ask.accountState, d.accountLedger);
  const run =
    ask.secret === undefined
      ? undefined
      : secretRunOf(circuits, {
          vault: ask.vault,
          secret: ask.secret,
          readers: readersOnTheChain(account, ask.readers ?? []),
          ...(ask.previous === undefined ? {} : { previous: ask.previous })
        });
  /* This seat's approval marker, made with the account's own derivation; the signing secret stays in this worker. */
  const markerOf =
    ask.seat === undefined ? undefined : approvalMarkerOf(d, { account: ask.account, signingSecret: ask.seat });
  const standing = startStandingOf(circuits, {
    vault: ask.vault,
    account,
    vaultLedger: ledgerOf(ask.vaultState, d.vault.ledger),
    ...(run === undefined ? {} : { run, ...(ask.earlier === undefined ? {} : { earlier: ask.earlier }) }),
    now: BigInt(ask.now),
    ...(ask.window === undefined
      ? {}
      : { window: { opensAt: BigInt(ask.window.opensAt), closesAt: BigInt(ask.window.closesAt) } }),
    ...(markerOf === undefined
      ? {}
      : {
          approvedHere: (id: Uint8Array) =>
            account.approvals.member(id) && account.approvals.lookup(id).member(markerOf(id))
        }),
    ...(ask.again === undefined ? {} : { again: ask.again })
  });
  return {
    id: ask.id,
    ok: true,
    ask: 'start-standing',
    standing: standingToWire(standing),
    ...(run === undefined ? {} : { run: secretRunToWire(run) })
  };
}

/** The vault's secret set under its approved run, built against one block's view of both contracts. */
export async function setNonceSecretAnswered(
  withNetwork: VaultBuilderDeps,
  ask: Asked<'set-nonce-secret'>
): Promise<Answered<'set-nonce-secret'>> {
  const built = await buildSetNonceSecret(withNetwork, {
    vault: ask.vault,
    account: ask.account,
    run: ask.run,
    secret: ask.secret,
    earlier: ask.earlier,
    proposal: ask.proposal,
    opensAt: ask.opensAt,
    closesAt: ask.closesAt,
    chain: payoutChainFromWire(ask.chain)
  });
  return { id: ask.id, ok: true, ask: 'set-nonce-secret', tx: toBase64(built.proven) };
}

/** One sealed copy of the run's secret written into the vault. */
export async function writeSecretCopyAnswered(
  withNetwork: VaultBuilderDeps,
  circuits: CopiesTreeCircuits,
  ask: Asked<'write-secret-copy'>
): Promise<Answered<'write-secret-copy'>> {
  const built = await buildWriteSecretCopy(withNetwork, {
    circuits,
    vault: ask.vault,
    run: ask.run,
    place: ask.place,
    state: fromBase64(ask.state),
    parameters: typeof ask.parameters === 'string' ? fromBase64(ask.parameters) : new Uint8Array(0)
  });
  return { id: ask.id, ok: true, ask: 'write-secret-copy', tx: toBase64(built.proven) };
}
