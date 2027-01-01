/** The two actions `wrap` and `unwrap`: a public token made private in the person's own account, and turned back. */
import { CONVERSION_STEPS } from 'midnight-identity/profile/act-intents-converter';
import type { ActIntent } from 'midnight-identity/profile/request';

import type { NamedAction, NamedContext } from '../with-named-doors.js';
import type { Direction } from './conversion-words.js';

const onlyLooks = ({ fields }: ActIntent): boolean => fields['lookAgain'] === 'yes';

const runOf = async (direction: Direction, intent: ActIntent) =>
  new (await import('./conversion-run.js')).Conversion(direction, intent);

/** The action that makes a public token private (`wrap`), or turns it back. Its sentences and its run load when it is asked for. */
export function convertAction(direction: Direction): NamedAction<'conversion'> {
  const own = async (intent: ActIntent) => (await import('./conversion-words.js')).wordsFor(direction, intent);
  return {
    headline: 'ask.act.headline',
    sendsOnce: true,
    asksBeforeItSends: true,
    paysNothingFor: onlyLooks,
    feeAsks: 'send',
    own,
    shown: async (intent) => (await own(intent)).lines,
    checks: [],
    check: async (intent) => ((await own(intent)).refused === null ? null : { key: 'act.convert.why.night' }),
    steps: (intent) => {
      let loaded: ReturnType<typeof runOf> | undefined;
      return CONVERSION_STEPS[onlyLooks(intent) ? 'look' : 'payment'].map((step) => ({
        /* What is left to prove after the yes takes far longer one way than the other. */
        title: { key: `act.convert.step.${step === 'pay' ? `pay-${direction}` : step}` },
        run: async (ctx: NamedContext<'conversion'>) => (await (loaded ??= runOf(direction, intent)))[step](ctx)
      }));
    }
  };
}
