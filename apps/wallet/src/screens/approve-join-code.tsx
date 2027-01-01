/** The screen for a page asking this wallet for a code to join a company with, which the person gives to whoever adds them. */
import type { Identity } from 'midnight-identity/keys/derivation';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import { payeeCodeFingerprint, readerCodeFingerprint, seatKeyFingerprint } from 'midnight-identity/profile/fingerprint';
import { whyNoJoinCode } from 'midnight-identity/profile/join-code';
import type { JoinCodeRequest } from 'midnight-identity/profile/request';
import type { ReactNode } from 'react';
import { Button, Section, useText } from 'vaults-ui';

import { StatusAlert } from '../components/status.js';
import { CopyButton } from '../components/ui.js';
import type { Consent } from '../framing.js';
import { useAnswerAtOnce } from '../framing.js';
import { day, timeOfDay } from '../lib/day.js';
import { hrefOf } from '../routes.js';
import type { JoinCodeMaking } from './approve-join-code-press.js';
import { useMakingTheCode } from './approve-join-code-press.js';
import type { LabelReader } from './company-on-chain.js';
import { accountCarriesTheLabel, CompanyOnChain, liveLabelReader, useCompanyCheck } from './company-on-chain.js';

/** The fingerprint of the code the press would make, or '' when this wallet has no reader key to put in it. */
const fingerprintOf = (identity: Identity, request: JoinCodeRequest, ownReaderKey: string | null): string => {
  const parts = request.parts;
  if (parts.kind === 'signer') return seatKeyFingerprint(parts);
  const committeeKey = committeeKeyFor(identity, request.company);
  if (parts.kind === 'payee') return payeeCodeFingerprint({ committeeKey, parts });
  return ownReaderKey === null
    ? ''
    : readerCodeFingerprint({ committeeKey, person: request.person, parts: { readerKey: ownReaderKey } });
};

export interface JoinCodeScreen extends Omit<JoinCodeMaking, 'now'> {
  readonly consent: Consent;
  readonly whoIsAsking: ReactNode;
  readonly onDecline: () => void;
  /** How the wallet sets every fingerprint a person compares: the largest thing in its section. */
  readonly fingerprintClass: string;
  readonly now?: () => number;
  /** How the company's account is read off the chain. Replaceable so a test can answer. */
  readonly readLabel?: LabelReader;
  /** True when the person approved this ask before the passkey: it is then answered without a press once the checks its button waits for agree. */
  readonly answerAtOnce?: boolean;
}

export function ApproveJoinCode({
  consent,
  whoIsAsking,
  onDecline,
  fingerprintClass,
  now = Date.now,
  readLabel = liveLabelReader,
  answerAtOnce = false,
  ...parts
}: JoinCodeScreen): ReactNode {
  const { request, identity, channel, receives, ownPayslipKey, ownReaderKey } = parts;
  /* The company's fingerprint is shown from its account on the chain, and nothing is signed until that carries the code's label. */
  const check = useCompanyCheck(request.company, request.account, readLabel);
  const onChain = accountCarriesTheLabel(check, request.company);
  const fingerprint = fingerprintOf(identity, request, ownReaderKey);
  /* Why this wallet will not sign it: the same sentence the press refuses with. */
  const addresses = receives.map(({ address }) => address);
  const notOurs = whyNoJoinCode(request, addresses, ownPayslipKey, ownReaderKey);
  const { stage, make } = useMakingTheCode({ ...parts, now }, consent.ok && onChain);
  const ready = consent.ok && stage.of === 'ready' && channel !== null && notOurs === null && onChain;
  useAnswerAtOnce(answerAtOnce, ready, make);

  const fingerprintBox = <FingerprintBox fingerprint={fingerprint} fingerprintClass={fingerprintClass} />;
  const origin = request.requester.origin;
  if (stage.of === 'sent')
    return <CodeMade origin={origin} at={stage.at} written={stage.written} fingerprintBox={fingerprintBox} />;

  return (
    <>
      <h1 data-headline>{`Make a code to join a company, for ${origin}`}</h1>
      {stage.of === 'refused' && (
        <StatusAlert tone="danger" title="This wallet will not make this code">
          <p className="m-0" data-join-code-refused>
            {stage.says}
          </p>
        </StatusAlert>
      )}
      <WhatTheCodeSigns request={request} fingerprintBox={fingerprintBox} notOurs={notOurs} />
      <Section
        list={false}
        box={false}
        aria-label="The company, as the page names it"
        title="The company, as the page names it"
        description="Compare this fingerprint with the one the person adding you sees for the company."
      >
        <CompanyOnChain
          label={request.company}
          account={request.account}
          check={check}
          fingerprintClass={fingerprintClass}
          doing="signed"
          compareWith="the person adding you sees for the company, read out to you by a call, a message or in person, and not through this page"
        />
      </Section>
      {whoIsAsking}
      <div className="flex flex-wrap gap-2">
        <Button
          size="lg"
          type="button"
          variant="default"
          onClick={make}
          data-approve
          data-make-join-code
          disabled={!ready}
        >
          Make my code
        </Button>
        <Button size="lg" type="button" variant="ghost" data-decline onClick={onDecline}>
          Do not make it
        </Button>
      </div>
    </>
  );
}

/** After the press: the fingerprint to read out, and that the address given was not written down where it was not. */
function CodeMade({
  origin,
  at,
  written,
  fingerprintBox
}: {
  readonly origin: string;
  readonly at: number;
  readonly written: boolean;
  readonly fingerprintBox: ReactNode;
}): ReactNode {
  const say = useText();
  return (
    <>
      <h1 data-signed-heading>{`You made a code to join a company, for ${origin}`}</h1>
      <p className="lede" data-signed>
        {`On ${day(at)}, ${timeOfDay(at)} this wallet signed your code, and the page that asked now has it. Give it to the person adding you, and read them this fingerprint.`}
      </p>
      {!written && (
        <StatusAlert tone="warning" title={say('ask.addresses.not-written-title')}>
          <p className="m-0" data-not-written-down>
            {say('ask.addresses.not-written')}
          </p>
        </StatusAlert>
      )}
      {fingerprintBox}
      <p style={{ marginTop: '1.5rem' }}>
        <a href={hrefOf('home')}>&larr; Your wallet</a>
      </p>
    </>
  );
}

/** The fingerprint the person reads out, with its copy button. */
function FingerprintBox({
  fingerprint,
  fingerprintClass
}: {
  readonly fingerprint: string;
  readonly fingerprintClass: string;
}): ReactNode {
  return (
    <div className="mt-1 rounded-md border border-border p-3" data-join-code-fingerprint-box>
      <p className="m-0 text-sm text-muted-foreground">The fingerprint to read to the person adding you</p>
      <p className={`m-0 font-mono ${fingerprintClass} text-foreground`} data-join-code-fingerprint>
        {fingerprint}
      </p>
      <CopyButton kit text={fingerprint} label="Copy the fingerprint" copied="Copied the fingerprint" />
    </div>
  );
}

/** What the press signs: the parts the code carries, the company and the person as the page names them, and why it is refused when it is. */
function WhatTheCodeSigns({
  request,
  fingerprintBox,
  notOurs
}: {
  readonly request: JoinCodeRequest;
  readonly fingerprintBox: ReactNode;
  readonly notOurs: string | null;
}): ReactNode {
  const parts = request.parts;
  return (
    <Section
      list={false}
      box={false}
      aria-label="What this wallet signs"
      title="What this wallet signs"
      description="One code, with the key this wallet holds for this company."
    >
      <p className="m-0 text-sm text-foreground" data-join-code-signs>
        {parts.kind === 'signer'
          ? "That the keys for a seat on this company, as the page names them, are yours. The code carries their public halves and your wallet's key for this company, and the page adds what your seat's entry on the network is made from (its salt and blinding), so whoever holds the code can see that seat is this wallet's. The keys' secrets stay on the device that made them."
          : parts.kind === 'payee'
            ? 'That you are paid at this address, and that your payslips are sealed to the key this wallet gives for this company. Only these are in the code.'
            : 'That the records this company lets you read are to be sealed to the key this wallet works out for this company. Only its public half is in the code; the key itself is never kept and never leaves this wallet.'}
      </p>
      <p className="m-0 text-sm text-muted-foreground">The company, as the page names it</p>
      <p className="m-0 font-mono break-all text-sm" data-join-code-company>
        {request.company}
      </p>
      <p className="m-0 text-sm text-muted-foreground">You, as the page signed you in</p>
      <p className="m-0 font-mono break-all text-sm" data-join-code-person>
        {request.person}
      </p>
      {parts.kind === 'payee' && (
        <>
          <p className="m-0 text-sm text-muted-foreground">Where you are paid</p>
          <p className="m-0 font-mono break-all text-sm" data-join-code-address>
            {parts.address}
          </p>
        </>
      )}
      {fingerprintBox}
      {notOurs !== null && (
        <StatusAlert tone="danger" role={null} title="This is not yours to sign">
          <p className="m-0" data-join-code-not-yours>
            {notOurs}
          </p>
        </StatusAlert>
      )}
    </Section>
  );
}
