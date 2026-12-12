/**
 * The one way a backend function should answer an UNEXPECTED failure.
 *
 * Every function's outer catch used to hand the raw exception text straight back to the
 * caller — `{ error: error.message }` — which can carry internal SDK/library wording,
 * record ids, upstream endpoints and their status codes. That is reconnaissance material
 * for anyone probing the backend, and several of these endpoints (the tour catalogue, the
 * public releases feed, the UI translation overrides) are reachable with no login at all
 * (security review, 2026-12-12). Now the full error is logged server-side, where an admin
 * can read it in the function logs, and the caller only ever receives one stable, generic
 * message.
 *
 * A refusal the app itself DECIDED to show the user is not an unexpected failure — the
 * narrator-facing "you can't add waypoints here", for instance. Throw UserFacingError for
 * those: that wording is curated, carries no internals, and is passed through unchanged.
 */
export class UserFacingError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = 'UserFacingError';
    this.status = status;
  }
}

export function internalError(context: string, error: unknown): Response {
  if (error instanceof UserFacingError) {
    return Response.json({ error: error.message }, { status: error.status });
  }
  // Server-side only: the real cause, with the function name, for the logs.
  console.error(`[${context}] unexpected failure:`, error);
  return Response.json({ error: 'Something went wrong. Please try again.' }, { status: 500 });
}