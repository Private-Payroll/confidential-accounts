/** The ledger's own state machine for a test, with contracts deployed under a committee and updates tried against them. */
import * as L from '@midnightntwrk/ledger-v9';

import { type AnyTransaction, Chain } from './a-chain-of-one-transaction-a-block.js';

export class CommitteeChain extends Chain {
  constructor(private readonly network = 'undeployed') {
    super(network);
  }

  /** The address of a contract deployed here, held by `committee` at `threshold` from its first transaction. */
  deploy(committee: L.SignatureVerifyingKey[], threshold: number): string {
    const state = new L.ContractState();
    state.maintenanceAuthority = new L.ContractMaintenanceAuthority(committee, threshold, 0n);
    const deploy = new L.ContractDeploy(state);
    const intent = L.Intent.new(new Date(Date.now() + 600_000)).addDeploy(deploy);
    const r = this.attempt(L.Transaction.fromParts(this.network, undefined, undefined, intent));
    if (!r.ok) throw new Error(r.error);
    return deploy.address;
  }

  /** What the ledger makes of `tx`: a transaction it refuses as malformed is an answer, not a throw. */
  attempt(tx: AnyTransaction): { ok: boolean; error: string } {
    try {
      return this.apply(tx);
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** `WELL-FORMED`, or what the ledger refuses `tx` with before it is applied; the chain does not move on. */
  wellFormedness(tx: AnyTransaction): string {
    try {
      this.nextBlock(tx);
      return 'WELL-FORMED';
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  }
}
