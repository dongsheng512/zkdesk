package store

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"zk_mac/internal/models"
)

// ValidateSafeSegment rejects empty values, path separators, traversal sequences (".."),
// and control characters so IDs/PINs can never escape their designated storage directory.
func ValidateSafeSegment(label, val string) error {
	v := strings.TrimSpace(val)
	if v == "" {
		return fmt.Errorf("%s不能为空", label)
	}
	if len(v) > 64 {
		return fmt.Errorf("%s长度不能超过 64 个字符", label)
	}
	if v == "." || v == ".." || strings.Contains(v, "..") {
		return fmt.Errorf("%s包含非法路径字符", label)
	}
	for _, r := range v {
		if r == '/' || r == '\\' || r < 0x20 || r == 0x7f {
			return fmt.Errorf("%s包含非法字符", label)
		}
	}
	return nil
}

func ValidateDeviceID(id string) error { return ValidateSafeSegment("设备 ID", id) }
func ValidatePIN(pin string) error     { return ValidateSafeSegment("工号", pin) }

func sanitizeBackupLabel(label string) string {
	label = strings.TrimSpace(label)
	if label == "" {
		return "snapshot"
	}
	var b strings.Builder
	for _, r := range label {
		switch {
		case (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '_' || r == '-':
			b.WriteRune(r)
		default:
			b.WriteByte('_')
		}
	}
	out := strings.Trim(b.String(), "_")
	if out == "" {
		return "snapshot"
	}
	if len(out) > 64 {
		out = out[:64]
	}
	return out
}

type faceEntry struct {
	path string
	size int64
}

type fileStamp struct {
	modUnixNano int64
	size        int64
}

func statFileStamp(path string) (fileStamp, bool) {
	fi, err := os.Stat(path)
	if err != nil || fi.IsDir() {
		return fileStamp{}, false
	}
	return fileStamp{modUnixNano: fi.ModTime().UnixNano(), size: fi.Size()}, true
}

func isArchiveSortedDesc(recs []models.AttendanceRecord) bool {
	for i := 1; i < len(recs); i++ {
		if recs[i-1].Timestamp < recs[i].Timestamp {
			return false
		}
	}
	return true
}

// Store manages local JSON persistence, face photo cache, and pre-write backups.
type Store struct {
	mu      sync.RWMutex
	dataDir string

	devicesLoaded bool
	devicesStamp  fileStamp
	devicesCache  []models.DeviceConfig

	statusesLoaded bool
	statusesStamp  fileStamp
	statusesCache  map[string]models.DeviceStatus

	snapshotsLoaded bool
	snapshotsStamp  fileStamp
	snapshotsCache  map[string]models.DeviceUserSnapshot

	lastLogsLoaded bool
	lastLogsStamp  fileStamp
	lastLogsCache  models.PullLogsResponse

	archiveLoaded bool
	archiveStamp  fileStamp
	archiveCache  attendanceArchiveFile
	archiveSorted bool

	opLogsLoaded bool
	opLogsStamp  fileStamp
	opLogsCache  []models.OperationLog

	profilesLoaded bool
	profilesStamp  fileStamp
	profilesCache  map[string]models.UserProfile

	masterLoaded bool
	masterStamp  fileStamp
	masterCache  masterUsersFile

	faceMu      sync.RWMutex
	faceIndexed bool
	faceDirs    []string
	faceIndex   map[string]map[string]faceEntry
}

func New(dataDir string) (*Store, error) {
	dirs := []string{
		dataDir,
		filepath.Join(dataDir, "faces"),
		filepath.Join(dataDir, "backups"),
		filepath.Join(dataDir, "cache"),
		filepath.Join(dataDir, "logs"),
	}
	for _, d := range dirs {
		if err := os.MkdirAll(d, 0o700); err != nil {
			return nil, err
		}
		_ = os.Chmod(d, 0o700)
	}
	s := &Store{dataDir: dataDir}
	if _, err := os.Stat(s.devicesPath()); os.IsNotExist(err) {
		if err := s.SaveDevices(defaultDevices()); err != nil {
			return nil, err
		}
	}
	// Tighten permissions on pre-existing sensitive files from earlier versions.
	for _, p := range []string{
		s.devicesPath(),
		s.MasterUsersPath(),
		s.MasterUsersPath() + ".bak",
		s.snapshotsPath(),
		s.statusesPath(),
		s.archiveLogsPath(),
		s.archiveLogsPath() + ".bak",
		s.opLogsPath(),
		s.profilesPath(),
	} {
		_ = os.Chmod(p, 0o600)
	}

	marker := filepath.Join(dataDir, "cache", ".mojibake_checked_v1")
	if _, err := os.Stat(marker); os.IsNotExist(err) {
		hasExistingData := false
		for _, p := range []string{s.MasterUsersPath(), s.snapshotsPath(), s.archiveLogsPath(), s.logsPath()} {
			if _, stErr := os.Stat(p); stErr == nil {
				hasExistingData = true
				break
			}
		}
		if hasExistingData {
			s.RepairMojibakeCache()
			_ = os.WriteFile(marker, []byte("1"), 0o600)
		}
	}
	return s, nil
}

func (s *Store) DataDir() string { return s.dataDir }
func (s *Store) FacesDir() string { return filepath.Join(s.dataDir, "faces") }
func (s *Store) BackupsDir() string { return filepath.Join(s.dataDir, "backups") }
func (s *Store) devicesPath() string { return filepath.Join(s.dataDir, "devices.json") }
func (s *Store) MasterUsersPath() string { return filepath.Join(s.dataDir, "master_users.json") }
func (s *Store) statusesPath() string { return filepath.Join(s.dataDir, "cache", "statuses.json") }
func (s *Store) snapshotsPath() string { return filepath.Join(s.dataDir, "cache", "user_snapshots.json") }
func (s *Store) logsPath() string { return filepath.Join(s.dataDir, "cache", "last_logs.json") }
func (s *Store) archiveLogsPath() string { return filepath.Join(s.dataDir, "cache", "attendance_archive.json") }
func (s *Store) opLogsPath() string { return filepath.Join(s.dataDir, "cache", "operation_logs.json") }
func (s *Store) profilesPath() string { return filepath.Join(s.dataDir, "cache", "user_profiles.json") }

func defaultDevices() []models.DeviceConfig {
	return []models.DeviceConfig{}
}

func syncDir(dir string) error {
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	return d.Sync()
}

func writeBytesAtomic(path string, data []byte) error {
	dir := filepath.Dir(path)
	f, err := os.CreateTemp(dir, filepath.Base(path)+".tmp-*")
	if err != nil {
		return err
	}
	tmp := f.Name()
	cleanup := func() {
		_ = os.Remove(tmp)
	}
	if err := f.Chmod(0o600); err != nil {
		_ = f.Close()
		cleanup()
		return err
	}
	if _, err := f.Write(data); err != nil {
		_ = f.Close()
		cleanup()
		return err
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		cleanup()
		return err
	}
	if err := f.Close(); err != nil {
		cleanup()
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		cleanup()
		return err
	}
	_ = syncDir(dir)
	return nil
}

func writeJSONAtomic(path string, v any) error {
	data, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	return writeBytesAtomic(path, data)
}

func writeJSONCompactAtomic(path string, v any) error {
	data, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return writeBytesAtomic(path, data)
}

// writeJSONDurable keeps a rolling .bak copy of the previous valid file before fsync + atomic rename.
func writeJSONDurable(path string, v any) error {
	if prev, err := os.ReadFile(path); err == nil && len(prev) > 2 && json.Valid(prev) {
		_ = writeBytesAtomic(path+".bak", prev)
	}
	return writeJSONAtomic(path, v)
}

// writeJSONCompactDurable keeps a rolling .bak copy of the previous valid file before compact atomic rename.
func writeJSONCompactDurable(path string, v any) error {
	if prev, err := os.ReadFile(path); err == nil && len(prev) > 2 && json.Valid(prev) {
		_ = writeBytesAtomic(path+".bak", prev)
	}
	return writeJSONCompactAtomic(path, v)
}

func readJSON(path string, dst any) error {
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	return json.Unmarshal(data, dst)
}

func cloneDevicesSlice(src []models.DeviceConfig) []models.DeviceConfig {
	if src == nil {
		return []models.DeviceConfig{}
	}
	out := make([]models.DeviceConfig, len(src))
	copy(out, src)
	return out
}

func (s *Store) LoadDevices() ([]models.DeviceConfig, error) {
	path := s.devicesPath()
	s.mu.RLock()
	stamp, ok := statFileStamp(path)
	if s.devicesLoaded && ok && stamp == s.devicesStamp {
		out := cloneDevicesSlice(s.devicesCache)
		s.mu.RUnlock()
		return out, nil
	}
	s.mu.RUnlock()

	s.mu.Lock()
	defer s.mu.Unlock()
	stamp, ok = statFileStamp(path)
	if s.devicesLoaded && ok && stamp == s.devicesStamp {
		return cloneDevicesSlice(s.devicesCache), nil
	}
	var list []models.DeviceConfig
	if err := readJSON(path, &list); err != nil {
		if os.IsNotExist(err) {
			return defaultDevices(), nil
		}
		return nil, err
	}
	if ok {
		s.devicesCache = cloneDevicesSlice(list)
		s.devicesStamp = stamp
		s.devicesLoaded = true
	}
	return list, nil
}

func (s *Store) SaveDevices(list []models.DeviceConfig) error {
	path := s.devicesPath()
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := writeJSONAtomic(path, list); err != nil {
		return err
	}
	if stamp, ok := statFileStamp(path); ok {
		s.devicesCache = cloneDevicesSlice(list)
		s.devicesStamp = stamp
		s.devicesLoaded = true
	} else {
		s.devicesLoaded = false
	}
	return nil
}

func cloneStatusesMap(src map[string]models.DeviceStatus) map[string]models.DeviceStatus {
	out := make(map[string]models.DeviceStatus, len(src))
	for k, v := range src {
		out[k] = v
	}
	return out
}

func (s *Store) loadStatusesLocked() map[string]models.DeviceStatus {
	path := s.statusesPath()
	stamp, ok := statFileStamp(path)
	if s.statusesLoaded && ok && stamp == s.statusesStamp {
		return s.statusesCache
	}
	m := map[string]models.DeviceStatus{}
	if err := readJSON(path, &m); err == nil && ok {
		s.statusesCache = m
		s.statusesStamp = stamp
		s.statusesLoaded = true
		return m
	}
	return m
}

func (s *Store) LoadStatuses() map[string]models.DeviceStatus {
	path := s.statusesPath()
	s.mu.RLock()
	stamp, ok := statFileStamp(path)
	if s.statusesLoaded && ok && stamp == s.statusesStamp {
		out := cloneStatusesMap(s.statusesCache)
		s.mu.RUnlock()
		return out
	}
	s.mu.RUnlock()

	s.mu.Lock()
	defer s.mu.Unlock()
	return cloneStatusesMap(s.loadStatusesLocked())
}

func (s *Store) SaveStatus(st models.DeviceStatus) error {
	path := s.statusesPath()
	s.mu.Lock()
	defer s.mu.Unlock()
	m := cloneStatusesMap(s.loadStatusesLocked())
	m[st.DeviceID] = st
	if err := writeJSONCompactAtomic(path, m); err != nil {
		return err
	}
	if stamp, ok := statFileStamp(path); ok {
		s.statusesCache = m
		s.statusesStamp = stamp
		s.statusesLoaded = true
	} else {
		s.statusesLoaded = false
	}
	return nil
}

// ResetAllConnectedStatuses marks every cached device status as disconnected in a single atomic write.
func (s *Store) ResetAllConnectedStatuses() (map[string]models.DeviceStatus, error) {
	path := s.statusesPath()
	s.mu.Lock()
	defer s.mu.Unlock()
	m := cloneStatusesMap(s.loadStatusesLocked())
	changed := false
	for id, st := range m {
		if st.Connected || st.Error != "" {
			st.Connected = false
			st.Error = ""
			m[id] = st
			changed = true
		}
	}
	if changed {
		if err := writeJSONCompactAtomic(path, m); err != nil {
			return m, err
		}
		if stamp, ok := statFileStamp(path); ok {
			s.statusesCache = m
			s.statusesStamp = stamp
			s.statusesLoaded = true
		} else {
			s.statusesLoaded = false
		}
	}
	return cloneStatusesMap(m), nil
}

func cloneDeviceUser(u models.DeviceUser) models.DeviceUser {
	if u.FPIndices != nil {
		fpIdx := make([]int, len(u.FPIndices))
		copy(fpIdx, u.FPIndices)
		u.FPIndices = fpIdx
	}
	if u.FPDigests != nil {
		digs := make([]models.FingerprintDigest, len(u.FPDigests))
		copy(digs, u.FPDigests)
		u.FPDigests = digs
	}
	return u
}

func cloneSnapshotsMap(src map[string]models.DeviceUserSnapshot) map[string]models.DeviceUserSnapshot {
	out := make(map[string]models.DeviceUserSnapshot, len(src))
	for k, v := range src {
		if v.Users != nil {
			users := make([]models.DeviceUser, len(v.Users))
			for i, u := range v.Users {
				users[i] = cloneDeviceUser(u)
			}
			v.Users = users
		}
		if v.FacePhotoPINs != nil {
			pins := make([]string, len(v.FacePhotoPINs))
			copy(pins, v.FacePhotoPINs)
			v.FacePhotoPINs = pins
		}
		out[k] = v
	}
	return out
}

func (s *Store) loadSnapshotsLocked() map[string]models.DeviceUserSnapshot {
	path := s.snapshotsPath()
	stamp, ok := statFileStamp(path)
	if s.snapshotsLoaded && ok && stamp == s.snapshotsStamp {
		return s.snapshotsCache
	}
	m := map[string]models.DeviceUserSnapshot{}
	if err := readJSON(path, &m); err == nil && ok {
		s.snapshotsCache = m
		s.snapshotsStamp = stamp
		s.snapshotsLoaded = true
		return m
	}
	return m
}

func (s *Store) LoadSnapshots() map[string]models.DeviceUserSnapshot {
	path := s.snapshotsPath()
	s.mu.RLock()
	stamp, ok := statFileStamp(path)
	if s.snapshotsLoaded && ok && stamp == s.snapshotsStamp {
		out := cloneSnapshotsMap(s.snapshotsCache)
		s.mu.RUnlock()
		return out
	}
	s.mu.RUnlock()

	s.mu.Lock()
	defer s.mu.Unlock()
	return cloneSnapshotsMap(s.loadSnapshotsLocked())
}

func (s *Store) SaveSnapshot(snap models.DeviceUserSnapshot) error {
	path := s.snapshotsPath()
	s.mu.Lock()
	defer s.mu.Unlock()
	m := cloneSnapshotsMap(s.loadSnapshotsLocked())
	m[snap.DeviceID] = snap
	if err := writeJSONCompactAtomic(path, m); err != nil {
		return err
	}
	if stamp, ok := statFileStamp(path); ok {
		s.snapshotsCache = m
		s.snapshotsStamp = stamp
		s.snapshotsLoaded = true
	} else {
		s.snapshotsLoaded = false
	}
	return nil
}

// DeleteDeviceCache removes orphaned status and snapshot entries for a deleted device.
func (s *Store) DeleteDeviceCache(deviceID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	statuses := cloneStatusesMap(s.loadStatusesLocked())
	if _, exists := statuses[deviceID]; exists {
		delete(statuses, deviceID)
		if err := writeJSONCompactAtomic(s.statusesPath(), statuses); err != nil {
			return err
		}
		if stamp, ok := statFileStamp(s.statusesPath()); ok {
			s.statusesCache = statuses
			s.statusesStamp = stamp
			s.statusesLoaded = true
		} else {
			s.statusesLoaded = false
		}
	}

	snaps := cloneSnapshotsMap(s.loadSnapshotsLocked())
	if _, exists := snaps[deviceID]; exists {
		delete(snaps, deviceID)
		if err := writeJSONCompactAtomic(s.snapshotsPath(), snaps); err != nil {
			return err
		}
		if stamp, ok := statFileStamp(s.snapshotsPath()); ok {
			s.snapshotsCache = snaps
			s.snapshotsStamp = stamp
			s.snapshotsLoaded = true
		} else {
			s.snapshotsLoaded = false
		}
	}
	return nil
}

func (s *Store) SaveLastLogs(resp models.PullLogsResponse) error {
	path := s.logsPath()
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := writeJSONCompactAtomic(path, resp); err != nil {
		return err
	}
	if stamp, ok := statFileStamp(path); ok {
		s.lastLogsCache = resp
		s.lastLogsStamp = stamp
		s.lastLogsLoaded = true
	} else {
		s.lastLogsLoaded = false
	}
	return nil
}

func cloneLastLogs(resp models.PullLogsResponse) models.PullLogsResponse {
	if resp.Records == nil {
		resp.Records = []models.AttendanceRecord{}
	} else {
		recs := make([]models.AttendanceRecord, len(resp.Records))
		copy(recs, resp.Records)
		resp.Records = recs
	}
	if resp.Summaries == nil {
		resp.Summaries = []models.PullLogsDeviceSummary{}
	} else {
		sums := make([]models.PullLogsDeviceSummary, len(resp.Summaries))
		copy(sums, resp.Summaries)
		resp.Summaries = sums
	}
	return resp
}

func (s *Store) LoadLastLogs() models.PullLogsResponse {
	path := s.logsPath()
	s.mu.RLock()
	stamp, ok := statFileStamp(path)
	if s.lastLogsLoaded && ok && stamp == s.lastLogsStamp {
		out := cloneLastLogs(s.lastLogsCache)
		s.mu.RUnlock()
		return out
	}
	s.mu.RUnlock()

	s.mu.Lock()
	defer s.mu.Unlock()
	stamp, ok = statFileStamp(path)
	if s.lastLogsLoaded && ok && stamp == s.lastLogsStamp {
		return cloneLastLogs(s.lastLogsCache)
	}
	var resp models.PullLogsResponse
	if err := readJSON(path, &resp); err == nil && ok {
		s.lastLogsCache = resp
		s.lastLogsStamp = stamp
		s.lastLogsLoaded = true
	}
	return cloneLastLogs(resp)
}

// DeviceFaceDir returns the cached face directory for a device (or "custom"/"master" for local uploads).
func (s *Store) DeviceFaceDir(deviceID string) string {
	if ValidateDeviceID(deviceID) != nil {
		deviceID = "custom"
	}
	dir := filepath.Join(s.FacesDir(), deviceID)
	_ = os.MkdirAll(dir, 0o700)
	return dir
}

func (s *Store) SaveFaceJPEG(deviceID, pin string, jpegBytes []byte) (string, error) {
	if err := ValidateDeviceID(deviceID); err != nil {
		return "", err
	}
	if err := ValidatePIN(pin); err != nil {
		return "", err
	}
	trimmedPIN := strings.TrimSpace(pin)
	dir := s.DeviceFaceDir(deviceID)
	dest := filepath.Join(dir, trimmedPIN+".jpg")
	if err := os.WriteFile(dest, jpegBytes, 0o600); err != nil {
		return "", err
	}

	s.faceMu.Lock()
	if s.faceIndexed && len(jpegBytes) > 0 {
		if s.faceIndex == nil {
			s.faceIndex = make(map[string]map[string]faceEntry)
		}
		byPIN, ok := s.faceIndex[deviceID]
		if !ok {
			byPIN = make(map[string]faceEntry)
			s.faceIndex[deviceID] = byPIN
			s.faceDirs = append(s.faceDirs, deviceID)
			sort.Strings(s.faceDirs)
		}
		byPIN[trimmedPIN] = faceEntry{path: dest, size: int64(len(jpegBytes))}
	}
	s.faceMu.Unlock()
	return dest, nil
}

// InvalidateFaceIndex clears the cached local face photo directory index so external
// directory writes (e.g. worker batch downloads) become visible on the next lookup.
func (s *Store) InvalidateFaceIndex() {
	s.faceMu.Lock()
	s.faceIndexed = false
	s.faceDirs = nil
	s.faceIndex = nil
	s.faceMu.Unlock()
}

func (s *Store) rebuildFaceIndexLocked() {
	facesDir := s.FacesDir()
	entries, err := os.ReadDir(facesDir)
	if err != nil {
		s.faceIndex = map[string]map[string]faceEntry{}
		s.faceDirs = nil
		s.faceIndexed = true
		return
	}

	dirs := make([]string, 0, len(entries))
	idx := make(map[string]map[string]faceEntry, len(entries))
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		devID := e.Name()
		if ValidateDeviceID(devID) != nil {
			continue
		}
		devDir := filepath.Join(facesDir, devID)
		subEntries, err := os.ReadDir(devDir)
		if err != nil {
			continue
		}
		byPIN := make(map[string]faceEntry, len(subEntries))
		for _, fe := range subEntries {
			if fe.IsDir() {
				continue
			}
			name := fe.Name()
			if !strings.HasSuffix(name, ".jpg") {
				continue
			}
			pin := strings.TrimSuffix(name, ".jpg")
			info, err := fe.Info()
			if err != nil || info.Size() <= 0 {
				continue
			}
			byPIN[pin] = faceEntry{path: filepath.Join(devDir, name), size: info.Size()}
		}
		dirs = append(dirs, devID)
		idx[devID] = byPIN
	}
	sort.Strings(dirs)
	s.faceDirs = dirs
	s.faceIndex = idx
	s.faceIndexed = true
}

func (s *Store) lookupLocalFaceLocked(pin string, preferredDevIDs ...string) (path string, sourceDev string, size int64) {
	if byPIN, ok := s.faceIndex["master"]; ok {
		if ent := byPIN[pin]; ent.size > 0 {
			return ent.path, "master", ent.size
		}
	}
	for i, devID := range preferredDevIDs {
		if devID == "" || devID == "master" || ValidateDeviceID(devID) != nil {
			continue
		}
		dup := false
		for j := 0; j < i; j++ {
			if preferredDevIDs[j] == devID {
				dup = true
				break
			}
		}
		if dup {
			continue
		}
		if byPIN, ok := s.faceIndex[devID]; ok {
			if ent := byPIN[pin]; ent.size > 0 {
				return ent.path, devID, ent.size
			}
		}
	}
	customAlready := false
	for _, id := range preferredDevIDs {
		if id == "custom" {
			customAlready = true
			break
		}
	}
	if !customAlready {
		if byPIN, ok := s.faceIndex["custom"]; ok {
			if ent := byPIN[pin]; ent.size > 0 {
				return ent.path, "custom", ent.size
			}
		}
	}
	for _, devID := range s.faceDirs {
		if devID == "master" || devID == "custom" {
			continue
		}
		seen := false
		for _, id := range preferredDevIDs {
			if id == devID {
				seen = true
				break
			}
		}
		if seen {
			continue
		}
		if byPIN, ok := s.faceIndex[devID]; ok {
			if ent := byPIN[pin]; ent.size > 0 {
				return ent.path, devID, ent.size
			}
		}
	}
	return "", "", 0
}

// FindLocalFace looks up a cached face JPEG for a PIN, preferring preferredDevID if specified.
func (s *Store) FindLocalFace(pin string, preferredDevIDs ...string) (path string, sourceDev string, size int64) {
	if ValidatePIN(pin) != nil {
		return "", "", 0
	}
	pin = strings.TrimSpace(pin)

	s.faceMu.RLock()
	if s.faceIndexed {
		path, sourceDev, size = s.lookupLocalFaceLocked(pin, preferredDevIDs...)
		s.faceMu.RUnlock()
		return
	}
	s.faceMu.RUnlock()

	s.faceMu.Lock()
	if !s.faceIndexed {
		s.rebuildFaceIndexLocked()
	}
	path, sourceDev, size = s.lookupLocalFaceLocked(pin, preferredDevIDs...)
	s.faceMu.Unlock()
	return
}

func ReadJPEGDataURL(path string) (string, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	return "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(raw), nil
}

// WriteBackup writes a timestamped JSON snapshot before destructive/sync operations.
func (s *Store) WriteBackup(label string, payload any) (string, error) {
	stamp := time.Now().Format("20060102_150405")
	name := fmt.Sprintf("%s_%s.json", stamp, sanitizeBackupLabel(label))
	dest := filepath.Join(s.BackupsDir(), name)
	if err := writeJSONAtomic(dest, payload); err != nil {
		return "", err
	}
	return dest, nil
}

// ==================== Persistent Attendance Archive ====================

type attendanceArchiveFile struct {
	UpdatedAt string                    `json:"updatedAt"`
	Records   []models.AttendanceRecord `json:"records"`
}

func attendanceKey(r models.AttendanceRecord) string {
	return r.DeviceID + "|" + r.PIN + "|" + r.Timestamp
}

func (s *Store) loadArchiveStrictLocked() (attendanceArchiveFile, error) {
	path := s.archiveLogsPath()
	stamp, ok := statFileStamp(path)
	if s.archiveLoaded && ok && stamp == s.archiveStamp {
		return s.archiveCache, nil
	}
	var cur attendanceArchiveFile
	readErr := readJSON(path, &cur)
	if readErr == nil && ok {
		s.archiveCache = cur
		s.archiveStamp = stamp
		s.archiveSorted = isArchiveSortedDesc(cur.Records)
		s.archiveLoaded = true
		return cur, nil
	}
	if !ok {
		if _, stErr := os.Stat(path); os.IsNotExist(stErr) {
			var bak attendanceArchiveFile
			if bakErr := readJSON(path+".bak", &bak); bakErr == nil {
				s.archiveLoaded = false
				return bak, nil
			} else if !os.IsNotExist(bakErr) {
				return attendanceArchiveFile{}, fmt.Errorf("本地累计考勤库备份文件损坏 (%s.bak): %w", filepath.Base(path), bakErr)
			}
			return attendanceArchiveFile{}, nil
		}
	}
	// Primary file exists but failed to parse: attempt automatic recovery from .bak.
	var bak attendanceArchiveFile
	if bakErr := readJSON(path+".bak", &bak); bakErr == nil {
		_ = os.Rename(path, fmt.Sprintf("%s.corrupt-%s", path, time.Now().Format("20060102_150405")))
		s.archiveLoaded = false
		return bak, nil
	}
	return attendanceArchiveFile{}, fmt.Errorf("本地累计考勤库文件损坏且无可用备份 (%s): %w", filepath.Base(path), readErr)
}

func (s *Store) loadArchiveLocked() attendanceArchiveFile {
	cur, _ := s.loadArchiveStrictLocked()
	return cur
}

func (s *Store) saveArchiveCacheLocked(cur attendanceArchiveFile, sorted bool) {
	if stamp, ok := statFileStamp(s.archiveLogsPath()); ok {
		s.archiveCache = cur
		s.archiveStamp = stamp
		s.archiveSorted = sorted
		s.archiveLoaded = true
	} else {
		s.archiveLoaded = false
	}
}

// ArchiveCount returns the total archived record count and last update timestamp in O(1) when cached.
func (s *Store) ArchiveCount() (int, string) {
	path := s.archiveLogsPath()
	s.mu.RLock()
	stamp, ok := statFileStamp(path)
	if s.archiveLoaded && ok && stamp == s.archiveStamp {
		n, upd := len(s.archiveCache.Records), s.archiveCache.UpdatedAt
		s.mu.RUnlock()
		return n, upd
	}
	s.mu.RUnlock()

	s.mu.Lock()
	defer s.mu.Unlock()
	cur := s.loadArchiveLocked()
	return len(cur.Records), cur.UpdatedAt
}

// MergeAttendanceArchive deduplicates and appends new records into the persistent archive.
// Returns (addedNewCount, totalArchiveCount, error).
func (s *Store) MergeAttendanceArchive(incoming []models.AttendanceRecord) (int, int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	cur, err := s.loadArchiveStrictLocked()
	if err != nil {
		return 0, 0, err
	}

	byKey := make(map[string]models.AttendanceRecord, len(cur.Records)+len(incoming))
	for _, r := range cur.Records {
		byKey[attendanceKey(r)] = r
	}
	added := 0
	for _, r := range incoming {
		r.Name = RepairZKName(r.Name)
		k := attendanceKey(r)
		if old, exists := byKey[k]; !exists {
			byKey[k] = r
			added++
		} else if (old.Name == "" || RepairZKName(old.Name) != old.Name) && r.Name != "" {
			byKey[k] = r
		}
	}

	merged := make([]models.AttendanceRecord, 0, len(byKey))
	for _, r := range byKey {
		merged = append(merged, r)
	}
	sort.Slice(merged, func(i, j int) bool {
		if merged[i].Timestamp != merged[j].Timestamp {
			return merged[i].Timestamp > merged[j].Timestamp
		}
		if merged[i].PIN != merged[j].PIN {
			return merged[i].PIN < merged[j].PIN
		}
		return merged[i].DeviceID < merged[j].DeviceID
	})

	cur.UpdatedAt = time.Now().Format("2006-01-02 15:04:05")
	cur.Records = merged
	if err := writeJSONCompactDurable(s.archiveLogsPath(), cur); err != nil {
		return 0, 0, err
	}
	s.saveArchiveCacheLocked(cur, true)
	return added, len(merged), nil
}

func queryArchiveSlice(cur attendanceArchiveFile, sorted bool, startDate, endDate string, deviceIDs []string) ([]models.AttendanceRecord, int, string) {
	startTS := startDate
	if len(startTS) == 10 {
		startTS += " 00:00:00"
	}
	endTS := endDate
	if len(endTS) == 10 {
		endTS += " 23:59:59"
	}

	var singleDev string
	var devFilter map[string]bool
	for _, id := range deviceIDs {
		if id == "" {
			continue
		}
		if singleDev == "" && devFilter == nil {
			singleDev = id
		} else {
			if devFilter == nil {
				devFilter = map[string]bool{singleDev: true}
				singleDev = ""
			}
			devFilter[id] = true
		}
	}

	recs := cur.Records
	lo, hi := 0, len(recs)
	if sorted && len(recs) > 0 {
		if startTS != "" {
			hi = sort.Search(len(recs), func(i int) bool {
				return recs[i].Timestamp < startTS
			})
		}
		if endTS != "" && hi > 0 {
			lo = sort.Search(hi, func(i int) bool {
				return recs[i].Timestamp <= endTS
			})
		}
		if lo >= hi {
			return []models.AttendanceRecord{}, len(recs), cur.UpdatedAt
		}
		sub := recs[lo:hi]
		if singleDev == "" && len(devFilter) == 0 {
			out := make([]models.AttendanceRecord, len(sub))
			copy(out, sub)
			return out, len(recs), cur.UpdatedAt
		}
		out := make([]models.AttendanceRecord, 0, len(sub)/2+1)
		for _, r := range sub {
			if singleDev != "" {
				if r.DeviceID != singleDev {
					continue
				}
			} else if !devFilter[r.DeviceID] {
				continue
			}
			out = append(out, r)
		}
		return out, len(recs), cur.UpdatedAt
	}

	out := make([]models.AttendanceRecord, 0)
	for _, r := range recs {
		if singleDev != "" {
			if r.DeviceID != singleDev {
				continue
			}
		} else if len(devFilter) > 0 && !devFilter[r.DeviceID] {
			continue
		}
		if startTS != "" && r.Timestamp < startTS {
			continue
		}
		if endTS != "" && r.Timestamp > endTS {
			continue
		}
		out = append(out, r)
	}
	return out, len(recs), cur.UpdatedAt
}

// QueryAttendanceArchive filters archived records by optional date range and device IDs.
func (s *Store) QueryAttendanceArchive(startDate, endDate string, deviceIDs []string) ([]models.AttendanceRecord, int, string) {
	path := s.archiveLogsPath()
	s.mu.RLock()
	stamp, ok := statFileStamp(path)
	if s.archiveLoaded && ok && stamp == s.archiveStamp {
		out, total, upd := queryArchiveSlice(s.archiveCache, s.archiveSorted, startDate, endDate, deviceIDs)
		s.mu.RUnlock()
		return out, total, upd
	}
	s.mu.RUnlock()

	s.mu.Lock()
	defer s.mu.Unlock()
	cur := s.loadArchiveLocked()
	return queryArchiveSlice(cur, s.archiveSorted, startDate, endDate, deviceIDs)
}

func computeArchiveOverview(cur attendanceArchiveFile) models.ArchiveOverviewResponse {
	resp := models.ArchiveOverviewResponse{
		TotalRecords: len(cur.Records),
		UpdatedAt:    cur.UpdatedAt,
		Devices:      []models.ArchiveDeviceStat{},
	}
	if len(cur.Records) == 0 {
		return resp
	}

	byDev := map[string]*models.ArchiveDeviceStat{}
	for _, r := range cur.Records {
		day := ""
		if len(r.Timestamp) >= 10 {
			day = r.Timestamp[:10]
		}
		if day != "" {
			if resp.EarliestDate == "" || day < resp.EarliestDate {
				resp.EarliestDate = day
			}
			if resp.LatestDate == "" || day > resp.LatestDate {
				resp.LatestDate = day
			}
		}
		st, ok := byDev[r.DeviceID]
		if !ok {
			st = &models.ArchiveDeviceStat{
				DeviceID:   r.DeviceID,
				DeviceName: r.DeviceName,
				SensorID:   r.SensorID,
			}
			byDev[r.DeviceID] = st
		}
		if st.DeviceName == "" && r.DeviceName != "" {
			st.DeviceName = r.DeviceName
		}
		if st.SensorID == "" && r.SensorID != "" {
			st.SensorID = r.SensorID
		}
		st.Count++
		if day != "" {
			if st.EarliestDate == "" || day < st.EarliestDate {
				st.EarliestDate = day
			}
			if st.LatestDate == "" || day > st.LatestDate {
				st.LatestDate = day
			}
		}
	}

	out := make([]models.ArchiveDeviceStat, 0, len(byDev))
	for _, st := range byDev {
		out = append(out, *st)
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].DeviceID < out[j].DeviceID
	})
	resp.Devices = out
	return resp
}

// GetAttendanceArchiveOverview aggregates per-device record counts and earliest/latest date coverage.
func (s *Store) GetAttendanceArchiveOverview() models.ArchiveOverviewResponse {
	path := s.archiveLogsPath()
	s.mu.RLock()
	stamp, ok := statFileStamp(path)
	if s.archiveLoaded && ok && stamp == s.archiveStamp {
		resp := computeArchiveOverview(s.archiveCache)
		s.mu.RUnlock()
		return resp
	}
	s.mu.RUnlock()

	s.mu.Lock()
	defer s.mu.Unlock()
	return computeArchiveOverview(s.loadArchiveLocked())
}

func matchPruneRecord(r models.AttendanceRecord, cutoffTS, deviceID string) bool {
	if deviceID != "" && r.DeviceID != deviceID {
		return false
	}
	return r.Timestamp != "" && r.Timestamp < cutoffTS
}

func computePrunePreview(cur attendanceArchiveFile, beforeDate, cutoffTS, deviceID string) models.PruneArchivePreview {
	prev := models.PruneArchivePreview{
		BeforeDate:  beforeDate,
		DeviceID:    deviceID,
		TotalBefore: len(cur.Records),
	}
	for _, r := range cur.Records {
		if matchPruneRecord(r, cutoffTS, deviceID) {
			prev.MatchCount++
			if len(r.Timestamp) >= 10 {
				day := r.Timestamp[:10]
				if prev.EarliestDate == "" || day < prev.EarliestDate {
					prev.EarliestDate = day
				}
				if prev.LatestDate == "" || day > prev.LatestDate {
					prev.LatestDate = day
				}
			}
		}
	}
	prev.RemainCount = prev.TotalBefore - prev.MatchCount
	return prev
}

// PreviewPruneAttendanceArchive computes how many local archived records fall strictly before beforeDate (YYYY-MM-DD).
func (s *Store) PreviewPruneAttendanceArchive(beforeDate, deviceID string) (models.PruneArchivePreview, error) {
	if len(beforeDate) != 10 {
		return models.PruneArchivePreview{}, fmt.Errorf("请选择有效的截止日期 (YYYY-MM-DD)")
	}
	cutoffTS := beforeDate + " 00:00:00"

	path := s.archiveLogsPath()
	s.mu.RLock()
	stamp, ok := statFileStamp(path)
	if s.archiveLoaded && ok && stamp == s.archiveStamp {
		prev := computePrunePreview(s.archiveCache, beforeDate, cutoffTS, deviceID)
		s.mu.RUnlock()
		return prev, nil
	}
	s.mu.RUnlock()

	s.mu.Lock()
	defer s.mu.Unlock()
	return computePrunePreview(s.loadArchiveLocked(), beforeDate, cutoffTS, deviceID), nil
}

// PruneAttendanceArchive removes records strictly before beforeDate (YYYY-MM-DD) from the local archive ONLY.
// Automatically backs up removed records to backups/ before rewriting local cache files.
func (s *Store) PruneAttendanceArchive(beforeDate, deviceID string) (models.PruneArchiveResponse, error) {
	if len(beforeDate) != 10 {
		return models.PruneArchiveResponse{}, fmt.Errorf("请选择有效的截止日期 (YYYY-MM-DD)")
	}
	cutoffTS := beforeDate + " 00:00:00"

	s.mu.Lock()
	defer s.mu.Unlock()

	cur, err := s.loadArchiveStrictLocked()
	if err != nil {
		return models.PruneArchiveResponse{}, err
	}

	removed := make([]models.AttendanceRecord, 0)
	kept := make([]models.AttendanceRecord, 0, len(cur.Records))
	for _, r := range cur.Records {
		if matchPruneRecord(r, cutoffTS, deviceID) {
			removed = append(removed, r)
		} else {
			kept = append(kept, r)
		}
	}

	resp := models.PruneArchiveResponse{
		BeforeDate:  beforeDate,
		DeviceID:    deviceID,
		Removed:     len(removed),
		RemainCount: len(kept),
	}
	if len(removed) == 0 {
		return resp, nil
	}

	// Mandatory safety backup of pruned records before modifying archive
	label := fmt.Sprintf("prune_archive_before_%s", sanitizeBackupLabel(beforeDate))
	if deviceID != "" {
		label += "_" + sanitizeBackupLabel(deviceID)
	}
	bakDest := filepath.Join(s.BackupsDir(), fmt.Sprintf("%s_%s.json", time.Now().Format("20060102_150405"), label))
	if err := writeJSONAtomic(bakDest, map[string]any{
		"beforeDate": beforeDate,
		"deviceId":   deviceID,
		"removed":    len(removed),
		"records":    removed,
	}); err != nil {
		return resp, fmt.Errorf("清理前自动备份失败，已中止清理: %w", err)
	}
	resp.BackupPath = bakDest

	cur.UpdatedAt = time.Now().Format("2006-01-02 15:04:05")
	cur.Records = kept
	if err := writeJSONCompactDurable(s.archiveLogsPath(), cur); err != nil {
		return resp, fmt.Errorf("写入清理后的本地累计库失败: %w", err)
	}
	s.saveArchiveCacheLocked(cur, isArchiveSortedDesc(kept))

	// Keep cached last_logs.json consistent so pruned records don't reappear on reload
	var last models.PullLogsResponse
	if err := readJSON(s.logsPath(), &last); err == nil && len(last.Records) > 0 {
		filtered := make([]models.AttendanceRecord, 0, len(last.Records))
		for _, r := range last.Records {
			if !matchPruneRecord(r, cutoffTS, deviceID) {
				filtered = append(filtered, r)
			}
		}
		last.Records = filtered
		last.Total = len(filtered)
		last.ArchiveTotal = len(kept)
		if err := writeJSONCompactAtomic(s.logsPath(), last); err == nil {
			if stamp, ok := statFileStamp(s.logsPath()); ok {
				s.lastLogsCache = last
				s.lastLogsStamp = stamp
				s.lastLogsLoaded = true
			} else {
				s.lastLogsLoaded = false
			}
		}
	}

	return resp, nil
}

// ==================== Persistent Operation Audit Logs ====================

const maxOperationLogs = 500

func cloneOpLogsSlice(src []models.OperationLog) []models.OperationLog {
	if src == nil {
		return []models.OperationLog{}
	}
	out := make([]models.OperationLog, len(src))
	copy(out, src)
	return out
}

func (s *Store) loadOpLogsLocked() []models.OperationLog {
	path := s.opLogsPath()
	stamp, ok := statFileStamp(path)
	if s.opLogsLoaded && ok && stamp == s.opLogsStamp {
		return s.opLogsCache
	}
	var logs []models.OperationLog
	if err := readJSON(path, &logs); err == nil && ok {
		s.opLogsCache = logs
		s.opLogsStamp = stamp
		s.opLogsLoaded = true
		return logs
	}
	return logs
}

func (s *Store) AppendOperationLog(entry models.OperationLog) error {
	path := s.opLogsPath()
	s.mu.Lock()
	defer s.mu.Unlock()

	logs := s.loadOpLogsLocked()

	if entry.ID == "" {
		entry.ID = fmt.Sprintf("%d", time.Now().UnixNano())
	}
	if entry.Timestamp == "" {
		entry.Timestamp = time.Now().Format("2006-01-02 15:04:05")
	}

	// Prepend newest first
	next := make([]models.OperationLog, 0, len(logs)+1)
	next = append(next, entry)
	next = append(next, logs...)
	if len(next) > maxOperationLogs {
		next = next[:maxOperationLogs]
	}
	if err := writeJSONCompactAtomic(path, next); err != nil {
		return err
	}
	if stamp, ok := statFileStamp(path); ok {
		s.opLogsCache = next
		s.opLogsStamp = stamp
		s.opLogsLoaded = true
	} else {
		s.opLogsLoaded = false
	}
	return nil
}

func (s *Store) LoadOperationLogs() []models.OperationLog {
	path := s.opLogsPath()
	s.mu.RLock()
	stamp, ok := statFileStamp(path)
	if s.opLogsLoaded && ok && stamp == s.opLogsStamp {
		out := cloneOpLogsSlice(s.opLogsCache)
		s.mu.RUnlock()
		return out
	}
	s.mu.RUnlock()

	s.mu.Lock()
	defer s.mu.Unlock()
	return cloneOpLogsSlice(s.loadOpLogsLocked())
}

func (s *Store) ClearOperationLogs() error {
	path := s.opLogsPath()
	s.mu.Lock()
	defer s.mu.Unlock()
	empty := []models.OperationLog{}
	if err := writeJSONCompactAtomic(path, empty); err != nil {
		return err
	}
	if stamp, ok := statFileStamp(path); ok {
		s.opLogsCache = empty
		s.opLogsStamp = stamp
		s.opLogsLoaded = true
	} else {
		s.opLogsLoaded = false
	}
	return nil
}

// ==================== Local HR User Profiles (Department & Status) ====================

func cloneProfilesMap(src map[string]models.UserProfile) map[string]models.UserProfile {
	out := make(map[string]models.UserProfile, len(src))
	for k, v := range src {
		out[k] = v
	}
	return out
}

func (s *Store) loadProfilesLocked() map[string]models.UserProfile {
	path := s.profilesPath()
	stamp, ok := statFileStamp(path)
	if s.profilesLoaded && ok && stamp == s.profilesStamp {
		return s.profilesCache
	}
	m := map[string]models.UserProfile{}
	if err := readJSON(path, &m); err == nil && ok {
		s.profilesCache = m
		s.profilesStamp = stamp
		s.profilesLoaded = true
		return m
	}
	return m
}

func (s *Store) LoadProfiles() map[string]models.UserProfile {
	path := s.profilesPath()
	s.mu.RLock()
	stamp, ok := statFileStamp(path)
	if s.profilesLoaded && ok && stamp == s.profilesStamp {
		out := cloneProfilesMap(s.profilesCache)
		s.mu.RUnlock()
		return out
	}
	s.mu.RUnlock()

	s.mu.Lock()
	defer s.mu.Unlock()
	return cloneProfilesMap(s.loadProfilesLocked())
}

func (s *Store) SaveProfile(p models.UserProfile) error {
	if p.PIN == "" {
		return nil
	}
	if err := ValidatePIN(p.PIN); err != nil {
		return err
	}
	path := s.profilesPath()
	s.mu.Lock()
	defer s.mu.Unlock()

	m := cloneProfilesMap(s.loadProfilesLocked())
	m[p.PIN] = p
	if err := writeJSONCompactAtomic(path, m); err != nil {
		return err
	}
	if stamp, ok := statFileStamp(path); ok {
		s.profilesCache = m
		s.profilesStamp = stamp
		s.profilesLoaded = true
	} else {
		s.profilesLoaded = false
	}
	return nil
}

func (s *Store) MergeProfiles(items []models.UserProfile) (int, error) {
	for _, it := range items {
		if it.PIN == "" {
			continue
		}
		if err := ValidatePIN(it.PIN); err != nil {
			return 0, err
		}
	}
	path := s.profilesPath()
	s.mu.Lock()
	defer s.mu.Unlock()

	m := cloneProfilesMap(s.loadProfilesLocked())
	count := 0
	for _, it := range items {
		if it.PIN == "" {
			continue
		}
		cur := m[it.PIN]
		cur.PIN = it.PIN
		if it.Department != "" {
			cur.Department = it.Department
		}
		if it.WorkStatus != "" {
			cur.WorkStatus = it.WorkStatus
		}
		if it.Note != "" {
			cur.Note = it.Note
		}
		m[it.PIN] = cur
		count++
	}
	if err := writeJSONCompactAtomic(path, m); err != nil {
		return count, err
	}
	if stamp, ok := statFileStamp(path); ok {
		s.profilesCache = m
		s.profilesStamp = stamp
		s.profilesLoaded = true
	} else {
		s.profilesLoaded = false
	}
	// Propagate imported HR metadata into existing master_users.json records
	if mf, ok := s.loadMasterUsersLocked(); ok && len(mf.Users) > 0 {
		changed := false
		now := time.Now().Format("2006-01-02 15:04:05")
		for _, it := range items {
			if mu, exists := mf.Users[it.PIN]; exists {
				if it.Department != "" {
					mu.Department = it.Department
				}
				if it.WorkStatus != "" {
					mu.WorkStatus = it.WorkStatus
				}
				if it.Note != "" {
					mu.Note = it.Note
				}
				mu.UpdatedAt = now
				mf.Users[it.PIN] = mu
				changed = true
			}
		}
		if changed {
			mf.UpdatedAt = now
			if err := writeJSONDurable(s.MasterUsersPath(), mf); err != nil {
				s.masterLoaded = false
				return count, fmt.Errorf("同步部门档案到人员主库失败: %w", err)
			}
			s.saveMasterCacheLocked(mf)
		}
	}
	return count, nil
}

// ==================== Authoritative Local Master Users (Durable Persistence) ====================

type masterUsersFile struct {
	Version   int                          `json:"version"`
	UpdatedAt string                       `json:"updatedAt"`
	Users     map[string]models.MasterUser `json:"users"`
}

func cloneMasterUsersMap(src map[string]models.MasterUser) map[string]models.MasterUser {
	out := make(map[string]models.MasterUser, len(src))
	for k, v := range src {
		if v.Fingerprints != nil {
			fps := make([]models.FingerprintTemplate, len(v.Fingerprints))
			copy(fps, v.Fingerprints)
			v.Fingerprints = fps
		}
		out[k] = v
	}
	return out
}

func (s *Store) saveMasterCacheLocked(mf masterUsersFile) {
	if stamp, ok := statFileStamp(s.MasterUsersPath()); ok {
		mfCopy := masterUsersFile{
			Version:   mf.Version,
			UpdatedAt: mf.UpdatedAt,
			Users:     cloneMasterUsersMap(mf.Users),
		}
		s.masterCache = mfCopy
		s.masterStamp = stamp
		s.masterLoaded = true
	} else {
		s.masterLoaded = false
	}
}

func (s *Store) loadMasterUsersLocked() (masterUsersFile, bool) {
	path := s.MasterUsersPath()
	stamp, ok := statFileStamp(path)
	if s.masterLoaded && ok && stamp == s.masterStamp {
		return masterUsersFile{
			Version:   s.masterCache.Version,
			UpdatedAt: s.masterCache.UpdatedAt,
			Users:     cloneMasterUsersMap(s.masterCache.Users),
		}, true
	}
	var f masterUsersFile
	readErr := readJSON(path, &f)
	if readErr == nil && f.Users != nil {
		if ok {
			s.masterCache = masterUsersFile{
				Version:   f.Version,
				UpdatedAt: f.UpdatedAt,
				Users:     cloneMasterUsersMap(f.Users),
			}
			s.masterStamp = stamp
			s.masterLoaded = true
		}
		return f, true
	}
	primaryExists := ok || (readErr != nil && !os.IsNotExist(readErr))
	if primaryExists && readErr == nil && f.Users == nil {
		readErr = fmt.Errorf("missing users field")
	}
	// Automatic fallback to rolling .bak if primary file is missing or corrupted
	var bak masterUsersFile
	if bakErr := readJSON(path+".bak", &bak); bakErr == nil && bak.Users != nil {
		if primaryExists {
			corruptPath := fmt.Sprintf("%s.corrupt-%s", path, time.Now().Format("20060102_150405"))
			if renErr := os.Rename(path, corruptPath); renErr != nil {
				log.Printf("WARN: 本地人员主库 %s 损坏（%v），保留损坏副本失败（%v），已从 .bak 回退加载", path, readErr, renErr)
			} else {
				log.Printf("WARN: 本地人员主库 %s 损坏（%v），已保留损坏现场至 %s 并从 .bak 回退加载", path, readErr, corruptPath)
			}
		}
		s.masterLoaded = false
		return bak, true
	} else if primaryExists {
		log.Printf("WARN: 本地人员主库 %s 损坏且无可用备份（primary=%v, bak=%v）", path, readErr, bakErr)
	}
	return masterUsersFile{
		Version: 1,
		Users:   map[string]models.MasterUser{},
	}, false
}

// LoadMasterUsers returns the authoritative local master user map and its last update timestamp.
func (s *Store) LoadMasterUsers() (map[string]models.MasterUser, string) {
	path := s.MasterUsersPath()
	s.mu.RLock()
	stamp, ok := statFileStamp(path)
	if s.masterLoaded && ok && stamp == s.masterStamp {
		out := cloneMasterUsersMap(s.masterCache.Users)
		upd := s.masterCache.UpdatedAt
		s.mu.RUnlock()
		return out, upd
	}
	s.mu.RUnlock()

	s.mu.Lock()
	defer s.mu.Unlock()
	f, _ := s.loadMasterUsersLocked()
	return cloneMasterUsersMap(f.Users), f.UpdatedAt
}

// SaveMasterUser atomically upserts a single user in master_users.json (fsync + rolling .bak).
func (s *Store) SaveMasterUser(u models.MasterUser) error {
	if err := ValidatePIN(u.PIN); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	f, _ := s.loadMasterUsersLocked()
	now := time.Now().Format("2006-01-02 15:04:05")
	u.UpdatedAt = now
	if u.WorkStatus == "" {
		u.WorkStatus = "active"
	}
	f.Version = 1
	f.UpdatedAt = now
	f.Users[u.PIN] = u
	if err := writeJSONDurable(s.MasterUsersPath(), f); err != nil {
		return err
	}
	s.saveMasterCacheLocked(f)
	// Keep legacy user_profiles.json synchronized for department/status compatibility
	if u.Department != "" || u.WorkStatus != "" || u.Note != "" {
		pm := cloneProfilesMap(s.loadProfilesLocked())
		pm[u.PIN] = models.UserProfile{
			PIN:        u.PIN,
			Department: u.Department,
			WorkStatus: u.WorkStatus,
			Note:       u.Note,
		}
		if err := writeJSONCompactAtomic(s.profilesPath(), pm); err == nil {
			if stamp, ok := statFileStamp(s.profilesPath()); ok {
				s.profilesCache = pm
				s.profilesStamp = stamp
				s.profilesLoaded = true
			} else {
				s.profilesLoaded = false
			}
		}
	}
	return nil
}

// SaveMasterUsersMap atomically persists the complete master user map (fsync + rolling .bak).
func (s *Store) SaveMasterUsersMap(users map[string]models.MasterUser) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	now := time.Now().Format("2006-01-02 15:04:05")
	clean := make(map[string]models.MasterUser, len(users))
	for pin, u := range users {
		if pin == "" {
			continue
		}
		if err := ValidatePIN(pin); err != nil {
			return err
		}
		u.PIN = pin
		if u.WorkStatus == "" {
			u.WorkStatus = "active"
		}
		if u.UpdatedAt == "" {
			u.UpdatedAt = now
		}
		clean[pin] = u
	}
	f := masterUsersFile{
		Version:   1,
		UpdatedAt: now,
		Users:     clean,
	}
	if err := writeJSONDurable(s.MasterUsersPath(), f); err != nil {
		return err
	}
	s.saveMasterCacheLocked(f)
	return nil
}

// DeleteMasterUser removes a user from master_users.json after saving a timestamped backup.
func (s *Store) DeleteMasterUser(pin string) (string, error) {
	if err := ValidatePIN(pin); err != nil {
		return "", err
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	f, _ := s.loadMasterUsersLocked()
	old, exists := f.Users[pin]
	if !exists {
		return "", nil
	}
	backupPath := filepath.Join(s.BackupsDir(), fmt.Sprintf("%s_delete_master_%s.json", time.Now().Format("20060102_150405"), sanitizeBackupLabel(pin)))
	if err := writeJSONAtomic(backupPath, old); err != nil {
		return "", fmt.Errorf("删除前自动备份失败，已中止删除: %w", err)
	}

	delete(f.Users, pin)
	f.Version = 1
	f.UpdatedAt = time.Now().Format("2006-01-02 15:04:05")
	if err := writeJSONDurable(s.MasterUsersPath(), f); err != nil {
		return backupPath, err
	}
	s.saveMasterCacheLocked(f)
	return backupPath, nil
}

// ExportMasterUsersBackup exports master_users.json cleanly to a user-selected path.
func (s *Store) ExportMasterUsersBackup(destPath string) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	f, _ := s.loadMasterUsersLocked()
	if err := writeJSONAtomic(destPath, f); err != nil {
		return 0, err
	}
	return len(f.Users), nil
}

// ImportMasterUsersBackup restores/replaces master_users.json from a backup file,
// creating a pre-restore safety snapshot first.
func (s *Store) ImportMasterUsersBackup(srcPath string) (int, string, error) {
	var incoming masterUsersFile
	if err := readJSON(srcPath, &incoming); err != nil {
		return 0, "", fmt.Errorf("无法读取人员备份文件: %w", err)
	}
	if len(incoming.Users) == 0 {
		return 0, "", fmt.Errorf("备份文件中没有人员数据")
	}
	for pin := range incoming.Users {
		if err := ValidatePIN(pin); err != nil {
			return 0, "", fmt.Errorf("备份文件包含非法工号: %w", err)
		}
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	cur, _ := s.loadMasterUsersLocked()
	preBackup := ""
	if len(cur.Users) > 0 {
		preBackup = filepath.Join(s.BackupsDir(), fmt.Sprintf("%s_pre_restore_master.json", time.Now().Format("20060102_150405")))
		if err := writeJSONAtomic(preBackup, cur); err != nil {
			return 0, "", fmt.Errorf("恢复前自动备份失败，已中止导入: %w", err)
		}
	}

	incoming.Version = 1
	incoming.UpdatedAt = time.Now().Format("2006-01-02 15:04:05")
	if err := writeJSONDurable(s.MasterUsersPath(), incoming); err != nil {
		return 0, preBackup, err
	}
	s.saveMasterCacheLocked(incoming)
	return len(incoming.Users), preBackup, nil
}
