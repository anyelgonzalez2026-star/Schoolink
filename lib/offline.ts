/**
 * Offline draft helpers.
 *
 * Docs already stores a local draft under `schoolink:doc-draft:<document id>`.
 * These helpers read that same queue for the status page and push a draft only
 * to the existing authorized Docs save endpoint. Supabase remains the source
 * of truth. No authenticated page or API response is cached by the service worker.
 */

export const OFFLINE_DRAFT_PREFIX = "schoolink:doc-draft:";

export type QueuedDraftData = {
  title: string;
  content: string;
  savedAt: number;
};

export type QueuedDraft = QueuedDraftData & {
  id: string;
  key: string;
};

export type StorageLike = Pick<Storage, "length" | "key" | "getItem" | "removeItem">;

export type DraftSyncResult = {
  id: string;
  title: string;
  status: "synced" | "failed" | "stale";
  message?: string;
};

export function draftStorageKey(documentId: string): string {
  return `${OFFLINE_DRAFT_PREFIX}${documentId}`;
}

export function documentIdFromKey(key: string | null): string | null {
  if (!key || !key.startsWith(OFFLINE_DRAFT_PREFIX)) return null;
  const id = key.slice(OFFLINE_DRAFT_PREFIX.length);
  return id && id.length <= 160 ? id : null;
}

export function parseQueuedDraft(raw: string | null): QueuedDraftData | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<QueuedDraftData>;
    if (typeof parsed.title !== "string" || typeof parsed.content !== "string") return null;
    if (typeof parsed.savedAt !== "number" || !Number.isFinite(parsed.savedAt) || parsed.savedAt <= 0) return null;
    if (parsed.title.length > 180 || parsed.content.length > 2_000_000) return null;
    return { title: parsed.title, content: parsed.content, savedAt: parsed.savedAt };
  } catch {
    return null;
  }
}

export function listQueuedDrafts(storage: StorageLike): QueuedDraft[] {
  const drafts: QueuedDraft[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    const id = documentIdFromKey(key);
    if (!key || !id) continue;
    const data = parseQueuedDraft(storage.getItem(key));
    if (data) drafts.push({ id, key, ...data });
  }
  return drafts.sort((a, b) => b.savedAt - a.savedAt);
}

/** Remove only the exact queued revision that was saved. A newer local edit stays queued. */
export function clearSyncedDraft(storage: StorageLike, documentId: string, expectedSavedAt: number): boolean {
  const key = draftStorageKey(documentId);
  const current = parseQueuedDraft(storage.getItem(key));
  if (!current || current.savedAt !== expectedSavedAt) return false;
  storage.removeItem(key);
  return true;
}

/**
 * Push each queued draft through the existing authorized Docs endpoint.
 * A non-2xx response keeps the draft on the device. A newer edit made while the
 * request was in flight also keeps the newer draft.
 */
export async function syncQueuedDrafts(
  storage: StorageLike,
  fetchImpl: typeof fetch = fetch,
  endpointFor: (documentId: string) => string = (documentId) => `/api/docs/${encodeURIComponent(documentId)}`
): Promise<DraftSyncResult[]> {
  const drafts = listQueuedDrafts(storage);
  const results: DraftSyncResult[] = [];
  for (const draft of drafts) {
    try {
      const response = await fetchImpl(endpointFor(draft.id), {
        method: "PUT",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: draft.title, content: draft.content }),
        cache: "no-store",
      });
      if (!response.ok) {
        results.push({
          id: draft.id,
          title: draft.title,
          status: "failed",
          message: response.status === 401 ? "Sign in again to sync this draft." : `Server returned ${response.status}.`,
        });
        continue;
      }
      const removed = clearSyncedDraft(storage, draft.id, draft.savedAt);
      results.push({
        id: draft.id,
        title: draft.title,
        status: removed ? "synced" : "stale",
        message: removed ? undefined : "A newer local edit is still queued.",
      });
    } catch (error) {
      results.push({
        id: draft.id,
        title: draft.title,
        status: "failed",
        message: error instanceof Error ? error.message : "The network request failed.",
      });
    }
  }
  return results;
}
