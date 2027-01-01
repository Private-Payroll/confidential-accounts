/** A page that loads when it is first opened. One that does not load says so in its place, and the wallet stays as it is. */
import type { ComponentType, ReactNode } from 'react';
import { createElement, useEffect, useState } from 'react';
import { Button, useText } from 'vaults-ui';

import { hrefOf } from '../routes.js';
import { useSession } from '../session.js';
import { StatusAlert } from './status.js';

/**
 * A page drawn once `load` has brought it. Each try asks for the file again, though some browsers keep a refusal until the
 * page is reloaded. A load that fails is never thrown while drawing: that would take the open wallet off the page.
 */
export function onDemand<P extends object>(load: () => Promise<ComponentType<P>>): (props: P) => ReactNode {
  let loaded: ComponentType<P> | null = null;
  return function OnDemand(props) {
    const [page, setPage] = useState<{ readonly it: ComponentType<P> | null }>({ it: loaded });
    const [asking, setAsking] = useState({ isFirst: true, isOver: false });
    useEffect(() => {
      if (page.it !== null || asking.isOver) return undefined;
      let stale = false;
      load().then(
        (it) => {
          loaded = it;
          if (!stale) setPage({ it });
        },
        (cause: unknown) => {
          console.warn('A page of the wallet could not be loaded.', cause);
          if (!stale) setAsking({ isFirst: false, isOver: true });
        }
      );
      return () => {
        stale = true;
      };
    }, [page, asking]);
    if (page.it !== null) return createElement(page.it, props);
    if (asking.isFirst) return null;
    return <NotLoaded isAsking={!asking.isOver} again={() => setAsking({ isFirst: false, isOver: false })} />;
  };
}

function NotLoaded({ isAsking, again }: { readonly isAsking: boolean; readonly again: () => void }): ReactNode {
  const say = useText();
  const { phase } = useSession();
  return (
    <div className="flex flex-col gap-5" data-page-not-loaded>
      <StatusAlert tone="warning" role="alert" title={say('page.not-loaded')}>
        <p className="m-0">{say('page.nothing-else')}</p>
        <p className="m-0 mt-1">{say('page.reload-helps')}</p>
        {phase.name === 'unlocked' && <p className="m-0 mt-1">{say('page.reload-locks')}</p>}
      </StatusAlert>
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={isAsking} onClick={again}>
          {say('store.try-again')}
        </Button>
        <Button asChild variant="ghost">
          <a href={hrefOf('home')}>{say('pair.back')}</a>
        </Button>
      </div>
    </div>
  );
}
