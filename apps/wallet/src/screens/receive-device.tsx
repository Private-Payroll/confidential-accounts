// Adding a device, on the machine that wants the wallet; the other machine's side is `add-device.tsx`.
import type { PairingRequest } from 'midnight-identity';
import { answerCommitment, askToPair, checkAndShow } from 'midnight-identity';
import { walletIdOf } from 'midnight-identity/store';
import type { ReactNode } from 'react';
import { useMemo, useState } from 'react';
import { useText } from 'vaults-ui';

import { heldWallets } from '../accounts/wallets-held.js';
import { AlreadyHere, NothingHere } from '../components/already-here.js';
import { QrPanel, ScanInput } from '../components/qr.js';
import { ErrorNote, Moon, StatusNote, WalletNameField } from '../components/ui.js';
import { describeFailure } from '../lib/failure-text.js';
import { hrefOf } from '../routes.js';
import { useSession } from '../session.js';
import type { ArrivingRoot } from '../session/arriving.js';
import { arrivingFromDevice } from '../session/arriving.js';
import { useIdleClock } from '../session/idle-clock.js';
import { ArrivingHere } from './arriving-here.js';
import { CameBackHere } from './came-back.js';
import { liveFind } from './companies-found-again.js';

type ReceiveStep = 'intro' | 'code' | 'nonce' | 'digits' | 'stopped';

interface Arrived {
  readonly request: PairingRequest;
  readonly revealedKey: string;
  readonly myDigits: string;
}

type Landing = 'clean' | 'same-wallet' | 'beside';

/** Whether the incoming wallet is one this browser holds; null when that cannot be told, which keeps the cautious words. */
function comesBack(
  request: PairingRequest | null,
  revealedKey: string | null,
  sealed: string | null,
  digits: string
): boolean | null {
  const held = heldWallets();
  if (request === null || revealedKey === null || sealed === null || digits.trim().length < 2 || held.length === 0)
    return null;
  try {
    const id = walletIdOf(arrivingFromDevice(request, revealedKey, { sealed }, digits).secret);
    return held.some((wallet) => wallet.id === id);
  } catch {
    return null; // it does not open yet, and the step that takes it says why
  }
}

function useReceiving() {
  const { arrives, finishArriving, busy, error: sessionError, wallets } = useSession();
  const say = useText();
  const [step, setStep] = useState<ReceiveStep>('intro');
  const [error, setError] = useState<string | null>(null);
  const [request, setRequest] = useState<PairingRequest | null>(null);
  const [nonce, setNonce] = useState<string | null>(null);
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [myDigits, setMyDigits] = useState<string | null>(null);
  const [typedDigits, setTypedDigits] = useState('');
  // This machine's number stays hidden until the other's is typed, or the comparison confirms nothing.
  const [digitsRevealed, setDigitsRevealed] = useState(false);
  const [sealedText, setSealedText] = useState<string | null>(null);
  const sameAccount = useMemo(
    () => comesBack(request, revealedKey, sealedText, typedDigits),
    [request, revealedKey, sealedText, typedDigits]
  );
  // The name is this browser's own and goes on the passkey, so it is asked just before that is made.
  const [walletName, setWalletName] = useState('');

  const startAgain = (): void => {
    setRequest(null);
    setNonce(null);
    setRevealedKey(null);
    setMyDigits(null);
    setTypedDigits('');
    setDigitsRevealed(false);
    setSealedText(null);
    setWalletName('');
    setError(null);
    setStep('intro');
  };
  // The sealed wallet and the numbers beside it open it, so they wait no longer than an open wallet does.
  useIdleClock(sealedText, () => {
    startAgain();
    setError(say('arriving.dropped'));
  });
  /** The wallet has come: its passkey is asked for with the same press, and nothing of the pairing is needed again. */
  const opens = (root: ArrivingRoot): void => {
    startAgain();
    arrives(root);
    void finishArriving(walletName);
  };
  return {
    opens,
    busy,
    sessionError,
    wallets,
    step,
    setStep,
    error,
    setError,
    request,
    setRequest,
    nonce,
    setNonce,
    revealedKey,
    setRevealedKey,
    myDigits,
    setMyDigits,
    typedDigits,
    setTypedDigits,
    digitsRevealed,
    setDigitsRevealed,
    sealedText,
    setSealedText,
    sameAccount,
    walletName,
    setWalletName,
    startAgain
  };
}

type Receiving = ReturnType<typeof useReceiving>;

function receiveStopped(r: Receiving): ReactNode {
  const { startAgain } = r;

  return (
    <>
      <div className="hero">
        <Moon large />
        <h1>Stopped. Nothing was opened.</h1>
        <p className="lede">
          Two screens showing different numbers is what somebody sitting between the machines has to cause. This machine
          accepted nothing, and the other machine&rsquo;s wallet is untouched.
        </p>
      </div>
      <p className="muted small">
        Start again from the beginning on both machines. If the numbers differ a second time, pair the devices somewhere
        else, on a network you trust.
      </p>
      <p>
        <button type="button" onClick={startAgain}>
          Start again
        </button>
      </p>
    </>
  );
}

function typeTheirDigits(r: Receiving): ReactNode {
  const { error, typedDigits, setTypedDigits, setDigitsRevealed, startAgain } = r;

  return (
    <>
      <h1>Type the other machine&rsquo;s number.</h1>
      <p className="lede">
        The other machine now shows a two-digit number. Type it here, from
        <em> its</em> screen. This machine reveals its own number only after you type, so the comparison means
        something.
      </p>
      <div className="match-confirm" style={{ maxWidth: '20rem' }}>
        <label className="small" htmlFor="typed-digits">
          The number the <strong>other</strong> machine shows:
        </label>
        <input
          id="typed-digits"
          type="text"
          inputMode="numeric"
          autoComplete="off"
          maxLength={2}
          aria-label="The number the other machine shows"
          value={typedDigits}
          onChange={(event) => setTypedDigits(event.target.value)}
        />
      </div>
      <div className="actions" style={{ marginTop: '1rem' }}>
        <button
          type="button"
          className="primary big"
          disabled={typedDigits.trim().length < 2}
          onClick={() => setDigitsRevealed(true)}
        >
          I typed it: show this machine&rsquo;s number
        </button>
      </div>
      <ErrorNote message={error} />
      <p style={{ marginTop: '1.25rem' }}>
        <button type="button" className="quiet" onClick={startAgain}>
          Start again
        </button>
      </p>
    </>
  );
}

function sealedWallet(r: Receiving): ReactNode {
  const { sealedText, setSealedText, sameAccount, walletName, setWalletName } = r;

  return (
    <>
      <section className="card">
        <h2>Then the other machine sends the wallet</h2>
        <p className="muted small">
          After you confirm the numbers match there, it shows one last code: the sealed wallet. Read it here.
        </p>
        {sealedText === null ? (
          <ScanInput
            label="The sealed wallet from the other machine"
            actionLabel="Use it"
            onPayload={(text) => setSealedText(text)}
          />
        ) : (
          <p className="muted small" style={{ marginBottom: 0 }}>
            The sealed wallet is in.{' '}
            <button type="button" className="quiet inline" onClick={() => setSealedText(null)}>
              Read it again
            </button>
          </p>
        )}
      </section>

      {/* Not asked for a wallet already stored here: its name is kept. */}
      {sealedText !== null && sameAccount !== true && (
        <WalletNameField
          label="A name for this wallet on this machine (optional)"
          value={walletName}
          onChange={setWalletName}
          hint={
            <>
              Optional, and local: the name is not part of what the other machine sent, so this machine is the one that
              says what the wallet is called here. It goes on the passkey this machine is about to make, and a
              passkey&rsquo;s label can never be changed afterwards.
            </>
          }
        />
      )}
    </>
  );
}

function landingActions(r: Receiving, landing: Landing, open: () => void): ReactNode {
  const { wallets, busy, sealedText, typedDigits } = r;
  const ready = sealedText !== null && typedDigits.trim().length > 0;

  const press = (
    <button type="button" className="primary big" disabled={!ready || busy !== null} onClick={open}>
      Open the wallet on this machine
    </button>
  );

  return (
    <>
      {landing === 'clean' && (
        <div className="actions">
          {press}
          <NothingHere />
        </div>
      )}
      {landing === 'same-wallet' && (
        <div className="actions">
          <p className="muted small">
            <strong>This wallet is already here.</strong> It keeps the passkeys it has and gets a new one beside them.
            Your money does not change.
          </p>
          {press}
        </div>
      )}
      {landing === 'beside' && (
        <div className="actions">
          <AlreadyHere wallets={wallets} coming="The incoming wallet" />
          {press}
          <p className="faint small" style={{ marginTop: '0.5rem' }}>
            A new passkey is made for this machine as part of finishing.
          </p>
        </div>
      )}
    </>
  );
}

function compareDigits(r: Receiving, got: Arrived, open: () => void, landing: Landing): ReactNode {
  const { error, sessionError, busy, typedDigits, setTypedDigits, setDigitsRevealed, setRequest, setStep } = r;
  const { myDigits } = got;

  return (
    <>
      <h1>Do they match?</h1>
      <p className="lede">
        This machine computed the number below. It was never sent and never received. You typed{' '}
        <strong>{typedDigits.trim()}</strong> from the other screen.
      </p>
      <div className="digits-big" data-testid="receive-digits" aria-label="This machine's number">
        {myDigits}
      </div>
      <div className="match-actions">
        <button
          type="button"
          className="danger big"
          onClick={() => {
            setRequest(null);
            setStep('stopped');
          }}
        >
          They do NOT match: stop
        </button>
        <button
          type="button"
          className="quiet big"
          onClick={() => {
            setTypedDigits('');
            setDigitsRevealed(false);
          }}
        >
          I mistyped: enter it again
        </button>
      </div>

      {sealedWallet(r)}

      {landingActions(r, landing, open)}

      <StatusNote message={busy} />
      <ErrorNote message={error ?? sessionError} />
    </>
  );
}

function receiveDigits(r: Receiving, got: Arrived): ReactNode {
  const { request, revealedKey } = got;
  const { opens, wallets, sameAccount, sealedText, typedDigits, digitsRevealed, setError } = r;

  // An incoming wallet is added beside those here, or re-seals the same one.
  const landing: 'clean' | 'same-wallet' | 'beside' =
    wallets.length === 0 ? 'clean' : sameAccount === true ? 'same-wallet' : 'beside';

  const open = (): void => {
    setError(null);
    try {
      opens(arrivingFromDevice(request, revealedKey, { sealed: sealedText ?? '' }, typedDigits));
    } catch (e) {
      setError(describeFailure(e));
    }
  };

  // The other machine's number is typed first; this one's is not on screen until then.
  return digitsRevealed ? compareDigits(r, got, open, landing) : typeTheirDigits(r);
}

function receiveNonce(r: Receiving, request: PairingRequest, nonce: string): ReactNode {
  const { error, setError, setMyDigits, setRevealedKey, setStep } = r;

  return (
    <>
      <h1>Show this answer to the other machine.</h1>
      <p className="lede">
        This is a fresh random answer to what the other machine committed to. It is what makes the number on both
        screens impossible to arrange in advance.
      </p>
      <QrPanel payload={nonce} caption="Scan this on the other machine" testId="receive-nonce" />
      <section className="card">
        <h2>The other machine then reveals its key</h2>
        <ScanInput
          label="What the other machine reveals"
          actionLabel="Check it"
          onPayload={(revealed) => {
            setError(null);
            try {
              setMyDigits(checkAndShow(request, revealed, Date.now()));
              setRevealedKey(revealed);
              setStep('digits');
            } catch (e) {
              setError(describeFailure(e));
            }
          }}
        />
      </section>
      <ErrorNote message={error} />
    </>
  );
}

function receiveCode(r: Receiving, request: PairingRequest): ReactNode {
  const { error, setError, setRequest, setNonce, setStep, startAgain } = r;

  return (
    <>
      <h1>Scan this on the device that has the wallet.</h1>
      <p className="lede">
        On that device, open <em>&ldquo;Add another device&rdquo;</em> and read this code there. The code lasts a few
        minutes, then this screen needs a fresh one.
      </p>
      <QrPanel payload={request.code} caption="This machine's pairing code" testId="receive-code" />
      <section className="card">
        <h2>The other machine answers with a code of its own</h2>
        <ScanInput
          label="The other machine's commitment"
          actionLabel="Use it"
          onPayload={(commitment) => {
            setError(null);
            try {
              const answered = answerCommitment(request, { commitment }, Date.now());
              setRequest(answered.request);
              setNonce(answered.nonce);
              setStep('nonce');
            } catch (e) {
              setError(describeFailure(e));
            }
          }}
        />
      </section>
      <ErrorNote message={error} />
      <p>
        <button type="button" className="quiet" onClick={startAgain}>
          Start again with a fresh code
        </button>
      </p>
    </>
  );
}

function receiveIntro(r: Receiving): ReactNode {
  const { error, setError, setRequest, setStep } = r;

  return (
    <>
      <h1>Move a wallet onto this machine.</h1>
      <p className="lede">
        A device that already has the wallet approves this machine: you scan a code, compare a two-digit number on both
        screens, and only then does the wallet cross, sealed so that only this machine can open it.
      </p>
      <p className="muted small">
        The number is computed by each machine and never sent. If the two screens ever disagree, stop: that is the whole
        point of the check.
      </p>
      <div className="actions">
        <button
          type="button"
          className="primary big"
          onClick={() => {
            setError(null);
            setRequest(askToPair(Date.now()));
            setStep('code');
          }}
        >
          Show a code to scan
        </button>
      </div>
      <ErrorNote message={error} />
      <section className="card">
        <h2>
          <a href={hrefOf('recover')}>No other device? Use your words or pieces</a>
        </h2>
        <p className="muted small" style={{ marginBottom: 0 }}>
          If the other machine is lost or broken, your 24 words or enough of your recovery pieces bring the wallet back
          here without it.
        </p>
      </section>
    </>
  );
}

/** The screen on the machine that wants the wallet; only a person carries the number between the two. */
export function ReceiveDevice(): ReactNode {
  const receiving = useReceiving();
  const { arriving, cameBack } = useSession();
  const { step, request, revealedKey, myDigits, nonce } = receiving;

  if (arriving !== null) return <ArrivingHere arriving={arriving} />;
  if (cameBack !== null) return <CameBackHere cameBack={cameBack} find={liveFind} />;
  if (step === 'stopped') return receiveStopped(receiving);
  if (step === 'digits' && request !== null && revealedKey !== null && myDigits !== null) {
    return receiveDigits(receiving, { request, revealedKey, myDigits });
  }
  if (step === 'nonce' && request !== null && nonce !== null) return receiveNonce(receiving, request, nonce);
  if (step === 'code' && request !== null) return receiveCode(receiving, request);
  return receiveIntro(receiving);
}
