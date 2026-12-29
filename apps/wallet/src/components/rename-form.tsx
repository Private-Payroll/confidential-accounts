// The one form that gives a wallet or an account a name.
import type { ReactNode } from 'react';
import { useState } from 'react';
import { Button, Input, Label, useText } from 'vaults-ui';

import { whyIn } from '../lib/storage-words.js';
import { StatusAlert } from './status.js';

/** A name that could not be saved stays typed here, with the reason beside it. */
export function RenameForm({
  id,
  label,
  before,
  placeholder,
  save,
  onDone,
  children
}: {
  readonly id: string;
  readonly label: string;
  readonly before: string;
  readonly placeholder: string;
  readonly save: (name: string) => Promise<void>;
  /** Told when the name is saved, or the person cancels. */
  readonly onDone: () => void;
  readonly children: ReactNode;
}): ReactNode {
  const say = useText();
  const [draft, setDraft] = useState(before);
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <form
      className="flex flex-col gap-2 rounded-md border border-border bg-muted p-3"
      onSubmit={(e) => {
        e.preventDefault();
        save(draft).then(onDone, (cause: unknown) => {
          setFailed(whyIn(say, cause));
        });
      }}
    >
      <Label htmlFor={id} className="mb-2">
        {label}
      </Label>
      <Input
        id={id}
        value={draft}
        maxLength={24}
        placeholder={placeholder}
        onChange={(e) => {
          setDraft(e.target.value);
        }}
      />
      {failed !== null && (
        <StatusAlert tone="danger" title="The name was not saved">
          {failed}
        </StatusAlert>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="default" size="sm">
          Save the name
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={onDone}>
          Cancel
        </Button>
      </div>
      <p className="m-0 text-xs text-muted-foreground">{children}</p>
    </form>
  );
}
