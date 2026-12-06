package exporter

import (
	"fmt"
	"path/filepath"
	"testing"

	"zk_mac/internal/models"
)

func makeBenchRecords8K() []models.AttendanceRecord {
	records := make([]models.AttendanceRecord, 0, 8242)
	for i := 0; i < 8242; i++ {
		day := (i % 30) + 1
		pinIdx := i % 379
		hour := 8 + ((i / 379) % 10)
		records = append(records, models.AttendanceRecord{
			DeviceID:    fmt.Sprintf("%d", 101+(i%3)),
			DeviceName:  fmt.Sprintf("考勤机_%d", 101+(i%3)),
			SensorID:    fmt.Sprintf("%d", 10+(i%3)),
			PIN:         fmt.Sprintf("%d", 100+pinIdx),
			Name:        fmt.Sprintf("员工_%03d", pinIdx),
			Department:  fmt.Sprintf("部门_%d", pinIdx%6),
			Timestamp:   fmt.Sprintf("2026-11-%02d %02d:%02d:%02d", day, hour, i%60, (i*7)%60),
			VerifyMode:  15,
			VerifyLabel: "人脸",
			InOutMode:   i % 2,
			InOutLabel:  "上班签到",
		})
	}
	return records
}

func BenchmarkBuildDailySummary8K(b *testing.B) {
	records := makeBenchRecords8K()
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		rows := BuildDailySummary(records)
		if len(rows) == 0 {
			b.Fatal("empty daily summary")
		}
	}
}

func BenchmarkExportXLSX8K(b *testing.B) {
	records := makeBenchRecords8K()
	dir := b.TempDir()
	out := filepath.Join(dir, "bench.xlsx")
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if err := ExportXLSX(out, records); err != nil {
			b.Fatalf("ExportXLSX: %v", err)
		}
	}
}
