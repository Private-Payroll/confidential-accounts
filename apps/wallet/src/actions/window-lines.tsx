/** How the window says an action's words: one of them, a list of them, and the heading over them. */
import type { HTMLAttributes, ReactNode } from 'react';

import type { Words } from './definition.js';

/** An action's own words, in the window's language. */
export const say = (t: (key: string, values?: Record<string, unknown>) => string, words: Words): string =>
  t(words.key, { ...(words.values ?? {}) });

/** The lines a person reads before they agree, each with a bullet so no two run together. */
export function WindowLines({
  children,
  ...marks
}: { readonly children: ReactNode } & Omit<HTMLAttributes<HTMLUListElement>, 'className'>): ReactNode {
  return (
    <ul className="m-0 flex list-disc flex-col gap-1.5 ps-5 text-sm wrap-anywhere" {...marks}>
      {children}
    </ul>
  );
}

/** A headline naming the site that asks: its address breaks after a dot, and never runs past the window's edge. */
export function HeadlineWithItsSite({
  children,
  site
}: {
  readonly children: string;
  readonly site: string;
}): ReactNode {
  const at = children.indexOf(site);
  if (site === '' || at === -1) return children;
  const parts = site.split('.');
  return (
    <>
      {children.slice(0, at)}
      <span className="inline-block max-w-full wrap-anywhere">
        {parts.map((part, i) => (
          <span key={i}>
            {part}
            {i < parts.length - 1 && (
              <>
                .<wbr />
              </>
            )}
          </span>
        ))}
      </span>
      {children.slice(at + site.length)}
    </>
  );
}
