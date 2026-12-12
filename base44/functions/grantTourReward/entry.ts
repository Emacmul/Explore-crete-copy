import { createClientFromRequest } from 'npm:@base44/sdk@0.8.40';
import { isAppAdmin } from '../../shared/appUserAuth.ts';
import { internalError } from '../../shared/internalError.ts';
import { maybeGrantTourReward } from '../../shared/tourReward.ts';

// Admin-only: re-run the third-purchase free-tour reward check for one customer.
//
// Normal fulfilment is automatic — the live Creem webhook calls the same shared logic after
// every recorded purchase, and publishTourVersion retries every pending reward when a new
// tour is published. This endpoint exists for support: to see why a customer's reward is
// still pending, and to retry it on demand. It is safe to call repeatedly: one reward per
// customer (see shared/tourReward.ts), so a repeat call can never issue a second free tour.
export default async function (req: Request): Promise<Response> {
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json().catch(() => ({}));
    if (!(await isAppAdmin(base44, body))) {
      return Response.json({ error: 'Forbidden' }, { status: 403 });
    }

    const email = String(body?.email || '').toLowerCase().trim();
    if (!email) return Response.json({ error: 'email is required' }, { status: 400 });

    const result = await maybeGrantTourReward(base44, email);
    return Response.json(result);
  } catch (error: any) {
    return internalError('grantTourReward', error);
  }
}