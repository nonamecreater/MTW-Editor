import type { McChart } from './types';

const DB_NAME = 'taiko_web_editor_db';
const STORE_NAME = 'session';
let idbPromise: Promise<IDBDatabase> | null = null;

export interface SavedSession {
  chart: McChart;
  chartName: string;
  savedAt: number;
  audioBlob: Blob | null;
  audioName: string | null;
  bgBlob: Blob | null;
  bgName: string | null;
}

function openDB(): Promise<IDBDatabase> {
  if (idbPromise) return idbPromise;
  idbPromise = new Promise((resolve, reject) => {
    if (!window.indexedDB) return reject(new Error('No IndexedDB'));
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_NAME)) {
        req.result.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return idbPromise;
}

export async function saveSessionToDB(payload: SavedSession): Promise<void> {
  const db = await openDB();
  await new Promise<void>((res, rej) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(payload, 'current');
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
  });
}

export async function loadSessionFromDB(): Promise<SavedSession | null> {
  try {
    const db = await openDB();
    return await new Promise<SavedSession | null>((res, rej) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get('current');
      req.onsuccess = () => res((req.result as SavedSession) || null);
      req.onerror = () => rej(req.error);
    });
  } catch {
    return null;
  }
}

export async function clearSessionDB(): Promise<void> {
  try {
    const db = await openDB();
    await new Promise<void>((res, rej) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete('current');
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
  } catch {
    // ignore
  }
}
