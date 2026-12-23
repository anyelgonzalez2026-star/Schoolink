export type ResetEntry = { password: string; name: string; userId: string; createdAt: number };

/**
 * One-time temporary password display. Passwords are never placed in a URL or the database in clear text.
 * Entries expire after 10 minutes and are consumed on the first view.
 */
export const resetStore = new Map<string, ResetEntry>();
