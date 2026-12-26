package service

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"zk_mac/internal/exporter"
	"zk_mac/internal/models"
	"zk_mac/internal/store"
)

// ==================== User Matrix & Cross-Device Sync ====================

func (s *ZKService) GetUserMatrix() (models.UserMatrixResponse, error) {
	devs, err := s.store.LoadDevices()
	if err != nil {
		return models.UserMatrixResponse{}, err
	}
	enabled := make([]models.DeviceConfig, 0, len(devs))
	for _, d := range devs {
		if d.Enabled {
			enabled = append(enabled, d)
		}
	}
	return s.buildMatrix(enabled, s.store.LoadSnapshots()), nil
}

func (s *ZKService) RefreshUsers(deviceIDs []string, includeFP bool) (models.UserMatrixResponse, error) {
	allDevs, err := s.store.LoadDevices()
	if err != nil {
		return models.UserMatrixResponse{}, err
	}
	targetMap := map[string]bool{}
	for _, id := range deviceIDs {
		targetMap[id] = true
	}
	targets := make([]models.DeviceConfig, 0, len(allDevs))
	for _, d := range allDevs {
		if !d.Enabled {
			continue
		}
		if len(targetMap) == 0 || targetMap[d.ID] {
			targets = append(targets, d)
		}
	}
	if len(targets) == 0 {
		return models.UserMatrixResponse{}, errors.New("未选择有效设备")
	}
	if err := s.requireConnectedDevices(targets...); err != nil {
		return models.UserMatrixResponse{}, err
	}

	var prevSnaps map[string]models.DeviceUserSnapshot
	if !includeFP {
		prevSnaps = s.store.LoadSnapshots()
	}

	var devErrs []string
	for i, d := range targets {
		s.emitProgress("users", fmt.Sprintf("正在拉取 %s 员工与指纹信息...", d.Name), i+1, len(targets), false)
		ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
		params := deviceParams(d)
		params["include_fp"] = includeFP

		var resp struct {
			Users []struct {
				PIN       string `json:"pin"`
				Name      string `json:"name"`
				Password  string `json:"password"`
				Privilege int    `json:"privilege"`
				Enabled   bool   `json:"enabled"`
				Card      string `json:"card"`
				HasFace   bool   `json:"has_face"`
				FPIndices []int  `json:"fp_indices"`
				FPCount   int    `json:"fp_count"`
				FPDigests []struct {
					FingerID int    `json:"finger_id"`
					Flag     int    `json:"flag"`
					Digest   string `json:"digest"`
				} `json:"fp_digests"`
			} `json:"users"`
			FacePhotoPINs []string `json:"face_photo_pins"`
		}
		err := s.worker.Call(ctx, "list_users", params, &resp)
		cancel()
		if err != nil {
			devErrs = append(devErrs, fmt.Sprintf("%s: %v", d.Name, err))
			continue
		}
		users := make([]models.DeviceUser, 0, len(resp.Users))
		for _, u := range resp.Users {
			digests := make([]models.FingerprintDigest, 0, len(u.FPDigests))
			for _, fp := range u.FPDigests {
				digests = append(digests, models.FingerprintDigest{
					FingerID: fp.FingerID,
					Flag:     fp.Flag,
					Digest:   fp.Digest,
				})
			}
			users = append(users, models.DeviceUser{
				PIN:       u.PIN,
				Name:      u.Name,
				Password:  u.Password,
				Privilege: u.Privilege,
				Enabled:   u.Enabled,
				Card:      u.Card,
				HasFace:   u.HasFace,
				FPIndices: u.FPIndices,
				FPCount:   u.FPCount,
				FPDigests: digests,
			})
		}
		if !includeFP {
			if prevSnap, ok := prevSnaps[d.ID]; ok {
				users = mergeDeviceUsersPreservingFP(users, prevSnap.Users)
			}
		}
		if saveErr := s.store.SaveSnapshot(models.DeviceUserSnapshot{
			DeviceID:      d.ID,
			UpdatedAt:     time.Now().Format("2006-01-02 15:04:05"),
			Users:         users,
			FacePhotoPINs: resp.FacePhotoPINs,
		}); saveErr != nil {
			devErrs = append(devErrs, fmt.Sprintf("%s 保存本地缓存失败: %v", d.Name, saveErr))
		}
	}
	s.emitProgress("users", "员工列表刷新完成", len(targets), len(targets), true)

	matrix, err := s.GetUserMatrix()
	if err != nil {
		return matrix, err
	}
	if len(devErrs) > 0 {
		return matrix, fmt.Errorf("刷新考勤机名单失败：%s", strings.Join(devErrs, "；"))
	}
	return matrix, nil
}

func mergeDeviceUsersPreservingFP(fresh []models.DeviceUser, prev []models.DeviceUser) []models.DeviceUser {
	if len(prev) == 0 || len(fresh) == 0 {
		return fresh
	}
	prevByPIN := make(map[string]models.DeviceUser, len(prev))
	for _, u := range prev {
		prevByPIN[u.PIN] = u
	}
	out := make([]models.DeviceUser, len(fresh))
	for i, u := range fresh {
		if old, ok := prevByPIN[u.PIN]; ok {
			u.FPIndices = old.FPIndices
			u.FPCount = old.FPCount
			u.FPDigests = old.FPDigests
		}
		out[i] = u
	}
	return out
}

func (s *ZKService) buildMatrix(devs []models.DeviceConfig, snaps map[string]models.DeviceUserSnapshot) models.UserMatrixResponse {
	masterUsers, masterUpdatedAt := s.store.LoadMasterUsers()
	profiles := s.store.LoadProfiles()
	byPIN := map[string]*models.MergedUserRow{}
	lastUpdated := ""
	deptSet := map[string]bool{}

	devIDs := make([]string, 0, len(devs))
	hasSnapByDev := make(map[string]bool, len(devs))
	for _, d := range devs {
		devIDs = append(devIDs, d.ID)
		if snap, ok := snaps[d.ID]; ok {
			hasSnapByDev[d.ID] = true
			if snap.UpdatedAt > lastUpdated {
				lastUpdated = snap.UpdatedAt
			}
		}
	}

	// 1. Seed rows from authoritative Local Master DB
	for pin, mu := range masterUsers {
		dept := mu.Department
		workStatus := mu.WorkStatus
		note := mu.Note
		if prof, ok := profiles[pin]; ok {
			if dept == "" {
				dept = prof.Department
			}
			if workStatus == "" {
				workStatus = prof.WorkStatus
			}
			if note == "" {
				note = prof.Note
			}
		}
		if dept != "" {
			deptSet[dept] = true
		}
		if workStatus == "" {
			workStatus = "active"
		}
		fpIndices := make([]int, 0, len(mu.Fingerprints))
		for _, fp := range mu.Fingerprints {
			fpIndices = append(fpIndices, fp.FingerID)
		}
		sort.Ints(fpIndices)
		byPIN[pin] = &models.MergedUserRow{
			PIN:               pin,
			InMaster:          true,
			PrimaryName:       mu.Name,
			Department:        dept,
			WorkStatus:        workStatus,
			ProfileNote:       note,
			Privilege:         mu.Privilege,
			Enabled:           mu.Enabled,
			Card:              mu.Card,
			MasterPasswordSet: mu.Password != "",
			MasterFPCount:     len(mu.Fingerprints),
			MasterFPIndices:   fpIndices,
			MasterUpdatedAt:   mu.UpdatedAt,
			TotalDevices:      len(devs),
			Devices:           make(map[string]models.MatrixCell, len(devs)),
		}
	}

	// 2. Overlay device snapshots onto rows (and include device-only PINs not yet in local master)
	for _, d := range devs {
		snap, ok := snaps[d.ID]
		if !ok {
			continue
		}
		for _, u := range snap.Users {
			row, exists := byPIN[u.PIN]
			if !exists {
				prof := profiles[u.PIN]
				if prof.Department != "" {
					deptSet[prof.Department] = true
				}
				row = &models.MergedUserRow{
					PIN:          u.PIN,
					InMaster:     false,
					PrimaryName:  u.Name,
					Department:   prof.Department,
					WorkStatus:   prof.WorkStatus,
					ProfileNote:  prof.Note,
					Privilege:    u.Privilege,
					Enabled:      u.Enabled,
					Card:         u.Card,
					TotalDevices: len(devs),
					Devices:      make(map[string]models.MatrixCell, len(devs)),
				}
				byPIN[u.PIN] = row
			}
			if !row.InMaster {
				if row.PrimaryName == "" && u.Name != "" {
					row.PrimaryName = u.Name
				}
				if row.Card == "" && u.Card != "" {
					row.Card = u.Card
				}
			}
			row.Devices[d.ID] = models.MatrixCell{
				Present:   true,
				Name:      u.Name,
				Privilege: u.Privilege,
				Enabled:   u.Enabled,
				Card:      u.Card,
				HasFace:   u.HasFace,
				FPCount:   u.FPCount,
				FPDigests: u.FPDigests,
			}
		}
	}

	// 3. Compare EVERY device against the Local Master DB (Local <-> Device reconciliation)
	rows := make([]models.MergedUserRow, 0, len(byPIN))
	diffCount := 0
	pendingPushCount := 0
	pendingPullCount := 0
	resignedInDev := 0

	for _, row := range byPIN {
		if path, srcDev, _ := s.store.FindLocalFace(row.PIN, devIDs...); path != "" {
			row.HasLocalFace = true
			row.LocalFaceDevID = srcDev
		}

		present := 0
		pushDevs := 0
		pullDevs := 0
		resignedDevs := 0
		reasonSet := map[string]bool{}
		reasons := make([]string, 0)
		addReason := func(r string) {
			if !reasonSet[r] {
				reasonSet[r] = true
				reasons = append(reasons, r)
			}
		}

		// Precompute master fingerprint SHA-256 digests once per employee instead of
		// recomputing on every (employee x device) comparison.
		var masterFPDigests map[int]models.FingerprintDigest
		if row.InMaster && row.WorkStatus != "resigned" {
			if mFPs := masterUsers[row.PIN].Fingerprints; len(mFPs) > 0 {
				masterFPDigests = make(map[int]models.FingerprintDigest, len(mFPs))
				for _, fp := range mFPs {
					if fp.Template == "" {
						continue
					}
					masterFPDigests[fp.FingerID] = models.FingerprintDigest{
						FingerID: fp.FingerID,
						Flag:     fp.Flag,
						Digest:   fingerprintDigest(fp.Template),
					}
				}
			}
		}

		for _, d := range devs {
			cell, exists := row.Devices[d.ID]
			if exists && cell.Present {
				present++
			}
			if !hasSnapByDev[d.ID] {
				cell.SyncStatus = "no_snapshot"
				row.Devices[d.ID] = cell
				continue
			}

			if !row.InMaster {
				if cell.Present {
					if row.WorkStatus == "resigned" {
						cell.SyncStatus = "resigned_present"
						cell.DiffDetails = []string{"已离职仍在考勤机"}
						resignedDevs++
					} else {
						cell.SyncStatus = "need_pull"
						cell.DiffDetails = []string{"未入本地库"}
						pullDevs++
					}
				} else {
					cell.SyncStatus = "synced"
				}
				row.Devices[d.ID] = cell
				continue
			}

			if row.WorkStatus == "resigned" {
				if cell.Present {
					cell.SyncStatus = "resigned_present"
					cell.DiffDetails = []string{"已离职仍在考勤机"}
					resignedDevs++
				} else {
					cell.SyncStatus = "synced"
				}
				row.Devices[d.ID] = cell
				continue
			}

			// Active user in Local Master DB
			// Each attendance terminal maintains its own independent staff roster:
			// absence on a device is normal ("not_assigned"), NOT a sync error.
			if !cell.Present {
				cell.SyncStatus = "not_assigned"
				row.Devices[d.ID] = cell
				continue
			}

			pushDiffs := make([]string, 0)
			pullDiffs := make([]string, 0)

			if row.PrimaryName != "" && cell.Name != row.PrimaryName {
				pushDiffs = append(pushDiffs, "姓名待更新")
				addReason("姓名待下发")
			}
			if cell.Privilege != row.Privilege {
				pushDiffs = append(pushDiffs, "权限待更新")
				addReason("权限待下发")
			}
			if cell.Enabled != row.Enabled {
				pushDiffs = append(pushDiffs, "启用状态待更新")
				addReason("状态待下发")
			}
			if row.Card != "" && cell.Card != row.Card {
				pushDiffs = append(pushDiffs, "卡号待更新")
				addReason("卡号待下发")
			}
			if row.HasLocalFace && !cell.HasFace {
				pushDiffs = append(pushDiffs, "待下发人脸")
				addReason("人脸待下发")
			} else if !row.HasLocalFace && cell.HasFace {
				pullDiffs = append(pullDiffs, "机器有新人脸")
				addReason("机器有新人脸")
			}
			if needPushFP, needPullFP, pushFPMsg, pullFPMsg := compareFingerprintsPrecomputed(masterFPDigests, cell.FPDigests, row.MasterFPCount, cell.FPCount); needPushFP || needPullFP {
				if needPushFP {
					pushDiffs = append(pushDiffs, pushFPMsg)
					addReason("指纹待下发")
				}
				if needPullFP {
					pullDiffs = append(pullDiffs, pullFPMsg)
					addReason("机器有新指纹")
				}
			}

			switch {
			case len(pushDiffs) > 0 && len(pullDiffs) > 0:
				cell.SyncStatus = "both"
				cell.DiffDetails = append(pushDiffs, pullDiffs...)
				pushDevs++
				pullDevs++
			case len(pushDiffs) > 0:
				cell.SyncStatus = "need_push"
				cell.DiffDetails = pushDiffs
				pushDevs++
			case len(pullDiffs) > 0:
				cell.SyncStatus = "need_pull"
				cell.DiffDetails = pullDiffs
				pullDevs++
			default:
				cell.SyncStatus = "synced"
			}
			row.Devices[d.ID] = cell
		}

		row.PresentCount = present
		if !row.InMaster && pullDevs > 0 {
			addReason(fmt.Sprintf("仅在 %d 台考勤机（未入本地库）", pullDevs))
		}
		if resignedDevs > 0 {
			row.HasResignedInDev = true
			resignedInDev++
			addReason(fmt.Sprintf("已离职，仍在 %d 台设备", resignedDevs))
		}
		if pushDevs > 0 {
			row.HasPendingPush = true
			pendingPushCount++
		}
		if pullDevs > 0 {
			row.HasPendingPull = true
			pendingPullCount++
		}
		if len(reasons) > 0 || row.HasPendingPush || row.HasPendingPull || row.HasResignedInDev {
			row.HasDiff = true
			row.DiffReasons = reasons
			diffCount++
		}
		rows = append(rows, *row)
	}

	sort.Slice(rows, func(i, j int) bool {
		ni, ei := strconv.Atoi(rows[i].PIN)
		nj, ej := strconv.Atoi(rows[j].PIN)
		if ei == nil && ej == nil {
			return ni < nj
		}
		return rows[i].PIN < rows[j].PIN
	})

	depts := make([]string, 0, len(deptSet))
	for d := range deptSet {
		depts = append(depts, d)
	}
	sort.Strings(depts)

	return models.UserMatrixResponse{
		Devices:          devs,
		Rows:             rows,
		Departments:      depts,
		TotalUsers:       len(rows),
		MasterCount:      len(masterUsers),
		DiffUsers:        diffCount,
		PendingPushCount: pendingPushCount,
		PendingPullCount: pendingPullCount,
		ResignedInDev:    resignedInDev,
		LastUpdated:      lastUpdated,
		MasterUpdatedAt:  masterUpdatedAt,
		MasterFilePath:   s.store.MasterUsersPath(),
	}
}

// SaveMasterUser creates or updates an employee in the local master DB without modifying any hardware.
func (s *ZKService) SaveMasterUser(req models.SaveMasterUserRequest) (models.UserMatrixResponse, error) {
	req.PIN = strings.TrimSpace(req.PIN)
	req.Name = strings.TrimSpace(req.Name)
	if err := store.ValidatePIN(req.PIN); err != nil {
		return models.UserMatrixResponse{}, err
	}

	existingMap, _ := s.store.LoadMasterUsers()
	cur, existed := existingMap[req.PIN]

	card := strings.TrimSpace(req.Card)
	if card == "" && req.PreserveCardIfEmpty && existed {
		card = cur.Card
	}
	pwd := strings.TrimSpace(req.Password)
	if pwd == "" && req.PreservePwdIfEmpty && existed {
		pwd = cur.Password
	}
	status := strings.TrimSpace(req.WorkStatus)
	if status == "" {
		if existed && cur.WorkStatus != "" {
			status = cur.WorkStatus
		} else {
			status = "active"
		}
	}

	mu := models.MasterUser{
		PIN:          req.PIN,
		Name:         req.Name,
		Department:   strings.TrimSpace(req.Department),
		WorkStatus:   status,
		Privilege:    req.Privilege,
		Enabled:      req.Enabled,
		Card:         card,
		Password:     pwd,
		Note:         strings.TrimSpace(req.Note),
		Fingerprints: cur.Fingerprints, // Always preserve stored fingerprint templates
	}

	if req.LocalFaceFilePath != "" {
		norm, err := exporter.NormalizeFaceJPEG(req.LocalFaceFilePath)
		if err != nil {
			return models.UserMatrixResponse{}, fmt.Errorf("处理人脸照片失败: %w", err)
		}
		if _, err := s.store.SaveFaceJPEG("master", req.PIN, norm); err != nil {
			return models.UserMatrixResponse{}, fmt.Errorf("保存本地人脸照片失败: %w", err)
		}
	}

	if err := s.store.SaveMasterUser(mu); err != nil {
		return models.UserMatrixResponse{}, err
	}

	actionLabel := "新增本地员工"
	if existed {
		actionLabel = "编辑本地员工"
	}
	s.recordAudit(
		"save_master_user",
		actionLabel,
		fmt.Sprintf("%s (%s)", mu.Name, mu.PIN),
		fmt.Sprintf("部门=%s，状态=%s，权限=%d（已保存本地主库，未改动考勤机）", mu.Department, mu.WorkStatus, mu.Privilege),
		true,
		"",
		"",
	)
	return s.GetUserMatrix()
}

// DeleteMasterUser removes a user from the local master DB (keeping a backup in backups/).
func (s *ZKService) DeleteMasterUser(pin string) (models.UserMatrixResponse, error) {
	pin = strings.TrimSpace(pin)
	if err := store.ValidatePIN(pin); err != nil {
		return models.UserMatrixResponse{}, err
	}
	backupPath, err := s.store.DeleteMasterUser(pin)
	if err != nil {
		return models.UserMatrixResponse{}, err
	}
	s.recordAudit("delete_master_user", "删除本地主库员工", fmt.Sprintf("工号 %s", pin), "已从本地主库移除（不影响考勤机）", true, "", backupPath)
	return s.GetUserMatrix()
}

type pullBundleItem struct {
	PIN          string `json:"pin"`
	Name         string `json:"name"`
	Password     string `json:"password"`
	Privilege    int    `json:"privilege"`
	Enabled      bool   `json:"enabled"`
	Card         string `json:"card"`
	FaceBase64   string `json:"face_base64"`
	Fingerprints []struct {
		FingerID int    `json:"finger_id"`
		Flag     int    `json:"flag"`
		Template string `json:"template"`
	} `json:"fingerprints"`
}

type pulledDeviceBundle struct {
	devID   string
	bundles []pullBundleItem
}

type pullMergeStats struct {
	created       int
	updated       int
	fpsAbsorbed   int
	facesAbsorbed int
}

// mergePulledBundlesIntoMaster merges device-pulled records into the latest loaded
// masterUsers map without overwriting unrelated local edits made during the pull.
func (s *ZKService) mergePulledBundlesIntoMaster(
	latestUsers map[string]models.MasterUser,
	profiles map[string]models.UserProfile,
	pulled []pulledDeviceBundle,
	req models.PullDevicesToMasterRequest,
	now string,
) pullMergeStats {
	var stats pullMergeStats
	for _, devBatch := range pulled {
		for _, b := range devBatch.bundles {
			if b.PIN == "" {
				continue
			}
			cur, existed := latestUsers[b.PIN]
			if !existed {
				prof := profiles[b.PIN]
				status := prof.WorkStatus
				if status == "" {
					status = "active"
				}
				cur = models.MasterUser{
					PIN:        b.PIN,
					Name:       b.Name,
					Department: prof.Department,
					WorkStatus: status,
					Privilege:  b.Privilege,
					Enabled:    b.Enabled,
					Card:       b.Card,
					Password:   b.Password,
					Note:       prof.Note,
					UpdatedAt:  now,
				}
				stats.created++
			} else {
				if req.IncludeInfo {
					if req.OverwriteExistingInfo || cur.Name == "" {
						if b.Name != "" {
							cur.Name = b.Name
						}
					}
					if req.OverwriteExistingInfo {
						cur.Privilege = b.Privilege
						cur.Enabled = b.Enabled
					}
					if (req.OverwriteExistingInfo || cur.Card == "") && b.Card != "" {
						cur.Card = b.Card
					}
					if (req.OverwriteExistingInfo || cur.Password == "") && b.Password != "" {
						cur.Password = b.Password
					}
				}
				cur.UpdatedAt = now
				stats.updated++
			}

			if req.IncludeFP && len(b.Fingerprints) > 0 {
				fpByID := make(map[int]models.FingerprintTemplate, len(cur.Fingerprints)+len(b.Fingerprints))
				for _, fp := range cur.Fingerprints {
					fpByID[fp.FingerID] = fp
				}
				for _, fp := range b.Fingerprints {
					if fp.Template == "" {
						continue
					}
					if _, has := fpByID[fp.FingerID]; !has || req.OverwriteExistingInfo {
						if !has {
							stats.fpsAbsorbed++
						}
						fpByID[fp.FingerID] = models.FingerprintTemplate{
							FingerID: fp.FingerID,
							Flag:     fp.Flag,
							Template: fp.Template,
						}
					}
				}
				mergedFPs := make([]models.FingerprintTemplate, 0, len(fpByID))
				for _, fp := range fpByID {
					mergedFPs = append(mergedFPs, fp)
				}
				sort.Slice(mergedFPs, func(i, j int) bool { return mergedFPs[i].FingerID < mergedFPs[j].FingerID })
				cur.Fingerprints = mergedFPs
			}

			if req.IncludeFace && b.FaceBase64 != "" {
				if raw, err := base64.StdEncoding.DecodeString(b.FaceBase64); err == nil && len(raw) > 0 {
					_, _ = s.store.SaveFaceJPEG(devBatch.devID, b.PIN, raw)
					existingPath, srcDev, _ := s.store.FindLocalFace(b.PIN)
					if existingPath == "" || srcDev != "master" || req.OverwriteExistingInfo {
						if _, err := s.store.SaveFaceJPEG("master", b.PIN, raw); err == nil {
							stats.facesAbsorbed++
						}
					}
				}
			}

			latestUsers[b.PIN] = cur
		}
	}
	return stats
}

// PullDevicesToMaster reads users/fingerprints/faces from selected devices (strictly READ-ONLY on hardware)
// and merges them into the durable local master DB.
func (s *ZKService) PullDevicesToMaster(req models.PullDevicesToMasterRequest) (models.PullToMasterResponse, error) {
	if len(req.DeviceIDs) == 0 {
		return models.PullToMasterResponse{}, errors.New("请至少选择一台源考勤机")
	}
	if !req.IncludeInfo && !req.IncludeFP && !req.IncludeFace {
		return models.PullToMasterResponse{}, errors.New("请至少勾选一项要吸纳的内容")
	}
	if err := s.requireConnectedIDs(req.DeviceIDs...); err != nil {
		return models.PullToMasterResponse{}, err
	}

	initialUsers, _ := s.store.LoadMasterUsers()
	backupPath := ""
	if len(initialUsers) > 0 {
		var bakErr error
		backupPath, bakErr = s.store.WriteBackup("pre_pull_to_master", initialUsers)
		if bakErr != nil {
			return models.PullToMasterResponse{}, fmt.Errorf("吸纳前自动备份失败，已中止操作: %w", bakErr)
		}
	}

	resp := models.PullToMasterResponse{
		DeviceIDs:  req.DeviceIDs,
		BackupPath: backupPath,
	}
	processedSet := map[string]bool{}
	var pulledAll []pulledDeviceBundle
	now := time.Now().Format("2006-01-02 15:04:05")

	for devIdx, devID := range req.DeviceIDs {
		dev, err := s.findDevice(devID)
		if err != nil {
			resp.Errors = append(resp.Errors, devID+": "+err.Error())
			continue
		}
		s.emitProgress("pull_master", fmt.Sprintf("正在从 %s 读取员工数据到本地库 (%d/%d)...", dev.Name, devIdx+1, len(req.DeviceIDs)), devIdx+1, len(req.DeviceIDs), false)

		targetPINs := req.PINs
		if len(targetPINs) == 0 {
			listCtx, cancelList := context.WithTimeout(context.Background(), 60*time.Second)
			listParams := deviceParams(dev)
			listParams["include_fp"] = false
			var listResp struct {
				Users []struct {
					PIN string `json:"pin"`
				} `json:"users"`
			}
			listErr := s.worker.Call(listCtx, "list_users", listParams, &listResp)
			cancelList()
			if listErr != nil {
				resp.Errors = append(resp.Errors, fmt.Sprintf("%s: %v", dev.Name, listErr))
				continue
			}
			targetPINs = make([]string, 0, len(listResp.Users))
			for _, u := range listResp.Users {
				if u.PIN != "" {
					targetPINs = append(targetPINs, u.PIN)
				}
			}
		}
		if len(targetPINs) == 0 {
			continue
		}

		var devBundles []pullBundleItem
		devFailed := false
		pinChunks := chunkStrings(targetPINs, readBundleChunkSize)
		for cIdx, pinChunk := range pinChunks {
			ctx, cancel := context.WithTimeout(context.Background(), longReadHardTimeout)
			params := deviceParams(dev)
			params["pins"] = pinChunk
			params["include_fp"] = req.IncludeFP
			params["include_face"] = req.IncludeFace

			var bundleResp struct {
				Bundles []pullBundleItem `json:"bundles"`
			}
			err = s.worker.CallWithIdleTimeout(ctx, readBundleIdleTimeout, "read_user_bundle", params, &bundleResp, func(cur, total int, msg string) {
				s.emitProgress("pull_master", fmt.Sprintf("[%s 批 %d/%d] %s", dev.Name, cIdx+1, len(pinChunks), msg), cur, total, false)
			})
			cancel()
			if err != nil {
				resp.Errors = append(resp.Errors, fmt.Sprintf("%s: %v", dev.Name, err))
				devFailed = true
				break
			}
			devBundles = append(devBundles, bundleResp.Bundles...)
		}
		if devFailed {
			continue
		}

		for _, b := range devBundles {
			if b.PIN != "" {
				processedSet[b.PIN] = true
			}
		}
		pulledAll = append(pulledAll, pulledDeviceBundle{
			devID:   dev.ID,
			bundles: devBundles,
		})
	}

	// Re-read the latest masterUsers right before persisting to avoid lost updates
	// if the user edited/added/deleted local employees while device RPCs were running.
	latestUsers, _ := s.store.LoadMasterUsers()
	profiles := s.store.LoadProfiles()
	stats := s.mergePulledBundlesIntoMaster(latestUsers, profiles, pulledAll, req, now)
	resp.Created = stats.created
	resp.Updated = stats.updated
	resp.FPsAbsorbed = stats.fpsAbsorbed
	resp.FacesAbsorbed = stats.facesAbsorbed

	if len(req.PINs) > 0 {
		seenMissing := map[string]bool{}
		for _, want := range req.PINs {
			if want != "" && !processedSet[want] && !seenMissing[want] {
				seenMissing[want] = true
				resp.MissingPINs = append(resp.MissingPINs, want)
			}
		}
		if len(resp.MissingPINs) > 0 {
			resp.Errors = append(resp.Errors, fmt.Sprintf("以下工号在所选设备中未找到: %s", strings.Join(resp.MissingPINs, ", ")))
		}
	}

	resp.TotalProcessed = len(processedSet)
	if err := s.store.SaveMasterUsersMap(latestUsers); err != nil {
		return resp, fmt.Errorf("保存本地人员主库失败: %w", err)
	}

	s.recordAudit(
		"pull_to_master",
		"吸纳到本地主库",
		fmt.Sprintf("%d 台设备 → 本地主库", len(req.DeviceIDs)),
		fmt.Sprintf("处理 %d 人（新增 %d，更新 %d，新指纹 %d 枚，人脸 %d 张）", resp.TotalProcessed, resp.Created, resp.Updated, resp.FPsAbsorbed, resp.FacesAbsorbed),
		len(resp.Errors) == 0,
		strings.Join(resp.Errors, "；"),
		backupPath,
	)
	s.emitProgress("pull_master", fmt.Sprintf("本地主库吸纳完成：共处理 %d 人", resp.TotalProcessed), len(req.DeviceIDs), len(req.DeviceIDs), true)
	return resp, nil
}

const (
	writeBundleChunkSize   = 25
	readBundleChunkSize    = 40
	writeBundleIdleTimeout = 75 * time.Second
	readBundleIdleTimeout  = 90 * time.Second
	longReadHardTimeout    = 15 * time.Minute
)

func fingerprintDigest(tpl string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(tpl)))
	return hex.EncodeToString(sum[:])
}

func compareFingerprints(masterFPs []models.FingerprintTemplate, cellFPs []models.FingerprintDigest, masterCount, cellCount int) (needPush bool, needPull bool, pushMsg string, pullMsg string) {
	if len(cellFPs) == 0 {
		return compareFingerprintsPrecomputed(nil, cellFPs, masterCount, cellCount)
	}
	masterBySlot := make(map[int]models.FingerprintDigest, len(masterFPs))
	for _, fp := range masterFPs {
		if fp.Template == "" {
			continue
		}
		masterBySlot[fp.FingerID] = models.FingerprintDigest{
			FingerID: fp.FingerID,
			Flag:     fp.Flag,
			Digest:   fingerprintDigest(fp.Template),
		}
	}
	return compareFingerprintsPrecomputed(masterBySlot, cellFPs, masterCount, cellCount)
}

func compareFingerprintsPrecomputed(masterBySlot map[int]models.FingerprintDigest, cellFPs []models.FingerprintDigest, masterCount, cellCount int) (needPush bool, needPull bool, pushMsg string, pullMsg string) {
	if len(cellFPs) == 0 {
		if masterCount > cellCount {
			return true, false, fmt.Sprintf("待下发指纹(%d→%d)", masterCount, cellCount), ""
		}
		if cellCount > masterCount {
			return false, true, "", fmt.Sprintf("机器有新指纹(%d>%d)", cellCount, masterCount)
		}
		return false, false, "", ""
	}
	cellBySlot := make(map[int]models.FingerprintDigest, len(cellFPs))
	for _, fp := range cellFPs {
		cellBySlot[fp.FingerID] = fp
	}

	missingOnDev := 0
	changedSlot := 0
	for slot, mFP := range masterBySlot {
		cFP, ok := cellBySlot[slot]
		if !ok {
			missingOnDev++
			continue
		}
		if cFP.Digest != mFP.Digest || cFP.Flag != mFP.Flag {
			changedSlot++
		}
	}
	extraOnDev := 0
	for slot := range cellBySlot {
		if _, ok := masterBySlot[slot]; !ok {
			extraOnDev++
		}
	}

	if missingOnDev > 0 || changedSlot > 0 {
		needPush = true
		if changedSlot > 0 && missingOnDev == 0 {
			pushMsg = fmt.Sprintf("指纹模板/标志变化(%d处)", changedSlot)
		} else {
			pushMsg = fmt.Sprintf("待下发指纹(%d→%d)", len(masterBySlot), len(cellBySlot))
		}
	}
	if extraOnDev > 0 || (len(masterBySlot) == 0 && len(cellBySlot) > 0) {
		needPull = true
		pullMsg = fmt.Sprintf("机器有新指纹(%d>%d)", len(cellBySlot), len(masterBySlot))
	}
	return needPush, needPull, pushMsg, pullMsg
}

func chunkStrings(items []string, size int) [][]string {
	if len(items) == 0 {
		return nil
	}
	if size <= 0 || len(items) <= size {
		return [][]string{items}
	}
	chunks := make([][]string, 0, (len(items)+size-1)/size)
	for i := 0; i < len(items); i += size {
		end := i + size
		if end > len(items) {
			end = len(items)
		}
		chunks = append(chunks, items[i:end])
	}
	return chunks
}

func chunkUserBundles(bundles []map[string]any, size int) [][]map[string]any {
	if len(bundles) == 0 {
		return nil
	}
	if size <= 0 || len(bundles) <= size {
		return [][]map[string]any{bundles}
	}
	chunks := make([][]map[string]any, 0, (len(bundles)+size-1)/size)
	for start := 0; start < len(bundles); start += size {
		end := start + size
		if end > len(bundles) {
			end = len(bundles)
		}
		chunks = append(chunks, bundles[start:end])
	}
	return chunks
}

func computeWriteChunkTimeout(chunk []map[string]any, syncFace bool) time.Duration {
	timeout := 60*time.Second + time.Duration(len(chunk))*4*time.Second
	if syncFace {
		faceCount := 0
		for _, b := range chunk {
			if b64, _ := b["face_base64"].(string); b64 != "" {
				faceCount++
			}
		}
		timeout += time.Duration(faceCount) * 10 * time.Second
	}
	if timeout < 180*time.Second {
		return 180 * time.Second
	}
	return timeout
}

func (s *ZKService) writeBundlesChunked(
	taskName string,
	tDev models.DeviceConfig,
	bundles []map[string]any,
	syncInfo, syncFP, syncFace, preserveCard, preservePwd bool,
) models.SyncDeviceResult {
	if !s.isDeviceConnected(tDev.ID) {
		return models.SyncDeviceResult{
			DeviceID:   tDev.ID,
			DeviceName: tDev.Name,
			Success:    false,
			Error:      fmt.Sprintf("设备 %s (%s:%d) 连接已断开，请先重新连接", tDev.Name, tDev.IP, tDev.Port),
		}
	}

	chunks := chunkUserBundles(bundles, writeBundleChunkSize)
	allItems := make([]models.SyncUserItemResult, 0, len(bundles))
	allOK := true
	errUsers := 0
	offset := 0

	for chunkIdx, chunk := range chunks {
		wCtx, cancelW := context.WithTimeout(context.Background(), computeWriteChunkTimeout(chunk, syncFace))
		wParams := deviceParams(tDev)
		wParams["bundles"] = chunk
		wParams["sync_info"] = syncInfo
		wParams["sync_fp"] = syncFP
		wParams["sync_face"] = syncFace
		wParams["preserve_card_if_empty"] = preserveCard
		wParams["preserve_pwd_if_empty"] = preservePwd

		var wResp struct {
			Results []struct {
				PIN      string   `json:"pin"`
				InfoOK   bool     `json:"info_ok"`
				FPSynced int      `json:"fp_synced"`
				FaceOK   bool     `json:"face_ok"`
				Errors   []string `json:"errors"`
			} `json:"results"`
		}
		curOffset := offset
		err := s.worker.CallWithIdleTimeout(wCtx, writeBundleIdleTimeout, "write_user_bundle", wParams, &wResp, func(cur, _ int, msg string) {
			globalCur := curOffset + cur
			if globalCur <= 0 {
				globalCur = curOffset + 1
			}
			if globalCur > len(bundles) {
				globalCur = len(bundles)
			}
			s.emitProgress(taskName, fmt.Sprintf("[%s] %s（全局 %d/%d）", tDev.Name, msg, globalCur, len(bundles)), globalCur, len(bundles), false)
		})
		cancelW()
		if err != nil {
			errMsg := err.Error()
			if len(allItems) > 0 {
				errMsg = fmt.Sprintf("已写入前 %d/%d 人，第 %d 批失败：%s", len(allItems), len(bundles), chunkIdx+1, err.Error())
			}
			return models.SyncDeviceResult{
				DeviceID:   tDev.ID,
				DeviceName: tDev.Name,
				Success:    false,
				Error:      errMsg,
				Items:      allItems,
			}
		}

		for _, it := range wResp.Results {
			if len(it.Errors) > 0 {
				allOK = false
				errUsers++
			}
			allItems = append(allItems, models.SyncUserItemResult{
				PIN:      it.PIN,
				InfoOK:   it.InfoOK,
				FPSynced: it.FPSynced,
				FaceOK:   it.FaceOK,
				Errors:   it.Errors,
			})
		}
		offset += len(chunk)
	}

	res := models.SyncDeviceResult{
		DeviceID:   tDev.ID,
		DeviceName: tDev.Name,
		Success:    allOK,
		Items:      allItems,
	}
	if !allOK {
		okUsers := len(allItems) - errUsers
		res.Error = fmt.Sprintf("写入完成 %d/%d 人，其中 %d 人存在单项错误", okUsers, len(allItems), errUsers)
	}
	return res
}

// PushMasterToDevices pushes selected users from the local master DB to selected attendance terminals.
func (s *ZKService) PushMasterToDevices(req models.PushMasterToDevicesRequest) (models.SyncUsersResponse, error) {
	if len(req.PINs) == 0 {
		return models.SyncUsersResponse{}, errors.New("请至少选择一名要下发的员工")
	}
	if len(req.DeviceIDs) == 0 {
		return models.SyncUsersResponse{}, errors.New("请至少选择一台目标考勤机")
	}
	if err := s.requireConnectedIDs(req.DeviceIDs...); err != nil {
		return models.SyncUsersResponse{}, err
	}

	masterUsers, _ := s.store.LoadMasterUsers()
	allDevs, _ := s.store.LoadDevices()
	devIDs := make([]string, 0, len(allDevs))
	for _, d := range allDevs {
		devIDs = append(devIDs, d.ID)
	}

	bundles := make([]map[string]any, 0, len(req.PINs))
	for _, pin := range req.PINs {
		mu, ok := masterUsers[pin]
		if !ok {
			continue
		}
		fps := make([]map[string]any, 0, len(mu.Fingerprints))
		if req.SyncFP {
			for _, fp := range mu.Fingerprints {
				if fp.Template == "" {
					continue
				}
				fps = append(fps, map[string]any{
					"finger_id": fp.FingerID,
					"flag":      fp.Flag,
					"template":  fp.Template,
				})
			}
		}
		faceB64 := ""
		if req.SyncFace {
			if p, _, _ := s.store.FindLocalFace(pin, devIDs...); p != "" {
				if raw, err := os.ReadFile(p); err == nil && len(raw) > 0 {
					faceB64 = base64.StdEncoding.EncodeToString(raw)
				}
			}
		}
		bundles = append(bundles, map[string]any{
			"pin":          mu.PIN,
			"name":         mu.Name,
			"password":     mu.Password,
			"privilege":    mu.Privilege,
			"enabled":      mu.Enabled,
			"card":         mu.Card,
			"fingerprints": fps,
			"face_base64":  faceB64,
		})
	}
	if len(bundles) == 0 {
		return models.SyncUsersResponse{}, errors.New("所选工号均不在本地主库中，请先吸纳或保存到本地主库")
	}

	backupPath, bakErr := s.store.WriteBackup("push_master_to_devices", map[string]any{
		"request": req,
		"count":   len(bundles),
	})
	if bakErr != nil {
		return models.SyncUsersResponse{}, fmt.Errorf("下发前自动备份失败，已中止操作: %w", bakErr)
	}

	resp := models.SyncUsersResponse{
		SourceDeviceID: "master",
		RequestedPINs:  len(req.PINs),
		ReadBundles:    len(bundles),
		BackupPath:     backupPath,
		Results:        make([]models.SyncDeviceResult, 0, len(req.DeviceIDs)),
	}

	for i, targetID := range req.DeviceIDs {
		tDev, err := s.findDevice(targetID)
		if err != nil {
			resp.Results = append(resp.Results, models.SyncDeviceResult{DeviceID: targetID, Success: false, Error: err.Error()})
			continue
		}
		s.emitProgress("push_master", fmt.Sprintf("正在下发 %d 人到 %s (%d/%d)...", len(bundles), tDev.Name, i+1, len(req.DeviceIDs)), 1, len(bundles), false)

		devRes := s.writeBundlesChunked(
			"push_master",
			tDev,
			bundles,
			req.SyncInfo,
			req.SyncFP,
			req.SyncFace,
			req.PreserveCardIfEmpty,
			req.PreservePwdIfEmpty,
		)
		resp.Results = append(resp.Results, devRes)
	}

	allSyncOK := true
	var details []string
	for _, r := range resp.Results {
		if !r.Success {
			allSyncOK = false
			details = append(details, fmt.Sprintf("%s: %s", r.DeviceName, r.Error))
		} else {
			details = append(details, fmt.Sprintf("%s: 成功 %d 人", r.DeviceName, len(r.Items)))
		}
	}
	s.recordAudit(
		"push_master",
		"本地库下发考勤机",
		fmt.Sprintf("本地主库 → %d 台设备", len(resp.Results)),
		fmt.Sprintf("下发 %d 人（信息=%v 指纹=%v 人脸=%v）", len(bundles), req.SyncInfo, req.SyncFP, req.SyncFace),
		allSyncOK,
		strings.Join(details, "；"),
		backupPath,
	)
	s.emitProgress("push_master", "本地库下发完成", len(req.DeviceIDs), len(req.DeviceIDs), true)
	return resp, nil
}

// ExportMasterUsersBackup opens a native Save dialog to back up master_users.json.
func (s *ZKService) ExportMasterUsersBackup() (models.MasterBackupResponse, error) {
	if s.app == nil {
		return models.MasterBackupResponse{}, errors.New("应用上下文未就绪")
	}
	defaultName := fmt.Sprintf("zk_master_users_%s.json", time.Now().Format("20060102_1504"))
	dest, err := s.app.Dialog.SaveFile().
		SetMessage("备份本地人员主库（含部门、在职状态与指纹模板）").
		SetFilename(defaultName).
		AddFilter("JSON 备份文件", "*.json").
		PromptForSingleSelection()
	if err != nil || dest == "" {
		return models.MasterBackupResponse{}, err
	}
	cnt, err := s.store.ExportMasterUsersBackup(dest)
	if err != nil {
		return models.MasterBackupResponse{}, err
	}
	s.recordAudit("backup_master", "备份本地人员库", filepath.Base(dest), fmt.Sprintf("已导出 %d 名员工主库档案", cnt), true, "", dest)
	return models.MasterBackupResponse{FilePath: dest, UserCount: cnt}, nil
}

// ExportMasterUsersExcel opens a native Save dialog to export the local master directory to Excel (.xlsx).
func (s *ZKService) ExportMasterUsersExcel() (models.MasterBackupResponse, error) {
	if s.app == nil {
		return models.MasterBackupResponse{}, errors.New("应用上下文未就绪")
	}
	masterUsers, _ := s.store.LoadMasterUsers()
	if len(masterUsers) == 0 {
		return models.MasterBackupResponse{}, errors.New("本地人员主库为空，无法导出")
	}
	defaultName := fmt.Sprintf("本地人员花名册_%s.xlsx", time.Now().Format("20060102_1504"))
	dest, err := s.app.Dialog.SaveFile().
		SetMessage("导出本地人员主库花名册 (Excel)").
		SetFilename(defaultName).
		AddFilter("Excel 工作簿", "*.xlsx").
		PromptForSingleSelection()
	if err != nil || dest == "" {
		return models.MasterBackupResponse{}, err
	}
	allDevs, _ := s.store.LoadDevices()
	devIDs := make([]string, 0, len(allDevs))
	for _, d := range allDevs {
		devIDs = append(devIDs, d.ID)
	}
	list := make([]models.MasterUser, 0, len(masterUsers))
	hasFace := make(map[string]bool, len(masterUsers))
	for _, u := range masterUsers {
		list = append(list, u)
		if p, _, _ := s.store.FindLocalFace(u.PIN, devIDs...); p != "" {
			hasFace[u.PIN] = true
		}
	}
	if err := exporter.ExportMasterUsersXLSX(dest, list, hasFace); err != nil {
		return models.MasterBackupResponse{}, err
	}
	s.recordAudit("export_master_xlsx", "导出本地花名册", filepath.Base(dest), fmt.Sprintf("已导出 %d 名员工到 Excel", len(list)), true, "", dest)
	return models.MasterBackupResponse{FilePath: dest, UserCount: len(list)}, nil
}

// ImportMasterUsersBackup restores master_users.json from a JSON backup (saving a pre-restore backup first).
func (s *ZKService) ImportMasterUsersBackup() (models.MasterBackupResponse, error) {
	if s.app == nil {
		return models.MasterBackupResponse{}, errors.New("应用上下文未就绪")
	}
	src, err := s.app.Dialog.OpenFile().
		SetTitle("选择本地人员主库备份文件 (.json)").
		AddFilter("JSON 备份文件", "*.json").
		PromptForSingleSelection()
	if err != nil || src == "" {
		return models.MasterBackupResponse{}, err
	}
	cnt, preBak, err := s.store.ImportMasterUsersBackup(src)
	if err != nil {
		return models.MasterBackupResponse{}, err
	}
	s.recordAudit("restore_master", "恢复本地人员库", filepath.Base(src), fmt.Sprintf("已恢复 %d 名员工主库档案", cnt), true, "", preBak)
	return models.MasterBackupResponse{FilePath: src, UserCount: cnt, BackupPath: preBak}, nil
}
