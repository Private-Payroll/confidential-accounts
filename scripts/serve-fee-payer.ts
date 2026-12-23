/**
 * Serves the fee payer: one configured wallet paying the product's network fees, in a process of its own, on this
 * machine's loopback and behind a shared secret. Every payment is capped; it never holds a company's money.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { StaticProofServerContainer } from '@midnightntwrk/testkit-js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { type NetworkName } from 'vaults-core/midnight/network.js';
import { publicDataProviderAt } from 'vaults-core/midnight/providers.js';
import { fileFeeSink } from 'vaults-core/midnight/sponsored-fees.js';

import { finalisedTransactionCodec } from '../src/fee-payer/client.js';
import { feePayerApp } from '../src/fee-payer/service.js';
import { ENDPOINTS, theNetwork } from '../src/network-setting.js';
import { FEE_PAYER_URL_SETTING, settingsFrom } from '../src/settings.js';
import { storeDir } from '../src/wiring/deployment.js';
import { feePayerOver, type LiveWalletParts, paidFeeFrom } from './funded-wallets.js';
import { FEE_PAYER_HOST, feePayerSetupFrom } from './serve-fee-payer-rules.js';
import { proofServerAnswers, QUIET_LOGGER, startEnvironment, testEnvironmentFor } from './test-environment.js';
import { bringUpWallet } from './wallet-bringup.js';

const ROOT = join(import.meta.dirname, '..');
const NETWORK: NetworkName = theNetwork();
const STATE_DIR = storeDir(ROOT, NETWORK);
const PROVER_PORT = settingsFrom().MIDNIGHT_PROVER_PORT;
const FEE_RECORD = join(STATE_DIR, 'sponsored-fees.jsonl');

const line = (s = '') => console.log(s);
const step = (n: number, of: number, what: string) => line(`\n  [${n}/${of}] ${what}`);
const good = (s: string) => line(`      ${s}`);

async function main() {
  line('  ------------------------------------------------------------');
  line(`  Serving the fee payer on ${NETWORK}`);
  line('  ------------------------------------------------------------');

  step(1, 3, 'Checking the settings, before any wallet is brought up');

  const setup = feePayerSetupFrom(process.env, ROOT, existsSync);
  if ('refusals' in setup) {
    throw new Error(
      'the fee payer cannot be served from this machine:\n\n  ' +
        setup.refusals.join(';\n\n  ') +
        '.\n\nNothing has been brought up and nothing has been spent.'
    );
  }
  if (!(await proofServerAnswers(PROVER_PORT))) {
    throw new Error(
      `no proof server answers on port ${PROVER_PORT}, and the fee payer proves the fee it adds. ` +
        'Start one, then start this again. Nothing has been brought up.'
    );
  }
  good(`no transaction may spend more than ${setup.ceiling.perTransaction} SPECKs of DUST`);

  step(2, 3, 'Bringing up the wallet that pays (a sync, then DUST)');

  const { env, how } = testEnvironmentFor(NETWORK, QUIET_LOGGER);
  good(how);
  const cfg = await startEnvironment(env, new StaticProofServerContainer(PROVER_PORT), (s) => good(s));
  const payerLive = await bringUpWallet(QUIET_LOGGER, cfg, readFileSync(setup.seedFile, 'utf8').trim(), NETWORK, ROOT, {
    withDust: true,
    requireDust: true,
    onNote: (m) => good(m)
  });
  good(`the wallet that pays holds ${payerLive.night()} NIGHT and ${payerLive.dust()} DUST`);

  step(3, 3, 'Serving');

  const E = ENDPOINTS[NETWORK]!;
  const publicData = await publicDataProviderAt(E);
  mkdirSync(STATE_DIR, { recursive: true });
  const feeRecord = fileFeeSink(FEE_RECORD, (p, l) => appendFileSync(p, l));

  const parts: LiveWalletParts = {
    provider: payerLive.wallet,
    facade: payerLive.wallet.wallet,
    dust: () => payerLive.dust(),
    night: () => payerLive.night()
  };
  const app = feePayerApp({
    newPayer: () =>
      feePayerOver(
        parts,
        paidFeeFrom(publicData),
        feeRecord,
        ({ fee, remaining }) =>
          good(
            `paid ${fee ?? 'an amount that was not read back'}; ` +
              `${remaining} DUST reported after (it lags, and is not a capacity reading)`
          ),
        setup.ceiling
      ),
    codec: finalisedTransactionCodec(),
    secret: setup.secret,
    capacity: async () => ({ dust: payerLive.dust(), night: payerLive.night() })
  });

  await new Promise<void>((resolve) => {
    app.listen(setup.port, FEE_PAYER_HOST, () => resolve());
  });
  good(`every fee paid is recorded in ${FEE_RECORD}`);
  line();
  line(`  READY. The web process pays through this when its settings say:`);
  line(`    ${FEE_PAYER_URL_SETTING}=http://${FEE_PAYER_HOST}:${setup.port}/`);
  line('  and it is given the same secret. Closing this window stops the fee payer.');
  line();
}

main().catch((e: unknown) => {
  line();
  line('  THE FEE PAYER WAS NOT SERVED.');
  line();
  line(`  ${messageOf(e)}`);
  line();
  process.exit(1);
});
