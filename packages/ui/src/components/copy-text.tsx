import { type ReactNode, useEffect, useRef, useState } from 'react';

import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from './input-group.js';

/** How long the button says it copied before it goes back to its first words. */
const COPIED_FOR_MS = 1600;

export interface CopyTextProps {
  /** What is shown, read-only, and what a press puts on the clipboard. */
  readonly text: string;
  /** The button's words, and the field's name for a screen reader. The kit holds no wording: the screen passes it in its language. */
  readonly label: string;
  /** The button's words for COPIED_FOR_MS after the text was copied. */
  readonly copied: string;
  /** What is said under the field when the browser would not copy (no permission, or a page that is not secure), until the next press or a change of `text`. */
  readonly refused: string;
  /** Told each time the text was copied by the button. */
  readonly onCopied?: () => void;
}

/** A line of text with a button that copies it. The button goes back to `label` after a moment, or as soon as `text` changes;
 * when the browser would not copy, `refused` is said under the field. */
export function CopyText({ text, label, copied, refused, onCopied }: CopyTextProps): ReactNode {
  /* Which text the last press copied, or could not: said of that text and of no other. */
  const [done, setDone] = useState<string | null>(null);
  const [wouldNot, setWouldNot] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stop = (): void => {
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
  };
  useEffect(() => stop, []);
  const press = (): void => {
    setWouldNot(null);
    const written = (): Promise<void> => {
      try {
        return navigator.clipboard.writeText(text);
      } catch (e) {
        return Promise.reject(e);
      }
    };
    void written().then(
      () => {
        stop();
        setDone(text);
        onCopied?.();
        timer.current = setTimeout(() => {
          timer.current = null;
          setDone(null);
        }, COPIED_FOR_MS);
      },
      () => {
        stop();
        setDone(null);
        setWouldNot(text);
      }
    );
  };
  return (
    <div className="flex flex-col gap-2">
      <InputGroup>
        <InputGroupInput readOnly value={text} aria-label={label} dir="ltr" />
        <InputGroupAddon align="inline-end">
          <InputGroupButton type="button" variant="outline" size="sm" onClick={press}>
            {done === text ? copied : label}
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
      {wouldNot === text ? (
        <p className="text-sm text-destructive" role="alert" data-copy-refused>
          {refused}
        </p>
      ) : null}
    </div>
  );
}
