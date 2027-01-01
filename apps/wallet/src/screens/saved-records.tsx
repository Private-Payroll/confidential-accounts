/** A file of this wallet's records, opened: what came from it, what was here already, and what may still be missing. */
import type { Secret } from 'midnight-identity';
import { BundleRefused, planIn, takeIn, type Taken, walletIdOf, WalletKinds } from 'midnight-identity/store';
import type { ReactNode } from 'react';
import { useRef, useState } from 'react';
import { Button, Card, CardContent, useText } from 'vaults-ui';
import { LINES_OF_WHAT_CAME } from 'vaults-web-shared/kinds-in-the-wallets-store.js';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { useConversionsThatCame } from '../accounts/conversions-that-came.js';
import { namesWords, walletNameOf } from '../accounts/wallet-names.js';
import { ConversionsMissed } from '../components/conversions-missed.js';
import { planWords } from '../components/piece-map.js';
import { RowItem, RowItems } from '../components/rows.js';
import { ErrorNote } from '../components/ui.js';
import { day } from '../lib/day.js';
import { useFocusHere } from '../lib/focus-here.js';
import { whyIn } from '../lib/storage-words.js';
import { hrefOf } from '../routes.js';
import { useSession } from '../session.js';

type Say = ReturnType<typeof useText>;
type TakenIn = Awaited<ReturnType<typeof takeIn>>;

/** Why a file was not taken, in words for the person. */
function whyRefused(say: Say, cause: unknown): string {
  if (!(cause instanceof BundleRefused)) return whyIn(say, cause);
  const name = cause.walletId === null ? null : walletNameOf(cause.walletId);
  return name === null ? say(`saved.${cause.code}`) : say('saved.another-named', { name });
}

export function SavedRecords({ secret }: { readonly secret: Secret }): ReactNode {
  const say = useText();
  const picker = useRef<HTMLInputElement>(null);
  const [came, setCame] = useState<TakenIn | null>(null);
  const [why, setWhy] = useState<string | null>(null);
  const open = async (file: File): Promise<void> => {
    setWhy(null);
    try {
      setCame(await takeIn(walletStore(), secret, new Uint8Array(await file.arrayBuffer())));
    } catch (cause) {
      setWhy(whyRefused(say, cause));
    }
  };
  if (came !== null) return <WhatCame walletId={walletIdOf(secret)} came={came} />;
  return (
    <div className="flex flex-col gap-5">
      <h1 className="m-0">{say('saved.title')}</h1>
      <p className="m-0 text-muted-foreground">{say('saved.what')}</p>
      <input
        ref={picker}
        type="file"
        accept=".midnight"
        className="hidden"
        onChange={({ target }) => {
          const file = target.files?.[0];
          if (file !== undefined) void open(file);
          target.value = ''; // so that the same file can be chosen again
        }}
      />
      <ErrorNote message={why} />
      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={() => picker.current?.click()}>
          {say('saved.choose')}
        </Button>
        <Button type="button" variant="ghost" onClick={() => window.history.back()}>
          {say('saved.back')}
        </Button>
      </div>
    </div>
  );
}

function WhatCame({
  walletId,
  came: { at, taken, leftOut }
}: {
  readonly walletId: string;
  readonly came: TakenIn;
}): ReactNode {
  const say = useText();
  const { doneComingBack } = useSession();
  const here = useFocusHere<HTMLHeadingElement>();
  const one = ({ name }: { readonly name: string }): Taken | undefined => taken.find(({ kind }) => kind === name);
  const [names, details, pieces] = [WalletKinds.names, WalletKinds.profile, WalletKinds.pieces].map((kind) =>
    one(kind)
  );
  const conversions = taken.filter(({ kind }) => kind === WalletKinds.conversions.name);
  const { missed } = useConversionsThatCame(
    walletId,
    conversions.map(({ value }) => value)
  );
  const plan = pieces === undefined ? null : planIn(pieces.value);
  const others = taken.some(({ kind }) => kind !== WalletKinds.pieces.name);
  return (
    <div className="flex flex-col gap-5">
      <h1 className="m-0 outline-none" {...here}>
        {say(taken.length === 0 ? 'saved.nothing' : 'saved.here')}
      </h1>
      <p className="m-0 text-muted-foreground">{say('saved.from', { day: day(at) })}</p>
      {others && (
        <Card>
          <CardContent>
            <RowItems>
              {names !== undefined && (
                <RowItem
                  title={say('saved.names')}
                  subtitle={names.met === 'new' ? namesWords(say, names.value) : say(`saved.names-${names.met}`)}
                />
              )}
              {details !== undefined && (
                <RowItem title={say('saved.details')} subtitle={say(`saved.details-${details.met}`)} />
              )}
              {conversions.length > missed && <Added title={say('saved.conversions')} rows={conversions} />}
              {[...LINES_OF_WHAT_CAME].map(([line, kinds]) => (
                <Added
                  key={line}
                  title={say(`saved.${line}`)}
                  rows={taken.filter(({ kind }) => kinds.includes(kind))}
                />
              ))}
            </RowItems>
          </CardContent>
        </Card>
      )}
      <ConversionsMissed count={missed} />
      {plan !== null && (
        <Card>
          <CardContent>
            <h2 className="m-0">{say('saved.pieces', { day: day(at) })}</h2>
            <p className="m-0 mt-2 text-muted-foreground">
              {plan.pieces.map(({ label }) => label).join(', ')}. {planWords(say, plan)}
            </p>
          </CardContent>
        </Card>
      )}
      <p className="m-0 text-muted-foreground">
        {leftOut > 0 && `${say('saved.left-out', { count: leftOut })} `}
        {say('saved.may-miss')}
      </p>
      <div>
        <Button asChild>
          <a href={hrefOf('home')} onClick={doneComingBack}>
            {say('words.to-wallet')}
          </a>
        </Button>
      </div>
    </div>
  );
}

/** Records of one kind, of which there may be many: how many were not here, and how many are here and are not the same. */
function Added({ title, rows }: { readonly title: string; readonly rows: readonly Taken[] }): ReactNode {
  const say = useText();
  const differ = rows.filter(({ met }) => met === 'differs').length;
  const count = rows.filter(({ met }) => met === 'new' || met === 'joined').length;
  if (rows.length === 0) return null;
  const says = [
    ...(count > 0 ? [say('saved.added', { count })] : []),
    ...(differ > 0 ? [say('saved.differ', { count: differ })] : []),
    ...(count + differ === 0 ? [say('saved.all-here')] : [])
  ];
  return <RowItem title={title} subtitle={says.join('. ')} />;
}
