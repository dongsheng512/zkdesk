package service

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"zk_mac/internal/models"
)

func TestIsConnectionLossError(t *testing.T) {
	businessErrs := []error{
		nil,
		errors.New("同步设备时间失败 (SDK错误码=-6)"),
		errors.New("校时调用失败: Invoke(SetDeviceTime) hr=0x80020009 argErr=0"),
		errors.New("设备上未找到工号 1001"),
		errors.New("删除员工 1001 失败 (SDK错误码=-100)"),
	}
	for _, err := range businessErrs {
		if isConnectionLossError(err) {
			t.Fatalf("expected non-connection error for %v", err)
		}
	}

	connErrs := []error{
		context.DeadlineExceeded,
		context.Canceled,
		errors.New("Worker 连接已断开"),
		errors.New("设备 192.168.1.10:4370 连接已断开，请先在「设备总览」中重新连接"),
		errors.New("连接设备 192.168.1.10:4370 失败 (SDK错误码=-7)"),
		errors.New("操作超时或已取消 (sync_time)"),
		errors.New("操作无响应超时 (device_info，已超过 20s 无新进度)"),
		errors.New("发送指令到 Worker 失败: broken pipe"),
		errors.New("未找到 Wine（请使用内置 Wine 独立版，或确认已安装并放行 Wine Stable.app）"),
	}
	for _, err := range connErrs {
		if !isConnectionLossError(err) {
			t.Fatalf("expected connection-loss error for %v", err)
		}
	}
}

func TestHandleWorkerResetConcurrentConsistency(t *testing.T) {
	svc, st := newTestService(t)
	_ = st.SaveStatus(models.DeviceStatus{DeviceID: "d1", Online: true, Connected: true})

	var wg sync.WaitGroup
	for i := 0; i < 20; i++ {
		wg.Add(2)
		go func() {
			defer wg.Done()
			svc.handleWorkerReset()
		}()
		go func() {
			defer wg.Done()
			svc.connMu.Lock()
			svc.connected["d1"] = true
			_ = st.SaveStatus(models.DeviceStatus{DeviceID: "d1", Online: true, Connected: true})
			svc.connMu.Unlock()
		}()
	}
	wg.Wait()

	// Final memory state and persisted disk status must always agree.
	memConnected := svc.isDeviceConnected("d1")
	diskConnected := st.LoadStatuses()["d1"].Connected
	if memConnected != diskConnected {
		t.Fatalf("memory/disk connected mismatch: mem=%v disk=%v", memConnected, diskConnected)
	}
}

func TestMergePulledBundlesPreservesLocalEdits(t *testing.T) {
	svc, _ := newTestService(t)

	// Simulate fresh masterUsers re-read right before save:
	// - 1001 had Department/Name locally edited during the slow device pull.
	// - 9999 was newly added locally during the pull.
	// - 8888 was deleted locally during the pull (not present here).
	latest := map[string]models.MasterUser{
		"1001": {
			PIN:        "1001",
			Name:       "张三-本地新名",
			Department: "研发部",
			WorkStatus: "active",
			Privilege:  0,
			Enabled:    true,
			Card:       "CARD_LOCAL",
		},
		"9999": {
			PIN:        "9999",
			Name:       "本地新增员工",
			Department: "财务部",
			WorkStatus: "active",
			Enabled:    true,
		},
	}

	pulled := []pulledDeviceBundle{
		{
			devID: "d1",
			bundles: []pullBundleItem{
				{PIN: "1001", Name: "张三-设备旧名", Card: "CARD_DEV", Password: "123", Privilege: 0, Enabled: true},
				{PIN: "1002", Name: "李四", Card: "CARD_1002", Privilege: 0, Enabled: true},
			},
		},
	}

	stats := svc.mergePulledBundlesIntoMaster(latest, nil, pulled, models.PullDevicesToMasterRequest{
		DeviceIDs:             []string{"d1"},
		IncludeInfo:           true,
		OverwriteExistingInfo: false,
	}, "2026-12-26 12:00:00")

	if stats.created != 1 || stats.updated != 1 {
		t.Fatalf("unexpected stats: %+v", stats)
	}
	if _, ok := latest["9999"]; !ok {
		t.Fatalf("expected locally added user 9999 to be preserved")
	}
	if _, ok := latest["8888"]; ok {
		t.Fatalf("expected locally deleted user 8888 not to be resurrected")
	}
	if latest["1001"].Name != "张三-本地新名" || latest["1001"].Department != "研发部" || latest["1001"].Card != "CARD_LOCAL" {
		t.Fatalf("expected local edits for 1001 preserved, got %+v", latest["1001"])
	}
	if latest["1001"].Password != "123" {
		t.Fatalf("expected empty local password to be filled from device, got %q", latest["1001"].Password)
	}
	if latest["1002"].Name != "李四" {
		t.Fatalf("expected pulled user 1002 created, got %+v", latest["1002"])
	}
}

func TestFacePINValidationAndBatchAuditDetail(t *testing.T) {
	svc, st := newTestService(t)

	if _, err := svc.ExportFacePhotoToDisk("../101"); err == nil {
		t.Fatalf("expected ExportFacePhotoToDisk to reject traversal PIN")
	}
	if _, err := svc.ExportFacePhotoToDisk(""); err == nil {
		t.Fatalf("expected ExportFacePhotoToDisk to reject empty PIN")
	}
	if _, err := svc.UploadFacePhoto("../101", "", []string{"d1"}); err == nil {
		t.Fatalf("expected UploadFacePhoto to reject traversal PIN")
	}
	if _, err := svc.UploadFacePhoto("", "", []string{"d1"}); err == nil {
		t.Fatalf("expected UploadFacePhoto to reject empty PIN")
	}

	if err := st.SaveDevices([]models.DeviceConfig{
		{ID: "d1", Name: "设备A", IP: "127.0.0.1", Port: 4370, Enabled: true},
	}); err != nil {
		t.Fatalf("SaveDevices: %v", err)
	}
	svc.connMu.Lock()
	svc.connected["d1"] = true
	svc.connMu.Unlock()

	badImg := filepath.Join(t.TempDir(), "101.jpg")
	if err := os.WriteFile(badImg, []byte("not-a-jpeg"), 0o600); err != nil {
		t.Fatalf("WriteFile badImg: %v", err)
	}
	resp, err := svc.BatchUploadFaceFolder([]models.BatchFaceCandidate{
		{PIN: "101", FileName: "101.jpg", FilePath: badImg},
	}, []string{"d1"})
	if err != nil {
		t.Fatalf("BatchUploadFaceFolder returned unexpected error: %v", err)
	}
	if resp.SuccessAll != 0 || resp.Items[0].FailCnt != 1 {
		t.Fatalf("expected 1 failure, got %+v", resp)
	}
	logs := st.LoadOperationLogs()
	if len(logs) == 0 || logs[0].Action != "batch_upload_faces" || logs[0].Success {
		t.Fatalf("expected failed batch_upload_faces audit log, got %+v", logs)
	}
	if !strings.Contains(logs[0].Detail, "101") || !strings.Contains(logs[0].Detail, "图片处理失败") {
		t.Fatalf("expected audit detail to contain PIN and failure reason, got %q", logs[0].Detail)
	}
}

func TestExecuteSmartSyncRecordsAuditOnMidwayFailure(t *testing.T) {
	svc, st := newTestService(t)
	if err := st.SaveDevices([]models.DeviceConfig{
		{ID: "d1", Name: "设备A", IP: "127.0.0.1", Port: 4370, Enabled: true},
		{ID: "d2", Name: "设备B", IP: "127.0.0.1", Port: 4370, Enabled: true},
	}); err != nil {
		t.Fatalf("SaveDevices: %v", err)
	}

	plan := models.SmartSyncPlan{
		Mode:     "smart",
		SyncInfo: true,
		Items: []models.SmartSyncPlanItem{
			{PIN: "101", Name: "张三", SourceDeviceID: "d1", TargetDeviceIDs: []string{"d2"}},
		},
	}
	out, err := svc.ExecuteSmartSync(plan)
	if err == nil {
		t.Fatalf("expected ExecuteSmartSync to fail when source device is disconnected")
	}
	if out.AllSuccess {
		t.Fatalf("expected AllSuccess=false on failure")
	}
	logs := st.LoadOperationLogs()
	if len(logs) == 0 || logs[0].Action != "smart_sync" || logs[0].Success {
		t.Fatalf("expected failed smart_sync audit log, got %+v", logs)
	}
	if !strings.Contains(logs[0].Detail, "已完成 0/1 组") {
		t.Fatalf("expected smart_sync detail to include progress/reason, got %q", logs[0].Detail)
	}
}

func TestImportABTOmitsDailySummaryOnDisk(t *testing.T) {
	svc, st := newTestService(t)
	if err := st.SaveDevices([]models.DeviceConfig{
		{ID: "d1", Name: "设备A", IP: "192.168.1.10", Port: 4370, Enabled: true, SensorID: "1"},
	}); err != nil {
		t.Fatalf("SaveDevices: %v", err)
	}
	abtPath := filepath.Join(t.TempDir(), "logs.txt")
	if err := os.WriteFile(abtPath, []byte("1001\t2026-12-01 08:30:00\t1\t15\t张三\tI\t0\t0\r\n"), 0o600); err != nil {
		t.Fatalf("WriteFile abt: %v", err)
	}

	out, err := svc.ImportABTFile(abtPath)
	if err != nil {
		t.Fatalf("ImportABTFile: %v", err)
	}
	if len(out.DailySummary) != 1 {
		t.Fatalf("expected returned DailySummary len=1, got %d", len(out.DailySummary))
	}

	raw, err := os.ReadFile(filepath.Join(st.DataDir(), "cache", "last_logs.json"))
	if err != nil {
		t.Fatalf("ReadFile last_logs.json: %v", err)
	}
	var persisted models.PullLogsResponse
	if err := json.Unmarshal(raw, &persisted); err != nil {
		t.Fatalf("Unmarshal last_logs.json: %v", err)
	}
	if len(persisted.DailySummary) != 0 {
		t.Fatalf("expected DailySummary omitted in last_logs.json, got %d rows", len(persisted.DailySummary))
	}

	reloaded := svc.GetLastLogs()
	if len(reloaded.DailySummary) != 1 {
		t.Fatalf("expected GetLastLogs to recompute DailySummary len=1, got %d", len(reloaded.DailySummary))
	}
}
