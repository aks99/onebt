import { TOUR_VERSION, type TourSeenHow, type TourSeenRecord, type TourStore } from "@/lib/tour/types";

// Versioned browser persistence for the Quick Tour.
// Three tiers: localStorage, sessionStorage, and a module-level memory Set.
// Property access and reads/writes are wrapped in try/catch because privacy modes can throw.
// Note: if both web storages are blocked, seen state lasts until the next full document reload.

export function tourKey(userId: string): string {
  return `obt-tour-v${TOUR_VERSION}-${userId}`;
}

const memorySeen = new Set<string>();

function readStorage(kind: "localStorage" | "sessionStorage"): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window[kind] ?? null;
  } catch {
    return null;
  }
}

function safeGet(storage: Storage | null, key: string): string | null {
  if (!storage) return null;
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(storage: Storage | null, key: string, value: string): void {
  if (!storage) return;
  try {
    storage.setItem(key, value);
  } catch {
    // Blocked or full storage never blocks other tiers.
  }
}

const SEEN_HOW: readonly TourSeenHow[] = ["opened", "completed", "skipped", "escaped", "route"];

// How a stored record says the tour was seen. null for anything that does not say (an older or foreign value).
export function seenHowOf(raw: string | null | undefined): TourSeenHow | null {
  if (!raw) return null;
  try {
    const how = (JSON.parse(raw) as { how?: unknown } | null)?.how;
    return typeof how === "string" && (SEEN_HOW as readonly string[]).includes(how) ? (how as TourSeenHow) : null;
  } catch {
    return null;
  }
}

export function browserTourStore(): TourStore {
  return {
    hasSeen(userId: string): boolean {
      const key = tourKey(userId);
      if (memorySeen.has(key)) return true;
      if (safeGet(readStorage("localStorage"), key) !== null) return true;
      if (safeGet(readStorage("sessionStorage"), key) !== null) return true;
      return false;
    },

    markSeen(userId: string, record: Omit<TourSeenRecord, "v">): void {
      const key = tourKey(userId);
      memorySeen.add(key);
      const payload = JSON.stringify({
        v: TOUR_VERSION,
        at: record.at,
        how: record.how,
        step: record.step,
      } satisfies TourSeenRecord);
      safeSet(readStorage("localStorage"), key, payload);
      safeSet(readStorage("sessionStorage"), key, payload);
    },

    subscribe(userId: string, onSeen: (how: TourSeenHow | null) => void): () => void {
      if (typeof window === "undefined") return () => {};
      const key = tourKey(userId);
      const handler = (event: StorageEvent) => {
        if (event.key !== key || event.newValue === null) return;
        const ls = readStorage("localStorage");
        if (ls && event.storageArea !== null && event.storageArea !== ls) return;
        memorySeen.add(key);
        onSeen(seenHowOf(event.newValue));
      };
      window.addEventListener("storage", handler);
      return () => window.removeEventListener("storage", handler);
    },
  };
}

export function memoryTourStore(initialSeen: string[] = []): TourStore {
  const seen = new Set<string>(initialSeen.map(tourKey));
  return {
    hasSeen(userId: string): boolean {
      return seen.has(tourKey(userId));
    },
    markSeen(userId: string): void {
      seen.add(tourKey(userId));
    },
    subscribe(): () => void {
      return () => {};
    },
  };
}

export function clearMemoryTourStoreForTests(): void {
  memorySeen.clear();
}
