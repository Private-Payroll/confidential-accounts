import type { Identity, Secret } from 'midnight-identity';
import type { CSSProperties, ReactNode } from 'react';
import { useContext, useEffect, useRef, useState } from 'react';
import { Button, Card, CardContent, CardDescription, CardHeader, Input, Label, Separator, Skeleton } from 'vaults-ui';

import type { OwnedAddress } from '../accounts/owned-address.js';
import { defaultNameOf, hueOf, MAIN_ACCOUNT } from '../accounts/subwallets.js';
import { dustFromSpecks, exactSpecks, exactStars, nightFromStars } from '../chain/amount.js';
import type { BalanceState, StopBalance } from '../chain/balance.js';
import { BalanceEnginesContext } from '../chain/balance-context.js';
import { otherTokenLines, shortColour, smallestUnits } from '../chain/shielded-tokens.js';
import { StatusBadge } from '../components/status.js';
import { INDEXER_HOST } from '../config.js';
import { GLYPH, Glyph } from '../glyphs.js';
import { Mark } from '../shell/mark.js';
import { WalletSwitcher } from '../shell/switcher.js';
import { DustActions } from './home-dust.js';
import { FAUCET_NAME } from './network-words.js';

const asClock = (ms: number): string =>
  new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** The three balances, in the order they are shown. Unshielded first: it is the kind an ordinary transfer pays. */
const TOKEN_LINES: readonly {
  readonly kind: 'unshielded' | 'shielded' | 'dust';
  readonly title: string;
  readonly hero: boolean;
}[] = [
  {
    kind: 'unshielded',
    title:
      FAUCET_NAME === null
        ? 'Unshielded NIGHT — ordinary transfers'
        : 'Unshielded NIGHT — ordinary transfers, the faucet',
    hero: true
  },
  { kind: 'shielded', title: 'Shielded — private payments', hero: false },
  { kind: 'dust', title: 'DUST — pays transaction fees', hero: false }
];

/** The open wallet: its name, its balances, and what changes either. `Home` keys it by account, so a switch starts it afresh. */
export function HeroCard({
  identity,
  secret,
  owned,
  names,
  onRename,
  onEstablished
}: {
  readonly identity: Identity;
  readonly secret: Secret;
  readonly owned: OwnedAddress;
  readonly names: Readonly<Record<string, string>>;
  readonly onRename: (name: string) => void;
  readonly onEstablished?: () => void;
}): ReactNode {
  const { account } = owned;
  const personal = names[String(account)] !== undefined && names[String(account)] !== '';
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState('');

  const engines = useContext(BalanceEnginesContext);
  const [shielded, setShielded] = useState<BalanceState | null>(null);
  const [unshielded, setUnshielded] = useState<BalanceState | null>(null);
  const [dust, setDust] = useState<BalanceState | null>(null);
  const stopShielded = useRef<StopBalance | null>(null);
  const stopUnshielded = useRef<StopBalance | null>(null);
  const stopDust = useRef<StopBalance | null>(null);
  /* Stops the reading when another wallet opens, so at most one is ever read live. */
  useEffect(
    () => () => {
      stopShielded.current?.();
      stopUnshielded.current?.();
      stopDust.current?.();
    },
    []
  );

  /* Every balance is read by the one press: money can arrive as either kind of NIGHT, and DUST pays the fees. */
  const check = (): void => {
    stopShielded.current?.();
    stopUnshielded.current?.();
    stopDust.current?.();
    stopShielded.current = engines.shielded(identity, account, (next) => {
      setShielded(next);
      if (next.name === 'synced') onEstablished?.();
    });
    stopUnshielded.current = engines.unshielded(identity, account, setUnshielded);
    stopDust.current = engines.dust(identity, account, setDust);
  };

  const stateOf = (kind: 'unshielded' | 'shielded' | 'dust'): BalanceState | null =>
    kind === 'dust' ? dust : kind === 'shielded' ? shielded : unshielded;

  const hue: CSSProperties & Record<'--wallet-hue', string> = { '--wallet-hue': String(hueOf(account)) };
  const asked = shielded !== null || unshielded !== null || dust !== null;
  const anyFailed = shielded?.name === 'failed' || unshielded?.name === 'failed' || dust?.name === 'failed';
  const anySynced = shielded?.name === 'synced' || unshielded?.name === 'synced' || dust?.name === 'synced';

  return (
    <Card
      data-hero=""
      data-account={account}
      style={hue}
      className="border-l-4 border-l-[hsl(var(--wallet-hue)_65%_62%)]"
    >
      <HeroHeader
        identity={identity}
        secret={secret}
        owned={owned}
        names={names}
        personal={personal}
        renaming={renaming}
        setDraft={setDraft}
        setRenaming={setRenaming}
      />

      <CardContent className="flex flex-col gap-4">
        <HeroRenameForm
          owned={owned}
          renaming={renaming}
          draft={draft}
          setDraft={setDraft}
          setRenaming={setRenaming}
          onRename={onRename}
        />

        <HeroBalances
          asked={asked}
          check={check}
          stateOf={stateOf}
          owned={owned}
          anySynced={anySynced}
          anyFailed={anyFailed}
        />
        <Separator decorative />
        <DustActions identity={identity} account={account} />
      </CardContent>
    </Card>
  );
}

function HeroHeader({
  identity,
  secret,
  owned,
  names,
  personal,
  renaming,
  setDraft,
  setRenaming
}: {
  readonly identity: Identity;
  readonly secret: Secret;
  readonly owned: OwnedAddress;
  readonly names: Readonly<Record<string, string>>;
  readonly personal: boolean;
  readonly renaming: boolean;
  readonly setDraft: (draft: string) => void;
  readonly setRenaming: (update: (now: boolean) => boolean) => void;
}): ReactNode {
  const { account, name } = owned;
  return (
    <>
      <CardHeader>
        {/* A number never appears without the wallet it belongs to. */}
        <div className="wallet-owner flex flex-wrap items-center gap-2">
          <Mark address={owned.address.bech32} account={account} size={28} />
          <StatusBadge tone="accent" data-wallet-name="">
            <strong className="font-semibold">{name}</strong>
          </StatusBadge>
          {owned.owner !== name && <span className="text-xs text-muted-foreground">{owned.slot}</span>}
          <span className="flex-1" />
          <WalletSwitcher identity={identity} secret={secret}>
            <Button type="button" variant="outline" size="sm">
              <Glyph icon={GLYPH.switcher} className="size-4" />
              Switch wallet
            </Button>
          </WalletSwitcher>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={personal ? 'Rename this wallet' : 'Name this wallet'}
            title={personal ? 'Rename this wallet' : 'Name this wallet'}
            aria-expanded={renaming}
            onClick={() => {
              setDraft(names[String(account)] ?? '');
              setRenaming((now) => !now);
            }}
          >
            <Glyph icon={GLYPH.rename} className="size-4" />
          </Button>
        </div>
        <CardDescription>
          {account === MAIN_ACCOUNT
            ? 'The main wallet — what any Midnight wallet opens from these words.'
            : 'Its own address and its own money, under the same passkey and the same ' + 'recovery pieces.'}
        </CardDescription>
      </CardHeader>
    </>
  );
}

/** The form that names or renames the wallet, shown only while it is open. */
function HeroRenameForm({
  owned,
  renaming,
  draft,
  setDraft,
  setRenaming,
  onRename
}: {
  readonly owned: OwnedAddress;
  readonly renaming: boolean;
  readonly draft: string;
  readonly setDraft: (draft: string) => void;
  readonly setRenaming: (open: boolean) => void;
  readonly onRename: (name: string) => void;
}): ReactNode {
  const { account } = owned;
  return (
    <>
      {renaming && (
        <form
          className="flex flex-col gap-2 rounded-md border border-border bg-muted p-3"
          onSubmit={(e) => {
            e.preventDefault();
            onRename(draft);
            setRenaming(false);
          }}
        >
          <Label htmlFor="wallet-name" className="mb-2">
            {account === MAIN_ACCOUNT ? 'A name for the main wallet' : `A name for ${owned.slot}`}
          </Label>
          <Input
            id="wallet-name"
            value={draft}
            maxLength={24}
            placeholder={defaultNameOf(account)}
            onChange={(e) => setDraft(e.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="default" size="sm">
              Save the name
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => setRenaming(false)}>
              Cancel
            </Button>
          </div>
          <p className="m-0 text-xs text-muted-foreground">
            Naming a wallet is what makes it yours to find again. Names live in this browser only — after a recovery
            every wallet comes back and the names are the part you re-type. Leave it empty to go back to the
            slot&rsquo;s own name.
          </p>
        </form>
      )}
    </>
  );
}

/** What the card says about the three balances: not asked yet, or one line each. */
function HeroBalances({
  asked,
  check,
  stateOf,
  owned,
  anySynced,
  anyFailed
}: {
  readonly asked: boolean;
  readonly check: () => void;
  readonly stateOf: (kind: 'unshielded' | 'shielded' | 'dust') => BalanceState | null;
  readonly owned: OwnedAddress;
  readonly anySynced: boolean;
  readonly anyFailed: boolean;
}): ReactNode {
  return (
    <>
      {!asked ? (
        <div>
          <p className="m-0 text-sm text-muted-foreground">
            Not asked yet. Checking reads all three balances — unshielded NIGHT, shielded, and DUST, which pays fees —
            and asks the indexer at {INDEXER_HOST}, which learns this wallet&rsquo;s addresses. Nothing is sent until
            you press.
          </p>
          <Button type="button" variant="default" className="mt-3" onClick={check}>
            Check the balance
          </Button>
        </div>
      ) : (
        <>
          {TOKEN_LINES.map((line, at) => (
            <div key={line.kind}>
              {at > 0 && <Separator decorative className="mb-4" />}
              <BalanceLine
                kind={line.kind}
                title={line.title}
                hero={line.hero}
                state={stateOf(line.kind)}
                owner={owned.owner}
              />
            </div>
          ))}
          {anySynced && (
            <p className="m-0 text-xs text-muted-foreground">
              1 NIGHT = 1,000,000 STARs and 1 DUST = 10^15 SPECKs — the Foundation&rsquo;s own figures.
            </p>
          )}
          {anyFailed && (
            <Button type="button" variant="outline" onClick={check}>
              Try again
            </Button>
          )}
        </>
      )}
    </>
  );
}

/** One balance. Only `synced` shows a number: a wait or a failure is never told as a zero. */
function BalanceLine({
  kind,
  title,
  hero,
  state,
  owner
}: {
  readonly kind: 'unshielded' | 'shielded' | 'dust';
  readonly title: string;
  readonly hero: boolean;
  readonly state: BalanceState | null;
  readonly owner: string;
}): ReactNode {
  const arriving = state?.name === 'connecting' || state?.name === 'syncing';
  return (
    <div data-kind={kind} aria-busy={arriving ? 'true' : undefined}>
      <h3 className="m-0 text-sm font-medium text-muted-foreground">{title}</h3>

      {state === null && (
        <p className="m-0 mt-1 text-sm text-muted-foreground" role="status">
          Not asked yet.
        </p>
      )}

      {arriving && <Skeleton className={hero ? 'mt-2 h-11 w-56' : 'mt-2 h-6 w-32'} />}

      {state?.name === 'connecting' &&
        (state.quietMs === undefined ? (
          <p className="m-0 mt-2 text-sm text-muted-foreground" role="status">
            Asking {INDEXER_HOST}… nothing is known yet — this is a wait, not a zero.
          </p>
        ) : (
          <p className="m-0 mt-2 text-sm text-warn-text" role="status">
            Nothing has answered in {Math.round(state.quietMs / 1000)} seconds. Still trying — still a wait, not a zero
            — and the wallet will stop waiting on its own if the silence keeps.
          </p>
        ))}

      {state?.name === 'syncing' && (
        <p className="m-0 mt-2 text-sm text-muted-foreground" role="status">
          Reading {owner}&rsquo;s coins — {state.applied.toLocaleString()}{' '}
          {kind === 'unshielded' ? 'transactions' : 'events'} applied; the newest the indexer has reported is{' '}
          {state.highest === 0n ? 'not known yet' : state.highest.toLocaleString()}. No number until the wallet has seen
          them all.
        </p>
      )}

      {state?.name === 'synced' && <SyncedFigure kind={kind} title={title} hero={hero} state={state} owner={owner} />}

      {state?.name === 'failed' && (
        <>
          <div className="error mt-2" role="alert">
            The indexer could not be reached: {state.message}
          </div>
          <p className="m-0 mt-1 text-sm text-warn-text">
            This says nothing about the money — it is <strong>not a zero</strong>. The coins are on the chain; only the
            reading failed.
          </p>
        </>
      )}
    </div>
  );
}

/** The balance once the wallet has seen every event: the figure, the exact amount, and what the line says about its kind. */
function SyncedFigure({
  kind,
  title,
  hero,
  state,
  owner
}: {
  readonly kind: 'unshielded' | 'shielded' | 'dust';
  readonly title: string;
  readonly hero: boolean;
  readonly state: Extract<BalanceState, { name: 'synced' }>;
  readonly owner: string;
}): ReactNode {
  const big = kind === 'dust' ? dustFromSpecks : nightFromStars;
  const exact = kind === 'dust' ? exactSpecks : exactStars;
  const unit = kind === 'dust' ? 'tDUST' : 'tNIGHT';
  return (
    <>
      <div
        className={
          hero
            ? 'balance-big mt-1 font-sans text-3xl tracking-tight font-semibold text-foreground'
            : 'balance-big mt-1 font-sans text-xl font-semibold text-foreground'
        }
        aria-label={`${title} balance of ${owner}`}
      >
        {big(state.night)} <span className="balance-unit text-muted-foreground">{unit}</span>
      </div>
      <p className="m-0 mt-1 text-xs text-muted-foreground">
        Exactly {exact(state.night)}, as of {asClock(state.asOf)}.
      </p>
      {kind !== 'dust' &&
        state.others !== undefined &&
        otherTokenLines(state.others).map(([colour, amount]) => (
          /* No name or scale is known for these, so each is told in its smallest unit and named by its colour. */
          <p key={colour} className="m-0 mt-1 text-sm text-foreground" data-token={colour}>
            {smallestUnits(amount)} of token{' '}
            <span className="font-mono" title={colour}>
              {shortColour(colour)}
            </span>
            <span className="block break-all font-mono text-xs text-muted-foreground">{colour}</span>
          </p>
        ))}
      {kind === 'shielded' && state.others === undefined && (
        /* The figure was saved before other tokens were recorded, so it says so instead of showing none. */
        <p className="m-0 mt-1 text-xs text-muted-foreground" data-others="not-recorded">
          Other private tokens are not recorded in this saved figure. A completed check of this wallet&rsquo;s balance
          reads them.
        </p>
      )}
      {kind === 'shielded' && (
        /* A mint writes its amount in public though its coin is private, so this line says so. */
        <p className="m-0 mt-1 text-xs text-muted-foreground">
          Money sent to you privately appears here: NIGHT above, and any other token on its own line, in that
          token&rsquo;s smallest unit. Private value on this ledger is minted by a contract, and the amount of a mint is
          public on the chain even though the coin it makes is private. A zero here is what the last completed check
          found, not a wallet that has stopped looking.
        </p>
      )}
      {kind === 'dust' && state.night === 0n && (
        <p className="m-0 mt-1 text-xs text-muted-foreground">
          A real zero, not an unknown: DUST is not paid in. It grows over time from NIGHT that has been{' '}
          <strong>registered</strong> for it. If this wallet has registered none yet, turn your NIGHT into DUST below.
          Without DUST no fee can be paid from this wallet.
        </p>
      )}
    </>
  );
}
