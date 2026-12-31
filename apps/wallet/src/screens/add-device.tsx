// Adding a device, on the machine that has the wallet; the other machine's side is `receive-device.tsx`.
import type { PendingOffer, Reveal, Secret } from 'midnight-identity';
import { beginOffer, revealAndShow } from 'midnight-identity';
import { walletIdOf } from 'midnight-identity/store';
import type { ReactNode } from 'react';
import { useRef, useState } from 'react';

import { PasskeyNotUsed } from '../components/passkey-not-used.js';
import { QrPanel, ScanInput } from '../components/qr.js';
import { ErrorNote, Moon } from '../components/ui.js';
import { describeFailure } from '../lib/failure-text.js';
import { hrefOf } from '../routes.js';
import { useSession } from '../session.js';
import { walletSealedFor } from '../session/asked-first.js';

type OfferStep = 'scan' | 'commitment' | 'digits' | 'sealed' | 'stopped';

// Component state only, so navigating away abandons the pairing and nothing of it is ever written.
function useOffering() {
  const [step, setStep] = useState<OfferStep>('scan');
  const [error, setError] = useState<string | null>(null);
  const pendingRef = useRef<PendingOffer | null>(null);
  const [commitment, setCommitment] = useState<string | null>(null);
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const [sealed, setSealed] = useState<string | null>(null);

  const startAgain = (): void => {
    pendingRef.current = null;
    setCommitment(null);
    setReveal(null);
    setSealed(null);
    setError(null);
    setStep('scan');
  };
  return {
    step,
    setStep,
    error,
    setError,
    pendingRef,
    commitment,
    setCommitment,
    reveal,
    setReveal,
    sealed,
    setSealed,
    startAgain
  };
}

type Offering = ReturnType<typeof useOffering>;

function offerStopped({ startAgain }: Offering): ReactNode {
  return (
    <>
      <div className="hero">
        <Moon large />
        <h1>Stopped. Nothing was sent.</h1>
        <p className="lede">
          Two screens showing different numbers is what somebody sitting between the machines has to cause, or a mistake
          in reading, which costs nothing to rule out. The wallet here is untouched and the other machine has received
          nothing it can open.
        </p>
      </div>
      <p className="muted small">
        Start again from the beginning on both machines. If the numbers differ a second time, stop trusting the
        connection between them: pair the devices somewhere else, on a network you trust.
      </p>
      <p>
        <button type="button" onClick={startAgain}>
          Start again
        </button>{' '}
        <a href={hrefOf('home')}>
          <button type="button" className="quiet">
            Back to your wallet
          </button>
        </a>
      </p>
    </>
  );
}

function offerSealed(sealed: string): ReactNode {
  return (
    <>
      <h1>Last step: show this to the new machine.</h1>
      <p className="lede">
        This is the wallet, sealed so that only the machine whose code you scanned can open it. When the new machine
        reads it, the wallet opens there.
      </p>
      <QrPanel payload={sealed} caption="The sealed wallet: scan it on the new machine" testId="offer-sealed" />
      <p className="muted small">
        It is safe to leave this showing while you carry it across: it opens only on the machine whose code you scanned,
        and photographing it is worth nothing to anybody else.
      </p>
      <p className="muted small">
        Nothing changes on this machine: the wallet stays here, and the new machine now has its own sealed copy behind
        its own passkey. You cannot remove a wallet from a device later. If you stop trusting that machine, move your
        money to a wallet it does not have.
      </p>
      <p>
        <a href={hrefOf('home')}>← Back to your wallet</a>
      </p>
    </>
  );
}

/** The two numbers, and the wallet sealed only once the person says they match and uses their passkey. */
function Digits({
  offering,
  reveal,
  secret
}: {
  readonly offering: Offering;
  readonly reveal: Reveal;
  readonly secret: Secret;
}): ReactNode {
  const { error, setError, pendingRef, setStep, setSealed } = offering;
  const { askAgain } = useSession();
  const [asking, setAsking] = useState(false);
  const [notUsed, setNotUsed] = useState(false);

  const send = async (pending: PendingOffer): Promise<void> => {
    setAsking(true);
    setNotUsed(false);
    setError(null);
    try {
      const proved = await askAgain('add-device');
      if (proved === null) {
        setNotUsed(true);
        return;
      }
      // Sealed only from this press, after the person has compared the numbers, and for the pairing they compared.
      if (pendingRef.current !== pending) return;
      setSealed(walletSealedFor(proved, pending, secret));
      setStep('sealed');
    } catch (e) {
      setError(describeFailure(e));
    } finally {
      setAsking(false);
    }
  };

  return (
    <>
      <h1>Compare the two numbers.</h1>
      <p className="lede">
        This machine says the number below. The new machine shows its own, computed there and never sent. Look at both
        screens yourself.
      </p>
      <div className="digits-big" data-testid="offer-digits" aria-label="This machine's number">
        {reveal.digits}
      </div>
      <QrPanel
        payload={reveal.ephemeralPublic}
        caption="First, show this to the new machine: it needs it to compute its own number"
        testId="offer-reveal"
      />
      <div className="match-actions">
        <button
          type="button"
          className="danger big"
          onClick={() => {
            pendingRef.current = null;
            setStep('stopped');
          }}
        >
          They do NOT match: stop
        </button>
        <button
          type="button"
          className="primary big"
          disabled={asking}
          onClick={() => {
            if (pendingRef.current !== null) void send(pendingRef.current);
          }}
        >
          They match: send the wallet
        </button>
      </div>
      <p className="muted small" style={{ marginTop: '0.75rem' }}>
        Different numbers mean the machines are not talking to each other. To stop is the safe answer and costs one
        restart.
      </p>
      {notUsed && <PasskeyNotUsed nothingWas="sent" walletId={walletIdOf(secret)} />}
      <ErrorNote message={error} />
    </>
  );
}

function offerCommitment(o: Offering, commitment: string): ReactNode {
  const { error, setError, pendingRef, setReveal, setStep } = o;

  return (
    <>
      <h1>Now show this back, then read its answer.</h1>
      <p className="lede">
        This code commits this machine to its half of the pairing before the number exists, which is what makes the
        number worth comparing at all.
      </p>
      <QrPanel payload={commitment} caption="Scan this on the new machine" testId="offer-commitment" />
      <section className="card">
        <h2>Then the new machine answers with a code of its own</h2>
        <ScanInput
          label="The new machine's answer"
          actionLabel="Use this answer"
          onPayload={(nonce) => {
            const pending = pendingRef.current;
            if (!pending) return;
            setError(null);
            try {
              setReveal(revealAndShow(pending, nonce, Date.now()));
              setStep('digits');
            } catch (e) {
              setError(describeFailure(e));
            }
          }}
        />
      </section>
      <ErrorNote message={error} />
      <p>
        <a href={hrefOf('home')}>← Back (abandons this pairing)</a>
      </p>
    </>
  );
}

function offerScan(o: Offering): ReactNode {
  const { error, setError, pendingRef, setCommitment, setStep } = o;

  return (
    <>
      <h1>Add another device.</h1>
      <p className="lede">
        Puts this wallet on a second machine. On the new machine, open <em>&ldquo;Move it onto this machine&rdquo;</em>{' '}
        and it shows a code. Read that code here.
      </p>
      <p className="muted small">
        Codes last a few minutes on purpose. You will compare a two-digit number across both screens before anything
        moves, and nothing is sent until you say the numbers match.
      </p>
      <section className="card">
        <h2>The new machine&rsquo;s code</h2>
        <ScanInput
          label="The code the new machine shows"
          actionLabel="Use this code"
          onPayload={(code) => {
            setError(null);
            try {
              const begun = beginOffer(code, Date.now());
              pendingRef.current = begun.pending;
              setCommitment(begun.message.commitment);
              setStep('commitment');
            } catch (e) {
              setError(describeFailure(e));
            }
          }}
        />
      </section>
      <ErrorNote message={error} />
      <p>
        <a href={hrefOf('home')}>← Back to your wallet</a>
      </p>
    </>
  );
}

/** The screen on the device that has the wallet: read the new device's code, compare numbers, send. */
export function OfferDevice({ secret }: { readonly secret: Secret }): ReactNode {
  const offering = useOffering();
  const { step, sealed, reveal, commitment } = offering;

  if (step === 'stopped') return offerStopped(offering);
  if (step === 'sealed' && sealed !== null) return offerSealed(sealed);
  if (step === 'digits' && reveal !== null) return <Digits offering={offering} reveal={reveal} secret={secret} />;
  if (step === 'commitment' && commitment !== null) return offerCommitment(offering, commitment);
  return offerScan(offering);
}
