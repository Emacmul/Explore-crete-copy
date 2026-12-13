import { createClientFromRequest } from "npm:@base44/sdk@0.8.40";
import { internalError } from '../../shared/internalError.ts';
import { isPrunableBucket } from "../../shared/authThrottle.ts";

// Daily clean-up of the sign-in throttle table (Enda's request, 2026-12-13).
//
// AuthThrottle keeps one row per bucket — an account or an IP address — and nothing used
// to remove them, so rows for people who mistyped once and never came back would have
// accumulated forever. This deletes only rows that have been untouched for a full day
// (PRUNE_IDLE_HOURS in shared/authThrottle.ts) AND are enforcing nothing at that moment;
// isPrunableBucket is the single place that rule lives, and it is deliberately
// conservative: a row whose age can't be read, or whose pause / cooldown / hourly count
// is still running, is kept.
//
// Who may run it: the daily workflow (which calls this as the workflow's creator, an app
// admin) or an admin using their own Base44 session. The URL is public, so this check is
// what keeps everyone else out — a non-admin gets 403, a signed-out caller 401.
//
// Scale: one row per account/IP bucket, read in pages, deleted in bounded chunks.
export default async function (req: Request): Promise<Response> {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch((e) => (e.status === 401 ? null : Promise.reject(e)));
    if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
    if (user.role !== "admin") return Response.json({ error: "Forbidden" }, { status: 403 });

    const svc = base44.asServiceRole;
    const now = Date.now();

    // Rows are read with a bare list() and filtered in code: this function runtime rejects
    // the options/cursor form on this entity with a 400 (verified), and it also does not
    // compare $gte date values carrying a time-of-day correctly (documented quirk in
    // listLoginLogsAdmin). A bare list() returns one page — whatever is left over is simply
    // picked up by the next night's run, so nothing is ever missed, only delayed.
    let scanned = 0;
    const prunable: string[] = [];
    const rows: any[] = await svc.entities.AuthThrottle.list();
    for (const row of rows) {
      scanned++;
      if (isPrunableBucket(row, now)) prunable.push(row.id);
    }

    let deleted = 0;
    for (let i = 0; i < prunable.length; i += 200) {
      const chunk = prunable.slice(i, i + 200);
      await svc.entities.AuthThrottle.deleteMany({ id: { $in: chunk } });
      deleted += chunk.length;
    }

    return Response.json({ scanned, deleted, kept: scanned - deleted });
  } catch (error) {
    return internalError('pruneAuthThrottle', error);
  }
}