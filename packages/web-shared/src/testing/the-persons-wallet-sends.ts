/* The person's own wallet in a test: each finished call it is handed goes to the test's stand-in chain. */
import type { ChainCall, HandOver } from 'vaults-web-shared/hand-over.js';

/** What a test's chain is handed of one finished call, and by which circuit of which contract. */
export type TakenByTheChain = (tx: string, call: ChainCall) => unknown;

/** A hand-over whose every call goes from the person's own wallet to `taken`, a refusal of which is thrown as the send's. */
export const theWalletSends = (taken: TakenByTheChain): HandOver & Required<Pick<HandOver, 'toChain'>> => ({
  path: 'chain',
  toChain: async (tx, call) => {
    await taken(tx, call);
  }
});

/** The same, for a stand-in ledger that takes a call's bytes by the company and the circuit it is for. */
export const theWalletSendsTo = (
  company: string,
  take: (company: string, bytes: Uint8Array, circuit: string) => Promise<unknown>
) => theWalletSends((tx, call) => take(company, new Uint8Array(Buffer.from(tx, 'base64')), call.circuit));
