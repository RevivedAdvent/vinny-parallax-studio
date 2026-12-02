import type { StoryProject } from './project.ts';

const database = 'storystudio-projects';
const store = 'projects';

async function projectRequest<T>(
  mode: IDBTransactionMode,
  request: (projects: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(database, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(store, { keyPath: 'id' });
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(store, mode);
      const operation = request(tx.objectStore(store));
      tx.oncomplete = () => resolve(operation.result);
      tx.onabort = () => reject(tx.error ?? new Error('Project storage transaction was interrupted.'));
    });
  } finally {
    db.close();
  }
}

export const readProjects = (): Promise<StoryProject[]> =>
  projectRequest('readonly', projects => projects.getAll());
export const readProject = (id: string): Promise<StoryProject | undefined> =>
  projectRequest('readonly', projects => projects.get(id));
export const writeProject = (project: StoryProject) =>
  projectRequest('readwrite', projects => projects.put(project));
export const deleteProject = (id: string) =>
  projectRequest('readwrite', projects => projects.delete(id));
