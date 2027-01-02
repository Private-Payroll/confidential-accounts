/** The end of bringing a wallet back: that it is here, the money found in it, and what did not come with it. */
import { walletIdOf } from 'midnight-identity/store';
import type { ReactNode } from 'react';
import { useContext } from 'react';
import { Button, Card, CardContent, useText } from 'vaults-ui';

import { useDrawn } from '../accounts/drawn.js';
import { displayNameOf, WALLET_ACCOUNTS } from '../accounts/subwallets.js';
import { namesIn } from '../accounts/wallet-names.js';
import { BalanceEnginesContext } from '../chain/balance-context.js';
import type { RegistryFinder } from '../chain/private-registry-on-chain.js';
import { RowItem, RowItems } from '../components/rows.js';
import { StatusAlert, StatusBadge } from '../components/status.js';
import { INDEXER_HOST } from '../config.js';
import { useFocusHere } from '../lib/focus-here.js';
import { hrefOf } from '../routes.js';
import { useSession } from '../session.js';
import type { CameBack } from '../session/recovering.js';
import type { OpenedWallet, WalletBalanceRow } from '../shell/money-walk.js';
import { holdsMoney, lookFor } from '../shell/money-walk.js';
import { MoneyWords, rowFor, useLooked } from '../shell/wallet-balances.js';
import { CameWithTheWallet } from './came-with-it.js';
import { CompaniesFoundAgain } from './companies-found-again.js';
import { Unlock } from './unlock.js';

export function CameBackHere({
  cameBack,
  find
}: {
  readonly cameBack: CameBack;
  readonly find: RegistryFinder;
}): ReactNode {
  const say = useText();
  const { phase, doneComingBack } = useSession();
  // The wallet was locked meanwhile. This goes on after the next unlock.
  if (phase.name !== 'unlocked') return <Unlock />;
  // Money and companies are read with the open wallet's keys, so this is drawn only when the wallet that came back is
  // the one that is open.
  if (walletIdOf(phase.secret) !== cameBack.walletId) return null;
  return (
    <div className="flex flex-col gap-5" data-came-back={cameBack.how}>
      <ItIsBack how={cameBack.how} />
      {cameBack.cameWithIt !== undefined && (
        <CameWithTheWallet walletId={cameBack.walletId} came={cameBack.cameWithIt} wasHere={cameBack.wasHere} />
      )}
      <MoneyFound walletId={cameBack.walletId} open={phase} />
      <CompaniesFoundAgain identity={phase.identity} find={find} />
      {!cameBack.wasHere && cameBack.how !== 'device' && (
        <section className="flex flex-col gap-1">
          <h2 className="m-0">{say('came-back.not')}</h2>
          <p className="m-0 text-muted-foreground">
            {say(cameBack.how === 'pieces' ? 'came-back.not-with-pieces' : 'came-back.not-what')}
          </p>
          <p className="m-0 text-muted-foreground">{say('came-back.saved')}</p>
          <p className="m-0 text-muted-foreground">{say('came-back.on-their-way')}</p>
          <p className="m-0 mt-2">
            <Button asChild variant="outline">
              <a href={hrefOf('saved-records')}>{say('records.open')}</a>
            </Button>
          </p>
        </section>
      )}
      {cameBack.how !== 'device' && (
        <StatusAlert tone="warning" role={null} title={say('came-back.sent-lately')}>
          {say('came-back.sent-lately-how')}
        </StatusAlert>
      )}
      <StatusAlert role={null} title={say('came-back.company')}>
        {say('words.close-this')}
      </StatusAlert>
      <div>
        <Button asChild>
          <a href={hrefOf('home')} onClick={doneComingBack}>
            {say('came-back.go')}
          </a>
        </Button>
      </div>
    </div>
  );
}

function ItIsBack({ how }: Pick<CameBack, 'how'>): ReactNode {
  const say = useText();
  const here = useFocusHere<HTMLDivElement>();
  return (
    <div className="outline-none" {...here}>
      {how === 'device' ? (
        <StatusAlert tone="success" role="status" title={say('came-with.here')}>
          {say('came-with.here-how')}
        </StatusAlert>
      ) : (
        <StatusAlert tone="success" role="status" title={say('came-back.title')} />
      )}
    </div>
  );
}

/** Whether an account was checked but not read to its end, so that any figure for it may be incomplete. */
const isUnread = (row: WalletBalanceRow): boolean => row.kind === 'failed' || (row.kind === 'known' && !row.isWhole);

/** Each account that holds money as it is found, each that was not read, and how many are left. */
function MoneyFound({ walletId, open }: { readonly walletId: string; readonly open: OpenedWallet }): ReactNode {
  const say = useText();
  const engines = useContext(BalanceEnginesContext);
  const names = namesIn(useDrawn(walletId, 'names')).accounts;
  const { rows, left } = useLooked(walletId);
  const all = WALLET_ACCOUNTS.length;
  const looked = WALLET_ACCOUNTS.filter((account) => !left.includes(account));
  const unread = looked.filter((account) => isUnread(rowFor(rows, account)));
  const holding = looked.filter((account) => holdsMoney(rowFor(rows, account)));
  return (
    <section className="flex flex-col gap-3">
      <h2 className="m-0">{say('came-back.what')}</h2>
      <Card>
        <CardContent>
          <RowItems>
            {holding.map((account) => {
              const row = rowFor(rows, account);
              return (
                <div key={account} data-came-back-account={account}>
                  <RowItem
                    title={displayNameOf(account, names)}
                    subtitle={row.kind === 'known' ? <MoneyWords row={row} /> : undefined}
                  />
                </div>
              );
            })}
            {unread.map((account) => (
              <RowItem
                key={`unread-${account}`}
                title={say('came-back.unread', { account: displayNameOf(account, names) })}
                subtitle={say('came-back.unread-why')}
                trailing={
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => lookFor(walletId, open, engines, [account])}
                  >
                    {say('came-back.again')}
                  </Button>
                }
              />
            ))}
            {left.length > 0 && (
              <RowItem
                title={say('came-back.looking')}
                subtitle={say('came-back.so-far', { done: looked.length, all })}
                trailing={<StatusBadge>{say('came-back.looking-now')}</StatusBadge>}
              />
            )}
          </RowItems>
          <p className="m-0 mt-3 text-sm text-muted-foreground" data-who-learns>
            {say('came-back.who-learns', { host: INDEXER_HOST })}
          </p>
          {left.length === 0 && unread.length === 0 && (
            <p className="m-0 mt-3 text-sm text-muted-foreground" role="status">
              {say(holding.length === 0 ? 'came-back.none' : 'came-back.all', { all })}
            </p>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
