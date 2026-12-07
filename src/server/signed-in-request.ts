/* What the service's checks keep on each request they let through. Each file reading it imports this one, so a route
   compiled alone, as a test runs it, carries the same types. */
import type { CompanyWriteScopeOf, ReaderScopeOf, SignedIn } from '../db/scopes.js';

declare global {
  namespace Express {
    interface Locals {
      signedIn?: SignedIn;
      companyScope?: CompanyWriteScopeOf;
      readerScope?: ReaderScopeOf;
    }
  }
}

export {};
