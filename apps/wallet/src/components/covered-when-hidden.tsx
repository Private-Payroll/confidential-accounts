/** What nobody may see on a page that is not in front: a sleeping laptop, or a phone's list of open apps. */
import type { ReactNode } from 'react';
import { useSyncExternalStore } from 'react';

const watchTheTab = (changed: () => void): (() => void) => {
  document.addEventListener('visibilitychange', changed);
  return () => {
    document.removeEventListener('visibilitychange', changed);
  };
};

/** Covers its children on the screen alone while the tab is hidden: a print begun before still has them. */
export function CoveredWhenHidden({ children }: { readonly children: ReactNode }): ReactNode {
  const hidden = useSyncExternalStore(watchTheTab, () => document.visibilityState === 'hidden');
  return (
    <div data-covered={hidden ? '' : undefined} className={hidden ? '[@media_screen]:invisible' : undefined}>
      {children}
    </div>
  );
}
