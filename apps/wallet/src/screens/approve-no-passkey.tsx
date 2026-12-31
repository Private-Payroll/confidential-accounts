/** An ask that reaches a wallet this browser knows no passkey for: it cannot answer from here, and nothing here makes a passkey. */
import type { ReactNode } from 'react';
import { useEffect, useRef } from 'react';
import { Button, useText } from 'vaults-ui';

import { AskBar } from '../components/ask-bar.js';
import { StatusAlert } from '../components/status.js';
import { ORIGIN } from '../page-origin.js';
import { hrefOf } from '../routes.js';

/** What it says, under the headline: the first view shows it and the choice of another wallet, which is a way on. */
export function NoPasskeySaid({ wallet }: { readonly wallet: string }): ReactNode {
  const say = useText();
  const here = useRef<HTMLDivElement>(null);
  // Chosen from the list further down, it would stand above the view. The focus stays in the list, for the arrow keys.
  useEffect(() => {
    here.current?.scrollIntoView?.({ block: 'nearest' });
  }, [wallet]);
  return (
    <div ref={here} className="scroll-mt-4">
      <StatusAlert tone="warning" title={say('ask.no-passkey.title', { wallet })}>
        <p className="m-0" data-no-passkey-here>
          {say('ask.no-passkey.how')}
        </p>
      </StatusAlert>
    </div>
  );
}

export function NoPasskeyToAnswer({
  turnToIt,
  chooseAnother,
  decline
}: {
  /** Has the new tab open on this wallet. */
  readonly turnToIt: () => void;
  /** Null where there is no other, or the list is drawn already. */
  readonly chooseAnother: (() => void) | null;
  readonly decline: () => void;
}): ReactNode {
  const say = useText();
  return (
    <AskBar
      buttons={
        <>
          <Button asChild size="lg">
            <a
              href={`${ORIGIN}/${hrefOf('home')}`}
              target="_blank"
              rel="noopener noreferrer"
              onClick={turnToIt}
              data-open-in-a-tab
            >
              {say('ask.no-passkey.open')}
            </a>
          </Button>
          {chooseAnother !== null && (
            <Button size="lg" type="button" variant="outline" onClick={chooseAnother} data-choose-another>
              {say('ask.no-passkey.another')}
            </Button>
          )}
          <Button size="lg" type="button" variant="ghost" onClick={decline} data-decline>
            {say('ask.decline')}
          </Button>
        </>
      }
    />
  );
}
