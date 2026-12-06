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

  const canSave = !busy && form.pin.trim().length > 0;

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
    if (!canSave) return;
    const ok = await onSaveLocal(form, openPushAfter);
    if (ok) {
      onClose();
    }
  };

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      preventClose={busy}
      title="新增员工"
      subtitle="信息先保存到本地人员主库并自动备份，不会自动改动考勤机"
      width={600}
      footer={
        <>
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          {connectedCount > 0 && (
            <button
              type="button"
              className="btn"
              disabled={!canSave}
              onClick={() => void submit(true)}
              title="先保存到本地主库，再手动选择目标考勤机上传"
            >
              <ArrowUpFromLine size={13} /> 保存并上传到考勤机…
            </button>
          )}
          <button
            type="submit"
            form="new-user-form"
            className="btn btn-primary"
            disabled={!canSave}
          >
            仅保存到本地主库
          </button>
        </>
      }
    >
      <form
        id="new-user-form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit(false);
        }}
        style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
      >
        <div className="form-grid">
          <div className="field">
            <label htmlFor="new-user-pin">
              工号 (PIN) <span className="field-required">*</span>
            </label>
            <input
              id="new-user-pin"
              className="input mono"
              required
              autoFocus
              value={form.pin}
              onChange={(e) => setForm({ ...form, pin: e.target.value })}
              placeholder="例如：1008"
            />
          </div>
          <div className="field">
            <label htmlFor="new-user-name">姓名</label>
            <input
              id="new-user-name"
              className="input"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="支持中文"
            />
          </div>
          <div className="field">
            <label htmlFor="new-user-dept">部门</label>
            <input
              id="new-user-dept"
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
            <label htmlFor="new-user-status">在职状态</label>
            <select
              id="new-user-status"
              className="select"
              value={form.workStatus}
              onChange={(e) => setForm({ ...form, workStatus: e.target.value })}
            >
              <option value="active">在职</option>
              <option value="resigned">离职（考勤机存在时标红待清理）</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="new-user-priv">设备权限</label>
            <select
              id="new-user-priv"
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
            <label htmlFor="new-user-card">卡号</label>
            <input
              id="new-user-card"
              className="input mono"
              value={form.card}
              onChange={(e) => setForm({ ...form, card: e.target.value })}
              placeholder="可选，如无刷卡可留空"
            />
          </div>
          <div className="field">
            <label htmlFor="new-user-pwd">考勤机密码</label>
            <input
              id="new-user-pwd"
              type="password"
              className="input mono"
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
              placeholder="可选，留空不设置"
            />
          </div>
          <div className="field full">
            <label htmlFor="new-user-note">备注</label>
            <input
              id="new-user-note"
              className="input"
              value={form.note}
              onChange={(e) => setForm({ ...form, note: e.target.value })}
              placeholder="可选备注信息"
            />
          </div>
        </div>

        <div className="photo-picker-card">
          <div className="photo-picker-thumb">
            {form.faceDataUrl ? (
              <img src={form.faceDataUrl} alt="人脸预览" />
            ) : (
              <Camera size={18} style={{ color: 'var(--text-muted)' }} />
            )}
          </div>
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
            <div style={{ fontSize: 12.5, fontWeight: 600 }}>本地人脸照（可选）</div>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
              {form.faceSourceInfo || '尚未选择人脸照片'}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button type="button" className="btn btn-sm" onClick={handlePickFace}>
                <Upload size={12} /> 选择本地人脸照
              </button>
              {form.faceDataUrl && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() =>
                    setForm((cur) => ({
                      ...cur,
                      pickedLocalFile: '',
                      faceDataUrl: '',
                      faceSourceInfo: '',
                    }))
                  }
                >
                  清除
                </button>
              )}
            </div>
          </div>
        </div>
      </form>
    </ModalDialog>
  );
}
