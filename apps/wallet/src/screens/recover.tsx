/** Putting a wallet back from its pieces. */
import { progress } from 'midnight-identity';
import type { ReactNode } from 'react';
import { useState } from 'react';

import type { RegistryFinder } from '../chain/private-registry-on-chain.js';
import { AlreadyHere, KeptHere, NothingHere } from '../components/already-here.js';
import { ErrorNote, StatusNote, WalletNameField } from '../components/ui.js';
import { hrefOf } from '../routes.js';
import type { Session } from '../session.js';
import { useSession } from '../session.js';
import { CompaniesFoundAgain, liveFind } from './companies-found-again.js';

/** Putting a wallet back from its pieces. The pieces live in memory alone, so another screen keeps them and a
 * reload drops them: together they are the whole secret. */
export function Recover({ find = liveFind }: { readonly find?: RegistryFinder } = {}): ReactNode {
  const {
    recovery,
    offerRecoveryPiece,
    withdrawRecoveryPiece,
    finishRecovery,
    abandonRecovery,
    resetRecovery,
    busy,
    error,
    phase,
    wallets
  } = useSession();
  const [replacedNote, setReplacedNote] = useState<string | null>(null);

  const state = recovery === null ? null : progress(recovery);

  if (state && state.state === 'completed')
    return <RecoveryFinished recovery={recovery} phase={phase} error={error} find={find} />;

  if (state && state.state === 'cancelled')
    return <RecoveryStopped recovery={recovery} resetRecovery={resetRecovery} />;

  return (
    <>
      <h1>Recover an account.</h1>
      <p className="lede">
        Enter your pieces from their cards, one at a time. How many are needed is written on the pieces themselves —
        there is nothing to remember — and pieces from a different set are refused rather than quietly rebuilding the
        wrong account.
      </p>
      <p className="faint small">
        Gathered pieces live only on this screen until recovery finishes: a reload drops them and you start again. That
        is deliberate — several pieces together are the whole account, and this wallet refuses to store that. If the
        last piece you need is on another machine, take your cards <em>there</em> and gather them on it — this
        half-finished recovery cannot travel.
      </p>

      <PieceEntry
        offerRecoveryPiece={offerRecoveryPiece}
        busy={busy}
        replacedNote={replacedNote}
        setReplacedNote={setReplacedNote}
      />

      {state && recovery && (
        <section className="card" aria-label="Recovery progress">
          <h2>
            {state.state === 'ready'
              ? `Enough pieces — ${state.have} of the ${state.need} needed are in.`
              : `${state.have} of ${state.need} pieces.`}
          </h2>
          <div>
            {recovery.gathered.map((piece) => (
              <div className="piece-row" key={piece.holder}>
                <span className="who">{piece.holder}</span>
                <button
                  type="button"
                  className="quiet"
                  onClick={() => {
                    setReplacedNote(null);
                    withdrawRecoveryPiece(piece.holder);
                  }}
                >
                  Take it back out
                </button>
              </div>
            ))}
          </div>
          {state.state === 'ready' && <FinishHere busy={busy} finishRecovery={finishRecovery} wallets={wallets} />}
          <p style={{ marginTop: '0.9rem', marginBottom: 0 }}>
            <button type="button" className="quiet" onClick={abandonRecovery}>
              Stop this recovery (drops the gathered pieces)
            </button>
          </p>
        </section>
      )}

      <StatusNote message={busy} />
      <ErrorNote message={error} />
      <p style={{ marginTop: '1.5rem' }}>
        <a href={hrefOf('home')}>← Back</a>
      </p>
    </>
  );
}

/** The recovery done: the account rebuilt, and whether this machine's passkey opens it. */
function RecoveryFinished({
  recovery,
  phase,
  error,
  find
}: Pick<Session, 'recovery' | 'phase' | 'error'> & { readonly find: RegistryFinder }): ReactNode {
  /* Whether this device can open the wallet is read off the phase, never taken from the rebuild. */
  return (
    <KeptHere
      title="The account is back"
      how={
        `Rebuilt from ${recovery?.usedCount} pieces and sealed on this machine. The pieces themselves stay ` +
        'wherever they are — this changed nothing about them.'
      }
      what="account"
      opened={phase.name === 'unlocked'}
      error={error}
    >
      {phase.name === 'unlocked' && <CompaniesFoundAgain identity={phase.identity} find={find} />}
    </KeptHere>
  );
}

/** The recovery stopped: the gathered pieces are dropped, and a new one can start. */
function RecoveryStopped({ recovery, resetRecovery }: Pick<Session, 'recovery' | 'resetRecovery'>): ReactNode {
  return (
    <>
      <h1>This recovery was stopped.</h1>
      <p className="lede">
        {recovery?.cancelledBecause ?? 'Cancelled.'} The pieces it had gathered were dropped — a cancelled recovery
        keeps nothing (that is the rule, not an accident). The pieces themselves are untouched, wherever they live.
      </p>
      <button type="button" onClick={resetRecovery}>
        Start a new recovery
      </button>
      <p style={{ marginTop: '1.25rem' }}>
        <a href={hrefOf('home')}>← Back</a>
      </p>
    </>
  );
}

/** The card a piece is entered on, from its letters and where it came from. */
function PieceEntry({
  offerRecoveryPiece,
  busy,
  replacedNote,
  setReplacedNote
}: Pick<Session, 'offerRecoveryPiece' | 'busy'> & {
  readonly replacedNote: string | null;
  readonly setReplacedNote: (note: string | null) => void;
}): ReactNode {
  const [text, setText] = useState('');
  const [holder, setHolder] = useState('');

  const add = (): void => {
    const result = offerRecoveryPiece(text, holder);
    if (!result.ok) return;
    setText('');
    setHolder('');
    /* A replacement is said out loud — the count not moving would
     * otherwise be the only clue that a piece was swapped rather than added. */
    setReplacedNote(
      result.replaced === null
        ? null
        : `That replaced the piece already entered from “${result.replaced}” — ` +
            'two pieces from one place count once.'
    );
  };

  return (
    <section className="card">
      <h2>Add a piece</h2>
      <textarea
        rows={3}
        autoComplete="off"
        spellCheck={false}
        aria-label="The piece's letters, from its card"
        placeholder="the piece's letters, exactly as its card shows them — spaces don't matter"
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <input
        type="text"
        aria-label="Where this piece came from"
        placeholder="where it came from — e.g. “my Google Drive”, “the safe”"
        value={holder}
        onChange={(event) => setHolder(event.target.value)}
        style={{ marginTop: '0.5rem', width: '100%' }}
      />
      <div style={{ marginTop: '0.75rem' }}>
        <button type="button" className="primary" disabled={text.trim() === '' || busy !== null} onClick={add}>
          Add this piece
        </button>
      </div>
      {replacedNote !== null && (
        <p className="muted small" style={{ marginTop: '0.6rem', marginBottom: 0 }}>
          {replacedNote}
        </p>
      )}
    </section>
  );
}

/** Once enough pieces are in: the wallet's name, the finish, and what this browser already holds beside it. */
function FinishHere({
  busy,
  finishRecovery,
  wallets
}: Pick<Session, 'busy' | 'finishRecovery' | 'wallets'>): ReactNode {
  /* Left empty, the name keeps whatever this browser already holds for the same wallet. */
  const [walletName, setWalletName] = useState('');

  return (
    <div style={{ marginTop: '0.75rem' }}>
      {/* Above every finish button, because all of them run the
       * ceremony that fixes the new passkey's label for good. */}
      <WalletNameField
        label="What you call this wallet (optional)"
        value={walletName}
        onChange={setWalletName}
        hint={
          <>
            Optional. Names are not part of the pieces, so a recovered wallet arrives without one; what you type here
            goes on the passkey this machine is about to make, and a passkey&rsquo;s label can never be changed
            afterwards. Left empty, a name this browser already holds for this same wallet is kept.
          </>
        }
      />
      <button
        type="button"
        className="primary big"
        disabled={busy !== null}
        onClick={() => {
          void finishRecovery(walletName);
        }}
      >
        Put the account back on this machine
      </button>
      {wallets.length === 0 ? (
        <NothingHere />
      ) : (
        <>
          <AlreadyHere wallets={wallets} coming="The recovered account" />
          <p className="faint small">
            If these pieces belong to a wallet this browser already holds, finishing re-seals that same wallet rather
            than adding a second copy of it — and the passkey made here replaces the one it had. A new passkey is made
            for this machine either way.
          </p>
        </>
      )}
    </div>
  );
}
