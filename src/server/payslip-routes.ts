import type express from 'express';
import { isCurrentPayslipPage, PAGE_OUT_OF_DATE, PAYSLIP_PAGE_HEADER } from 'vaults-core/core/payslip-page.js';
import { z } from 'zod';

import type { PayrollService } from '../core/payroll.js';
import type { RateLimiter } from '../core/rate-limit.js';

/** What the payslip routes are built from: the attempt limiter, the payroll, and the server's sign-in gate and error wrapper. */
export interface PayslipRouteParts {
  readonly limiter: RateLimiter;
  readonly payroll: PayrollService;
  readonly authed: express.RequestHandler;
  readonly wrap: (fn: express.RequestHandler) => express.RequestHandler;
  readonly context: (req: express.Request) => { ip: string | null; userAgent: string | null };
}

/** Mounts the payslip routes on `app`. */
export function payslipRoutes(app: express.Express, parts: PayslipRouteParts): void {
  const { limiter, payroll, authed, wrap, context } = parts;
  /* Every payslip of a company's month, to anybody signed in: no route takes a payslip key, so the payee's device
   * tries each slip and the service never learns which slip opened, or for whom. Nothing here writes down who asked. */
  /* Metered by where the request comes from, on top of the sign-in; a caller with no address is not counted. */
  const payslipsMetered = async (req: express.Request, res: express.Response): Promise<boolean> => {
    const from = context(req).ip;
    if (!from) return true;
    const decision = await limiter.record('payslips', from);
    if (decision.allowed) return true;
    res.setHeader('Retry-After', String(decision.retryAfterSeconds));
    res.status(429).json({
      error: `too many payslip requests from here. Try again in ${decision.retryAfterSeconds} seconds.`,
      retryAfterSeconds: decision.retryAfterSeconds
    });
    return false;
  };

  /* A page older than these routes is told to reload before the sign-in is checked, and is answered nothing else. */
  const currentPayslipPage: express.RequestHandler = (req, res, next) => {
    if (isCurrentPayslipPage(req.headers[PAYSLIP_PAGE_HEADER])) {
      next();
      return;
    }
    res.status(409).json({ code: 'payslip-page-out-of-date', error: PAGE_OUT_OF_DATE });
  };

  const companyLabel = z
    .string()
    .regex(/^co_[0-9a-f]{64}$/u, 'a company is named by its label: co_ and 64 lower-case hex');

  app.get(
    '/api/payslips',
    currentPayslipPage,
    authed,
    wrap(async (req, res) => {
      if (!(await payslipsMetered(req, res))) return;
      const company = companyLabel.parse(String(req.query.company ?? ''));
      const period = z
        .string()
        .regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/u, 'a month is written YYYY-MM')
        .parse(String(req.query.period ?? ''));
      res.json(await payroll.payslipsOf(company, period));
    })
  );

  /* A company's label with the account that carries it now, so a payee's wallet reads the label back from there. */
  app.get(
    '/api/payslips/addresses',
    currentPayslipPage,
    authed,
    wrap(async (req, res) => {
      if (!(await payslipsMetered(req, res))) return;
      const company = companyLabel.parse(String(req.query.company ?? ''));
      res.json({ companies: await payroll.payslipAddressesOf(company) });
    })
  );
}
