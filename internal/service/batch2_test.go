package service

import (
	"os"
	"path/filepath"
	"testing"

	"zk_mac/internal/models"
)

func TestFingerprintDigestComparisonMatrixAndSmartSync(t *testing.T) {
	svc, st := newTestService(t)

	devs := []models.DeviceConfig{
		{ID: "d1", Name: "设备1", IP: "192.168.1.10", Port: 4370, Enabled: true, SensorID: "1"},
		{ID: "d2", Name: "设备2", IP: "192.168.1.11", Port: 4370, Enabled: true, SensorID: "2"},
	}
	if err := st.SaveDevices(devs); err != nil {
		t.Fatalf("SaveDevices: %v", err)
	}

	tplA := "TEMPLATE_A_DATA"
	tplB := "TEMPLATE_B_DATA"
	digA := fingerprintDigest(tplA)
	digB := fingerprintDigest(tplB)

	// Master has slot 0 (tplA, flag 1) and slot 1 (tplB, flag 1)
	if err := st.SaveMasterUsersMap(map[string]models.MasterUser{
		"1001": {
			PIN:        "1001",
			Name:       "张三",
			WorkStatus: "active",
			Enabled:    true,
			Fingerprints: []models.FingerprintTemplate{
				{FingerID: 0, Flag: 1, Template: tplA},
				{FingerID: 1, Flag: 1, Template: tplB},
			},
		},
	}); err != nil {
		t.Fatalf("SaveMasterUsersMap: %v", err)
	}

	// d1 matches slot, flag, digest exactly; d2 has 2 fingers (same count!) but slot 1 has different template (tplA instead of tplB)
	if err := st.SaveSnapshot(models.DeviceUserSnapshot{
		DeviceID: "d1",
		Users: []models.DeviceUser{{
			PIN:     "1001",
			Name:    "张三",
			Enabled: true,
			FPCount: 2,
			FPDigests: []models.FingerprintDigest{
				{FingerID: 0, Flag: 1, Digest: digA},
				{FingerID: 1, Flag: 1, Digest: digB},
			},
		}},
	}); err != nil {
		t.Fatalf("SaveSnapshot d1: %v", err)
	}
	if err := st.SaveSnapshot(models.DeviceUserSnapshot{
		DeviceID: "d2",
		Users: []models.DeviceUser{{
			PIN:     "1001",
			Name:    "张三",
			Enabled: true,
			FPCount: 2,
			FPDigests: []models.FingerprintDigest{
				{FingerID: 0, Flag: 1, Digest: digA},
				{FingerID: 1, Flag: 1, Digest: digA},
			},
		}},
	}); err != nil {
		t.Fatalf("SaveSnapshot d2: %v", err)
	}

	matrix, err := svc.GetUserMatrix()
	if err != nil {
		t.Fatalf("GetUserMatrix: %v", err)
	}
	if len(matrix.Rows) != 1 {
		t.Fatalf("expected 1 row, got %d", len(matrix.Rows))
	}
	row := matrix.Rows[0]
	if row.Devices["d1"].SyncStatus != "synced" {
		t.Fatalf("expected d1 synced, got %s (%v)", row.Devices["d1"].SyncStatus, row.Devices["d1"].DiffDetails)
	}
	if row.Devices["d2"].SyncStatus != "need_push" {
		t.Fatalf("expected d2 need_push on same-count different-template, got %s", row.Devices["d2"].SyncStatus)
	}

	// Also verify same-count different-slot (d2 has slot 2 instead of slot 1) triggers need_push & need_pull
	if err := st.SaveSnapshot(models.DeviceUserSnapshot{
		DeviceID: "d2",
		Users: []models.DeviceUser{{
			PIN:     "1001",
			Name:    "张三",
			Enabled: true,
			FPCount: 2,
			FPDigests: []models.FingerprintDigest{
				{FingerID: 0, Flag: 1, Digest: digA},
				{FingerID: 2, Flag: 1, Digest: digB},
			},
		}},
	}); err != nil {
		t.Fatalf("SaveSnapshot d2 slot diff: %v", err)
	}
	matrix, _ = svc.GetUserMatrix()
	if matrix.Rows[0].Devices["d2"].SyncStatus != "both" {
		t.Fatalf("expected d2 both on slot mismatch (missing slot 1 + extra slot 2), got %s", matrix.Rows[0].Devices["d2"].SyncStatus)
	}

	// Verify PreviewSmartSync with master=d1 detects d2 needs fingerprint sync despite equal FPCount
	plan, err := svc.PreviewSmartSync("master", "d1", nil, false, true, false)
	if err != nil {
		t.Fatalf("PreviewSmartSync: %v", err)
	}
	if len(plan.Items) != 1 || len(plan.Items[0].TargetDeviceIDs) != 1 || plan.Items[0].TargetDeviceIDs[0] != "d2" {
		t.Fatalf("expected smart sync plan targeting d2, got %+v", plan)
	}
}

func TestSaveDeviceSensorIDValidationAndABTConflict(t *testing.T) {
	svc, st := newTestService(t)

	if _, err := svc.SaveDevice(models.DeviceConfig{
		ID:       "d1",
		Name:     "A",
		IP:       "192.168.1.10",
		Port:     4370,
		Enabled:  true,
		SensorID: "abc",
	}); err == nil {
		t.Fatalf("expected non-numeric SensorID to fail")
	}

	if _, err := svc.SaveDevice(models.DeviceConfig{
		ID:       "d1",
		Name:     "A",
		IP:       "192.168.1.10",
		Port:     4370,
		Enabled:  true,
		SensorID: "10",
	}); err != nil {
		t.Fatalf("SaveDevice d1: %v", err)
	}

	if _, err := svc.SaveDevice(models.DeviceConfig{
		ID:       "d2",
		Name:     "B",
		IP:       "192.168.1.11",
		Port:     4370,
		Enabled:  true,
		SensorID: "10",
	}); err == nil {
		t.Fatalf("expected duplicate SensorID to fail on SaveDevice")
	}

	// Simulate pre-existing duplicate SensorID in devices.json -> ImportABTFile must reject
	if err := st.SaveDevices([]models.DeviceConfig{
		{ID: "d1", Name: "A", IP: "192.168.1.10", Port: 4370, Enabled: true, SensorID: "10"},
		{ID: "d2", Name: "B", IP: "192.168.1.11", Port: 4370, Enabled: true, SensorID: "10"},
	}); err != nil {
		t.Fatalf("SaveDevices dup: %v", err)
	}
	abtPath := filepath.Join(t.TempDir(), "test.abt")
	if err := os.WriteFile(abtPath, []byte("1001\t2026-12-01 08:30:00\t10\t15\t张三\tI\t0\t0\r\n"), 0o600); err != nil {
		t.Fatalf("WriteFile abt: %v", err)
	}
	if _, err := svc.ImportABTFile(abtPath); err == nil {
		t.Fatalf("expected ImportABTFile to reject duplicate SensorID")
	}
}

func TestBackupFailureAbortsDestructiveOps(t *testing.T) {
	svc, st := newTestService(t)

	if err := st.SaveDevices([]models.DeviceConfig{
		{ID: "d1", Name: "A", IP: "192.168.1.10", Port: 4370, Enabled: true, SensorID: "1"},
	}); err != nil {
		t.Fatalf("SaveDevices: %v", err)
	}
	svc.connMu.Lock()
	svc.connected["d1"] = true
	svc.connMu.Unlock()

	if err := st.SaveMasterUser(models.MasterUser{PIN: "1001", Name: "张三", WorkStatus: "active", Enabled: true}); err != nil {
		t.Fatalf("SaveMasterUser: %v", err)
	}

	// Make backups directory non-writable by replacing it with a regular file
	bakDir := st.BackupsDir()
	if err := os.RemoveAll(bakDir); err != nil {
		t.Fatalf("RemoveAll backups: %v", err)
	}
	if err := os.WriteFile(bakDir, []byte("blocked"), 0o600); err != nil {
		t.Fatalf("WriteFile backups blocker: %v", err)
	}

	if _, err := svc.DeleteUsers(models.DeleteUsersRequest{PINs: []string{"1001"}, DeviceIDs: []string{"d1"}}); err == nil {
		t.Fatalf("expected DeleteUsers to abort when backup fails")
	}
	if _, err := svc.PushMasterToDevices(models.PushMasterToDevicesRequest{PINs: []string{"1001"}, DeviceIDs: []string{"d1"}, SyncInfo: true}); err == nil {
		t.Fatalf("expected PushMasterToDevices to abort when backup fails")
	}
	if _, err := svc.PullDevicesToMaster(models.PullDevicesToMasterRequest{DeviceIDs: []string{"d1"}, IncludeInfo: true}); err == nil {
		t.Fatalf("expected PullDevicesToMaster to abort when backup fails")
	}
	if _, err := svc.UpsertUser(models.UpsertUserRequest{
		PIN:        "1001",
		Name:       "张三",
		DeviceIDs:  []string{"d1"},
		Department: "研发部",
		WorkStatus: "active",
	}); err == nil {
		t.Fatalf("expected UpsertUser to abort when backup fails")
	}
	if prof, ok := st.LoadProfiles()["1001"]; ok && prof.Department == "研发部" {
		t.Fatalf("expected UpsertUser not to mutate user_profiles.json when pre-write backup fails, got %+v", prof)
	}
}

func TestMergeDeviceUsersPreservingFPOnFaceOnlyRefresh(t *testing.T) {
	prev := []models.DeviceUser{
		{
			PIN:       "1001",
			Name:      "张三",
			HasFace:   false,
			FPIndices: []int{0, 1},
			FPCount:   2,
			FPDigests: []models.FingerprintDigest{
				{FingerID: 0, Flag: 1, Digest: "aaa"},
				{FingerID: 1, Flag: 1, Digest: "bbb"},
			},
		},
	}
	fresh := []models.DeviceUser{
		{
			PIN:     "1001",
			Name:    "张三",
			HasFace: true,
			FPCount: 0,
		},
		{
			PIN:     "1002",
			Name:    "李四",
			HasFace: true,
			FPCount: 0,
		},
	}
	merged := mergeDeviceUsersPreservingFP(fresh, prev)
	if len(merged) != 2 {
		t.Fatalf("expected 2 users, got %d", len(merged))
	}
	if merged[0].FPCount != 2 || len(merged[0].FPDigests) != 2 || len(merged[0].FPIndices) != 2 {
		t.Fatalf("expected 1001 fingerprints preserved on includeFP=false refresh, got %+v", merged[0])
	}
	if !merged[0].HasFace {
		t.Fatalf("expected fresh HasFace=true to be kept")
	}
	if merged[1].FPCount != 0 {
		t.Fatalf("expected new user 1002 FPCount=0, got %d", merged[1].FPCount)
	}
}
