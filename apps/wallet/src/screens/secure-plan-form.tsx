// Choosing where the pieces go and how many put the wallet back.
import { MAX_PIECES } from 'midnight-identity';
import type { ReactNode } from 'react';

import { ErrorNote } from '../components/ui.js';
import { hrefOf } from '../routes.js';
import type { Plan, Securing } from './secure-hooks.js';
import { isPlaceKind, KINDS, labelOf, PLACE_KINDS } from './secure-plan.js';

function Places({ plan }: { readonly plan: Plan }): ReactNode {
  const { rows, addPlace, changePlace, removePlace } = plan;
  return (
    <section className="card">
      <h2>Where the pieces will live</h2>
      <p className="muted small">
        Name who controls each place — the account, the person, the spot — not the gadget. Two pieces reachable through
        the same account are one piece, and the plan below is checked for exactly that.
      </p>
      <div>
        {rows.map((row) => (
          <div className="place-edit" key={row.id}>
            <select
              aria-label="Kind of place"
              value={row.kind}
              onChange={({ target }) => {
                if (isPlaceKind(target.value)) changePlace(row.id, { kind: target.value });
              }}
            >
              {PLACE_KINDS.map(({ kind, label }) => (
                <option key={kind} value={kind}>
                  {label}
                </option>
              ))}
            </select>
            <input
              type="text"
              aria-label="Who controls it"
              placeholder={KINDS[row.kind].hint}
              value={row.detail}
              onChange={(event) => {
                changePlace(row.id, { detail: event.target.value });
              }}
            />
            <button
              type="button"
              className="quiet"
              aria-label={`Remove ${labelOf(row)}`}
              onClick={() => {
                removePlace(row.id);
              }}
            >
              Remove
            </button>
          </div>
        ))}
      </div>
      <button type="button" disabled={rows.length >= MAX_PIECES} onClick={addPlace}>
        Add a place
      </button>
    </section>
  );
}

function HowMany({ plan }: { readonly plan: Plan }): ReactNode {
  const { rows, threshold, setThreshold } = plan;
  return (
    <section className="card">
      <h2>How many put it back</h2>
      <div className="stepper">
        <button
          type="button"
          aria-label="Fewer pieces needed"
          onClick={() => {
            setThreshold(Math.max(2, threshold - 1));
          }}
          disabled={threshold <= 2}
        >
          −
        </button>
        <span className="stepper-value" data-testid="threshold">
          any <strong>{threshold}</strong> of {rows.length}
        </span>
        <button
          type="button"
          aria-label="More pieces needed"
          onClick={() => {
            setThreshold(Math.min(rows.length, threshold + 1));
          }}
          disabled={threshold >= rows.length}
        >
          +
        </button>
      </div>
      <p className="muted small" style={{ marginBottom: 0 }}>
        Losing pieces is normal. A plan with a spare — needing fewer than all of them — survives a lost one.
      </p>
    </section>
  );
}

export function PlanForm({ securing }: { readonly securing: Securing }): ReactNode {
  const { plan, busy, error, cut } = securing;
  const { initial, planProblem, warnings } = plan;
  return (
    <>
      <h1>Secure your account.</h1>
      <p className="lede">
        Your account is cut into pieces you place. You choose how many exist and how many put it back; anything fewer
        than that tells whoever holds it nothing.
      </p>
      <p className="muted small">
        The suggested plan is {initial.threshold} of {initial.rows.length} — and it never includes the machine you are
        standing at, because a lost or broken device is the usual reason people are recovering. When this one goes, its
        piece would go with it.
      </p>

      <Places plan={plan} />
      <HowMany plan={plan} />

      {planProblem && (
        <div className="error" role="alert">
          {planProblem}
        </div>
      )}
      {warnings.map((warning) => (
        <div className="warn-banner" role="alert" key={warning.kind}>
          {warning.says}
        </div>
      ))}
      <ErrorNote message={error} />

      <div className="actions" style={{ marginTop: '1.25rem' }}>
        <button
          type="button"
          className="primary big"
          disabled={planProblem !== null || busy}
          onClick={() => {
            void cut();
          }}
        >
          {busy ? 'Cutting, and proving it can be put back…' : 'Cut the account into pieces'}
        </button>
      </div>
      <p style={{ marginTop: '1.5rem' }}>
        <a href={hrefOf('home')}>← Back to your wallet</a>
      </p>
    </>
  );
}
