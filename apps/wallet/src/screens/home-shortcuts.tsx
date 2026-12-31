import { shortPayee } from 'midnight-identity';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from 'vaults-ui';

import type { OwnedAddress } from '../accounts/owned-address.js';
import { splitShortAddress } from '../accounts/short-address.js';
import { shortUnshielded } from '../chain/public-address.js';
import { BeforeReceiving, StillNoWayBack, useReceiveFirst } from '../components/before-receiving.js';
import { QrPanel } from '../components/qr.js';
import { ShortcutTile, ShortcutTiles } from '../components/rows.js';
import { CopyButton } from '../components/ui.js';
import { GLYPH } from '../glyphs.js';
import { hrefOf } from '../routes.js';
import { Mark } from '../shell/mark.js';
import { FAUCET_NAME } from './network-words.js';

/** The home screen's shortcuts. Send is a link and never a popup, so that one screen alone approves a payment. */
export function QuickActions({
  owned,
  walletId
}: {
  readonly owned: OwnedAddress;
  readonly walletId: string;
}): ReactNode {
  return (
    <ShortcutTiles aria-label="Shortcuts">
      <ShortcutTile
        href={hrefOf('send')}
        glyph={GLYPH.send}
        tone="accent"
        label="Send"
        says="Pay somebody from this wallet"
      />
      <ReceiveRow owned={owned} walletId={walletId} />
      <EarnRow />
      <ShortcutTile
        href={hrefOf('address-book')}
        glyph={GLYPH.contacts}
        label="Contacts"
        says="People you pay, so an address is never typed twice"
      />
      <ShortcutTile
        href={hrefOf('profile')}
        glyph={GLYPH.details}
        label="My profile"
        says="A company can ask; you decide what it gets"
      />
    </ShortcutTiles>
  );
}

/** Both addresses in one panel, behind what a wallet with no way back is told the first time. */
function ReceiveRow({ owned, walletId }: { readonly owned: OwnedAddress; readonly walletId: string }): ReactNode {
  /* Held here, since a tile takes no props from a `DialogTrigger`. */
  const [open, setOpen] = useState(false);
  const first = useReceiveFirst(walletId);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <ShortcutTile
        onClick={() => setOpen(true)}
        glyph={GLYPH.receive}
        tone="accent"
        label="Receive"
        says="Your address and a code to scan"
      />
      <DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Receive into {owned.name}</DialogTitle>
          {!first.asks && (
            <DialogDescription>
              Nothing here moves money. Both addresses below are real and payable on {owned.address.network}; when
              comparing either, check <strong>both ends</strong>: every address on this network starts with the same run
              of characters.
            </DialogDescription>
          )}
        </DialogHeader>
        {first.asks ? (
          <BeforeReceiving walletId={walletId} showAnyway={first.showAnyway} back={() => setOpen(false)} />
        ) : (
          <>
            {first.line && <StillNoWayBack walletId={walletId} />}
            <BothAddresses owned={owned} />
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Both payable addresses, each with its own code and copy control: with one alone, money is sent where the person does not look. */
function BothAddresses({ owned }: { readonly owned: OwnedAddress }): ReactNode {
  const { address, unshieldedBech32, name, slot, owner } = owned;
  return (
    <>
      <p className="wallet-owner m-0 flex items-center gap-2">
        <Mark address={address.bech32} account={owned.account} size={22} />
        <strong className="text-sm font-semibold text-foreground">{name}</strong>
        {owner !== name && <span className="text-xs text-muted-foreground">{slot}</span>}
      </p>
      <AddressBlock
        kind="unshielded"
        title="Unshielded NIGHT"
        says={
          <>
            Ordinary NIGHT transfers pay here
            {FAUCET_NAME !== null && (
              <>
                {', '}and the {FAUCET_NAME} pays <strong>only</strong> here: it rejects shielded and DUST addresses
              </>
            )}
            .
          </>
        }
        bech32={unshieldedBech32}
        short={shortUnshielded(unshieldedBech32)}
        owner={owner}
      />
      <AddressBlock
        kind="shielded"
        title="Shielded"
        says="Private payments, what this product’s payroll pays. A private payment to this address hides its amount on the chain. A public mint to it shows its amount."
        bech32={address.bech32}
        short={shortPayee(address)}
        owner={owner}
      />
    </>
  );
}

/** One address: its short form with both ends, its code, its copy control and the whole of it. */
function AddressBlock({
  kind,
  title,
  says,
  bech32,
  short,
  owner
}: {
  readonly kind: 'unshielded' | 'shielded';
  readonly title: string;
  readonly says: ReactNode;
  readonly bech32: string;
  readonly short: string;
  readonly owner: string;
}): ReactNode {
  const parts = splitShortAddress(short);
  return (
    <div data-addr={kind} className="rounded-md border border-border p-3">
      <h3 className="m-0 text-sm font-semibold text-foreground">{title}</h3>
      <p className="m-0 mt-1 text-xs text-muted-foreground">{says}</p>
      <div className="address-short" aria-label={`${title} address of ${owner}, short form: ${short}`}>
        <span className="net">{parts.network}</span>
        <span className="end">{parts.head}</span>
        {parts.tail !== null && (
          <>
            <span className="gap">…</span>
            <span className="end">{parts.tail}</span>
          </>
        )}
      </div>
      {/* Capped: at the panel's full width the second address block is pushed
       * off the popup, and a code this size still scans. */}
      <div className="max-w-[10rem]">
        <QrPanel
          payload={bech32}
          caption={`${title} address of ${owner}, as a code to scan`}
          testId={`receive-${kind}`}
          bare
        />
      </div>
      <CopyButton
        kit
        text={bech32}
        label={`Copy the ${kind} address`}
        copied={`Copied: the ${kind} address of ${owner}`}
      />
      <details className="reveal" style={{ marginTop: '0.6rem' }}>
        <summary>Show the whole address</summary>
        <p className="muted small" style={{ margin: '0.5rem 0 0.25rem' }}>
          The full {kind} address of {owner}:
        </p>
        <div className="address-full">{bech32}</div>
      </details>
    </div>
  );
}

/** Says what is planned, with no date: a sentence here must still be true in a year. */
function EarnRow(): ReactNode {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <ShortcutTile onClick={() => setOpen(true)} glyph={GLYPH.earn} label="Earn" says="Coming soon" />
      <DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Earn is coming soon</DialogTitle>
          <DialogDescription>
            This is where staking and yield will live: putting NIGHT to work without handing it to anybody.
          </DialogDescription>
        </DialogHeader>
        <p className="m-0 text-sm text-muted-foreground">
          There is no date for it and this screen will not invent one. When it exists it will name every host it dials,
          the way the rest of this wallet does, and nothing will move without going through the same approval screen a
          payment does.
        </p>
      </DialogContent>
    </Dialog>
  );
}
