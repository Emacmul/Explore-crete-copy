import { useEffect } from 'react';

/**
 * Switches on the dark back-end colour palette (the `.admin-theme` block in index.css)
 * for as long as the calling screen is open, and switches it off again when it closes.
 *
 * Why the whole page and not just the screen's own box: menus, drop-downs and dialogs are
 * drawn outside the screen's box (at the end of the page), so they would otherwise still
 * get the white customer-side colours. Added 2026-12-15 after Enda's "never use light on
 * light ever again" — used by the Admin and Narrator pages only.
 */
export default function useAdminTheme() {
  useEffect(() => {
    const root = document.documentElement;
    root.classList.add('admin-theme');
    return () => root.classList.remove('admin-theme');
  }, []);
}
