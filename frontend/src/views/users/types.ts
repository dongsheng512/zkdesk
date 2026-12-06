import {
  ActionDeviceResult,
  DeviceConfig,
  PullToMasterResponse,
  SyncUsersResponse,
} from '../../../bindings/zk_mac/internal/models';

export type PerspectiveKey = 'local' | 'diff' | 'device';
export type DrawerTabKey = 'profile' | 'devices';
export type DeviceMemoryAction = 'push' | 'pull' | 'delete';

export type PendingDrawerLeave =
  | { type: 'close' }
  | { type: 'switch'; pin: string; tab: DrawerTabKey }
  | { type: 'jump_device'; deviceId: string }
  | { type: 'perspective'; next: PerspectiveKey; targetDevId?: string }
  | { type: 'app_tab'; nextTab: string };

export interface DeviceStatSummary {
  present: number;
  notAssigned: number;
  push: number;
  pull: number;
  resigned: number;
  synced: number;
  diff: number;
  hasSnapshot: boolean;
}

export interface EditFormState {
  pin: string;
  name: string;
  password: string;
  privilege: number;
  enabled: boolean;
  card: string;
  department: string;
  workStatus: string;
  note: string;
  preserveCardIfEmpty: boolean;
  preservePwdIfEmpty: boolean;
  faceDataUrl: string;
  faceSourceInfo: string;
  pickedLocalFile: string;
}

export interface MultiPushModalState {
  pins: string[];
  allowScopeToggle: boolean;
  pushScope: 'pending' | 'all_active';
  pendingPins: string[];
  allActivePins: string[];
  targetDeviceIds: string[];
  syncInfo: boolean;
  syncFP: boolean;
  syncFace: boolean;
  preserveCard: boolean;
  preservePwd: boolean;
  result: SyncUsersResponse | null;
}

export interface MultiPullModalState {
  sourceDeviceIds: string[];
  pins: string[];
  pullAll: boolean;
  includeInfo: boolean;
  includeFP: boolean;
  includeFace: boolean;
  overwriteInfo: boolean;
  result: PullToMasterResponse | null;
}

export interface MultiDeleteModalState {
  pins: string[];
  targetDeviceIds: string[];
  result: ActionDeviceResult[] | null;
}

export interface ClearBioConfirmState {
  pin: string;
  target: 'fingerprints' | 'password' | 'face';
  label: string;
  device: DeviceConfig;
}

export function shortDeviceName(name: string): string {
  return name.replace(/\s*\([^)]*\)\s*$/, '').trim() || name;
}

export function privilegeLabel(priv: number): string {
  if (priv === 14) return '管理员';
  if (priv === 2) return '登记员';
  return '普通员工';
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
