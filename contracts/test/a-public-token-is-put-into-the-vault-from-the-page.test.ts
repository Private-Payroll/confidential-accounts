/** A public token put into a company's vault from the page, paid from the depositor's own public coins, and paid out again
 * publicly; the service sending no deposit it is told more about. On the ledger's own state machine. */

import * as L from '@midnightntwrk/ledger-v9';
import { readAccountAddress } from 'midnight-identity/profile/company-label';
import { depositFromSource, publicTokenFromTheWallet } from 'vaults-web-shared/deposit-source.js';
import { payPubliclyFromCompanyVault } from 'vaults-web-shared/vault-public-payout.js';
import { type VaultService } from 'vaults-web-shared/vault-service.js';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  base64FromBytes,
  readWhatThePageAsks,
  whyThePublicBalancingIsNotWhatWasApproved
} from '../../apps/wallet/src/chain/balance-for-page.js';
import { type Asset, StaticAssetRegistry } from '../../src/core/assets.js';
import { type Hex } from '../../src/core/crypto.js';
import { recordsKeypairFrom } from '../../src/midnight/company-nonce-secret.js';
import { unshieldedPayeeFor } from '../../src/testing/payees.js';
import { refusalForDeposit, refusalForPublicDeposit } from '../../src/wiring/deposit-submission.js';
import {
  aVaultPayingThroughThePage,
  calledAt,
  hex,
  inFlightInMemory,
  LABEL,
  NET,
  PUBLIC_TOKEN,
  theTransaction,
  type ThisTest,
  USER,
  vaultLedgerOf
} from './a-vault-paying-through-the-page.test-support.js';
import { aWalletThatPaysPublicly } from './a-wallet-that-pays-publicly.js';
import { keysOnDisk, provingKeysHere } from './keys-on-disk.js';

/* Only a full compile makes the verifier keys, so the general checks skip this file by name and the key-building job runs it. */
const KEYS = keysOnDisk();
const KEYS_ON_DISK = provingKeysHere();
if (!KEYS_ON_DISK) {
  console.log(
    `  NOT CHECKED HERE: a public deposit was not made into a company vault through the routes the page calls, because ${KEYS.why}`
  );
}

describe.skipIf(!KEYS_ON_DISK)(
  'A PUBLIC DEPOSIT INTO A COMPANY VAULT, FROM THE PAGE [needs contracts/managed-vault/keys and contracts/managed/keys; `npm run compact` then `npm run compact:vault -- --full` build them]',
  () => {
    const page = aVaultPayingThroughThePage();
    const {
      builder,
      http,
      at,
      service,
      records,
      walletReads,
      signers,
      aFundedVault,
      anApprovedRun,
      publicBalance,
      publicDoors,
      pacing
    } = page;
    let chain: ThisTest['chain'];
    let company: ThisTest['company'];
    let me: ThisTest['me'];
    let sent: ThisTest['sent'];
    let arrivals: ThisTest['arrivals'];
    let readByTheService: ThisTest['readByTheService'];
    beforeEach(() => {
      ({ chain, company, me, sent, arrivals, readByTheService } = page.thisTest());
    });

    /** A public token the page can offer, in a registry of its own: `PUBLIC_TOKEN` has no private form. */
    const PUBLIC_ASSET: Asset = {
      code: PUBLIC_TOKEN,
      symbol: 'PUBT',
      name: 'A public token',
      decimals: 0,
      ledger: { shielded: null, unshielded: PUBLIC_TOKEN } as Asset['ledger'],
      enabled: true,
      sortOrder: 1
    };
    const PUBLIC_REGISTRY = new StaticAssetRegistry([PUBLIC_ASSET]);
    /** The depositor's wallet, paying publicly: it reads the page's ask as the product wallet does, balances through the SDK and checks what it added. */
    const aPublicWallet = async (values: readonly bigint[]) => {
      const w = await aWalletThatPaysPublicly(NET);
      const seededAt = chain.apply(theTransaction(w.seedTransaction(PUBLIC_TOKEN, values)));
      if (!seededAt.ok) throw new Error(`the depositor's public coins were not seeded: ${seededAt.error}`);
      chain.applied.pop();
      w.holdWhatTheChainSays(chain.state.utxo.utxos);
      const asProven = {
        Transaction: {
          deserialize: (_s: string, _p: string, b: 'pre-binding', raw: Uint8Array) =>
            L.Transaction.deserialize('signature', 'pre-proof', b, raw)
        }
      };
      const asked: { pays: string; leaves: unknown }[] = [];
      const pay = async (ask: { company: Hex; vault: Hex; transaction: string }) => {
        const read = readWhatThePageAsks(asProven, ask.transaction, ask.vault, null);
        asked.push({ pays: read.pays, leaves: read.leaves });
        const paid = await w.payFor(read.tx);
        const why = whyThePublicBalancingIsNotWhatWasApproved({ baseTransaction: paid }, read.leaves[0]!, w.address);
        if (why !== null) throw new Error(why);
        return { transaction: base64FromBytes(theTransaction(paid).bind().serialize()), leaves: read.leaves };
      };
      return { wallet: w, pay, asked };
    };

    it("A COMPANY PUTS A PUBLIC TOKEN INTO ITS VAULT FROM THE PAGE: ONE PUBLIC DEPOSIT, OF THIS AMOUNT, INTO THIS VAULT, PAID FROM THE WALLET'S OWN PUBLIC COINS", async () => {
      const { vault } = await aFundedVault();
      const { wallet: itsWallet, pay, asked } = await aPublicWallet([600n, 700n]);
      expect(publicBalance(vault)).toBe(0n);
      const before = chain.applied.length;
      const notesBefore = [...vaultLedgerOf(chain.held(vault)).notes].map((c: Uint8Array) => hex(c));
      const doors = {
        ...pacing,
        service,
        me,
        myRecordsKey: recordsKeypairFrom(me.companyKey).publicKey,
        signers,
        records,
        onChain: walletReads,
        company: LABEL,
        account: readAccountAddress(company)!,
        builder: builder(),
        inFlight: inFlightInMemory()
      };

      const done = await depositFromSource(doors, vault, publicTokenFromTheWallet(pay, PUBLIC_REGISTRY), {
        code: PUBLIC_TOKEN,
        value: 900n
      });

      /* RED WHEN: the deposit does not reach the chain through the public deposit route, or the chain refuses it. */
      expect(chain.applied.slice(before).map((a) => [a.ok, a.error])).toEqual([[true, '']]);
      expect(arrivals.at(-1)).toBe('finished-by-the-depositor');
      /* RED WHEN: the service is told the deposit's token and amount beside the transaction that carries them. */
      expect(sent.some((b) => b.includes('"amount"') || b.includes(`"token":"${PUBLIC_TOKEN}"`))).toBe(false);
      expect(done.txRef).toBe(String(chain.applied.at(-1)!.tx.identifiers()[0]));
      /* RED WHEN: the wallet is asked as for a private deposit, or is shown another token or amount. */
      expect(asked).toEqual([{ pays: 'public', leaves: [{ token: PUBLIC_TOKEN, amount: '900', kind: 'unshielded' }] }]);
      const tx = chain.applied.at(-1)!.tx;
      /* RED WHEN: a public deposit is anything but the vault's public deposit. */
      expect([...(tx.intents?.values() ?? [])].flatMap((i) => i.actions.map(calledAt))).toEqual([
        `${vault}/depositUnshielded`
      ]);
      /* RED WHEN: the vault receives another amount, or the page's deposit is paid in the wrong section and never balances. */
      expect(publicBalance(vault)).toBe(900n);
      /* The wallet spent both coins and took 400 back as change; nobody else was paid. */
      const outs = [...(tx.intents?.values() ?? [])].flatMap((i) => [
        ...(i.guaranteedUnshieldedOffer?.outputs ?? []),
        ...(i.fallibleUnshieldedOffer?.outputs ?? [])
      ]);
      expect(outs.map((o) => [String(o.owner).toLowerCase(), String(o.value)])).toEqual([
        [itsWallet.address.toLowerCase(), '400']
      ]);
      /* No private coin moved and the vault's notes were not touched: nothing is recorded on the device for public money. */
      expect(tx.guaranteedOffer).toBeUndefined();
      expect([...vaultLedgerOf(chain.held(vault)).notes].map((c: Uint8Array) => hex(c))).toEqual(notesBefore);
      /* RED WHEN: the service's reader stops matching what the page and the wallet build, or takes it for another vault. */
      const addressOf = L.addressFromKey as (o: unknown) => string;
      const read = readByTheService.at(-1)!;
      expect(refusalForPublicDeposit(read, { vault, addressOf })).toBeNull();
      expect(refusalForPublicDeposit(read, { vault: 'ee'.repeat(32), addressOf })).toMatch(
        /must call this vault's public deposit/
      );
      /* And the private deposit's reader never takes it. */
      expect(refusalForDeposit(read, { vault, account: company })).not.toBeNull();
    });

    it('A VAULT FUNDED BY A PUBLIC DEPOSIT FROM THE PAGE PAYS A PUBLIC PAYEE FROM THE PAGE', async () => {
      const { vault } = await aFundedVault();
      const { pay } = await aPublicWallet([1_000n]);
      const doors = {
        ...pacing,
        service,
        me,
        myRecordsKey: recordsKeypairFrom(me.companyKey).publicKey,
        signers,
        records,
        onChain: walletReads,
        company: LABEL,
        account: readAccountAddress(company)!,
        builder: builder(),
        inFlight: inFlightInMemory()
      };
      await depositFromSource(doors, vault, publicTokenFromTheWallet(pay, PUBLIC_REGISTRY), {
        code: PUBLIC_TOKEN,
        value: 1_000n
      });
      expect(publicBalance(vault)).toBe(1_000n);
      const run = await anApprovedRun(vault, 250n, { payee: unshieldedPayeeFor(USER, NET), token: PUBLIC_TOKEN });
      const order = run.order();
      const before = chain.applied.length;

      await payPubliclyFromCompanyVault(publicDoors(run), { order, payment: order.payments[0]! });

      /* RED WHEN: money a company put in publicly from the page cannot be paid out publicly from the page. */
      expect(chain.applied.slice(before).map((a) => [a.ok, a.error])).toEqual([[true, '']]);
      const outs = [...(chain.applied.at(-1)!.tx.intents?.values() ?? [])].flatMap((i) => [
        ...(i.guaranteedUnshieldedOffer?.outputs ?? []),
        ...(i.fallibleUnshieldedOffer?.outputs ?? [])
      ]);
      expect(outs.map((o) => [String(o.owner).toLowerCase(), String(o.type).toLowerCase(), o.value])).toEqual([
        [USER, PUBLIC_TOKEN, 250n]
      ]);
      expect(publicBalance(vault)).toBe(750n);
      expect(run.order().payments.map((p) => p.paid)).toEqual([true]);
    });

    it('THE SERVICE SENDS NO PUBLIC DEPOSIT IT IS TOLD MORE THAN THE TRANSACTION OF, OR THAT NOBODY PAID FOR, AND NO MONEY MOVES', async () => {
      const { vault } = await aFundedVault();
      /* One coin for each deposit the wallet pays for below, since it forgets a coin once it has paid with it. */
      const { pay } = await aPublicWallet([1_000n, 1_000n, 1_000n, 1_000n]);
      const doors = {
        ...pacing,
        service,
        me,
        myRecordsKey: recordsKeypairFrom(me.companyKey).publicKey,
        signers,
        records,
        onChain: walletReads,
        company: LABEL,
        account: readAccountAddress(company)!,
        builder: builder(),
        inFlight: inFlightInMemory()
      };
      const applied = chain.applied.length;
      const refusedBy = async (svc: VaultService) => {
        const e = await depositFromSource(
          { ...doors, service: svc },
          vault,
          publicTokenFromTheWallet(pay, PUBLIC_REGISTRY),
          { code: PUBLIC_TOKEN, value: 300n }
        ).then(
          () => null,
          (err: Error) => err.message
        );
        return e;
      };
      /* RED WHEN: the service takes a public deposit from a page that names its token and amount beside the transaction. */
      const toldMore: VaultService['depositPublicly'] = (v, tx) =>
        http(`${at}/vaults/${v}/public-deposit`, { method: 'POST', body: { tx, token: PUBLIC_TOKEN, amount: '300' } });
      expect(await refusedBy({ ...service, depositPublicly: toldMore })).toMatch(
        /^the public deposit was not sent, so no money has moved yet\.[\s\S]*The service said: this request does not carry the public deposit's transaction and nothing else/
      );
      /* RED WHEN: the service sends a deposit nobody's public money paid for: the page's own, unbalanced. */
      const theWalletPaidNothing = async (ask: { company: Hex; vault: Hex; transaction: string }) => {
        const t = L.Transaction.deserialize(
          'signature',
          'pre-proof',
          'pre-binding',
          Buffer.from(ask.transaction, 'base64')
        );
        return {
          transaction: base64FromBytes(t.bind().serialize()),
          leaves: [{ token: PUBLIC_TOKEN, amount: '300', kind: 'unshielded' }]
        };
      };
      await expect(
        depositFromSource(doors, vault, publicTokenFromTheWallet(theWalletPaidNothing, PUBLIC_REGISTRY), {
          code: PUBLIC_TOKEN,
          value: 300n
        })
      ).rejects.toThrow(/nobody's public money pays for it/);
      /* RED WHEN: the service sends a private deposit's route a public one. */
      const intoThePrivateRoute = await refusedBy({ ...service, depositPublicly: (v, tx) => service.deposit(v, tx) });
      expect(intoThePrivateRoute).toMatch(
        /^the public deposit was not sent, so no money has moved yet\.[\s\S]*The service said: this deposit moves public money as well/
      );
      expect(chain.applied.length).toBe(applied);
      expect(publicBalance(vault)).toBe(0n);
    });
  }
);
