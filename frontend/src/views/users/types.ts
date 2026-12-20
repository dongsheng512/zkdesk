import {
  ActionDeviceResult,
  DeviceConfig,
  PullToMasterResponse,
  SyncUsersResponse,
} from '../../../bindings/zk_mac/internal/models';

export type PerspectiveKey = 'local' | 'sync';
export type DrawerTabKey = 'profile' | 'devices';
import type { DeviceMemoryAction } from '../../utils/deviceSelection';
export {
  isSameIdSet,
  loadLastDevices,
  saveLastDevices,
  shortDeviceName,
} from '../../utils/deviceSelection';
export type { DeviceMemoryAction };

export type PendingDrawerLeave =
  | { type: 'close' }
  | { type: 'switch'; pin: string; tab: DrawerTabKey }
  | { type: 'jump_device'; deviceId: string }
  | { type: 'sync_device'; deviceId: string }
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

export function privilegeLabel(priv: number): string {
  if (priv === 14) return '管理员';
  if (priv === 2) return '登记员';
  return '普通员工';
}
