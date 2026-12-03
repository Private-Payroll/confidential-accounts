// The answer a route gives while another request holds the claim it needs, so a client asks again in place of failing.

/** The code that answer carries, and how many seconds later the client asks again. */
export const ANOTHER_REQUEST_HOLDS_IT = { code: 'another-request-holds-it', retryAfterSeconds: 2 } as const;
