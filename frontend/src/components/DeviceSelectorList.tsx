import React, { useMemo } from 'react';
import { History } from 'lucide-react';
import { DeviceConfig, DeviceStatus } from '../../bindings/zk_mac/internal/models';
import { isSameIdSet, shortDeviceName } from '../utils/deviceSelection';

export interface DeviceSelectorListProps {
  label: string;
  devices: DeviceConfig[];
  statuses: Record<string, DeviceStatus | undefined>;
  selectedIds: string[];
  onChange: (nextIds: string[]) => void;
  reusableIds?: string[];
  reusableTitle?: string;
  selectAllLabel?: string;
  disabled?: boolean;
  renderBadge?: (device: DeviceConfig, connected: boolean) => React.ReactNode;
}

export function DeviceSelectorList({
  label,
  devices,
  statuses,
  selectedIds,
  onChange,
  reusableIds,
  reusableTitle,
  selectAllLabel = '全选已连接',
  disabled = false,
  renderBadge,
}: DeviceSelectorListProps) {
  const connectedIds = useMemo(
    () => devices.filter((d) => Boolean(statuses[d.id]?.connected)).map((d) => d.id),
    [devices, statuses]
  );

  const connectedSet = useMemo(() => new Set(connectedIds), [connectedIds]);

  const effectiveSelectedIds = useMemo(
    () => selectedIds.filter((id) => connectedSet.has(id)),
    [selectedIds, connectedSet]
  );

  const validReusableIds = useMemo(
    () => (reusableIds || []).filter((id) => connectedSet.has(id)),
    [reusableIds, connectedSet]
  );

  const effectiveSelectedCount = effectiveSelectedIds.length;

  const handleToggle = (deviceId: string, currentlyChecked: boolean) => {
    if (disabled || !connectedSet.has(deviceId)) return;
    if (currentlyChecked) {
      onChange(effectiveSelectedIds.filter((id) => id !== deviceId));
    } else {
      onChange([...effectiveSelectedIds, deviceId]);
    }
  };

  return (
    <div className="field">
      <div className="device-selector-head">
        <label>
          {label}（已选 {effectiveSelectedCount} / {connectedIds.length} 台已连接）
        </label>
        {connectedIds.length > 0 && (
          <div className="device-selector-actions">
            {validReusableIds.length > 0 && (
              <button
                type="button"
                className="btn btn-sm"
                disabled={disabled || isSameIdSet(effectiveSelectedIds, validReusableIds)}
                title={reusableTitle || `一键勾选上次使用的 ${validReusableIds.length} 台已连接考勤机`}
                onClick={() => onChange([...validReusableIds])}
              >
                <History size={11} /> 复用上次所选 ({validReusableIds.length} 台)
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm"
              disabled={disabled || effectiveSelectedCount === connectedIds.length}
              onClick={() => onChange([...connectedIds])}
            >
              {selectAllLabel}
            </button>
            {effectiveSelectedCount > 0 && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                disabled={disabled}
                onClick={() => onChange([])}
              >
                清空
              </button>
            )}
          </div>
        )}
      </div>

      {connectedIds.length === 0 && (
        <div className="device-selector-empty-hint">
          当前没有已连接的考勤机，请先在右上角设备面板连接
        </div>
      )}

      <div className="modal-device-list">
        {devices.map((d) => {
          const isConn = connectedSet.has(d.id);
          const checked = isConn && selectedIds.includes(d.id);
          const rowDisabled = disabled || !isConn;
          return (
            <label
              key={d.id}
              className={`modal-device-row ${rowDisabled ? 'disabled' : ''}`}
            >
              <input
                type="checkbox"
                disabled={rowDisabled}
                checked={checked}
                onChange={() => handleToggle(d.id, checked)}
              />
              <span className={`dev-dot ${isConn ? 'connected' : ''}`} />
              <span className="device-row-name">{shortDeviceName(d.name)}</span>
              <span className="mono device-row-ip">{d.ip}</span>
              <span style={{ marginLeft: 'auto' }}>
                {renderBadge ? (
                  renderBadge(d, isConn)
                ) : isConn ? (
                  <span className="badge badge-ok">已连接</span>
                ) : (
                  <span className="badge badge-neutral">未连接</span>
                )}
              </span>
            </label>
          );
        })}
      </div>
    </div>
  );
}
