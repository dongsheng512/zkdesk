import { memo, useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Calendar,
  ChevronDown,
  Clock,
  Database,
  Download,
  FileArchive,
  FileSpreadsheet,
  FileText,
  Filter,
  Info,
  Plug,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  ArchiveOverviewResponse,
  AttendanceRecord,
  DailySummaryRow,
  DeviceConfig,
  DeviceStatus,
  PruneArchivePreview,
  PullLogsResponse,
} from '../../bindings/zk_mac/internal/models';
import * as ZK from '../../bindings/zk_mac/internal/service/zkservice';
import { DeviceSelectorList } from '../components/DeviceSelectorList';
import { ModalDialog } from '../components/ModalDialog';
import { loadLastDevices, saveLastDevices } from '../utils/deviceSelection';

interface LogsViewProps {
  devices: DeviceConfig[];
  statuses: Record<string, DeviceStatus | undefined>;
  logsData: PullLogsResponse;
  busy: boolean;
  topbarCenterEl: HTMLDivElement | null;
  topbarActionsEl: HTMLDivElement | null;
  initialDeviceNav?: { deviceId: string; seq: number } | null;
  onLogsChange: (data: PullLogsResponse) => void;
  onAuditChanged: () => void;
  onOpenDevicePopover: () => void;
  onNotify: (type: 'info' | 'success' | 'error', text: string) => void;
  setBusy: (v: boolean) => void;
}

const LOGS_VIEW_MODE_KEY = 'zkdesk:logs_view_mode';

function readStoredLogsViewMode(): 'summary' | 'raw' {
  try {
    return window.localStorage.getItem(LOGS_VIEW_MODE_KEY) === 'raw' ? 'raw' : 'summary';
  } catch {
    return 'summary';
  }
}

type DatePreset = 'today' | '7d' | 'month' | 'prevMonth';
type ExportFormat = 'xlsx' | 'abt' | 'csv' | 'summary_csv' | 'txt';

interface PullModalState {
  deviceIds: string[];
  startDate: string;
  endDate: string;
}

function formatDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getPresetRange(preset: DatePreset): [string, string] {
  const now = new Date();
  if (preset === 'today') {
    const s = formatDate(now);
    return [s, s];
  }
  if (preset === '7d') {
    const from = new Date(now);
    from.setDate(now.getDate() - 6);
    return [formatDate(from), formatDate(now)];
  }
  if (preset === 'month') {
    const from = new Date(now.getFullYear(), now.getMonth(), 1);
    return [formatDate(from), formatDate(now)];
  }
  const from = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const to = new Date(now.getFullYear(), now.getMonth(), 0);
  return [formatDate(from), formatDate(to)];
}

function matchPreset(start: string, end: string): DatePreset | null {
  for (const key of ['today', '7d', 'month', 'prevMonth'] as const) {
    const [s, e] = getPresetRange(key);
    if (start === s && end === e) return key;
  }
  return null;
}

function shortDeviceName(name: string): string {
  return name.replace(/\s*\([^)]*\)\s*$/, '').trim() || name;
}

function getCutoffPresetDate(preset: 'thisMonth' | '1m' | '3m' | '6m'): string {
  const now = new Date();
  if (preset === 'thisMonth') {
    return formatDate(new Date(now.getFullYear(), now.getMonth(), 1));
  }
  const d = new Date(now);
  if (preset === '1m') d.setMonth(d.getMonth() - 1);
  else if (preset === '3m') d.setMonth(d.getMonth() - 3);
  else d.setMonth(d.getMonth() - 6);
  return formatDate(d);
}

const VIRTUAL_ROW_HEIGHT = 38;
const VIRTUAL_OVERSCAN = 12;

interface LogsVirtualTableProps {
  viewMode: 'summary' | 'raw';
  filteredSummary: DailySummaryRow[];
  filteredRaw: AttendanceRecord[];
  showDeptColumn: boolean;
  hasSecondaryFilter: boolean;
  resetKey: string;
  onSelectSummaryRow: (row: DailySummaryRow) => void;
}

const LogsVirtualTable = memo(function LogsVirtualTable({
  viewMode,
  filteredSummary,
  filteredRaw,
  showDeptColumn,
  hasSecondaryFilter,
  resetKey,
  onSelectSummaryRow,
}: LogsVirtualTableProps) {
  const tableScrollRef = useRef<HTMLDivElement | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const [tableScrollTop, setTableScrollTop] = useState(0);
  const [tableViewportHeight, setTableViewportHeight] = useState(520);

  const handleTableScroll = useCallback(() => {
    const el = tableScrollRef.current;
    if (!el) return;
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = null;
      if (tableScrollRef.current) {
        setTableScrollTop(tableScrollRef.current.scrollTop);
      }
    });
  }, []);

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current);
      }
    };
  }, []);

  const totalCount = viewMode === 'summary' ? filteredSummary.length : filteredRaw.length;
  const isEmpty = totalCount === 0;

  useEffect(() => {
    const el = tableScrollRef.current;
    if (!el) return;
    const updateHeight = () => {
      if (el.clientHeight > 0) setTableViewportHeight(el.clientHeight);
    };
    updateHeight();
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(updateHeight);
      ro.observe(el);
      return () => ro.disconnect();
    }
  }, [viewMode, isEmpty]);

  useEffect(() => {
    if (tableScrollRef.current) {
      tableScrollRef.current.scrollTop = 0;
    }
    setTableScrollTop(0);
  }, [resetKey]);

  // Compute only the active viewMode's slice range
  const sliceRange = useMemo(() => {
    const start = Math.max(0, Math.floor(tableScrollTop / VIRTUAL_ROW_HEIGHT) - VIRTUAL_OVERSCAN);
    const end = Math.min(
      totalCount,
      Math.ceil((tableScrollTop + tableViewportHeight) / VIRTUAL_ROW_HEIGHT) + VIRTUAL_OVERSCAN
    );
    return {
      start,
      end,
      topPad: start * VIRTUAL_ROW_HEIGHT,
      bottomPad: Math.max(0, (totalCount - end) * VIRTUAL_ROW_HEIGHT),
    };
  }, [totalCount, tableScrollTop, tableViewportHeight]);

  if (viewMode === 'summary') {
    if (filteredSummary.length === 0) {
      return (
        <div className="empty-state">
          <Calendar size={30} strokeWidth={1.5} />
          <div>
            {hasSecondaryFilter
              ? '当前筛选条件下没有匹配的每日汇总记录'
              : '当前日期区间暂无每日汇总数据，可调整上方日期/考勤机或点击「拉取考勤」'}
          </div>
        </div>
      );
    }

    const colSpan = showDeptColumn ? 10 : 9;
    return (
      <div
        ref={tableScrollRef}
        onScroll={handleTableScroll}
        tabIndex={0}
        role="region"
        aria-label="每日首末打卡汇总表"
        className="table-wrapper"
      >
        <table className="data-table logs-virtual-table" style={{ minWidth: showDeptColumn ? 1020 : 920 }}>
          <thead>
            <tr>
              <th className="cell-nowrap" style={{ width: 106 }}>日期</th>
              <th className="cell-nowrap" style={{ width: 76 }}>工号</th>
              <th className="cell-nowrap" style={{ width: 96 }}>姓名</th>
              {showDeptColumn && <th className="cell-nowrap" style={{ width: 100 }}>部门</th>}
              <th className="cell-nowrap" style={{ width: 90 }}>首次打卡</th>
              <th className="cell-nowrap" style={{ width: 90 }}>末次打卡</th>
              <th className="cell-nowrap" style={{ width: 62 }}>次数</th>
              <th className="cell-nowrap" style={{ width: 90 }}>跨度时长</th>
              <th className="cell-nowrap" style={{ width: 170 }}>状态提醒</th>
              <th>当日全部打卡点</th>
            </tr>
          </thead>
          <tbody>
            {sliceRange.topPad > 0 && (
              <tr className="logs-virtual-spacer" aria-hidden="true">
                <td colSpan={colSpan} style={{ height: sliceRange.topPad }} />
              </tr>
            )}
            {filteredSummary.slice(sliceRange.start, sliceRange.end).map((row) => {
              const times = row.allTimes || [];
              const previewTimes = times.slice(0, 3).join(' · ');
              const extraCount = times.length > 3 ? times.length - 3 : 0;
              const fullTimesText = times.join(' · ');
              return (
                <tr
                  key={`${row.date}-${row.pin}`}
                  tabIndex={0}
                  className={`row-clickable ${row.abnormal ? 'row-diff' : ''}`}
                  onClick={() => onSelectSummaryRow(row)}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return;
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectSummaryRow(row);
                    }
                  }}
                >
                  <td className="mono cell-nowrap">{row.date}</td>
                  <td className="mono cell-nowrap">{row.pin}</td>
                  <td className="cell-nowrap" style={{ fontWeight: 550 }}>{row.name || '-'}</td>
                  {showDeptColumn && (
                    <td className="cell-nowrap">
                      {row.department || <span style={{ color: 'var(--text-muted)' }}>-</span>}
                    </td>
                  )}
                  <td className="mono cell-nowrap">{row.firstTime}</td>
                  <td className="mono cell-nowrap">
                    {row.lastTime || <span style={{ color: 'var(--danger)' }}>缺失</span>}
                  </td>
                  <td className="mono cell-nowrap">{row.punchCount}</td>
                  <td className="mono cell-nowrap">{row.workDuration}</td>
                  <td className="cell-nowrap">
                    {row.abnormal ? (
                      <span className="badge badge-warn">
                        <AlertTriangle size={11} /> {row.abnormalNote}
                      </span>
                    ) : (
                      <span className="status-plain ok">
                        <span className="status-plain-dot" /> 正常
                      </span>
                    )}
                  </td>
                  <td className="cell-nowrap">
                    <button
                      type="button"
                      className="punch-preview-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectSummaryRow(row);
                      }}
                    >
                      <span className="punch-preview-text" aria-hidden="true">
                        {previewTimes}
                      </span>
                      {extraCount > 0 && (
                        <span className="punch-more-pill" aria-hidden="true">
                          +{extraCount}
                        </span>
                      )}
                      <span className="sr-only">
                        查看 {row.name || row.pin} {row.date} 全部 {times.length} 次打卡：{fullTimesText}
                      </span>
                    </button>
                  </td>
                </tr>
              );
            })}
            {sliceRange.bottomPad > 0 && (
              <tr className="logs-virtual-spacer" aria-hidden="true">
                <td colSpan={colSpan} style={{ height: sliceRange.bottomPad }} />
              </tr>
            )}
          </tbody>
        </table>
      </div>
    );
  }

  if (filteredRaw.length === 0) {
    return (
      <div className="empty-state">
        <Calendar size={30} strokeWidth={1.5} />
        <div>
          {hasSecondaryFilter
            ? '当前筛选条件下没有匹配的打卡流水'
            : '当前日期区间暂无考勤记录，可调整上方日期/考勤机或点击「拉取考勤」'}
        </div>
      </div>
    );
  }

  const colSpan = showDeptColumn ? 7 : 6;
  return (
    <div
      ref={tableScrollRef}
      onScroll={handleTableScroll}
      tabIndex={0}
      role="region"
      aria-label="考勤流水列表"
      className="table-wrapper"
    >
      <table className="data-table logs-virtual-table" style={{ minWidth: showDeptColumn ? 840 : 740 }}>
        <thead>
          <tr>
            <th className="cell-nowrap" style={{ width: 82 }}>工号</th>
            <th className="cell-nowrap" style={{ width: 104 }}>姓名</th>
            {showDeptColumn && <th className="cell-nowrap" style={{ width: 104 }}>部门</th>}
            <th className="cell-nowrap" style={{ width: 175 }}>打卡时间</th>
            <th>设备</th>
            <th className="cell-nowrap" style={{ width: 96 }}>验证方式</th>
            <th className="cell-nowrap" style={{ width: 96 }}>状态</th>
          </tr>
        </thead>
        <tbody>
          {sliceRange.topPad > 0 && (
            <tr className="logs-virtual-spacer" aria-hidden="true">
              <td colSpan={colSpan} style={{ height: sliceRange.topPad }} />
            </tr>
          )}
          {filteredRaw.slice(sliceRange.start, sliceRange.end).map((r, idx) => (
            <tr key={`${r.deviceId}-${r.pin}-${r.timestamp}-${sliceRange.start + idx}`}>
              <td className="mono cell-nowrap">{r.pin}</td>
              <td className="cell-nowrap">{r.name || <span style={{ color: 'var(--text-muted)' }}>-</span>}</td>
              {showDeptColumn && (
                <td className="cell-nowrap">
                  {r.department || <span style={{ color: 'var(--text-muted)' }}>-</span>}
                </td>
              )}
              <td className="mono cell-nowrap">{r.timestamp}</td>
              <td className="cell-nowrap" title={r.deviceName}>{r.deviceName}</td>
              <td className="cell-nowrap" style={{ color: 'var(--text-secondary)' }}>
                {r.verifyLabel}
              </td>
              <td className="cell-nowrap">{r.inOutLabel}</td>
            </tr>
          ))}
          {sliceRange.bottomPad > 0 && (
            <tr className="logs-virtual-spacer" aria-hidden="true">
              <td colSpan={colSpan} style={{ height: sliceRange.bottomPad }} />
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
});

export const LogsView = memo(function LogsView({
  devices,
  statuses,
  logsData,
  busy,
  topbarCenterEl,
  topbarActionsEl,
  initialDeviceNav,
  onLogsChange,
  onAuditChanged,
  onOpenDevicePopover,
  onNotify,
  setBusy,
}: LogsViewProps) {
  const exportPopoverId = useId();
  const exportPopoverRef = useRef<HTMLDivElement | null>(null);
  const querySeqRef = useRef(0);
  const skipNextAutoQueryRef = useRef(false);

  const enabledDevices = useMemo(() => devices.filter((d) => d.enabled), [devices]);
  const connectedDeviceIds = useMemo(
    () => enabledDevices.filter((d) => statuses[d.id]?.connected).map((d) => d.id),
    [enabledDevices, statuses]
  );
  const connectedSet = useMemo(() => new Set(connectedDeviceIds), [connectedDeviceIds]);
  const [memoryVersion, setMemoryVersion] = useState(0);

  // Local archive query criteria (completely decoupled from hardware connection state)
  const [filterDeviceId, setFilterDeviceId] = useState<string>(''); // '' = all devices (incl. imported ABT sensors)
  const [startDate, setStartDate] = useState<string>(() => getPresetRange('month')[0]);
  const [endDate, setEndDate] = useState<string>(() => getPresetRange('month')[1]);
  const [querying, setQuerying] = useState(false);

  const activePreset = useMemo<DatePreset | null>(
    () => matchPreset(startDate, endDate),
    [startDate, endDate]
  );

  // Default view: daily summary (persisted via localStorage)
  const [viewMode, setViewMode] = useState<'summary' | 'raw'>(readStoredLogsViewMode);
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [filterDept, setFilterDept] = useState('');
  const [filterVerify, setFilterVerify] = useState('');
  const [onlyAbnormal, setOnlyAbnormal] = useState(false);

  const changeViewMode = (next: 'summary' | 'raw') => {
    setViewMode(next);
    try {
      window.localStorage.setItem(LOGS_VIEW_MODE_KEY, next);
    } catch {
      // ignore storage errors
    }
  };

  useEffect(() => {
    if (initialDeviceNav?.deviceId) {
      setFilterDeviceId(initialDeviceNav.deviceId);
    }
  }, [initialDeviceNav]);

  // Modals: Hardware Pull Confirm, Local Archive Overview, Local Archive Prune, Daily Punch Detail
  const [pullModal, setPullModal] = useState<PullModalState | null>(null);
  const [archiveModalOpen, setArchiveModalOpen] = useState(false);
  const [archiveOverview, setArchiveOverview] = useState<ArchiveOverviewResponse | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(false);
  const [pruneModal, setPruneModal] = useState<{ beforeDate: string; deviceId: string } | null>(null);
  const [prunePreview, setPrunePreview] = useState<PruneArchivePreview | null>(null);
  const [pruning, setPruning] = useState(false);
  const [detailRow, setDetailRow] = useState<DailySummaryRow | null>(null);

  const reusableLogsPullIds = useMemo(
    () => loadLastDevices('logs_pull').filter((id) => connectedSet.has(id)),
    [connectedSet, memoryVersion, pullModal !== null]
  );

  const loadArchiveOverview = useCallback(async (silent = false) => {
    setLoadingOverview(true);
    try {
      const ov = await ZK.GetAttendanceArchiveOverview();
      setArchiveOverview(ov);
    } catch (err: any) {
      if (!silent) {
        onNotify('error', `读取本地累计库概览失败：${err?.message || err}`);
      }
    } finally {
      setLoadingOverview(false);
    }
  }, [onNotify]);

  // Preload archive overview silently so .ABT imported devices appear in the top device filter
  useEffect(() => {
    void loadArchiveOverview(true);
  }, [loadArchiveOverview]);

  const externalArchiveDevices = useMemo(
    () => (archiveOverview?.devices || []).filter((st) => !st.configured && st.count > 0),
    [archiveOverview]
  );

  const openArchiveOverview = () => {
    setArchiveModalOpen(true);
    void loadArchiveOverview();
  };

  // Live preview of how many local records would be removed (debounced 200ms)
  useEffect(() => {
    if (!pruneModal || pruneModal.beforeDate.length !== 10) {
      setPrunePreview(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      ZK.PreviewPruneAttendanceArchive({
        beforeDate: pruneModal.beforeDate,
        deviceId: pruneModal.deviceId,
      })
        .then((res) => {
          if (!cancelled) setPrunePreview(res);
        })
        .catch(() => {
          if (!cancelled) setPrunePreview(null);
        });
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [pruneModal]);

  const openPruneModal = () => {
    setArchiveModalOpen(false);
    setPruneModal({
      beforeDate: getCutoffPresetDate('thisMonth'),
      deviceId: '',
    });
  };

  const handleConfirmPrune = async () => {
    if (!pruneModal || !prunePreview || prunePreview.matchCount === 0) return;
    setPruning(true);
    try {
      const res = await ZK.PruneAttendanceArchive({
        beforeDate: pruneModal.beforeDate,
        deviceId: pruneModal.deviceId,
      });
      setPruneModal(null);
      onAuditChanged();
      await runLocalArchiveQuery(startDate, endDate, filterDeviceId);
      void loadArchiveOverview();
      onNotify(
        'success',
        `已清理本地 ${res.removed} 条历史考勤（剩余 ${res.remainCount} 条，已自动备份至 backups/，未改动考勤机）`
      );
    } catch (err: any) {
      onNotify('error', `清理本地考勤库失败：${err?.message || err}`);
    } finally {
      setPruning(false);
    }
  };

  const runLocalArchiveQuery = useCallback(
    async (sDate: string, eDate: string, devId: string) => {
      if (!sDate || !eDate || sDate > eDate) return;
      const seq = ++querySeqRef.current;
      const ids = devId ? [devId] : [];
      setQuerying(true);
      try {
        const res = await ZK.QueryArchivedLogs(sDate, eDate, ids);
        if (seq !== querySeqRef.current) return;
        onLogsChange(res);
      } catch (err: any) {
        if (seq !== querySeqRef.current) return;
        onNotify('error', `查询本地累计库失败：${err?.message || err}`);
      } finally {
        if (seq === querySeqRef.current) {
          setQuerying(false);
        }
      }
    },
    [onLogsChange, onNotify]
  );

  // Auto-query local cumulative archive whenever date range or local device filter changes
  useEffect(() => {
    if (skipNextAutoQueryRef.current) {
      skipNextAutoQueryRef.current = false;
      return;
    }
    void runLocalArchiveQuery(startDate, endDate, filterDeviceId);
  }, [startDate, endDate, filterDeviceId, runLocalArchiveQuery]);

  const deptOptions = useMemo(() => {
    const set = new Set<string>();
    for (const r of logsData.records || []) {
      if (r.department) set.add(r.department);
    }
    return Array.from(set).sort();
  }, [logsData.records]);

  const showDeptColumn = deptOptions.length > 0;

  const applyPreset = (preset: DatePreset) => {
    const [s, e] = getPresetRange(preset);
    setStartDate(s);
    setEndDate(e);
  };

  const clearSecondaryFilters = () => {
    setQuery('');
    setFilterDept('');
    setFilterVerify('');
    setOnlyAbnormal(false);
  };

  // ==================== Hardware Pull Modal (Pre-selects Connected Devices!) ====================
  const openPullModal = () => {
    if (connectedDeviceIds.length === 0) {
      onOpenDevicePopover();
      onNotify('info', '当前没有已连接的考勤机，请在右上角设备面板中先连接');
      return;
    }
    setPullModal({
      deviceIds: [...connectedDeviceIds],
      startDate,
      endDate,
    });
  };

  const handleConfirmPull = async () => {
    if (!pullModal) return;
    const targets = pullModal.deviceIds.filter((id) => connectedDeviceIds.includes(id));
    if (targets.length === 0) {
      onNotify('error', '请至少勾选一台已连接的考勤机');
      return;
    }
    if (!pullModal.startDate || !pullModal.endDate || pullModal.startDate > pullModal.endDate) {
      onNotify('error', '拉取开始日期不能晚于结束日期');
      return;
    }

    saveLastDevices('logs_pull', targets);
    setMemoryVersion((v) => v + 1);
    const req = {
      deviceIds: targets,
      startDate: pullModal.startDate,
      endDate: pullModal.endDate,
    };
    // Close confirmation modal before launching hardware pull so centered ProgressModal displays cleanly
    setPullModal(null);
    setBusy(true);
    try {
      const res = await ZK.PullAttendanceLogs(req);
      onAuditChanged();
      // Re-query current local view so newly pulled records seamlessly merge with all other devices' local archive!
      await runLocalArchiveQuery(startDate, endDate, filterDeviceId);
      void loadArchiveOverview(true);

      const errDevs = (res.summaries || []).filter((s) => s.error);
      if (errDevs.length > 0) {
        onNotify(
          'info',
          `增量拉取完成：拉取 ${res.total} 条，新增入库 ${res.addedNew} 条（${errDevs.length} 台失败：${shortDeviceName(errDevs[0].deviceName)}）`
        );
      } else {
        onNotify(
          'success',
          `已从 ${targets.length} 台考勤机拉取并合并入库：新增 ${res.addedNew} 条，本地累计库共 ${res.archiveTotal} 条`
        );
      }
    } catch (err: any) {
      onNotify('error', `拉取失败：${err?.message || err}`);
    } finally {
      setBusy(false);
    }
  };

  const handleImportABT = async () => {
    setBusy(true);
    try {
      const res = await ZK.ImportABTLogsFromDialog();
      if (!res || res.total === 0) return;

      let minDay = '';
      let maxDay = '';
      for (const r of res.records || []) {
        const d = (r.timestamp || '').slice(0, 10);
        if (d.length === 10) {
          if (!minDay || d < minDay) minDay = d;
          if (!maxDay || d > maxDay) maxDay = d;
        }
      }
      querySeqRef.current++;
      if (minDay && maxDay && (minDay !== startDate || maxDay !== endDate)) {
        skipNextAutoQueryRef.current = true;
        setStartDate(minDay);
        setEndDate(maxDay);
      }
      onLogsChange(res);
      onAuditChanged();
      void loadArchiveOverview(true);
      onNotify(
        'success',
        `已导入 ${res.total} 条打卡记录（新增入库 ${res.addedNew} 条，本地累计库共 ${res.archiveTotal} 条）`
      );
    } catch (err: any) {
      onNotify('error', `导入 .ABT 失败：${err?.message || err}`);
    } finally {
      setBusy(false);
    }
  };

  // ==================== Pre-built Search & Date|PIN Indices ====================
  const indexedLogs = useMemo(() => {
    const records = logsData.records || [];
    const summary = logsData.dailySummary || [];

    const recordsByDatePin = new Map<string, AttendanceRecord[]>();
    const rawItems = records.map((r) => {
      const day = (r.timestamp || '').slice(0, 10);
      const key = `${day}|${r.pin}`;
      let list = recordsByDatePin.get(key);
      if (!list) {
        list = [];
        recordsByDatePin.set(key, list);
      }
      list.push(r);
      return {
        record: r,
        searchText: `${r.pin} ${r.name || ''} ${r.department || ''} ${r.timestamp || ''} ${r.deviceName || ''}`.toLowerCase(),
      };
    });

    const summaryItems = summary.map((row) => ({
      row,
      key: `${row.date}|${row.pin}`,
      searchText: `${row.pin} ${row.name || ''} ${row.department || ''} ${row.date || ''}`.toLowerCase(),
    }));

    return { rawItems, summaryItems, recordsByDatePin };
  }, [logsData.records, logsData.dailySummary]);

  // ==================== Secondary Filtering & WYSIWYG Query Export ====================
  const filteredRaw = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    return indexedLogs.rawItems
      .filter(({ record: r, searchText }) => {
        if (filterDept && r.department !== filterDept) return false;
        if (filterVerify && r.verifyLabel !== filterVerify) return false;
        if (q && !searchText.includes(q)) return false;
        return true;
      })
      .map((entry) => entry.record);
  }, [indexedLogs.rawItems, deferredQuery, filterDept, filterVerify]);

  const filteredSummary = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    return indexedLogs.summaryItems
      .filter(({ row, searchText }) => {
        if (onlyAbnormal && !row.abnormal) return false;
        if (filterDept && row.department !== filterDept) return false;
        if (q && !searchText.includes(q)) return false;
        return true;
      })
      .map((entry) => entry.row);
  }, [indexedLogs.summaryItems, deferredQuery, filterDept, onlyAbnormal]);

  const tableResetKey = `${viewMode}|${startDate}|${endDate}|${filterDeviceId}|${deferredQuery}|${filterDept}|${filterVerify}|${onlyAbnormal}`;

  const abnormalCount = useMemo(
    () => (logsData.dailySummary || []).filter((r) => r.abnormal).length,
    [logsData.dailySummary]
  );

  const queriedRecords = useMemo<AttendanceRecord[]>(() => {
    if (viewMode === 'raw') {
      return filteredRaw;
    }
    if (filteredSummary.length === 0) return [];
    const result: AttendanceRecord[] = [];
    for (const row of filteredSummary) {
      const bucket = indexedLogs.recordsByDatePin.get(`${row.date}|${row.pin}`);
      if (bucket) {
        for (const rec of bucket) result.push(rec);
      }
    }
    return result;
  }, [viewMode, filteredRaw, filteredSummary, indexedLogs.recordsByDatePin]);

  const queriedSummaryCount = useMemo(() => {
    if (viewMode === 'summary') return filteredSummary.length;
    const keys = new Set<string>();
    for (const r of filteredRaw) {
      if (r.timestamp.length >= 10) {
        keys.add(`${r.timestamp.slice(0, 10)}|${r.pin}`);
      }
    }
    return keys.size;
  }, [viewMode, filteredSummary.length, filteredRaw]);

  const hasSecondaryFilter = Boolean(
    query.trim() ||
      filterDept ||
      (viewMode === 'summary' && onlyAbnormal) ||
      (viewMode === 'raw' && filterVerify)
  );
  const isNarrowed = hasSecondaryFilter && queriedRecords.length < (logsData.records || []).length;

  const buildExportMeta = (overrideFullRange = false) => {
    const dateTag =
      startDate === endDate
        ? startDate.replace(/-/g, '')
        : `${startDate.replace(/-/g, '')}_${endDate.replace(/-/g, '')}`;
    const prefixParts = [`考勤查询_${dateTag}`];
    const scopeParts = [`${startDate}~${endDate}`];

    if (filterDeviceId) {
      const dev = enabledDevices.find((d) => d.id === filterDeviceId);
      const extDev = !dev ? externalArchiveDevices.find((d) => d.deviceId === filterDeviceId) : undefined;
      if (dev) {
        const sName = shortDeviceName(dev.name);
        prefixParts.push(sName);
        scopeParts.push(sName);
      } else if (extDev) {
        const sName = shortDeviceName(extDev.deviceName || extDev.deviceId);
        prefixParts.push(sName);
        scopeParts.push(`外部导入:${sName}`);
      }
    }

    if (!overrideFullRange) {
      if (filterDept) {
        prefixParts.push(filterDept);
        scopeParts.push(`部门:${filterDept}`);
      }
      if (viewMode === 'summary' && onlyAbnormal) {
        prefixParts.push('仅异常');
        scopeParts.push('仅单次/异常');
      }
      if (viewMode === 'raw' && filterVerify) {
        prefixParts.push(filterVerify);
        scopeParts.push(`方式:${filterVerify}`);
      }
      if (query.trim()) {
        prefixParts.push(query.trim());
        scopeParts.push(`搜索:${query.trim()}`);
      }
    }

    return {
      filePrefix: prefixParts.join('_'),
      scopeNote: scopeParts.join(' · '),
    };
  };

  const handleExport = async (
    fmt: ExportFormat,
    options?: {
      records?: AttendanceRecord[];
      dailySummary?: DailySummaryRow[];
      filePrefix?: string;
      scopeNote?: string;
      fullRange?: boolean;
    }
  ) => {
    try {
      (exportPopoverRef.current as (HTMLDivElement & { hidePopover?: () => void }) | null)?.hidePopover?.();
    } catch {
      // ignore if popover not open or unsupported
    }

    const targetRecords = options?.records ?? (options?.fullRange ? logsData.records || [] : queriedRecords);
    const targetSummary =
      options?.dailySummary ??
      (options?.fullRange ? logsData.dailySummary || [] : viewMode === 'summary' ? filteredSummary : []);

    if (fmt === 'summary_csv' ? targetSummary.length === 0 && targetRecords.length === 0 : targetRecords.length === 0) {
      onNotify('error', '当前查询结果为空，无法导出');
      return;
    }

    const meta = buildExportMeta(Boolean(options?.fullRange));
    try {
      const saved = await ZK.ExportQueriedLogs({
        format: fmt,
        records: targetRecords,
        dailySummary: targetSummary,
        filePrefix: options?.filePrefix || meta.filePrefix,
        scopeNote: options?.scopeNote || meta.scopeNote,
      });
      if (saved) {
        onAuditChanged();
        const label =
          fmt === 'xlsx'
            ? `双 Sheet Excel（每日首末汇总 + ${targetRecords.length} 条流水）`
            : fmt === 'abt'
              ? `ZKTime 兼容 .ABT（${targetRecords.length} 条流水）`
              : fmt === 'summary_csv'
                ? `每日汇总 CSV（${targetSummary.length || queriedSummaryCount} 条汇总）`
                : fmt === 'txt'
                  ? `ZKTime GBK TXT（${targetRecords.length} 条流水）`
                  : `原始流水 CSV（${targetRecords.length} 条流水）`;
        onNotify('success', `已导出查询结果 ${label}：${saved}`);
      }
    } catch (err: any) {
      onNotify('error', `导出失败：${err?.message || err}`);
    }
  };

  const detailRecords = useMemo(() => {
    if (!detailRow) return [];
    const list = indexedLogs.recordsByDatePin.get(`${detailRow.date}|${detailRow.pin}`) || [];
    return [...list].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  }, [detailRow, indexedLogs.recordsByDatePin]);

  const invalidDateRange = Boolean(startDate && endDate && startDate > endDate);
  const pullModalPreset = pullModal ? matchPreset(pullModal.startDate, pullModal.endDate) : null;
  const pullModalInvalidDate = Boolean(
    pullModal && pullModal.startDate && pullModal.endDate && pullModal.startDate > pullModal.endDate
  );

  const errorSummaries = (logsData.summaries || []).filter((s) => !!s.error);
  const showControlFooter =
    invalidDateRange ||
    errorSummaries.length > 0 ||
    (!querying && (logsData.total || 0) === 0 && (logsData.summaries || []).length === 0);

  return (
    <>
      {topbarCenterEl &&
        createPortal(
          <div className="topbar-segmented" role="group" aria-label="视图模式">
            <button
              type="button"
              className={viewMode === 'summary' ? 'active' : ''}
              aria-pressed={viewMode === 'summary'}
              onClick={() => changeViewMode('summary')}
            >
              每日汇总
              <span className="topbar-tab-count">{(logsData.dailySummary || []).length}</span>
            </button>
            <button
              type="button"
              className={viewMode === 'raw' ? 'active' : ''}
              aria-pressed={viewMode === 'raw'}
              onClick={() => changeViewMode('raw')}
            >
              原始流水
              <span className="topbar-tab-count">{logsData.total || 0}</span>
            </button>
          </div>,
          topbarCenterEl
        )}

      {topbarActionsEl &&
        createPortal(
          <>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={busy}
              onClick={openPullModal}
              title={
                connectedDeviceIds.length === 0
                  ? '点击打开右上角设备连接面板，连接后即可增量拉取打卡'
                  : '弹窗手动选择要拉取的考勤机与日期范围，并自动去重合并到本地累计库'
              }
            >
              {connectedDeviceIds.length === 0 ? (
                <>
                  <Plug size={13} /> 拉取考勤
                </>
              ) : (
                <>
                  <RefreshCw size={13} className={busy ? 'spin' : ''} />
                  拉取考勤 ({connectedDeviceIds.length})
                </>
              )}
            </button>

            <div className="split-btn">
              <button
                type="button"
                className="btn btn-sm split-btn-main"
                disabled={queriedRecords.length === 0}
                title={`导出当前查询结果到双 Sheet Excel（${queriedSummaryCount} 条日汇总 + ${queriedRecords.length} 条流水）`}
                onClick={() => handleExport('xlsx')}
              >
                <FileSpreadsheet size={13} />
                导出 Excel
                {queriedRecords.length > 0 && (
                  <span className="export-count-pill">{queriedRecords.length}</span>
                )}
              </button>
              <button
                type="button"
                className="btn btn-sm split-btn-caret"
                aria-label="更多导出格式"
                disabled={queriedRecords.length === 0 && (logsData.records || []).length === 0}
                title="更多导出格式（.ABT / CSV / GBK TXT）"
                {...({ popoverTarget: exportPopoverId } as Record<string, string>)}
              >
                <ChevronDown size={13} />
              </button>
            </div>

            <div
              id={exportPopoverId}
              ref={exportPopoverRef}
              {...({ popover: 'auto' } as Record<string, string>)}
              className="export-popover"
            >
              <button
                type="button"
                className="export-popover-item"
                disabled={queriedRecords.length === 0}
                onClick={() => handleExport('abt')}
                title={`导出当前查询的 ${queriedRecords.length} 条流水为原版 ZKTime 5.0 兼容 .ABT 格式`}
              >
                <FileArchive size={14} />
                <span>导出 .ABT</span>
                <span className="export-popover-sub">{queriedRecords.length} 条</span>
              </button>
              <button
                type="button"
                className="export-popover-item"
                disabled={queriedRecords.length === 0}
                onClick={() => handleExport('summary_csv')}
              >
                <FileSpreadsheet size={14} />
                <span>导出每日汇总 CSV</span>
                <span className="export-popover-sub">{queriedSummaryCount} 条</span>
              </button>
              <button
                type="button"
                className="export-popover-item"
                disabled={queriedRecords.length === 0}
                onClick={() => handleExport('csv')}
              >
                <Download size={14} />
                <span>导出原始流水 CSV</span>
                <span className="export-popover-sub">{queriedRecords.length} 条</span>
              </button>
              <button
                type="button"
                className="export-popover-item"
                disabled={queriedRecords.length === 0}
                onClick={() => handleExport('txt')}
                title="GBK 编码 Tab 分隔明文，可直接导入老版 ZKTime 5.0"
              >
                <FileText size={14} />
                <span>导出 ZKTime TXT</span>
                <span className="export-popover-sub">GBK</span>
              </button>

              {isNarrowed && (logsData.records || []).length > 0 && (
                <>
                  <div className="export-popover-divider" />
                  <button
                    type="button"
                    className="export-popover-item"
                    onClick={() => handleExport('xlsx', { fullRange: true })}
                    title="忽略搜索/异常筛选，导出当前日期区间与设备范围的全部记录"
                  >
                    <FileSpreadsheet size={14} />
                    <span>导出本区间全部 Excel</span>
                    <span className="export-popover-sub">{logsData.total} 条</span>
                  </button>
                </>
              )}
            </div>
          </>,
          topbarActionsEl
        )}

      <div className="card logs-control-card">
        {/* Row 1: 日期筛选 + 考勤机范围 + 本地库/导入 */}
        <div className="logs-control-row">
          <div className="toolbar-row" style={{ gap: 8 }}>
            <div className="date-range-group">
              <Calendar size={14} />
              <input
                type="date"
                className="mono"
                aria-label="开始日期"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
              />
              <span style={{ fontSize: 12 }}>至</span>
              <input
                type="date"
                className="mono"
                aria-label="结束日期"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
              />
            </div>

            <div className="segmented" role="group" aria-label="快捷日期区间">
              {(
                [
                  ['today', '今天'],
                  ['7d', '近 7 天'],
                  ['month', '本月'],
                  ['prevMonth', '上月'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={activePreset === key ? 'active' : ''}
                  onClick={() => applyPreset(key)}
                >
                  {label}
                </button>
              ))}
            </div>

            <select
              className="select"
              aria-label="按考勤机筛选本地记录"
              value={filterDeviceId}
              onChange={(e) => setFilterDeviceId(e.target.value)}
            >
              <option value="">
                全部考勤机 ({enabledDevices.length} 台{externalArchiveDevices.length > 0 ? ` + ${externalArchiveDevices.length} 导入` : ''})
              </option>
              {enabledDevices.map((d) => (
                <option key={d.id} value={d.id}>
                  {statuses[d.id]?.connected ? '● ' : '○ '}
                  {shortDeviceName(d.name)}
                </option>
              ))}
              {externalArchiveDevices.length > 0 && (
                <optgroup label="外部导入 (.ABT)">
                  {externalArchiveDevices.map((st) => (
                    <option key={st.deviceId} value={st.deviceId}>
                      [导入] {shortDeviceName(st.deviceName || st.deviceId)}
                      {st.sensorId ? ` (#${st.sensorId})` : ''}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>

            {querying && (
              <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>查询中...</span>
            )}
          </div>

          <div className="toolbar-row" style={{ gap: 6, flexShrink: 0 }}>
            <button
              type="button"
              className="archive-pill-btn"
              onClick={openArchiveOverview}
              title="点击查看各考勤机在本地累计库中的条数与日期覆盖范围"
            >
              <Database size={12} />
              <span>累计库 {logsData.archiveTotal || 0}</span>
              <Info size={11} />
            </button>

            <button
              type="button"
              className="btn btn-sm"
              disabled={busy}
              title="导入历史或其它校区的 ZKTime .ABT / .TXT 考勤文件并去重合并到本地库"
              onClick={handleImportABT}
            >
              <Upload size={13} /> 导入 .ABT
            </button>
          </div>
        </div>

        {/* Row 2: 搜索与二次筛选工具栏 */}
        <div className="logs-control-row">
          <div className="toolbar-row" style={{ flex: 1 }}>
            <div className="search-box">
              <Search size={14} />
              <input
                data-view-search="true"
                className="input"
                placeholder="搜索工号 / 姓名 / 日期..."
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

            {deptOptions.length > 0 && (
              <select
                className="select"
                aria-label="按部门筛选"
                value={filterDept}
                onChange={(e) => setFilterDept(e.target.value)}
              >
                <option value="">全部部门</option>
                {deptOptions.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            )}

            {abnormalCount > 0 && (
              <button
                type="button"
                className={`abnormal-alert-pill ${viewMode === 'summary' && onlyAbnormal ? 'active' : ''}`}
                aria-pressed={viewMode === 'summary' && onlyAbnormal}
                title={
                  viewMode === 'summary' && onlyAbnormal
                    ? '点击查看全部打卡汇总'
                    : '点击一键切换「仅看单次打卡异常」'
                }
                onClick={() => {
                  if (viewMode !== 'summary') {
                    changeViewMode('summary');
                    setOnlyAbnormal(true);
                  } else {
                    setOnlyAbnormal((v) => !v);
                  }
                }}
              >
                <AlertTriangle size={12} />
                <span>{abnormalCount} 条单次打卡异常</span>
              </button>
            )}

            {viewMode === 'raw' && (
              <select
                className="select"
                aria-label="按验证方式筛选"
                value={filterVerify}
                onChange={(e) => setFilterVerify(e.target.value)}
              >
                <option value="">全部验证方式</option>
                <option value="人脸">人脸</option>
                <option value="指纹">指纹</option>
                <option value="刷卡">刷卡</option>
                <option value="密码">密码</option>
              </select>
            )}

            {isNarrowed && (
              <span
                className="badge badge-info"
                title="导出按钮将精确导出当前搜索/筛选后的查询结果"
              >
                <Filter size={10} /> 已筛选
              </span>
            )}

            {hasSecondaryFilter && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={clearSecondaryFilters}
                title="清空搜索与筛选条件"
              >
                <RotateCcw size={12} /> 重置
              </button>
            )}

            <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--text-muted)' }}>
              {viewMode === 'summary' ? (
                <>
                  显示 <strong style={{ color: 'var(--text-primary)' }}>{filteredSummary.length}</strong> 条日汇总
                  <span>（{queriedRecords.length} 条流水）</span>
                </>
              ) : (
                <>
                  显示 <strong style={{ color: 'var(--text-primary)' }}>{filteredRaw.length}</strong> / {logsData.total || 0} 条流水
                </>
              )}
              {logsData.pulledAt && (
                <span style={{ marginLeft: 8 }} title={`本地累计库最近更新时间：${logsData.pulledAt}`}>
                  · 更新于 {logsData.pulledAt.slice(5, 16)}
                </span>
              )}
            </span>
          </div>
        </div>

        {/* Footer: 仅在日期非法、拉取异常或当前区间为空时显示 */}
        {showControlFooter && (
          <div className="logs-control-footer">
            <div className="toolbar-row" style={{ gap: 6, minWidth: 0 }}>
              {invalidDateRange && (
                <span className="badge badge-danger">开始日期不能晚于结束日期</span>
              )}
              {errorSummaries.map((s) => (
                <span key={s.deviceId} className="badge badge-danger" title={s.error}>
                  {shortDeviceName(s.deviceName)}: 失败 ({s.error})
                </span>
              ))}
              {!invalidDateRange && errorSummaries.length === 0 && (
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  当前查询区间暂无本地记录，可点击右上角「拉取考勤」从已连接设备增量拉取并合并入库
                </span>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 数据表格区域（独立 Memo 虚拟表格，滚动帧不影响外层树） */}
      <div className="table-card">
        <LogsVirtualTable
          viewMode={viewMode}
          filteredSummary={filteredSummary}
          filteredRaw={filteredRaw}
          showDeptColumn={showDeptColumn}
          hasSecondaryFilter={hasSecondaryFilter}
          resetKey={tableResetKey}
          onSelectSummaryRow={setDetailRow}
        />
      </div>

      {/* 从考勤机增量拉取确认弹窗（默认预选已连接的考勤机） */}
      <ModalDialog
        open={Boolean(pullModal)}
        title="从考勤机增量拉取考勤"
        subtitle="只读拉取并自动去重合并到本地累计库，不清空考勤机数据"
        onClose={() => setPullModal(null)}
        preventClose={busy}
        width={540}
        footer={
          <>
            <button type="button" className="btn" disabled={busy} onClick={() => setPullModal(null)}>
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={
                busy ||
                !pullModal ||
                pullModal.deviceIds.filter((id) => connectedSet.has(id)).length === 0 ||
                pullModalInvalidDate
              }
              onClick={() => void handleConfirmPull()}
            >
              <RefreshCw size={13} />
              开始拉取并合并入库 ({pullModal ? pullModal.deviceIds.filter((id) => connectedSet.has(id)).length : 0} 台)
            </button>
          </>
        }
      >
        {pullModal && (
          <>
            <DeviceSelectorList
              label="选择拉取的考勤机"
              devices={enabledDevices}
              statuses={statuses}
              selectedIds={pullModal.deviceIds}
              onChange={(ids) => setPullModal({ ...pullModal, deviceIds: ids })}
              reusableIds={reusableLogsPullIds}
              reusableTitle={`一键勾选上次拉取考勤使用的 ${reusableLogsPullIds.length} 台已连接考勤机`}
              disabled={busy}
            />

            <div className="field">
              <label>拉取日期范围</label>
              <div className="toolbar-row" style={{ gap: 8 }}>
                <div className="date-range-group">
                  <Calendar size={14} />
                  <input
                    type="date"
                    className="mono"
                    aria-label="拉取开始日期"
                    value={pullModal.startDate}
                    onChange={(e) => setPullModal({ ...pullModal, startDate: e.target.value })}
                  />
                  <span style={{ fontSize: 12 }}>至</span>
                  <input
                    type="date"
                    className="mono"
                    aria-label="拉取结束日期"
                    value={pullModal.endDate}
                    onChange={(e) => setPullModal({ ...pullModal, endDate: e.target.value })}
                  />
                </div>

                <div className="segmented" role="group" aria-label="拉取快捷日期">
                  {(
                    [
                      ['today', '今天'],
                      ['7d', '近 7 天'],
                      ['month', '本月'],
                      ['prevMonth', '上月'],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      className={pullModalPreset === key ? 'active' : ''}
                      onClick={() => {
                        const [s, e] = getPresetRange(key);
                        setPullModal({ ...pullModal, startDate: s, endDate: e });
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              {pullModalInvalidDate && (
                <span style={{ fontSize: 12, color: 'var(--danger)' }}>开始日期不能晚于结束日期</span>
              )}
            </div>
          </>
        )}
      </ModalDialog>

      {/* 本地累计考勤库概览弹窗 */}
      <ModalDialog
        open={archiveModalOpen}
        title="本地累计考勤库概览"
        subtitle="仅统计电脑本地归档记录，点击「仅查此机」可快速筛选"
        onClose={() => setArchiveModalOpen(false)}
        lightDismiss
        width={680}
        footer={
          <>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              style={{ marginRight: 'auto', color: 'var(--danger)' }}
              disabled={!archiveOverview || archiveOverview.totalRecords === 0}
              onClick={openPruneModal}
              title="按截止日期清理电脑本地的历史打卡数据（绝不动考勤机数据）"
            >
              <Trash2 size={12} /> 清理本地历史数据…
            </button>
            <button type="button" className="btn btn-sm" onClick={() => void loadArchiveOverview()}>
              <RefreshCw size={12} className={loadingOverview ? 'spin' : ''} /> 刷新统计
            </button>
            <button type="button" className="btn btn-sm btn-primary" onClick={() => setArchiveModalOpen(false)}>
              关闭
            </button>
          </>
        }
      >
        {loadingOverview && !archiveOverview ? (
          <div style={{ padding: 20, textAlign: 'center', color: 'var(--text-muted)', fontSize: 12.5 }}>
            正在统计本地累计考勤库...
          </div>
        ) : archiveOverview ? (
          <>
            <div className="overview-stats-strip">
              <div className="overview-stat-card">
                <span className="overview-stat-label">累计归档总数</span>
                <span className="overview-stat-value mono">{archiveOverview.totalRecords} 条</span>
              </div>
              <div className="overview-stat-card">
                <span className="overview-stat-label">本地日期覆盖</span>
                <span className="overview-stat-value mono">
                  {archiveOverview.earliestDate && archiveOverview.latestDate
                    ? `${archiveOverview.earliestDate} ~ ${archiveOverview.latestDate}`
                    : '暂无数据'}
                </span>
              </div>
              <div className="overview-stat-card">
                <span className="overview-stat-label">最近入库时间</span>
                <span className="overview-stat-value mono">{archiveOverview.updatedAt || '-'}</span>
              </div>
            </div>

            <div className="table-card" style={{ maxHeight: 320 }}>
              <div tabIndex={0} role="region" aria-label="各设备本地累计统计" className="table-wrapper">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>设备 / 来源</th>
                      <th className="cell-nowrap" style={{ width: 66 }}>机号</th>
                      <th className="cell-nowrap" style={{ width: 92 }}>累计条数</th>
                      <th className="cell-nowrap">日期覆盖范围</th>
                      <th className="cell-nowrap" style={{ width: 88 }}>快捷操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(archiveOverview.devices || []).map((st) => (
                      <tr key={st.deviceId}>
                        <td className="cell-nowrap">
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                            <span style={{ fontWeight: 550 }}>{shortDeviceName(st.deviceName || st.deviceId)}</span>
                            {!st.configured && <span className="badge badge-neutral">外部导入</span>}
                          </div>
                        </td>
                        <td className="mono cell-nowrap">{st.sensorId ? `#${st.sensorId}` : '-'}</td>
                        <td className="mono cell-nowrap">
                          {st.count > 0 ? (
                            <span className="badge badge-ok">{st.count} 条</span>
                          ) : (
                            <span className="badge badge-neutral">0 条</span>
                          )}
                        </td>
                        <td className="mono cell-nowrap" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                          {st.earliestDate && st.latestDate
                            ? `${st.earliestDate} ~ ${st.latestDate}`
                            : '尚未拉取'}
                        </td>
                        <td className="cell-nowrap">
                          {st.count > 0 ? (
                            <button
                              type="button"
                              className="btn btn-sm btn-ghost"
                              onClick={() => {
                                setFilterDeviceId(st.deviceId);
                                if (st.earliestDate && st.latestDate) {
                                  if (endDate < st.earliestDate || startDate > st.latestDate) {
                                    setStartDate(st.earliestDate);
                                    setEndDate(st.latestDate);
                                  }
                                }
                                setArchiveModalOpen(false);
                              }}
                            >
                              仅查此机
                            </button>
                          ) : (
                            <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>-</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        ) : null}
      </ModalDialog>

      {/* 清理本地考勤累计库弹窗（仅清理电脑本地数据，不动考勤机） */}
      <ModalDialog
        open={Boolean(pruneModal)}
        tone="danger"
        preventClose={pruning}
        title="清理本地考勤累计库"
        subtitle={
          <>
            仅清理电脑本地数据，执行前自动备份到 <code className="inline-code">backups/</code>，绝不改动考勤机
          </>
        }
        onClose={() => setPruneModal(null)}
        width={540}
        footer={
          <>
            <button type="button" className="btn" autoFocus disabled={pruning} onClick={() => setPruneModal(null)}>
              取消
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={pruning || !prunePreview || prunePreview.matchCount === 0}
              onClick={() => void handleConfirmPrune()}
            >
              <Trash2 size={13} />
              {pruning
                ? '清理中…'
                : prunePreview && prunePreview.matchCount > 0
                  ? `确认清理本地 ${prunePreview.matchCount} 条`
                  : '无符合条件的记录'}
            </button>
          </>
        }
      >
        {pruneModal && (
          <>

            <div className="field">
              <label>清理此日期之前的数据（不含所选当天）</label>
              <div className="toolbar-row" style={{ gap: 8 }}>
                <input
                  type="date"
                  className="input mono"
                  aria-label="清理截止日期"
                  value={pruneModal.beforeDate}
                  onChange={(e) => setPruneModal({ ...pruneModal, beforeDate: e.target.value })}
                />
                <div className="segmented" role="group" aria-label="快捷保留期限">
                  {(
                    [
                      ['thisMonth', '仅保留本月'],
                      ['1m', '保留近1月'],
                      ['3m', '保留近3月'],
                      ['6m', '保留近6月'],
                    ] as const
                  ).map(([key, label]) => {
                    const target = getCutoffPresetDate(key);
                    return (
                      <button
                        key={key}
                        type="button"
                        className={pruneModal.beforeDate === target ? 'active' : ''}
                        onClick={() => setPruneModal({ ...pruneModal, beforeDate: target })}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>
              <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                将清理 <strong>{pruneModal.beforeDate || '-'}</strong> 00:00:00 之前的所有本地打卡，完整保留{' '}
                <strong>{pruneModal.beforeDate || '-'}</strong> 及之后的数据。
              </span>
            </div>

            <div className="field">
              <label>清理设备范围（可选）</label>
              <select
                className="select"
                aria-label="清理设备范围"
                value={pruneModal.deviceId}
                onChange={(e) => setPruneModal({ ...pruneModal, deviceId: e.target.value })}
              >
                <option value="">全部考勤机（含外部导入 .ABT）</option>
                {(archiveOverview?.devices || []).map((st) => (
                  <option key={st.deviceId} value={st.deviceId}>
                    仅清理「{shortDeviceName(st.deviceName || st.deviceId)}」（累计 {st.count} 条）
                  </option>
                ))}
              </select>
            </div>

            {prunePreview && (
              <div className="overview-stats-strip">
                <div className="overview-stat-card">
                  <span className="overview-stat-label">即将清理（本地）</span>
                  <span
                    className="overview-stat-value mono"
                    style={{ color: prunePreview.matchCount > 0 ? 'var(--danger)' : 'var(--text-muted)' }}
                  >
                    {prunePreview.matchCount} 条
                  </span>
                </div>
                <div className="overview-stat-card">
                  <span className="overview-stat-label">清理后本地保留</span>
                  <span className="overview-stat-value mono" style={{ color: 'var(--success)' }}>
                    {prunePreview.remainCount} 条
                  </span>
                </div>
                <div className="overview-stat-card">
                  <span className="overview-stat-label">涉及历史日期</span>
                  <span className="overview-stat-value mono" style={{ fontSize: 12 }}>
                    {prunePreview.earliestDate && prunePreview.latestDate
                      ? `${prunePreview.earliestDate} ~ ${prunePreview.latestDate}`
                      : '无命中记录'}
                  </span>
                </div>
              </div>
            )}
          </>
        )}
      </ModalDialog>

      {/* 单日打卡明细弹窗 */}
      <ModalDialog
        open={Boolean(detailRow)}
        title={
          detailRow
            ? `${detailRow.name || `工号 ${detailRow.pin}`} · 打卡明细`
            : '当日打卡明细'
        }
        subtitle={
          detailRow ? `${detailRow.date} · 共 ${detailRow.punchCount} 次打卡记录` : undefined
        }
        onClose={() => setDetailRow(null)}
        lightDismiss
        width={640}
        footer={
          <>
            {detailRow && detailRecords.length > 0 && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  void handleExport('xlsx', {
                    records: detailRecords,
                    dailySummary: [detailRow],
                    filePrefix: `考勤明细_${detailRow.date}_${detailRow.pin}_${detailRow.name || ''}`,
                    scopeNote: `${detailRow.date} · ${detailRow.name || detailRow.pin}`,
                  })
                }
              >
                <FileSpreadsheet size={13} /> 导出当日 Excel ({detailRecords.length} 条)
              </button>
            )}
            <button type="button" className="btn btn-sm btn-primary" onClick={() => setDetailRow(null)}>
              关闭
            </button>
          </>
        }
      >
        {detailRow && (
          <>
            <div className="overview-stats-strip">
              <div className="overview-stat-card">
                <span className="overview-stat-label">员工 / 工号</span>
                <span className="overview-stat-value">
                  {detailRow.name || '-'}{' '}
                  <span className="mono" style={{ color: 'var(--text-muted)', fontSize: 12 }}>
                    #{detailRow.pin}
                  </span>
                </span>
              </div>
              <div className="overview-stat-card">
                <span className="overview-stat-label">首末打卡 / 跨度</span>
                <span className="overview-stat-value mono">
                  {detailRow.firstTime} ~ {detailRow.lastTime || '缺失'} ({detailRow.workDuration})
                </span>
              </div>
              <div className="overview-stat-card">
                <span className="overview-stat-label">当日共打卡</span>
                <span className="overview-stat-value" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span className="mono">{detailRow.punchCount} 次</span>
                  {detailRow.abnormal ? (
                    <span className="badge badge-warn">{detailRow.abnormalNote}</span>
                  ) : (
                    <span className="badge badge-ok">正常</span>
                  )}
                </span>
              </div>
            </div>

            <div className="table-card" style={{ maxHeight: 340 }}>
              <div tabIndex={0} role="region" aria-label="当日打卡时间轴" className="table-wrapper">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th className="cell-nowrap" style={{ width: 52 }}>序号</th>
                      <th className="cell-nowrap" style={{ width: 165 }}>打卡时间</th>
                      <th>打卡设备</th>
                      <th className="cell-nowrap" style={{ width: 90 }}>验证方式</th>
                      <th className="cell-nowrap" style={{ width: 92 }}>考勤状态</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detailRecords.map((r, i) => (
                      <tr key={`${r.deviceId}-${r.timestamp}-${i}`}>
                        <td className="mono cell-nowrap" style={{ color: 'var(--text-muted)' }}>
                          {i + 1}
                        </td>
                        <td className="mono cell-nowrap" style={{ fontWeight: 550 }}>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                            <Clock size={12} style={{ color: 'var(--text-muted)' }} />
                            {r.timestamp}
                          </span>
                        </td>
                        <td className="cell-nowrap">{shortDeviceName(r.deviceName)}</td>
                        <td className="cell-nowrap">
                          <span
                            className={`badge ${
                              r.verifyMode === 15
                                ? 'badge-accent'
                                : r.verifyMode === 1
                                  ? 'badge-ok'
                                  : 'badge-neutral'
                            }`}
                          >
                            {r.verifyLabel}
                          </span>
                        </td>
                        <td className="cell-nowrap">{r.inOutLabel}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}
      </ModalDialog>
    </>
  );
});
