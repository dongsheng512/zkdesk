package exporter

import (
	"bytes"
	"encoding/binary"
	"hash/crc32"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/xuri/excelize/v2"
	"golang.org/x/text/encoding/simplifiedchinese"

	"zk_mac/internal/models"
)

func TestExportFormats(t *testing.T) {
	dir := t.TempDir()
	records := []models.AttendanceRecord{
		{
			DeviceID:    "230",
			DeviceName:  "考勤机 230",
			SensorID:    "30",
			PIN:         "103",
			Name:        "张三",
			Department:  "研发部",
			Timestamp:   "2026-11-22 08:51:13",
			VerifyMode:  15,
			VerifyLabel: "人脸",
			InOutMode:   0,
			InOutLabel:  "上班签到",
		},
	}

	xlsxPath := filepath.Join(dir, "out.xlsx")
	if err := ExportXLSX(xlsxPath, records); err != nil {
		t.Fatalf("ExportXLSX failed: %v", err)
	}
	f, err := excelize.OpenFile(xlsxPath)
	if err != nil {
		t.Fatalf("open xlsx failed: %v", err)
	}
	defer f.Close()
	val, err := f.GetCellValue("原始打卡流水", "C2")
	if err != nil || val != "研发部" {
		t.Fatalf("unexpected raw sheet dept cell C2=%q err=%v", val, err)
	}
	sumVal, err := f.GetCellValue("每日首末打卡", "D2")
	if err != nil || sumVal != "研发部" {
		t.Fatalf("unexpected summary sheet dept cell D2=%q err=%v", sumVal, err)
	}
	if panes, err := f.GetPanes("每日首末打卡"); err != nil || !panes.Freeze || panes.YSplit != 1 {
		t.Fatalf("expected summary sheet freeze pane YSplit=1, got %+v err=%v", panes, err)
	}
	if panes, err := f.GetPanes("原始打卡流水"); err != nil || !panes.Freeze || panes.YSplit != 1 {
		t.Fatalf("expected raw sheet freeze pane YSplit=1, got %+v err=%v", panes, err)
	}

	csvPath := filepath.Join(dir, "out.csv")
	if err := ExportCSV(csvPath, records); err != nil {
		t.Fatalf("ExportCSV failed: %v", err)
	}

	txtPath := filepath.Join(dir, "out.txt")
	if err := ExportZKTimeTXT(txtPath, records); err != nil {
		t.Fatalf("ExportZKTimeTXT failed: %v", err)
	}
	raw, err := os.ReadFile(txtPath)
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := simplifiedchinese.GBK.NewDecoder().Bytes(raw)
	if err != nil {
		t.Fatalf("gbk decode failed: %v", err)
	}
	if len(decoded) == 0 {
		t.Fatal("empty txt output")
	}
}

func TestNormalizeFaceJPEG(t *testing.T) {
	dir := t.TempDir()
	srcPath := filepath.Join(dir, "large.png")

	img := image.NewRGBA(image.Rect(0, 0, 1200, 900))
	for y := 0; y < 900; y++ {
		for x := 0; x < 1200; x++ {
			img.Set(x, y, color.RGBA{R: 120, G: 160, B: 200, A: 255})
		}
	}
	f, err := os.Create(srcPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := png.Encode(f, img); err != nil {
		t.Fatal(err)
	}
	_ = f.Close()

	out, err := NormalizeFaceJPEG(srcPath)
	if err != nil {
		t.Fatalf("NormalizeFaceJPEG failed: %v", err)
	}
	if len(out) < 4 || out[0] != 0xFF || out[1] != 0xD8 {
		t.Fatalf("output is not valid JPEG (len=%d)", len(out))
	}
}

func TestExportMasterUsersXLSX(t *testing.T) {
	dir := t.TempDir()
	outPath := filepath.Join(dir, "master.xlsx")
	users := []models.MasterUser{
		{
			PIN:        "908",
			Name:       "李四",
			Department: "技术部",
			WorkStatus: "active",
			Privilege:  14,
			Enabled:    true,
			Card:       "123456",
			Password:   "pwd",
			Fingerprints: []models.FingerprintTemplate{
				{FingerID: 0, Flag: 1, Template: "T0"},
				{FingerID: 2, Flag: 1, Template: "T2"},
			},
			UpdatedAt: "2026-11-22 18:00:00",
		},
	}
	if err := ExportMasterUsersXLSX(outPath, users, map[string]bool{"908": true}); err != nil {
		t.Fatalf("ExportMasterUsersXLSX failed: %v", err)
	}
	f, err := excelize.OpenFile(outPath)
	if err != nil {
		t.Fatalf("open master.xlsx failed: %v", err)
	}
	defer f.Close()
	if v, _ := f.GetCellValue("本地人员主库", "B2"); v != "李四" {
		t.Fatalf("expected B2=李四, got %q", v)
	}
	if v, _ := f.GetCellValue("本地人员主库", "K2"); v != "0,2" {
		t.Fatalf("expected K2=0,2 (fp slots), got %q", v)
	}
}

type bitWriter struct {
	buf      []byte
	cur      byte
	bitCount int
}

func (bw *bitWriter) writeBits(n int, val uint32) {
	for i := n - 1; i >= 0; i-- {
		bw.cur = (bw.cur << 1) | byte((val>>uint(i))&1)
		bw.bitCount++
		if bw.bitCount == 8 {
			bw.buf = append(bw.buf, bw.cur)
			bw.cur = 0
			bw.bitCount = 0
		}
	}
}

func (bw *bitWriter) bytes() []byte {
	if bw.bitCount > 0 {
		bw.buf = append(bw.buf, bw.cur<<uint(8-bw.bitCount))
		bw.bitCount = 0
		bw.cur = 0
	}
	return bw.buf
}

func TestDecodeLH5BoundsAndPreallocSafety(t *testing.T) {
	// Case 1: readPTLen single-symbol (n==0) with c=31 >= lh5NT(19)
	{
		var bw bitWriter
		bw.writeBits(16, 1) // blockSize = 1
		bw.writeBits(5, 0)  // pt n = 0
		bw.writeBits(5, 31) // invalid symbol index (>= 19)
		stream := make([]byte, 4)
		binary.LittleEndian.PutUint32(stream, 16)
		stream = append(stream, bw.bytes()...)
		if _, err := DecodeLH5(stream); err == nil {
			t.Fatalf("expected error for out-of-bounds PT single symbol, got nil")
		}
	}

	// Case 2: readCLen single-symbol (n==0) with c=511 >= lh5NC(510)
	{
		var bw bitWriter
		bw.writeBits(16, 1)  // blockSize = 1
		bw.writeBits(5, 0)   // pt n = 0
		bw.writeBits(5, 0)   // valid pt single symbol = 0
		bw.writeBits(9, 0)   // c n = 0
		bw.writeBits(9, 511) // invalid symbol index (>= 510)
		stream := make([]byte, 4)
		binary.LittleEndian.PutUint32(stream, 16)
		stream = append(stream, bw.bytes()...)
		if _, err := DecodeLH5(stream); err == nil {
			t.Fatalf("expected error for out-of-bounds C single symbol, got nil")
		}
	}

	// Case 3: Header declares 256 MiB with tiny truncated stream -> must error cleanly without OOM
	{
		stream := make([]byte, 8)
		binary.LittleEndian.PutUint32(stream[:4], lh5MaxOrigSize)
		if _, err := DecodeLH5(stream); err == nil {
			t.Fatalf("expected error for truncated 256MB stream, got nil")
		}
	}
}

func TestBuildDailySummaryNumericSort(t *testing.T) {
	recs := []models.AttendanceRecord{
		{PIN: "10", Name: "Ten", Timestamp: "2026-12-01 09:00:00"},
		{PIN: "2", Name: "Two", Timestamp: "2026-12-01 09:00:00"},
		{PIN: "A1", Name: "Alpha", Timestamp: "2026-12-01 09:00:00"},
		{PIN: "1", Name: "One", Timestamp: "2026-12-02 09:00:00"},
	}
	rows := BuildDailySummary(recs)
	if len(rows) != 4 {
		t.Fatalf("expected 4 rows, got %d", len(rows))
	}
	want := []string{"2026-12-02:1", "2026-12-01:2", "2026-12-01:10", "2026-12-01:A1"}
	for i, w := range want {
		got := rows[i].Date + ":" + rows[i].PIN
		if got != w {
			t.Fatalf("row[%d] = %q, want %q", i, got, w)
		}
	}
}

func TestNormalizeFaceJPEGRejectsOversizedDimensions(t *testing.T) {
	dir := t.TempDir()
	// Craft a minimal valid PNG header claiming 9000x9000 (triggers maxSrcEdge/maxSrcPixels guard before pixel decode).
	var buf bytes.Buffer
	buf.Write([]byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'})
	// IHDR chunk: length 13, type "IHDR", width=9000, height=9000, bitDepth=8, colorType=2, comp=0, filter=0, interlace=0
	ihdr := make([]byte, 13)
	binary.BigEndian.PutUint32(ihdr[0:4], 9000)
	binary.BigEndian.PutUint32(ihdr[4:8], 9000)
	ihdr[8] = 8
	ihdr[9] = 2
	var lenBuf [4]byte
	binary.BigEndian.PutUint32(lenBuf[:], 13)
	buf.Write(lenBuf[:])
	buf.WriteString("IHDR")
	buf.Write(ihdr)
	var crcBuf [4]byte
	crc := crc32.NewIEEE()
	crc.Write([]byte("IHDR"))
	crc.Write(ihdr)
	binary.BigEndian.PutUint32(crcBuf[:], crc.Sum32())
	buf.Write(crcBuf[:])

	p := filepath.Join(dir, "bomb.png")
	if err := os.WriteFile(p, buf.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	_, err := NormalizeFaceJPEG(p)
	if err == nil {
		t.Fatalf("expected error for oversized image, got nil")
	}
	if !strings.Contains(err.Error(), "分辨率过大") {
		t.Fatalf("expected resolution limit error, got: %v", err)
	}
}
