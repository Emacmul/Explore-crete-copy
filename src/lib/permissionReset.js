/**
 * Testing aid for the "two quick settings before you set off" permission card
 * (PermissionSetup.jsx).
 *
 * The card is deliberately shown only once per device, so once it has been answered or
 * dismissed there is no way to see it again — which makes it impossible to test. Opening
 * the app once with ?resetPermissions=1 on the end of the address wipes that memory and
 * forces the card to appear again.
 *
 * The request is captured here, at the very first moment the app boots, and remembered in
 * localStorage — because the address is not reliable afterwards: the WordPress login can
 * send the person through a redirect that drops the query string, the Enter splash sits
 * in front of the card, and an already-installed home-screen copy launches at its own
 * start URL. Capturing it up front means the card still appears in all of those cases.
 */

export const PERMISSIONS_DONE_KEY = 'explore_crete_permissions_setup_done';
const FORCE_KEY = 'explore_crete_force_permissions_setup';

/** Call once at app startup, before anything renders. */
export function capturePermissionResetRequest() {
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('resetPermissions') !== '1') return;

    localStorage.setItem(FORCE_KEY, '1');
    localStorage.removeItem(PERMISSIONS_DONE_KEY);

    // Tidy the address bar so a later reload behaves normally.
    params.delete('resetPermissions');
    const query = params.toString();
    window.history.replaceState(
      {},
      '',
      window.location.pathname + (query ? `?${query}` : '') + window.location.hash
    );
  } catch {
    // No storage or no URL access — nothing to capture, normal behaviour continues.
  }
}

/**
 * Event used to open the card on demand from inside the app (the "Device permissions"
 * link in the footer). This is the reliable path on a phone: no address bar to type into,
 * no query string for a login redirect or the Enter splash to drop, nothing to do with
 * any cached build.
 */
export const PERMISSIONS_OPEN_EVENT = 'explore-crete:open-permission-setup';

/** Opens the permission card right now, wherever it is mounted (see PermissionSetup). */
export function requestPermissionSetup() {
  window.dispatchEvent(new CustomEvent(PERMISSIONS_OPEN_EVENT));
}

/** True once, if a reset was requested. Clears the request as it reads it. */
export function consumePermissionResetRequest() {
  try {
    if (localStorage.getItem(FORCE_KEY) !== '1') return false;
    localStorage.removeItem(FORCE_KEY);
    return true;
  } catch {
    return false;
  }
}