/** The ledger underneath the chain ledger as a test stands it in: what the test hands it answers, and anything else is refused by name. */
import type { LedgerUnderneath } from '../midnight/ledger.js';

const notAsked = (ask: string) => async (): Promise<never> => {
  throw new Error(`this test's ledger underneath is never asked for ${ask}`);
};

/** A ledger underneath that answers each member `answers` holds, and refuses every other member by name. */
export const aLedgerUnderneath = (answers: Partial<LedgerUnderneath>): LedgerUnderneath => ({
  get wiring(): LedgerUnderneath['wiring'] {
    throw new Error("this test's ledger underneath is never asked for its wiring");
  },
  get takesCompaniesFromTheirFoundingSigner(): boolean {
    throw new Error(
      "this test's ledger underneath is never asked whether it takes companies from their founding signer"
    );
  },
  address: notAsked('address'),
  status: notAsked('status'),
  holdsSigner: notAsked('holdsSigner'),
  paidAmong: notAsked('paidAmong'),
  paidOnceAmong: notAsked('paidOnceAmong'),
  fetch: notAsked('fetch'),
  open: notAsked('open'),
  ...answers
});
