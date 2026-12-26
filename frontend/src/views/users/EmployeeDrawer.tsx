import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowRight,
  ArrowUpFromLine,
  Camera,
  Fingerprint,
  KeyRound,
  Layers,
  RefreshCw,
  Trash2,
  Upload,
  User,
  X,
} from 'lucide-react';
import {
  DeviceConfig,
  DeviceStatus,
  MergedUserRow,
} from '../../../bindings/zk_mac/internal/models';
import * as ZK from '../../../bindings/zk_mac/internal/service/zkservice';
import {
  ClearBioConfirmState,
  DrawerTabKey,
  EditFormState,
  PendingDrawerLeave,
  privilegeLabel,
  shortDeviceName,
} from './types';

export type { PendingDrawerLeave };

interface EmployeeDrawerProps {
  row: MergedUserRow | null;
  initialTab: DrawerTabKey;
  tabRequestSeq: number;
  pendingLeave: PendingDrawerLeave | null;
  enabledDevices: DeviceConfig[];
  statuses: Record<string, DeviceStatus | undefined>;
  connectedDeviceIds: string[];
  departments: string[];
  busy: boolean;
  onClose: () => void;
  onDirtyChange: (dirty: boolean) => void;
  onCancelPendingLeave: () => void;
  onDiscardPendingLeave: () => void;
  onCompletePendingLeaveAfterSave: () => void;
  onSaveLocal: (form: EditFormState, openPushAfter: boolean) => Promise<boolean>;
  onDeleteMaster: (pin: string) => void;
  onPushDevice: (pin: string, preselectDeviceIds?: string[]) => void;
  onPullDevice: (pin: string, preselectDeviceIds?: string[]) => void;
  onDeleteDevice: (pin: string, preselectDeviceIds?: string[]) => void;
  onRequestClearBio: (req: ClearBioConfirmState) => void;
  onJumpToDeviceTab: (deviceId: string) => void;
  onNotify: (type: 'info' | 'success' | 'error', text: string) => void;
}

function buildFormFromRow(row: MergedUserRow): EditFormState {
  return {
    pin: row.pin,
    name: row.primaryName || '',
    password: '',
    privilege: row.privilege,
    enabled: row.enabled ?? true,
    card: row.card || '',
    department: row.department || '',
    workStatus: row.workStatus || 'active',
    note: row.profileNote || '',
    preserveCardIfEmpty: true,
    preservePwdIfEmpty: true,
    faceDataUrl: '',
    faceSourceInfo: '',
    pickedLocalFile: '',
  };
}

export function EmployeeDrawer({
  row,
  initialTab,
  tabRequestSeq,
  pendingLeave,
  enabledDevices,
  statuses,
  connectedDeviceIds,
  departments,
  busy,
  onClose,
  onDirtyChange,
  onCancelPendingLeave,
  onDiscardPendingLeave,
  onCompletePendingLeaveAfterSave,
  onSaveLocal,
  onDeleteMaster,
  onPushDevice,
  onPullDevice,
  onDeleteDevice,
  onRequestClearBio,
  onJumpToDeviceTab,
  onNotify,
}: EmployeeDrawerProps) {
  const drawerRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const faceSeqRef = useRef(0);
  const lastPinRef = useRef<string | null>(null);
  const lastFaceKeyRef = useRef<string>('');
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const [activeTab, setActiveTab] = useState<DrawerTabKey>(initialTab);
  const [form, setForm] = useState<EditFormState | null>(null);
  const [isDirty, setIsDirty] = useState(false);
  const [faceLoading, setFaceLoading] = useState(false);

  useEffect(() => {
    onDirtyChange(isDirty);
  }, [isDirty, onDirtyChange]);

  // Control non-modal native <dialog> via show()/close() without blocking page interaction
  useEffect(() => {
    const dlg = drawerRef.current;
    if (!dlg) return;
    if (row && !dlg.open) {
      dlg.show();
    } else if (!row && dlg.open) {
      dlg.close();
    }
  }, [row]);

  // Sync requested initial tab when explicitly opened/switched from outside
  useEffect(() => {
    if (row) {
      setActiveTab(initialTab);
    }
  }, [tabRequestSeq, initialTab, row?.pin]);

  // Hydrate draft form when inspected employee changes or updates cleanly
  useEffect(() => {
    if (!row) {
      lastPinRef.current = null;
      lastFaceKeyRef.current = '';
      setForm(null);
      setIsDirty(false);
      setFaceLoading(false);
      onDirtyChange(false);
      return;
    }

    const pinChanged = lastPinRef.current !== row.pin;
    if (pinChanged) {
      lastPinRef.current = row.pin;
      setForm(buildFormFromRow(row));
      setIsDirty(false);
    } else if (!isDirty) {
      setForm((prev) =>
        prev
          ? {
              ...buildFormFromRow(row),
              faceDataUrl: prev.faceDataUrl,
              faceSourceInfo: prev.faceSourceInfo,
            }
          : buildFormFromRow(row)
      );
    }
  }, [row, isDirty, onDirtyChange]);

  // Lazily fetch local face preview only when cached locally, decoupled from isDirty
  useEffect(() => {
    if (!row) return;
    const faceKey = `${row.pin}:${row.hasLocalFace ? 1 : 0}:${row.localFaceDeviceId || ''}`;
    if (!row.hasLocalFace) {
      lastFaceKeyRef.current = faceKey;
      faceSeqRef.current += 1;
      setFaceLoading(false);
      setForm((cur) =>
        cur && cur.pin === row.pin && !cur.pickedLocalFile
          ? { ...cur, faceDataUrl: '', faceSourceInfo: '' }
          : cur
      );
      return;
    }

    if (lastFaceKeyRef.current === faceKey) return;
    lastFaceKeyRef.current = faceKey;
    const seq = ++faceSeqRef.current;
    setFaceLoading(true);
    ZK.GetLocalFaceDataURL(row.pin)
      .then((dataUrl) => {
        if (faceSeqRef.current !== seq) return;
        if (dataUrl) {
          const srcLabel =
            row.localFaceDeviceId === 'master'
              ? '本地主库人脸照'
              : row.localFaceDeviceId
                ? `本地缓存（来源：${row.localFaceDeviceId}）`
                : '本地人脸照';
          setForm((cur) =>
            cur && cur.pin === row.pin && !cur.pickedLocalFile
              ? { ...cur, faceDataUrl: dataUrl, faceSourceInfo: srcLabel }
              : cur
          );
        } else {
          setForm((cur) =>
            cur && cur.pin === row.pin && !cur.pickedLocalFile
              ? { ...cur, faceDataUrl: '', faceSourceInfo: '' }
              : cur
          );
        }
      })
      .catch(() => {
        // ignore missing/unreadable local cache
      })
      .finally(() => {
        if (faceSeqRef.current === seq) {
          setFaceLoading(false);
        }
      });
  }, [row?.pin, row?.hasLocalFace, row?.localFaceDeviceId]);

  // Dismiss via Escape or outside click (ignoring table row switching, open popovers, and modal dialogs)
  useEffect(() => {
    if (!row) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (document.querySelector('dialog:modal')) return;
      if (document.querySelector('[popover]:popover-open')) return;
      e.preventDefault();
      onCloseRef.current();
    };

    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (document.querySelector('dialog:modal')) return;
      if (drawerRef.current?.contains(target)) return;
      if (target.closest('[popover]:popover-open')) return;
      if (target.closest('.data-table tbody tr')) return;
      if (target.closest('[data-drawer-keep]')) return;
      onCloseRef.current();
    };

    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [row]);

  const handlePickFace = async () => {
    if (!form) return;
    try {
      const path = await ZK.PickLocalImage();
      if (!path) return;
      const preview = await ZK.PreviewLocalImage(path);
      setIsDirty(true);
      setForm((cur) =>
        cur
          ? {
              ...cur,
              pickedLocalFile: path,
              faceDataUrl: preview,
              faceSourceInfo: `待保存新照片：${path.split('/').pop()}`,
            }
          : cur
      );
    } catch (err: any) {
      onNotify('error', `选择照片失败：${err?.message || err}`);
    }
  };

  const patchForm = (patch: Partial<EditFormState>) => {
    setIsDirty(true);
    setForm((cur) => (cur ? { ...cur, ...patch } : cur));
  };

  const handleSave = async (openPushAfter: boolean) => {
    if (!form) return;
    const ok = await onSaveLocal(form, openPushAfter);
    if (ok) {
      setIsDirty(false);
      setForm((cur) => (cur ? { ...cur, pickedLocalFile: '', password: '' } : cur));
      onCancelPendingLeave();
    }
  };

  const handleSaveAndCompleteLeave = async () => {
    if (!form) return;
    const ok = await onSaveLocal(form, false);
    if (ok) {
      setIsDirty(false);
      setForm((cur) => (cur ? { ...cur, pickedLocalFile: '', password: '' } : cur));
      onCompletePendingLeaveAfterSave();
    }
  };

  const handleDiscardLeave = () => {
    setIsDirty(false);
    onDiscardPendingLeave();
  };

  const deviceSummary = useMemo(() => {
    if (!row) return { presentCount: 0, diffCount: 0 };
    let presentCount = 0;
    let diffCount = 0;
    for (const d of enabledDevices) {
      const cell = row.devices?.[d.id];
      if (cell?.present) presentCount++;
      const st = cell?.syncStatus;
      if (st === 'need_push' || st === 'need_pull' || st === 'both' || st === 'resigned_present') {
        diffCount++;
      }
    }
    return { presentCount, diffCount };
  }, [row, enabledDevices]);

  return (
    <dialog
      ref={drawerRef}
      className="employee-drawer"
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      {row && form && (
        <>
          {/* ==================== Drawer Header ==================== */}
          <div className="drawer-header">
            <button
              type="button"
              className="drawer-avatar-btn"
              onClick={handlePickFace}
              title="点击直接更换本地人脸照片"
              aria-label="更换本地人脸照片"
            >
              {faceLoading ? (
                <RefreshCw size={16} className="spin" />
              ) : form.faceDataUrl ? (
                <img src={form.faceDataUrl} alt={`${row.primaryName || row.pin} 人脸照片`} />
              ) : (
                <User size={22} style={{ color: 'var(--text-muted)' }} />
              )}
              <span className="drawer-avatar-overlay">
                <Camera size={12} /> 更换
              </span>
            </button>

            <div className="drawer-identity">
              <div className="drawer-name-row">
                <h2 id={titleId} className="drawer-title">
                  {row.primaryName || `工号 ${row.pin}`}
                </h2>
                <span className="mono drawer-pin">#{row.pin}</span>
                {!row.inMaster ? (
                  <span className="badge badge-warn">未入主库</span>
                ) : row.workStatus === 'resigned' ? (
                  <span className="badge badge-danger">已离职</span>
                ) : (
                  <span className="status-plain ok" style={{ fontSize: 11.5 }}>
                    <span className="status-plain-dot" /> 在职
                  </span>
                )}
              </div>

              <div className="drawer-meta-row">
                <span>{row.department || '未分部门'}</span>
                <span>·</span>
                <span>{privilegeLabel(row.privilege)}</span>
                <span>·</span>
                <span>指纹 {row.masterFpCount || 0} 枚</span>
              </div>

              {form.faceSourceInfo && (
                <div className="drawer-face-note" title={form.faceSourceInfo}>
                  {form.faceSourceInfo}
                </div>
              )}
            </div>

            <button
              type="button"
              className="btn btn-sm btn-ghost"
              aria-label="关闭员工详情抽屉"
              onClick={onClose}
              style={{ flexShrink: 0 }}
            >
              <X size={15} />
            </button>
          </div>

          {/* ==================== Drawer Section Tabs ==================== */}
          <div className="drawer-tabs" role="tablist" aria-label="员工详情分区">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'profile'}
              className={`drawer-tab-btn ${activeTab === 'profile' ? 'active' : ''}`}
              onClick={() => setActiveTab('profile')}
            >
              <User size={13} />
              基础档案编辑
              {isDirty && <span className="drawer-dirty-dot" title="有未保存的修改" />}
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'devices'}
              className={`drawer-tab-btn ${activeTab === 'devices' ? 'active' : ''}`}
              onClick={() => setActiveTab('devices')}
            >
              <Layers size={13} />
              考勤机分布 ({deviceSummary.presentCount}/{enabledDevices.length})
              {deviceSummary.diffCount > 0 && (
                <span className="topbar-tab-count warn">{deviceSummary.diffCount} 差异</span>
              )}
            </button>
          </div>

          {pendingLeave && (
            <div className="drawer-dirty-banner" role="alert">
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                <AlertTriangle size={14} />
                <span>
                  {pendingLeave.type === 'perspective'
                    ? '当前员工有未保存修改，切换视图前请确认：'
                    : pendingLeave.type === 'sync_device'
                      ? '当前员工有未保存修改，切换考勤机前请确认：'
                      : pendingLeave.type === 'app_tab'
                        ? '当前员工有未保存修改，切换页面前请确认：'
                        : '当前档案有未保存修改，切换或关闭将丢失草稿'}
                </span>
              </div>
              <div className="drawer-dirty-actions">
                <button type="button" className="btn btn-sm" onClick={onCancelPendingLeave}>
                  继续编辑
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ color: 'var(--danger)' }}
                  onClick={handleDiscardLeave}
                >
                  放弃修改
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={busy}
                  onClick={() => void handleSaveAndCompleteLeave()}
                >
                  保存并继续
                </button>
              </div>
            </div>
          )}

          {/* ==================== Section A: 基础档案编辑 ==================== */}
          {activeTab === 'profile' && (
            <>
              <div className="drawer-body scroll-area">
                <div className="drawer-hint">
                  {row.inMaster
                    ? '修改优先写入本地人员主库（fsync + `.bak` 滚动备份），不会自动改动考勤机；如需下发请点击底部「保存并上传…」。'
                    : '该工号目前仅在考勤机上、尚未入本地主库。直接保存将建档基础资料；如需同时保留机上指纹和人脸，建议切换至「考勤机分布」先拉取到本地。'}
                </div>

                <div className="form-grid" style={{ marginTop: 10 }}>
                  <div className="field">
                    <label>工号 (PIN)</label>
                    <input className="input mono" value={form.pin} disabled />
                  </div>

                  <div className="field">
                    <label>姓名</label>
                    <input
                      className="input"
                      value={form.name}
                      onChange={(e) => patchForm({ name: e.target.value })}
                      placeholder="支持中文"
                    />
                  </div>

                  <div className="field">
                    <label>部门</label>
                    <input
                      className="input"
                      list="drawer-dept-list"
                      value={form.department}
                      onChange={(e) => patchForm({ department: e.target.value })}
                      placeholder="例如：教研部 / 行政部"
                    />
                    <datalist id="drawer-dept-list">
                      {departments.map((d) => (
                        <option key={d} value={d} />
                      ))}
                    </datalist>
                  </div>

                  <div className="field">
                    <label>在职状态</label>
                    <select
                      className="select"
                      value={form.workStatus}
                      onChange={(e) => patchForm({ workStatus: e.target.value })}
                    >
                      <option value="active">在职</option>
                      <option value="resigned">离职（考勤机存在时标红待清理）</option>
                    </select>
                  </div>

                  <div className="field">
                    <label>设备权限</label>
                    <select
                      className="select"
                      value={form.privilege}
                      onChange={(e) => patchForm({ privilege: Number(e.target.value) })}
                    >
                      <option value={0}>普通员工 (0)</option>
                      <option value={2}>登记员 (2)</option>
                      <option value={14}>超级管理员 (14)</option>
                    </select>
                  </div>

                  <div className="field">
                    <label>账号启用</label>
                    <label className="check-item" style={{ height: 31 }}>
                      <input
                        type="checkbox"
                        checked={form.enabled}
                        onChange={(e) => patchForm({ enabled: e.target.checked })}
                      />
                      允许打卡验证
                    </label>
                  </div>

                  <div className="field">
                    <label>卡号</label>
                    <input
                      className="input mono"
                      value={form.card}
                      onChange={(e) => patchForm({ card: e.target.value })}
                      placeholder="留空不修改原卡号"
                    />
                    <label className="check-item" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                      <input
                        type="checkbox"
                        checked={form.preserveCardIfEmpty}
                        onChange={(e) => patchForm({ preserveCardIfEmpty: e.target.checked })}
                      />
                      留空时保留主库原卡号
                    </label>
                  </div>

                  <div className="field">
                    <label>考勤机密码{row.masterPasswordSet ? '（已设置）' : ''}</label>
                    <input
                      type="password"
                      className="input mono"
                      value={form.password}
                      onChange={(e) => patchForm({ password: e.target.value })}
                      placeholder="留空不修改原密码"
                    />
                    <label className="check-item" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                      <input
                        type="checkbox"
                        checked={form.preservePwdIfEmpty}
                        onChange={(e) => patchForm({ preservePwdIfEmpty: e.target.checked })}
                      />
                      留空时保留主库原密码
                    </label>
                  </div>

                  <div className="field full">
                    <label>备注</label>
                    <input
                      className="input"
                      value={form.note}
                      onChange={(e) => patchForm({ note: e.target.value })}
                      placeholder="可选备注信息"
                    />
                  </div>
                </div>

                <div className="drawer-bio-strip">
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                    <span style={{ fontSize: 12, fontWeight: 600 }}>本地生物资产</span>
                    <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                      {form.faceSourceInfo || '尚未保存人脸照'} · 指纹 {row.masterFpCount || 0} 枚
                    </span>
                  </div>
                  <button type="button" className="btn btn-sm" onClick={handlePickFace}>
                    <Upload size={12} /> 更换人脸照
                  </button>
                </div>
              </div>

              <div className="drawer-footer">
                {row.inMaster && (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    style={{ marginRight: 'auto', color: 'var(--danger)' }}
                    disabled={busy}
                    onClick={() => onDeleteMaster(row.pin)}
                  >
                    <Trash2 size={13} /> 从主库移除
                  </button>
                )}

                {connectedDeviceIds.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy}
                    onClick={() => void handleSave(true)}
                    title="先保存到本地主库，再手动选择目标考勤机上传"
                  >
                    <ArrowUpFromLine size={13} /> 保存并上传…
                  </button>
                )}

                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={busy}
                  onClick={() => void handleSave(false)}
                >
                  仅保存到本地
                </button>
              </div>
            </>
          )}

          {/* ==================== Section B: 考勤机分布与单机操作 ==================== */}
          {activeTab === 'devices' && (
            <>
              <div className="drawer-body scroll-area">
                <div className="drawer-devices-summary">
                  <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    已在 <strong>{deviceSummary.presentCount}</strong> / {enabledDevices.length} 台注册
                  </span>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    {row.inMaster && row.workStatus !== 'resigned' && connectedDeviceIds.length > 0 && (
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={busy}
                        onClick={() => onPushDevice(row.pin)}
                      >
                        <ArrowUpFromLine size={12} /> 上传到多机…
                      </button>
                    )}
                    {row.workStatus === 'resigned' && connectedDeviceIds.length > 0 && (
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        disabled={busy}
                        onClick={() => onDeleteDevice(row.pin)}
                      >
                        <Trash2 size={12} /> 清理残留…
                      </button>
                    )}
                  </div>
                </div>

                <div className="drawer-device-list">
                  {enabledDevices.map((d) => {
                    const cell = row.devices?.[d.id];
                    const st = cell?.syncStatus || 'no_snapshot';
                    const conn = !!statuses[d.id]?.connected;
                    return (
                      <div key={d.id} className="drawer-device-card">
                        <div className="drawer-device-card-top">
                          <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                            <span className={`dev-dot ${conn ? 'connected' : ''}`} />
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontWeight: 600, fontSize: 12.5 }}>{shortDeviceName(d.name)}</div>
                              <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                                {d.ip} · {conn ? '在线' : '离线'}
                              </div>
                            </div>
                          </div>

                          <div>
                            {st === 'synced' && (
                              <span className="status-plain ok">
                                <span className="status-plain-dot" /> 已注册 · 一致
                              </span>
                            )}
                            {st === 'not_assigned' && <span className="status-plain muted">未在此机</span>}
                            {st === 'no_snapshot' && <span className="status-plain muted">未扫描</span>}
                            {st === 'resigned_present' && <span className="badge badge-danger">✕ 离职残留</span>}
                            {(st === 'need_push' || st === 'need_pull' || st === 'both') && (
                              <span className={`badge ${st === 'need_push' ? 'badge-info' : 'badge-warn'}`}>
                                {st === 'need_push' ? '↑ 待更新' : st === 'need_pull' ? '↓ 待拉取' : '⇅ 双向更新'}
                              </span>
                            )}
                          </div>
                        </div>

                        {(cell?.present || (cell?.diffDetails || []).length > 0) && (
                          <div className="drawer-device-card-meta">
                            {cell?.present && (
                              <span>
                                机上：{cell.name || '（无姓名）'} · {cell.hasFace ? '有人脸' : '无人脸'} · 指纹 {cell.fpCount || 0} 枚
                              </span>
                            )}
                            {(cell?.diffDetails || []).length > 0 && (
                              <span style={{ color: 'var(--warn)' }}>
                                差异：{(cell?.diffDetails || []).join('、')}
                              </span>
                            )}
                          </div>
                        )}

                        <div className="drawer-device-card-actions">
                          {row.inMaster && row.workStatus !== 'resigned' && (
                            <button
                              type="button"
                              className="btn btn-sm"
                              disabled={busy || !conn}
                              title={conn ? `上传到 ${shortDeviceName(d.name)}` : '该设备未连接'}
                              onClick={() => onPushDevice(row.pin, [d.id])}
                            >
                              <ArrowUpFromLine size={12} /> 上传
                            </button>
                          )}
                          {cell?.present && (
                            <button
                              type="button"
                              className="btn btn-sm"
                              disabled={busy || !conn}
                              title={conn ? `从 ${shortDeviceName(d.name)} 拉取到本地主库` : '该设备未连接'}
                              onClick={() => onPullDevice(row.pin, [d.id])}
                            >
                              <ArrowDownToLine size={12} /> 拉取
                            </button>
                          )}
                          {cell?.present && (
                            <button
                              type="button"
                              className="btn btn-sm"
                              style={{ color: 'var(--danger)' }}
                              disabled={busy || !conn}
                              title={conn ? `从 ${shortDeviceName(d.name)} 移除` : '该设备未连接'}
                              onClick={() => onDeleteDevice(row.pin, [d.id])}
                            >
                              <Trash2 size={12} /> 移除
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            style={{ marginLeft: 'auto' }}
                            title={`在「考勤机比对」中查看 ${shortDeviceName(d.name)}`}
                            onClick={() => onJumpToDeviceTab(d.id)}
                          >
                            查看此机 <ArrowRight size={12} />
                          </button>
                        </div>

                        {cell?.present && conn && (
                          <div className="drawer-device-bio-clear">
                            <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>清空机上单项：</span>
                            <button
                              type="button"
                              className="btn btn-sm btn-ghost"
                              disabled={busy}
                              onClick={() =>
                                onRequestClearBio({ pin: row.pin, target: 'fingerprints', label: '指纹模板', device: d })
                              }
                            >
                              <Fingerprint size={11} /> 指纹
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm btn-ghost"
                              disabled={busy}
                              onClick={() =>
                                onRequestClearBio({ pin: row.pin, target: 'face', label: '人脸数据', device: d })
                              }
                            >
                              <Camera size={11} /> 人脸
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm btn-ghost"
                              disabled={busy}
                              onClick={() =>
                                onRequestClearBio({ pin: row.pin, target: 'password', label: '验证密码', device: d })
                              }
                            >
                              <KeyRound size={11} /> 密码
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          )}
        </>
      )}
    </dialog>
  );
}
