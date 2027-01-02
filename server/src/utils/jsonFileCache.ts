import fs from 'fs';
import path from 'path';

export interface JsonFileCache<T> {
  read(): T;
  write(data: T): void;
  invalidate(): void;
}

/**
 * Lightweight mtime+size-aware JSON file cache.
 * Avoids repeated sync disk reads and JSON.parse() on unchanged files.
 * Callers MUST treat returned data as read-only and pass new/cloned values to write().
 */
export function createJsonFileCache<T>(
  filePath: string,
  fallback: () => T,
  options?: { chmodAfterWrite?: boolean }
): JsonFileCache<T> {
  const dir = path.dirname(filePath);
  let hasCache = false;
  let cachedValue: T | undefined;
  let cachedMtimeMs = -1;
  let cachedSize = -1;

  const ensureDir = () => {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
  };

  return {
    read(): T {
      let stat: fs.Stats;
      try {
        stat = fs.statSync(filePath);
      } catch {
        hasCache = false;
        cachedValue = undefined;
        cachedMtimeMs = -1;
        cachedSize = -1;
        return fallback();
      }

      if (hasCache && cachedMtimeMs === stat.mtimeMs && cachedSize === stat.size) {
        return cachedValue as T;
      }

      try {
        const raw = fs.readFileSync(filePath, 'utf8');
        const parsed = JSON.parse(raw) as T;
        cachedValue = parsed;
        cachedMtimeMs = stat.mtimeMs;
        cachedSize = stat.size;
        hasCache = true;
        return parsed;
      } catch {
        return fallback();
      }
    },

    write(data: T): void {
      ensureDir();
      const tmpPath = `${filePath}.tmp`;
      const serialized = JSON.stringify(data, null, 2);
      fs.writeFileSync(tmpPath, serialized, { mode: 0o600 });
      fs.renameSync(tmpPath, filePath);
      if (options?.chmodAfterWrite) {
        try {
          fs.chmodSync(filePath, 0o600);
        } catch {
          // ignore chmod failures on Windows
        }
      }
      try {
        const stat = fs.statSync(filePath);
        cachedValue = data;
        cachedMtimeMs = stat.mtimeMs;
        cachedSize = stat.size;
        hasCache = true;
      } catch {
        hasCache = false;
        cachedValue = undefined;
        cachedMtimeMs = -1;
        cachedSize = -1;
      }
    },

    invalidate(): void {
      hasCache = false;
      cachedValue = undefined;
      cachedMtimeMs = -1;
      cachedSize = -1;
    },
  };
}
