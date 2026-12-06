import { useEffect, useState } from 'react';
import { ArrowUpFromLine, Camera, Upload } from 'lucide-react';
import * as ZK from '../../../bindings/zk_mac/internal/service/zkservice';
import { ModalDialog } from '../../components/ModalDialog';
import { EditFormState } from './types';

interface NewUserModalProps {
  open: boolean;
  departments: string[];
  connectedCount: number;
  busy: boolean;
  onClose: () => void;
  onSaveLocal: (form: EditFormState, openPushAfter: boolean) => Promise<boolean>;
  onNotify: (type: 'info' | 'success' | 'error', text: string) => void;
}

const createEmptyNewUserForm = (): EditFormState => ({
  pin: '',
  name: '',
  password: '',
  privilege: 0,
  enabled: true,
  card: '',
  department: '',
  workStatus: 'active',
  note: '',
  preserveCardIfEmpty: false,
  preservePwdIfEmpty: false,
  faceDataUrl: '',
  faceSourceInfo: '',
  pickedLocalFile: '',
});

export function NewUserModal({
  open,
  departments,
  connectedCount,
  busy,
  onClose,
  onSaveLocal,
  onNotify,
}: NewUserModalProps) {
  const [form, setForm] = useState<EditFormState>(createEmptyNewUserForm);

  useEffect(() => {
    if (open) {
      setForm(createEmptyNewUserForm());
    }
  }, [open]);

  const handlePickFace = async () => {
    try {
      const path = await ZK.PickLocalImage();
      if (!path) return;
      const preview = await ZK.PreviewLocalImage(path);
      setForm((cur) => ({
        ...cur,
        pickedLocalFile: path,
        faceDataUrl: preview,
        faceSourceInfo: `待保存到主库：${path.split('/').pop()}`,
      }));
    } catch (err: any) {
      onNotify('error', `选择照片失败：${err?.message || err}`);
    }
  };

  const submit = async (openPushAfter: boolean) => {
    const ok = await onSaveLocal(form, openPushAfter);
    if (ok) {
      onClose();
    }
  };

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title="新增员工（保存到本地主库）"
      width={600}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            取消
          </button>
          {connectedCount > 0 && (
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => void submit(true)}
              title="先保存到本地主库，再手动选择目标考勤机上传"
            >
              <ArrowUpFromLine size={13} /> 保存并上传到考勤机…
            </button>
          )}
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => void submit(false)}
          >
            仅保存到本地主库
          </button>
        </>
      }
    >
      <div
        style={{
          fontSize: 12,
          color: 'var(--text-secondary)',
          background: 'var(--bg-subtle)',
          padding: '8px 10px',
          borderRadius: 8,
        }}
      >
        所有修改优先写入本地人员主库（fsync + `.bak` 滚动备份），不会自动改动任何考勤机；如需下发请点击「保存并上传到考勤机…」。
      </div>

      <div className="form-grid">
        <div className="field">
          <label>工号 (PIN)</label>
          <input
            className="input mono"
            autoFocus
            value={form.pin}
            onChange={(e) => setForm({ ...form, pin: e.target.value })}
            placeholder="例如：1008"
          />
        </div>
        <div className="field">
          <label>姓名</label>
          <input
            className="input"
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            placeholder="支持中文"
          />
        </div>
        <div className="field">
          <label>部门</label>
          <input
            className="input"
            list="new-user-dept-list"
            value={form.department}
            onChange={(e) => setForm({ ...form, department: e.target.value })}
            placeholder="例如：教研部 / 行政部"
          />
          <datalist id="new-user-dept-list">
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
            onChange={(e) => setForm({ ...form, workStatus: e.target.value })}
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
            onChange={(e) => setForm({ ...form, privilege: Number(e.target.value) })}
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
              onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
            />
            允许在考勤机打卡验证
          </label>
        </div>
        <div className="field">
          <label>卡号</label>
          <input
            className="input mono"
            value={form.card}
            onChange={(e) => setForm({ ...form, card: e.target.value })}
            placeholder="可选，如无刷卡可留空"
          />
        </div>
        <div className="field">
          <label>考勤机密码</label>
          <input
            type="password"
            className="input mono"
            value={form.password}
            onChange={(e) => setForm({ ...form, password: e.target.value })}
            placeholder="可选，留空不设置"
          />
        </div>
        <div className="field full">
          <label>备注</label>
          <input
            className="input"
            value={form.note}
            onChange={(e) => setForm({ ...form, note: e.target.value })}
            placeholder="可选备注信息"
          />
        </div>
      </div>

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 14,
          padding: 10,
          borderRadius: 10,
          background: 'var(--bg-subtle)',
          border: '1px solid var(--border)',
        }}
      >
        <div
          style={{
            width: 60,
            height: 60,
            borderRadius: 8,
            overflow: 'hidden',
            background: 'var(--bg-card)',
            border: '1px solid var(--border)',
            display: 'grid',
            placeItems: 'center',
            flexShrink: 0,
          }}
        >
          {form.faceDataUrl ? (
            <img src={form.faceDataUrl} alt="人脸预览" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
          ) : (
            <Camera size={18} style={{ color: 'var(--text-muted)' }} />
          )}
        </div>
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 5 }}>
          <div style={{ fontSize: 12.5, fontWeight: 600 }}>本地人脸照（可选）</div>
          <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
            {form.faceSourceInfo || '尚未选择人脸照片'}
          </div>
          <div>
            <button type="button" className="btn btn-sm" onClick={handlePickFace}>
              <Upload size={12} /> 选择本地人脸照
            </button>
          </div>
        </div>
      </div>
    </ModalDialog>
  );
}
