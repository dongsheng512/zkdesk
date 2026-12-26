package store

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"zk_mac/internal/models"
)

func TestStoreMasterPINValidationAndSafeBackupPath(t *testing.T) {
	s, err := New(t.TempDir())
	if err != nil {
		t.Fatalf("New store: %v", err)
	}

	badPINs := []string{"", "../evil", "a/b", `a\b`, "bad\x00pin", strings.Repeat("1", 65)}
	for _, pin := range badPINs {
		if err := s.SaveMasterUser(models.MasterUser{PIN: pin, Name: "Test"}); err == nil {
			t.Fatalf("SaveMasterUser(%q) expected error, got nil", pin)
		}
		if err := s.SaveMasterUsersMap(map[string]models.MasterUser{pin: {PIN: pin}}); pin != "" && err == nil {
			t.Fatalf("SaveMasterUsersMap(%q) expected error, got nil", pin)
		}
		if _, err := s.DeleteMasterUser(pin); err == nil {
			t.Fatalf("DeleteMasterUser(%q) expected error, got nil", pin)
		}
	}

	if err := s.SaveMasterUser(models.MasterUser{PIN: "1001", Name: "张三"}); err != nil {
		t.Fatalf("SaveMasterUser valid: %v", err)
	}
	bakPath, err := s.DeleteMasterUser("1001")
	if err != nil {
		t.Fatalf("DeleteMasterUser valid: %v", err)
	}
	if !strings.HasPrefix(bakPath, s.BackupsDir()+string(filepath.Separator)) {
		t.Fatalf("expected backup inside %s, got %s", s.BackupsDir(), bakPath)
	}
	if _, err := os.Stat(bakPath); err != nil {
		t.Fatalf("expected backup file to exist: %v", err)
	}
}

func TestStoreAttendanceArchiveCorruptProtectionAndRecovery(t *testing.T) {
	s, err := New(t.TempDir())
	if err != nil {
		t.Fatalf("New store: %v", err)
	}

	rec1 := models.AttendanceRecord{DeviceID: "d1", PIN: "1001", Timestamp: "2026-12-01 08:30:00"}
	rec2 := models.AttendanceRecord{DeviceID: "d1", PIN: "1002", Timestamp: "2026-12-02 09:00:00"}
	rec3 := models.AttendanceRecord{DeviceID: "d1", PIN: "1003", Timestamp: "2026-12-03 09:10:00"}

	if added, total, err := s.MergeAttendanceArchive([]models.AttendanceRecord{rec1}); err != nil || added != 1 || total != 1 {
		t.Fatalf("first merge: added=%d total=%d err=%v", added, total, err)
	}
	// Second merge writes .bak containing rec1 before updating primary to rec1+rec2
	if added, total, err := s.MergeAttendanceArchive([]models.AttendanceRecord{rec2}); err != nil || added != 1 || total != 2 {
		t.Fatalf("second merge: added=%d total=%d err=%v", added, total, err)
	}

	// Corrupt primary file while .bak (rec1) is valid -> automatic recovery + quarantine
	if err := os.WriteFile(s.archiveLogsPath(), []byte("{corrupt json"), 0o600); err != nil {
		t.Fatalf("write corrupt primary: %v", err)
	}
	if added, total, err := s.MergeAttendanceArchive([]models.AttendanceRecord{rec3}); err != nil || added != 1 || total != 2 {
		t.Fatalf("recovery merge from .bak failed: added=%d total=%d err=%v", added, total, err)
	}

	// Corrupt both primary and .bak -> MergeAttendanceArchive and PruneAttendanceArchive must refuse overwrite
	if err := os.WriteFile(s.archiveLogsPath(), []byte("{corrupt primary"), 0o600); err != nil {
		t.Fatalf("corrupt primary: %v", err)
	}
	if err := os.WriteFile(s.archiveLogsPath()+".bak", []byte("{corrupt bak"), 0o600); err != nil {
		t.Fatalf("corrupt bak: %v", err)
	}
	if _, _, err := s.MergeAttendanceArchive([]models.AttendanceRecord{rec2}); err == nil {
		t.Fatalf("expected MergeAttendanceArchive error when primary and .bak are corrupt")
	}
	if _, err := s.PruneAttendanceArchive("2026-12-10", ""); err == nil {
		t.Fatalf("expected PruneAttendanceArchive error when primary and .bak are corrupt")
	}
	raw, err := os.ReadFile(s.archiveLogsPath())
	if err != nil || string(raw) != "{corrupt primary" {
		t.Fatalf("corrupt primary should not have been overwritten, got %q err=%v", string(raw), err)
	}
}

func TestStoreImportBackupAndProfilePINValidation(t *testing.T) {
	s, err := New(t.TempDir())
	if err != nil {
		t.Fatalf("New store: %v", err)
	}

	if err := s.SaveProfile(models.UserProfile{PIN: "../bad", Department: "X"}); err == nil {
		t.Fatalf("SaveProfile should reject invalid PIN")
	}
	if _, err := s.MergeProfiles([]models.UserProfile{{PIN: "a/b", Department: "X"}}); err == nil {
		t.Fatalf("MergeProfiles should reject invalid PIN")
	}

	// Backup file containing invalid PIN key must be rejected before modifying master_users.json
	badBak := filepath.Join(t.TempDir(), "bad_master.json")
	if err := os.WriteFile(badBak, []byte(`{"version":1,"users":{"../evil":{"pin":"../evil","name":"Bad"}}}`), 0o600); err != nil {
		t.Fatalf("WriteFile badBak: %v", err)
	}
	if _, _, err := s.ImportMasterUsersBackup(badBak); err == nil {
		t.Fatalf("ImportMasterUsersBackup should reject invalid PIN key")
	}

	// Valid import should fail closed if pre-restore backup cannot be written
	if err := s.SaveMasterUser(models.MasterUser{PIN: "1001", Name: "张三"}); err != nil {
		t.Fatalf("SaveMasterUser: %v", err)
	}
	goodBak := filepath.Join(t.TempDir(), "good_master.json")
	if err := os.WriteFile(goodBak, []byte(`{"version":1,"users":{"1002":{"pin":"1002","name":"李四"}}}`), 0o600); err != nil {
		t.Fatalf("WriteFile goodBak: %v", err)
	}
	if err := os.RemoveAll(s.BackupsDir()); err != nil {
		t.Fatalf("RemoveAll backups: %v", err)
	}
	if err := os.WriteFile(s.BackupsDir(), []byte("blocked"), 0o600); err != nil {
		t.Fatalf("WriteFile backups blocker: %v", err)
	}
	if _, _, err := s.ImportMasterUsersBackup(goodBak); err == nil {
		t.Fatalf("ImportMasterUsersBackup should fail closed when pre-restore backup cannot be written")
	}
	if _, err := s.DeleteMasterUser("1001"); err == nil {
		t.Fatalf("DeleteMasterUser should fail closed when pre-delete backup cannot be written")
	}
}

func TestStorePruneSanitizesDeviceIDAndNoTempLeftovers(t *testing.T) {
	s, err := New(t.TempDir())
	if err != nil {
		t.Fatalf("New store: %v", err)
	}
	evilID := "../../escape"
	rec := models.AttendanceRecord{DeviceID: evilID, PIN: "1001", Timestamp: "2020-01-01 08:00:00"}
	if _, _, err := s.MergeAttendanceArchive([]models.AttendanceRecord{rec}); err != nil {
		t.Fatalf("MergeAttendanceArchive: %v", err)
	}
	resp, err := s.PruneAttendanceArchive("2025-01-01", evilID)
	if err != nil {
		t.Fatalf("PruneAttendanceArchive: %v", err)
	}
	if resp.Removed != 1 {
		t.Fatalf("expected Removed=1, got %d", resp.Removed)
	}
	if filepath.Dir(resp.BackupPath) != s.BackupsDir() {
		t.Fatalf("backup path escaped BackupsDir: %s", resp.BackupPath)
	}
	if _, err := os.Stat(resp.BackupPath); err != nil {
		t.Fatalf("expected backup file to exist: %v", err)
	}

	// Ensure no leftover .tmp-* files in dataDir, cache, or backups.
	for _, dir := range []string{s.DataDir(), filepath.Join(s.DataDir(), "cache"), s.BackupsDir()} {
		entries, err := os.ReadDir(dir)
		if err != nil {
			t.Fatal(err)
		}
		for _, e := range entries {
			if strings.Contains(e.Name(), ".tmp-") {
				t.Fatalf("found leftover temp file %s in %s", e.Name(), dir)
			}
		}
	}
}

func TestStoreMasterCorruptPreservesCopyAndFallsBackToBak(t *testing.T) {
	s, err := New(t.TempDir())
	if err != nil {
		t.Fatalf("New store: %v", err)
	}
	if err := s.SaveMasterUser(models.MasterUser{PIN: "1001", Name: "张三"}); err != nil {
		t.Fatalf("SaveMasterUser 1: %v", err)
	}
	// Second write creates .bak containing 1001.
	if err := s.SaveMasterUser(models.MasterUser{PIN: "1002", Name: "李四"}); err != nil {
		t.Fatalf("SaveMasterUser 2: %v", err)
	}

	// Corrupt primary master_users.json.
	if err := os.WriteFile(s.MasterUsersPath(), []byte("{corrupt master"), 0o600); err != nil {
		t.Fatalf("corrupt master: %v", err)
	}

	users, _ := s.LoadMasterUsers()
	if _, ok := users["1001"]; !ok {
		t.Fatalf("expected fallback to .bak containing 1001, got %v", users)
	}

	entries, err := os.ReadDir(s.DataDir())
	if err != nil {
		t.Fatal(err)
	}
	foundCorrupt := false
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), "master_users.json.corrupt-") {
			foundCorrupt = true
			break
		}
	}
	if !foundCorrupt {
		t.Fatalf("expected master_users.json.corrupt-* evidence file to be preserved")
	}
}

func TestStoreCloneSnapshotsAndMasterDeepCopy(t *testing.T) {
	s, err := New(t.TempDir())
	if err != nil {
		t.Fatalf("New store: %v", err)
	}

	if err := s.SaveSnapshot(models.DeviceUserSnapshot{
		DeviceID:      "d1",
		FacePhotoPINs: []string{"1001"},
		Users: []models.DeviceUser{
			{
				PIN:       "1001",
				Name:      "张三",
				FPIndices: []int{0, 2},
				FPDigests: []models.FingerprintDigest{{FingerID: 0, Flag: 1, Digest: "abc"}},
			},
		},
	}); err != nil {
		t.Fatalf("SaveSnapshot: %v", err)
	}

	snaps := s.LoadSnapshots()
	snaps["d1"].FacePhotoPINs[0] = "MUTATED"
	snaps["d1"].Users[0].Name = "MUTATED"
	snaps["d1"].Users[0].FPIndices[0] = 99
	snaps["d1"].Users[0].FPDigests[0].Digest = "MUTATED"

	snaps2 := s.LoadSnapshots()
	if snaps2["d1"].FacePhotoPINs[0] != "1001" {
		t.Fatalf("FacePhotoPINs cache mutated: %v", snaps2["d1"].FacePhotoPINs)
	}
	if snaps2["d1"].Users[0].Name != "张三" || snaps2["d1"].Users[0].FPIndices[0] != 0 || snaps2["d1"].Users[0].FPDigests[0].Digest != "abc" {
		t.Fatalf("Snapshot inner slices mutated: %+v", snaps2["d1"].Users[0])
	}

	if err := s.SaveMasterUser(models.MasterUser{
		PIN:  "1001",
		Name: "张三",
		Fingerprints: []models.FingerprintTemplate{
			{FingerID: 1, Flag: 1, Template: "T1"},
		},
	}); err != nil {
		t.Fatalf("SaveMasterUser: %v", err)
	}
	mu, _ := s.LoadMasterUsers()
	mu["1001"].Fingerprints[0].Template = "MUTATED"

	mu2, _ := s.LoadMasterUsers()
	if mu2["1001"].Fingerprints[0].Template != "T1" {
		t.Fatalf("MasterUser Fingerprints cache mutated: %+v", mu2["1001"].Fingerprints)
	}
}
