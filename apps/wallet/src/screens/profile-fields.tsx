// The section of the profile screen for one kind of detail: what is saved and how to add more.
import type { Registry } from 'midnight-identity/profile/attributes';
import type { AttributeDefinition } from 'midnight-identity/profile/definition';
import { abbreviate } from 'midnight-identity/profile/definition';
import type { Held, Profile } from 'midnight-identity/profile/model';
import { editValue, forgetValue, heldAbout, relabel, selfAssert } from 'midnight-identity/profile/model';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { Button, Card, CardContent, Input, Label, Section, Separator } from 'vaults-ui';

import { dateOf } from './profile-words.js';

// A label is asked for only where two values cannot be told apart by looking, as the registry says.
const labelTellsThemApart = (definition: AttributeDefinition): boolean => definition.render.abbreviate === 'middle';

/** One kind of detail. */
export function AttributeSection({
  definition,
  profile,
  registry,
  guarded,
  setProblem
}: {
  readonly definition: AttributeDefinition;
  readonly profile: Profile;
  readonly registry: Registry;
  readonly guarded: (change: (now: Profile) => Profile) => Promise<string | null>;
  readonly setProblem: (problem: string | null) => void;
}): ReactNode {
  const rows = heldAbout(profile, definition.name);

  return (
    <Section
      list={false}
      box={false}
      aria-label={definition.render.label}
      title={definition.render.label}
      description={definition.render.hint === '' ? undefined : definition.render.hint}
    >
      <Card>
        <CardContent>
          {rows.length === 0 ? (
            <p className="m-0 text-sm text-muted-foreground" data-empty={definition.name}>
              {`No ${definition.render.label.toLowerCase()} yet.`}
            </p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {rows.map((held) => (
                <HeldRow
                  key={held.id}
                  definition={definition}
                  held={held}
                  onEdit={(id, text) => {
                    void guarded((now) => editValue(now, registry, id, text, Date.now())).then(setProblem);
                  }}
                  onLabel={(id, text) => {
                    void guarded((now) => relabel(now, id, text, Date.now())).then(setProblem);
                  }}
                  onForget={(id) => {
                    void guarded((now) => forgetValue(now, id, Date.now())).then(setProblem);
                  }}
                />
              ))}
            </ul>
          )}
          {definition.selfAssertable && (rows.length === 0 || definition.multiple) ? (
            <>
              <Separator decorative className="my-4" />
              <AddOne
                definition={definition}
                onAdd={(text, label) =>
                  guarded((now) => selfAssert(now, registry, definition.name, text, label, Date.now()))
                }
              />
            </>
          ) : (
            !definition.selfAssertable && (
              <p className="m-0 mt-4 text-sm text-muted-foreground" data-issued-only={definition.name}>
                This is not something you can state about yourself. It has to come from whoever is in a position to
                check it.
              </p>
            )
          )}
        </CardContent>
      </Card>
    </Section>
  );
}

// The one switch here is on the kind of rule, never on the name of an attribute.
function FieldFor({
  definition,
  value,
  onChange,
  id,
  invalid
}: {
  readonly definition: AttributeDefinition;
  readonly value: string;
  readonly onChange: (next: string) => void;
  readonly id: string;
  readonly invalid: boolean;
}): ReactNode {
  const rule = definition.validate;
  const common = {
    id,
    value,
    'aria-invalid': invalid ? true : undefined,
    onChange: (e: { target: { value: string } }) => onChange(e.target.value)
  };
  switch (rule.of) {
    case 'enum':
      return (
        <select
          {...common}
          data-kind="enum"
          className="block w-full rounded-md border border-input bg-background px-3 py-2 text-base text-foreground"
        >
          <option value="">Choose…</option>
          {rule.members.map((member) => (
            <option key={member.value} value={member.value}>
              {member.label}
            </option>
          ))}
        </select>
      );
    case 'date':
      return <Input {...common} type="date" data-kind="date" />;
    case 'number':
      return <Input {...common} type="number" data-kind="number" inputMode="decimal" />;
    case 'text':
    default:
      return (
        <Input {...common} type="text" data-kind="text" maxLength={rule.of === 'text' ? rule.maxLength : undefined} />
      );
  }
}

// One saved detail, shown with where it came from.
function HeldRow({
  definition,
  held,
  onEdit,
  onLabel,
  onForget
}: {
  readonly definition: AttributeDefinition;
  readonly held: Held;
  readonly onEdit: (id: string, text: string) => void;
  readonly onLabel: (id: string, text: string) => void;
  readonly onForget: (id: string) => void;
}): ReactNode {
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <li data-held={held.id} data-about={held.about} className="flex flex-col gap-1 py-2">
      <div className="flex flex-wrap items-baseline gap-2">
        <span data-role="says" className="min-w-0 text-base break-all text-foreground">
          {held.says.of === 'value'
            ? abbreviate(definition, held.says.value)
            : /* A claim has no text to abbreviate. */
              `${held.says.predicate}: ${held.says.result ? 'yes' : 'no'}`}
        </span>
        {held.label !== '' && <span className="text-sm text-muted-foreground">({held.label})</span>}
        <Provenance held={held} />
      </div>
      <ReachNote held={held} />
      <div className="flex flex-wrap items-center gap-2">
        <ChangeControls definition={definition} held={held} editing={editing} setEditing={setEditing} onEdit={onEdit} />
        <Button type="button" size="sm" variant="ghost" onClick={() => onForget(held.id)}>
          Remove
        </Button>
      </div>
      {labelTellsThemApart(definition) && held.says.of === 'value' && (
        <LabelBox definition={definition} held={held} onLabel={onLabel} />
      )}
    </li>
  );
}

function Provenance({ held }: { readonly held: Held }): ReactNode {
  return (
    <>
      {/* Typed and checked never look alike, and a checked one never appears without its date. */}
      {held.asserted.by === 'issuer' ? (
        <span data-provenance="issuer" className="text-sm text-good">
          {`Checked by ${held.asserted.issuer} on ${dateOf(held.asserted.issuedAt)}`}
          {held.asserted.expiresAt !== null && ` · good until ${dateOf(held.asserted.expiresAt)}`}
        </span>
      ) : (
        <span data-provenance="self" className="text-sm text-muted-foreground">
          You typed this. Nobody has checked it.
          {held.asserted.by === 'self' &&
            held.asserted.formerly !== null &&
            ` It was checked by ${held.asserted.formerly.issuer} on ` +
              `${dateOf(held.asserted.formerly.issuedAt)} until you changed it.`}
        </span>
      )}
    </>
  );
}

function ReachNote({ held }: { readonly held: Held }): ReactNode {
  return (
    <>
      {held.asserted.by === 'issuer' && held.asserted.reachableAt !== null && (
        <p className="m-0 text-sm text-muted-foreground">
          {'If you ever lose this, ask them again: '}
          <span className="font-mono break-all">{held.asserted.reachableAt}</span>
        </p>
      )}
    </>
  );
}

function ChangeControls({
  definition,
  held,
  editing,
  setEditing,
  onEdit
}: {
  readonly definition: AttributeDefinition;
  readonly held: Held;
  readonly editing: string | null;
  readonly setEditing: (next: string | null) => void;
  readonly onEdit: (id: string, text: string) => void;
}): ReactNode {
  const issued = held.asserted.by === 'issuer';

  return held.says.of === 'value' ? (
    editing === null ? (
      <Button
        type="button"
        size="sm"
        variant="ghost"
        onClick={() => setEditing(held.says.of === 'value' ? held.says.value : '')}
      >
        {`Change this ${definition.render.label.toLowerCase()}`}
      </Button>
    ) : (
      <>
        <Input
          aria-label={`New ${definition.render.label.toLowerCase()}`}
          value={editing}
          onChange={(e) => setEditing(e.target.value)}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            onEdit(held.id, editing);
            setEditing(null);
          }}
        >
          Save
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(null)}>
          Cancel
        </Button>
        {issued && (
          <p className="m-0 basis-full text-sm text-warn" data-warn="drops-to-self">
            Changing this removes the check. The signature is over what they said, so edited text is no longer something
            they vouched for — it becomes something you typed. You can ask them again afterwards.
          </p>
        )}
      </>
    )
  ) : (
    <span className="text-sm text-muted-foreground">
      This was proved about you. There is no text in it to change — it can only be proved again.
    </span>
  );
}

function LabelBox({
  definition,
  held,
  onLabel
}: {
  readonly definition: AttributeDefinition;
  readonly held: Held;
  readonly onLabel: (id: string, text: string) => void;
}): ReactNode {
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={`label-${held.id}`} className="mb-2">
        {`How you will recognise this ${definition.render.label.toLowerCase()} later`}
      </Label>
      <Input
        id={`label-${held.id}`}
        placeholder="work, personal…"
        defaultValue={held.label}
        onBlur={(e) => onLabel(held.id, e.target.value)}
      />
    </div>
  );
}

function AddOne({
  definition,
  onAdd
}: {
  readonly definition: AttributeDefinition;
  readonly onAdd: (text: string, label: string) => Promise<string | null>;
}): ReactNode {
  const [text, setText] = useState('');
  const [label, setLabel] = useState('');
  const [says, setSays] = useState<string | null>(null);
  const id = `add-${definition.name}`;
  return (
    <div className="flex flex-col gap-2" data-add={definition.name}>
      {/* Not the section heading's words: two identical labels read as one. */}
      <Label htmlFor={id} className="mb-2">{`New ${definition.render.label.toLowerCase()}`}</Label>
      <FieldFor
        definition={definition}
        id={id}
        value={text}
        invalid={says !== null}
        onChange={(next) => {
          setText(next);
          setSays(null);
        }}
      />
      {labelTellsThemApart(definition) && (
        <div className="flex flex-col gap-1" data-label-field={definition.name}>
          <Label htmlFor={`${id}-label`} className="mb-2">
            {`How you will recognise this ${definition.render.label.toLowerCase()} later`}
          </Label>
          <Input
            id={`${id}-label`}
            placeholder="work, personal…"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
        </div>
      )}
      {says !== null && (
        <p className="m-0 text-sm text-destructive" role="alert">
          {says}
        </p>
      )}
      <div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            void onAdd(text, label).then((outcome) => {
              setSays(outcome);
              if (outcome !== null) return;
              setText('');
              setLabel('');
            });
          }}
        >
          {`Add ${definition.render.label.toLowerCase()}`}
        </Button>
      </div>
    </div>
  );
}
