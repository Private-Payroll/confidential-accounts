/**
 * The vault's notes and its secret, worked out in the vault worker from the state the page hands in and the chain's
 * history: a sealed copy, when the secret was set, whether a secret is the vault's, a step's coin, a coin's commitments.
 */
import { fromBase64 } from 'vaults-core/core/base64-bytes.js';
import { type Hex, HEX64 as HEX64_ASKED } from 'vaults-core/core/crypto.js';
import { messageOf, nameOf } from 'vaults-core/core/what-was-thrown.js';
import type { VaultCoin } from 'vaults-core/midnight/vault-coins.js';

import { historyHere } from './account-history-here.js';
import type { VaultBuilderDeps } from './vault-builder.js';
import type { VaultAnswer, VaultAsk, VaultRebuildAsked, VaultRebuilt } from './vault-worker-client.js';
import type { WorkerDeps } from './vault-worker-deps.js';

type RebuildAsk = Extract<VaultAsk, { ask: 'vault-rebuilt' }> & VaultRebuildAsked;
const bytesToHex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
/** The vault's ledger, read out of the contract state the page handed in. */
const ledgerHere = (d: Pick<WorkerDeps, 'vault' | 'runtimeState'>, state: string) =>
  d.vault.ledger(d.runtimeState.deserialize(fromBase64(state)).data);

/**
 * **THIS READER'S SEALED COPY OF THE VAULT'S SECRET, READ OFF THE STATE HANDED IN** under the commitment the ask names.
 * Only the page holds the key that opens it; nothing here can.
 */
async function ownChainCopyHere(d: WorkerDeps, ask: Extract<VaultAsk, { ask: 'own-chain-copy' }>) {
  const copies = await import('vaults-core/midnight/secret-copies-on-the-chain.js');
  const found = copies.readersCopyOnTheChain(ledgerHere(d, ask.state), d.vault.pureCircuits, {
    reader: String(ask.reader).toLowerCase() as Hex,
    of: ask.of === 'copies-written' ? 'copies-written' : 'commitment'
  });
  return { commitment: found.commitment, parts: found.parts === null ? null : found.parts.map(bytesToHex) };
}
/**
 * The account's removal count before the vault's secret `commitment` was set, from the histories of the vault and its
 * account at the indexer the person's own wallet names, never from the company's records or its service.
 */
async function secretSetAtHere(d: WorkerDeps, ask: Extract<VaultAsk, { ask: 'secret-set-at' }>): Promise<number> {
  const { removalsWhenTheSecretWasSet } = await import('./secret-set-on-the-chain.js');
  const data = (state: Uint8Array) => d.runtimeState.deserialize(state).data;
  const [vault, account] = await Promise.all(
    [ask.vault, ask.account].map((a) => historyHere(d, { ...ask, account: a }, "when the vault's secret was set was"))
  );
  return removalsWhenTheSecretWasSet(
    {
      vault: (state) => d.vault.ledger(data(state)),
      account: (state) => d.accountLedger(data(state))
    },
    { vault: vault!.steps, account: account!.steps },
    ask.commitment
  );
}

/** Whether the secret asked about is the one the vault's state commits to. */
async function secretIsTheVaultsHere(
  d: WorkerDeps,
  ask: Extract<VaultAsk, { ask: 'secret-is-the-vaults' }>
): Promise<Extract<VaultAnswer, { ask: 'secret-is-the-vaults' }>> {
  /* The vault's own commitment function over the secret, against the commitment the vault's state holds. */
  const hex = /^[0-9a-f]{64}$/iu;
  if (!hex.test(ask.vault) || !hex.test(ask.secret))
    throw new Error('that is not a vault and a secret, so nothing was compared.');
  const bytes = (h: string) => Uint8Array.from(h.match(/../gu)!, (x) => Number.parseInt(x, 16));
  const held = ledgerHere(d, ask.state).nonceCommitment;
  const worked = d.vault.pureCircuits.secretCommitmentOf(bytes(ask.vault), bytes(ask.secret));
  const matches = held.length === worked.length && held.every((b, i) => b === worked[i]) && held.some((b) => b !== 0);
  return { id: ask.id, ok: true, ask: 'secret-is-the-vaults', matches };
}

/**
 * How a rebuild names the vault's coins: the secrets given and every earlier one the vault links to its current one,
 * and this signer's sealed copy when `copyFor` asks; with no secret nothing is named, and an unnamed split journal is said.
 */
async function namingForTheRebuild(
  d: Pick<WorkerDeps, 'vault' | 'runtimeState'>,
  ask: RebuildAsk,
  vault: Hex,
  said: string[]
) {
  const read = String(ask.chain.nonceCommitment ?? '');
  const commitment = read.toLowerCase() as Hex;
  const splitJournal = new Map<Hex, Hex>(
    (ask.chain.splitJournal ?? []).map(([k, v]) => [String(k).toLowerCase() as Hex, String(v).toLowerCase() as Hex])
  );
  let secrets: readonly Hex[] = ask.secrets
    .map((x) => String(x).toLowerCase() as Hex)
    .filter((x) => HEX64_ASKED.test(x));
  let copy: string[] | null = null;
  if (ask.state !== undefined && HEX64_ASKED.test(read)) {
    const copies = await import('vaults-core/midnight/secret-copies-on-the-chain.js');
    const state = ask.state;
    const found = copies.secretsForARebuild(() => ledgerHere(d, state), d.vault.pureCircuits, {
      vault,
      commitment,
      secrets,
      ...(ask.copyFor === undefined ? {} : { copyFor: String(ask.copyFor).toLowerCase() as Hex }),
      ...(HEX64_ASKED.test(String(ask.copySecret ?? '').toLowerCase())
        ? { copySecret: String(ask.copySecret).toLowerCase() as Hex }
        : {})
    });
    said.push(...found.said);
    ({ secrets } = found);
    copy = found.copy === null ? null : found.copy.map(bytesToHex);
  }
  const naming =
    secrets.length > 0 && HEX64_ASKED.test(read)
      ? { nonceSecrets: { secrets: [...secrets], commitment }, splitJournal }
      : null;
  if (naming === null && splitJournal.size > 0)
    said.push(
      `the vault's split journal holds ${splitJournal.size} split(s), and no secret was read to name their pieces`
    );
  return { copy, naming };
}

/**
 * The vault's live deposit notes, opened from its records in the state handed in with every secret the rebuild names
 * with; a state that does not read, or a record no secret opens, is said and names nothing.
 */
async function depositsOnTheChain(
  d: Pick<WorkerDeps, 'vault' | 'runtimeState'>,
  ask: RebuildAsk,
  vault: Hex,
  secrets: readonly Hex[],
  said: string[]
): Promise<readonly VaultCoin[]> {
  if (ask.state === undefined) {
    said.push("the vault's state was not handed in, so no deposit is named from its records on the chain");
    return [];
  }
  const { depositsOpened } = await import('vaults-core/midnight/deposits-on-the-chain.js');
  try {
    const { opened, unopened } = depositsOpened(ledgerHere(d, ask.state), d.vault.pureCircuits, { vault, secrets });
    if (unopened.length > 0)
      said.push(`${unopened.length} deposit record(s) on the chain open with none of the secrets read here`);
    return opened.map((x) => x.coin);
  } catch (e) {
    said.push(
      `the vault's deposit records could not be read off the chain, so none is named from them: ${messageOf(e)}`
    );
    return [];
  }
}

/**
 * The coins the chain names for a rebuild with a secret: its deposit records opened, and with `walk` every coin walked
 * from them through the amounts paid. Every pass names the deposits, so a deposit whose pool write was lost needs no walk.
 */
async function coinsTheChainNames(
  d: Pick<WorkerDeps, 'vault' | 'runtimeState'>,
  ask: RebuildAsk,
  vault: Hex,
  naming: Awaited<ReturnType<typeof namingForTheRebuild>>['naming'],
  commitmentOf: (coin: VaultCoin, vault: Hex) => string,
  said: string[]
): Promise<readonly VaultCoin[]> {
  if (naming === null) return [];
  const deposits = await depositsOnTheChain(d, ask, vault, naming.nonceSecrets.secrets, said);
  if (ask.walk === undefined) return deposits;
  const { walkCompanyRecords } = await import('vaults-core/midnight/rebuild-from-records.js');
  const walked = await walkCompanyRecords({
    vault,
    deposits,
    records: {
      paid: ask.walk.paid.map((x) => ({ token: x.token, amount: BigInt(x.amount) })).filter((x) => x.amount > 0n)
    },
    everCreated: new Set(ask.chain.everCreated.map((c) => String(c).toLowerCase().replace(/^0x/u, ''))),
    commitmentOf,
    nonceSecrets: naming.nonceSecrets,
    splitJournal: naming.splitJournal,
    circuits: d.vault.pureCircuits
  });
  return walked.coins;
}

/**
 * The vault's notes rebuilt in this worker: the records' coins believed only where the chain holds their commitment, the
 * walk's only where the chain made them; a secret not the vault's, or nothing to reconcile, is said, never taken as empty.
 */
async function vaultRebuiltHere(d: Pick<WorkerDeps, 'vault' | 'runtimeState'>, ask: RebuildAsk): Promise<VaultRebuilt> {
  const vault = String(ask.vault).toLowerCase() as Hex;
  if (!HEX64_ASKED.test(vault)) throw new Error('that is not a vault, so nothing was rebuilt.');
  if (ask.chain.nonceCommitment === undefined || ask.chain.splitJournal === undefined) {
    throw new Error(
      "the vault was read without its secret's commitment or its split journal, so nothing was rebuilt: a journal not read " +
        'is not an empty one.'
    );
  }
  const [{ compiledOutputCommitment }, recovery] = await Promise.all([
    import('vaults-core/midnight/rebuild-from-records.js'),
    import('vaults-core/midnight/vault-pool-reconciled.js')
  ]);
  const said: string[] = [];
  const coinOf = (c: { nonce: string; token: string; value: string }) => ({
    nonce: String(c.nonce).toLowerCase(),
    token: c.token,
    value: BigInt(c.value)
  });
  const circuits = d.vault.pureCircuits;
  const { copy, naming } = await namingForTheRebuild(d, ask, vault, said);
  const chainNotes = ask.chain.notes.map((n) => String(n).toLowerCase() as Hex);

  const output = await compiledOutputCommitment();
  const rebuild = async (withNaming: typeof naming) => {
    const named = [
      ...(ask.named ?? []).map(coinOf),
      ...(await coinsTheChainNames(d, ask, vault, withNaming, output, said))
    ];
    return recovery.reconcileVaultPool({
      vault,
      chain: chainNotes,
      versions: ask.versions.map((v) => ({ version: v.version, notes: v.notes.map(coinOf) })),
      attempted: {
        payments: ask.attempted.payments.map((p) => ({
          spent: coinOf(p.spent),
          amount: BigInt(p.amount),
          ...(p.further === undefined || p.further.length === 0 ? {} : { further: p.further.map(coinOf) }),
          ...(p.merge === true ? { merge: true } : {})
        }))
      },
      named,
      circuits,
      ...(withNaming === null ? {} : { nonceSecrets: withNaming.nonceSecrets, splitJournal: withNaming.splitJournal })
    });
  };
  const nothingHeld = { held: [], unexplained: chainNotes, copy, said };
  let result: Awaited<ReturnType<typeof rebuild>>;
  try {
    result = await rebuild(naming);
  } catch (e) {
    const name = nameOf(e);
    if (naming !== null && (name === 'NonceSecretNotTheVaults' || name === 'NonceSecretNeeded')) {
      said.push(`${messageOf(e)} The notes the records name are still read without it.`);
      try {
        result = await rebuild(null);
      } catch (again) {
        said.push(messageOf(again));
        return nothingHeld;
      }
    } else {
      said.push(messageOf(e));
      return nothingHeld;
    }
  }
  if ((result.unnamedWithoutTheSecret?.length ?? 0) > 0) {
    said.push(
      `${result.unnamedWithoutTheSecret!.length} step(s) the payment journal names kept coins that are named only with the vault's secret, which was not read`
    );
  }
  return {
    held: result.held.map((n) => ({
      nonce: n.nonce,
      token: n.token,
      value: n.value.toString(),
      held: n.commitment,
      output: output(n, vault)
    })),
    unexplained: result.unexplained,
    copy,
    said
  };
}

/** The asks about the vault's notes and its secret; any other ask is answered elsewhere, so this gives undefined. */
export const vaultNotesAnswered = async (
  d: WorkerDeps,
  _withNetwork: VaultBuilderDeps,
  ask: VaultAsk
): Promise<VaultAnswer | undefined> => {
  switch (ask.ask) {
    case 'own-chain-copy':
      return { id: ask.id, ok: true, ask: 'own-chain-copy', copy: await ownChainCopyHere(d, ask) };
    case 'secret-set-at':
      return { id: ask.id, ok: true, ask: 'secret-set-at', removals: await secretSetAtHere(d, ask) };
    case 'secret-is-the-vaults':
      return secretIsTheVaultsHere(d, ask);
    case 'step-kept': {
      /* The coin a journalled step kept, worked out with the vault's own functions: a merge's, or a payment's change. */
      const [{ keptByAStep }, { nonceCircuitsFrom }] = await Promise.all([
        import('vaults-core/midnight/vault-made-coins.js'),
        import('vaults-core/midnight/vault-coin-nonces.js')
      ]);
      const coinOf = (n: { nonce: string; token: string; value: string }) => ({
        nonce: n.nonce,
        token: n.token,
        value: BigInt(n.value)
      });
      const kept = keptByAStep(
        {
          spent: coinOf(ask.step.spent),
          further: (ask.step.further ?? []).map(coinOf),
          amount: BigInt(ask.step.amount),
          ...(ask.step.merge === true ? { merge: true } : {})
        },
        {
          circuits: nonceCircuitsFrom(d.vault.pureCircuits),
          vault: ask.vault as Hex,
          secret: ask.secret as Hex
        }
      );
      return {
        id: ask.id,
        ok: true,
        ask: 'step-kept',
        kept: kept === undefined ? null : { nonce: kept.nonce, token: kept.token, value: kept.value.toString() }
      };
    }
    case 'commitments': {
      /* The two commitments a coin has: as an output the ledger records, and as the note the vault holds. */
      const [{ compiledOutputCommitment }, { commitmentForNote }] = await Promise.all([
        import('vaults-core/midnight/rebuild-from-records.js'),
        import('vaults-core/midnight/vault-recovery.js')
      ]);
      const coin = { nonce: ask.coin.nonce, token: ask.coin.token, value: BigInt(ask.coin.value) };
      const output = (await compiledOutputCommitment())(coin, ask.vault);
      const held = commitmentForNote(d.vault.pureCircuits, ask.vault, coin);
      return { id: ask.id, ok: true, ask: 'commitments', output, held };
    }
    case 'vault-rebuilt': {
      /*
       * Every note the vault holds that the records handed in, the chain and the company's own amounts name: reconcile
       * over what was read, with the walk's coins named when the walk is asked. Only the chain decides what is held.
       */
      return { id: ask.id, ok: true, ask: 'vault-rebuilt', ...(await vaultRebuiltHere(d, ask)) };
    }
    default:
      return undefined;
  }
};
