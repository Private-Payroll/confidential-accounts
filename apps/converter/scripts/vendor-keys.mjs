// Puts the converter's keys on this page's own address, where it reads them for Lace, each checked as it is copied.
import { fileURLToPath } from 'node:url';

import { vendorConverterKeys } from 'vaults-wallet/scripts/vendor-converter-keys.mjs';

const refused = await vendorConverterKeys({ keysDir: fileURLToPath(new URL('../public/keys', import.meta.url)) });
if (refused > 0) process.exitCode = 1;
