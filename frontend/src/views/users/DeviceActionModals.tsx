import { useMemo } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  History,
} from 'lucide-react';
import {
  DeviceConfig,
  DeviceStatus,
  UserMatrixResponse,
} from '../../../bindings/zk_mac/internal/models';
import { ModalDialog } from '../../components/ModalDialog';
import {
  ClearBioConfirmState,
  DeviceStatSummary,
  isSameIdSet,
  loadLastDevices,
  MultiDeleteModalState,
  MultiPullModalState,
  MultiPushModalState,
  shortDeviceName,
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
  onConfirmPush: () => void;

  pullModal: MultiPullModalState | null;
  setPullModal: React.Dispatch<React.SetStateAction<MultiPullModalState | null>>;
  onConfirmPull: () => void;

  deleteDevModal: MultiDeleteModalState | null;
  setDeleteDevModal: React.Dispatch<React.SetStateAction<MultiDeleteModalState | null>>;
  onConfirmDeleteDev: () => void;

  deleteMasterPin: string | null;
  setDeleteMasterPin: (pin: string | null) => void;
  onConfirmDeleteMaster: () => void;

  clearBioConfirm: ClearBioConfirmState | null;
  setClearBioConfirm: (req: ClearBioConfirmState | null) => void;
  onConfirmClearBio: () => void;
}

export function DeviceActionModals({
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
  const reusablePushIds = useMemo(
    () => loadLastDevices('push').filter((id) => connectedDeviceIds.includes(id)),
    [connectedDeviceIds, memoryVersion, pushModal !== null]
  );
  const reusablePullIds = useMemo(
    () => loadLastDevices('pull').filter((id) => connectedDeviceIds.includes(id)),
    [connectedDeviceIds, memoryVersion, pullModal !== null]
  );
  const reusableDeleteIds = useMemo(
    () => loadLastDevices('delete').filter((id) => connectedDeviceIds.includes(id)),
    [connectedDeviceIds, memoryVersion, deleteDevModal !== null]
  );

  const pushCountPreview = pushModal
    ? pushModal.allowScopeToggle
      ? pushModal.pushScope === 'pending'
        ? pushModal.pendingPins.length
        : pushModal.allActivePins.length
      : pushModal.pins.length
    : 0;

  return (
    <>
      {/* ==================== Multi-Device Push Modal ==================== */}
      <ModalDialog
        open={!!pushModal}
        onClose={() => setPushModal(null)}
        title={pushModal ? `本地主库上传到考勤机（${pushCountPreview} 人）` : ''}
        width={560}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setPushModal(null)}>
              关闭
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !pushModal || pushModal.targetDeviceIds.length === 0}
              onClick={onConfirmPush}
            >
              <ArrowUpFromLine size={14} /> 确认上传到 {pushModal?.targetDeviceIds.length || 0} 台设备
            </button>
          </>
        }
      >
        {pushModal && (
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
                ），写入前自动备份并记入审计日志。
              </div>
            )}

            <div className="field">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <label>
                  手动选择目标考勤机（已选 {pushModal.targetDeviceIds.length} / {connectedDeviceIds.length} 台已连接）
                </label>
                {connectedDeviceIds.length > 0 && (
                  <div style={{ display: 'inline-flex', gap: 4 }}>
                    {reusablePushIds.length > 0 && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{ height: 22, padding: '0 8px', fontSize: 11.5 }}
                        disabled={isSameIdSet(pushModal.targetDeviceIds, reusablePushIds)}
                        title={`一键勾选上次上传使用的 ${reusablePushIds.length} 台已连接考勤机`}
                        onClick={() => setPushModal({ ...pushModal, targetDeviceIds: [...reusablePushIds] })}
                      >
                        <History size={11} /> 复用上次所选 ({reusablePushIds.length} 台)
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-sm"
                      style={{ height: 22, padding: '0 8px', fontSize: 11.5 }}
                      disabled={pushModal.targetDeviceIds.length === connectedDeviceIds.length}
                      onClick={() => setPushModal({ ...pushModal, targetDeviceIds: [...connectedDeviceIds] })}
                    >
                      全选
                    </button>
                    {pushModal.targetDeviceIds.length > 0 && (
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        style={{ height: 22, padding: '0 8px', fontSize: 11.5 }}
                        onClick={() => setPushModal({ ...pushModal, targetDeviceIds: [] })}
                      >
                        清空
                      </button>
                    )}
                  </div>
                )}
              </div>
              <div className="modal-device-list">
                {enabledDevices.map((d) => {
                  const conn = !!statuses[d.id]?.connected;
                  const checked = pushModal.targetDeviceIds.includes(d.id);
                  const st = perDeviceStats[d.id];
                  return (
                    <label key={d.id} className={`modal-device-row ${!conn ? 'disabled' : ''}`}>
                      <input
                        type="checkbox"
                        disabled={!conn}
                        checked={checked}
                        onChange={() =>
                          setPushModal({
                            ...pushModal,
                            targetDeviceIds: checked
                              ? pushModal.targetDeviceIds.filter((id) => id !== d.id)
                              : [...pushModal.targetDeviceIds, d.id],
                          })
                        }
                      />
                      <span className={`dev-dot ${conn ? 'connected' : ''}`} />
                      <span style={{ fontWeight: 550 }}>{shortDeviceName(d.name)}</span>
                      <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        {d.ip}
                      </span>
                      <span style={{ marginLeft: 'auto' }}>
                        {!conn ? (
                          <span className="badge badge-neutral">未连接</span>
                        ) : st?.hasSnapshot ? (
                          <span className="badge badge-ok">已连接 · 机上 {st.present} 人</span>
                        ) : (
                          <span className="badge badge-ok">已连接</span>
                        )}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>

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

            {pushModal.result && (
              <div
                style={{
                  padding: 10,
                  borderRadius: 8,
                  background: 'var(--bg-subtle)',
                  fontSize: 12,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                }}
              >
                {(pushModal.result.results || []).map((r) => (
                  <div key={r.deviceId}>
                    <strong>{r.deviceName}</strong>：
                    {r.success ? (
                      <span style={{ color: 'var(--success)' }}>上传成功（{(r.items || []).length} 人）</span>
                    ) : (
                      <span style={{ color: 'var(--danger)' }}>部分/全部失败：{r.error || '请查看操作记录'}</span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </ModalDialog>

      {/* ==================== Multi-Device Pull Modal ==================== */}
      <ModalDialog
        open={!!pullModal}
        onClose={() => setPullModal(null)}
        title="从考勤机拉取人员到本地主库"
        width={560}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setPullModal(null)}>
              关闭
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !pullModal || pullModal.sourceDeviceIds.length === 0}
              onClick={onConfirmPull}
            >
              <ArrowDownToLine size={14} /> 从 {pullModal?.sourceDeviceIds.length || 0} 台设备拉取到本地
            </button>
          </>
        }
      >
        {pullModal && (
          <>
            <div
              style={{
                fontSize: 12.5,
                color: 'var(--text-secondary)',
                background: 'var(--success-soft)',
                padding: '8px 10px',
                borderRadius: 8,
              }}
            >
              <strong>只读操作</strong>：不会修改任何考勤机数据；拉取前自动备份当前本地主库，按工号合并到本地人员库。
            </div>

            <div className="field">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <label>
                  手动选择来源考勤机（已选 {pullModal.sourceDeviceIds.length} / {connectedDeviceIds.length} 台已连接）
                </label>
                {connectedDeviceIds.length > 0 && (
                  <div style={{ display: 'inline-flex', gap: 4 }}>
                    {reusablePullIds.length > 0 && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{ height: 22, padding: '0 8px', fontSize: 11.5 }}
                        disabled={isSameIdSet(pullModal.sourceDeviceIds, reusablePullIds)}
                        title={`一键勾选上次拉取使用的 ${reusablePullIds.length} 台已连接考勤机`}
                        onClick={() => setPullModal({ ...pullModal, sourceDeviceIds: [...reusablePullIds] })}
                      >
                        <History size={11} /> 复用上次所选 ({reusablePullIds.length} 台)
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-sm"
                      style={{ height: 22, padding: '0 8px', fontSize: 11.5 }}
                      disabled={pullModal.sourceDeviceIds.length === connectedDeviceIds.length}
                      onClick={() => setPullModal({ ...pullModal, sourceDeviceIds: [...connectedDeviceIds] })}
                    >
                      全选
                    </button>
                    {pullModal.sourceDeviceIds.length > 0 && (
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        style={{ height: 22, padding: '0 8px', fontSize: 11.5 }}
                        onClick={() => setPullModal({ ...pullModal, sourceDeviceIds: [] })}
                      >
                        清空
                      </button>
                    )}
                  </div>
                )}
              </div>
              <div className="modal-device-list">
                {enabledDevices.map((d) => {
                  const conn = !!statuses[d.id]?.connected;
                  const checked = pullModal.sourceDeviceIds.includes(d.id);
                  const st = perDeviceStats[d.id];
                  return (
                    <label key={d.id} className={`modal-device-row ${!conn ? 'disabled' : ''}`}>
                      <input
                        type="checkbox"
                        disabled={!conn}
                        checked={checked}
                        onChange={() =>
                          setPullModal({
                            ...pullModal,
                            sourceDeviceIds: checked
                              ? pullModal.sourceDeviceIds.filter((id) => id !== d.id)
                              : [...pullModal.sourceDeviceIds, d.id],
                          })
                        }
                      />
                      <span className={`dev-dot ${conn ? 'connected' : ''}`} />
                      <span style={{ fontWeight: 550 }}>{shortDeviceName(d.name)}</span>
                      <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        {d.ip}
                      </span>
                      <span style={{ marginLeft: 'auto' }}>
                        {!conn ? (
                          <span className="badge badge-neutral">未连接</span>
                        ) : st?.pull ? (
                          <span className="badge badge-warn">{st.pull} 人待拉取</span>
                        ) : st?.hasSnapshot ? (
                          <span className="badge badge-ok">已连接 · 机上 {st.present} 人</span>
                        ) : (
                          <span className="badge badge-ok">已连接</span>
                        )}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>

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

            {pullModal.result && (
              <div style={{ padding: 10, borderRadius: 8, background: 'var(--bg-subtle)', fontSize: 12 }}>
                <strong>拉取完成</strong>：处理 {pullModal.result.totalProcessed} 人（新增 {pullModal.result.created} · 更新{' '}
                {pullModal.result.updated} · 新指纹 {pullModal.result.fpsAbsorbed} 枚 · 人脸 {pullModal.result.facesAbsorbed} 张）
              </div>
            )}
          </>
        )}
      </ModalDialog>

      {/* ==================== Multi-Device Remove Confirm Modal ==================== */}
      <ModalDialog
        open={!!deleteDevModal}
        onClose={() => setDeleteDevModal(null)}
        title={deleteDevModal ? `从考勤机移除人员（${deleteDevModal.pins.length} 人）` : ''}
        width={520}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setDeleteDevModal(null)}>
              取消
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={busy || !deleteDevModal || deleteDevModal.targetDeviceIds.length === 0}
              onClick={onConfirmDeleteDev}
            >
              确认从 {deleteDevModal?.targetDeviceIds.length || 0} 台设备移除
            </button>
          </>
        }
      >
        {deleteDevModal && (
          <>
            <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
              <AlertTriangle size={20} style={{ color: 'var(--danger)', flexShrink: 0, marginTop: 2 }} />
              <div style={{ fontSize: 12.5 }}>
                即将从所选考勤机移除 <strong>{deleteDevModal.pins.length}</strong> 名员工（工号：
                <span className="mono">
                  {deleteDevModal.pins.slice(0, 8).join(', ')}
                  {deleteDevModal.pins.length > 8 ? '…' : ''}
                </span>
                ）。操作前自动备份快照，且<strong>不会删除本地主库与历史考勤</strong>。
              </div>
            </div>

            <div className="field">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <label>
                  手动选择要清理的考勤机（已选 {deleteDevModal.targetDeviceIds.length} / {connectedDeviceIds.length} 台已连接）
                </label>
                {connectedDeviceIds.length > 0 && (
                  <div style={{ display: 'inline-flex', gap: 4 }}>
                    {reusableDeleteIds.length > 0 && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{ height: 22, padding: '0 8px', fontSize: 11.5 }}
                        disabled={isSameIdSet(deleteDevModal.targetDeviceIds, reusableDeleteIds)}
                        title={`一键勾选上次移除使用的 ${reusableDeleteIds.length} 台已连接考勤机`}
                        onClick={() => setDeleteDevModal({ ...deleteDevModal, targetDeviceIds: [...reusableDeleteIds] })}
                      >
                        <History size={11} /> 复用上次所选 ({reusableDeleteIds.length} 台)
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-sm"
                      style={{ height: 22, padding: '0 8px', fontSize: 11.5 }}
                      disabled={deleteDevModal.targetDeviceIds.length === connectedDeviceIds.length}
                      onClick={() => setDeleteDevModal({ ...deleteDevModal, targetDeviceIds: [...connectedDeviceIds] })}
                    >
                      全选
                    </button>
                    {deleteDevModal.targetDeviceIds.length > 0 && (
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        style={{ height: 22, padding: '0 8px', fontSize: 11.5 }}
                        onClick={() => setDeleteDevModal({ ...deleteDevModal, targetDeviceIds: [] })}
                      >
                        清空
                      </button>
                    )}
                  </div>
                )}
              </div>
              <div className="modal-device-list">
                {enabledDevices.map((d) => {
                  const conn = !!statuses[d.id]?.connected;
                  const checked = deleteDevModal.targetDeviceIds.includes(d.id);
                  const pinSet = new Set(deleteDevModal.pins);
                  const presentCnt = (matrix.rows || []).filter((r) => pinSet.has(r.pin) && r.devices?.[d.id]?.present).length;
                  return (
                    <label key={d.id} className={`modal-device-row ${!conn ? 'disabled' : ''}`}>
                      <input
                        type="checkbox"
                        disabled={!conn}
                        checked={checked}
                        onChange={() =>
                          setDeleteDevModal({
                            ...deleteDevModal,
                            targetDeviceIds: checked
                              ? deleteDevModal.targetDeviceIds.filter((id) => id !== d.id)
                              : [...deleteDevModal.targetDeviceIds, d.id],
                          })
                        }
                      />
                      <span className={`dev-dot ${conn ? 'connected' : ''}`} />
                      <span style={{ fontWeight: 550 }}>{shortDeviceName(d.name)}</span>
                      <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        {d.ip}
                      </span>
                      <span style={{ marginLeft: 'auto' }}>
                        {!conn ? (
                          <span className="badge badge-neutral">未连接</span>
                        ) : presentCnt > 0 ? (
                          <span className="badge badge-danger">机上有 {presentCnt} 人</span>
                        ) : (
                          <span className="badge badge-neutral">机上无匹配</span>
                        )}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          </>
        )}
      </ModalDialog>

      {/* ==================== Delete From Local Master Confirm ==================== */}
      <ModalDialog
        open={!!deleteMasterPin}
        onClose={() => setDeleteMasterPin(null)}
        title="确认从本地主库移除"
        width={420}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setDeleteMasterPin(null)}>
              取消
            </button>
            <button type="button" className="btn btn-danger" disabled={busy} onClick={onConfirmDeleteMaster}>
              确认移除
            </button>
          </>
        }
      >
        <div style={{ fontSize: 12.5 }}>
          确定从本地人员主库移除工号 <strong className="mono">{deleteMasterPin}</strong> 吗？
          此操作<strong>不会改动任何考勤机</strong>，移除前自动备份到 `backups/`。
        </div>
      </ModalDialog>

      {/* ==================== Fine-Grained Single-Device Biometric Clear Confirm ==================== */}
      <ModalDialog
        open={!!clearBioConfirm}
        onClose={() => setClearBioConfirm(null)}
        title={`确认清空${clearBioConfirm?.label || ''}`}
        width={440}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setClearBioConfirm(null)}>
              取消
            </button>
            <button type="button" className="btn btn-danger" disabled={busy} onClick={onConfirmClearBio}>
              确认清空
            </button>
          </>
        }
      >
        {clearBioConfirm && (
          <div style={{ fontSize: 12.5 }}>
            即将清空工号 <strong className="mono">{clearBioConfirm.pin}</strong> 在{' '}
            <strong>{clearBioConfirm.device.name}</strong> 上的 <strong>{clearBioConfirm.label}</strong>
            （保留账号与本地主库备份）。
          </div>
        )}
      </ModalDialog>
    </>
  );
}
