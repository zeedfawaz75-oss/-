const DATABASE_NAME = "marib-offline";
const DATABASE_VERSION = 1;
const STORE_NAME = "records";
const FALLBACK_PREFIX = "marib:offline:fallback:";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PUBLIC_DATA_AGE = 30 * 24 * 60 * 60 * 1000;
export const OFFLINE_PUBLIC_SYNC_EVENT = "marib:offline-public-sync";

interface OfflineRecord {
  key: string;
  format: "marib-offline-record";
  version: 1;
  updatedAt: number;
  value: unknown;
}

let databasePromise: Promise<IDBDatabase> | null = null;

function isAllowedKey(key: string): boolean {
  if (key === "public:approved-shops" || key === "public:categories" || key === "favorites:guest") {
    return true;
  }
  const prefixes = ["favorites:user:", "favorites:pending:"];
  const prefix = prefixes.find((candidate) => key.startsWith(candidate));
  return prefix ? UUID_PATTERN.test(key.slice(prefix.length)) : false;
}

function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") {
    return Promise.reject(new Error("IndexedDB غير متاح."));
  }
  if (databasePromise) return databasePromise;

  const openingPromise = new Promise<IDBDatabase>((resolve, reject) => {
    let settled = false;
    let blockedTimeout: number | undefined;
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME, { keyPath: "key" });
      }
    };
    request.onsuccess = () => {
      const database = request.result;
      if (settled) {
        database.close();
        return;
      }
      settled = true;
      if (blockedTimeout !== undefined) window.clearTimeout(blockedTimeout);
      database.onversionchange = () => {
        database.close();
        databasePromise = null;
      };
      resolve(database);
    };
    request.onerror = () => {
      if (settled) return;
      settled = true;
      if (blockedTimeout !== undefined) window.clearTimeout(blockedTimeout);
      reject(request.error ?? new Error("تعذّر فتح مخزن البيانات المحلي."));
    };
    request.onblocked = () => {
      if (blockedTimeout !== undefined) return;
      blockedTimeout = window.setTimeout(() => {
        settled = true;
        reject(new Error("مخزن البيانات المحلي مشغول."));
      }, 5000);
    };
  }).catch((error: unknown) => {
    databasePromise = null;
    throw error;
  });

  databasePromise = openingPromise;
  return openingPromise;
}

function isOfflineRecord(value: unknown, key: string): value is OfflineRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<OfflineRecord>;
  return (
    record.key === key &&
    record.format === "marib-offline-record" &&
    record.version === 1 &&
    typeof record.updatedAt === "number" &&
    Number.isFinite(record.updatedAt) &&
    "value" in record
  );
}

function isFreshRecord(record: OfflineRecord): boolean {
  if (!record.key.startsWith("public:")) return true;
  const age = Date.now() - record.updatedAt;
  return age >= 0 && age <= MAX_PUBLIC_DATA_AGE;
}

function readFallback(key: string): OfflineRecord | null {
  try {
    const raw = localStorage.getItem(`${FALLBACK_PREFIX}${key}`);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (isOfflineRecord(parsed, key)) return parsed;
    localStorage.removeItem(`${FALLBACK_PREFIX}${key}`);
  } catch {
    return null;
  }
  return null;
}

async function readIndexedRecord(key: string): Promise<OfflineRecord | null> {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = database.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(key);
    request.onsuccess = () => {
      const record: unknown = request.result;
      resolve(isOfflineRecord(record, key) ? record : null);
    };
    request.onerror = () => reject(request.error ?? new Error("تعذّر قراءة البيانات المحلية."));
  });
}

async function writeIndexedRecord(record: OfflineRecord): Promise<void> {
  const database = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    transaction.objectStore(STORE_NAME).put(record);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error("تعذّر حفظ البيانات المحلية."));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error("أُلغي حفظ البيانات المحلية."));
  });
}

export async function getOfflineData<T>(key: string): Promise<T | null> {
  if (!isAllowedKey(key) || typeof window === "undefined") return null;
  try {
    const record = await readIndexedRecord(key);
    if (record) {
      if (isFreshRecord(record)) return record.value as T;
      await deleteOfflineData(key);
      return null;
    }
  } catch {
    // The localStorage fallback is used when IndexedDB is unavailable or blocked.
  }
  const fallback = readFallback(key);
  if (!fallback) return null;
  if (isFreshRecord(fallback)) return fallback.value as T;
  try {
    localStorage.removeItem(`${FALLBACK_PREFIX}${key}`);
  } catch {
    // Expired public data will not be returned even if browser storage is read-only.
  }
  return null;
}

export async function putOfflineData<T>(key: string, value: T): Promise<void> {
  if (!isAllowedKey(key)) throw new Error("نوع البيانات غير مسموح بحفظه دون اتصال.");
  if (typeof window === "undefined") return;
  const record: OfflineRecord = {
    key,
    format: "marib-offline-record",
    version: 1,
    updatedAt: Date.now(),
    value,
  };
  try {
    await writeIndexedRecord(record);
    return;
  } catch {
    try {
      localStorage.setItem(`${FALLBACK_PREFIX}${key}`, JSON.stringify(record));
    } catch (error) {
      throw new Error(error instanceof Error ? error.message : "تعذّر حفظ البيانات المحلية.");
    }
  }
}

export async function deleteOfflineData(key: string): Promise<void> {
  if (!isAllowedKey(key) || typeof window === "undefined") return;
  try {
    const database = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, "readwrite");
      transaction.objectStore(STORE_NAME).delete(key);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () =>
        reject(transaction.error ?? new Error("تعذّر حذف البيانات المحلية."));
      transaction.onabort = () =>
        reject(transaction.error ?? new Error("أُلغي حذف البيانات المحلية."));
    });
  } catch {
    // Remove the fallback even when the IndexedDB database cannot be opened.
  }
  try {
    localStorage.removeItem(`${FALLBACK_PREFIX}${key}`);
  } catch {
    // Storage cleanup is best effort when browser storage is unavailable.
  }
}
