/** A public token put into a company's vault from a signer's own wallet, paid from one of its public coins, and paid out
 * again publicly. On the ledger's own state machine. */

import * as L from '@midnightntwrk/ledger-v9';
import { readAccountAddress } from 'midnight-identity/profile/company-label';
import { toBase64 } from 'vaults-core/core/base64-bytes.js';
import { type Hex } from 'vaults-core/core/crypto.js';
import { unshieldedPayeeFor } from 'vaults-core/testing/payees.js';
import { refusalForDeposit, refusalForPublicDeposit } from 'vaults-core/wiring/deposit-submission.js';
import { whyThePublicBalancingIsNotWhatWasApproved } from 'vaults-wallet/chain/a-public-deposit-read-for-itself';
import { readTheDeposit } from 'vaults-wallet/chain/deposit-paid-here';
import { inFlightInMemory as publicInFlightInMemory } from 'vaults-web-shared/vault-operation.test-support.js';
import { depositPubliclyIntoCompanyVault, type PublicDepositDoors } from 'vaults-web-shared/vault-public-deposit.js';
import { payPubliclyFromCompanyVault } from 'vaults-web-shared/vault-public-payout.js';
import { beforeEach, describe, expect, it } from 'vitest';

import { readsUnproven } from './a-ledger-reading-unproven-transactions.js';
import {
  aVaultPayingThroughThePage,
  calledAt,
  hex,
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
    const { builder, handOver, walletReads, aFundedVault, anApprovedRun, publicBalance, publicDoors, pacing } = page;
    let chain: ThisTest['chain'];
    let company: ThisTest['company'];
    let sent: ThisTest['sent'];
    let arrivals: ThisTest['arrivals'];
    let readAsHandedOver: ThisTest['readAsHandedOver'];
    beforeEach(() => {
      ({ chain, company, sent, arrivals, readAsHandedOver } = page.thisTest());
    });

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
      const asked: unknown[] = [];
      const pay = async (ask: { company: Hex; vault: Hex; transaction: string }) => {
        const { tx, takes } = readTheDeposit(asProven, ask.transaction, { vault: ask.vault, account: company });
        asked.push(takes);
        const paid = await w.payFor(tx);
        const why = whyThePublicBalancingIsNotWhatWasApproved({ baseTransaction: paid }, takes, w.address);
        if (why !== null) throw new Error(why);
        return toBase64(theTransaction(paid).bind().serialize());
      };
      return { wallet: w, pay, asked };
    };
    /* Read off the transaction the chain took last: finding one by its own identifiers is held in its own test. */
    const theLastCall = () => {
      const last = chain.applied.at(-1);
      return last?.ok === true
        ? ({ of: 'landed', transactionHash: last.name } as const)
        : ({ of: 'not-seen' } as const);
    };
    /** The doors of a public deposit made in this signer's wallet, paid by `pay` and sent onto this chain. */
    const depositDoors = (pay: PublicDepositDoors['pay']): PublicDepositDoors => ({
      ...pacing,
      handOver,
      company: LABEL,
      account: readAccountAddress(company)!,
      onChain: walletReads,
      builder: { ...builder(), ...readsUnproven, vaultCallOnChain: async () => theLastCall() },
      publicInFlight: publicInFlightInMemory(),
      shown: new Set(),
      addressOf: async () => L.addressFromKey,
      pay
    });

    it("A COMPANY PUTS A PUBLIC TOKEN INTO ITS VAULT FROM THE PAGE: ONE PUBLIC DEPOSIT, OF THIS AMOUNT, INTO THIS VAULT, PAID FROM THE WALLET'S OWN PUBLIC COINS", async () => {
      const { vault } = await aFundedVault();
      const { wallet: itsWallet, pay, asked } = await aPublicWallet([1_300n]);
      expect(publicBalance(vault)).toBe(0n);
      const before = chain.applied.length;
      const notesBefore = [...vaultLedgerOf(chain.held(vault)).notes].map((c: Uint8Array) => hex(c));

      const done = await depositPubliclyIntoCompanyVault(depositDoors(pay), vault, {
        token: PUBLIC_TOKEN as Hex,
        value: 900n
      });

      /* RED WHEN: the deposit does not reach the chain from the wallet, or the chain refuses it. */
      expect(chain.applied.slice(before).map((a) => [a.ok, a.error])).toEqual([[true, '']]);
      expect(arrivals.at(-1)).toBe('public-deposit');
      /* RED WHEN: our service is handed the deposit, or told its token and amount. */
      expect(sent.some((b) => b.includes(PUBLIC_TOKEN))).toBe(false);
      expect(done.transactionHash).toBe(chain.applied.at(-1)!.name);
      /* RED WHEN: the wallet is asked as for a private deposit, or is shown another token or amount. */
      expect(asked).toEqual([{ kind: 'public', token: PUBLIC_TOKEN, amount: 900n }]);
      const tx = chain.applied.at(-1)!.tx;
      /* RED WHEN: a public deposit is anything but the vault's public deposit. */
      expect([...(tx.intents?.values() ?? [])].flatMap((i) => i.actions.map(calledAt))).toEqual([
        `${vault}/depositUnshielded`
      ]);
      /* RED WHEN: the vault receives another amount, or the deposit is paid in the wrong section and never balances. */
      expect(publicBalance(vault)).toBe(900n);
      /* The wallet spent its one coin and took 400 back as change; nobody else was paid. */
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
      /* RED WHEN: the wallet's own check stops matching what it builds, or takes it for another vault. */
      const addressOf = L.addressFromKey;
      const read = readAsHandedOver.at(-1)!;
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
      await depositPubliclyIntoCompanyVault(depositDoors(pay), vault, { token: PUBLIC_TOKEN as Hex, value: 1_000n });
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

    it('A PUBLIC DEPOSIT THAT WOULD TAKE TWO COINS IS NOT SIGNED OR SENT, AND ONE NOBODY PAID FOR IS REFUSED BY ITS OWN CHECK', async () => {
      const { vault } = await aFundedVault();
      const { pay } = await aPublicWallet([200n, 200n]);
      const applied = chain.applied.length;
      const money = { token: PUBLIC_TOKEN as Hex, value: 300n };
      /* RED WHEN: a deposit laid out for one coin is paid from two, which the real chain refuses after its fee. */
      await expect(depositPubliclyIntoCompanyVault(depositDoors(pay), vault, money)).rejects.toThrow(
        'more-than-one-coin'
      );
      let unpaid: string | null = null;
      const nobodyPays: PublicDepositDoors['pay'] = async (ask) => {
        const t = L.Transaction.deserialize<L.SignatureEnabled, L.PreProof, L.PreBinding>(
          'signature',
          'pre-proof',
          'pre-binding',
          Buffer.from(ask.transaction, 'base64')
        ).bind();
        unpaid = refusalForPublicDeposit(t, { vault, addressOf: L.addressFromKey });
        throw new Error('nobody pays');
      };
      await expect(depositPubliclyIntoCompanyVault(depositDoors(nobodyPays), vault, money)).rejects.toThrow(
        'nobody pays'
      );
      /* RED WHEN: a deposit nobody's public money pays for passes the check made before a fee payer is asked. */
      expect(unpaid).toMatch(/nobody's public money pays for it/);
      expect(chain.applied.length).toBe(applied);
      expect(publicBalance(vault)).toBe(0n);
    });
  }
);
