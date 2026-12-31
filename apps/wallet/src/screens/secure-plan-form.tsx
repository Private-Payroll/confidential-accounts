// Choosing where the pieces go and how many put the wallet back.
import { MAX_PIECES } from 'midnight-identity';
import type { ReactNode } from 'react';
import { useText } from 'vaults-ui';

import { PasskeyNotUsed } from '../components/passkey-not-used.js';
import { ErrorNote } from '../components/ui.js';
import { hrefOf } from '../routes.js';
import type { Plan, Securing } from './secure-hooks.js';
import { isPlaceKind, KINDS, labelOf, PLACE_KINDS } from './secure-plan.js';

function Places({ plan }: { readonly plan: Plan }): ReactNode {
  const say = useText();
  const { rows, addPlace, changePlace, removePlace } = plan;
  return (
    <section className="card">
      <h2>{say('secure.places.title')}</h2>
      <p className="muted small">{say('secure.places.why')}</p>
      <div>
        {rows.map((row) => (
          <div className="place-edit" key={row.id}>
            <select
              aria-label={say('secure.places.kind')}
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
              aria-label={say('secure.places.who')}
              placeholder={KINDS[row.kind].hint}
              value={row.detail}
              onChange={(event) => {
                changePlace(row.id, { detail: event.target.value });
              }}
            />
            <button
              type="button"
              className="quiet"
              aria-label={say('secure.places.remove-one', { place: labelOf(row) })}
              onClick={() => {
                removePlace(row.id);
              }}
            >
              {say('secure.places.remove')}
            </button>
          </div>
        ))}
      </div>
      <button type="button" disabled={rows.length >= MAX_PIECES} onClick={addPlace}>
        {say('secure.places.add')}
      </button>
    </section>
  );
}

function HowMany({ plan }: { readonly plan: Plan }): ReactNode {
  const say = useText();
  const { rows, threshold, setThreshold } = plan;
  return (
    <section className="card">
      <h2>{say('secure.many.title')}</h2>
      <div className="stepper">
        <button
          type="button"
          aria-label={say('secure.many.fewer')}
          onClick={() => {
            setThreshold(Math.max(2, threshold - 1));
          }}
          disabled={threshold <= 2}
        >
          −
        </button>
        <span className="stepper-value" data-testid="threshold">
          {say('secure.many.any-of', { needed: threshold, count: rows.length })}
        </span>
        <button
          type="button"
          aria-label={say('secure.many.more')}
          onClick={() => {
            setThreshold(Math.min(rows.length, threshold + 1));
          }}
          disabled={threshold >= rows.length}
        >
          +
        </button>
      </div>
      <p className="muted small" style={{ marginBottom: 0 }}>
        {say('secure.many.why')}
      </p>
    </section>
  );
}

export function PlanForm({
  securing,
  walletId
}: {
  readonly securing: Securing;
  readonly walletId: string;
}): ReactNode {
  const say = useText();
  const { plan, busy, error, notUsed, cut } = securing;
  const { initial, planProblem, warnings } = plan;
  return (
    <>
      <h1>{say('secure.plan.title')}</h1>
      <p className="lede">{say('secure.plan.lede')}</p>
      <p className="muted small">
        {say('secure.plan.suggested', { needed: initial.threshold, count: initial.rows.length })}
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
      {notUsed && <PasskeyNotUsed nothingWas="made" walletId={walletId} />}

      <div className="actions" style={{ marginTop: '1.25rem' }}>
        <button
          type="button"
          className="primary big"
          disabled={planProblem !== null || busy}
          onClick={() => {
            void cut();
          }}
        >
          {say(busy ? 'secure.plan.cutting' : 'secure.plan.cut')}
        </button>
      </div>
      <p style={{ marginTop: '1.5rem' }}>
        <a href={hrefOf('home')}>{say('secure.back-to-wallet')}</a>
      </p>
    </>
  );
}
