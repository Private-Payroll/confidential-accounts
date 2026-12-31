/* The warning that a company's key already went to another page: which company, where the key went, and who asks
 * now. It only informs, and an empty list refuses nothing. */
import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
/* A RENDERING of the company's label and its account together. It is not, and must never
 * become, an input to anything derived; `midnight-identity/profile/fingerprint` says why. */
import { companyFingerprint } from 'midnight-identity/profile/fingerprint';
import type { ReactNode } from 'react';

import { StatusAlert } from '../components/status.js';

interface SeenElsewhere {
  readonly company: CompanyLabel;
  readonly account: AccountAddress | null;
  readonly asking: string;
  readonly elsewhere: readonly string[];
  readonly companyOnChain: boolean;
  readonly withExplanation: boolean;
}

export function seenElsewhere(v: SeenElsewhere): ReactNode {
  const { company, account, asking, elsewhere, companyOnChain, withExplanation } = v;
  return (
    <StatusAlert tone="warning" title="You have given this company’s key to a different page before">
      {/* Each address on a line of its own: one that a person has to compare must not break in the middle. */}
      <div data-seen-elsewhere>
        {/* Which company, in the form the person was told it in. */}
        <p className="m-0">The company is</p>
        <p
          className="m-0 font-mono tracking-wide text-foreground"
          {...(withExplanation ? { 'data-warning-fingerprint': true } : {})}
        >
          {companyOnChain && account !== null
            ? companyFingerprint(company, account)
            : 'The company named above, once this wallet has checked it'}
        </p>
        <p className="m-0" style={{ marginTop: '0.5rem' }}>
          Before now, this company’s key has gone to
        </p>
        {elsewhere.map((origin) => (
          <p className="m-0 font-mono text-foreground" key={origin}>
            {origin}
          </p>
        ))}
        <p className="m-0" style={{ marginTop: '0.5rem' }}>
          This page is
        </p>
        <p className="m-0 font-mono text-foreground">{asking}</p>
      </div>
      {withExplanation && (
        <p className="m-0">
          That can be perfectly ordinary: a company can move, or run its own copy of the same thing. It is shown because
          you are the only one who can tell the difference between that and somebody standing in the way.
        </p>
      )}
    </StatusAlert>
  );
}
