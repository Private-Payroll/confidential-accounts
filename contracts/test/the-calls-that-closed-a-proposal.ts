/**
 * Which call closed a proposal on a test's chain, in place of an indexer's history: the newest call that could have
 * closed it, worked out when it is first seen closed.
 */
import * as L from '@midnightntwrk/ledger-v9';
import { PROPOSAL_CLOSING_CIRCUITS } from 'vaults-core/midnight/account-calls-read.js';

/** A transaction a test's chain was handed, and whether it took it. */
export interface Applied {
  readonly ok: boolean;
  readonly tx: { readonly intents?: ReadonlyMap<number, { readonly actions: readonly unknown[] }> | undefined };
}

const circuitsIn = ({ tx }: Applied): readonly string[] =>
  [...(tx.intents?.values() ?? [])].flatMap((i) =>
    i.actions.flatMap((a) => (a instanceof L.ContractCall ? [String(a.entryPoint)] : []))
  );

/** @param applied every transaction the chain was handed, oldest first */
export const closedByTheNewestCall = (applied: () => readonly Applied[]): ((chainId: string) => readonly string[]) => {
  const seen = new Map<string, readonly string[]>();
  return (chainId) => {
    const known = seen.get(chainId);
    if (known !== undefined) return known;
    const closing = applied()
      .filter((a) => a.ok)
      .flatMap(circuitsIn)
      .filter((c) => PROPOSAL_CLOSING_CIRCUITS.includes(c))
      .slice(-1);
    seen.set(chainId, closing);
    return closing;
  };
};
