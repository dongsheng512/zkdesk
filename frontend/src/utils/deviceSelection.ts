export type DeviceMemoryAction =
  | 'push'
  | 'pull'
  | 'delete'
  | 'logs_pull'
  | 'face_upload'
  | 'face_sync'
  | 'face_delete'
  | 'face_batch';

export function shortDeviceName(name: string): string {
  return name.replace(/\s*\([^)]*\)\s*$/, '').trim() || name;
}

const STORAGE_PREFIX = 'zkdesk:last_devices:';

export function loadLastDevices(action: DeviceMemoryAction): string[] {
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${action}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is string => typeof id === 'string' && id.length > 0);
  } catch {
    return [];
  }
}

export function saveLastDevices(action: DeviceMemoryAction, deviceIds: string[]): void {
  if (deviceIds.length === 0) return;
  try {
    const unique = Array.from(new Set(deviceIds.filter((id) => typeof id === 'string' && id.length > 0)));
    if (unique.length > 0) {
      window.localStorage.setItem(`${STORAGE_PREFIX}${action}`, JSON.stringify(unique));
    }
  } catch {
    // ignore storage quota/availability errors
  }
}

export function isSameIdSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  if (setA.size !== b.length) return false;
  return b.every((id) => setA.has(id));
}
