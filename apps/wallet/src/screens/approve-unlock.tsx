/* Asks whether a page may open a company's records: who asks, which company, for how long, and what stops the
 * press. */
import { emptyProfile, originsFor } from 'midnight-identity/profile/model';
import type { UnlockRequest } from 'midnight-identity/profile/request';
import type { ReactNode } from 'react';
import { Button, Section } from 'vaults-ui';

import { StatusAlert } from '../components/status.js';
import { whyNotThisWallet } from '../lib/signed-in-here.js';
import { ConsentRefused } from './approve-consent-refused.js';
import { seenElsewhere } from './approve-seen-elsewhere.js';
import type { AskedScreen } from './approve-shape.js';
import { FACT_TEXT, FINGERPRINT_TEXT } from './approve-text.js';
import { CompanyOnChain } from './company-on-chain.js';

type Unlock = AskedScreen<UnlockRequest>;

export function unlockFacts(v: Unlock): ReactNode {
  const { request, companyCheck } = v;
  return (
    <Section
      list={false}
      box={false}
      aria-label="What is being opened, and who is asking"
      title="What is being opened, and who is asking"
      description="One of these your browser saw for itself. The other is what the page says."
    >
      <p className="m-0 text-sm text-muted-foreground">This page really came from</p>
      <p className={`m-0 font-mono break-all text-foreground ${FACT_TEXT}`} data-observed-origin>
        {request.requester.origin}
      </p>
      <p className="m-0 text-sm text-muted-foreground" style={{ marginTop: '0.75rem' }}>
        The company whose records it wants to open, as the page names it
      </p>
      {/* What a person can compare: made of the label and its account together, and shown once this wallet has found
       * the label on that account. */}
      <CompanyOnChain
        label={request.company}
        account={request.account}
        check={companyCheck}
        fingerprintClass={FINGERPRINT_TEXT}
        compareWith="the person who invited you to this company gave you themselves, and not through this page"
      />
      <p className="m-0 text-sm text-muted-foreground" style={{ marginTop: '0.75rem' }}>
        This wallet cannot check that the company belongs to the page asking. It can only show you both. If you do not
        recognise the company, do not give the key.
      </p>
    </Section>
  );
}

export function unlockAgreeing(v: Unlock): ReactNode {
  const { request } = v;
  return (
    <Section
      list={false}
      box={false}
      aria-label="What you are agreeing to"
      title="What you are agreeing to"
      description="This is not a fact about you. It is the ability to read."
    >
      <p className="m-0 text-base text-foreground" data-unlock-question>
        {`Do you want ${request.requester.origin} to be able to open the records this `}
        company keeps for you?
      </p>
      <p className="m-0 text-sm text-muted-foreground">
        {`From the moment you press the button, ${request.requester.origin} can open `}
        those records whenever their page is running. This wallet cannot watch it happen and cannot tell you afterwards
        how often it did.
      </p>
      <p className="m-0 text-sm text-muted-foreground" data-unlock-held-addresses>
        It also lets this page check whether a payslip was paid to one of your wallets. It does not tell the page any of
        your addresses.
      </p>
    </Section>
  );
}

function unlockHowLong(): ReactNode {
  return (
    <Section
      list={false}
      box={false}
      aria-label="How long they have it"
      title="How long they have it"
      description="The honest answer, which is not “until you say stop”."
    >
      <p className="m-0 text-sm text-muted-foreground">
        Their page holds the key while it is open, and this wallet never stores it. But nothing stops them keeping their
        own copy, and nothing here could tell. Treat this as given for good.
      </p>
    </Section>
  );
}

function unlockNotPerWallet(): ReactNode {
  return (
    <Section
      list={false}
      box={false}
      aria-label="It does not matter which of this wallet's addresses you use, or which page asked"
      title="It does not matter which of this wallet's addresses you use, or which page asked"
      description="The key belongs to the company and to this wallet, not to this website."
    >
      <p className="m-0 text-sm text-muted-foreground" data-not-per-wallet>
        This is one key, for this company and no other: no other company can be opened with it, and no other key of
        yours opens theirs. It is the same key on every device you sign in on, the same key again if you ever have to
        bring this wallet back with your 24 words or your recovery pieces, and (this is the part that matters) the same
        key if you one day open these records somewhere that is not this website at all. That last one is what stops
        these records being ours rather than yours. It is made from this wallet, though: another wallet held in this
        browser gives a different key for the same company.
      </p>
    </Section>
  );
}

/** Unlike a sign-in, this keeps working after it is given, so the screen says what the page can do and that it does
 * not come back. No wallet is picked here: it is the one that signed in. */
export function unlockView(v: Unlock): ReactNode {
  const { now, setChannelState, channel, profile, thisWallet, request, companyOnChain, consent, release, whoIsAsking } =
    v;
  /* Where else this company's key went, from the history alone. A company may move to another host, so it warns and
   * refuses nothing. */
  const elsewhere = originsFor(profile ?? emptyProfile(now()), request.company, request.account).filter(
    (origin) => origin !== request.requester.origin
  );
  /* Read at render, from this browser's own record of which wallet signed in to this page. */
  const notThisWallet = whyNotThisWallet(request.requester.origin, thisWallet);

  return (
    <>
      {/* The headline names the origin the browser saw. The name that the page chose stands in the card below, as
       * its own word. */}
      <h1 data-headline>{`Let ${request.requester.origin} open a company’s records`}</h1>

      {/* One of these the browser saw and the other the page claims, and each is labelled as what it is. */}
      {unlockFacts(v)}

      {whoIsAsking}

      {elsewhere.length > 0 &&
        seenElsewhere({
          company: request.company,
          account: request.account,
          asking: request.requester.origin,
          elsewhere,
          companyOnChain,
          withExplanation: true
        })}

      {unlockAgreeing(v)}

      {unlockHowLong()}

      {/* Said because it is why this is safe to do: one key for each company, always the same, so a wallet
       * that is brought back opens the records again. */}
      {unlockNotPerWallet()}

      {notThisWallet !== null && (
        <StatusAlert tone="danger" title="Another wallet answered this page's last sign-in">
          <p className="m-0" data-not-this-wallet>
            {notThisWallet}
          </p>
          <p className="m-0">No key has been given.</p>
        </StatusAlert>
      )}

      {/* No word here may suggest that this can be taken back. */}
      <StatusAlert tone="warning" role={null} title="What is given, is given">
        <p className="m-0">
          You can refuse the next time they ask. That is the whole of what stopping means: whoever is behind that page
          keeps everything they have already opened and anything they copied while it was open, and nothing can take
          back a key.
        </p>
      </StatusAlert>

      <div className="flex flex-wrap gap-2">
        {/* The button names the origin too: a person in a hurry reads the headline and the button, and nothing else. */}
        {/* A disabled button takes no press, by pointer or by key, so this is the one place where another wallet is
         * refused. */}
        <Button
          size="lg"
          type="button"
          variant="default"
          onClick={release}
          disabled={!consent.ok || notThisWallet !== null || !companyOnChain}
          data-approve
          data-unlock
        >
          {`Give ${request.requester.origin} the key`}
        </Button>
        <Button
          size="lg"
          type="button"
          variant="ghost"
          data-decline
          onClick={() => {
            channel?.refuse('declined');
            setChannelState({ of: 'waiting' });
          }}
        >
          Do not give a key
        </Button>
        <ConsentRefused consent={consent} />
      </div>
    </>
  );
}
