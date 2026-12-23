/** The one place the paths of a company's routes on the service are built. */

/** `rest` under the company's account; the company's part is percent-encoded, the one rule every builder follows. */
export const accountPath = (company: string, rest = ''): string =>
  `/api/accounts/${encodeURIComponent(company)}${rest}`;

export const readPaths = {
  directory: (company: string) => accountPath(company, '/directory'),
  records: (company: string) => accountPath(company, '/records/read'),
  vaultRecords: (company: string) => accountPath(company, '/vault-records/read'),
  handovers: (company: string) => accountPath(company, '/handovers')
} as const;
