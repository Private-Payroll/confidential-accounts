/** A finished deposit handed over once, and what its sender may say of it: gone, never left this wallet, or may still land. */
import { type ChainCall, handedOver, type HandOver, RECORDED_ALREADY, saysNothingWasSent } from './hand-over.js';

/** Whether a failure says the company's own check stopped the call as it was made ready, before it went anywhere. */
const stoppedAtTheCheck = (e: unknown): boolean =>
  typeof e === 'object' && e !== null && Reflect.get(e, 'thisSendNotSent') === true;

/** How a deposit's one hand-over ended. */
type DepositHandedOver =
  | { readonly of: 'sent' }
  /** Nobody was asked for its fee and the network has not taken it in: it can never land. */
  | { readonly of: 'never-left'; readonly why: unknown }
  | { readonly of: 'may-land'; readonly why: Error };

/**
 * Hands a finished deposit over, its record kept already. Once a fee payer was asked, no answer of anyone says it was
 * not sent: the payer has held a transaction it can send.
 */
export async function depositHandedOver(over: HandOver, tx: string, call: ChainCall): Promise<DepositHandedOver> {
  let payerAsked = false;
  try {
    await handedOver(over, {
      tx,
      call,
      before: RECORDED_ALREADY,
      kept: {
        heldBefore: false,
        feeAdded: async () => {
          payerAsked = true;
        },
        payerSaidNo: async () => undefined
      }
    });
    return { of: 'sent' };
  } catch (e) {
    if (!payerAsked && (saysNothingWasSent(e) || stoppedAtTheCheck(e))) return { of: 'never-left', why: e };
    return { of: 'may-land', why: e instanceof Error ? e : new Error(String(e)) };
  }
}
