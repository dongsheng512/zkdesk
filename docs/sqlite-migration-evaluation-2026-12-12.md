# ZKDesk 考勤累计库迁移 SQLite 可行性与实施方案评估

- **评估日期**：2026-12-12
- **代码基线**：`19cd443` + 第一/二轮代码审查修复后工作区
- **关联审查项**：M-05（累计库全量读写扩展性不足）、M-06（非主库关键缓存损坏风险）
- **当前状态**：仅完成评估归档，暂未实施代码迁移

---

## 1. 总体结论

**建议迁移（高性价比、低接入风险）**，但具体落地时机取决于数据留存周期：

| 使用场景 | 建议 |
| :--- | :--- |
| 长期累计保存 **半年～数年** 考勤记录（约 15 万～100 万条） | **强烈建议迁移**，收益显著，且可一次性关闭 M-05 与 M-06 |
| 固定每月清理本地库，长期控制在 **2～3 万条以内** | **可暂缓**，现有内存缓存 + 二分检索已满足日常性能 |

核心优势在于**架构收敛度极高**：整个项目对考勤累计库的读写 **100% 收敛在 `Store` 的 6 个公开方法内**，迁移后无需改动 `ZKService` 接口签名、Wails 绑定与前端视图逻辑。

---

## 2. 规模估算与量化对比

以当前典型规模（379 名员工 × 7 台考勤机，每人每天 2～4 次有效打卡）估算：
- **1 个月**：约 `8,000 ~ 25,000` 条记录（JSON 约 `2 ~ 6 MB`）
- **1 年**：约 `200,000 ~ 350,000` 条记录（JSON 约 `50 ~ 90 MB`）
- **3 年**：约 `600,000 ~ 1,000,000` 条记录（JSON 约 `150 ~ 260 MB`）

| 维度 | 当前单文件 JSON（`attendance_archive.json`） | 迁移 SQLite（WAL 模式） |
| :--- | :--- | :--- |
| **增量合并写入** | 每次拉取无论新增多少条，均需全量构建去重 Map + 全量排序 + 重写整文件 + 写 `.bak`；**30 万条时单次落盘耗时 2～5s，内存峰值翻倍（400+ MB）** | 单事务 `INSERT ... ON CONFLICT DO UPDATE`，**30 万条库中新增数百条耗时 < 5ms**，仅写入增量页 |
| **冷启动与内存占用** | 首次查询/拉取需反序列化整个 JSON 并常驻内存缓存 | 按日期/设备索引按需查询，**常驻内存降至几 MB** |
| **统计与清理** | `ArchiveCount`、`Overview`、`PrunePreview` 需遍历全量切片 | 原生 `SELECT COUNT/MIN/MAX GROUP BY` 与索引范围 `DELETE`，毫秒级 |
| **崩溃与损坏防护** | 整文件重写依赖 `.bak` 兜底，极端情况下仍有双坏风险 | 原生 ACID 事务 + WAL，断电或强杀进程不破坏历史库 |

---

## 3. 关键技术选型：必须使用纯 Go `modernc.org/sqlite`

- [`build/windows/Taskfile.yml`](../build/windows/Taskfile.yml#L31) 中 Windows 便携版是在 macOS 上通过 `CGO_ENABLED=0` 交叉编译生成的。
- 若使用 `mattn/go-sqlite3`（强依赖 CGO / C 编译器），会破坏无 Docker 的跨平台交叉编译流程。
- **`modernc.org/sqlite`** 为纯 Go 实现，macOS (`arm64`/`amd64`) 与 Windows (`amd64`) 均可在 `CGO_ENABLED=0` 下零配置编译。
- **体积代价**：主二进制约增加 `3 ~ 5 MB`，相对当前 `138 MB` macOS 独立包体（内含精简 Wine）几乎无感知。

---

## 4. 目标表结构与接口映射

### 4.1 建议 Schema（`cache/attendance_archive.db`）

```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS attendance_records (
  device_id    TEXT    NOT NULL,
  device_name  TEXT    NOT NULL DEFAULT '',
  sensor_id    TEXT    NOT NULL DEFAULT '',
  pin          TEXT    NOT NULL,
  name         TEXT    NOT NULL DEFAULT '',
  timestamp    TEXT    NOT NULL, -- "YYYY-MM-DD HH:MM:SS"
  verify_mode  INTEGER NOT NULL DEFAULT 0,
  verify_label TEXT    NOT NULL DEFAULT '',
  in_out_mode  INTEGER NOT NULL DEFAULT 0,
  in_out_label TEXT    NOT NULL DEFAULT '',
  work_code    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (device_id, pin, timestamp)
);

CREATE INDEX IF NOT EXISTS idx_att_ts_desc
  ON attendance_records (timestamp DESC, pin ASC, device_id ASC);

CREATE INDEX IF NOT EXISTS idx_att_dev_ts
  ON attendance_records (device_id, timestamp DESC);

CREATE TABLE IF NOT EXISTS archive_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
```

- **去重与姓名修复语义对齐**：
  与现有 `attendanceKey`（`DeviceID|PIN|Timestamp`）完全一致，合并时使用 `ON CONFLICT(device_id, pin, timestamp) DO UPDATE`：当旧记录 `name` 为空且新记录 `name` 非空时回填姓名（写入前统一经过 `RepairZKName`）。

### 4.2 `Store` 层最小改动面（6 个方法）

1. `ArchiveCount() (int, string)` -> `SELECT COUNT(*)` + 读取 `archive_meta.updated_at`
2. `MergeAttendanceArchive(incoming)` -> 单事务批量 upsert + 更新 `updated_at`
3. `QueryAttendanceArchive(startDate, endDate, deviceIDs)` -> 走 `idx_att_ts_desc` / `idx_att_dev_ts` 范围查询
4. `GetAttendanceArchiveOverview()` -> `SELECT device_id, MAX(device_name), MAX(sensor_id), COUNT(*), MIN(timestamp), MAX(timestamp) FROM attendance_records GROUP BY device_id`
5. `PreviewPruneAttendanceArchive(beforeDate, deviceID)` -> 聚合统计待清理条数与起止日期
6. `PruneAttendanceArchive(beforeDate, deviceID)` -> 先导出被删记录备份至 `backups/`，再在事务内 `DELETE`

此外 [`internal/store/mojibake.go`](../internal/store/mojibake.go) 中的历史乱码修复逻辑需同步改为对 SQLite 表的批量扫描与更新。

---

## 5. 老用户零风险自动迁移方案

在首次初始化或打开 SQLite 累计库时，若满足：`cache/attendance_archive.db` 尚不存在（或表为空）且 `cache/attendance_archive.json`（或 `.bak`）存在：
1. 读取原 JSON 中的全部历史记录（对每条记录应用 `RepairZKName`）。
2. 在**单个 SQLite 事务**内批量导入全部记录，并校验导入前后去重总数一致。
3. 事务提交成功后，将原 `attendance_archive.json` 重命名为 `attendance_archive.json.migrated`（及 `.bak.migrated`），**保留原文件不删除**，确保任意异常均可回退。

---

## 6. 实施细节与注意事项

1. **优雅关闭（不拖慢应用秒关）**：
   - 为 `Store` 增加 `Close() error` 方法，执行 `PRAGMA wal_checkpoint(TRUNCATE)` 并关闭数据库连接。
   - 在 [`main.go`](../main.go) 中挂入 `PostShutdown`（与 `wm.Shutdown()` 一样在窗口销毁之后运行，不影响点击关闭窗口时的 0ms 响应）。
2. **文件权限**：新建 `.db`、`-wal`、`-shm` 后统一收紧为 `0o600`。
3. **测试隔离**：测试中使用 `t.Cleanup(func() { _ = st.Close() })`，防止 Windows 环境下因句柄未释放导致 `t.TempDir()` 清理失败。
4. **后续演进空间**：迁移 SQLite 后，[`internal/exporter/`](../internal/exporter/) 导出链路可顺势改为由后端按查询条件直查 DB 流式生成 XLSX/CSV/ABT，消除前端回传大数组的 Wails IPC 内存压力。
