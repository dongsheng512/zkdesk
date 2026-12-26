import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ArrowLeftRight,
  Camera,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  EyeOff,
  FolderUp,
  Loader2,
  Maximize2,
  Plug,
  RefreshCw,
  Save,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  BatchFaceCandidate,
  BatchFaceUploadResponse,
  DeviceConfig,
  DeviceStatus,
  FacePhotoItem,
} from '../../bindings/zk_mac/internal/models';
import * as ZK from '../../bindings/zk_mac/internal/service/zkservice';
import { DeviceSelectorList } from '../components/DeviceSelectorList';
import { ModalDialog } from '../components/ModalDialog';
import { loadLastDevices, saveLastDevices, shortDeviceName } from '../utils/deviceSelection';

function getFaceAvatarMonogram(name: string, pin: string): { text: string; tone: number } {
  const trimmed = (name || '').trim();
  let text = '';
  if (trimmed) {
    if (/[\u4e00-\u9fff]/.test(trimmed)) {
      text = trimmed.length >= 2 ? trimmed.slice(-2) : trimmed;
    } else {
      text = trimmed.slice(0, 2).toUpperCase();
    }
  } else {
    const cleanPin = (pin || '').trim();
    text = `#${cleanPin.length > 2 ? cleanPin.slice(-2) : cleanPin || '?'}`;
  }
  const seed = pin || trimmed;
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  const tone = Math.abs(hash) % 6;
  return { text, tone };
}

interface FacesViewProps {
  devices: DeviceConfig[];
  statuses: Record<string, DeviceStatus | undefined>;
  gallery: FacePhotoItem[];
  busy: boolean;
  topbarCenterEl: HTMLDivElement | null;
  topbarActionsEl: HTMLDivElement | null;
  onReloadGallery: () => Promise<void>;
  onAuditChanged: () => void;
  onOpenDevicePopover: () => void;
  onNotify: (type: 'info' | 'success' | 'error', text: string) => void;
  setBusy: (v: boolean) => void;
}

type FaceStatusFilter = 'all' | 'local_only' | 'unsynced';

export function FacesView({
  devices,
  statuses,
  gallery,
  busy,
  topbarCenterEl,
  topbarActionsEl,
  onReloadGallery,
  onAuditChanged,
  onOpenDevicePopover,
  onNotify,
  setBusy,
}: FacesViewProps) {
  const uploadMenuId = useId();
  const uploadMenuRef = useRef<HTMLDivElement | null>(null);
  const lightboxRef = useRef<HTMLDialogElement | null>(null);
  const lightboxPressedOutsideRef = useRef(false);
  const lightboxTitleId = useId();

  const enabledDevices = useMemo(() => devices.filter((d) => d.enabled), [devices]);
  const deviceNameById = useMemo(
    () => new Map(devices.map((d) => [d.id, shortDeviceName(d.name)])),
    [devices]
  );
  const connectedDeviceIds = useMemo(
    () => enabledDevices.filter((d) => statuses[d.id]?.connected).map((d) => d.id),
    [enabledDevices, statuses]
  );
  const connectedSet = useMemo(() => new Set(connectedDeviceIds), [connectedDeviceIds]);
  const [memoryVersion, setMemoryVersion] = useState(0);

  const ensureConnectedOrNotify = (ids: string[]): boolean => {
    const missing = ids
      .map((id) => enabledDevices.find((d) => d.id === id))
      .filter((d): d is DeviceConfig => !!d && !statuses[d.id]?.connected)
      .map((d) => shortDeviceName(d.name));
    if (missing.length > 0) {
      onNotify('error', `考勤机「${missing.join('、')}」尚未连接，请先点击右上角设备胶囊连接后再操作`);
      return false;
    }
    return true;
  };

  const userPickedDownloadDevRef = useRef(false);
  const [downloadDev, setDownloadDev] = useState<string>(
    () => connectedDeviceIds[0] || enabledDevices[0]?.id || ''
  );
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<FaceStatusFilter>('all');
  const [showAllFaces, setShowAllFaces] = useState(false);
  const [revealedPins, setRevealedPins] = useState<Record<string, boolean>>({});
  const [photoUrls, setPhotoUrls] = useState<Record<string, string>>({});
  const [loadingPins, setLoadingPins] = useState<Record<string, boolean>>({});
  const [failedPins, setFailedPins] = useState<Record<string, boolean>>({});
  const [selectedPins, setSelectedPins] = useState<string[]>([]);
  const selectedPinSet = useMemo(() => new Set(selectedPins), [selectedPins]);
  const [lightboxPin, setLightboxPin] = useState<string | null>(null);
  const [offlineHintDismissed, setOfflineHintDismissed] = useState(false);
  const inFlightPinsRef = useRef<Set<string>>(new Set());
  const photoUrlsRef = useRef<Record<string, string>>({});
  const failedPinsRef = useRef<Set<string>>(new Set());
  const cacheEpochRef = useRef(0);

  useEffect(() => {
    if (connectedDeviceIds.length > 0) {
      setOfflineHintDismissed(false);
    }
  }, [connectedDeviceIds.length]);

  const clearPhotoCache = useCallback(() => {
    cacheEpochRef.current += 1;
    inFlightPinsRef.current.clear();
    photoUrlsRef.current = {};
    failedPinsRef.current.clear();
    setPhotoUrls({});
    setFailedPins({});
    setLoadingPins({});
  }, []);

  const loadLocalPhoto = useCallback(async (pin: string, opts?: { force?: boolean }) => {
    if (!pin || inFlightPinsRef.current.has(pin)) return;
    if (!opts?.force && (photoUrlsRef.current[pin] || failedPinsRef.current.has(pin))) return;

    const epoch = cacheEpochRef.current;
    inFlightPinsRef.current.add(pin);
    if (opts?.force && failedPinsRef.current.has(pin)) {
      failedPinsRef.current.delete(pin);
      setFailedPins((prev) => {
        if (!prev[pin]) return prev;
        const next = { ...prev };
        delete next[pin];
        return next;
      });
    }
    setLoadingPins((prev) => (prev[pin] ? prev : { ...prev, [pin]: true }));

    let loadedUrl = '';
    try {
      loadedUrl = (await ZK.GetLocalFaceDataURL(pin)) || '';
    } catch {
      loadedUrl = '';
    } finally {
      if (cacheEpochRef.current === epoch) {
        inFlightPinsRef.current.delete(pin);
      }
    }

    if (cacheEpochRef.current !== epoch) return;

    if (loadedUrl) {
      photoUrlsRef.current[pin] = loadedUrl;
      failedPinsRef.current.delete(pin);
      setPhotoUrls((prev) => ({ ...prev, [pin]: loadedUrl }));
      setFailedPins((prev) => {
        if (!prev[pin]) return prev;
        const next = { ...prev };
        delete next[pin];
        return next;
      });
    } else {
      failedPinsRef.current.add(pin);
      setFailedPins((prev) => (prev[pin] ? prev : { ...prev, [pin]: true }));
    }

    setLoadingPins((prev) => {
      if (!prev[pin]) return prev;
      const next = { ...prev };
      delete next[pin];
      return next;
    });
  }, []);

  const loadLocalPhotosBatch = useCallback(async (pins: string[], isCancelled?: () => boolean) => {
    const BATCH_SIZE = 8;
    const unique = Array.from(new Set(pins)).filter(
      (pin) =>
        pin &&
        !inFlightPinsRef.current.has(pin) &&
        !photoUrlsRef.current[pin] &&
        !failedPinsRef.current.has(pin)
    );
    if (unique.length === 0) return;

    const epoch = cacheEpochRef.current;

    for (let i = 0; i < unique.length; i += BATCH_SIZE) {
      if (isCancelled?.() || cacheEpochRef.current !== epoch) break;
      const chunk = unique
        .slice(i, i + BATCH_SIZE)
        .filter(
          (pin) =>
            !inFlightPinsRef.current.has(pin) &&
            !photoUrlsRef.current[pin] &&
            !failedPinsRef.current.has(pin)
        );
      if (chunk.length === 0) continue;

      for (const pin of chunk) inFlightPinsRef.current.add(pin);
      setLoadingPins((prev) => {
        const next = { ...prev };
        for (const pin of chunk) next[pin] = true;
        return next;
      });

      const results = await Promise.allSettled(
        chunk.map(async (pin) => ({ pin, url: (await ZK.GetLocalFaceDataURL(pin)) || '' }))
      );

      if (cacheEpochRef.current !== epoch) break;

      const loadedEntries: Array<[string, string]> = [];
      const failedList: string[] = [];

      results.forEach((res, idx) => {
        const pin = chunk[idx];
        inFlightPinsRef.current.delete(pin);
        if (res.status === 'fulfilled' && res.value.url) {
          photoUrlsRef.current[pin] = res.value.url;
          failedPinsRef.current.delete(pin);
          loadedEntries.push([pin, res.value.url]);
        } else {
          failedPinsRef.current.add(pin);
          failedList.push(pin);
        }
      });

      if (loadedEntries.length > 0) {
        setPhotoUrls((prev) => {
          const next = { ...prev };
          for (const [pin, url] of loadedEntries) next[pin] = url;
          return next;
        });
      }

      if (failedList.length > 0) {
        setFailedPins((prev) => {
          const next = { ...prev };
          for (const pin of failedList) next[pin] = true;
          return next;
        });
      }

      setLoadingPins((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const pin of chunk) {
          if (next[pin]) {
            delete next[pin];
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }
  }, []);

  const toggleRevealPin = (pin: string) => {
    const nextOpen = !revealedPins[pin];
    setRevealedPins((prev) => ({ ...prev, [pin]: nextOpen }));
    if (nextOpen && !photoUrlsRef.current[pin]) {
      void loadLocalPhoto(pin);
    }
  };

  const openLightbox = useCallback(
    (pin: string) => {
      setLightboxPin(pin);
      setRevealedPins((prev) => (prev[pin] ? prev : { ...prev, [pin]: true }));
      const item = (gallery || []).find((x) => x.pin === pin);
      if (item && item.localPath && !item.dataUrl && !photoUrlsRef.current[pin] && !failedPinsRef.current.has(pin)) {
        void loadLocalPhoto(pin);
      }
    },
    [gallery, loadLocalPhoto]
  );

  const hasAnyRevealed = showAllFaces || Object.values(revealedPins).some(Boolean);

  const handleToggleShowAll = () => {
    if (showAllFaces) {
      setShowAllFaces(false);
      setRevealedPins({});
      cacheEpochRef.current += 1;
      inFlightPinsRef.current.clear();
      setLoadingPins({});
      const keepPin = lightboxPin;
      const nextUrls: Record<string, string> = {};
      if (keepPin && photoUrlsRef.current[keepPin]) {
        nextUrls[keepPin] = photoUrlsRef.current[keepPin];
      }
      photoUrlsRef.current = nextUrls;
      setPhotoUrls(nextUrls);
      const nextFailed: Record<string, boolean> = {};
      const nextFailedSet = new Set<string>();
      if (keepPin && failedPinsRef.current.has(keepPin)) {
        nextFailed[keepPin] = true;
        nextFailedSet.add(keepPin);
      }
      failedPinsRef.current = nextFailedSet;
      setFailedPins(nextFailed);
    } else {
      setShowAllFaces(true);
    }
  };

  // Clear selection on Esc event dispatched from App
  useEffect(() => {
    const onEsc = () => setSelectedPins([]);
    window.addEventListener('zk:escape', onEsc);
    return () => window.removeEventListener('zk:escape', onEsc);
  }, []);

  // Upload modal
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadPin, setUploadPin] = useState('');
  const [uploadPath, setUploadPath] = useState('');
  const [uploadPreviewUrl, setUploadPreviewUrl] = useState('');
  const [uploadTargets, setUploadTargets] = useState<string[]>([]);

  // Batch/single delete face confirm
  const [deleteTargets, setDeleteTargets] = useState<FacePhotoItem[]>([]);
  const [deleteDevIds, setDeleteDevIds] = useState<string[]>([]);

  // Batch/single target-device face sync modal
  const [syncTargets, setSyncTargets] = useState<FacePhotoItem[]>([]);
  const [syncDevIds, setSyncDevIds] = useState<string[]>([]);

  // P1-7 Folder batch upload modal
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchDir, setBatchDir] = useState('');
  const [batchCandidates, setBatchCandidates] = useState<BatchFaceCandidate[]>([]);
  const [batchSelectedFiles, setBatchSelectedFiles] = useState<string[]>([]);
  const batchSelectedFileSet = useMemo(() => new Set(batchSelectedFiles), [batchSelectedFiles]);
  const [batchTargets, setBatchTargets] = useState<string[]>([]);
  const [batchResult, setBatchResult] = useState<BatchFaceUploadResponse | null>(null);

  const reusableFaceUploadIds = useMemo(
    () => loadLastDevices('face_upload').filter((id) => connectedSet.has(id)),
    [connectedSet, memoryVersion, uploadOpen]
  );
  const reusableFaceSyncIds = useMemo(
    () => loadLastDevices('face_sync').filter((id) => connectedSet.has(id)),
    [connectedSet, memoryVersion, syncTargets.length > 0]
  );
  const reusableFaceDeleteIds = useMemo(
    () => loadLastDevices('face_delete').filter((id) => connectedSet.has(id)),
    [connectedSet, memoryVersion, deleteTargets.length > 0]
  );
  const reusableFaceBatchIds = useMemo(
    () => loadLastDevices('face_batch').filter((id) => connectedSet.has(id)),
    [connectedSet, memoryVersion, batchOpen]
  );

  useEffect(() => {
    const validIds = new Set(enabledDevices.map((d) => d.id));
    setDownloadDev((prev) => {
      if (prev && validIds.has(prev)) {
        if (!userPickedDownloadDevRef.current && !connectedSet.has(prev) && connectedDeviceIds.length > 0) {
          return connectedDeviceIds[0];
        }
        return prev;
      }
      return connectedDeviceIds[0] || enabledDevices[0]?.id || '';
    });
    setUploadTargets((prev) => prev.filter((id) => validIds.has(id)));
    setBatchTargets((prev) => prev.filter((id) => validIds.has(id)));
  }, [enabledDevices, connectedDeviceIds, connectedSet]);

  const hideUploadMenu = () => {
    try {
      (uploadMenuRef.current as (HTMLDivElement & { hidePopover?: () => void }) | null)?.hidePopover?.();
    } catch {
      // ignore
    }
  };

  const handleOpenFolderBatch = async () => {
    hideUploadMenu();
    try {
      const dir = await ZK.PickLocalFolder();
      if (!dir) return;
      const list = (await ZK.ScanFaceFolder(dir)) || [];
      setBatchDir(dir);
      setBatchCandidates(list);
      setBatchSelectedFiles(list.map((x) => x.filePath));
      setBatchTargets([...connectedDeviceIds]);
      setBatchResult(null);
      setBatchOpen(true);
      if (list.length === 0) {
        onNotify('info', '该文件夹内未识别到以数字工号开头的 JPG/PNG 照片（如 103.jpg 或 103_姓名.jpg）');
      }
    } catch (err: any) {
      onNotify('error', `扫描文件夹失败：${err?.message || err}`);
    }
  };

  const handleRunBatchUpload = async () => {
    const picked = batchCandidates.filter((c) => batchSelectedFileSet.has(c.filePath));
    const activeBatchTargets = batchTargets.filter((id) => connectedSet.has(id));
    if (picked.length === 0 || activeBatchTargets.length === 0) {
      onNotify('error', '请至少选择一张照片和一台已连接的目标设备');
      return;
    }
    if (!ensureConnectedOrNotify(activeBatchTargets)) return;
    saveLastDevices('face_batch', activeBatchTargets);
    setMemoryVersion((v) => v + 1);
    setBusy(true);
    setBatchResult(null);
    try {
      const res = await ZK.BatchUploadFaceFolder(picked, activeBatchTargets);
      setBatchResult(res);
      onAuditChanged();
      onNotify(
        res.successAll === res.totalFiles ? 'success' : 'info',
        `文件夹批量上传完成：${res.successAll} / ${res.totalFiles} 张全部成功`
      );
      try {
        await ZK.RefreshUsers(activeBatchTargets, false);
        await onReloadGallery();
      } catch (refreshErr: any) {
        onNotify('info', `批量上传已完成，但刷新考勤机状态失败，请稍后手动刷新：${refreshErr?.message || refreshErr}`);
      }
    } catch (err: any) {
      onNotify('error', `批量上传失败：${err?.message || err}`);
    } finally {
      setBusy(false);
    }
  };

  const filterStats = useMemo(() => {
    let localOnly = 0;
    let unsynced = 0;
    const totalDevs = enabledDevices.length;
    for (const item of gallery || []) {
      const devCount = (item.devices || []).length;
      if (devCount === 0) localOnly++;
      if (totalDevs > 0 && devCount < totalDevs) unsynced++;
    }
    return { total: (gallery || []).length, localOnly, unsynced };
  }, [gallery, enabledDevices.length]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const totalDevs = enabledDevices.length;
    return (gallery || []).filter((item) => {
      const devCount = (item.devices || []).length;
      if (statusFilter === 'local_only' && devCount > 0) return false;
      if (statusFilter === 'unsynced' && !(totalDevs > 0 && devCount < totalDevs)) return false;
      if (!q) return true;
      return (
        item.pin.toLowerCase().includes(q) ||
        (item.name || '').toLowerCase().includes(q)
      );
    });
  }, [gallery, query, statusFilter, enabledDevices.length]);

  const lightboxIndex = useMemo(
    () => (lightboxPin ? filtered.findIndex((x) => x.pin === lightboxPin) : -1),
    [filtered, lightboxPin]
  );
  const lightboxItem = lightboxIndex >= 0 ? filtered[lightboxIndex] : null;

  useEffect(() => {
    const dlg = lightboxRef.current;
    if (!dlg) return;
    if (lightboxItem && !dlg.open) {
      dlg.showModal();
    } else if (!lightboxItem && dlg.open) {
      dlg.close();
    }
  }, [lightboxItem]);

  useEffect(() => {
    if (!lightboxItem) return;
    if (
      lightboxItem.localPath &&
      !lightboxItem.dataUrl &&
      !photoUrlsRef.current[lightboxItem.pin] &&
      !failedPinsRef.current.has(lightboxItem.pin)
    ) {
      void loadLocalPhoto(lightboxItem.pin);
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft' && lightboxIndex > 0) {
        e.preventDefault();
        openLightbox(filtered[lightboxIndex - 1].pin);
      } else if (e.key === 'ArrowRight' && lightboxIndex < filtered.length - 1) {
        e.preventDefault();
        openLightbox(filtered[lightboxIndex + 1].pin);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxItem, lightboxIndex, filtered, openLightbox, loadLocalPhoto]);

  // Lazily load visible cached photos in small batches only when "show all" is enabled.
  useEffect(() => {
    if (!showAllFaces) return;
    let cancelled = false;
    const pending = filtered
      .filter(
        (item) =>
          !!item.localPath &&
          !item.dataUrl &&
          !photoUrlsRef.current[item.pin] &&
          !failedPinsRef.current.has(item.pin)
      )
      .map((item) => item.pin);
    if (pending.length === 0) return;

    void loadLocalPhotosBatch(pending, () => cancelled);

    return () => {
      cancelled = true;
    };
  }, [showAllFaces, filtered, loadLocalPhotosBatch]);

  const handleRefreshGallery = async () => {
    clearPhotoCache();
    await onReloadGallery();
  };

  const handleBatchDownload = async () => {
    const devId = downloadDev || connectedDeviceIds[0] || enabledDevices[0]?.id;
    if (!devId) return;
    if (!ensureConnectedOrNotify([devId])) return;
    setBusy(true);
    try {
      const resp = await ZK.DownloadAllFaces(devId, []);
      clearPhotoCache();
      await onReloadGallery();
      onAuditChanged();
      onNotify(
        'success',
        `已从设备 ${deviceNameById.get(devId) || devId} 下载 ${resp.downloaded} 张人脸照片到本地（失败 ${resp.failed} 张）`
      );
    } catch (err: any) {
      onNotify('error', `批量下载失败：${err?.message || err}`);
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadOne = async (item: FacePhotoItem) => {
    const srcDev =
      item.devices?.find((id) => connectedSet.has(id)) ||
      item.devices?.[0] ||
      enabledDevices[0]?.id;
    if (!srcDev) return;
    if (!ensureConnectedOrNotify([srcDev])) return;
    setBusy(true);
    try {
      const fetched = await ZK.FetchFacePhoto(srcDev, item.pin);
      if (fetched?.dataUrl) {
        photoUrlsRef.current[item.pin] = fetched.dataUrl;
        failedPinsRef.current.delete(item.pin);
        setPhotoUrls((prev) => ({ ...prev, [item.pin]: fetched.dataUrl }));
        setFailedPins((prev) => {
          if (!prev[item.pin]) return prev;
          const next = { ...prev };
          delete next[item.pin];
          return next;
        });
      }
      await onReloadGallery();
      setRevealedPins((prev) => ({ ...prev, [item.pin]: true }));
      onNotify('success', `已下载工号 ${item.pin} 人脸照片`);
    } catch (err: any) {
      onNotify('error', `下载失败：${err?.message || err}`);
    } finally {
      setBusy(false);
    }
  };

  const openSyncModal = (items: FacePhotoItem[]) => {
    if (items.length === 0) return;
    if (items.length === 1) {
      const existing = new Set(items[0].devices || []);
      setSyncDevIds(connectedDeviceIds.filter((id) => !existing.has(id)));
    } else {
      setSyncDevIds([]);
    }
    setSyncTargets(items);
  };

  const openDeleteModal = (items: FacePhotoItem[]) => {
    if (items.length === 0) return;
    const devSet = new Set<string>();
    for (const it of items) {
      for (const id of it.devices || []) devSet.add(id);
    }
    setDeleteDevIds(Array.from(devSet).filter((id) => connectedDeviceIds.includes(id)));
    setDeleteTargets(items);
  };

  const handleConfirmSyncFace = async () => {
    const targets = syncDevIds.filter((id) => connectedSet.has(id));
    if (syncTargets.length === 0 || targets.length === 0) {
      onNotify('error', '请至少选择一台已连接的目标考勤机');
      return;
    }
    const items = [...syncTargets];
    const neededSet = new Set<string>(targets);
    for (const item of items) {
      if (!item.localPath && item.devices?.length) {
        neededSet.add(item.devices[0]);
      }
    }
    if (!ensureConnectedOrNotify(Array.from(neededSet))) return;

    saveLastDevices('face_sync', targets);
    setMemoryVersion((v) => v + 1);
    setSyncTargets([]);
    setBusy(true);
    try {
      let okTotal = 0;
      const errMsgs: string[] = [];
      for (const item of items) {
        try {
          if (!item.localPath && item.devices?.length) {
            await ZK.FetchFacePhoto(item.devices[0], item.pin);
          }
          const res = (await ZK.UploadFacePhoto(item.pin, '', targets)) || [];
          const errs = res.filter((r) => !r.ok);
          if (errs.length > 0) {
            errMsgs.push(`工号${item.pin}(${errs.map((e) => `${e.deviceName}:${e.error}`).join('、')})`);
          } else {
            okTotal++;
          }
        } catch (e: any) {
          errMsgs.push(`工号${item.pin}(${e?.message || e})`);
        }
      }

      if (errMsgs.length > 0) {
        onNotify('error', `同步完成（成功 ${okTotal}/${items.length} 人）：${errMsgs.slice(0, 3).join('；')}`);
      } else {
        onNotify('success', `已将 ${okTotal} 名员工人脸同步到 ${targets.length} 台设备`);
      }
      onAuditChanged();
      setSelectedPins([]);
      try {
        await ZK.RefreshUsers(targets, false);
        await onReloadGallery();
      } catch (refreshErr: any) {
        onNotify('info', `同步人脸已完成，但刷新考勤机状态失败，请稍后手动刷新：${refreshErr?.message || refreshErr}`);
      }
    } catch (err: any) {
      onNotify('error', `同步人脸失败：${err?.message || err}`);
    } finally {
      setBusy(false);
    }
  };

  const handleExportOne = async (pin: string) => {
    try {
      const saved = await ZK.ExportFacePhotoToDisk(pin);
      if (saved) {
        onNotify('success', `已导出人脸原图到：${saved}`);
      }
    } catch (err: any) {
      onNotify('error', `导出失败：${err?.message || err}`);
    }
  };

  const openUploadModal = (pin = '') => {
    hideUploadMenu();
    setUploadPin(pin);
    setUploadPath('');
    setUploadPreviewUrl('');
    setUploadTargets([...connectedDeviceIds]);
    setUploadOpen(true);
  };

  const handlePickFile = async () => {
    try {
      const p = await ZK.PickLocalImage();
      if (!p) return;
      setUploadPath(p);
      try {
        const preview = await ZK.PreviewLocalImage(p);
        setUploadPreviewUrl(preview);
      } catch {
        setUploadPreviewUrl('');
      }
    } catch (err: any) {
      onNotify('error', String(err?.message || err));
    }
  };

  const handleSubmitUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    const activeTargets = uploadTargets.filter((id) => connectedSet.has(id));
    if (!uploadPin.trim() || !uploadPath || activeTargets.length === 0) {
      onNotify('error', '请填写工号、选择本地照片并勾选已连接考勤机');
      return;
    }
    if (!ensureConnectedOrNotify(activeTargets)) return;
    saveLastDevices('face_upload', activeTargets);
    setMemoryVersion((v) => v + 1);
    setBusy(true);
    try {
      const res = (await ZK.UploadFacePhoto(uploadPin.trim(), uploadPath, activeTargets)) || [];
      const okCnt = res.filter((r) => r.ok).length;
      const errs = res.filter((r) => !r.ok);
      if (errs.length > 0) {
        onNotify('error', `上传部分失败：${errs.map((x) => `${x.deviceName}:${x.error}`).join('；')}`);
      } else {
        onNotify('success', `工号 ${uploadPin.trim()} 人脸已上传并注册到 ${okCnt} 台考勤机`);
        setUploadOpen(false);
      }
      const uploadedPin = uploadPin.trim();
      delete photoUrlsRef.current[uploadedPin];
      failedPinsRef.current.delete(uploadedPin);
      setPhotoUrls((prev) => {
        if (!prev[uploadedPin]) return prev;
        const next = { ...prev };
        delete next[uploadedPin];
        return next;
      });
      setFailedPins((prev) => {
        if (!prev[uploadedPin]) return prev;
        const next = { ...prev };
        delete next[uploadedPin];
        return next;
      });
      onAuditChanged();
      try {
        await ZK.RefreshUsers(activeTargets, false);
        await onReloadGallery();
      } catch (refreshErr: any) {
        onNotify('info', `上传人脸已完成，但刷新考勤机状态失败，请稍后手动刷新：${refreshErr?.message || refreshErr}`);
      }
    } catch (err: any) {
      onNotify('error', `上传失败：${err?.message || err}`);
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteFace = async () => {
    const devs = deleteDevIds.filter((id) => connectedSet.has(id));
    if (deleteTargets.length === 0 || devs.length === 0) return;
    if (!ensureConnectedOrNotify(devs)) return;
    saveLastDevices('face_delete', devs);
    setMemoryVersion((v) => v + 1);
    const items = [...deleteTargets];
    setDeleteTargets([]);
    setBusy(true);
    try {
      let okTotal = 0;
      const errMsgs: string[] = [];
      for (const item of items) {
        try {
          const res = (await ZK.DeleteFacePhoto(item.pin, devs)) || [];
          const failed = res.filter((r) => !r.ok);
          if (res.length > 0 && failed.length === 0) {
            okTotal++;
          } else {
            const detail =
              failed.length > 0
                ? failed.map((f) => `${f.deviceName}:${f.error || '删除失败'}`).join('、')
                : '未返回设备结果';
            errMsgs.push(`工号${item.pin}(${detail})`);
          }
        } catch (e: any) {
          errMsgs.push(`工号${item.pin}:${e?.message || e}`);
        }
      }
      if (errMsgs.length > 0) {
        onNotify('error', `删除人脸部分或全部失败（成功 ${okTotal}/${items.length} 人）：${errMsgs.slice(0, 3).join('；')}`);
      } else {
        onNotify('success', `已从所选设备删除 ${okTotal} 名员工的人脸`);
      }
      onAuditChanged();
      setSelectedPins([]);
      try {
        await ZK.RefreshUsers(devs, false);
        await onReloadGallery();
      } catch (refreshErr: any) {
        onNotify('info', `删除操作已完成，但刷新考勤机状态失败，请稍后手动刷新：${refreshErr?.message || refreshErr}`);
      }
    } catch (err: any) {
      onNotify('error', `删除人脸失败：${err?.message || err}`);
    } finally {
      setBusy(false);
    }
  };

  // Clear selection when search/filter changes so hidden cards are never acted upon accidentally
  useEffect(() => {
    setSelectedPins([]);
  }, [statusFilter, query]);

  // Prune stale selectedPins if gallery reloads after items are removed
  useEffect(() => {
    const validPins = new Set((gallery || []).map((item) => item.pin));
    setSelectedPins((prev) => {
      if (prev.length === 0) return prev;
      const next = prev.filter((pin) => validPins.has(pin));
      return next.length === prev.length ? prev : next;
    });
  }, [gallery]);

  const toggleSelect = (pin: string) => {
    setSelectedPins((prev) => (prev.includes(pin) ? prev.filter((p) => p !== pin) : [...prev, pin]));
  };

  const selectedItems = useMemo(
    () => filtered.filter((item) => selectedPinSet.has(item.pin)),
    [filtered, selectedPinSet]
  );

  const allFilteredSelected = useMemo(
    () => filtered.length > 0 && filtered.every((item) => selectedPinSet.has(item.pin)),
    [filtered, selectedPinSet]
  );

  const handleSelectAllFiltered = () => {
    setSelectedPins(filtered.map((item) => item.pin));
  };

  const lightboxImgSrc = lightboxItem
    ? lightboxItem.dataUrl || photoUrls[lightboxItem.pin] || ''
    : '';
  const lightboxHasLocal = Boolean(lightboxItem && (lightboxItem.localPath || lightboxImgSrc));
  const lightboxFailed = Boolean(lightboxItem && failedPins[lightboxItem.pin] && !lightboxImgSrc);
  const lightboxCanDownload = Boolean(
    lightboxItem &&
      ((lightboxItem.devices?.find((id) => connectedSet.has(id))) ||
        (connectedSet.has(enabledDevices[0]?.id || '')))
  );
  const downloadDevConnected = Boolean(downloadDev && connectedSet.has(downloadDev));

  return (
    <>
      {topbarCenterEl &&
        createPortal(
          <div className="topbar-segmented" role="group" aria-label="人脸状态筛选">
            <button
              type="button"
              className={statusFilter === 'all' ? 'active' : ''}
              onClick={() => setStatusFilter('all')}
            >
              全部
              <span className="topbar-tab-count">{filterStats.total}</span>
            </button>
            <button
              type="button"
              className={statusFilter === 'local_only' ? 'active' : ''}
              onClick={() => setStatusFilter('local_only')}
            >
              仅本地缓存
              <span className="topbar-tab-count">{filterStats.localOnly}</span>
            </button>
            <button
              type="button"
              className={statusFilter === 'unsynced' ? 'active' : ''}
              onClick={() => setStatusFilter('unsynced')}
            >
              未同步全机
              <span className={`topbar-tab-count ${filterStats.unsynced > 0 ? 'warn' : ''}`}>
                {filterStats.unsynced}
              </span>
            </button>
          </div>,
          topbarCenterEl
        )}

      {topbarActionsEl &&
        createPortal(
          <>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy}
              {...({ popoverTarget: uploadMenuId } as Record<string, string>)}
            >
              <Upload size={13} /> 上传人脸 <ChevronDown size={12} />
            </button>

            <div
              id={uploadMenuId}
              ref={uploadMenuRef}
              {...({ popover: 'auto' } as Record<string, string>)}
              className="export-popover"
            >
              <button type="button" className="export-popover-item" onClick={() => openUploadModal('')}>
                <Upload size={14} />
                <span>单张上传照片</span>
              </button>
              <button
                type="button"
                className="export-popover-item"
                title="选择包含 工号.jpg 或 工号_姓名.jpg 的文件夹一键批量上传"
                onClick={handleOpenFolderBatch}
              >
                <FolderUp size={14} />
                <span>文件夹批量上传</span>
              </button>
            </div>
          </>,
          topbarActionsEl
        )}

      <div className="toolbar-row" style={{ justifyContent: 'space-between' }}>
        <div className="toolbar-row">
          <select
            className="select"
            aria-label="选择下载源考勤机"
            value={downloadDev}
            onChange={(e) => {
              userPickedDownloadDevRef.current = true;
              setDownloadDev(e.target.value);
            }}
          >
            {enabledDevices.map((d) => (
              <option key={d.id} value={d.id}>
                {connectedSet.has(d.id) ? '● ' : '○ '}从 {shortDeviceName(d.name)} 下载
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || !downloadDevConnected}
            title={!downloadDevConnected ? '请先连接所选下载源考勤机' : '从所选考勤机批量下载全部人脸到本地缓存'}
            onClick={handleBatchDownload}
          >
            <Download size={14} /> 批量下载该机全部人脸
          </button>
          <button
            type="button"
            className="btn"
            onClick={handleToggleShowAll}
            title={showAllFaces ? '隐藏全部人脸照片并释放多余缓存' : '一次性显示全部已缓存人脸照片'}
          >
            {showAllFaces ? <EyeOff size={14} /> : <Eye size={14} />}
            {showAllFaces ? '全部隐藏' : '全部显示'}
          </button>
          {!showAllFaces && hasAnyRevealed && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setRevealedPins({})}
              title="收起当前已点开的人脸照片"
            >
              <EyeOff size={14} /> 收起已展开
            </button>
          )}
          {filtered.length > 0 && (
            <>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={allFilteredSelected ? () => setSelectedPins([]) : handleSelectAllFiltered}
                title={allFilteredSelected ? '清空当前列表选择' : `勾选当前列表全部 ${filtered.length} 张`}
              >
                {allFilteredSelected ? '取消全选' : `全选当前 (${filtered.length})`}
              </button>
              {selectedPins.length > 0 && !allFilteredSelected && (
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => setSelectedPins([])}
                  title="清空已选照片"
                >
                  清空
                </button>
              )}
            </>
          )}
          {connectedDeviceIds.length === 0 && !offlineHintDismissed && (
            <div className="info-alert-pill" role="status">
              <button
                type="button"
                className="info-alert-main"
                title="当前未连接考勤机，可正常浏览/导出本地缓存；点击打开设备连接面板"
                onClick={onOpenDevicePopover}
              >
                <Plug size={12} />
                <span>离线模式 · 连接设备</span>
              </button>
              <button
                type="button"
                className="info-alert-close"
                aria-label="关闭离线提示"
                title="关闭本次提示"
                onClick={() => setOfflineHintDismissed(true)}
              >
                <X size={12} />
              </button>
            </div>
          )}
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={handleRefreshGallery} title="刷新人脸列表">
            <RefreshCw size={14} />
          </button>
        </div>

        <div className="search-box">
          <Search size={14} />
          <input
            data-view-search="true"
            className="input"
            placeholder="搜索工号或姓名..."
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
      </div>

      {filtered.length === 0 ? (
        <div className="card empty-state">
          <Camera size={32} strokeWidth={1.5} />
          <div>
            {(gallery || []).length === 0
              ? '暂无人脸索引记录。请先在“人员管理”刷新员工，或点击上方“批量下载该机全部人脸”。'
              : '没有符合当前筛选条件的人脸照片。'}
          </div>
        </div>
      ) : (
        <div className="face-grid" style={selectedPins.length > 0 ? { paddingBottom: 68 } : undefined}>
          {filtered.map((item) => {
            const isRevealed = showAllFaces || !!revealedPins[item.pin];
            const imgSrc = item.dataUrl || photoUrls[item.pin] || '';
            const hasLocalFace = Boolean(item.localPath || imgSrc);
            const isLoadingImg = !!loadingPins[item.pin];
            const isFailedImg = !!failedPins[item.pin] && !imgSrc;
            const isSelected = selectedPinSet.has(item.pin);
            const canDownload = Boolean(
              item.devices?.find((id) => connectedSet.has(id)) ||
                connectedSet.has(enabledDevices[0]?.id || '')
            );
            const offline = connectedDeviceIds.length === 0;
            return (
              <div key={item.pin} className={`card face-card ${isSelected ? 'selected' : ''}`}>
                <label className="face-select-check" title="勾选用于批量操作">
                  <input
                    type="checkbox"
                    aria-label={`勾选 ${item.name || item.pin}`}
                    checked={isSelected}
                    onChange={() => toggleSelect(item.pin)}
                  />
                </label>

                <div className="face-thumb">
                  {hasLocalFace ? (
                    isRevealed ? (
                      imgSrc ? (
                        <>
                          <button
                            type="button"
                            onClick={() => openLightbox(item.pin)}
                            title="点击打开大图灯箱预览"
                            style={{
                              padding: 0,
                              border: 0,
                              background: 'transparent',
                              width: '100%',
                              height: '100%',
                              cursor: 'zoom-in',
                              display: 'block',
                            }}
                          >
                            <img
                              src={imgSrc}
                              alt={`${item.name || item.pin} 人脸照片`}
                              loading="lazy"
                              decoding="async"
                            />
                          </button>
                          <button
                            type="button"
                            className="face-thumb-zoom-btn"
                            onClick={() => openLightbox(item.pin)}
                            title="大图灯箱查看"
                          >
                            <Maximize2 size={11} /> 大图
                          </button>
                          {!showAllFaces && (
                            <button
                              type="button"
                              className="face-thumb-zoom-btn"
                              style={{ left: 'auto', right: 8 }}
                              onClick={() => toggleRevealPin(item.pin)}
                              title="隐藏此照片"
                              aria-label="隐藏此照片"
                            >
                              <EyeOff size={11} />
                            </button>
                          )}
                        </>
                      ) : isFailedImg ? (
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, color: 'var(--danger)', fontSize: 12, padding: '0 8px', textAlign: 'center' }}>
                          <AlertTriangle size={16} />
                          <span>加载失败</span>
                          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'center' }}>
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => void loadLocalPhoto(item.pin, { force: true })}
                            >
                              <RefreshCw size={11} /> 重试
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm"
                              disabled={busy || !canDownload}
                              title={!canDownload ? '请先连接所在考勤机' : '从考勤机重新下载照片'}
                              onClick={() => void handleDownloadOne(item)}
                            >
                              <Download size={11} /> 重新下载
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, color: 'var(--text-muted)', fontSize: 12 }}>
                          <Loader2 size={16} className="spin" />
                          <span>{isLoadingImg ? '加载照片...' : '准备显示...'}</span>
                        </div>
                      )
                    ) : (
                      <button
                        type="button"
                        className="face-placeholder-btn"
                        onClick={() => toggleRevealPin(item.pin)}
                        title="点击展开查看照片（或右键/大图预览）"
                      >
                        {(() => {
                          const avatar = getFaceAvatarMonogram(item.name || '', item.pin);
                          return (
                            <div className={`face-silhouette face-avatar-tone-${avatar.tone}`} aria-hidden="true">
                              <span className="face-avatar-initials">{avatar.text}</span>
                            </div>
                          );
                        })()}
                        <span style={{ fontSize: 11.5 }}>{item.name || `#${item.pin}`}</span>
                        <span className="face-placeholder-eye" aria-hidden="true">
                          <Eye size={18} />
                          <span>点击查看人脸</span>
                        </span>
                      </button>
                    )
                  ) : (
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busy || !canDownload}
                      title={!canDownload ? '请先点击右上角设备胶囊连接考勤机' : '从考勤机下载预览'}
                      onClick={() => handleDownloadOne(item)}
                    >
                      <Download size={12} /> 点击下载预览
                    </button>
                  )}
                </div>
                <div className="face-card-body">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <strong style={{ fontSize: 13 }}>{item.name || '-'}</strong>
                    <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                      #{item.pin}
                    </span>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                    {(item.devices || []).length > 0 ? (
                      (item.devices || []).map((id) => (
                        <span key={id} className="status-device-tag" title={id}>
                          {deviceNameById.get(id) || id}
                        </span>
                      ))
                    ) : (
                      <span className="badge badge-muted">仅本地缓存</span>
                    )}
                  </div>
                  <div className="toolbar-row" style={{ gap: 4, marginTop: 2 }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      style={{ flex: 1 }}
                      disabled={busy || offline}
                      title={offline ? '请先点击右上角设备胶囊连接考勤机' : '手动选择目标考勤机同步人脸照片'}
                      onClick={() => openSyncModal([item])}
                    >
                      <ArrowLeftRight size={11} /> 同步到设备
                    </button>
                    {hasLocalFace && (
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        title="导出原图到电脑"
                        onClick={() => handleExportOne(item.pin)}
                      >
                        <Save size={12} />
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      title="替换为本地新照片"
                      onClick={() => openUploadModal(item.pin)}
                    >
                      <Upload size={12} />
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      style={{ color: 'var(--danger)' }}
                      disabled={busy || offline}
                      title={offline ? '请先点击右上角设备胶囊连接考勤机' : '删除设备人脸'}
                      onClick={() => openDeleteModal([item])}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* ==================== Floating Bulk Action Bar ==================== */}
      {selectedItems.length > 0 && (
        <div className="bulk-action-bar" role="region" aria-label="人脸批量操作栏">
          <span className="bulk-bar-count">
            已选 <strong>{selectedItems.length}</strong> 张
          </span>
          <span className="bulk-bar-divider" aria-hidden="true" />
          <button
            type="button"
            className="bulk-bar-btn primary"
            disabled={busy || connectedDeviceIds.length === 0}
            title={connectedDeviceIds.length === 0 ? '请先点击右上角设备胶囊连接考勤机' : '批量同步所选人脸到指定考勤机'}
            onClick={() => openSyncModal(selectedItems)}
          >
            <ArrowLeftRight size={13} /> 批量同步到设备
          </button>
          <button
            type="button"
            className="bulk-bar-btn danger"
            disabled={busy || connectedDeviceIds.length === 0}
            title={connectedDeviceIds.length === 0 ? '请先点击右上角设备胶囊连接考勤机' : '批量删除所选员工的设备人脸'}
            onClick={() => openDeleteModal(selectedItems)}
          >
            <Trash2 size={13} /> 批量删除人脸
          </button>
          <span className="bulk-bar-divider" aria-hidden="true" />
          <button type="button" className="bulk-bar-btn ghost" onClick={() => setSelectedPins([])}>
            <X size={13} /> 清空选择
          </button>
        </div>
      )}

      {/* ==================== Native <dialog> Face Lightbox ==================== */}
      <dialog
        ref={lightboxRef}
        className="face-lightbox-dialog"
        aria-labelledby={lightboxTitleId}
        {...({ closedby: 'any' } as Record<string, string>)}
        onClose={() => {
          if (lightboxRef.current) lightboxRef.current.returnValue = '';
          setLightboxPin(null);
        }}
        onPointerDown={(e) => {
          if (!('closedBy' in HTMLDialogElement.prototype)) {
            const dlg = lightboxRef.current;
            if (!dlg) {
              lightboxPressedOutsideRef.current = false;
              return;
            }
            const r = dlg.getBoundingClientRect();
            lightboxPressedOutsideRef.current =
              e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
          }
        }}
        onPointerUp={(e) => {
          if (!('closedBy' in HTMLDialogElement.prototype)) {
            const dlg = lightboxRef.current;
            if (dlg && lightboxPressedOutsideRef.current) {
              const r = dlg.getBoundingClientRect();
              const outside =
                e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
              if (outside) {
                dlg.close();
              }
            }
            lightboxPressedOutsideRef.current = false;
          }
        }}
      >
        {lightboxItem && (
          <>
            <div className="dialog-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                <h2 id={lightboxTitleId} className="dialog-title">
                  {lightboxItem.name || `工号 ${lightboxItem.pin}`}
                </h2>
                <span className="mono" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  #{lightboxItem.pin}
                </span>
                <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                  ({lightboxIndex + 1} / {filtered.length})
                </span>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                aria-label="关闭大图预览"
                onClick={() => setLightboxPin(null)}
              >
                <X size={15} />
              </button>
            </div>

            <div className="face-lightbox-stage">
              <button
                type="button"
                className="face-lightbox-nav prev"
                aria-label="上一张人脸照片"
                disabled={lightboxIndex <= 0}
                onClick={() => lightboxIndex > 0 && openLightbox(filtered[lightboxIndex - 1].pin)}
              >
                <ChevronLeft size={18} />
              </button>

              {lightboxHasLocal ? (
                lightboxImgSrc ? (
                  <img src={lightboxImgSrc} alt={`${lightboxItem.name || lightboxItem.pin} 人脸高清图`} />
                ) : lightboxFailed ? (
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, color: 'var(--danger)' }}>
                    <AlertTriangle size={24} />
                    <span style={{ fontSize: 13 }}>本地缓存照片加载失败</span>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => void loadLocalPhoto(lightboxItem.pin, { force: true })}
                      >
                        <RefreshCw size={13} /> 重试
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={busy || !lightboxCanDownload}
                        title={!lightboxCanDownload ? '请先连接所在考勤机' : '从考勤机重新下载原图'}
                        onClick={() => void handleDownloadOne(lightboxItem)}
                      >
                        <Download size={13} /> 重新下载
                      </button>
                    </div>
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, color: 'var(--text-muted)' }}>
                    <Loader2 size={20} className="spin" />
                    <span style={{ fontSize: 12.5 }}>正在加载高清原图...</span>
                  </div>
                )
              ) : (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy || !lightboxCanDownload}
                  title={!lightboxCanDownload ? '请先点击右上角设备胶囊连接考勤机' : '从设备下载原图'}
                  onClick={() => handleDownloadOne(lightboxItem)}
                >
                  <Download size={14} /> 从设备下载原图
                </button>
              )}

              <button
                type="button"
                className="face-lightbox-nav next"
                aria-label="下一张人脸照片"
                disabled={lightboxIndex >= filtered.length - 1}
                onClick={() =>
                  lightboxIndex < filtered.length - 1 && openLightbox(filtered[lightboxIndex + 1].pin)
                }
              >
                <ChevronRight size={18} />
              </button>
            </div>

            <div className="dialog-footer" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>已同步设备：</span>
                {(lightboxItem.devices || []).length > 0 ? (
                  (lightboxItem.devices || []).map((id) => (
                    <span key={id} className="status-device-tag" title={id}>
                      {deviceNameById.get(id) || id}
                    </span>
                  ))
                ) : (
                  <span className="badge badge-muted">仅本地缓存</span>
                )}
              </div>

              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                {lightboxHasLocal && (
                  <button type="button" className="btn btn-sm" onClick={() => handleExportOne(lightboxItem.pin)}>
                    <Save size={12} /> 导出原图
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    const pin = lightboxItem.pin;
                    setLightboxPin(null);
                    openUploadModal(pin);
                  }}
                >
                  <Upload size={12} /> 替换照片
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={busy || connectedDeviceIds.length === 0}
                  title={connectedDeviceIds.length === 0 ? '请先点击右上角设备胶囊连接考勤机' : '同步到指定考勤机'}
                  onClick={() => {
                    const item = lightboxItem;
                    setLightboxPin(null);
                    openSyncModal([item]);
                  }}
                >
                  <ArrowLeftRight size={12} /> 同步到设备
                </button>
              </div>
            </div>
          </>
        )}
      </dialog>

      <ModalDialog
        open={uploadOpen}
        title="上传本地照片注册人脸"
        subtitle="自动缩放为考勤机标准可见光尺寸（≤640px 基线 JPEG），兼容 ZAM180 / ZAM230"
        onClose={() => setUploadOpen(false)}
        preventClose={busy}
        width={520}
        footer={
          <>
            <button type="button" className="btn" disabled={busy} onClick={() => setUploadOpen(false)}>
              取消
            </button>
            <button
              type="submit"
              form="face-upload-form"
              className="btn btn-primary"
              disabled={
                busy ||
                !uploadPin.trim() ||
                !uploadPath ||
                uploadTargets.filter((id) => connectedSet.has(id)).length === 0
              }
            >
              <Upload size={14} /> 压缩合规并上传
            </button>
          </>
        }
      >
        <form id="face-upload-form" onSubmit={handleSubmitUpload} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="field">
            <label htmlFor="f-pin">
              目标员工工号 <span className="field-required">*</span>
            </label>
            <input
              id="f-pin"
              className="input mono"
              required
              value={uploadPin}
              onChange={(e) => setUploadPin(e.target.value)}
              placeholder="输入考勤机上已存在的工号"
              autoFocus
            />
          </div>
          <div className="field">
            <label>
              照片文件 <span className="field-required">*</span>
            </label>
            <div className="photo-picker-card">
              <div className="photo-picker-thumb">
                {uploadPreviewUrl ? (
                  <img src={uploadPreviewUrl} alt="人脸预览" />
                ) : (
                  <Camera size={18} style={{ color: 'var(--text-muted)' }} />
                )}
              </div>
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
                <div style={{ fontSize: 12, fontWeight: 550, wordBreak: 'break-all' }}>
                  {uploadPath ? uploadPath.split(/[\\/]/).pop() : '尚未选择照片'}
                </div>
                {uploadPath && (
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', wordBreak: 'break-all' }}>
                    {uploadPath}
                  </div>
                )}
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <button type="button" className="btn btn-sm" onClick={handlePickFile}>
                    选择 JPG / PNG 图片…
                  </button>
                  {uploadPath && (
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      onClick={() => {
                        setUploadPath('');
                        setUploadPreviewUrl('');
                      }}
                    >
                      清除
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
          <DeviceSelectorList
            label="上传并注册到以下考勤机"
            devices={enabledDevices}
            statuses={statuses}
            selectedIds={uploadTargets}
            onChange={setUploadTargets}
            reusableIds={reusableFaceUploadIds}
            disabled={busy}
          />
        </form>
      </ModalDialog>

      <ModalDialog
        open={syncTargets.length > 0}
        title={
          syncTargets.length === 1
            ? '同步人脸到指定考勤机'
            : `批量同步 ${syncTargets.length} 张人脸到考勤机`
        }
        subtitle={
          syncTargets.length === 1
            ? `员工 ${syncTargets[0].name || syncTargets[0].pin}（工号 ${syncTargets[0].pin}）`
            : `已选 ${syncTargets.length} 名员工，按需勾选目标考勤机`
        }
        onClose={() => setSyncTargets([])}
        preventClose={busy}
        width={500}
        footer={
          <>
            <button type="button" className="btn" disabled={busy} onClick={() => setSyncTargets([])}>
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || syncDevIds.filter((id) => connectedSet.has(id)).length === 0}
              onClick={handleConfirmSyncFace}
            >
              <ArrowLeftRight size={13} /> 同步到所选 (
              {syncDevIds.filter((id) => connectedSet.has(id)).length} 台)
            </button>
          </>
        }
      >
        {syncTargets.length > 1 && (
          <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
            涉及工号：
            <span className="mono">
              {syncTargets.slice(0, 8).map((x) => x.pin).join(', ')}
              {syncTargets.length > 8 ? '…' : ''}
            </span>
          </div>
        )}
        <DeviceSelectorList
          label="选择目标考勤机"
          devices={enabledDevices}
          statuses={statuses}
          selectedIds={syncDevIds}
          onChange={setSyncDevIds}
          reusableIds={reusableFaceSyncIds}
          selectAllLabel="选已连接"
          disabled={busy}
          renderBadge={(d, conn) => {
            if (!conn) return <span className="badge badge-neutral">未连接</span>;
            if (syncTargets.length === 1) {
              const hasFace = (syncTargets[0].devices || []).includes(d.id);
              return hasFace ? (
                <span className="badge badge-ok">已有</span>
              ) : (
                <span className="badge badge-accent">待同步</span>
              );
            }
            return <span className="badge badge-ok">已连接</span>;
          }}
        />
      </ModalDialog>

      <ModalDialog
        open={deleteTargets.length > 0}
        tone="danger"
        preventClose={busy}
        title={deleteTargets.length === 1 ? '确认删除设备人脸' : `确认批量删除 ${deleteTargets.length} 人设备人脸`}
        subtitle="仅清除所选设备的人脸模板，保留员工账号与指纹数据"
        onClose={() => setDeleteTargets([])}
        width={480}
        footer={
          <>
            <button type="button" className="btn" autoFocus disabled={busy} onClick={() => setDeleteTargets([])}>
              取消
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={busy || deleteDevIds.filter((id) => connectedSet.has(id)).length === 0}
              onClick={handleDeleteFace}
            >
              确认删除人脸
            </button>
          </>
        }
      >
        <p style={{ margin: 0, fontSize: 12.5 }}>
          {deleteTargets.length === 1 ? (
            <>
              将从所选设备删除员工 <strong>{deleteTargets[0].name || deleteTargets[0].pin}</strong>（工号{' '}
              <span className="mono">{deleteTargets[0].pin}</span>）的人脸数据。
            </>
          ) : (
            <>
              即将从所选设备删除 <strong>{deleteTargets.length}</strong> 名员工的人脸数据。
            </>
          )}
        </p>
        <DeviceSelectorList
          label="选择要清理人脸的考勤机"
          devices={enabledDevices}
          statuses={statuses}
          selectedIds={deleteDevIds}
          onChange={setDeleteDevIds}
          reusableIds={reusableFaceDeleteIds}
          selectAllLabel="选已连接"
          disabled={busy}
          renderBadge={(d, conn) => {
            if (!conn) return <span className="badge badge-neutral">未连接</span>;
            if (deleteTargets.length === 1 && (deleteTargets[0].devices || []).includes(d.id)) {
              return <span className="badge badge-danger">有照</span>;
            }
            return <span className="badge badge-ok">已连接</span>;
          }}
        />
      </ModalDialog>

      {/* P1-7 Folder Batch Face Upload Modal */}
      <ModalDialog
        open={batchOpen}
        title="文件夹批量上传人脸（按工号自动匹配）"
        subtitle={
          <>
            识别到 <strong>{batchCandidates.length}</strong> 张合规命名照片（支持{' '}
            <code className="inline-code">103.jpg</code>、<code className="inline-code">103_姓名.jpg</code>）
          </>
        }
        onClose={() => setBatchOpen(false)}
        preventClose={busy}
        width={680}
        footer={
          <>
            <button type="button" className="btn" autoFocus disabled={busy} onClick={() => setBatchOpen(false)}>
              关闭
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={
                busy ||
                batchSelectedFiles.length === 0 ||
                batchTargets.filter((id) => connectedSet.has(id)).length === 0
              }
              onClick={handleRunBatchUpload}
            >
              <FolderUp size={14} /> 批量上传 ({batchSelectedFiles.length} 张)
            </button>
          </>
        }
      >
        <div className="notice-bar info">
          源文件夹：<span className="mono" style={{ wordBreak: 'break-all' }}>{batchDir}</span>
        </div>

        <DeviceSelectorList
          label="上传并注册到以下考勤机"
          devices={enabledDevices}
          statuses={statuses}
          selectedIds={batchTargets}
          onChange={setBatchTargets}
          reusableIds={reusableFaceBatchIds}
          disabled={busy}
        />

        {batchCandidates.length === 0 ? (
          <div className="empty-state" style={{ padding: '24px 16px' }}>
            <FolderUp size={28} strokeWidth={1.5} />
            <div style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--text-primary)' }}>
              未识别到符合命名规则的人脸照片
            </div>
            <div style={{ fontSize: 12 }}>
              请确认文件夹内包含以数字工号开头的 JPG/PNG 文件，例如{' '}
              <code className="inline-code">103.jpg</code> 或{' '}
              <code className="inline-code">103_姓名.png</code>。
            </div>
          </div>
        ) : (
          <div
            tabIndex={0}
            role="region"
            aria-label="文件夹人脸匹配列表"
            className="table-wrapper"
            style={{ maxHeight: 250, border: '1px solid var(--border)', borderRadius: 8 }}
          >
            <table className="data-table">
              <thead>
                <tr>
                  <th style={{ width: 34 }}>
                    <input
                      type="checkbox"
                      aria-label="全选照片"
                      checked={batchSelectedFiles.length === batchCandidates.length}
                      onChange={() =>
                        setBatchSelectedFiles(
                          batchSelectedFiles.length === batchCandidates.length
                            ? []
                            : batchCandidates.map((c) => c.filePath)
                        )
                      }
                    />
                  </th>
                  <th style={{ width: 75 }}>工号</th>
                  <th style={{ width: 100 }}>匹配姓名</th>
                  <th>文件名</th>
                  <th style={{ width: 75 }}>大小</th>
                  <th style={{ width: 95 }}>设备状态</th>
                </tr>
              </thead>
              <tbody>
                {batchCandidates.map((c) => (
                  <tr key={c.filePath}>
                    <td>
                      <input
                        type="checkbox"
                        checked={batchSelectedFileSet.has(c.filePath)}
                        onChange={() =>
                          setBatchSelectedFiles((prev) =>
                            prev.includes(c.filePath)
                              ? prev.filter((x) => x !== c.filePath)
                              : [...prev, c.filePath]
                          )
                        }
                      />
                    </td>
                    <td className="mono">{c.pin}</td>
                    <td>{c.name || <span style={{ color: 'var(--text-muted)' }}>-</span>}</td>
                    <td className="mono" style={{ fontSize: 11.5 }}>{c.fileName}</td>
                    <td className="mono">{Math.max(1, Math.round(c.sizeBytes / 1024))} KB</td>
                    <td>
                      {c.existsInDevs ? (
                        <span className="badge badge-ok">已存在</span>
                      ) : (
                        <span className="badge badge-warn">未在缓存中</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {batchResult && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div className={`notice-bar ${batchResult.successAll === batchResult.totalFiles ? 'success' : 'error'}`}>
              上传结果：{batchResult.successAll} / {batchResult.totalFiles} 张全部设备成功
            </div>
            {(batchResult.items || [])
              .filter((x) => x.failCnt > 0)
              .slice(0, 6)
              .map((x) => (
                <div key={x.pin} style={{ fontSize: 11.5, color: 'var(--danger)' }}>
                  工号 {x.pin} ({x.fileName}): {(x.errors || []).join('；')}
                </div>
              ))}
          </div>
        )}
      </ModalDialog>
    </>
  );
}
