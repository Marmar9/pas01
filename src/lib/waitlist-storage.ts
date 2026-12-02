const KEY_PREFIX = "technikino:waitlist:";

export function loadWaitlistId(eventId: string): string | null {
  try {
    return window.localStorage.getItem(KEY_PREFIX + eventId);
  } catch {
    return null;
  }
}

export function storeWaitlistId(eventId: string, waitlistId: string): void {
  try {
    window.localStorage.setItem(KEY_PREFIX + eventId, waitlistId);
  } catch {
    // Storage may be unavailable (private mode); the link in the mail still works.
  }
}

export function clearWaitlistId(eventId: string): void {
  try {
    window.localStorage.removeItem(KEY_PREFIX + eventId);
  } catch {
    // Nothing to clear when storage is unavailable.
  }
}
