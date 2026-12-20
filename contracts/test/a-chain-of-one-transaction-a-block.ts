/** The ledger's own state machine for a test, one transaction per block, signatures checked and contract proofs only when asked. */
import * as L from '@midnightntwrk/ledger-v9';

export type AnyTransaction = L.Transaction<L.Signaturish, L.Proofish, L.Bindingish>;

export class Chain {
  state: L.LedgerState;

  constructor(network: string) {
    this.state = L.LedgerState.blank(network);
  }

  apply(tx: AnyTransaction, proofsChecked = false): { ok: boolean; error: string } {
    const { next, result, now } = this.nextBlock(tx, proofsChecked);
    const ok = result.type === 'success';
    if (ok) this.state = next.postBlockUpdate(now);
    return { ok, error: String(result.error ?? '') };
  }

  /** What the ledger makes of `tx` as the next block, now, without moving the chain on. */
  protected nextBlock(tx: AnyTransaction, proofsChecked = false) {
    const s = new L.WellFormedStrictness();
    s.enforceBalancing = false;
    s.verifyNativeProofs = false;
    s.verifyContractProofs = proofsChecked;
    s.enforceLimits = false;
    s.verifySignatures = true;
    const now = new Date();
    const t = BigInt(Math.floor(now.getTime() / 1000));
    const [next, result] = this.state.apply(
      tx.wellFormed(this.state, s, now),
      new L.TransactionContext(this.state, {
        secondsSinceEpoch: t,
        secondsSinceEpochErr: 30,
        parentBlockHash: '00'.repeat(32),
        lastBlockTime: t - 6n
      })
    );
    return { next, result, now };
  }

  /** The contract at `address`, which the case deployed: refused by name where there is none. */
  contract(address: string): L.ContractState {
    const held = this.state.index(address);
    if (held === undefined) throw new Error(`the chain holds no contract at ${address}`);
    return held;
  }
}
