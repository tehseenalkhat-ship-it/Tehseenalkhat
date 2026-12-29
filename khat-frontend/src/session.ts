/**
 * Who is signed in, per browser window/tab. Two people (e.g. admin and student) can be signed in side by side.
 * - sessionStorage: this tab's own sign-in (always wins, survives a refresh).
 * - localStorage: the latest sign-in, used only as the starting point for a newly opened tab.
 * Signing out also signs out the same person's other tabs, so nothing stays open on a shared computer.
 */
const TOKEN_KEY = 'khat_token';
const USER_KEY = 'khat_user';
const SIGNED_OUT_KEY = 'khat_signed_out';

/** A new tab takes over the latest sign-in once; after that other tabs cannot change it. '' = signed out here. */
function adopt(): void {
  if (sessionStorage.getItem(TOKEN_KEY) !== null) return;
  const token = localStorage.getItem(TOKEN_KEY);
  const user = localStorage.getItem(USER_KEY);
  if (token && user) {
    sessionStorage.setItem(TOKEN_KEY, token);
    sessionStorage.setItem(USER_KEY, user);
  }
}

export function getToken(): string | null {
  adopt();
  return sessionStorage.getItem(TOKEN_KEY) || null;
}

export function getRawUser(): string | null {
  adopt();
  return sessionStorage.getItem(USER_KEY) || null;
}

export function storeSession(token: string, user: string): void {
  for (const store of [sessionStorage, localStorage]) {
    store.setItem(TOKEN_KEY, token);
    store.setItem(USER_KEY, user);
  }
}

const idOf = (raw: string | null): string | null => {
  try { return raw ? (JSON.parse(raw) as { id?: string }).id ?? null : null; } catch { return null; }
};

function forgetHere(): void {
  sessionStorage.setItem(TOKEN_KEY, '');
  sessionStorage.setItem(USER_KEY, '');
}

export function clearSession(): void {
  const id = idOf(getRawUser());
  // Someone else may have signed in from another window: leave their sign-in alone.
  if (!id || idOf(localStorage.getItem(USER_KEY)) === id) {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
  }
  forgetHere();
  if (id) localStorage.setItem(SIGNED_OUT_KEY, `${id}|${Date.now()}`); // tells the other tabs (storage event)
}

/** For the `storage` event: true when this tab's person just signed out in another tab (and is now signed out here too). */
export function signedOutElsewhere(key: string | null, value: string | null): boolean {
  const id = idOf(getRawUser());
  if (key !== SIGNED_OUT_KEY || !id || value?.split('|')[0] !== id) return false;
  forgetHere();
  return true;
}
