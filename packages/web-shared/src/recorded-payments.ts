/** Which of a payee's own payments a company's account records as made, read on the payslip reader's worker: the
 * indexer is asked for the company's contract state alone, never a payment or a person. */
import type { ChargedState } from '@midnight-ntwrk/compact-runtime';

import type { Ledger } from '../../../contracts/managed/contract/index.js';
import type { Hex } from '../../../src/core/crypto.js';
import { fromHex } from '../../../src/core/crypto.js';

/** What this reads the contract's state through. `public-data.ts` builds one. */
export interface ContractStateSource {
  queryContractState(address: string): Promise<{ readonly data: ChargedState } | null>;
}

/** The contract's own decoder for its public state. */
export type ReadLedger = (data: ChargedState) => Pick<Ledger, 'movements'>;

const HEX32 = /^[0-9a-f]{64}$/u;

/** For each value asked about, whether the account's set of completed payments holds it, in order; null whenever
 * that could not be read, never an answer of "not recorded". */
export async function recordedAt(
  source: ContractStateSource,
  readLedger: ReadLedger,
  company: string,
  movements: readonly Hex[]
): Promise<boolean[] | null> {
  const address = company.toLowerCase();
  if (!HEX32.test(address) || movements.some((m) => !HEX32.test(m.toLowerCase()))) return null;
  try {
    const state = await source.queryContractState(address);
    if (state === null) return null;
    const set = readLedger(state.data).movements;
    return movements.map((m) => set.member(fromHex(m.toLowerCase())));
  } catch {
    return null;
  }
}
