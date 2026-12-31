/* One line for each detail a page asks for: one this wallet does not know, one it works out itself, and one the
 * person holds. Each says who vouches for it. */
import type { AttributeDefinition } from 'midnight-identity/profile/definition';
import { abbreviate } from 'midnight-identity/profile/definition';
import type { ReactNode } from 'react';
import { Button, Input } from 'vaults-ui';

import type { Derived } from '../accounts/derived.js';
import { CopyButton } from '../components/ui.js';
import { day } from '../lib/day.js';
import type { Row } from './approve-rows.js';
import type { Screen } from './approve-shape.js';
import { FINGERPRINT_TEXT } from './approve-text.js';

type RowShape = Pick<
  Screen,
  'picked' | 'refused' | 'typed' | 'setPicked' | 'setRefused' | 'setTyped' | 'fill' | 'owned'
>;

function unknownRow(v: { readonly row: Row }): ReactNode {
  const { row } = v;
  return (
    <li key={row.attribute} data-row={row.attribute} data-unknown className="rounded-md border border-border p-3">
      <p className="m-0">
        {'They asked for '}
        <strong className="font-mono">{row.attribute}</strong>
        {row.required ? ' and marked it required.' : '.'}
      </p>
      <p className="m-0 text-sm text-muted-foreground">
        This wallet does not hold anything of that kind, and it will not invent it. Nothing will be sent for this.
      </p>
    </li>
  );
}

function derivedOptions(
  v: RowShape & {
    readonly row: Row;
    readonly definition: AttributeDefinition;
    readonly derived: Extract<Derived, { ok: true }>;
  }
): ReactNode {
  const { refused, setRefused, owned, row, derived } = v;
  return (
    <div className="flex flex-col gap-1">
      <label className="flex items-baseline gap-2 text-sm" data-option="derived">
        <input
          type="radio"
          name={`pick-${row.attribute}`}
          checked={refused[row.attribute] !== true}
          onChange={() =>
            setRefused((c) => {
              const next = { ...c };
              delete next[row.attribute];
              return next;
            })
          }
        />
        <span className="font-mono break-all" data-derived-value>
          {derived.value}
        </span>
      </label>
      {/* A typed value, an issued one and one that nobody stated never look alike. */}
      <p className="m-0 text-sm text-muted-foreground" data-provenance="wallet">
        {`This wallet worked it out from ${owned.owner}. Nobody typed it, `}
        and choosing a different wallet above changes it.
      </p>
      {/* The code of the address above, worked out from the same value the row sends. The company's machine makes
       * the same twenty characters from what arrives, so the two can be compared. */}
      {row.code !== null && refused[row.attribute] !== true && (
        <div className="mt-1 rounded-md border border-border p-3" data-confirmation>
          <p className="m-0 text-sm text-muted-foreground">The code for this address</p>
          <p className={`m-0 font-mono ${FINGERPRINT_TEXT} text-foreground`} data-confirmation-code>
            {row.code}
          </p>
          <p className="m-0 text-sm text-muted-foreground">
            Copy this and paste it where you were asked for it. Whoever receives your address works out the same code
            from what reaches them, so the two are compared and a different address does not match.
          </p>
          <CopyButton kit text={row.code} label="Copy the code" copied="Copied the code" />
        </div>
      )}
      <label className="flex items-baseline gap-2 text-sm" data-option="none">
        <input
          type="radio"
          name={`pick-${row.attribute}`}
          checked={refused[row.attribute] === true}
          onChange={() => setRefused((c) => ({ ...c, [row.attribute]: true }))}
        />
        <span>Do not send this</span>
      </label>
    </div>
  );
}

function derivedRow(
  v: RowShape & { readonly row: Row; readonly definition: AttributeDefinition; readonly derived: Derived }
): ReactNode {
  const { row, definition, derived } = v;
  return (
    <li
      key={row.attribute}
      data-row={row.attribute}
      data-required={row.required ? 'yes' : 'no'}
      data-sensitivity={definition.sensitivity}
      data-derived
      className="rounded-md border border-border p-3"
    >
      <p className="m-0 text-base text-foreground">
        {definition.render.label}
        <span className="text-sm text-muted-foreground">{row.required ? ' (they require this)' : ' (optional)'}</span>
      </p>
      {row.reason !== undefined && (
        <p className="m-0 text-sm text-muted-foreground" data-reason>
          {`They say: ${row.reason}`}
        </p>
      )}
      {derived.ok ? (
        derivedOptions({ ...v, derived })
      ) : (
        <p className="m-0 text-sm text-muted-foreground" data-derived-refused>
          {derived.says}
        </p>
      )}
    </li>
  );
}

function heldOptions(
  v: RowShape & { readonly row: Row; readonly definition: AttributeDefinition; readonly chosen: string | undefined }
): ReactNode {
  const { setPicked, row, definition, chosen } = v;
  return (
    <div className="flex flex-col gap-1">
      {row.options.map((held) => (
        <label key={held.id} className="flex items-baseline gap-2 text-sm" data-option={held.id}>
          <input
            type="radio"
            name={`pick-${row.attribute}`}
            checked={chosen === held.id}
            onChange={() => setPicked((c) => ({ ...c, [row.attribute]: held.id }))}
          />
          <span>
            {held.says.of === 'value'
              ? abbreviate(definition, held.says.value)
              : `${held.says.predicate}: ${held.says.result ? 'yes' : 'no'}`}
            {held.label !== '' && ` (${held.label})`}
          </span>
          {/* A typed value and an issued one never look alike, and an issued one always shows its date. */}
          {held.asserted.by === 'issuer' ? (
            <span className="text-good" data-provenance="issuer">
              {`checked by ${held.asserted.issuer} on `}
              {day(held.asserted.issuedAt)}
            </span>
          ) : (
            <span className="text-muted-foreground" data-provenance="self">
              you typed this; nobody has checked it
            </span>
          )}
        </label>
      ))}
      <label className="flex items-baseline gap-2 text-sm" data-option="none">
        <input
          type="radio"
          name={`pick-${row.attribute}`}
          checked={chosen === undefined}
          onChange={() =>
            setPicked((c) => {
              const next = { ...c };
              delete next[row.attribute];
              return next;
            })
          }
        />
        <span>Do not send this</span>
      </label>
    </div>
  );
}

function heldRow(
  v: RowShape & { readonly row: Row; readonly definition: AttributeDefinition; readonly chosen: string | undefined }
): ReactNode {
  const { typed, setTyped, fill, row, definition, chosen } = v;
  return (
    <li
      key={row.attribute}
      data-row={row.attribute}
      data-required={row.required ? 'yes' : 'no'}
      data-sensitivity={definition.sensitivity}
      className="rounded-md border border-border p-3"
    >
      <p className="m-0 text-base text-foreground">
        {definition.render.label}
        <span className="text-sm text-muted-foreground">{row.required ? ' (they require this)' : ' (optional)'}</span>
      </p>
      {row.reason !== undefined && (
        <p className="m-0 text-sm text-muted-foreground" data-reason>
          {`They say: ${row.reason}`}
        </p>
      )}
      {row.options.length === 0 ? (
        definition.selfAssertable ? (
          <div className="flex flex-col gap-2" data-fill={row.attribute}>
            <p className="m-0 text-sm text-muted-foreground">
              You do not hold this yet. You can add it here, once, and it stays for the next company that asks.
            </p>
            <Input
              aria-label={`Add your ${definition.render.label.toLowerCase()}`}
              value={typed[definition.name] ?? ''}
              onChange={(e) => setTyped((c) => ({ ...c, [definition.name]: e.target.value }))}
            />
            <div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => fill(definition, typed[definition.name] ?? '')}
              >
                Add it
              </Button>
            </div>
          </div>
        ) : (
          <p className="m-0 text-sm text-muted-foreground">
            You hold nothing of this kind, and it is not something you can state about yourself. Nothing will be sent
            for this.
          </p>
        )
      ) : (
        heldOptions({ ...v, chosen })
      )}
    </li>
  );
}

export function rowView(v: RowShape & { readonly row: Row }): ReactNode {
  const { picked, row } = v;
  const chosen = picked[row.attribute];
  /* An attribute this wallet does not know is shown as unknown: left out, the person would not know what was
   * asked. */
  if (row.definition === null) {
    return unknownRow({ row });
  }
  const definition = row.definition;
  /* Nothing to pick or type: a person can see the value, see which wallet it came from, and say no. It is shown
   * whole, since money will arrive there and a short address cannot be checked. */
  if (row.derived !== null) {
    const derived = row.derived;
    return derivedRow({ ...v, definition, derived });
  }
  return heldRow({ ...v, definition, chosen });
}
