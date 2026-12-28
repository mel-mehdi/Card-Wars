import type { GameData } from '../engine/types';

/**
 * Game art and data belong to their original owners, so a hosted copy of this
 * site ships without them. Players add the files they imported themselves;
 * the files stay in this browser and are never uploaded.
 */
const DB = 'card-wars-files', STORE = 'files';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function run<T>(mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const t = db.transaction(STORE, mode), r = work(t.objectStore(STORE));
      t.oncomplete = () => resolve(r.result);
      t.onerror = t.onabort = () => reject(t.error);
    });
  } finally { db.close(); }
}

export type FileSet = Map<string, Blob>;
export const storedFiles = (): Promise<FileSet | undefined> => run<FileSet | undefined>('readonly', (s) => s.get('set'));
export const storeFiles = (files: FileSet): Promise<unknown> => run('readwrite', (s) => s.put(files, 'set'));
export const forgetFiles = (): Promise<unknown> => run('readwrite', (s) => s.delete('set'));

/** Checks a selection of files; throws an Error with a message for the player. */
export async function readSelection(list: Iterable<File>): Promise<FileSet> {
  const files: FileSet = new Map([...list].map((f) => [f.name, f]));
  const json = files.get('data.json');
  if (!json) throw new Error('data.json is not in your selection. Select every file in the game folder.');
  let data: GameData;
  try { data = JSON.parse(await json.text()) as GameData; } catch { throw new Error('data.json could not be read. Run the import again.'); }
  if (!Array.isArray(data?.atlases) || !Array.isArray(data.cards)) throw new Error('This data.json is not from the Card Wars importer.');
  const needed = data.atlases.map((a) => `${a}.webp`), missing = needed.filter((n) => !files.has(n));
  if (missing.length) throw new Error(`Also select ${missing.join(', ')}.`);
  return new Map(['data.json', ...needed].map((n) => [n, files.get(n)!]));
}
