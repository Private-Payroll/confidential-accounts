/** Beside the DUST balance: turns this wallet's NIGHT into a source of DUST, and keeps the choice to always pay fees. */
import type { Identity } from 'midnight-identity';
import type { ReactNode } from 'react';
import { useContext, useEffect, useRef, useState } from 'react';
import { Button, Checkbox, Label } from 'vaults-ui';

import { alwaysPaysOwnFees, setAlwaysPaysOwnFees } from '../accounts/own-fees.js';
import { dustFromSpecks, exactSpecks } from '../chain/amount.js';
import { NightIntoDustContext } from '../chain/balance-context.js';
import { TURN_NIGHT_INTO_DUST } from '../chain/dust-words.js';
import type { NightTurned } from '../chain/night-into-dust.js';
import { StatusAlert } from '../components/status.js';
import { describeFailure } from '../lib/failure-text.js';
import { useSession } from '../session.js';

type Turning = NightTurned | { readonly name: 'working' } | { readonly name: 'failed'; readonly message: string };

/** What the press came to, in words. */
function TurnedSays({ turning }: { readonly turning: Turning }): ReactNode {
  switch (turning.name) {
    case 'working':
      return (
        <p className="m-0 text-sm text-muted-foreground" role="status">
          Reading this wallet&rsquo;s NIGHT, then sending its registration. This can take a few minutes. Keep this page
          open.
        </p>
      );
    case 'turned':
      return (
        <StatusAlert tone="success" role="status" title="Your NIGHT now makes DUST">
          It cost at most {dustFromSpecks(turning.fee)} DUST ({exactSpecks(turning.fee)}), paid from the DUST that NIGHT
          had already made. Your NIGHT stays in this wallet, and your DUST grows from now on.
        </StatusAlert>
      );
    case 'already':
      return (
        <StatusAlert role="status" title="All your NIGHT already makes DUST">
          Nothing was sent. DUST grows over time; check the balance again later.
        </StatusAlert>
      );
    case 'no-night':
      return (
        <StatusAlert role="status" title="This wallet holds no NIGHT">
          DUST is made by NIGHT. Receive some in this wallet first, at its unshielded address.
        </StatusAlert>
      );
    case 'too-early':
      return turning.at === null ? (
        <StatusAlert tone="warning" title="This is too little NIGHT">
          The NIGHT in this wallet can never make enough DUST to pay for its own registration. Nothing was sent. Add
          more NIGHT, then try again.
        </StatusAlert>
      ) : (
        <StatusAlert tone="warning" title="Too early">
          Your NIGHT has not yet made enough DUST to pay for its own registration. It will have by{' '}
          <strong>{turning.at.toLocaleString()}</strong>. Nothing was sent. Press again then.
        </StatusAlert>
      );
    case 'failed':
      return (
        <StatusAlert tone="danger" title="This did not finish">
          {turning.message}
        </StatusAlert>
      );
  }
}

/** The person's standing choice to pay every network fee from their own DUST, kept in this browser. */
function AlwaysPayMyself(): ReactNode {
  const [chosen, setChosen] = useState(alwaysPaysOwnFees);
  return (
    <div className="flex items-start gap-3">
      <Checkbox
        id="always-pay-own-fees"
        className="mt-0.5"
        checked={chosen}
        onCheckedChange={(next) => {
          setAlwaysPaysOwnFees(next === true);
          setChosen(alwaysPaysOwnFees());
        }}
      />
      <div>
        <Label htmlFor="always-pay-own-fees">Always pay network fees myself</Label>
        <p className="m-0 mt-1 text-xs text-muted-foreground">
          No fee payer is asked. This wallet shows you each fee and pays it from your own DUST once you say yes. Kept in
          this browser only.
        </p>
      </div>
    </div>
  );
}

/** The button and the choice, for one wallet. */
export function DustActions({
  identity,
  account
}: {
  readonly identity: Identity;
  readonly account: number;
}): ReactNode {
  const turnNight = useContext(NightIntoDustContext);
  const { whileWorking } = useSession().idle;
  const [turning, setTurning] = useState<Turning | null>(null);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  const press = (): void => {
    setTurning({ name: 'working' });
    const tell = (next: Turning): void => {
      if (here.current) setTurning(next);
    };
    void whileWorking(turnNight(identity, account, () => here.current)).then(tell, (e: unknown) =>
      tell({ name: 'failed', message: describeFailure(e) })
    );
  };

  return (
    <div className="flex flex-col gap-3" data-dust-actions="">
      <div>
        <Button type="button" variant="outline" disabled={turning?.name === 'working'} onClick={press}>
          {TURN_NIGHT_INTO_DUST}
        </Button>
        <p className="m-0 mt-2 text-xs text-muted-foreground">
          NIGHT makes DUST once it is registered with the network. Registering moves no money: your NIGHT stays yours,
          in this wallet. The network fee is paid from the DUST that NIGHT has already made.
        </p>
      </div>
      {turning !== null && <TurnedSays turning={turning} />}
      <AlwaysPayMyself />
    </div>
  );
}
