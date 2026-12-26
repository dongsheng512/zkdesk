import { memo, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Loader2 } from 'lucide-react';
import { ProgressEvent } from '../../bindings/zk_mac/internal/models';

interface ProgressModalProps {
  progress: ProgressEvent | null;
}

const TASK_TITLES: Record<string, string> = {
  connect: '正在连接考勤机',
  probe: '正在刷新设备状态',
  sync_time: '正在同步设备时间',
  users: '正在扫描设备人员名单',
  pull_master: '正在拉取人员到本地库',
  push_master: '正在上传人员到考勤机',
  upsert: '正在写入员工信息',
  delete: '正在从考勤机移除人员',
  clear_bio: '正在清理生物特征',
  sync: '正在跨设备同步人员',
  faces: '正在下载人脸照片',
  face_batch: '正在批量上传人脸',
  face_upload: '正在上传人脸照片',
  face_delete: '正在删除设备人脸',
  logs: '正在拉取考勤打卡数据',
};

const NON_BLOCKING_TASKS = new Set([
  'logs',
  'pull_logs',
  'users',
  'refresh_users',
  'faces',
  'download_faces',
  'pull_master',
  'probe',
  'connect',
]);

/**
 * Adaptive progress indicator:
 * - Read-only tasks use a collapsible non-blocking floating bar promoted to the Top Layer
 *   via popover="manual" so it never gets trapped beneath an open <dialog>'s backdrop.
 * - Write/delete hardware mutations keep the modal <dialog> (showModal) to prevent accidental edits.
 */
export const ProgressModal = memo(function ProgressModal({ progress }: ProgressModalProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const floatingRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const [collapsed, setCollapsed] = useState(false);

  const supportsPopover =
    typeof HTMLElement !== 'undefined' &&
    Object.prototype.hasOwnProperty.call(HTMLElement.prototype, 'popover');

  const isNonBlocking = Boolean(progress && NON_BLOCKING_TASKS.has(progress.task));
  const modalOpen = Boolean(progress && !isNonBlocking);

  useEffect(() => {
    if (!progress) {
      setCollapsed(false);
    }
  }, [progress === null]);

  useEffect(() => {
    setCollapsed(false);
  }, [progress?.task]);

  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (modalOpen && !dlg.open) {
      dlg.showModal();
    } else if (!modalOpen && dlg.open) {
      dlg.close();
    }
  }, [modalOpen]);

  useLayoutEffect(() => {
    const el = floatingRef.current as (HTMLDivElement & { showPopover?: () => void; hidePopover?: () => void }) | null;
    if (!el || !isNonBlocking || !progress) return;

    if (supportsPopover && typeof el.showPopover === 'function') {
      try {
        if (!el.matches(':popover-open')) {
          el.showPopover();
        }
      } catch {
        el.classList.add(':popover-open');
      }
    } else {
      el.classList.add(':popover-open');
    }

    return () => {
      if (supportsPopover && typeof el.hidePopover === 'function') {
        try {
          if (el.matches(':popover-open')) {
            el.hidePopover();
          }
        } catch {
          // ignore
        }
      }
      el.classList.remove(':popover-open');
    };
  }, [isNonBlocking, progress?.task, Boolean(progress), supportsPopover]);

  const title = progress ? TASK_TITLES[progress.task] || '正在与考勤机通讯' : '正在处理';
  const showBar = Boolean(progress && progress.total > 1);
  const pct =
    progress && progress.total > 1
      ? Math.min(100, Math.max(4, Math.round((progress.current / progress.total) * 100)))
      : 0;

  return (
    <>
      <dialog
        ref={ref}
        className="progress-hud-dialog"
        aria-labelledby={titleId}
        aria-busy={modalOpen ? 'true' : undefined}
        onCancel={(e) => e.preventDefault()}
      >
        <div className="progress-hud-spinner" aria-hidden="true">
          <span className="progress-hud-ring" />
        </div>
        <div id={titleId} className="progress-hud-title">
          {title}
        </div>
        <div className="progress-hud-msg">{progress?.message || '请稍候...'}</div>
        {showBar && progress && (
          <div className="progress-hud-bar-wrap">
            <div className="progress-hud-bar-track" aria-hidden="true">
              <div className="progress-hud-bar-fill" style={{ width: `${pct}%` }} />
            </div>
            <span className="progress-hud-step mono">
              {progress.current} / {progress.total}
            </span>
          </div>
        )}
      </dialog>

      {isNonBlocking && progress && (
        <div
          ref={floatingRef}
          {...(supportsPopover ? { popover: 'manual' } : {})}
          className={`progress-floating-bar ${collapsed ? 'collapsed' : ''}`}
          role="status"
          aria-live="polite"
        >
          <div className="progress-floating-head">
            <Loader2 size={14} className="spin" style={{ color: 'var(--accent)', flexShrink: 0 }} />
            <span className="progress-floating-title">{title}</span>
            {showBar && (
              <span className="progress-hud-step mono" style={{ marginLeft: 'auto' }}>
                {progress.current}/{progress.total}
              </span>
            )}
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              style={{
                width: 22,
                height: 22,
                padding: 0,
                marginLeft: showBar ? 2 : 'auto',
              }}
              aria-label={collapsed ? '展开进度详情' : '折叠进度提示'}
              title={collapsed ? '展开进度详情' : '折叠为紧凑胶囊'}
              onClick={() => setCollapsed((c) => !c)}
            >
              {collapsed ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            </button>
          </div>

          {!collapsed && (
            <>
              <div className="progress-floating-msg" title={progress.message}>
                {progress.message || '请稍候...'}
              </div>
              {showBar && (
                <div className="progress-hud-bar-track" aria-hidden="true">
                  <div className="progress-hud-bar-fill" style={{ width: `${pct}%` }} />
                </div>
              )}
            </>
          )}
        </div>
      )}
    </>
  );
});
