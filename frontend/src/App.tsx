import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  ChevronDown,
  ClipboardList,
  Clock,
  HelpCircle,
  Loader2,
  Monitor,
  MonitorSmartphone,
  Moon,
  Plug,
  Settings,
  Sun,
  Unplug,
  Users,
  X,
} from 'lucide-react';
import appIconUrl from './assets/zkdesk-icon.png';
import { Events } from '@wailsio/runtime';
import {
  DeviceConfig,
  DeviceStatus,
  FacePhotoItem,
  OperationLog,
  ProgressEvent,
  PullLogsResponse,
  RuntimeHealth,
  UserMatrixResponse,
} from '../bindings/zk_mac/internal/models';
import * as ZK from '../bindings/zk_mac/internal/service/zkservice';
import { DevicesView } from './views/DevicesView';
import { UsersView } from './views/UsersView';
import { FacesView } from './views/FacesView';
import { LogsView } from './views/LogsView';
import { AuditView } from './views/AuditView';
import { ToastHost, ToastMessage } from './components/ToastHost';
import { ProgressModal } from './components/ProgressModal';

const MemoUsersView = memo(UsersView);
const MemoFacesView = memo(FacesView);

const INLINE_SINGLE_DEVICE_TASKS = new Set(['connect', 'probe', 'sync_time']);
const THEME_STORAGE_KEY = 'zkdesk:theme';

type TabKey = 'devices' | 'users' | 'faces' | 'logs' | 'audit';
type ThemeMode = 'system' | 'light' | 'dark';

function readStoredTheme(): ThemeMode {
  try {
    const v = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (v === 'light' || v === 'dark') return v;
  } catch {
    // ignore storage errors
  }
  return 'system';
}

function isEditableTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

const emptyMatrix: UserMatrixResponse = {
  devices: [],
  rows: [],
  departments: [],
  totalUsers: 0,
  masterCount: 0,
  diffUsers: 0,
  pendingPushCount: 0,
  pendingPullCount: 0,
  resignedInDev: 0,
  lastUpdated: '',
  masterUpdatedAt: '',
  masterFilePath: '',
};

const emptyLogs: PullLogsResponse = {
  records: [],
  dailySummary: [],
  total: 0,
  addedNew: 0,
  archiveTotal: 0,
  summaries: [],
  pulledAt: '',
};

export default function App() {
  const [tab, setTab] = useState<TabKey>('devices');
  const [busy, setBusy] = useState(false);

  const [runtime, setRuntime] = useState<RuntimeHealth | null>(null);
  const [devices, setDevices] = useState<DeviceConfig[]>([]);
  const [statuses, setStatuses] = useState<Record<string, DeviceStatus | undefined>>({});
  const [matrix, setMatrix] = useState<UserMatrixResponse>(emptyMatrix);
  const [gallery, setGallery] = useState<FacePhotoItem[]>([]);
  const [logsData, setLogsData] = useState<PullLogsResponse>(emptyLogs);
  const [auditLogs, setAuditLogs] = useState<OperationLog[]>([]);

  const [progress, setProgress] = useState<ProgressEvent | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const toastSeqRef = useRef(0);

  const [topbarCenterEl, setTopbarCenterEl] = useState<HTMLDivElement | null>(null);
  const [topbarActionsEl, setTopbarActionsEl] = useState<HTMLDivElement | null>(null);
  const devicePopoverRef = useRef<HTMLDivElement | null>(null);
  const helpPopoverRef = useRef<HTMLDivElement | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [popoverPendingId, setPopoverPendingId] = useState<string | null>(null);
  const [themeMode, setThemeMode] = useState<ThemeMode>(readStoredTheme);
  const [systemDark, setSystemDark] = useState<boolean>(
    () => window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false
  );
  const [usersDeviceNav, setUsersDeviceNav] = useState<{ deviceId: string; seq: number } | null>(null);
  const [logsDeviceNav, setLogsDeviceNav] = useState<{ deviceId: string; seq: number } | null>(null);
  const [usersDrawerDirty, setUsersDrawerDirty] = useState(false);
  const [pendingNavTab, setPendingNavTab] = useState<TabKey | null>(null);
  const [connectionsResetBanner, setConnectionsResetBanner] = useState(false);
  const [dismissedRuntimeErr, setDismissedRuntimeErr] = useState<string | null>(null);
  const galleryStaleRef = useRef(false);
  const logsStaleRef = useRef(false);

  const notify = useCallback((type: 'info' | 'success' | 'error', text: string) => {
    const id = ++toastSeqRef.current;
    setToasts((prev) => {
      const next = [{ id, type, text }, ...prev];
      if (next.length <= 4) return next;
      // Preserve active error toasts so routine info/success notices don't evict them
      const errors = next.filter((t) => t.type === 'error');
      const others = next.filter((t) => t.type !== 'error');
      const keepErrors = errors.slice(0, 4);
      const keepOthers = others.slice(0, Math.max(0, 4 - keepErrors.length));
      return [...keepErrors, ...keepOthers].sort((a, b) => b.id - a.id);
    });
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const refreshRuntime = useCallback(async () => {
    try {
      const h = await ZK.CheckRuntime();
      setRuntime(h);
      if (h?.ready) setDismissedRuntimeErr(null);
    } catch (err: any) {
      setRuntime({
        ready: false,
        winePath: '',
        wineVersion: '',
        dataDir: '',
        error: String(err?.message || err),
      });
    }
  }, []);

  const reloadGallery = useCallback(async () => {
    try {
      const g = await ZK.GetFaceGallery();
      setGallery(g || []);
    } catch {
      // ignore initial empty gallery
    }
  }, []);

  const reloadAudit = useCallback(async () => {
    try {
      const list = await ZK.GetOperationLogs();
      setAuditLogs(list || []);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    let idleTimer: number | null = null;
    let idleHandle: number | null = null;

    (async () => {
      try {
        const [devs, cachedSt, cachedMatrix, archiveOv, cachedAudit] = await Promise.all([
          ZK.GetDevices(),
          ZK.GetCachedStatuses(),
          ZK.GetUserMatrix(),
          ZK.GetAttendanceArchiveOverview().catch(() => null),
          ZK.GetOperationLogs(),
        ]);
        if (!mounted) return;
        setDevices(devs || []);
        setStatuses(cachedSt || {});
        setMatrix(cachedMatrix || emptyMatrix);
        if (archiveOv) {
          setLogsData((prev) => ({
            ...prev,
            archiveTotal: archiveOv.totalRecords || 0,
            pulledAt: archiveOv.updatedAt || prev.pulledAt,
          }));
        }
        setAuditLogs(cachedAudit || []);

        const scheduleGallery = () => {
          if (mounted) void reloadGallery();
        };
        const w = window as Window & {
          requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
          cancelIdleCallback?: (id: number) => void;
        };
        if (typeof w.requestIdleCallback === 'function') {
          idleHandle = w.requestIdleCallback(scheduleGallery, { timeout: 600 });
        } else {
          idleTimer = window.setTimeout(scheduleGallery, 120);
        }
      } catch (err: any) {
        if (mounted) notify('error', `初始化加载失败：${err?.message || err}`);
      }
    })();

    refreshRuntime();

    const offProgress = Events.On('zk:progress', (ev: any) => {
      const data: ProgressEvent = ev?.data ?? ev;
      if (!data) return;
      if (data.done) {
        setProgress(null);
      } else if (INLINE_SINGLE_DEVICE_TASKS.has(data.task) && (data.total || 0) <= 1) {
        // Single-device connect / probe / sync_time renders inline spinner on the device button itself
        setProgress(null);
      } else {
        setProgress(data);
      }
    });

    const offReset = Events.On('zk:connections-reset', (ev: any) => {
      const data = ev?.data ?? ev;
      if (data?.statuses && typeof data.statuses === 'object') {
        setStatuses(data.statuses);
      } else {
        setStatuses((prev) => {
          const next: Record<string, DeviceStatus | undefined> = {};
          for (const [k, v] of Object.entries(prev)) {
            if (v) next[k] = { ...v, connected: false };
          }
          return next;
        });
      }
      setConnectionsResetBanner(true);
      notify('error', 'SDK 后台进程已重置，考勤机连接已断开，请重新连接');
    });

    return () => {
      mounted = false;
      if (idleTimer !== null) window.clearTimeout(idleTimer);
      const w = window as Window & { cancelIdleCallback?: (id: number) => void };
      if (idleHandle !== null && typeof w.cancelIdleCallback === 'function') {
        w.cancelIdleCallback(idleHandle);
      }
      if (typeof offProgress === 'function') offProgress();
      if (typeof offReset === 'function') offReset();
    };
  }, [notify, refreshRuntime, reloadGallery]);

  const forceSwitchTab = useCallback((next: TabKey) => {
    setPendingNavTab(null);
    setTab(next);
    if (next === 'faces') {
      galleryStaleRef.current = false;
      void reloadGallery();
    } else if (next === 'logs') {
      logsStaleRef.current = false;
    } else if (next === 'audit') {
      reloadAudit();
    }
  }, [reloadAudit, reloadGallery]);

  const switchTab = useCallback((next: TabKey) => {
    if (tab === 'users' && next !== 'users' && usersDrawerDirty) {
      setPendingNavTab(next);
      return;
    }
    forceSwitchTab(next);
  }, [tab, usersDrawerDirty, forceSwitchTab]);

  const handleConfirmAppTabLeave = useCallback((nextTab: string) => {
    setUsersDrawerDirty(false);
    forceSwitchTab(nextTab as TabKey);
  }, [forceSwitchTab]);

  const handleCancelAppTabLeave = useCallback(() => {
    setPendingNavTab(null);
  }, []);

  // Keep <meta name="color-scheme">, data-theme, and localStorage synchronized
  useEffect(() => {
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (themeMode === 'system') {
      delete document.documentElement.dataset.theme;
      if (meta) meta.setAttribute('content', 'light dark');
      try {
        window.localStorage.removeItem(THEME_STORAGE_KEY);
      } catch {
        // ignore
      }
    } else {
      document.documentElement.dataset.theme = themeMode;
      if (meta) meta.setAttribute('content', themeMode);
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, themeMode);
      } catch {
        // ignore
      }
    }
  }, [themeMode]);

  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    const onMqChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq?.addEventListener('change', onMqChange);

    const onStorage = (e: StorageEvent) => {
      if (e.key === THEME_STORAGE_KEY) {
        setThemeMode(readStoredTheme());
      }
    };
    window.addEventListener('storage', onStorage);
    return () => {
      mq?.removeEventListener('change', onMqChange);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  // Global keyboard shortcuts: Cmd/Ctrl+1..5, Cmd/Ctrl+F, Esc
  useEffect(() => {
    const tabOrder: TabKey[] = ['devices', 'users', 'faces', 'logs', 'audit'];
    const onKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector('dialog:modal')) return;

      const mod = (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey;
      if (mod && !isEditableTarget(e.target)) {
        const idx = ['1', '2', '3', '4', '5'].indexOf(e.key);
        if (idx !== -1) {
          e.preventDefault();
          switchTab(tabOrder[idx]);
          return;
        }
      }

      if (mod && (e.key === 'f' || e.key === 'F')) {
        const input = document.querySelector<HTMLInputElement>(
          '.content-body input[data-view-search="true"], .content-body .search-box input'
        );
        if (input) {
          e.preventDefault();
          input.focus();
          input.select();
        }
        return;
      }

      if (e.key === 'Escape' && !e.defaultPrevented) {
        if (document.querySelector('[popover]:popover-open')) return;
        const active = document.activeElement;
        if (active instanceof HTMLInputElement && active.closest('.search-box')) {
          active.blur();
          return;
        }
        if (!isEditableTarget(e.target)) {
          window.dispatchEvent(new CustomEvent('zk:escape'));
        }
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [switchTab]);

  const cycleThemeMode = () => {
    setThemeMode((cur) => (cur === 'system' ? 'light' : cur === 'light' ? 'dark' : 'system'));
  };

  const themeTitle =
    themeMode === 'system'
      ? `外观：跟随系统（当前${systemDark ? '深色' : '浅色'}），点击切换为浅色`
      : themeMode === 'light'
        ? '外观：浅色模式，点击切换为深色'
        : '外观：深色模式，点击恢复跟随系统';

  const tabMeta: Record<TabKey, { title: string; sub: string }> = {
    devices: {
      title: '设备总览',
      sub: '手动连接考勤机、监测在线状态与设备时间偏差',
    },
    users: {
      title: '人员管理',
      sub: matrix.lastUpdated
        ? `以本地人员主库为基准，各考勤机独立名单，按需手动拉取与上传（最近扫描：${matrix.lastUpdated}）`
        : '以本地人员主库为基准，各考勤机独立名单，按需手动选择考勤机拉取与上传',
    },
    faces: {
      title: '人脸照片',
      sub: '从考勤机下载可见光原图，或上传本地照片跨多机注册',
    },
    logs: {
      title: '考勤数据',
      sub: '本地累计库增量归档 · 每日首末打卡汇总 + 双表 Excel 导出',
    },
    audit: {
      title: '操作记录',
      sub: '持久化记录所有同步、写入、校时、删除与拉取历史（最多保留 500 条）',
    },
  };

  const handleMatrixChange = useCallback((m: UserMatrixResponse) => {
    setMatrix(m);
    galleryStaleRef.current = true;
    logsStaleRef.current = true;
  }, []);

  const handleOpenDeviceUsers = useCallback(
    (deviceId: string) => {
      setUsersDeviceNav({ deviceId, seq: Date.now() });
      switchTab('users');
    },
    [switchTab]
  );

  const handleOpenDeviceLogs = useCallback(
    (deviceId: string) => {
      setLogsDeviceNav({ deviceId, seq: Date.now() });
      switchTab('logs');
    },
    [switchTab]
  );

  const enabledDevices = useMemo(() => devices.filter((d) => d.enabled), [devices]);
  const connectedCount = useMemo(
    () => enabledDevices.filter((d) => statuses[d.id]?.connected).length,
    [enabledDevices, statuses]
  );

  useEffect(() => {
    if (connectedCount > 0 && connectionsResetBanner) {
      setConnectionsResetBanner(false);
    }
  }, [connectedCount, connectionsResetBanner]);

  const runtimeErrKey = runtime && !runtime.ready ? runtime.error || 'not-ready' : null;
  const showRuntimeBanner = Boolean(runtimeErrKey && dismissedRuntimeErr !== runtimeErrKey);

  useEffect(() => {
    const el = helpPopoverRef.current;
    if (!el) return;
    const onToggle = (ev: Event) => {
      const te = ev as Event & { newState?: string };
      setHelpOpen(te.newState === 'open');
    };
    el.addEventListener('toggle', onToggle);
    return () => el.removeEventListener('toggle', onToggle);
  }, []);

  const openDevicePopover = useCallback(() => {
    const el = devicePopoverRef.current as (HTMLDivElement & { showPopover?: () => void }) | null;
    if (!el) return;
    try {
      if (!el.matches(':popover-open')) {
        el.showPopover?.();
      }
    } catch {
      try {
        el.showPopover?.();
      } catch {
        // ignore if unsupported
      }
    }
  }, []);

  const hideDevicePopover = useCallback(() => {
    const el = devicePopoverRef.current as (HTMLDivElement & { hidePopover?: () => void }) | null;
    if (!el) return;
    try {
      el.hidePopover?.();
    } catch {
      // ignore
    }
  }, []);

  const handlePopoverConnectOne = async (dev: DeviceConfig) => {
    setBusy(true);
    setPopoverPendingId(dev.id);
    try {
      const st = await ZK.ConnectDevice(dev.id);
      setStatuses((prev) => ({ ...prev, [dev.id]: st }));
      reloadAudit();
      if (st.connected) {
        notify('success', `已连接 ${dev.name}${st.firmware ? `（${st.firmware}）` : ''}`);
      } else {
        notify('error', `${dev.name} 连接失败：${st.error || '请检查网络'}`);
      }
    } catch (err: any) {
      notify('error', `连接失败：${err?.message || err}`);
    } finally {
      setPopoverPendingId(null);
      setBusy(false);
    }
  };

  const handlePopoverDisconnectOne = async (dev: DeviceConfig) => {
    setBusy(true);
    setPopoverPendingId(dev.id);
    try {
      const st = await ZK.DisconnectDevice(dev.id);
      setStatuses((prev) => ({ ...prev, [dev.id]: st }));
      reloadAudit();
      notify('info', `已断开 ${dev.name}`);
    } catch (err: any) {
      notify('error', `断开失败：${err?.message || err}`);
    } finally {
      setPopoverPendingId(null);
      setBusy(false);
    }
  };

  const handlePopoverConnectAll = async () => {
    setBusy(true);
    try {
      const map = (await ZK.ConnectAllDevices()) || {};
      setStatuses(map);
      reloadAudit();
      const ok = Object.values(map).filter((s) => s?.connected).length;
      notify(ok === enabledDevices.length ? 'success' : 'info', `已连接 ${ok} / ${enabledDevices.length} 台考勤机`);
    } catch (err: any) {
      notify('error', `全部连接失败：${err?.message || err}`);
    } finally {
      setBusy(false);
    }
  };

  const handlePopoverDisconnectAll = async () => {
    setBusy(true);
    try {
      const map = (await ZK.DisconnectAllDevices()) || {};
      setStatuses(map);
      reloadAudit();
      notify('info', '已断开全部考勤机连接');
    } catch (err: any) {
      notify('error', `全部断开失败：${err?.message || err}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="app-shell">
      <aside className="sidebar" aria-label="主导航">
        <div className="titlebar-drag" />
        <div className="app-brand">
          <img
            src={appIconUrl}
            alt="ZKDesk"
            className="brand-icon"
            style={{ width: 30, height: 30, objectFit: 'cover', background: 'transparent' }}
          />
          <div>
            <div className="brand-title">ZKDesk</div>
            <div className="brand-sub">中控考勤管理台</div>
          </div>
        </div>

        <nav className="nav-list">
          <button
            type="button"
            className={`nav-btn ${tab === 'devices' ? 'active' : ''}`}
            aria-current={tab === 'devices' ? 'page' : undefined}
            onClick={() => switchTab('devices')}
          >
            <MonitorSmartphone size={16} />
            设备总览
            <span className="nav-count" title="当前已连接设备数 / 启用设备总数">
              {connectedCount}/{enabledDevices.length}
            </span>
          </button>

          <button
            type="button"
            className={`nav-btn ${tab === 'users' ? 'active' : ''}`}
            aria-current={tab === 'users' ? 'page' : undefined}
            onClick={() => switchTab('users')}
          >
            <Users size={16} />
            人员管理
            {matrix.diffUsers > 0 ? (
              <span className="nav-badge warn" title="存在未入本地库、已注册资料过期或离职残留的员工数">
                {matrix.diffUsers} 差异
              </span>
            ) : (
              <span className="nav-count">{matrix.masterCount || matrix.totalUsers || 0}</span>
            )}
          </button>

          <button
            type="button"
            className={`nav-btn ${tab === 'faces' ? 'active' : ''}`}
            aria-current={tab === 'faces' ? 'page' : undefined}
            onClick={() => switchTab('faces')}
          >
            <Camera size={16} />
            人脸照片
            <span className="nav-count">{gallery.length}</span>
          </button>

          <button
            type="button"
            className={`nav-btn ${tab === 'logs' ? 'active' : ''}`}
            aria-current={tab === 'logs' ? 'page' : undefined}
            onClick={() => switchTab('logs')}
          >
            <Clock size={16} />
            考勤数据
            <span className="nav-count" title="本地累计考勤库条数">
              {logsData.archiveTotal || logsData.total || 0}
            </span>
          </button>

          <button
            type="button"
            className={`nav-btn ${tab === 'audit' ? 'active' : ''}`}
            aria-current={tab === 'audit' ? 'page' : undefined}
            onClick={() => switchTab('audit')}
          >
            <ClipboardList size={16} />
            操作记录
            <span className="nav-count">{auditLogs.length}</span>
          </button>
        </nav>

        <div className="sidebar-footer">
          <div
            className="runtime-pill"
            title={
              runtime?.error ||
              (runtime?.ready
                ? `SDK 就绪 (${runtime.wineVersion || 'Wine'})${runtime.winePath ? ` · ${runtime.winePath}` : ''}`
                : '正在检测 64 位 SDK 引擎')
            }
          >
            <span
              className={`status-dot ${
                runtime === null ? 'idle' : runtime.ready ? 'ok' : 'err'
              }`}
            />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {runtime === null
                ? '正在预热引擎...'
                : runtime.ready
                ? '引擎就绪'
                : '引擎未就绪'}
            </span>
          </div>
          <button
            type="button"
            className="theme-toggle-btn"
            aria-label={themeTitle}
            title={themeTitle}
            onClick={cycleThemeMode}
          >
            {themeMode === 'light' ? <Sun size={14} /> : themeMode === 'dark' ? <Moon size={14} /> : <Monitor size={14} />}
          </button>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div className="topbar-left">
            <h1 className="topbar-title">{tabMeta[tab].title}</h1>
            <button
              type="button"
              className="topbar-help-btn"
              aria-label="页面说明"
              aria-expanded={helpOpen}
              title={tabMeta[tab].sub}
              {...({ popoverTarget: 'topbar-page-help' } as Record<string, string>)}
            >
              <HelpCircle size={14} />
            </button>
            <div
              id="topbar-page-help"
              ref={helpPopoverRef}
              role="tooltip"
              {...({ popover: 'auto' } as Record<string, string>)}
              className="topbar-help-popover"
            >
              <div>{tabMeta[tab].sub}</div>
              <div className="topbar-help-shortcuts">
                <span><kbd>⌘</kbd>1–5 切换页面</span>
                <span><kbd>⌘</kbd>F 搜索</span>
                <span><kbd>Esc</kbd> 关闭</span>
              </div>
            </div>
          </div>

          <div ref={setTopbarCenterEl} className="topbar-center" />

          <div className="topbar-actions">
            {busy && (
              <span className="topbar-busy-dot" title="正在与考勤机通讯...">
                <Loader2 size={13} className="spin" />
              </span>
            )}
            <div ref={setTopbarActionsEl} className="topbar-page-actions" />
            <button
              type="button"
              className={`device-status-pill ${connectedCount > 0 ? 'has-online' : ''}`}
              title="查看并原地连接 / 断开考勤机"
              {...({ popoverTarget: 'global-device-popover' } as Record<string, string>)}
            >
              {popoverPendingId ? (
                <Loader2 size={12} className="spin" />
              ) : (
                <span className={`dev-dot ${connectedCount > 0 ? 'connected' : ''}`} />
              )}
              <span>
                {connectedCount}/{enabledDevices.length} 台在线
              </span>
              <ChevronDown size={12} />
            </button>

            <div
              id="global-device-popover"
              ref={devicePopoverRef}
              {...({ popover: 'auto' } as Record<string, string>)}
              className="device-popover"
            >
              <div className="device-popover-head">
                <span className="device-popover-title">考勤机连接</span>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    disabled={busy || enabledDevices.length === 0 || connectedCount === enabledDevices.length}
                    onClick={handlePopoverConnectAll}
                  >
                    <Plug size={12} /> 全部连接
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy || connectedCount === 0}
                    onClick={handlePopoverDisconnectAll}
                  >
                    <Unplug size={12} /> 全部断开
                  </button>
                </div>
              </div>

              <div className="device-popover-list">
                {enabledDevices.length === 0 ? (
                  <div style={{ padding: '18px 12px', textAlign: 'center', fontSize: 12.5, color: 'var(--text-muted)' }}>
                    尚未添加启用的考勤机，请在设备总览中新增。
                  </div>
                ) : (
                  enabledDevices.map((dev) => {
                    const st = statuses[dev.id];
                    const isConn = !!st?.connected;
                    const isPending = popoverPendingId === dev.id;
                    return (
                      <div key={dev.id} className="device-popover-row">
                        <div className="device-popover-info">
                          <span className={`dev-dot ${isConn ? 'connected' : ''}`} />
                          <div className="device-popover-text">
                            <span className="device-popover-name" title={dev.name}>
                              {dev.name}
                            </span>
                            <span className="device-popover-ip mono">
                              {dev.port && dev.port !== 4370 ? `${dev.ip}:${dev.port}` : dev.ip}
                            </span>
                            {!isConn && st?.error && (
                              <span className="device-popover-err" title={st.error}>
                                {st.error}
                              </span>
                            )}
                          </div>
                        </div>

                        {isConn ? (
                          <button
                            type="button"
                            className="btn btn-sm"
                            style={{ color: 'var(--danger)', borderColor: 'var(--danger-soft)', flexShrink: 0 }}
                            disabled={busy}
                            onClick={() => handlePopoverDisconnectOne(dev)}
                          >
                            {isPending ? <Loader2 size={12} className="spin" /> : <Unplug size={12} />}
                            {isPending ? '断开中' : '断开'}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            style={{ flexShrink: 0 }}
                            disabled={busy}
                            onClick={() => handlePopoverConnectOne(dev)}
                          >
                            {isPending ? <Loader2 size={12} className="spin" /> : <Plug size={12} />}
                            {isPending ? '连接中' : '连接'}
                          </button>
                        )}
                      </div>
                    );
                  })
                )}
              </div>

              {tab !== 'devices' && (
                <div className="device-popover-foot">
                  <span>需校时或修改 IP 配置？</span>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => {
                      hideDevicePopover();
                      switchTab('devices');
                    }}
                  >
                    <Settings size={12} /> 设备总览
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        {(showRuntimeBanner || connectionsResetBanner) && (
          <div className="global-alert-stack" role="status" aria-live="polite">
            {showRuntimeBanner && runtime && (
              <div className="notice-bar error global-alert-bar">
                <span className="global-alert-text">
                  <AlertTriangle size={14} style={{ flexShrink: 0 }} />
                  <span>64 位 SDK 引擎尚未就绪：{runtime.error || '请检查运行环境配置'}</span>
                </span>
                <span className="global-alert-actions">
                  <button type="button" className="btn btn-sm" onClick={refreshRuntime}>
                    重试检查
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    aria-label="关闭 SDK 未就绪提示"
                    onClick={() => setDismissedRuntimeErr(runtimeErrKey)}
                  >
                    <X size={13} />
                  </button>
                </span>
              </div>
            )}
            {connectionsResetBanner && (
              <div className="notice-bar error global-alert-bar">
                <span className="global-alert-text">
                  <AlertTriangle size={14} style={{ flexShrink: 0 }} />
                  <span>SDK 后台进程已重置，所有考勤机连接已断开，请重新连接后继续硬件操作</span>
                </span>
                <span className="global-alert-actions">
                  <button type="button" className="btn btn-sm" onClick={openDevicePopover}>
                    <Plug size={12} /> 去连接
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    aria-label="关闭断连提示"
                    onClick={() => setConnectionsResetBanner(false)}
                  >
                    <X size={13} />
                  </button>
                </span>
              </div>
            )}
          </div>
        )}

        <div className="content-body scroll-area">
          {tab === 'devices' && (
            <DevicesView
              devices={devices}
              statuses={statuses}
              runtime={runtime}
              busy={busy}
              topbarCenterEl={topbarCenterEl}
              topbarActionsEl={topbarActionsEl}
              onDevicesChange={setDevices}
              onStatusesChange={setStatuses}
              onRefreshRuntime={refreshRuntime}
              onAuditChanged={reloadAudit}
              onOpenDeviceUsers={handleOpenDeviceUsers}
              onOpenDeviceLogs={handleOpenDeviceLogs}
              onNotify={notify}
              setBusy={setBusy}
            />
          )}

          {tab === 'users' && (
            <MemoUsersView
              devices={devices}
              statuses={statuses}
              matrix={matrix}
              busy={busy}
              topbarCenterEl={topbarCenterEl}
              topbarActionsEl={topbarActionsEl}
              initialDeviceNav={usersDeviceNav}
              pendingAppTab={pendingNavTab}
              onDrawerDirtyChange={setUsersDrawerDirty}
              onConfirmAppTabLeave={handleConfirmAppTabLeave}
              onCancelAppTabLeave={handleCancelAppTabLeave}
              onMatrixChange={handleMatrixChange}
              onAuditChanged={reloadAudit}
              onOpenDevicePopover={openDevicePopover}
              onNotify={notify}
              setBusy={setBusy}
            />
          )}

          {tab === 'faces' && (
            <MemoFacesView
              devices={devices}
              statuses={statuses}
              gallery={gallery}
              busy={busy}
              topbarCenterEl={topbarCenterEl}
              topbarActionsEl={topbarActionsEl}
              onReloadGallery={reloadGallery}
              onAuditChanged={reloadAudit}
              onOpenDevicePopover={openDevicePopover}
              onNotify={notify}
              setBusy={setBusy}
            />
          )}

          {tab === 'logs' && (
            <LogsView
              devices={devices}
              statuses={statuses}
              logsData={logsData}
              busy={busy}
              topbarCenterEl={topbarCenterEl}
              topbarActionsEl={topbarActionsEl}
              initialDeviceNav={logsDeviceNav}
              onLogsChange={setLogsData}
              onAuditChanged={reloadAudit}
              onOpenDevicePopover={openDevicePopover}
              onNotify={notify}
              setBusy={setBusy}
            />
          )}

          {tab === 'audit' && (
            <AuditView logs={auditLogs} onReload={reloadAudit} onNotify={notify} />
          )}
        </div>

        <ProgressModal progress={progress} />
        <ToastHost toasts={toasts} onDismiss={dismissToast} />
      </main>
    </div>
  );
}
