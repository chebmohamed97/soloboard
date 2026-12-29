export type Claims = { sub?: string; sid?: string; iat?: number; exp?: number; name?: string; given_name?: string; family_name?: string; preferred_username?: string; email?: string };

// Only reads the token. Checking it is up to the server.
export function claimsOf(token = ''): Claims {
  try {
    const text = atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'));
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(text, c => c.charCodeAt(0)))) ?? {};
  } catch { return {}; }
}

// Whether a saved token can be used for at least another half a minute.
// timeSkew is how many seconds this device was ahead of the server when it got
// the token. A token from the future means that the clock was changed since.
export function isUsable(token: string | undefined, timeSkew: number | null | undefined, now = Date.now()): boolean {
  const { iat, exp } = claimsOf(token);
  if (typeof timeSkew !== 'number' || !iat || !exp) return false;
  const serverTime = now / 1000 - timeSkew;
  return serverTime > iat - 5 && serverTime < exp - 30;
}
