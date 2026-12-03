import { isAMethod } from 'vaults-web-shared/records-source.js';

/** The method a device sends to the service: one of the three it ever uses, or a refusal for any other. */
export const aServiceMethodOf = (init: { readonly method?: string } | undefined): 'GET' | 'POST' | 'PUT' => {
  const method = init?.method ?? 'GET';
  if (isAMethod(method)) return method;
  throw new Error(`a device sends the service GET, POST or PUT, never ${method}`);
};
