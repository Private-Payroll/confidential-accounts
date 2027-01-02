// The files that only the wallet's workers run. These files, and any file that imports a value from them, load the
// wallet SDK's wallets, so no screen may import them.

const CHAIN = [
  'a-finished-call-checked',
  'account-builder',
  'account-builder-worker',
  'balance',
  'balances-told',
  'carried',
  'chain-read-wait',
  'deposit-paid-here',
  'dust',
  'dust-registered',
  'facade',
  'finished-call-sent',
  'key-material',
  'opened-wallet',
  'own-fee-paid',
  'paid-from-own-dust',
  'paid-in-the-worker',
  'payment-in-the-worker',
  'proving',
  'rehearsal',
  'running-wallet',
  'saved-wallet-state',
  'send-engine',
  'send-recipe',
  'send-steps',
  'sends-followed',
  'too-little-dust',
  'unshielded',
  'vault-builder',
  'vault-builder-worker',
  'wallet-worker',
  'wallet-worker-entry',
  'what-leaves-this-wallet'
];

const CONVERTER = ['conversion-paid', 'only-this-conversion', 'pays-a-conversion', 'providers'];

export const WALLET_WORKER_SIDE = [
  ...CHAIN.map((name) => `apps/wallet/src/chain/${name}.ts`),
  ...CONVERTER.map((name) => `apps/wallet/src/actions/converter/${name}.ts`)
];
