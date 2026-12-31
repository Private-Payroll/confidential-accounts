/* Who is asking, by what the browser saw and by what the page calls itself, and which of the person's wallets
 * answers. */
import type { Ask } from 'midnight-identity/profile/request';
import { walletIdOf } from 'midnight-identity/store';
import type { ReactNode } from 'react';
import { Card, CardContent, CardHeader, CardTitle, Label, Section } from 'vaults-ui';

/* Which wallet a company is OFFERED, which is a rule and a default
 * rather than a refusal: `../accounts/slot-choice.ts`. */
import { alsoUsedBy, chooseSlot } from '../accounts/slot-choice.js';
import { displayNameOf, WALLET_ACCOUNTS } from '../accounts/subwallets.js';
import { accountNamesOf } from '../accounts/wallet-names.js';
import { unshieldedAddressFor } from '../chain/public-address.js';
import { StatusAlert } from '../components/status.js';
import type { ScreenAsking } from './approve-shape.js';
import { CLAIM_TEXT } from './approve-text.js';

/** What the page supplies (its name, `rdns`, purpose and reasons) is drawn as text and never as markup, beside the
 * origin the browser saw, so no company can style or hide who it is. */
export function askingParts(v: ScreenAsking<Ask>) {
  const { identity, secret, profile, subwallet, setSubwallet, choseWallet, setChoseWallet, request } = v;
  const names = accountNamesOf(walletIdOf(secret));

  /* The name is the page's own word and the origin is what the browser saw, so each is labelled as what it is. One
   * element for every kind of ask: a second copy could stop showing the origin. */
  const whoIsAsking = (
    <Card>
      <CardHeader>
        <CardTitle role="heading" aria-level={3}>
          Who is asking
        </CardTitle>
      </CardHeader>
      <CardContent>
        <p className="m-0">
          {'They call themselves '}
          <strong className={CLAIM_TEXT} data-requester-name>
            {request.requester.name}
          </strong>
          .
        </p>
        <p className="m-0">
          {'This page actually came from '}
          <strong className="font-mono" data-requester-origin>
            {request.requester.origin}
          </strong>
          {'. Your browser told this wallet that, not the request: anything that could '}
          name its own address could name somebody else&rsquo;s.
        </p>
        <p className="m-0 text-sm text-muted-foreground" data-purpose>
          {`Why they say they want it: ${request.purpose}`}
        </p>
      </CardContent>
    </Card>
  );

  /* One picker for every kind of ask; only the sentence under it differs, since what the wallet is for differs. */
  /* Two facts: why this wallet is offered, and, only where another site already has it, what sharing it costs. */
  const choice = profile === null ? null : chooseSlot(profile, request.requester.origin);
  const shared = profile === null ? [] : alsoUsedBy(profile, subwallet, request.requester.origin);

  const whyThisWallet = (): string => {
    if (choseWallet || choice === null) return '';
    if (choice.because === 'already-theirs') {
      return 'This is the wallet you used with them before, so what they already hold goes ' + 'on working.';
    }
    if (choice.because === 'unused') {
      return 'This one has not been given to anybody, which is why it is the one offered.';
    }
    return (
      'Every wallet here has already been given to somebody, so whichever you choose ' +
      'is one another site can recognise.'
    );
  };

  const whichWallet = (title: string, description: string, locked = false): ReactNode => (
    <Section list={false} box={false} aria-label={title} title={title} description={description}>
      <Label htmlFor="approve-subwallet" className="mb-2">
        Wallet
      </Label>
      <select
        id="approve-subwallet"
        value={String(subwallet)}
        disabled={locked}
        onChange={(e) => {
          setChoseWallet(true);
          setSubwallet(Number(e.target.value));
        }}
        className="block w-full rounded-md border border-input bg-background px-3 py-2 text-base text-foreground"
      >
        {WALLET_ACCOUNTS.map((account) => (
          <option key={account} value={String(account)}>
            {displayNameOf(account, names)}
          </option>
        ))}
      </select>
      <p className="m-0 font-mono text-sm break-all text-muted-foreground" data-address>
        {unshieldedAddressFor(identity, subwallet)}
      </p>
      {whyThisWallet() !== '' && (
        <p className="m-0 text-sm text-muted-foreground" data-why-wallet={choice?.because}>
          {whyThisWallet()}
        </p>
      )}
      {shared.length > 0 && (
        <StatusAlert tone="warning" title="Another site already has this wallet's address">
          <div data-wallet-shared>
            {/* Each on its own line: a value that a person has to recognise cannot be read when it is wrapped in the
             * middle. */}
            {shared.map((origin) => (
              <p className="m-0 font-mono text-foreground" key={origin}>
                {origin}
              </p>
            ))}
          </div>
          <p className="m-0">
            If you use this wallet here too, both of them are paying the same address, and they could learn you work for
            both by comparing notes. That is sometimes exactly what you want. Choosing a different wallet above is what
            keeps them apart, and it keeps them apart from each other, not from us: it is one wallet signing in either
            way.
          </p>
        </StatusAlert>
      )}
    </Section>
  );
  return { whoIsAsking, whichWallet };
}
