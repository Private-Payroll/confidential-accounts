/** The two ways that a wallet a person already has comes to this browser. */
import type { ReactNode } from 'react';
import { Card, CardContent, useText } from 'vaults-ui';

import { ORIGIN } from '../page-origin.js';
import { hrefOf } from '../routes.js';

const WAYS = [
  ['recover', 'bring.back', 'bring.back-with'],
  ['add-device', 'bring.device', 'bring.device-how']
] as const;

/** @param inATab for a window where a company waits for an answer, which going elsewhere would end. */
export function AlreadyHaveAWallet({ inATab = false }: { readonly inATab?: boolean }): ReactNode {
  const say = useText();
  const place = inATab ? ({ target: '_blank', rel: 'noopener noreferrer' } as const) : {};
  return (
    <Card>
      <CardContent className="flex flex-col gap-4">
        <h2 className="m-0">{say('bring.title')}</h2>
        {WAYS.map(([to, name, how]) => (
          <div key={to}>
            <a className="font-medium" href={inATab ? `${ORIGIN}/${hrefOf(to)}` : hrefOf(to)} {...place}>
              {say(name)}
            </a>
            <p className="m-0 text-sm text-muted-foreground">{say(how)}</p>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
