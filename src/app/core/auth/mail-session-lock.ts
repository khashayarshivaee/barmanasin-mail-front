// Only the lease owner and expiry are stored. No account data or credentials.
const LOCK = 'barmanasin-mail-session-v2';

export async function serializeSession<T>(run: () => Promise<T>): Promise<T> {
  if (navigator.locks?.request) return navigator.locks.request(LOCK, run);
  // IndexedDB read/write transactions serialize lease acquisition across tabs.
  // Expiry exceeds the bounded bootstrap + mutation network deadlines.
  const owner = crypto.randomUUID();
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(LOCK, 1);
    open.onupgradeneeded = () => open.result.createObjectStore('leases');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  const lease = (release = false) => new Promise<boolean>((resolve, reject) => {
    const tx = db.transaction('leases', 'readwrite');
    const table = tx.objectStore('leases');
    const entry = table.get(LOCK);
    let acquired = false;
    entry.onsuccess = () => {
      if (release) {
        if (entry.result?.owner === owner) table.delete(LOCK);
      } else if (!entry.result || entry.result.until < Date.now()) {
        table.put({ owner, until: Date.now() + 60_000 }, LOCK);
        acquired = true;
      }
    };
    tx.oncomplete = () => resolve(acquired);
    tx.onabort = () => reject(tx.error);
  });
  try {
    const until = Date.now() + 30_000;
    while (!(await lease())) {
      if (Date.now() > until) throw new Error('Another tab is updating the session.');
      await new Promise(resolve => setTimeout(resolve, 120));
    }
    try { return await run(); } finally { await lease(true); }
  } finally { db.close(); }
}
