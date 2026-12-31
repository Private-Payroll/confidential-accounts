/** The screen of a place that is not built yet: what will be there, never a dead link. */
import type { ReactNode } from 'react';

import type { RouteName } from '../routes.js';
import { hrefOf } from '../routes.js';

interface Coming {
  readonly title: string;
  readonly milestone: string;
  readonly body: ReactNode;
}

const COMING: Partial<Record<RouteName, Coming>> = {
  activity: {
    title: 'Activity',
    milestone: 'a future release',
    body: (
      <p className="muted">
        Every payment this wallet has made and received. The wallet SDK already answers for it (this is a screen to
        build, not a capability to invent), and like the balances it reads from the indexer only when you ask. Payments
        still waiting for an answer will appear here as well as on your wallet.
      </p>
    )
  },
  'address-book': {
    title: 'Contacts',
    milestone: 'a future release',
    body: (
      <p className="muted">
        The people you pay, so an address is never typed twice. One book shared across your wallets, since a person is
        the same person whichever wallet pays them. It is managed in Settings, used inline when you send, and reached
        from your wallet here. A name in it will help you FIND an address; it will never stand in place of one on the
        screen that approves a payment.
      </p>
    )
  }
};

export function NotBuilt({ route }: { readonly route: RouteName }): ReactNode {
  const coming = COMING[route];
  if (!coming) return null;
  return (
    <>
      <h1>{coming.title}</h1>
      <p className="lede">
        Not built yet: this arrives in <strong>{coming.milestone}</strong>.
      </p>
      {coming.body}
      <p style={{ marginTop: '1.5rem' }}>
        <a href={hrefOf('home')}>← Back to your wallet</a>
      </p>
    </>
  );
}
