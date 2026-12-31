/** The cover over a wallet that is locking: nothing of it is drawn while its kept copy is looked at. */
import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { useText } from 'vaults-ui';

import { Moon } from '../components/ui.js';

/** A look at the kept copy takes less than this, unless something else holds the records. */
const IS_LONG_AFTER_MS = 4_000;

export function Locking(): ReactNode {
  const say = useText();
  const [isLong, setIsLong] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setIsLong(true), IS_LONG_AFTER_MS);
    return () => {
      clearTimeout(timer);
    };
  }, []);
  return (
    <div className="hero" data-locking role="status">
      <Moon large />
      <h1>{say('locking.title')}</h1>
      <p className="lede">{say('locking.why')}</p>
      {isLong && <p>{say('locking.held-up')}</p>}
    </div>
  );
}
