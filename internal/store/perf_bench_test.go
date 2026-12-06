package store

import (
	"fmt"
	"path/filepath"
	"testing"

	"zk_mac/internal/models"
)

func seedBenchStore(b *testing.B) (*Store, []string, []string) {
	b.Helper()
	dir := b.TempDir()
	st, err := New(dir)
	if err != nil {
		b.Fatalf("store.New: %v", err)
	}

	devIDs := []string{"230", "231", "232", "32", "22", "101", "102"}
	devs := make([]models.DeviceConfig, 0, len(devIDs))
	for i, id := range devIDs {
		devs = append(devs, models.DeviceConfig{
			ID:      id,
			Name:    "考勤机_" + id,
			IP:      fmt.Sprintf("172.21.11.%d", 100+i),
			Port:    4370,
			Enabled: true,
		})
	}
	if err := st.SaveDevices(devs); err != nil {
		b.Fatal(err)
	}

	masterUsers := make(map[string]models.MasterUser, 379)
	pins := make([]string, 0, 379)
	fakeJPEG := make([]byte, 4096)
	fakeJPEG[0], fakeJPEG[1] = 0xFF, 0xD8
	fakeJPEG[len(fakeJPEG)-2], fakeJPEG[len(fakeJPEG)-1] = 0xFF, 0xD9

	for i := 0; i < 379; i++ {
		pin := fmt.Sprintf("%d", 100+i)
		pins = append(pins, pin)
		masterUsers[pin] = models.MasterUser{
			PIN:        pin,
			Name:       fmt.Sprintf("员工_%03d", i),
			Department: fmt.Sprintf("部门_%d", i%6),
			WorkStatus: "active",
			Enabled:    true,
			Fingerprints: []models.FingerprintTemplate{
				{FingerID: 0, Flag: 1, Template: "TPL0_ABCDEFGHIJKLMNOPQRSTUVWXYZ_0123456789"},
			},
			UpdatedAt: "2026-12-05 15:00:00",
		}
		if i < 69 {
			dev := "master"
			if i%3 == 1 {
				dev = "101"
			} else if i%3 == 2 {
				dev = "230"
			}
			if _, err := st.SaveFaceJPEG(dev, pin, fakeJPEG); err != nil {
				b.Fatal(err)
			}
		}
	}
	if err := st.SaveMasterUsersMap(masterUsers); err != nil {
		b.Fatal(err)
	}

	records := make([]models.AttendanceRecord, 0, 8242)
	for i := 0; i < 8242; i++ {
		day := (i % 30) + 1
		hour := 8 + (i % 11)
		min := i % 60
		sec := (i * 7) % 60
		pin := pins[i%len(pins)]
		devID := devIDs[i%len(devIDs)]
		records = append(records, models.AttendanceRecord{
			DeviceID:    devID,
			DeviceName:  "考勤机_" + devID,
			SensorID:    devID,
			PIN:         pin,
			Name:        fmt.Sprintf("员工_%03d", i%379),
			Timestamp:   fmt.Sprintf("2026-11-%02d %02d:%02d:%02d", day, hour, min, sec),
			VerifyMode:  15,
			VerifyLabel: "人脸",
			InOutMode:   i % 2,
			InOutLabel:  "上班签到",
		})
	}
	if _, _, err := st.MergeAttendanceArchive(records); err != nil {
		b.Fatal(err)
	}
	// Ensure fresh New(dir) sees existing files on disk just like normal app usage.
	st2, err := New(filepath.Clean(dir))
	if err != nil {
		b.Fatal(err)
	}
	return st2, pins, devIDs
}

func BenchmarkFindLocalFace379Users(b *testing.B) {
	st, pins, devIDs := seedBenchStore(b)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		for _, pin := range pins {
			_, _, _ = st.FindLocalFace(pin, devIDs...)
		}
	}
}

func BenchmarkLoadMasterUsers(b *testing.B) {
	st, _, _ := seedBenchStore(b)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		m, _ := st.LoadMasterUsers()
		if len(m) != 379 {
			b.Fatalf("unexpected count: %d", len(m))
		}
	}
}

func BenchmarkQueryAttendanceArchiveDateRange(b *testing.B) {
	st, _, _ := seedBenchStore(b)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		recs, total, _ := st.QueryAttendanceArchive("2026-11-28", "2026-11-30", nil)
		if total != 8242 || len(recs) == 0 {
			b.Fatalf("unexpected query result: len=%d total=%d", len(recs), total)
		}
	}
}

func BenchmarkRepairZKName(b *testing.B) {
	names := []string{"叶大正", "陈树春", "胡梦婕", "Roy", "徐子依", "示例翀", "Ê¾ÀýÁ\u02c6"}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		for _, n := range names {
			_ = RepairZKName(n)
		}
	}
}
