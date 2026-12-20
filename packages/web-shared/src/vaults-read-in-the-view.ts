/**
 * The vaults a step or a page's opening stands on, read in one `vaultsOnChain` ask and kept in the company's view as
 * `chainReadLayer` says; a read that must see the chain as it is now reads it with `readHere`.
 */
import type { AccountAddress } from 'midnight-identity/profile/company-label';

import type { Hex } from '../../../src/core/crypto.js';
import type { CompanyView } from './company-view.js';
import { JoinedAsks } from './company-view-batch.js';
import type { VaultBuilderClient, VaultOnChainOnTheWire } from './vault-worker-client.js';

/** The indexer the person's own wallet names, which every vault of the step is read at. */
type Indexer = { readonly indexerUri: string; readonly indexerWsUri: string };

/** What `vaultsOnChain` is asked: the vaults, the indexer, and the account whose circuits are read with them, if any. */
type VaultsAsk = Parameters<VaultBuilderClient['vaultsOnChain']>[0];
/** One vault's read, or what its own read failed with. */
type VaultRead = { readonly read: VaultOnChainOnTheWire } | { readonly failed: unknown };

/** A vault's own answer, settled when the ask that answers it lands, apart from every other vault's. */
type Settles = { readonly settled: Promise<VaultRead> };

const short = (asked: number, reads: unknown) =>
  new Error(`an answer held ${String(Array.isArray(reads) ? reads.length : reads)} entries for the ${asked} asked`);

/** One vault asked alone: its read, or the failure of its own ask. */
const oneVaultRead = async (builder: Pick<VaultBuilderClient, 'vaultsOnChain'>, ask: VaultsAsk): Promise<VaultRead> => {
  try {
    const reads = await builder.vaultsOnChain(ask);
    return Array.isArray(reads) && reads.length === 1 ? { read: reads[0]! } : { failed: short(1, reads) };
  } catch (failed) {
    return { failed };
  }
};

/**
 * Every vault asked, in one `vaultsOnChain` ask; when it fails, or answers other than one read for each vault, each vault
 * is asked on its own and settles from its own ask, so a vault that does not answer holds up no other vault's read.
 */
async function eachVaultRead(builder: Pick<VaultBuilderClient, 'vaultsOnChain'>, ask: VaultsAsk): Promise<Settles[]> {
  const at = (r: VaultRead): Settles => ({ settled: Promise.resolve(r) });
  try {
    const reads = await builder.vaultsOnChain(ask);
    if (Array.isArray(reads) && reads.length === ask.vaults.length) return reads.map((read) => at({ read }));
    if (ask.vaults.length <= 1) return ask.vaults.map(() => at({ failed: short(ask.vaults.length, reads) }));
  } catch (failed) {
    if (ask.vaults.length <= 1) return ask.vaults.map(() => at({ failed }));
  }
  return ask.vaults.map((vault) => ({ settled: oneVaultRead(builder, { ...ask, vaults: [vault] }) }));
}

/** The vault's read, or the failure of its own read, thrown. */
const theVaultRead = (r: VaultRead): VaultOnChainOnTheWire => {
  if ('failed' in r) throw r.failed;
  return r.read;
};

/** A step's reads of its vaults' standing, kept in its view. */
export interface VaultsReadOnce {
  /** Names the vaults the step will read, so the first read reads them all together. */
  declare(vaults: readonly string[]): void;
  /** The vault as the chain holds it, read with `account`'s circuits when named, from the view's one read of its vaults. */
  read(vault: Hex, indexer: Indexer, account?: AccountAddress): Promise<VaultOnChainOnTheWire>;
}

/** What one view keeps of its vaults: how they are asked, the joined ask, which vaults went in it, and each asked alone. */
interface KeptReads {
  readonly ask: (vaults: readonly string[]) => VaultsAsk;
  readonly joined: JoinedAsks<string, Settles>;
  readonly inTheJoin: Set<string>;
  readonly alone: Map<string, Promise<VaultRead>>;
}

/**
 * The vaults read through `view` as it is at each read. A vault whose read failed is asked again at its next read, alone
 * for as long as this reader lasts, never in the healthy vaults' ask again.
 */
export function vaultsReadInTheView(
  view: () => Pick<CompanyView<unknown>, 'layer'>,
  builder: Pick<VaultBuilderClient, 'vaultsOnChain'>
): VaultsReadOnce {
  const declared = new Set<string>();
  const failed = new Set<string>();
  const keptIn = (indexer: Indexer, account: string | undefined): Promise<KeptReads> => {
    const ask = (vaults: readonly string[]): VaultsAsk =>
      account === undefined ? { vaults, indexer } : { vaults, account, indexer };
    return view().layer(`chain-read:vaults:${account ?? ''}:${indexer.indexerUri}`, async (): Promise<KeptReads> => ({
      ask,
      joined: new JoinedAsks<string, Settles>(
        (v) => v,
        (vaults) => eachVaultRead(builder, ask(vaults))
      ),
      inTheJoin: new Set<string>(),
      alone: new Map<string, Promise<VaultRead>>()
    }));
  };
  /* A failed read is never kept as an answer: the vault is let go from the view's reads and asked again, alone. */
  const noted =
    (kept: KeptReads, v: string) =>
    (r: VaultRead): VaultRead => {
      if (!('failed' in r)) {
        failed.delete(v);
        return r;
      }
      failed.add(v);
      kept.inTheJoin.delete(v);
      kept.joined.drop((k) => k === v);
      kept.alone.delete(v);
      return r;
    };
  const answerOf = (kept: KeptReads, v: string): Promise<VaultRead> => {
    const readAlone = kept.alone.get(v);
    if (readAlone !== undefined) return readAlone;
    if (kept.inTheJoin.has(v) || !failed.has(v)) {
      kept.inTheJoin.add(v);
      return kept.joined
        .get(v)
        .then((s) => s.settled)
        .then(noted(kept, v));
    }
    const own = oneVaultRead(builder, kept.ask([v])).then(noted(kept, v));
    kept.alone.set(v, own);
    return own;
  };
  return {
    declare: (vaults) => {
      for (const v of vaults) declared.add(v.toLowerCase());
    },
    read: async (vault, indexer, account) => {
      const kept = await keptIn(indexer, account === undefined ? undefined : String(account).toLowerCase());
      const mine = String(vault).toLowerCase();
      const own = answerOf(kept, mine);
      /* The declared vaults join the same ask; each is awaited only by its own reader, and no answer ever rejects. */
      for (const v of declared) if (v !== mine && !failed.has(v)) void answerOf(kept, v);
      return theVaultRead(await own);
    }
  };
}

/** A read with the account's circuits, as a read that did not name the account answers it. */
export const withoutTheAccount = (read: VaultOnChainOnTheWire): VaultOnChainOnTheWire => {
  if (!read.onChain || !('accountCircuits' in read)) return read;
  const { accountCircuits: _left, ...rest } = read;
  return rest;
};
