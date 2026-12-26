import { memo, useMemo } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  CheckCircle2,
  RotateCcw,
  XCircle,
} from 'lucide-react';
import {
  DeviceConfig,
  DeviceStatus,
  UserMatrixResponse,
} from '../../../bindings/zk_mac/internal/models';
import { DeviceSelectorList } from '../../components/DeviceSelectorList';
import { ModalDialog } from '../../components/ModalDialog';
import { loadLastDevices, shortDeviceName } from '../../utils/deviceSelection';
import {
  ClearBioConfirmState,
  DeviceStatSummary,
  MultiDeleteModalState,
  MultiPullModalState,
  MultiPushModalState,
} from './types';

interface DeviceActionModalsProps {
  enabledDevices: DeviceConfig[];
  statuses: Record<string, DeviceStatus | undefined>;
  connectedDeviceIds: string[];
  perDeviceStats: Record<string, DeviceStatSummary>;
  matrix: UserMatrixResponse;
  busy: boolean;
  memoryVersion: number;

  pushModal: MultiPushModalState | null;
  setPushModal: React.Dispatch<React.SetStateAction<MultiPushModalState | null>>;
  onConfirmPush: (overrideDeviceIds?: string[]) => void;

  pullModal: MultiPullModalState | null;
  setPullModal: React.Dispatch<React.SetStateAction<MultiPullModalState | null>>;
  onConfirmPull: () => void;

  deleteDevModal: MultiDeleteModalState | null;
  setDeleteDevModal: React.Dispatch<React.SetStateAction<MultiDeleteModalState | null>>;
  onConfirmDeleteDev: (overrideDeviceIds?: string[]) => void;

  deleteMasterPin: string | null;
  setDeleteMasterPin: (pin: string | null) => void;
  onConfirmDeleteMaster: () => void;

  clearBioConfirm: ClearBioConfirmState | null;
  setClearBioConfirm: (req: ClearBioConfirmState | null) => void;
  onConfirmClearBio: () => void;
}

export const DeviceActionModals = memo(function DeviceActionModals({
  enabledDevices,
  statuses,
  connectedDeviceIds,
  perDeviceStats,
  matrix,
  busy,
  memoryVersion,
  pushModal,
  setPushModal,
  onConfirmPush,
  pullModal,
  setPullModal,
  onConfirmPull,
  deleteDevModal,
  setDeleteDevModal,
  onConfirmDeleteDev,
  deleteMasterPin,
  setDeleteMasterPin,
  onConfirmDeleteMaster,
  clearBioConfirm,
  setClearBioConfirm,
  onConfirmClearBio,
}: DeviceActionModalsProps) {
  const connectedSet = useMemo(() => new Set(connectedDeviceIds), [connectedDeviceIds]);

  const reusablePushIds = useMemo(
    () => loadLastDevices('push').filter((id) => connectedSet.has(id)),
    [connectedSet, memoryVersion, pushModal !== null]
  );
  const reusablePullIds = useMemo(
    () => loadLastDevices('pull').filter((id) => connectedSet.has(id)),
    [connectedSet, memoryVersion, pullModal !== null]
  );
  const reusableDeleteIds = useMemo(
    () => loadLastDevices('delete').filter((id) => connectedSet.has(id)),
    [connectedSet, memoryVersion, deleteDevModal !== null]
  );

  const pushCountPreview = pushModal
    ? pushModal.allowScopeToggle
      ? pushModal.pushScope === 'pending'
        ? pushModal.pendingPins.length
        : pushModal.allActivePins.length
      : pushModal.pins.length
    : 0;

  const pushResults = pushModal?.result?.results || [];
  const pushOkCount = pushResults.filter((r) => r.success).length;
  const pushFailedIds = pushResults
    .filter((r) => !r.success && connectedSet.has(r.deviceId))
    .map((r) => r.deviceId);

  const presentCountByDevice = useMemo(() => {
    const map: Record<string, number> = {};
    if (!deleteDevModal) return map;
    const pinSet = new Set(deleteDevModal.pins);
    for (const row of matrix.rows || []) {
      if (!pinSet.has(row.pin) || !row.devices) continue;
      for (const [devId, cell] of Object.entries(row.devices)) {
        if (cell?.present) {
          map[devId] = (map[devId] || 0) + 1;
        }
      }
    }
    return map;
  }, [deleteDevModal?.pins, matrix.rows]);

  const deleteResults = deleteDevModal?.result || [];
  const deleteOkCount = deleteResults.filter((r) => r.ok).length;
  const deleteFailedIds = deleteResults
    .filter((r) => !r.ok && connectedSet.has(r.deviceId))
    .map((r) => r.deviceId);

  return (
    <>
      {/* ==================== Multi-Device Push Modal ==================== */}
      <ModalDialog
        open={!!pushModal}
        onClose={() => setPushModal(null)}
        preventClose={busy}
        title={pushModal ? `本地主库上传到考勤机（${pushCountPreview} 人）` : ''}
        subtitle={
          pushModal
            ? pushModal.result
              ? '上传结果已同步更新到人员对比表'
              : '写入前自动备份并记录审计日志'
            : undefined
        }
        width={560}
        footer={
          pushModal?.result ? (
            <>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={busy}
                onClick={() => setPushModal({ ...pushModal, result: null })}
              >
                {pushFailedIds.length > 0 ? '返回修改' : '继续上传'}
              </button>
              {pushFailedIds.length > 0 ? (
                <>
                  <button type="button" className="btn" onClick={() => setPushModal(null)}>
                    关闭
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={busy}
                    onClick={() => onConfirmPush(pushFailedIds)}
                  >
                    <RotateCcw size={13} /> 重试失败设备 ({pushFailedIds.length} 台)
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary"
                  autoFocus
                  onClick={() => setPushModal(null)}
                >
                  完成
                </button>
              )}
            </>
          ) : (
            <>
              <button type="button" className="btn" disabled={busy} onClick={() => setPushModal(null)}>
                取消
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={
                  busy ||
                  !pushModal ||
                  pushModal.targetDeviceIds.filter((id) => connectedSet.has(id)).length === 0
                }
                onClick={() => onConfirmPush()}
              >
                <ArrowUpFromLine size={14} /> 确认上传到{' '}
                {pushModal ? pushModal.targetDeviceIds.filter((id) => connectedSet.has(id)).length : 0} 台设备
              </button>
            </>
          )
        }
      >
        {pushModal &&
          (pushModal.result ? (
            <>
              <div className={`notice-bar ${pushOkCount === pushResults.length ? 'success' : 'error'}`}>
                <span>
                  {pushOkCount === pushResults.length
                    ? `全部上传成功：已处理 ${pushModal.result.readBundles} 人，写入 ${pushOkCount} 台考勤机`
                    : `部分设备上传失败：成功 ${pushOkCount} / ${pushResults.length} 台`}
                </span>
              </div>
              <div className="modal-device-list" style={{ maxHeight: 280 }}>
                {pushResults.map((r) => (
                  <div
                    key={r.deviceId}
                    className="modal-device-row"
                    style={{ cursor: 'default', flexWrap: 'wrap' }}
                  >
                    {r.success ? (
                      <CheckCircle2 size={15} style={{ color: 'var(--success)', flexShrink: 0 }} />
                    ) : (
                      <XCircle size={15} style={{ color: 'var(--danger)', flexShrink: 0 }} />
                    )}
                    <span className="device-row-name">{shortDeviceName(r.deviceName)}</span>
                    <span style={{ marginLeft: 'auto' }}>
                      {r.success ? (
                        <span className="badge badge-ok">成功（{(r.items || []).length} 人）</span>
                      ) : (
                        <span className="badge badge-danger">失败</span>
                      )}
                    </span>
                    {!r.success && r.error && (
                      <div
                        style={{
                          width: '100%',
                          paddingLeft: 23,
                          fontSize: 11.5,
                          color: 'var(--danger)',
                        }}
                      >
                        {r.error}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </>
          ) : (
            <>
              {pushModal.allowScopeToggle ? (
                <div className="field">
                  <label>上传人员范围</label>
                  <div className="check-group">
                    <label className="check-item">
                      <input
                        type="radio"
                        checked={pushModal.pushScope === 'pending'}
                        onChange={() => setPushModal({ ...pushModal, pushScope: 'pending' })}
                      />
                      仅资料待更新的员工（{pushModal.pendingPins.length} 人）
                    </label>
                    <label className="check-item">
                      <input
                        type="radio"
                        checked={pushModal.pushScope === 'all_active'}
                        onChange={() => setPushModal({ ...pushModal, pushScope: 'all_active' })}
                      />
                      全部本地在职员工（{pushModal.allActivePins.length} 人）
                    </label>
                  </div>
                </div>
              ) : (
                <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  本次上传 <strong>{pushModal.pins.length}</strong> 名本地主库员工（工号：
                  <span className="mono">
                    {pushModal.pins.slice(0, 8).join(', ')}
                    {pushModal.pins.length > 8 ? '…' : ''}
                  </span>
                  ）
                </div>
              )}

              <DeviceSelectorList
                label="选择目标考勤机"
                devices={enabledDevices}
                statuses={statuses}
                selectedIds={pushModal.targetDeviceIds}
                onChange={(ids) => setPushModal({ ...pushModal, targetDeviceIds: ids })}
                reusableIds={reusablePushIds}
                reusableTitle={`一键勾选上次上传使用的 ${reusablePushIds.length} 台已连接考勤机`}
                selectAllLabel="全选"
                disabled={busy}
                renderBadge={(d, conn) => {
                  if (!conn) return <span className="badge badge-neutral">未连接</span>;
                  const st = perDeviceStats[d.id];
                  return st?.hasSnapshot ? (
                    <span className="badge badge-ok">已连接 · 机上 {st.present} 人</span>
                  ) : (
                    <span className="badge badge-ok">已连接</span>
                  );
                }}
              />

              <div className="field">
                <label>上传内容</label>
                <div className="check-group">
                  <label className="check-item">
                    <input
                      type="checkbox"
                      checked={pushModal.syncInfo}
                      onChange={(e) => setPushModal({ ...pushModal, syncInfo: e.target.checked })}
                    />
                    基础资料（姓名/权限/启用/卡号）
                  </label>
                  <label className="check-item">
                    <input
                      type="checkbox"
                      checked={pushModal.syncFP}
                      onChange={(e) => setPushModal({ ...pushModal, syncFP: e.target.checked })}
                    />
                    主库指纹模板
                  </label>
                  <label className="check-item">
                    <input
                      type="checkbox"
                      checked={pushModal.syncFace}
                      onChange={(e) => setPushModal({ ...pushModal, syncFace: e.target.checked })}
                    />
                    主库人脸照
                  </label>
                </div>
              </div>

              <div className="check-group" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                <label className="check-item">
                  <input
                    type="checkbox"
                    checked={pushModal.preserveCard}
                    onChange={(e) => setPushModal({ ...pushModal, preserveCard: e.target.checked })}
                  />
                  主库卡号为空时保留考勤机原卡号
                </label>
                <label className="check-item">
                  <input
                    type="checkbox"
                    checked={pushModal.preservePwd}
                    onChange={(e) => setPushModal({ ...pushModal, preservePwd: e.target.checked })}
                  />
                  主库密码为空时保留考勤机原密码
                </label>
              </div>
            </>
          ))}
      </ModalDialog>

      {/* ==================== Multi-Device Pull Modal ==================== */}
      <ModalDialog
        open={!!pullModal}
        onClose={() => setPullModal(null)}
        preventClose={busy}
        title="从考勤机拉取人员到本地主库"
        subtitle={
          pullModal
            ? pullModal.result
              ? '已自动合并写入本地人员主库'
              : '只读拉取并按工号合并到本地，绝不修改考勤机数据'
            : undefined
        }
        width={560}
        footer={
          pullModal?.result ? (
            <>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={busy}
                onClick={() => setPullModal({ ...pullModal, result: null })}
              >
                继续拉取
              </button>
              <button
                type="button"
                className="btn btn-primary"
                autoFocus
                onClick={() => setPullModal(null)}
              >
                完成
              </button>
            </>
          ) : (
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
                  pullModal.sourceDeviceIds.filter((id) => connectedSet.has(id)).length === 0
                }
                onClick={onConfirmPull}
              >
                <ArrowDownToLine size={14} /> 从{' '}
                {pullModal ? pullModal.sourceDeviceIds.filter((id) => connectedSet.has(id)).length : 0} 台设备拉取到本地
              </button>
            </>
          )
        }
      >
        {pullModal &&
          (pullModal.result ? (
            <>
              <div
                className={`notice-bar ${
                  (pullModal.result.errors || []).length === 0 ? 'success' : 'error'
                }`}
              >
                <span>
                  {(pullModal.result.errors || []).length === 0
                    ? `拉取合并完成，共处理 ${pullModal.result.totalProcessed} 名员工`
                    : `拉取完成，但有 ${(pullModal.result.errors || []).length} 条告警或错误`}
                </span>
              </div>
              <div className="overview-stats-strip">
                <div className="overview-stat-card">
                  <span className="overview-stat-label">新增 / 更新人员</span>
                  <span className="overview-stat-value mono">
                    +{pullModal.result.created} / {pullModal.result.updated} 人
                  </span>
                </div>
                <div className="overview-stat-card">
                  <span className="overview-stat-label">吸收指纹模板</span>
                  <span className="overview-stat-value mono">{pullModal.result.fpsAbsorbed} 枚</span>
                </div>
                <div className="overview-stat-card">
                  <span className="overview-stat-label">吸收人脸照</span>
                  <span className="overview-stat-value mono">{pullModal.result.facesAbsorbed} 张</span>
                </div>
              </div>
              {(pullModal.result.errors || []).length > 0 && (
                <div className="modal-device-list" style={{ maxHeight: 160 }}>
                  {(pullModal.result.errors || []).map((msg, idx) => (
                    <div
                      key={idx}
                      className="modal-device-row"
                      style={{ cursor: 'default', color: 'var(--danger)', fontSize: 12 }}
                    >
                      {msg}
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : (
            <>
              <DeviceSelectorList
                label="选择来源考勤机"
                devices={enabledDevices}
                statuses={statuses}
                selectedIds={pullModal.sourceDeviceIds}
                onChange={(ids) => setPullModal({ ...pullModal, sourceDeviceIds: ids })}
                reusableIds={reusablePullIds}
                reusableTitle={`一键勾选上次拉取使用的 ${reusablePullIds.length} 台已连接考勤机`}
                selectAllLabel="全选"
                disabled={busy}
                renderBadge={(d, conn) => {
                  if (!conn) return <span className="badge badge-neutral">未连接</span>;
                  const st = perDeviceStats[d.id];
                  if (st?.pull) return <span className="badge badge-warn">{st.pull} 人待拉取</span>;
                  return st?.hasSnapshot ? (
                    <span className="badge badge-ok">已连接 · 机上 {st.present} 人</span>
                  ) : (
                    <span className="badge badge-ok">已连接</span>
                  );
                }}
              />

              <div className="field">
                <label>拉取范围</label>
                <div className="check-group">
                  {pullModal.pins.length > 0 && (
                    <label className="check-item">
                      <input
                        type="radio"
                        checked={!pullModal.pullAll}
                        onChange={() => setPullModal({ ...pullModal, pullAll: false })}
                      />
                      仅拉取已选人员（{pullModal.pins.length} 人）
                    </label>
                  )}
                  <label className="check-item">
                    <input
                      type="radio"
                      checked={pullModal.pullAll}
                      onChange={() => setPullModal({ ...pullModal, pullAll: true })}
                    />
                    拉取所选考勤机上的全部员工
                  </label>
                </div>
              </div>

              <div className="field">
                <label>拉取内容</label>
                <div className="check-group">
                  <label className="check-item">
                    <input
                      type="checkbox"
                      checked={pullModal.includeInfo}
                      onChange={(e) => setPullModal({ ...pullModal, includeInfo: e.target.checked })}
                    />
                    基础资料
                  </label>
                  <label className="check-item">
                    <input
                      type="checkbox"
                      checked={pullModal.includeFP}
                      onChange={(e) => setPullModal({ ...pullModal, includeFP: e.target.checked })}
                    />
                    指纹模板 (按手指号合并)
                  </label>
                  <label className="check-item">
                    <input
                      type="checkbox"
                      checked={pullModal.includeFace}
                      onChange={(e) => setPullModal({ ...pullModal, includeFace: e.target.checked })}
                    />
                    人脸注册照
                  </label>
                </div>
              </div>

              <label className="check-item" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                <input
                  type="checkbox"
                  checked={pullModal.overwriteInfo}
                  onChange={(e) => setPullModal({ ...pullModal, overwriteInfo: e.target.checked })}
                />
                覆盖本地已有的姓名 / 权限 / 人脸（默认关闭：仅新增与补缺）
              </label>
            </>
          ))}
      </ModalDialog>

      {/* ==================== Multi-Device Remove Confirm Modal ==================== */}
      <ModalDialog
        open={!!deleteDevModal}
        onClose={() => setDeleteDevModal(null)}
        tone="danger"
        preventClose={busy}
        title={deleteDevModal ? `从考勤机移除人员（${deleteDevModal.pins.length} 人）` : ''}
        subtitle="操作前自动备份快照，不会删除本地主库与历史考勤"
        width={520}
        footer={
          deleteDevModal?.result ? (
            <>
              <button type="button" className="btn" onClick={() => setDeleteDevModal(null)}>
                关闭
              </button>
              {deleteFailedIds.length > 0 && (
                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={busy}
                  onClick={() => onConfirmDeleteDev(deleteFailedIds)}
                >
                  <RotateCcw size={13} /> 重试失败设备 ({deleteFailedIds.length} 台)
                </button>
              )}
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn"
                autoFocus
                disabled={busy}
                onClick={() => setDeleteDevModal(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="btn btn-danger"
                disabled={
                  busy ||
                  !deleteDevModal ||
                  deleteDevModal.targetDeviceIds.filter((id) => connectedSet.has(id)).length === 0
                }
                onClick={() => onConfirmDeleteDev()}
              >
                确认从{' '}
                {deleteDevModal
                  ? deleteDevModal.targetDeviceIds.filter((id) => connectedSet.has(id)).length
                  : 0}{' '}
                台设备移除
              </button>
            </>
          )
        }
      >
        {deleteDevModal &&
          (deleteDevModal.result ? (
            <>
              <div className="notice-bar error">
                <span>
                  部分设备移除失败：成功 {deleteOkCount} / {deleteResults.length} 台（本地主库已保留）
                </span>
              </div>
              <div className="modal-device-list" style={{ maxHeight: 260 }}>
                {deleteResults.map((r) => (
                  <div
                    key={r.deviceId}
                    className="modal-device-row"
                    style={{ cursor: 'default', flexWrap: 'wrap' }}
                  >
                    {r.ok ? (
                      <CheckCircle2 size={15} style={{ color: 'var(--success)', flexShrink: 0 }} />
                    ) : (
                      <XCircle size={15} style={{ color: 'var(--danger)', flexShrink: 0 }} />
                    )}
                    <span className="device-row-name">{shortDeviceName(r.deviceName)}</span>
                    <span style={{ marginLeft: 'auto' }}>
                      {r.ok ? (
                        <span className="badge badge-ok">已移除</span>
                      ) : (
                        <span className="badge badge-danger">失败</span>
                      )}
                    </span>
                    {!r.ok && r.error && (
                      <div
                        style={{
                          width: '100%',
                          paddingLeft: 23,
                          fontSize: 11.5,
                          color: 'var(--danger)',
                        }}
                      >
                        {r.error}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </>
          ) : (
            <>
              <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                <AlertTriangle size={18} style={{ color: 'var(--danger)', flexShrink: 0, marginTop: 2 }} />
                <div style={{ fontSize: 12.5 }}>
                  即将从所选考勤机移除 <strong>{deleteDevModal.pins.length}</strong> 名员工（工号：
                  <span className="mono">
                    {deleteDevModal.pins.slice(0, 8).join(', ')}
                    {deleteDevModal.pins.length > 8 ? '…' : ''}
                  </span>
                  ）。
                </div>
              </div>

              <DeviceSelectorList
                label="选择要清理的考勤机"
                devices={enabledDevices}
                statuses={statuses}
                selectedIds={deleteDevModal.targetDeviceIds}
                onChange={(ids) => setDeleteDevModal({ ...deleteDevModal, targetDeviceIds: ids })}
                reusableIds={reusableDeleteIds}
                reusableTitle={`一键勾选上次移除使用的 ${reusableDeleteIds.length} 台已连接考勤机`}
                selectAllLabel="全选"
                disabled={busy}
                renderBadge={(d, conn) => {
                  if (!conn) return <span className="badge badge-neutral">未连接</span>;
                  const presentCnt = presentCountByDevice[d.id] || 0;
                  return presentCnt > 0 ? (
                    <span className="badge badge-danger">机上有 {presentCnt} 人</span>
                  ) : (
                    <span className="badge badge-neutral">机上无匹配</span>
                  );
                }}
              />
            </>
          ))}
      </ModalDialog>

      {/* ==================== Delete From Local Master Confirm ==================== */}
      <ModalDialog
        open={!!deleteMasterPin}
        onClose={() => setDeleteMasterPin(null)}
        tone="danger"
        preventClose={busy}
        title="确认从本地主库移除"
        width={420}
        footer={
          <>
            <button
              type="button"
              className="btn"
              autoFocus
              disabled={busy}
              onClick={() => setDeleteMasterPin(null)}
            >
              取消
            </button>
            <button type="button" className="btn btn-danger" disabled={busy} onClick={onConfirmDeleteMaster}>
              确认移除
            </button>
          </>
        }
      >
        <div style={{ fontSize: 12.5, lineHeight: 1.55 }}>
          确定从本地人员主库移除工号 <strong className="mono">{deleteMasterPin}</strong> 吗？
          此操作<strong>不会改动任何考勤机</strong>，移除前自动备份到{' '}
          <code className="inline-code">backups/</code> 目录。
        </div>
      </ModalDialog>

      {/* ==================== Fine-Grained Single-Device Biometric Clear Confirm ==================== */}
      <ModalDialog
        open={!!clearBioConfirm}
        onClose={() => setClearBioConfirm(null)}
        tone="danger"
        preventClose={busy}
        title={`确认清空${clearBioConfirm?.label || ''}`}
        width={440}
        footer={
          <>
            <button
              type="button"
              className="btn"
              autoFocus
              disabled={busy}
              onClick={() => setClearBioConfirm(null)}
            >
              取消
            </button>
            <button type="button" className="btn btn-danger" disabled={busy} onClick={onConfirmClearBio}>
              确认清空
            </button>
          </>
        }
      >
        {clearBioConfirm && (
          <div style={{ fontSize: 12.5, lineHeight: 1.55 }}>
            即将清空工号 <strong className="mono">{clearBioConfirm.pin}</strong> 在{' '}
            <strong>{clearBioConfirm.device.name}</strong> 上的 <strong>{clearBioConfirm.label}</strong>
            （保留账号与本地主库备份）。
          </div>
        )}
      </ModalDialog>
    </>
  );
});
