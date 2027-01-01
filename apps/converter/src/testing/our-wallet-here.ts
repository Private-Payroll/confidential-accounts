/** Our wallet as the page meets it: it reads each ask with its own parser and keeps a record of the payments it was asked for. */
import { ACT_ENDED_SCHEMA, type ActEnded, PROGRESS_SCHEMA, type StepAt } from 'midnight-identity/profile/channel';
import { type ActIntent, parseAsk } from 'midnight-identity/profile/request';
import { aWalletThatAnswers } from 'vaults-web-shared/testing/a-wallet-that-answers.js';
import type { Openable } from 'vaults-web-shared/wallet-sign-in.js';

export const WALLET = 'https://wallet.pay.example';
export const PAGE = 'https://convert.pay.example';

/** What the wallet says of one payment, in the fields of its end. */
export type Says = Partial<Pick<ActEnded, 'ended' | 'why' | 'refused' | 'code' | 'outcome' | 'unconfirmed'>>;

export const LANDED: Says = { ended: 'done', outcome: { state: 'landed', landed: '4f'.repeat(32) } };

/** An end that is not a landing, as the wallet's own action stops with it. */
export const stoppedAs = (code: string, state?: string): Says => ({
  ended: 'stopped',
  why: 'check-failed',
  refused: `act.convert.why.${code}`,
  code,
  ...(state === undefined ? {} : { outcome: { state } })
});

export interface OurWalletHere {
  readonly view: Openable;
  /** Each ask for a payment, in the order they came. */
  readonly asks: ActIntent[];
  /** What it says of the next ask for a payment; undefined for a window that is lost. A refusal ends it before anybody is asked. */
  says: (intent: ActIntent) => Says | { readonly refuses: string } | undefined;
  /** Each step it says it is on before its end. */
  steps: readonly StepAt[];
  /** How many payments it was asked to send, whatever became of them. */
  sent(): number;
}

export function ourWalletHere(says: OurWalletHere['says']): OurWalletHere {
  const asks: ActIntent[] = [];
  const here: OurWalletHere = {
    asks,
    says,
    steps: [],
    sent: () => asks.filter(({ fields }) => fields['lookAgain'] === 'no').length,
    view: aWalletThatAnswers(WALLET, (message) => {
      const ask = parseAsk(message, PAGE, Date.now());
      if (ask.kind !== 'act') throw new Error('that asks for no payment');
      asks.push(ask.intent);
      const said = here.says(ask.intent);
      if (said === undefined) return undefined;
      if ('refuses' in said) return { schema: 'midnight-identity/disclosure-refused/v1', reason: said.refuses };
      const isLook = ask.intent.fields['lookAgain'] === 'yes';
      const steps = isLook ? 1 : 4;
      const end = {
        schema: ACT_ENDED_SCHEMA,
        nonce: ask.nonce,
        intent: ask.intent.name,
        ended: 'stopped',
        step: said.ended === 'done' ? steps : 1,
        steps,
        unconfirmed: 0,
        ...said
      };
      return [...here.steps.map((at) => ({ schema: PROGRESS_SCHEMA, ...at })), end];
    }).view
  };
  return here;
}

/** The same view, in which nobody waits: a window that says nothing is given up at once. */
export const impatient = (view: Openable): Openable => ({
  ...view,
  setTimeout: (run) => Number(setTimeout(run, 20))
});
