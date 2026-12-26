/** Files a vault's name and description from a signer's own device. A version another admin filed meanwhile is refused
 * rather than written over. */
import { type KeysHeld, sealingWith } from 'vaults-core/core/company-key.js';
import { signingPublicKeyOf } from 'vaults-core/core/crypto.js';
import { RefusedBecause } from 'vaults-core/core/refused-because.js';
import { nameOf } from 'vaults-core/core/what-was-thrown.js';
import { companyRecordEntry } from 'vaults-core/midnight/record-manifest.js';
import { type SealedCompanyRecord, verifiedCompanyFiler } from 'vaults-core/midnight/sealed-record-wire.js';
import {
  openVaultInfo,
  sealVaultInfo,
  VAULT_INFO_KIND,
  type VaultInfo,
  VaultInfoRefused,
  vaultInfoTidied
} from 'vaults-core/midnight/vault-info-record.js';

import { keysByPurpose } from './keys-by-purpose.js';
import { seatThatMayFileHere } from './may-file-here.js';
import { FilingNotBelieved } from './sealed-store-refusals.js';
import { said, type VaultInfoDoors, vaultOf } from './vault-info-here.js';

export { VaultInfoRefused };

/** A vault's name was not filed, and nothing was; `why` is the reason alone. */
export class VaultInfoNotFiled extends RefusedBecause {
  constructor(
    readonly why: string,
    options?: { cause?: unknown }
  ) {
    super(`This vault's name was not filed: ${why}`, 'Nothing was filed.', options);
    this.name = 'VaultInfoNotFiled';
  }
}

/** Another version of the vault's name was filed after the one this edit was made over. Nothing was filed. */
export class VaultInfoChanged extends Error {
  constructor(readonly newest: number) {
    super(
      `version ${newest} of this vault's name was filed by another admin after the version this change was made over, ` +
        'so nothing was filed. Read it again and make the change over what it says now.'
    );
    this.name = 'VaultInfoChanged';
  }
}

/** Why this device's own seat may not file a vault's name, or null when it may, judged as `seatThatMayFileHere`
 * judges every filing seat: an admin's may, or the founding seat's. */
async function whyThisSeatMayNotNameAVault(
  doors: Pick<VaultInfoDoors, 'signingSecret' | 'directory'>
): Promise<string | null> {
  const seat = seatThatMayFileHere(
    await doors.directory(),
    signingPublicKeyOf(doors.signingSecret),
    VAULT_INFO_KIND,
    "your seat's role on this company may not name or describe a vault; an admin does"
  );
  return typeof seat === 'string' ? seat : null;
}

const sameInfo = (rec: SealedCompanyRecord, keys: KeysHeld, info: VaultInfo): boolean => {
  try {
    const opened = openVaultInfo(rec, keysByPurpose(keys).at(rec.keyEpoch));
    return opened.name === info.name && opened.description === info.description;
  } catch {
    /* A version this device cannot open is not this edit: it is never entered again, only filed over or refused as changed. */
    return false;
  }
};

/** Files the version after `over` (null for a vault with none yet). When the newest already says exactly this and this
 * seat filed it, it is entered in the company's records again instead of filed twice. */
export async function fileVaultInfoHere(
  doors: VaultInfoDoors,
  input: { readonly vault: string; readonly name: string; readonly description: string; readonly over: number | null }
): Promise<{ readonly state: 'filed' | 'entered-again'; readonly version: number }> {
  const vault = vaultOf(input.vault);
  const info = vaultInfoTidied(input);
  const may = await whyThisSeatMayNotNameAVault(doors);
  if (may !== null) throw new VaultInfoNotFiled(`${may}.`);
  const sealing = sealingWith(doors.companyKeys, 0);
  let newest: SealedCompanyRecord | null;
  let newestVersion: number;
  try {
    newest = await doors.records.get(VAULT_INFO_KIND, vault);
    newestVersion = newest?.version ?? 0;
  } catch (e) {
    if (!(e instanceof FilingNotBelieved)) {
      throw new VaultInfoNotFiled(
        `the version it has now could not be read (${said(e)}), so ` + 'the next version is not known.',
        { cause: e }
      );
    }
    /* Not believed - perhaps this seat's own version, filed and never entered: that one is entered again. */
    const served = await doors.records.served(VAULT_INFO_KIND, vault).catch(() => {
      /* Not read: nothing is entered again, and the edit is filed over the version the records name, or refused. */
      return null;
    });
    newest = served !== null && served.version === e.version && served.keyEpoch === sealing.epoch ? served : null;
    newestVersion = e.version;
  }
  const mine = signingPublicKeyOf(doors.signingSecret).toLowerCase();
  if (
    newest !== null &&
    verifiedCompanyFiler(newest)?.toLowerCase() === mine &&
    sameInfo(newest, doors.companyKeys, info)
  ) {
    await doors.entered.enter([companyRecordEntry(newest)]);
    return { state: 'entered-again', version: newest.version };
  }
  if ((input.over ?? 0) !== newestVersion) throw new VaultInfoChanged(newestVersion);
  const rec = sealVaultInfo({
    company: doors.accountId,
    vault,
    version: newestVersion + 1,
    keyEpoch: sealing.epoch,
    key: sealing.key,
    info
  });
  try {
    await doors.records.put(rec);
  } catch (e) {
    if (nameOf(e) === 'VaultPoolVersionAlreadyFiled') throw new VaultInfoChanged(newestVersion + 1);
    throw e;
  }
  return { state: 'filed', version: rec.version };
}
