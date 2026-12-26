import { useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Camera,
  CheckCircle2,
  ChevronDown,
  Database,
  Download,
  FileSpreadsheet,
  Fingerprint,
  FolderOpen,
  HardDriveDownload,
  HardDriveUpload,
  Layers,
  Pencil,
  Plug,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  DeviceConfig,
  DeviceStatus,
  MergedUserRow,
  UserMatrixResponse,
} from '../../bindings/zk_mac/internal/models';
import * as ZK from '../../bindings/zk_mac/internal/service/zkservice';
import { BulkActionBar } from './users/BulkActionBar';
import { DeviceActionModals } from './users/DeviceActionModals';
import { EmployeeDrawer, PendingDrawerLeave } from './users/EmployeeDrawer';
import { NewUserModal } from './users/NewUserModal';
import {
  ClearBioConfirmState,
  DeviceStatSummary,
  DrawerTabKey,
  EditFormState,
  MultiDeleteModalState,
  MultiPullModalState,
  MultiPushModalState,
  PerspectiveKey,
  privilegeLabel,
  saveLastDevices,
  shortDeviceName,
} from './users/types';

interface UsersViewProps {
  devices: DeviceConfig[];
  statuses: Record<string, DeviceStatus | undefined>;
  matrix: UserMatrixResponse;
  busy: boolean;
  topbarCenterEl: HTMLDivElement | null;
  topbarActionsEl: HTMLDivElement | null;
  initialDeviceNav?: { deviceId: string; seq: number } | null;
  pendingAppTab?: string | null;
  onDrawerDirtyChange?: (dirty: boolean) => void;
  onConfirmAppTabLeave?: (nextTab: string) => void;
  onCancelAppTabLeave?: () => void;
  onMatrixChange: (m: UserMatrixResponse) => void;
  onAuditChanged: () => void;
  onOpenDevicePopover: () => void;
  onNotify: (type: 'info' | 'success' | 'error', text: string) => void;
  setBusy: (v: boolean) => void;
}

export function UsersView({
  devices,
  statuses,
  matrix,
  busy,
  topbarCenterEl,
  topbarActionsEl,
  initialDeviceNav,
  pendingAppTab,
  onDrawerDirtyChange,
  onConfirmAppTabLeave,
  onCancelAppTabLeave,
  onMatrixChange,
  onAuditChanged,
  onOpenDevicePopover,
  onNotify,
  setBusy,
}: UsersViewProps) {
  const localToolsPopoverId = useId();
  const localToolsPopoverRef = useRef<HTMLDivElement | null>(null);

  const enabledDevices = useMemo(() => devices.filter((d) => d.enabled), [devices]);
  const connectedDevices = useMemo(
    () => enabledDevices.filter((d) => statuses[d.id]?.connected),
    [enabledDevices, statuses]
  );
  const connectedDeviceIds = useMemo(
    () => connectedDevices.map((d) => d.id),
    [connectedDevices]
  );

  // Default first screen: 'local' (Local Staff Master DB); 'sync' unifies all-device diff & single-device comparison
  const [perspective, setPerspective] = useState<PerspectiveKey>('local');
  const [syncDeviceId, setSyncDeviceId] = useState<string>('');

  useEffect(() => {
    if (syncDeviceId && !enabledDevices.some((d) => d.id === syncDeviceId)) {
      setSyncDeviceId('');
    }
  }, [enabledDevices, syncDeviceId]);

  const activeDevice = useMemo(
    () => (syncDeviceId ? enabledDevices.find((d) => d.id === syncDeviceId) || null : null),
    [enabledDevices, syncDeviceId]
  );

  // Filters
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [filterDept, setFilterDept] = useState('');
  const [localDeviceFilter, setLocalDeviceFilter] = useState<string>(''); // '' | '__unassigned__' | <devId>
  const [localFilter, setLocalFilter] = useState<'all' | 'active' | 'resigned' | 'no_face' | 'no_fp'>('all');
  const [diffFilter, setDiffFilter] = useState<'diff' | 'pull' | 'push' | 'resigned'>('diff');
  const [devFilter, setDevFilter] = useState<'present' | 'not_assigned' | 'diff' | 'pull' | 'push' | 'resigned'>('present');

  // Selection (cleared on perspective/filter change or global Esc)
  const [selectedPins, setSelectedPins] = useState<string[]>([]);
  const selectedPinSet = useMemo(() => new Set(selectedPins), [selectedPins]);

  useEffect(() => {
    setSelectedPins([]);
  }, [query, filterDept, localDeviceFilter, localFilter, diffFilter, syncDeviceId, devFilter]);

  useEffect(() => {
    if (initialDeviceNav?.deviceId) {
      setPerspective('sync');
      setSyncDeviceId(initialDeviceNav.deviceId);
      setDevFilter('present');
      setSelectedPins([]);
    }
  }, [initialDeviceNav]);

  useEffect(() => {
    const onEsc = () => setSelectedPins([]);
    window.addEventListener('zk:escape', onEsc);
    return () => window.removeEventListener('zk:escape', onEsc);
  }, []);

  // Inspector Drawer, New User Modal, & Device Action Modals
  const [inspectedPin, setInspectedPin] = useState<string | null>(null);
  const [drawerInitialTab, setDrawerInitialTab] = useState<DrawerTabKey>('profile');
  const [drawerTabSeq, setDrawerTabSeq] = useState(0);
  const [drawerDirty, setDrawerDirty] = useState(false);
  const [pendingLeave, setPendingLeave] = useState<PendingDrawerLeave | null>(null);
  const [newUserOpen, setNewUserOpen] = useState(false);

  const [pushModal, setPushModal] = useState<MultiPushModalState | null>(null);
  const [pullModal, setPullModal] = useState<MultiPullModalState | null>(null);
  const [deleteDevModal, setDeleteDevModal] = useState<MultiDeleteModalState | null>(null);
  const [deleteMasterPin, setDeleteMasterPin] = useState<string | null>(null);
  const [clearBioConfirm, setClearBioConfirm] = useState<ClearBioConfirmState | null>(null);
  const [memoryVersion, setMemoryVersion] = useState(0);
  const [dismissedScanHintDevs, setDismissedScanHintDevs] = useState<Record<string, boolean>>({});

  useEffect(() => {
    onDrawerDirtyChange?.(Boolean(inspectedPin && drawerDirty));
  }, [inspectedPin, drawerDirty, onDrawerDirtyChange]);

  useEffect(() => {
    return () => {
      onDrawerDirtyChange?.(false);
    };
  }, [onDrawerDirtyChange]);

  useEffect(() => {
    if (!pendingAppTab) return;
    if (inspectedPin && drawerDirty) {
      setPendingLeave({ type: 'app_tab', nextTab: pendingAppTab });
    } else {
      onConfirmAppTabLeave?.(pendingAppTab);
    }
  }, [pendingAppTab, inspectedPin, drawerDirty, onConfirmAppTabLeave]);

  const applyPerspective = (next: PerspectiveKey, targetDevId?: string) => {
    setPerspective(next);
    if (targetDevId !== undefined) {
      setSyncDeviceId(targetDevId);
      if (targetDevId !== '') {
        setDevFilter('present');
      }
    }
    setSelectedPins([]);
  };

  const switchPerspective = (next: PerspectiveKey, targetDevId?: string) => {
    if (next === perspective && (targetDevId === undefined || targetDevId === syncDeviceId)) {
      return;
    }
    if (inspectedPin && drawerDirty) {
      setPendingLeave({ type: 'perspective', next, targetDevId });
      return;
    }
    setPendingLeave(null);
    applyPerspective(next, targetDevId);
  };

  const executeLeave = (action: PendingDrawerLeave) => {
    setPendingLeave(null);
    setDrawerDirty(false);
    if (action.type === 'close') {
      setInspectedPin(null);
    } else if (action.type === 'switch') {
      setDrawerInitialTab(action.tab);
      setDrawerTabSeq((s) => s + 1);
      setInspectedPin(action.pin);
    } else if (action.type === 'jump_device') {
      setInspectedPin(null);
      applyPerspective('sync', action.deviceId);
    } else if (action.type === 'sync_device') {
      setInspectedPin(null);
      applySyncDevice(action.deviceId);
    } else if (action.type === 'perspective') {
      setInspectedPin(null);
      applyPerspective(action.next, action.targetDevId);
    } else if (action.type === 'app_tab') {
      setInspectedPin(null);
      onConfirmAppTabLeave?.(action.nextTab);
    }
  };

  const openInspector = (pin: string, tab: DrawerTabKey = 'profile') => {
    if (inspectedPin && pin !== inspectedPin && drawerDirty) {
      setPendingLeave({ type: 'switch', pin, tab });
      return;
    }
    setPendingLeave(null);
    setDrawerInitialTab(tab);
    setDrawerTabSeq((s) => s + 1);
    setInspectedPin(pin);
  };

  const requestCloseDrawer = () => {
    if (inspectedPin && drawerDirty) {
      setPendingLeave({ type: 'close' });
      return;
    }
    setPendingLeave(null);
    setInspectedPin(null);
  };

  const requestJumpToDeviceTab = (devId: string) => {
    if (inspectedPin && drawerDirty) {
      setPendingLeave({ type: 'jump_device', deviceId: devId });
      return;
    }
    setPendingLeave(null);
    setInspectedPin(null);
    applyPerspective('sync', devId);
  };

  // ==================== Per-Device Stats ====================
  const perDeviceStats = useMemo(() => {
    const map: Record<string, DeviceStatSummary> = {};
    for (const d of enabledDevices) {
      map[d.id] = { present: 0, notAssigned: 0, push: 0, pull: 0, resigned: 0, synced: 0, diff: 0, hasSnapshot: false };
    }
    for (const r of matrix.rows || []) {
      for (const d of enabledDevices) {
        const cell = r.devices?.[d.id];
        if (!cell) continue;
        const st = map[d.id];
        if (cell.syncStatus !== 'no_snapshot') st.hasSnapshot = true;
        if (cell.present) st.present++;
        if (!r.inMaster && !cell.present) continue;
        switch (cell.syncStatus) {
          case 'not_assigned':
            st.notAssigned++;
            break;
          case 'need_push':
            st.push++;
            st.diff++;
            break;
          case 'need_pull':
            st.pull++;
            st.diff++;
            break;
          case 'both':
            st.push++;
            st.pull++;
            st.diff++;
            break;
          case 'resigned_present':
            st.resigned++;
            st.diff++;
            break;
          case 'synced':
            st.synced++;
            break;
        }
      }
    }
    return map;
  }, [enabledDevices, matrix.rows]);

  const scannedDeviceCount = useMemo(
    () => enabledDevices.filter((d) => perDeviceStats[d.id]?.hasSnapshot).length,
    [enabledDevices, perDeviceStats]
  );

  const applySyncDevice = (nextDevId: string) => {
    if (!syncDeviceId && nextDevId) {
      if (diffFilter === 'pull' || diffFilter === 'push' || diffFilter === 'resigned') {
        setDevFilter(diffFilter);
      } else {
        setDevFilter((perDeviceStats[nextDevId]?.diff || 0) > 0 ? 'diff' : 'present');
      }
    }
    setSyncDeviceId(nextDevId);
    setSelectedPins([]);
  };

  const selectSyncDevice = (nextDevId: string) => {
    if (nextDevId === syncDeviceId) return;
    if (inspectedPin && drawerDirty) {
      setPendingLeave({ type: 'sync_device', deviceId: nextDevId });
      return;
    }
    setPendingLeave(null);
    setInspectedPin(null);
    applySyncDevice(nextDevId);
  };

  // ==================== Precomputed Row Search Index & Device Summary ====================
  const normalizedDeferredQuery = useMemo(
    () => deferredQuery.trim().toLowerCase(),
    [deferredQuery]
  );

  const rowMetaByPin = useMemo(() => {
    const map = new Map<
      string,
      {
        searchText: string;
        summary: {
          scanned: number;
          presentDevices: Array<{ dev: DeviceConfig; status: string; detail: string }>;
          diffDevices: Array<{ dev: DeviceConfig; status: string; detail: string; present: boolean }>;
        };
      }
    >();

    for (const row of matrix.rows || []) {
      const searchText = [
        row.pin,
        row.primaryName || '',
        row.department || '',
        row.card || '',
        row.profileNote || '',
      ]
        .join('\0')
        .toLowerCase();

      const presentDevices: Array<{ dev: DeviceConfig; status: string; detail: string }> = [];
      const diffDevices: Array<{ dev: DeviceConfig; status: string; detail: string; present: boolean }> = [];
      let scanned = 0;

      for (const d of enabledDevices) {
        const cell = row.devices?.[d.id];
        const st = cell?.syncStatus || 'no_snapshot';
        if (st === 'no_snapshot') continue;
        scanned++;

        const detail = (cell?.diffDetails || []).join('、');
        if (cell?.present) {
          presentDevices.push({ dev: d, status: st, detail });
        }
        if (st === 'need_push' || st === 'need_pull' || st === 'both' || st === 'resigned_present') {
          diffDevices.push({ dev: d, status: st, detail, present: !!cell?.present });
        }
      }

      map.set(row.pin, {
        searchText,
        summary: { scanned, presentDevices, diffDevices },
      });
    }
    return map;
  }, [matrix.rows, enabledDevices]);

  const emptyRowSummary = { scanned: 0, presentDevices: [], diffDevices: [] };

  // ==================== Filtering ====================
  const matchSearchAndDept = (r: MergedUserRow) => {
    if (filterDept && r.department !== filterDept) return false;
    if (!normalizedDeferredQuery) return true;
    const searchText = rowMetaByPin.get(r.pin)?.searchText;
    return searchText ? searchText.includes(normalizedDeferredQuery) : false;
  };

  const showDeptColumn = (matrix.departments || []).length > 0;
  const hasAnyNote = useMemo(
    () => (matrix.rows || []).some((r) => r.inMaster && !!(r.profileNote || '').trim()),
    [matrix.rows]
  );

  // 1. Local Master Directory rows
  const localAllRows = useMemo(
    () => (matrix.rows || []).filter((r) => r.inMaster),
    [matrix.rows]
  );

  const localStats = useMemo(() => {
    let active = 0;
    let resigned = 0;
    let noFace = 0;
    let noFp = 0;
    for (const r of localAllRows) {
      if (r.workStatus === 'resigned') resigned++;
      else active++;
      if (!r.hasLocalFace) noFace++;
      if ((r.masterFpCount || 0) === 0) noFp++;
    }
    return { total: localAllRows.length, active, resigned, noFace, noFp };
  }, [localAllRows]);

  const localFilteredRows = useMemo(() => {
    return localAllRows.filter((r) => {
      if (localFilter === 'active' && r.workStatus === 'resigned') return false;
      if (localFilter === 'resigned' && r.workStatus !== 'resigned') return false;
      if (localFilter === 'no_face' && r.hasLocalFace) return false;
      if (localFilter === 'no_fp' && (r.masterFpCount || 0) > 0) return false;
      if (localDeviceFilter === '__unassigned__') {
        if (enabledDevices.some((d) => r.devices?.[d.id]?.present)) return false;
      } else if (localDeviceFilter) {
        if (!r.devices?.[localDeviceFilter]?.present) return false;
      }
      return matchSearchAndDept(r);
    });
  }, [localAllRows, localFilter, localDeviceFilter, enabledDevices, filterDept, normalizedDeferredQuery, rowMetaByPin]);

  // 2a. All-devices aggregated reconciliation rows (sync view, '' selected)
  const diffFilteredRows = useMemo(() => {
    return (matrix.rows || []).filter((r) => {
      if (diffFilter === 'diff' && !r.hasDiff && !r.hasPendingPush && !r.hasPendingPull && !r.hasResignedInDev) {
        return false;
      }
      if (diffFilter === 'push' && !r.hasPendingPush) return false;
      if (diffFilter === 'pull' && !r.hasPendingPull) return false;
      if (diffFilter === 'resigned' && !r.hasResignedInDev) return false;
      return matchSearchAndDept(r);
    });
  }, [matrix.rows, diffFilter, filterDept, normalizedDeferredQuery, rowMetaByPin]);

  // 2b. Single-device roster & side-by-side comparison rows (sync view, specific device selected)
  const activeDevAllRows = useMemo(() => {
    if (!activeDevice) return [];
    return (matrix.rows || []).filter(
      (r) => r.inMaster || !!r.devices?.[activeDevice.id]?.present
    );
  }, [matrix.rows, activeDevice]);

  const activeDevFilteredRows = useMemo(() => {
    if (!activeDevice) return [];
    return activeDevAllRows.filter((r) => {
      const cell = r.devices?.[activeDevice.id];
      const st = cell?.syncStatus || 'no_snapshot';
      if (devFilter === 'present' && !cell?.present) return false;
      if (devFilter === 'not_assigned' && st !== 'not_assigned') return false;
      if (devFilter === 'diff' && st !== 'need_push' && st !== 'need_pull' && st !== 'both' && st !== 'resigned_present') {
        return false;
      }
      if (devFilter === 'push' && st !== 'need_push' && st !== 'both') return false;
      if (devFilter === 'pull' && st !== 'need_pull' && st !== 'both') return false;
      if (devFilter === 'resigned' && st !== 'resigned_present') return false;
      return matchSearchAndDept(r);
    });
  }, [activeDevAllRows, activeDevice, devFilter, filterDept, normalizedDeferredQuery, rowMetaByPin]);

  const inspectedRow = useMemo(
    () => (inspectedPin ? (matrix.rows || []).find((r) => r.pin === inspectedPin) || null : null),
    [inspectedPin, matrix.rows]
  );

  useEffect(() => {
    if (inspectedPin && !inspectedRow) {
      setInspectedPin(null);
    }
  }, [inspectedPin, inspectedRow]);

  // ==================== Hardware Connection & Scan ====================
  const ensureConnectedOrNotify = (ids: string[]): boolean => {
    const missing = ids
      .map((id) => enabledDevices.find((d) => d.id === id))
      .filter((d): d is DeviceConfig => !!d && !statuses[d.id]?.connected)
      .map((d) => shortDeviceName(d.name));
    if (missing.length > 0) {
      onNotify('error', `考勤机「${missing.join('、')}」尚未连接，请点击右上角设备胶囊连接后再操作`);
      return false;
    }
    return true;
  };

  const handleScanDevices = async (targets: string[]) => {
    const valid = targets.filter((id) => enabledDevices.some((d) => d.id === id));
    if (valid.length === 0) {
      onNotify('error', '请先点击右上角设备胶囊连接至少一台考勤机');
      return;
    }
    if (!ensureConnectedOrNotify(valid)) return;
    setBusy(true);
    try {
      const m = await ZK.RefreshUsers(valid, true);
      onMatrixChange(m);
      setSelectedPins([]);
      if (valid.length === 1) {
        const dev = enabledDevices.find((d) => d.id === valid[0]);
        const devCount = (m.rows || []).filter((r) => r.devices?.[valid[0]]?.present).length;
        onNotify(
          'success',
          `已刷新 ${dev ? shortDeviceName(dev.name) : valid[0]} 名单：机上 ${devCount} 人（本地主库 ${m.masterCount} 人）`
        );
      } else {
        onNotify(
          'success',
          `已刷新 ${valid.length} 台已连接考勤机名单：本地主库 ${m.masterCount} 人${m.diffUsers > 0 ? ` · ${m.diffUsers} 人有差异` : ''}`
        );
      }
    } catch (err: any) {
      ZK.GetUserMatrix()
        .then((latest) => {
          if (latest) onMatrixChange(latest);
        })
        .catch(() => {});
      onNotify('error', `扫描考勤机失败：${err?.message || err}`);
    } finally {
      setBusy(false);
    }
  };

  // ==================== Local Master Tools ====================
  const hideLocalToolsPopover = () => {
    try {
      (localToolsPopoverRef.current as (HTMLDivElement & { hidePopover?: () => void }) | null)?.hidePopover?.();
    } catch {
      // ignore if popover is already closed or unsupported
    }
  };

  const handleImportProfiles = async () => {
    hideLocalToolsPopover();
    try {
      const res = await ZK.ImportProfilesFromDialog();
      if (!res || !res.filePath) return;
      const m = await ZK.GetUserMatrix();
      onMatrixChange(m);
      onAuditChanged();
      onNotify('success', `已导入 ${res.imported} 条部门/离职档案（跳过 ${res.skipped} 行）`);
    } catch (err: any) {
      onNotify('error', `导入部门档案失败：${err?.message || err}`);
    }
  };

  const handleExportMasterExcel = async () => {
    hideLocalToolsPopover();
    try {
      const res = await ZK.ExportMasterUsersExcel();
      if (!res || !res.filePath) return;
      onAuditChanged();
      onNotify('success', `已导出本地人员花名册（${res.userCount} 人）到：${res.filePath}`);
    } catch (err: any) {
      onNotify('error', `导出 Excel 失败：${err?.message || err}`);
    }
  };

  const handleExportMasterBackup = async () => {
    hideLocalToolsPopover();
    try {
      const res = await ZK.ExportMasterUsersBackup();
      if (!res || !res.filePath) return;
      onAuditChanged();
      onNotify('success', `已备份本地人员主库（${res.userCount} 人）到：${res.filePath}`);
    } catch (err: any) {
      onNotify('error', `备份本地人员库失败：${err?.message || err}`);
    }
  };

  const handleImportMasterBackup = async () => {
    hideLocalToolsPopover();
    try {
      const res = await ZK.ImportMasterUsersBackup();
      if (!res || !res.filePath) return;
      const m = await ZK.GetUserMatrix();
      onMatrixChange(m);
      onAuditChanged();
      onNotify(
        'success',
        `已恢复本地人员主库（${res.userCount} 人）${res.backupPath ? '，原主库已自动快照备份' : ''}`
      );
    } catch (err: any) {
      onNotify('error', `恢复本地人员库失败：${err?.message || err}`);
    }
  };

  // ==================== Save Employee to Local Master (Drawer & New Modal) ====================
  const saveEditToLocal = async (form: EditFormState, openPushAfter: boolean): Promise<boolean> => {
    const pin = form.pin.trim();
    if (!pin) {
      onNotify('error', '请输入工号');
      return false;
    }
    setBusy(true);
    try {
      const updated = await ZK.SaveMasterUser({
        pin,
        name: form.name.trim(),
        password: form.password,
        privilege: form.privilege,
        enabled: form.enabled,
        card: form.card.trim(),
        department: form.department.trim(),
        workStatus: form.workStatus || 'active',
        note: form.note.trim(),
        preserveCardIfEmpty: form.preserveCardIfEmpty,
        preservePwdIfEmpty: form.preservePwdIfEmpty,
        localFaceFilePath: form.pickedLocalFile,
      });
      onMatrixChange(updated);
      onAuditChanged();
      if (openPushAfter && connectedDeviceIds.length > 0) {
        onNotify('info', `已保存工号 ${pin} 到本地主库，请手动选择要上传的考勤机`);
        setPushModal({
          pins: [pin],
          allowScopeToggle: false,
          pushScope: 'all_active',
          pendingPins: [],
          allActivePins: [pin],
          targetDeviceIds: [],
          syncInfo: true,
          syncFP: true,
          syncFace: true,
          preserveCard: true,
          preservePwd: true,
          result: null,
        });
      } else {
        onNotify('success', `已保存工号 ${pin} 到本地人员主库（自动 fsync + 滚动备份，未改动考勤机）`);
      }
      return true;
    } catch (err: any) {
      onNotify('error', `保存到本地主库失败：${err?.message || err}`);
      return false;
    } finally {
      setBusy(false);
    }
  };

  // ==================== Manual-Device Push / Pull / Delete Modals ====================
  const openMultiPushModal = (opts?: {
    pins?: string[];
    preselectDeviceIds?: string[];
    scopeDeviceIds?: string[];
    ignoreSelection?: boolean;
  }) => {
    if (connectedDeviceIds.length === 0) {
      onNotify('error', '当前没有已连接的考勤机，请点击右上角设备胶囊连接后再上传');
      return;
    }

    const masterSet = new Set(localAllRows.map((r) => r.pin));
    const sourcePins = opts?.pins && opts.pins.length > 0 ? opts.pins : opts?.ignoreSelection ? [] : selectedPins;
    const explicitPins = sourcePins.filter((p) => masterSet.has(p));

    if (sourcePins.length > 0 && explicitPins.length === 0) {
      onNotify('error', '所选人员均未入本地主库，请先从考勤机拉取');
      return;
    }

    const scopeIds = opts?.scopeDeviceIds && opts.scopeDeviceIds.length > 0 ? opts.scopeDeviceIds : null;
    const allActivePins = localAllRows.filter((r) => r.workStatus !== 'resigned').map((r) => r.pin);
    const pendingPins = localAllRows
      .filter((r) => {
        if (r.workStatus === 'resigned') return false;
        if (!scopeIds) return r.hasPendingPush;
        return scopeIds.some((id) => {
          const st = r.devices?.[id]?.syncStatus;
          return st === 'need_push' || st === 'both';
        });
      })
      .map((r) => r.pin);

    let pins = explicitPins;
    let allowScopeToggle = false;
    let pushScope: 'pending' | 'all_active' = 'all_active';

    if (pins.length === 0) {
      if (pendingPins.length > 0 && allActivePins.length > pendingPins.length) {
        allowScopeToggle = true;
        pushScope = 'pending';
        pins = pendingPins;
      } else {
        pins = allActivePins;
        pushScope = 'all_active';
      }
    }

    if (pins.length === 0) {
      onNotify('info', '本地主库中暂无可上传的在职员工，请先新增或从考勤机拉取');
      return;
    }

    const initialDevices = (opts?.preselectDeviceIds || []).filter((id) => connectedDeviceIds.includes(id));

    setPushModal({
      pins,
      allowScopeToggle,
      pushScope,
      pendingPins,
      allActivePins,
      targetDeviceIds: initialDevices,
      syncInfo: true,
      syncFP: true,
      syncFace: true,
      preserveCard: true,
      preservePwd: true,
      result: null,
    });
  };

  const handleConfirmMultiPush = async (overrideDeviceIds?: string[]) => {
    if (!pushModal) return;
    const rawTargets =
      overrideDeviceIds && overrideDeviceIds.length > 0 ? overrideDeviceIds : pushModal.targetDeviceIds;
    const targetIds = rawTargets.filter((id) => connectedDeviceIds.includes(id));
    if (targetIds.length === 0) {
      onNotify('error', '请手动勾选至少一台已连接的目标考勤机');
      return;
    }
    const pinsToPush = pushModal.allowScopeToggle
      ? pushModal.pushScope === 'pending'
        ? pushModal.pendingPins
        : pushModal.allActivePins
      : pushModal.pins;
    if (pinsToPush.length === 0) {
      onNotify('error', '当前没有可上传的员工');
      return;
    }
    if (!ensureConnectedOrNotify(targetIds)) return;

    if (overrideDeviceIds && overrideDeviceIds.length > 0) {
      setPushModal((cur) => (cur ? { ...cur, targetDeviceIds: targetIds, result: null } : null));
    } else {
      saveLastDevices('push', targetIds);
      setMemoryVersion((v) => v + 1);
    }

    setBusy(true);
    try {
      const res = await ZK.PushMasterToDevices({
        pins: pinsToPush,
        deviceIds: targetIds,
        syncInfo: pushModal.syncInfo,
        syncFp: pushModal.syncFP,
        syncFace: pushModal.syncFace,
        preserveCardIfEmpty: pushModal.preserveCard,
        preservePwdIfEmpty: pushModal.preservePwd,
      });
      setPushModal((cur) => (cur ? { ...cur, result: res } : null));
      onAuditChanged();
      const okDevs = (res.results || []).filter((r) => r.success).length;
      const totalDevs = (res.results || []).length;
      onNotify(
        okDevs === totalDevs ? 'success' : 'info',
        `上传完成：${res.readBundles} 人 → ${okDevs}/${totalDevs} 台考勤机成功`
      );
      setSelectedPins([]);
      try {
        const refreshed = await ZK.RefreshUsers(targetIds, true);
        onMatrixChange(refreshed);
      } catch (refreshErr: any) {
        onNotify('info', `上传已完成，但刷新考勤机名单失败，请稍后手动刷新：${refreshErr?.message || refreshErr}`);
      }
    } catch (err: any) {
      onNotify('error', `上传失败：${err?.message || err}`);
    } finally {
      setBusy(false);
    }
  };

  const openMultiPullModal = (opts?: {
    pins?: string[];
    preselectDeviceIds?: string[];
    forceAll?: boolean;
    ignoreSelection?: boolean;
  }) => {
    if (connectedDeviceIds.length === 0) {
      onNotify('error', '当前没有已连接的考勤机，请点击右上角设备胶囊连接后再拉取');
      return;
    }
    const explicitPins = opts?.forceAll
      ? []
      : opts?.pins && opts.pins.length > 0
        ? opts.pins
        : opts?.ignoreSelection
          ? []
          : selectedPins;
    const preselect = (opts?.preselectDeviceIds || []).filter((id) => connectedDeviceIds.includes(id));

    setPullModal({
      sourceDeviceIds: preselect,
      pins: explicitPins,
      pullAll: opts?.forceAll ? true : explicitPins.length === 0,
      includeInfo: true,
      includeFP: true,
      includeFace: true,
      overwriteInfo: false,
      result: null,
    });
  };

  const handleConfirmMultiPull = async () => {
    if (!pullModal) return;
    if (pullModal.sourceDeviceIds.length === 0) {
      onNotify('error', '请手动勾选至少一台已连接的来源考勤机');
      return;
    }
    if (!ensureConnectedOrNotify(pullModal.sourceDeviceIds)) return;

    saveLastDevices('pull', pullModal.sourceDeviceIds);
    setMemoryVersion((v) => v + 1);

    setBusy(true);
    try {
      const res = await ZK.PullDevicesToMaster({
        deviceIds: pullModal.sourceDeviceIds,
        pins: pullModal.pullAll ? [] : pullModal.pins,
        includeInfo: pullModal.includeInfo,
        includeFp: pullModal.includeFP,
        includeFace: pullModal.includeFace,
        overwriteExistingInfo: pullModal.overwriteInfo,
      });
      setPullModal((cur) => (cur ? { ...cur, result: res } : null));
      onAuditChanged();
      setSelectedPins([]);
      onNotify(
        (res.errors || []).length === 0 ? 'success' : 'info',
        `已从 ${pullModal.sourceDeviceIds.length} 台考勤机拉取到本地主库：处理 ${res.totalProcessed} 人（新增 ${res.created} · 更新 ${res.updated} · 指纹 ${res.fpsAbsorbed} 枚 · 人脸 ${res.facesAbsorbed} 张）`
      );
      try {
        const refreshed = await ZK.RefreshUsers(pullModal.sourceDeviceIds, true);
        onMatrixChange(refreshed);
      } catch (refreshErr: any) {
        onNotify('info', `拉取已完成，但刷新考勤机名单失败，请稍后手动刷新：${refreshErr?.message || refreshErr}`);
      }
    } catch (err: any) {
      onNotify('error', `拉取到本地主库失败：${err?.message || err}`);
    } finally {
      setBusy(false);
    }
  };

  const openMultiDeleteModal = (opts?: {
    pins?: string[];
    preselectDeviceIds?: string[];
    scopeDeviceIds?: string[];
    ignoreSelection?: boolean;
  }) => {
    if (connectedDeviceIds.length === 0) {
      onNotify('error', '当前没有已连接的考勤机，请点击右上角设备胶囊连接后再移除');
      return;
    }

    let pins = opts?.pins && opts.pins.length > 0 ? opts.pins : opts?.ignoreSelection ? [] : selectedPins;
    if (pins.length === 0) {
      const scopeIds = opts?.scopeDeviceIds && opts.scopeDeviceIds.length > 0 ? opts.scopeDeviceIds : null;
      pins = (matrix.rows || [])
        .filter((r) =>
          scopeIds
            ? scopeIds.some((id) => r.devices?.[id]?.syncStatus === 'resigned_present')
            : r.hasResignedInDev
        )
        .map((r) => r.pin);
    }
    if (pins.length === 0) {
      onNotify('info', '暂无可从考勤机清理的离职残留员工，请先勾选人员');
      return;
    }

    const preselect = (opts?.preselectDeviceIds || []).filter((id) => connectedDeviceIds.includes(id));

    setDeleteDevModal({
      pins,
      targetDeviceIds: preselect,
      result: null,
    });
  };

  const handleConfirmMultiDelete = async (overrideDeviceIds?: string[]) => {
    if (!deleteDevModal) return;
    const rawTargets =
      overrideDeviceIds && overrideDeviceIds.length > 0 ? overrideDeviceIds : deleteDevModal.targetDeviceIds;
    const targetIds = rawTargets.filter((id) => connectedDeviceIds.includes(id));
    if (targetIds.length === 0) {
      onNotify('error', '请手动勾选至少一台已连接的考勤机');
      return;
    }
    if (!ensureConnectedOrNotify(targetIds)) return;

    if (overrideDeviceIds && overrideDeviceIds.length > 0) {
      setDeleteDevModal((cur) => (cur ? { ...cur, targetDeviceIds: targetIds, result: null } : null));
    } else {
      saveLastDevices('delete', targetIds);
      setMemoryVersion((v) => v + 1);
    }

    setBusy(true);
    try {
      const res = await ZK.DeleteUsers({
        pins: deleteDevModal.pins,
        deviceIds: targetIds,
      });
      onAuditChanged();
      const list = res || [];
      const okCnt = list.filter((r) => r.ok).length;
      onNotify(
        okCnt === targetIds.length ? 'success' : 'info',
        `已从 ${okCnt}/${targetIds.length} 台考勤机移除 ${deleteDevModal.pins.length} 人（本地主库已保留）`
      );
      setSelectedPins([]);
      if (okCnt === targetIds.length) {
        setDeleteDevModal(null);
      } else {
        setDeleteDevModal((cur) => (cur ? { ...cur, result: list } : null));
      }
      try {
        const refreshed = await ZK.RefreshUsers(targetIds, true);
        onMatrixChange(refreshed);
      } catch (refreshErr: any) {
        onNotify('info', `移除操作已完成，但刷新考勤机名单失败，请稍后手动刷新：${refreshErr?.message || refreshErr}`);
      }
    } catch (err: any) {
      onNotify('error', `移除失败：${err?.message || err}`);
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmDeleteMaster = async () => {
    if (!deleteMasterPin) return;
    setBusy(true);
    try {
      const m = await ZK.DeleteMasterUser(deleteMasterPin);
      onMatrixChange(m);
      onAuditChanged();
      onNotify('info', `已从本地主库移除工号 ${deleteMasterPin}（已自动备份，不影响考勤机）`);
      setDeleteMasterPin(null);
    } catch (err: any) {
      onNotify('error', `移除失败：${err?.message || err}`);
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmClearBio = async () => {
    if (!clearBioConfirm) return;
    setBusy(true);
    try {
      const res = await ZK.ClearUserBiometric({
        pin: clearBioConfirm.pin,
        target: clearBioConfirm.target,
        deviceIds: [clearBioConfirm.device.id],
      });
      onAuditChanged();
      const ok = Boolean(res?.[0]?.ok);
      if (ok) {
        onNotify(
          'success',
          `已清空工号 ${clearBioConfirm.pin} 在 ${shortDeviceName(clearBioConfirm.device.name)} 上的${clearBioConfirm.label}`
        );
      } else {
        onNotify('error', `清理失败：${res?.[0]?.error || '设备未确认清理'}`);
      }
      const devId = clearBioConfirm.device.id;
      setClearBioConfirm(null);
      try {
        const refreshed = await ZK.RefreshUsers([devId], true);
        onMatrixChange(refreshed);
      } catch (refreshErr: any) {
        onNotify('info', `清理操作已完成，但刷新考勤机名单失败，请稍后手动刷新：${refreshErr?.message || refreshErr}`);
      }
    } catch (err: any) {
      onNotify('error', `清理失败：${err?.message || err}`);
    } finally {
      setBusy(false);
    }
  };

  // ==================== Checkbox Selection Helpers ====================
  const toggleSelect = (pin: string) => {
    setSelectedPins((prev) => (prev.includes(pin) ? prev.filter((p) => p !== pin) : [...prev, pin]));
  };

  const toggleSelectAll = (rows: MergedUserRow[]) => {
    const visible = rows.map((r) => r.pin);
    const visibleSet = new Set(visible);
    const allSelected = visible.length > 0 && visible.every((p) => selectedPinSet.has(p));
    if (allSelected) {
      setSelectedPins((prev) => prev.filter((p) => !visibleSet.has(p)));
    } else {
      setSelectedPins((prev) => Array.from(new Set([...prev, ...visible])));
    }
  };

  const handleRowKeyDown = (e: React.KeyboardEvent<HTMLTableRowElement>, action: () => void) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      action();
    }
  };

  const hasSyncFilters =
    Boolean(query.trim()) ||
    Boolean(filterDept) ||
    (activeDevice ? devFilter !== 'present' : diffFilter !== 'diff');

  const resetSyncFilters = () => {
    setQuery('');
    setFilterDept('');
    if (activeDevice) {
      setDevFilter('present');
    } else {
      setDiffFilter('diff');
    }
    setSelectedPins([]);
  };

  const activeStats = activeDevice ? perDeviceStats[activeDevice.id] : null;
  const activeConnected = activeDevice ? !!statuses[activeDevice.id]?.connected : false;
  const bulkPreselectDevices = perspective === 'sync' && activeDevice ? [activeDevice.id] : [];

  return (
    <>
      {/* ==================== Topbar Portals (Unified Toolbar) ==================== */}
      {topbarCenterEl &&
        createPortal(
          <div className="topbar-segmented" role="tablist" aria-label="人员管理视角切换">
            <button
              type="button"
              role="tab"
              aria-selected={perspective === 'local'}
              className={perspective === 'local' ? 'active' : ''}
              onClick={() => switchPerspective('local')}
            >
              <Database size={13} />
              本地人员库
              <span className="topbar-tab-count">{matrix.masterCount || 0}</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={perspective === 'sync'}
              className={perspective === 'sync' ? 'active' : ''}
              onClick={() => switchPerspective('sync')}
            >
              <Layers size={13} />
              考勤机比对
              {(matrix.diffUsers || 0) > 0 && (
                <span className="topbar-tab-count warn">{matrix.diffUsers}</span>
              )}
            </button>
          </div>,
          topbarCenterEl
        )}

      {topbarActionsEl &&
        createPortal(
          <>
            {perspective === 'local' && (
              <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => setNewUserOpen(true)}>
                <UserPlus size={13} /> 新增员工
              </button>
            )}
            {perspective === 'sync' &&
              (activeDevice ? (
                activeConnected ? (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={busy}
                    onClick={() => handleScanDevices([activeDevice.id])}
                  >
                    <RefreshCw size={13} className={busy ? 'spin' : ''} /> 刷新本机
                  </button>
                ) : (
                  <button type="button" className="btn btn-primary btn-sm" onClick={onOpenDevicePopover}>
                    <Plug size={13} /> 连接考勤机 <ChevronDown size={12} />
                  </button>
                )
              ) : connectedDeviceIds.length === 0 ? (
                <button type="button" className="btn btn-primary btn-sm" onClick={onOpenDevicePopover}>
                  <Plug size={13} /> 连接考勤机 <ChevronDown size={12} />
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={busy}
                  onClick={() => handleScanDevices(connectedDeviceIds)}
                >
                  <RefreshCw size={13} className={busy ? 'spin' : ''} />
                  刷新已连接 ({connectedDeviceIds.length})
                </button>
              ))}
          </>,
          topbarActionsEl
        )}

      {/* ==================== TAB 1 (DEFAULT): 本地人员库 ==================== */}
      {perspective === 'local' && (
        <>
          <div className="card logs-control-card">
            <div className="logs-control-row">
              <div className="toolbar-row" style={{ gap: 6 }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy || connectedDeviceIds.length === 0}
                  onClick={() => openMultiPullModal({ forceAll: true })}
                  title={
                    connectedDeviceIds.length === 0
                      ? '请点击右上角设备胶囊连接至少一台考勤机'
                      : '手动选择考勤机，将机上人员资料、指纹与人脸拉取到本地主库（只读不改机器）'
                  }
                >
                  <ArrowDownToLine size={13} /> 从考勤机拉取
                </button>

                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy || connectedDeviceIds.length === 0 || localStats.active === 0}
                  onClick={() => openMultiPushModal({ ignoreSelection: true })}
                  title={
                    connectedDeviceIds.length === 0
                      ? '请点击右上角设备胶囊连接至少一台考勤机'
                      : '手动选择目标考勤机，批量上传待更新或全部本地在职员工'
                  }
                >
                  <ArrowUpFromLine size={13} /> 上传到考勤机
                </button>

                {(matrix.resignedInDev || 0) > 0 && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    style={{ color: 'var(--danger)' }}
                    disabled={busy || connectedDeviceIds.length === 0}
                    onClick={() => openMultiDeleteModal({ ignoreSelection: true })}
                    title="一键选择考勤机清理所有已离职但在设备残留的人员（保留本地主库）"
                  >
                    <Trash2 size={13} /> 清理离职残留 ({matrix.resignedInDev})
                  </button>
                )}
              </div>

              <div className="toolbar-row" style={{ gap: 6, flexShrink: 0 }}>
                {connectedDeviceIds.length === 0 ? (
                  localStats.total > 0 && (
                    <button type="button" className="btn btn-sm" onClick={onOpenDevicePopover}>
                      <Plug size={13} /> 连接考勤机 <ChevronDown size={12} />
                    </button>
                  )
                ) : (
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy}
                    onClick={() => handleScanDevices(connectedDeviceIds)}
                    title="只读刷新已连接考勤机的名单快照，更新下方「所在考勤机」分布"
                  >
                    <RefreshCw size={13} className={busy ? 'spin' : ''} /> 刷新设备名单 ({connectedDeviceIds.length})
                  </button>
                )}

                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy}
                  {...({ popoverTarget: localToolsPopoverId } as Record<string, string>)}
                >
                  <SlidersHorizontal size={13} /> 导入 / 备份 <ChevronDown size={13} />
                </button>

                <div
                  id={localToolsPopoverId}
                  ref={localToolsPopoverRef}
                  {...({ popover: 'auto' } as Record<string, string>)}
                  className="export-popover"
                  style={{ minWidth: 200 }}
                >
                  <button type="button" className="export-popover-item" onClick={handleImportProfiles}>
                    <FileSpreadsheet size={14} />
                    <span>导入部门 / 离职表</span>
                    <span className="export-popover-sub">XLSX/CSV</span>
                  </button>
                  <button
                    type="button"
                    className="export-popover-item"
                    disabled={localStats.total === 0}
                    onClick={handleExportMasterExcel}
                  >
                    <Download size={14} />
                    <span>导出本地花名册</span>
                    <span className="export-popover-sub">Excel</span>
                  </button>
                  <div className="export-popover-divider" />
                  <button
                    type="button"
                    className="export-popover-item"
                    disabled={localStats.total === 0}
                    onClick={handleExportMasterBackup}
                  >
                    <HardDriveDownload size={14} />
                    <span>备份本地主库</span>
                    <span className="export-popover-sub">JSON</span>
                  </button>
                  <button type="button" className="export-popover-item" onClick={handleImportMasterBackup}>
                    <HardDriveUpload size={14} />
                    <span>从备份恢复主库</span>
                    <span className="export-popover-sub">JSON</span>
                  </button>
                  <div className="export-popover-divider" />
                  <button
                    type="button"
                    className="export-popover-item"
                    onClick={() => {
                      hideLocalToolsPopover();
                      void ZK.OpenDataDirectory();
                    }}
                  >
                    <FolderOpen size={14} />
                    <span>打开本地数据目录</span>
                  </button>
                </div>
              </div>
            </div>

            <div className="logs-control-row">
              <div className="toolbar-row" style={{ flex: 1 }}>
                <div className="search-box">
                  <Search size={14} />
                  <input
                    data-view-search="true"
                    className="input"
                    placeholder="搜索工号 / 姓名 / 部门 / 卡号 / 备注..."
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                  {query && (
                    <button
                      type="button"
                      className="search-clear-btn"
                      aria-label="清空搜索"
                      title="清空搜索"
                      onClick={() => setQuery('')}
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>

                <select
                  className="select"
                  aria-label="按所在考勤机筛选"
                  value={localDeviceFilter}
                  onChange={(e) => setLocalDeviceFilter(e.target.value)}
                >
                  <option value="">全部考勤机范围</option>
                  {enabledDevices.map((d) => {
                    const st = perDeviceStats[d.id];
                    return (
                      <option key={d.id} value={d.id}>
                        仅看在「{shortDeviceName(d.name)}」({st?.hasSnapshot ? `${st.present}人` : '未扫描'})
                      </option>
                    );
                  })}
                  <option value="__unassigned__">暂未分配到任何已扫描考勤机</option>
                </select>

                <div className="segmented" role="group" aria-label="本地人员库筛选">
                  <button type="button" className={localFilter === 'all' ? 'active' : ''} onClick={() => setLocalFilter('all')}>
                    全部 ({localStats.total})
                  </button>
                  <button type="button" className={localFilter === 'active' ? 'active' : ''} onClick={() => setLocalFilter('active')}>
                    在职 ({localStats.active})
                  </button>
                  <button type="button" className={localFilter === 'resigned' ? 'active' : ''} onClick={() => setLocalFilter('resigned')}>
                    离职 ({localStats.resigned})
                  </button>
                  <button type="button" className={localFilter === 'no_face' ? 'active' : ''} onClick={() => setLocalFilter('no_face')}>
                    缺人脸 ({localStats.noFace})
                  </button>
                  <button type="button" className={localFilter === 'no_fp' ? 'active' : ''} onClick={() => setLocalFilter('no_fp')}>
                    缺指纹 ({localStats.noFp})
                  </button>
                </div>

                {showDeptColumn && (
                  <select className="select" aria-label="按部门筛选" value={filterDept} onChange={(e) => setFilterDept(e.target.value)}>
                    <option value="">全部部门</option>
                    {(matrix.departments || []).map((dept) => (
                      <option key={dept} value={dept}>{dept}</option>
                    ))}
                  </select>
                )}

                <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--text-muted)' }}>
                  显示 <strong style={{ color: 'var(--text-primary)' }}>{localFilteredRows.length}</strong> 人
                </span>
              </div>
            </div>
          </div>

          <div className="table-card">
            {localFilteredRows.length === 0 ? (
              <div className="empty-state">
                <Database size={34} />
                <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>
                  {localStats.total === 0 ? '本地人员主库为空' : '没有符合条件的本地人员'}
                </div>
                <div style={{ fontSize: 12.5 }}>
                  {localStats.total === 0
                    ? '你可以直接新增员工，或点击「从考勤机拉取」选择指定考勤机导入本地人员库。'
                    : '请调整搜索词、所在考勤机或筛选标签。'}
                </div>
                {localStats.total === 0 && (
                  <div className="toolbar-row" style={{ marginTop: 4 }}>
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => setNewUserOpen(true)}>
                      <UserPlus size={13} /> 新增员工
                    </button>
                    {connectedDeviceIds.length > 0 ? (
                      <button type="button" className="btn btn-sm" onClick={() => openMultiPullModal({ forceAll: true })}>
                        <ArrowDownToLine size={13} /> 从考勤机拉取建库
                      </button>
                    ) : (
                      <button type="button" className="btn btn-sm" onClick={onOpenDevicePopover}>
                        <Plug size={13} /> 连接考勤机 <ChevronDown size={12} />
                      </button>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div
                tabIndex={0}
                role="region"
                aria-label="本地人员主库列表"
                className={`table-wrapper ${selectedPins.length > 0 ? 'has-bulk-bar' : ''}`}
              >
                <table className="data-table">
                  <thead>
                    <tr>
                      <th style={{ width: 34 }}>
                        <input
                          type="checkbox"
                          aria-label="全选当前列表"
                          checked={
                            localFilteredRows.length > 0 &&
                            localFilteredRows.every((r) => selectedPinSet.has(r.pin))
                          }
                          onChange={() => toggleSelectAll(localFilteredRows)}
                        />
                      </th>
                      <th className="cell-nowrap" style={{ width: 72 }}>工号</th>
                      <th className="cell-nowrap" style={{ minWidth: 118 }}>姓名</th>
                      {showDeptColumn && <th className="cell-nowrap" style={{ width: 112 }}>部门</th>}
                      <th className="cell-nowrap" style={{ width: 72 }}>状态</th>
                      <th className="cell-nowrap" style={{ minWidth: 160 }}>本地生物资产</th>
                      <th className="cell-nowrap" style={{ minWidth: 210 }}>所在考勤机</th>
                      {hasAnyNote && <th style={{ minWidth: 120 }}>备注</th>}
                      <th className="cell-nowrap" style={{ width: 108 }}>最后更新</th>
                      <th className="cell-nowrap" style={{ width: 108, textAlign: 'right' }}>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {localFilteredRows.map((row) => {
                      const sum = rowMetaByPin.get(row.pin)?.summary || emptyRowSummary;
                      const visibleDevs = sum.presentDevices.slice(0, 3);
                      const moreCount = sum.presentDevices.length > 3 ? sum.presentDevices.length - 3 : 0;
                      const isInspected = inspectedPin === row.pin;
                      return (
                        <tr
                          key={row.pin}
                          tabIndex={0}
                          className={`row-clickable ${isInspected ? 'row-inspected' : ''}`}
                          onClick={() => openInspector(row.pin, 'profile')}
                          onKeyDown={(e) => handleRowKeyDown(e, () => openInspector(row.pin, 'profile'))}
                        >
                          <td onClick={(e) => e.stopPropagation()}>
                            <input
                              type="checkbox"
                              aria-label={`勾选工号 ${row.pin}`}
                              checked={selectedPinSet.has(row.pin)}
                              onChange={() => toggleSelect(row.pin)}
                            />
                          </td>
                          <td className="mono cell-nowrap" style={{ fontWeight: 600 }}>{row.pin}</td>
                          <td className="cell-nowrap">
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                              <span style={{ fontWeight: 600 }}>
                                {row.primaryName || <span style={{ color: 'var(--text-muted)' }}>（无姓名）</span>}
                              </span>
                              {row.privilege === 14 && <span className="badge badge-warn">管理员</span>}
                              {row.card && <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>卡:{row.card}</span>}
                            </div>
                          </td>
                          {showDeptColumn && (
                            <td className="cell-nowrap" style={{ color: 'var(--text-secondary)' }}>
                              {row.department || <span style={{ color: 'var(--text-muted)' }}>—</span>}
                            </td>
                          )}
                          <td className="cell-nowrap">
                            {row.workStatus === 'resigned' ? (
                              <span className="badge badge-danger">离职</span>
                            ) : (
                              <span className="status-plain ok">
                                <span className="status-plain-dot" /> 在职
                              </span>
                            )}
                          </td>
                          <td className="cell-nowrap">
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10, fontSize: 12 }}>
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, color: row.hasLocalFace ? 'var(--accent)' : 'var(--text-muted)' }}>
                                <Camera size={12} /> {row.hasLocalFace ? '有人脸' : '无人脸'}
                              </span>
                              <span
                                style={{ display: 'inline-flex', alignItems: 'center', gap: 3, color: (row.masterFpCount || 0) > 0 ? 'var(--text-primary)' : 'var(--text-muted)' }}
                                title={(row.masterFpIndices || []).length > 0 ? `手指槽位：${(row.masterFpIndices || []).join(', ')}` : '尚未拉取指纹模板'}
                              >
                                <Fingerprint size={12} />
                                {(row.masterFpCount || 0) > 0 ? `${row.masterFpCount} 枚` : '0 枚'}
                              </span>
                            </div>
                          </td>
                          <td>
                            <button
                              type="button"
                              className="dev-summary-trigger"
                              onClick={(e) => {
                                e.stopPropagation();
                                openInspector(row.pin, 'devices');
                              }}
                              title="点击在右侧抽屉查看该员工各考勤机分布与单机操作"
                            >
                              {sum.scanned === 0 ? (
                                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>尚未扫描设备</span>
                              ) : sum.presentDevices.length === 0 ? (
                                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>暂未下发到已扫描设备</span>
                              ) : (
                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                                  {visibleDevs.map(({ dev, status }) => {
                                    if (status === 'synced') {
                                      return (
                                        <span key={dev.id} className="status-device-tag">
                                          {shortDeviceName(dev.name)}
                                        </span>
                                      );
                                    }
                                    const cls =
                                      status === 'resigned_present'
                                        ? 'badge-danger'
                                        : status === 'need_push'
                                          ? 'badge-info'
                                          : 'badge-warn';
                                    const mark =
                                      status === 'resigned_present'
                                        ? '✕ '
                                        : status === 'need_push'
                                          ? '↑ '
                                          : status === 'need_pull'
                                            ? '↓ '
                                            : '⇅ ';
                                    return (
                                      <span key={dev.id} className={`badge ${cls}`}>
                                        {mark}
                                        {shortDeviceName(dev.name)}
                                      </span>
                                    );
                                  })}
                                  {moreCount > 0 && (
                                    <span className="status-device-tag">+{moreCount} 台</span>
                                  )}
                                </span>
                              )}
                            </button>
                          </td>
                          {hasAnyNote && (
                            <td style={{ fontSize: 12, color: 'var(--text-secondary)', maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={row.profileNote || ''}>
                              {row.profileNote || '—'}
                            </td>
                          )}
                          <td className="mono cell-nowrap" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                            {row.masterUpdatedAt ? row.masterUpdatedAt.slice(5, 16) : '—'}
                          </td>
                          <td className="cell-nowrap" style={{ textAlign: 'right' }} onClick={(e) => e.stopPropagation()}>
                            <div className="row-actions">
                              <button
                                type="button"
                                className="btn btn-sm btn-ghost"
                                title="在抽屉中查看考勤机分布"
                                onClick={() => openInspector(row.pin, 'devices')}
                              >
                                <Layers size={13} />
                              </button>
                              <button
                                type="button"
                                className="btn btn-sm btn-ghost"
                                title="在抽屉中编辑本地档案"
                                onClick={() => openInspector(row.pin, 'profile')}
                              >
                                <Pencil size={13} />
                              </button>
                              <button
                                type="button"
                                className="btn btn-sm btn-ghost"
                                style={{ color: 'var(--danger)' }}
                                title="从本地主库移除（不影响考勤机）"
                                onClick={() => setDeleteMasterPin(row.pin)}
                              >
                                <Trash2 size={13} />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      {/* ==================== TAB 2: 考勤机比对（全部差异汇总 + 单机左右对照） ==================== */}
      {perspective === 'sync' && (
        <>
          <div className="card logs-control-card">
            <div className="logs-control-row" style={{ gap: 10 }}>
              <div className="toolbar-row" style={{ gap: 8 }}>
                <span className="logs-row-label">考勤机</span>
                <select
                  className="select"
                  aria-label="选择全部或单台考勤机进行比对"
                  style={{ fontWeight: activeDevice ? 600 : undefined, minWidth: 235 }}
                  value={activeDevice?.id || ''}
                  onChange={(e) => selectSyncDevice(e.target.value)}
                >
                  <option value="">全部考勤机 ({enabledDevices.length} 台 · 差异汇总)</option>
                  {enabledDevices.map((d) => {
                    const st = perDeviceStats[d.id];
                    const conn = statuses[d.id]?.connected;
                    const summary = st?.hasSnapshot
                      ? `${st.present} 人 · ${st.diff > 0 ? `${st.diff} 差异` : '一致'}`
                      : '未扫描';
                    return (
                      <option key={d.id} value={d.id}>
                        {conn ? '● ' : '○ '}
                        {shortDeviceName(d.name)} ({summary})
                      </option>
                    );
                  })}
                </select>

                {activeDevice && (
                  <span className={`status-plain ${activeConnected ? 'ok' : 'muted'}`}>
                    <span className="status-plain-dot" />
                    {activeConnected ? '在线' : '离线'}
                  </span>
                )}
              </div>

              <div className="toolbar-row" style={{ gap: 6, flexShrink: 0 }}>
                {activeDevice && activeStats ? (
                  <>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busy || !activeConnected}
                      onClick={() =>
                        openMultiPullModal({
                          preselectDeviceIds: [activeDevice.id],
                          forceAll: true,
                        })
                      }
                      title={activeConnected ? `从 ${activeDevice.name} 拉取人员资料、指纹和人脸到本地主库` : '请先连接该考勤机'}
                    >
                      <ArrowDownToLine size={13} /> 从本机拉取
                    </button>

                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busy || !activeConnected || localStats.active === 0}
                      onClick={() =>
                        openMultiPushModal({
                          preselectDeviceIds: [activeDevice.id],
                          scopeDeviceIds: [activeDevice.id],
                          ignoreSelection: true,
                        })
                      }
                      title={activeConnected ? `将本地待更新或全部在职员工上传到 ${activeDevice.name}` : '请先连接该考勤机'}
                    >
                      <ArrowUpFromLine size={13} /> 上传到本机
                    </button>

                    {activeStats.resigned > 0 && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{ color: 'var(--danger)' }}
                        disabled={busy || !activeConnected}
                        onClick={() =>
                          openMultiDeleteModal({
                            preselectDeviceIds: [activeDevice.id],
                            scopeDeviceIds: [activeDevice.id],
                            ignoreSelection: true,
                          })
                        }
                        title={activeConnected ? `从 ${activeDevice.name} 清理离职残留人员（保留本地主库）` : '请先连接该考勤机'}
                      >
                        <Trash2 size={13} /> 清理离职残留 ({activeStats.resigned})
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busy || connectedDeviceIds.length === 0}
                      onClick={() => openMultiPullModal({ forceAll: true })}
                    >
                      <ArrowDownToLine size={13} /> 从考勤机拉取
                    </button>

                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busy || connectedDeviceIds.length === 0 || (matrix.pendingPushCount || 0) === 0}
                      onClick={() => openMultiPushModal({ ignoreSelection: true })}
                    >
                      <ArrowUpFromLine size={13} /> 上传待更新到考勤机
                    </button>

                    {(matrix.resignedInDev || 0) > 0 && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{ color: 'var(--danger)' }}
                        disabled={busy || connectedDeviceIds.length === 0}
                        onClick={() => openMultiDeleteModal({ ignoreSelection: true })}
                      >
                        <Trash2 size={13} /> 清理离职残留 ({matrix.resignedInDev})
                      </button>
                    )}

                    <span style={{ fontSize: 11.5, color: 'var(--text-muted)', flexShrink: 0, marginLeft: 4 }}>
                      已扫描 {scannedDeviceCount}/{enabledDevices.length} 台
                    </span>
                  </>
                )}
              </div>
            </div>

            <div className="logs-control-row">
              <div className="toolbar-row" style={{ flex: 1 }}>
                <div className="search-box">
                  <Search size={14} />
                  <input
                    data-view-search="true"
                    className="input"
                    placeholder="搜索工号 / 姓名 / 部门 / 卡号..."
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                  {query && (
                    <button
                      type="button"
                      className="search-clear-btn"
                      aria-label="清空搜索"
                      title="清空搜索"
                      onClick={() => setQuery('')}
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>

                {activeDevice && activeStats ? (
                  <div className="segmented" role="group" aria-label="单机考勤机筛选">
                    <button type="button" className={devFilter === 'present' ? 'active' : ''} onClick={() => setDevFilter('present')}>
                      本机已有 ({activeStats.present})
                    </button>
                    <button type="button" className={devFilter === 'not_assigned' ? 'active' : ''} onClick={() => setDevFilter('not_assigned')}>
                      未在本机 ({activeStats.notAssigned})
                    </button>
                    <button type="button" className={devFilter === 'diff' ? 'active' : ''} onClick={() => setDevFilter('diff')}>
                      有差异 ({activeStats.diff})
                    </button>
                    <button type="button" className={devFilter === 'pull' ? 'active' : ''} onClick={() => setDevFilter('pull')}>
                      ↓ 待拉取 ({activeStats.pull})
                    </button>
                    <button type="button" className={devFilter === 'push' ? 'active' : ''} onClick={() => setDevFilter('push')}>
                      ↑ 待更新 ({activeStats.push})
                    </button>
                    <button type="button" className={devFilter === 'resigned' ? 'active' : ''} onClick={() => setDevFilter('resigned')}>
                      ✕ 离职残留 ({activeStats.resigned})
                    </button>
                  </div>
                ) : (
                  <div className="segmented" role="group" aria-label="考勤机差异筛选">
                    <button type="button" className={diffFilter === 'diff' ? 'active' : ''} onClick={() => setDiffFilter('diff')}>
                      全部差异 ({matrix.diffUsers || 0})
                    </button>
                    <button type="button" className={diffFilter === 'pull' ? 'active' : ''} onClick={() => setDiffFilter('pull')}>
                      ↓ 待拉取 ({matrix.pendingPullCount || 0})
                    </button>
                    <button type="button" className={diffFilter === 'push' ? 'active' : ''} onClick={() => setDiffFilter('push')}>
                      ↑ 待更新 ({matrix.pendingPushCount || 0})
                    </button>
                    <button type="button" className={diffFilter === 'resigned' ? 'active' : ''} onClick={() => setDiffFilter('resigned')}>
                      ✕ 离职残留 ({matrix.resignedInDev || 0})
                    </button>
                  </div>
                )}

                {showDeptColumn && (
                  <select className="select" aria-label="按部门筛选" value={filterDept} onChange={(e) => setFilterDept(e.target.value)}>
                    <option value="">全部部门</option>
                    {(matrix.departments || []).map((dept) => (
                      <option key={dept} value={dept}>{dept}</option>
                    ))}
                  </select>
                )}

                {hasSyncFilters && (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={resetSyncFilters}
                    title="清空搜索词、部门并恢复默认视角筛选"
                  >
                    <X size={13} /> 重置筛选
                  </button>
                )}

                <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--text-muted)' }}>
                  显示{' '}
                  <strong style={{ color: 'var(--text-primary)' }}>
                    {activeDevice ? activeDevFilteredRows.length : diffFilteredRows.length}
                  </strong>{' '}
                  人
                </span>
              </div>
            </div>
          </div>

          {activeDevice && activeStats ? (
            <>
              {activeConnected && !activeStats.hasSnapshot && !dismissedScanHintDevs[activeDevice.id] && (
                <div className="notice-bar info" role="status">
                  <span>
                    尚未扫描 <strong>{shortDeviceName(activeDevice.name)}</strong> 的机上人员名单。请点击「立即扫描本机」读取名单（只读操作）。
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => handleScanDevices([activeDevice.id])}>
                      <RefreshCw size={13} /> 立即扫描本机
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      aria-label="关闭扫描提示"
                      title="关闭本次提示"
                      onClick={() => setDismissedScanHintDevs((prev) => ({ ...prev, [activeDevice.id]: true }))}
                    >
                      <X size={13} />
                    </button>
                  </span>
                </div>
              )}

              <div className="table-card">
                {activeDevFilteredRows.length === 0 ? (
                  <div className="empty-state">
                    <Users size={34} />
                    <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>
                      当前筛选下没有记录
                    </div>
                    <div style={{ fontSize: 12.5 }}>
                      可切换上方筛选标签，或点击右上角「刷新本机」读取该考勤机的最新名单。
                    </div>
                    {hasSyncFilters && (
                      <button type="button" className="btn btn-sm" onClick={resetSyncFilters} style={{ marginTop: 4 }}>
                        <X size={13} /> 重置筛选
                      </button>
                    )}
                  </div>
                ) : (
                  <div
                    tabIndex={0}
                    role="region"
                    aria-label="单机考勤机对比名单"
                    className={`table-wrapper ${selectedPins.length > 0 ? 'has-bulk-bar' : ''}`}
                  >
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th style={{ width: 34 }}>
                            <input
                              type="checkbox"
                              aria-label="全选当前列表"
                              checked={
                                activeDevFilteredRows.length > 0 &&
                                activeDevFilteredRows.every((r) => selectedPinSet.has(r.pin))
                              }
                              onChange={() => toggleSelectAll(activeDevFilteredRows)}
                            />
                          </th>
                          <th className="cell-nowrap" style={{ width: 72 }}>工号</th>
                          <th style={{ minWidth: 220 }}>本地人员主库（基准）</th>
                          <th style={{ width: 155 }}>与本机状态</th>
                          <th style={{ minWidth: 220 }}>{shortDeviceName(activeDevice.name)} 机上现状</th>
                          <th className="cell-nowrap" style={{ width: 136, textAlign: 'right' }}>单人操作</th>
                        </tr>
                      </thead>
                      <tbody>
                        {activeDevFilteredRows.map((row) => {
                          const cell = row.devices?.[activeDevice.id];
                          const st = cell?.syncStatus || 'no_snapshot';
                          const nameDiff = row.inMaster && cell?.present && row.primaryName && cell.name !== row.primaryName;
                          const privDiff = row.inMaster && cell?.present && cell.privilege !== row.privilege;
                          const fpDetails = row.inMaster && cell?.present ? cell.diffDetails || [] : [];
                          const fpTemplateChanged = fpDetails.some((d) => d.includes('指纹模板'));
                          const fpMoreLocal =
                            row.inMaster &&
                            cell?.present &&
                            ((row.masterFpCount || 0) > (cell.fpCount || 0) ||
                              fpDetails.some((d) => d.includes('待下发指纹')));
                          const fpMoreDev =
                            row.inMaster &&
                            cell?.present &&
                            ((cell.fpCount || 0) > (row.masterFpCount || 0) ||
                              fpDetails.some((d) => d.includes('机器有新指纹')));
                          const faceMoreLocal = row.inMaster && cell?.present && row.hasLocalFace && !cell.hasFace;
                          const faceMoreDev = row.inMaster && cell?.present && !row.hasLocalFace && cell.hasFace;
                          const isInspected = inspectedPin === row.pin;

                          return (
                            <tr
                              key={row.pin}
                              tabIndex={0}
                              className={`row-clickable ${isInspected ? 'row-inspected' : ''}`}
                              onClick={() => openInspector(row.pin, 'profile')}
                              onKeyDown={(e) => handleRowKeyDown(e, () => openInspector(row.pin, 'profile'))}
                            >
                              <td onClick={(e) => e.stopPropagation()}>
                                <input
                                  type="checkbox"
                                  aria-label={`勾选工号 ${row.pin}`}
                                  checked={selectedPinSet.has(row.pin)}
                                  onChange={() => toggleSelect(row.pin)}
                                />
                              </td>
                              <td className="mono cell-nowrap" style={{ fontWeight: 600 }}>{row.pin}</td>

                              <td>
                                {row.inMaster ? (
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                      <span style={{ fontWeight: 600 }}>{row.primaryName || '（无姓名）'}</span>
                                      {row.workStatus === 'resigned' && <span className="badge badge-danger">离职</span>}
                                      {row.department && (
                                        <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>{row.department}</span>
                                      )}
                                      {row.privilege === 14 && <span className="badge badge-warn">管理员</span>}
                                    </div>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, color: 'var(--text-muted)' }}>
                                      <span className={faceMoreLocal ? 'diff-field-changed' : ''}>
                                        {row.hasLocalFace ? '人脸: 有' : '人脸: 无'}
                                      </span>
                                      <span className={fpMoreLocal || fpTemplateChanged ? 'diff-field-changed' : ''}>
                                        指纹: {row.masterFpCount || 0} 枚
                                      </span>
                                      {row.card && <span className="mono">卡:{row.card}</span>}
                                    </div>
                                  </div>
                                ) : (
                                  <span className="badge badge-warn">本地主库尚未收录</span>
                                )}
                              </td>

                              <td>
                                {st === 'synced' && (
                                  <span className="status-plain ok">
                                    <span className="status-plain-dot" /> 已注册 · 一致
                                  </span>
                                )}
                                {st === 'not_assigned' && <span className="status-plain muted">未在此机</span>}
                                {st === 'no_snapshot' && <span className="status-plain muted">未扫描</span>}
                                {st === 'need_push' && (
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                                    <span className="badge badge-info" style={{ width: 'fit-content' }}>↑ 资料待更新</span>
                                    <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                                      {(cell?.diffDetails || []).join('、')}
                                    </span>
                                  </div>
                                )}
                                {st === 'need_pull' && (
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                                    <span className="badge badge-warn" style={{ width: 'fit-content' }}>↓ 待拉取</span>
                                    <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                                      {(cell?.diffDetails || []).join('、')}
                                    </span>
                                  </div>
                                )}
                                {st === 'both' && (
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                                    <span className="badge badge-warn" style={{ width: 'fit-content' }}>⇅ 双向有更新</span>
                                    <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                                      {(cell?.diffDetails || []).join('、')}
                                    </span>
                                  </div>
                                )}
                                {st === 'resigned_present' && <span className="badge badge-danger">✕ 离职残留</span>}
                              </td>

                              <td>
                                {cell?.present ? (
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                      <span style={{ fontWeight: 600 }} className={nameDiff ? 'diff-field-changed' : ''}>
                                        {cell.name || '（无姓名）'}
                                      </span>
                                      <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }} className={privDiff ? 'diff-field-changed' : ''}>
                                        {privilegeLabel(cell.privilege)}
                                      </span>
                                    </div>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, color: 'var(--text-muted)' }}>
                                      <span className={faceMoreDev ? 'diff-field-new' : ''}>
                                        {cell.hasFace ? '人脸: 有' : '人脸: 无'}
                                      </span>
                                      <span className={fpMoreDev ? 'diff-field-new' : fpTemplateChanged ? 'diff-field-changed' : ''}>
                                        指纹: {cell.fpCount || 0} 枚
                                      </span>
                                      {cell.card && <span className="mono">卡:{cell.card}</span>}
                                    </div>
                                  </div>
                                ) : (
                                  <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                                    {st === 'no_snapshot' ? '—' : '未在此机注册'}
                                  </span>
                                )}
                              </td>

                              <td className="cell-nowrap" style={{ textAlign: 'right' }} onClick={(e) => e.stopPropagation()}>
                                <div className="row-actions">
                                  <button
                                    type="button"
                                    className="btn btn-sm btn-ghost"
                                    title="在抽屉中编辑档案 / 清理单项生物特征"
                                    onClick={() => openInspector(row.pin, 'profile')}
                                  >
                                    <Pencil size={13} />
                                  </button>
                                  {row.inMaster && row.workStatus !== 'resigned' && (
                                    <button
                                      type="button"
                                      className="btn btn-sm btn-ghost"
                                      style={{ color: 'var(--accent)' }}
                                      disabled={busy || !activeConnected}
                                      title={
                                        activeConnected
                                          ? cell?.present
                                            ? `将本地资料更新到 ${shortDeviceName(activeDevice.name)}`
                                            : `将此员工添加到 ${shortDeviceName(activeDevice.name)}`
                                          : '请先连接该考勤机'
                                      }
                                      onClick={() => openMultiPushModal({ pins: [row.pin], preselectDeviceIds: [activeDevice.id] })}
                                    >
                                      <ArrowUpFromLine size={13} />
                                    </button>
                                  )}
                                  {cell?.present && (
                                    <button
                                      type="button"
                                      className="btn btn-sm btn-ghost"
                                      style={{ color: 'var(--warn)' }}
                                      disabled={busy || !activeConnected}
                                      title={activeConnected ? `从 ${shortDeviceName(activeDevice.name)} 拉取到本地主库` : '请先连接该考勤机'}
                                      onClick={() => openMultiPullModal({ pins: [row.pin], preselectDeviceIds: [activeDevice.id] })}
                                    >
                                      <ArrowDownToLine size={13} />
                                    </button>
                                  )}
                                  {cell?.present && (
                                    <button
                                      type="button"
                                      className="btn btn-sm btn-ghost"
                                      style={{ color: 'var(--danger)' }}
                                      disabled={busy || !activeConnected}
                                      title={activeConnected ? `从 ${shortDeviceName(activeDevice.name)} 移除` : '请先连接该考勤机'}
                                      onClick={() => openMultiDeleteModal({ pins: [row.pin], preselectDeviceIds: [activeDevice.id] })}
                                    >
                                      <Trash2 size={13} />
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="table-card">
              {diffFilteredRows.length === 0 ? (
                enabledDevices.length === 0 ? (
                  <div className="empty-state">
                    <Users size={34} />
                    <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>
                      尚未启用任何考勤机
                    </div>
                    <div style={{ fontSize: 12.5 }}>
                      请先前往「设备总览」添加并启用考勤机，再连接扫描进行人员比对。
                    </div>
                  </div>
                ) : (
                  <div className="empty-state">
                    <CheckCircle2 size={34} style={{ color: 'var(--success)' }} />
                    <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>
                      {!query && !filterDept ? '已扫描考勤机上的现有人员信息均已比对一致' : '没有符合筛选条件的记录'}
                    </div>
                    <div style={{ fontSize: 12.5 }}>
                      {scannedDeviceCount < enabledDevices.length
                        ? `还有 ${enabledDevices.length - scannedDeviceCount} 台设备尚未扫描，连接后点击右上角「刷新已连接」即可比对。`
                        : '可在上方下拉框选择单台考勤机查看完整机上名单，或回到「本地人员库」新增员工。'}
                    </div>
                    {hasSyncFilters && (
                      <button type="button" className="btn btn-sm" onClick={resetSyncFilters} style={{ marginTop: 4 }}>
                        <X size={13} /> 重置筛选
                      </button>
                    )}
                  </div>
                )
              ) : (
                <div
                  tabIndex={0}
                  role="region"
                  aria-label="考勤机差异汇总列表"
                  className={`table-wrapper ${selectedPins.length > 0 ? 'has-bulk-bar' : ''}`}
                >
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th style={{ width: 34 }}>
                          <input
                            type="checkbox"
                            aria-label="全选当前列表"
                            checked={
                              diffFilteredRows.length > 0 &&
                              diffFilteredRows.every((r) => selectedPinSet.has(r.pin))
                            }
                            onChange={() => toggleSelectAll(diffFilteredRows)}
                          />
                        </th>
                        <th className="cell-nowrap" style={{ width: 72 }}>工号</th>
                        <th style={{ width: 225, minWidth: 200 }}>本地人员主库（基准）</th>
                        <th>存在差异的考勤机</th>
                        <th className="cell-nowrap" style={{ width: 126, textAlign: 'right' }}>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {diffFilteredRows.map((row) => {
                        const sum = rowMetaByPin.get(row.pin)?.summary || emptyRowSummary;
                        const isInspected = inspectedPin === row.pin;
                        return (
                          <tr
                            key={row.pin}
                            tabIndex={0}
                            className={`row-clickable ${isInspected ? 'row-inspected' : ''}`}
                            onClick={() => openInspector(row.pin, 'devices')}
                            onKeyDown={(e) => handleRowKeyDown(e, () => openInspector(row.pin, 'devices'))}
                          >
                            <td onClick={(e) => e.stopPropagation()}>
                              <input
                                type="checkbox"
                                aria-label={`勾选工号 ${row.pin}`}
                                checked={selectedPinSet.has(row.pin)}
                                onChange={() => toggleSelect(row.pin)}
                              />
                            </td>
                            <td className="mono cell-nowrap" style={{ fontWeight: 600 }}>{row.pin}</td>
                            <td>
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                  <span style={{ fontWeight: 600 }}>
                                    {row.primaryName || <span style={{ color: 'var(--text-muted)' }}>（无姓名）</span>}
                                  </span>
                                  {!row.inMaster && <span className="badge badge-warn">未入主库</span>}
                                  {row.workStatus === 'resigned' && <span className="badge badge-danger">离职</span>}
                                  {row.department && (
                                    <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>{row.department}</span>
                                  )}
                                </div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, color: 'var(--text-muted)' }}>
                                  <span>{row.hasLocalFace ? '主库有人脸' : '无主库人脸'}</span>
                                  <span>指纹×{row.masterFpCount || 0}</span>
                                  {row.card && <span className="mono">卡:{row.card}</span>}
                                </div>
                              </div>
                            </td>
                            <td>
                              <div className="diff-device-chips">
                                {sum.diffDevices.map(({ dev, status, detail }) => {
                                  const cls =
                                    status === 'resigned_present'
                                      ? 'badge-danger'
                                      : status === 'need_push'
                                        ? 'badge-info'
                                        : 'badge-warn';
                                  const icon =
                                    status === 'resigned_present'
                                      ? '✕'
                                      : status === 'need_push'
                                        ? '↑'
                                        : status === 'need_pull'
                                          ? '↓'
                                          : '⇅';
                                  return (
                                    <button
                                      key={dev.id}
                                      type="button"
                                      className={`badge ${cls} diff-chip-btn`}
                                      title={`${dev.name}：${detail || status}（点击查看并处理）`}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        openInspector(row.pin, 'devices');
                                      }}
                                    >
                                      {icon} {shortDeviceName(dev.name)}
                                      {detail ? ` · ${detail.split('、')[0]}` : ''}
                                    </button>
                                  );
                                })}
                              </div>
                            </td>
                            <td className="cell-nowrap" style={{ textAlign: 'right' }} onClick={(e) => e.stopPropagation()}>
                              <div className="row-actions">
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  onClick={() => openInspector(row.pin, 'devices')}
                                >
                                  查看处理
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-sm btn-ghost"
                                  title="在抽屉中编辑本地主库档案"
                                  onClick={() => openInspector(row.pin, 'profile')}
                                >
                                  <Pencil size={13} />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* ==================== Floating Bulk Action Bar ==================== */}
      <BulkActionBar
        selectedCount={selectedPins.length}
        connectedCount={connectedDeviceIds.length}
        busy={busy}
        drawerOpen={Boolean(inspectedRow)}
        onPush={() => openMultiPushModal({ pins: selectedPins, preselectDeviceIds: bulkPreselectDevices })}
        onPull={() => openMultiPullModal({ pins: selectedPins, preselectDeviceIds: bulkPreselectDevices })}
        onDelete={() => openMultiDeleteModal({ pins: selectedPins, preselectDeviceIds: bulkPreselectDevices })}
        onClear={() => setSelectedPins([])}
      />

      {/* ==================== Right Slide-Out Employee Inspector Drawer ==================== */}
      <EmployeeDrawer
        row={inspectedRow}
        initialTab={drawerInitialTab}
        tabRequestSeq={drawerTabSeq}
        pendingLeave={pendingLeave}
        enabledDevices={enabledDevices}
        statuses={statuses}
        connectedDeviceIds={connectedDeviceIds}
        departments={matrix.departments || []}
        busy={busy}
        onClose={requestCloseDrawer}
        onDirtyChange={setDrawerDirty}
        onCancelPendingLeave={() => {
          setPendingLeave(null);
          onCancelAppTabLeave?.();
        }}
        onDiscardPendingLeave={() => {
          if (pendingLeave) executeLeave(pendingLeave);
        }}
        onCompletePendingLeaveAfterSave={() => {
          if (pendingLeave) executeLeave(pendingLeave);
        }}
        onSaveLocal={saveEditToLocal}
        onDeleteMaster={(pin) => setDeleteMasterPin(pin)}
        onPushDevice={(pin, preselect) => openMultiPushModal({ pins: [pin], preselectDeviceIds: preselect })}
        onPullDevice={(pin, preselect) => openMultiPullModal({ pins: [pin], preselectDeviceIds: preselect })}
        onDeleteDevice={(pin, preselect) => openMultiDeleteModal({ pins: [pin], preselectDeviceIds: preselect })}
        onRequestClearBio={(req) => setClearBioConfirm(req)}
        onJumpToDeviceTab={requestJumpToDeviceTab}
        onNotify={onNotify}
      />

      {/* ==================== Standalone New Employee Modal ==================== */}
      <NewUserModal
        open={newUserOpen}
        departments={matrix.departments || []}
        connectedCount={connectedDeviceIds.length}
        busy={busy}
        onClose={() => setNewUserOpen(false)}
        onSaveLocal={saveEditToLocal}
        onNotify={onNotify}
      />

      {/* ==================== Multi-Device Operation & Confirmation Modals ==================== */}
      <DeviceActionModals
        enabledDevices={enabledDevices}
        statuses={statuses}
        connectedDeviceIds={connectedDeviceIds}
        perDeviceStats={perDeviceStats}
        matrix={matrix}
        busy={busy}
        memoryVersion={memoryVersion}
        pushModal={pushModal}
        setPushModal={setPushModal}
        onConfirmPush={(ids) => void handleConfirmMultiPush(ids)}
        pullModal={pullModal}
        setPullModal={setPullModal}
        onConfirmPull={handleConfirmMultiPull}
        deleteDevModal={deleteDevModal}
        setDeleteDevModal={setDeleteDevModal}
        onConfirmDeleteDev={(ids) => void handleConfirmMultiDelete(ids)}
        deleteMasterPin={deleteMasterPin}
        setDeleteMasterPin={setDeleteMasterPin}
        onConfirmDeleteMaster={handleConfirmDeleteMaster}
        clearBioConfirm={clearBioConfirm}
        setClearBioConfirm={setClearBioConfirm}
        onConfirmClearBio={handleConfirmClearBio}
      />
    </>
  );
}
