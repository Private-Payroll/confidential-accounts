/** What the window draws for an action that has its own words. It comes with those words, and not with the first download. */
import type { ReactNode } from 'react';
import { useEffect, useRef } from 'react';
import { Button, useText } from 'vaults-ui';

import type { Said, Words } from './definition.js';
import { HeadlineWithItsSite, say } from './window-lines.js';

/** The headline before it is approved, with who asks under it. */
export function OwnHeadline({ title, site }: { readonly title: Words; readonly site: string }): ReactNode {
  const t = useText();
  return (
    <>
      <h1 data-ask-window="act" data-headline>
        {say(t, title)}
      </h1>
      <p className="m-0 text-sm text-muted-foreground" data-asked-by>
        <HeadlineWithItsSite site={site}>{t('act.asked-by', { origin: site })}</HeadlineWithItsSite>
      </p>
    </>
  );
}

/** A title and its lines, in an action's own words. With `onClose` they are all there is, and the page is told as they are closed. */
export function OwnWordsShown({
  said,
  onClose,
  children
}: {
  readonly said: Said;
  readonly onClose?: (() => void) | undefined;
  readonly children?: ReactNode;
}): ReactNode {
  const t = useText();
  const heading = useRef<HTMLHeadingElement | null>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  return (
    <>
      <h1 ref={heading} tabIndex={-1} className="mb-0" data-act-own-title={said.title.key}>
        {say(t, said.title)}
      </h1>
      {said.lines.map((line) => (
        <p key={line.key} className="m-0" data-act-own-line={line.key}>
          {say(t, line)}
        </p>
      ))}
      {children}
      {onClose !== undefined && (
        <div className="flex flex-wrap gap-2" data-ask-actions>
          <Button size="lg" type="button" variant="outline" onClick={onClose} data-act-refused-at-once>
            {t('act.refused-close')}
          </Button>
        </div>
      )}
    </>
  );
}
