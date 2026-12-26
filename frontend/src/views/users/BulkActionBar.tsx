import { memo } from 'react';
import { ArrowDownToLine, ArrowUpFromLine, Trash2, X } from 'lucide-react';

interface BulkActionBarProps {
  selectedCount: number;
  connectedCount: number;
  busy: boolean;
  drawerOpen?: boolean;
  onPush: () => void;
  onPull: () => void;
  onDelete: () => void;
  onClear: () => void;
}

export const BulkActionBar = memo(function BulkActionBar({
  selectedCount,
  connectedCount,
  busy,
  drawerOpen = false,
  onPush,
  onPull,
  onDelete,
  onClear,
}: BulkActionBarProps) {
  if (selectedCount <= 0) return null;

  const noDeviceTip = connectedCount === 0 ? '请先点击右上角设备胶囊连接考勤机' : undefined;

  return (
    <div
      className={`bulk-action-bar ${drawerOpen ? 'with-drawer' : ''}`}
      role="region"
      aria-label="批量操作栏"
      data-drawer-keep="true"
    >
      <span className="bulk-bar-count">
        已选 <strong>{selectedCount}</strong> 人
      </span>

      <span className="bulk-bar-divider" aria-hidden="true" />

      <button
        type="button"
        className="bulk-bar-btn primary"
        disabled={busy || connectedCount === 0}
        title={noDeviceTip || `将所选 ${selectedCount} 名员工上传到指定考勤机`}
        onClick={onPush}
      >
        <ArrowUpFromLine size={13} />
        上传到考勤机
      </button>

      <button
        type="button"
        className="bulk-bar-btn"
        disabled={busy || connectedCount === 0}
        title={noDeviceTip || `从指定考勤机拉取所选 ${selectedCount} 名员工到本地主库`}
        onClick={onPull}
      >
        <ArrowDownToLine size={13} />
        从考勤机拉取
      </button>

      <button
        type="button"
        className="bulk-bar-btn danger"
        disabled={busy || connectedCount === 0}
        title={noDeviceTip || `从指定考勤机移除所选 ${selectedCount} 名员工（保留本地主库）`}
        onClick={onDelete}
      >
        <Trash2 size={13} />
        从考勤机移除
      </button>

      <span className="bulk-bar-divider" aria-hidden="true" />

      <button
        type="button"
        className="bulk-bar-btn ghost"
        disabled={busy}
        title="清空已勾选员工"
        onClick={onClear}
      >
        <X size={13} />
        清空选择
      </button>
    </div>
  );
});
