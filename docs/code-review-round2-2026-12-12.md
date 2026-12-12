# ZKDesk 中控考勤机项目第二轮代码复核报告

## 1. 文档信息

| 项目 | 内容 |
|---|---|
| 项目名称 | ZKDesk 中控考勤机管理工具 |
| 项目路径 | `/Users/dongsheng/Documents/Code/MyTools/zk_mac` |
| 复核日期 | 2026-12-12 |
| 复核轮次 | 第二轮 |
| 审查基线 | `19cd44325eff37a3cacf10529af2a5044fa79f0d` |
| 工作区状态 | 9 个已修改源码文件、2 个新增测试文件、报告文档未提交 |
| 上一轮报告 | [code-review-2026-12-12.md](./code-review-2026-12-12.md) |
| 本轮源码改动 | 无。仅新增本复核文档 |
| 真实硬件验证 | 未执行。当前环境不具备真实中控考勤机和 Windows COM 运行条件 |

本轮沿用第一轮问题编号，并新增 `R2-*` 编号记录复核过程中进一步定位的问题。判断原则如下：

| 状态 | 含义 |
|---|---|
| 已关闭 | 原问题的主要路径已修复，且未发现会推翻结论的同类残留 |
| 部分关闭 | 核心行为已有改进，但仍有明确的错误路径、假成功或验收项未满足 |
| 未关闭 | 原问题基本未发生实质变化 |

---

## 2. 执行摘要

### 2.1 总体结论

本轮修改质量整体较好，不是表面补丁。批量提交返回值、人员/考勤读取异常传播、破坏性操作备份阻断、主库 PIN 校验、指纹槽位摘要、40 人分块读取、累计考勤库滚动备份、SensorID 唯一性等均有真实代码改动，并新增了对应服务层与存储层测试。

但仍不能判定“全部问题已关闭”。当前仍有四类关键风险：

1. 指纹差异能够被发现，但下发流程不会删除目标设备上多余的指纹槽位，差异无法真正收敛。
2. `ReadAllTemplate=false`、`GetUserTmpExStr` 读取异常、人脸照片读取失败仍会被合并为“没有指纹/没有脸”，继续按成功返回。
3. 人脸删除虽然在后端增加了失败判断，但前端仍忽略逐设备结果；全部设备失败时仍可能提示删除成功。
4. 64 MB 单行 JSON-RPC 风险只通过固定 40 人分块降低，没有按字节动态限流，也没有把人脸数据移出 Bundle。

此外，人脸页面以 `include_fp=false` 刷新后会覆盖完整指纹快照，造成指纹数量和摘要被清零，形成新的“全部指纹待下发”假差异。这会使本轮加强的指纹摘要比较在特定操作后失去可信度。

### 2.2 发布判断

| 维度 | 第二轮判断 |
|---|---|
| 功能完整度 | 高，原有业务闭环未退化 |
| 修复有效性 | 中上，多个高风险假成功路径已修复 |
| 设备数据一致性 | 中低，仍存在指纹不收敛、人脸假成功和读取不完整 |
| 大容量稳定性 | 中低，分块降低了概率，但未建立字节预算 |
| 本地数据保护 | 中上，累计库备份和 PIN 路径防护改善 |
| 自动化验证 | 中，新增关键测试，但 Worker/COM 和前端错误路径仍缺测 |
| 是否可判定全部关闭 | 否 |
| 是否建议正式生产 | 否。建议继续保持内部试用，完成下述高优先级闭环后再重新验收 |

---

## 3. 修复状态总览

### 3.1 第一轮问题矩阵

| 编号 | 第一轮问题 | 第二轮状态 | 简要结论 |
|---|---|---|---|
| H-01 | 指纹只比较数量 | 部分关闭 | 已比较槽位、flag、SHA-256；但不会删除目标多余槽位，人脸刷新还会清空指纹快照 |
| H-02 | SDK 读取异常被吞 | 部分关闭 | 主遍历异常已传播；模板、单枚指纹、人脸照片和日志结束条件仍可能静默为空 |
| H-03 | 删除/清空可能假成功 | 部分关闭 | 双渠道全失败已报错；但前端忽略结果、单渠道部分成功仍算成功，删除员工仍忽略照片删除 |
| H-04 | `BatchUpdate` 结果未检查 | 已关闭 | false 和异常都会把整批人员标记失败 |
| H-05 | 64 MB Bundle 上限 | 部分关闭 | 已按 40 人分块；单批字节数、Base64 人脸、全量内存累计仍未解决 |
| M-01 | 备份失败被忽略且不可恢复 | 部分关闭 | 主要设备操作已 fail-closed；备份内容仍多是不可恢复的请求/旧快照，本地删除和恢复前备份仍忽略错误 |
| M-02 | PIN 校验不统一 | 部分关闭 | 主库和主要服务入口已校验；备份导入、档案导入、删除人员/人脸仍未统一 |
| M-03 | 部门档案双写不一致 | 未关闭 | 三处 best-effort/忽略错误仍在，且 Upsert 会先写档案、后做备份 |
| M-04 | SensorID 碰撞 | 部分关闭 | 新配置的重复非空值已拒绝；空值仍允许并导出为 `"1"` |
| M-05 | 累计库全量读写 | 未关闭 | 仍为全量 Map、排序、重写，考勤仍为单设备 120 秒硬超时 |
| M-06 | 缓存损坏静默为空 | 部分关闭 | 累计库写入路径已严格并支持 `.bak`；查询/概览等只读路径仍吞错，其他缓存仍静默为空 |
| M-07 | 刷新失败误报主操作失败 | 部分关闭 | 下发、吸纳、删除人员已拆分；清理生物识别和人脸页面仍有同类耦合 |
| M-08 | 缺失 PIN 不明确 | 部分关闭 | 后端已有 `MissingPINs`；跨机同步无 UI，审计仍可能记为全成功，绑定未生成 |
| L-01 | 图库遗漏本地-only 工号 | 未关闭 | 仍只遍历人员矩阵行 |
| L-02 | Worker/前端测试不足 | 部分改善 | 新增 5 个有效测试；仍无 Worker Fake SDK、COM 错误路径和前端测试 |
| L-03 | 本地敏感数据明文 | 未关闭 | 设备密码、人员密码、指纹模板、人脸仍为本地明文 |

### 3.2 本轮新增或进一步定位的问题

| 编号 | 等级 | 问题 | 关联 |
|---|---|---|---|
| R2-01 | 中高 | 人脸页面使用 `include_fp=false` 刷新会覆盖原有指纹快照，导致指纹数量和摘要清零 | H-01、M-06 |
| R2-02 | 高 | 人脸删除服务返回逐设备结果，但图库前端完全不检查，失败结果仍被当作整人成功 | H-03 |
| R2-03 | 中 | `UpsertUser` 在备份之前写部门档案，备份失败时虽终止设备操作，但本地数据已被修改 | M-01、M-03 |
| R2-04 | 低 | Wails 前端绑定未重新生成，新字段 `MissingPINs`、`FPDigests` 不在 TypeScript 类型中 | M-08、L-02 |

---

## 4. 高优先级问题复核

### H-01 指纹同步只比较数量，不比较槽位和模板内容

**第二轮状态：部分关闭。**

已完成的修复：

- 设备用户快照新增 `FPDigests`，记录 `finger_id`、`flag`、`digest`：[types.go L39](../internal/models/types.go#L39)
- Worker 在 `list_users` 中读取每个槽位并计算 SHA-256：[main.go L887](../cmd/zk-worker/main.go#L887)
- 差异矩阵改为按槽位比较摘要和 flag：[master_users.go L770](../internal/service/master_users.go#L770)
- 智能补齐不再只比较数量，源槽位缺失或内容不同会触发补齐：[users_ops.go L450](../internal/service/users_ops.go#L450)
- 新增测试覆盖“同数量不同模板”和“同数量不同槽位”场景。

仍未关闭的原因：

1. 下发写入只遍历源 Bundle 中已有的指纹槽位：[main.go L1562](../cmd/zk-worker/main.go#L1562)。目标设备上源集合不存在的槽位从未调用删除接口。
2. 当主库为 `{0,1}`、设备为 `{0,1,2}` 时，矩阵会显示“机器有新指纹”，但下发后槽位 `2` 仍存在，刷新仍不会变成完全一致。
3. 智能补齐只检查源指纹是否在目标缺失或不同，不检查目标多余槽位：[users_ops.go L450](../internal/service/users_ops.go#L450)。因此源槽位全部一致时，不会生成清理计划。
4. `R2-01` 会主动破坏快照可信度：图库页面四处使用 `RefreshUsers(..., false)`：[FacesView.tsx L261](../frontend/src/views/FacesView.tsx#L261)、[L464](../frontend/src/views/FacesView.tsx#L464)、[L532](../frontend/src/views/FacesView.tsx#L532)、[L572](../frontend/src/views/FacesView.tsx#L572)。Worker 在 `include_fp=false` 时返回空指纹列表，而服务层仍整体替换快照：[master_users.go L118](../internal/service/master_users.go#L118)。之后矩阵会把该设备所有指纹当作缺失。

业务影响：

- 指纹模板已能识别内容变化，这是实质进步。
- 但“下发后源目标完全一致”的验收标准仍未满足。
- 人脸上传、下载、删除后可能产生大量虚假“指纹待下发”。
- 管理人员可能反复下发，却无法清除目标设备上的历史槽位。

关闭条件：

- 明确目标多余槽位的策略：删除、保留并警告、或要求人工确认。
- 若选择删除，下发计划需明确列出待删除槽位并检查删除结果。
- `include_fp=false` 的刷新只能更新人脸字段，必须保留已有 `FPCount`、`FPIndices`、`FPDigests`。
- 增加“目标多一个槽位”“源目标同槽不同模板”“仅人脸刷新不清空指纹快照”三类测试。

### H-02 SDK 读取异常被吞，可能保存空或半截数据

**第二轮状态：部分关闭。**

已完成的修复：

- `list_users` 的 `ReadAllUserID` 调用异常和 `SSR_GetAllUserInfo` 中途异常已返回错误：[main.go L843](../cmd/zk-worker/main.go#L843)、[L867](../cmd/zk-worker/main.go#L867)
- `read_user_bundle` 的主用户遍历异常已返回错误：[main.go L1316](../cmd/zk-worker/main.go#L1316)
- 考勤明细读取中的 COM 调用异常已传播：[main.go L1691](../cmd/zk-worker/main.go#L1691)
- 服务层收到读取 RPC 失败后不会保存该设备快照。

仍未关闭的原因：

1. `ReadAllTemplate` 只检查调用是否抛错，不检查返回的布尔值：[main.go L854](../cmd/zk-worker/main.go#L854)、[main.go L1300](../cmd/zk-worker/main.go#L1300)。返回 false 且无 COM 异常时，后续会得到空模板集合。
2. `getUserTmpExStr` 将“调用异常”“false 返回”“模板为空”统一转换成 `ok=false`：[main.go L611](../cmd/zk-worker/main.go#L611)。上层无法区分“该槽位没有指纹”和“读取失败”。
3. 人脸照片列表读取失败会静默返回空 Map：[main.go L558](../cmd/zk-worker/main.go#L558)。
4. Bundle 中单张人脸照片读取失败被直接跳过，仍构造并返回该用户：[main.go L1355](../cmd/zk-worker/main.go#L1355)。
5. `SSR_GetAllUserInfo` 和 `SSR_GetGeneralLogData` 只在 COM 抛错时失败；返回 false 但携带 SDK 错误码的结束语义仍未与正常读完区分：[main.go L875](../cmd/zk-worker/main.go#L875)、[main.go L1700](../cmd/zk-worker/main.go#L1700)。
6. 考勤用户姓名补全仍会吞掉人员读取异常：[main.go L1735](../cmd/zk-worker/main.go#L1735)。这不影响打卡主体，但会让姓名静默为空。

业务影响：

- 异常往往能被发现，但“无异常的部分读取”仍可能生成空指纹或无人脸的快照。
- 主库吸纳可能把真实人脸/指纹视为不存在，随后被其他设备的旧数据覆盖。
- 考勤读取仍存在“读取前 N 条后正常结束”的理论风险。

关闭条件：

- Worker 所有读取返回 `complete`、`expected_count`、`actual_count`、`sdk_error_code`。
- `GetUserTmpExStr` 必须返回三态：存在、确认不存在、读取失败。
- 人脸列表、单张照片、模板缓存 false 返回不得当作空数据。
- 只有 `complete=true` 时才替换设备快照。
- Fake SDK 测试覆盖 false 返回、异常、中途结束、空模板四类路径。

### H-03 人脸删除和生物识别清空可能误报成功

**第二轮状态：部分关闭，仍存在高优先级假成功。**

已完成的修复：

- `delete_face_photo` 在照片和视觉人脸两个渠道都失败时返回错误：[main.go L1257](../cmd/zk-worker/main.go#L1257)
- 服务层开始解析 `deleted_photo`、`deleted_face`：[faces.go L515](../internal/service/faces.go#L515)
- 审计不再固定写成功，而是按结果统计失败设备：[faces.go L533](../internal/service/faces.go#L533)
- 人脸清空在两个渠道都失败时返回错误：[main.go L1127](../cmd/zk-worker/main.go#L1127)

仍未关闭的原因：

1. `DeleteFacePhoto` 服务始终返回 `results, nil`：[faces.go L543](../internal/service/faces.go#L543)。即使所有设备都失败，也只是返回一个包含 `OK=false` 的数组，不会向调用方抛出错误。
2. 图库前端直接 `await ZK.DeleteFacePhoto(...)` 后执行 `okTotal++`，完全不检查逐设备结果：[FacesView.tsx L561](../frontend/src/views/FacesView.tsx#L561)。因此所有设备删除失败时，界面仍可能提示“已删除 N 名员工的人脸”。
3. 两个删除渠道只要一个返回 true，服务就记为整人成功并显示“已删除设备人脸”：[faces.go L528](../internal/service/faces.go#L528)。照片删除成功但视觉人脸失败，或反之，都不会形成部分失败提示。
4. 删除员工时 `DeleteUserPhoto` 的返回值和异常仍被忽略：[main.go L1161](../cmd/zk-worker/main.go#L1161)。员工主体删除成功后仍可能残留照片。
5. 指纹清空在所有槽位都返回 false、但没有 COM 异常时仍返回成功：[main.go L1084](../cmd/zk-worker/main.go#L1084)。false 可能是无模板，也可能是 SDK 拒绝，当前不可区分。
6. 清空人脸服务没有解析 Worker 返回的 `deleted_photo/deleted_face`，只根据 RPC 是否成功判定：[users_ops.go L185](../internal/service/users_ops.go#L185)。

业务影响：

- 后端审计可能显示失败，但用户界面显示成功，二者语义冲突。
- 员工离职删除后仍可能残留人脸照片，不适合设备转交、隐私清理等场景。
- “已清空人脸/指纹”仍不能证明目标设备读回后确实为空。

关闭条件：

- 服务层所有设备失败时必须返回非 nil error；部分失败时返回明确的部分成功错误。
- 前端必须检查每个 `ActionDeviceResult`，不能仅以 Promise resolve 作为成功。
- 删除员工后读回照片和人脸状态，或把删除照片失败纳入整体失败。
- 删除和清空后重新读取状态验证，不只依赖 SDK 返回值。
- 增加 Worker Fake SDK 测试：两个 API 均 false、一真一假、调用异常、删后仍存在。

### H-04 批量写入的 `BatchUpdate` 提交结果未检查

**第二轮状态：已关闭。**

已完成的修复：

- `BatchUpdate` 现在同时检查调用异常和布尔返回值：[main.go L1600](../cmd/zk-worker/main.go#L1600)
- 提交失败时，该批所有人员的 `infoOK` 置为 false、`fpSynced` 清零并写入统一错误：[main.go L1607](../cmd/zk-worker/main.go#L1607)
- 服务层发现任一人员 `Errors` 非空时，将设备结果标记为失败：[master_users.go L945](../internal/service/master_users.go#L945)

复核意见：

- 原问题“提交失败仍逐人成功”已实质修复。
- 尚未读回校验，但这属于后续增强，不推翻本项关闭结论。
- 真实 COM `BatchUpdate=false` 仍无自动化测试，属于测试缺口。

### H-05 人员、指纹和人脸共用 64 MB 单行 JSON-RPC

**第二轮状态：部分关闭。**

已完成的修复：

- 人员吸纳按 40 个 PIN 分块：[master_users.go L759](../internal/service/master_users.go#L759)
- 跨机同步按 40 个 PIN 分块：[users_ops.go L310](../internal/service/users_ops.go#L310)
- 吸纳时先列人员，再按块读取，避免一次请求整台设备。

仍未关闭的原因：

1. 分块单位是“人数”，不是“字节数”。服务端和 Worker 扫描上限仍为 64 MiB：[manager.go L182](../internal/worker/manager.go#L182)、[main.go L1947](../cmd/zk-worker/main.go#L1947)。
2. 人脸仍以 Base64 内嵌在每个 Bundle 中：[main.go L1370](../cmd/zk-worker/main.go#L1370)。
3. 吸纳会累计当前设备所有分块后再合并：[master_users.go L608](../internal/service/master_users.go#L608)
4. 跨机同步会保留全部 Bundle 和全部 Base64 人脸：[users_ops.go L310](../internal/service/users_ops.go#L310)，并把全部 Bundle 再写入备份：[users_ops.go L362](../internal/service/users_ops.go#L362)。
5. 没有在超限前主动返回“请降低批量”的业务错误。

容量示例：

- 500 张平均 200 KB 的人脸图片约为 100 MB 原始数据，Base64 后约 133 MB，远超 64 MiB。
- 即使 40 人一批，若每人脸图片接近 1 MB，仅 Base64 人脸就约 53 MB，加上模板、姓名、JSON 转义和响应包装后已接近上限。

关闭条件：

- 按实际序列化字节动态切批，单请求预留明确安全余量。
- 人脸改为独立文件、流式接口或临时目录传输，不进入人员 Bundle JSON。
- 服务层逐块提交到临时状态，避免同时持有整台设备全部原始数据和备份副本。
- 完成 500 张以上真实人脸或等价模拟数据压力测试。

---

## 5. 中优先级问题复核

### M-01 备份失败被忽略，且多数“安全备份”不能恢复设备

**第二轮状态：部分关闭。**

已完成的修复：

- Upsert、清空生物识别、删除人员、主库吸纳、下发、跨机同步的自动备份失败都会中止操作。
- 新增测试通过把 `backups/` 替换为普通文件，验证删除人员、下发、吸纳会在备份失败时中止。
- 主库删除文件名已使用安全标签。

仍未关闭的原因：

- 主库下发备份仍只有请求和人数，不包含目标设备当前人员、指纹、人脸：[master_users.go L1035](../internal/service/master_users.go#L1035)
- 删除人员备份使用本地缓存快照，快照可能过期或缺失，不是设备实时状态：[users_ops.go L217](../internal/service/users_ops.go#L217)
- Upsert、清空、跨机备份主要是请求或读取内容，不是可回滚的设备原状态。
- 删除本地主库人员时，备份写入失败仍被忽略，然后继续删除：[store.go L1633](../internal/store/store.go#L1633)
- 恢复主库前的安全备份失败仍被忽略，然后继续覆盖：[store.go L1672](../internal/store/store.go#L1672)
- `UpsertUser` 先写部门档案，再做备份：[users_ops.go L31](../internal/service/users_ops.go#L31)。备份失败虽终止设备写入，但本地档案已经改变，违反“整体中止”的直觉。

关闭条件：

- 备份失败必须使对应破坏性操作完全中止，包括本地元数据修改顺序。
- 要么在设备写前读取目标真实 Bundle，形成可恢复快照；要么明确把现有功能改名为“操作记录”，并禁止使用“可恢复备份”表述。
- 主库删除和恢复前快照必须 fail-closed。

### M-02 PIN 缺少统一校验

**第二轮状态：部分关闭。**

已完成的修复：

- 主库保存、删除、批量保存增加 `ValidatePIN`：[store.go L1543](../internal/store/store.go#L1543)、[L1596](../internal/store/store.go#L1596)、[L1621](../internal/store/store.go#L1621)
- 服务层保存主库、删除主库、Upsert、保存档案、清空生物识别增加 PIN 校验。
- 主库删除备份文件名使用 `sanitizeBackupLabel`：[store.go L1633](../internal/store/store.go#L1633)
- 新增测试覆盖 `../evil`、`a/b`、反斜杠、NUL、65 字符 PIN 和安全备份路径。

仍未关闭的原因：

- 恢复人员备份时未逐个校验 Map Key，直接覆盖主库：[store.go L1660](../internal/store/store.go#L1660)
- `MergeProfiles` 未校验档案 PIN：[store.go L1391](../internal/store/store.go#L1391)
- CSV/Excel 部门档案导入因此可写入非法 PIN。
- `DeleteUsers` 未统一校验 PIN：[users_ops.go L209](../internal/service/users_ops.go#L209)
- `DeleteFacePhoto` 只检查空字符串：[faces.go L493](../internal/service/faces.go#L493)
- 导入人员备份时，恢复前安全备份错误仍被忽略，且可能先污染主库再在后续操作失败。

关闭条件：

- 所有读取外部文件并进入存储层的 PIN 逐项校验，任一非法即整批拒绝。
- Store 层继续保持最后防线，不依赖 UI 或服务层。
- 删除设备人员、删除人脸等入口也统一使用 `ValidatePIN`。

### M-03 部门档案与人员主库双写可能静默不一致

**第二轮状态：未关闭。**

当前证据：

- `UpsertUser` 忽略 `SaveProfile` 错误：[users_ops.go L33](../internal/service/users_ops.go#L33)
- `MergeProfiles` 先写档案文件，再更新主库；主库写失败只清缓存，不返回错误：[store.go L1416](../internal/store/store.go#L1416)、[store.go L1448](../internal/store/store.go#L1448)
- `SaveMasterUser` 保存主库后，档案同步仍为 best-effort：[store.go L1572](../internal/store/store.go#L1572)

新增风险：

- `UpsertUser` 的档案写入发生在备份之前。备份失败时设备侧被中止，但本地部门/状态/备注已经落盘。
- 同一个操作可能出现“本地档案已变、主库未变、设备未变”的三态不一致。

关闭条件：

- 首选把主库设为唯一数据源，档案文件只作为兼容读取或导入缓存。
- 若必须双写，必须按“校验—准备—备份—原子保存—失败恢复”的顺序实现。
- 任意一部分写失败都必须让调用方收到明确错误。
- 增加档案成功/主库失败、主库成功/档案失败、备份失败但不得修改任何数据三类测试。

### M-04 ABT 的 SensorID 映射存在碰撞

**第二轮状态：部分关闭。**

已完成的修复：

- 保存新设备时，非空 SensorID 必须为正整数并规范化为十进制字符串：[zkservice.go L170](../internal/service/zkservice.go#L170)
- 新配置的重复非空 SensorID 会被拒绝：[zkservice.go L182](../internal/service/zkservice.go#L182)
- ABT 导入发现已配置设备存在重复非空 SensorID 时会拒绝：[attendance.go L587](../internal/service/attendance.go#L587)
- 新增测试覆盖非数字 SensorID、重复配置和重复导入。

仍未关闭的原因：

- SensorID 仍允许为空：[zkservice.go L171](../internal/service/zkservice.go#L171)
- ABT 导出仍把空 SensorID 写成 `"1"`：[abt.go L125](../internal/exporter/abt.go#L125)
- 多台空值设备会导出为同一个传感器号，并可能和真正配置为 `"1"` 的设备碰撞。
- 导入只建立非空 SensorID 映射，空值设备无法可靠还原来源：[attendance.go L588](../internal/service/attendance.go#L588)
- 已有数据中的 `"01"` 与 `"1"` 未在保存时统一规范化比较，仍有等价数字字符串绕过风险。

关闭条件：

- 要么强制所有设备配置唯一正整数 SensorID；要么为空值生成稳定且不冲突的设备标识。
- 禁止继续使用公共默认值 `"1"`。
- 导入和保存两侧都按规范化数值比较并检查重复。
- 为空值、多空值、空值与真实 `"1"` 冲突增加测试。

### M-05 累计考勤库全量读写，扩展性不足

**第二轮状态：未关闭。**

当前证据：

- 合并仍会载入全部记录、构建 Map、排序并重写整个 JSON：[store.go L873](../internal/store/store.go#L873)、[store.go L893](../internal/store/store.go#L893)、[store.go L905](../internal/store/store.go#L905)
- 单设备考勤拉取仍使用 120 秒硬超时：[attendance.go L286](../internal/service/attendance.go#L286)
- Manager 在上下文硬超时时仍会重置整个 Worker，所有设备连接受影响。

评价：

- 本轮没有让性能变差，但也没有修复长期容量问题。
- 40 人分块只作用于人员 Bundle，不作用于累计考勤库。
- 数据量达到十万级后，查询、合并、清理和导出仍可能出现明显内存峰值与长暂停。

关闭条件：

- 中期迁移 SQLite，以 `(device_id, pin, timestamp)` 建唯一索引。
- 短期至少按设备或月份分片，并提供增量追加。
- 查询和导出改为服务端分页或游标。
- 单设备超时只影响该设备请求，不重置全部连接。

### M-06 非主库关键缓存损坏会被静默当作空数据

**第二轮状态：部分关闭。**

已完成的修复：

- 累计考勤库增加滚动 `.bak`，坏主文件可自动隔离并从备份恢复：[store.go L791](../internal/store/store.go#L791)
- 合并和清理遇到主文件与备份均损坏时会拒绝覆盖：[store.go L868](../internal/store/store.go#L868)、[store.go L1155](../internal/store/store.go#L1155)
- 新增测试验证损坏隔离、备份恢复和双坏拒绝覆盖。

仍未关闭的原因：

- Query、ArchiveCount、Overview、PrunePreview 仍调用会吞错的 `loadArchiveLocked()`：[store.go L828](../internal/store/store.go#L828)、[L1009](../internal/store/store.go#L1009)、[L1088](../internal/store/store.go#L1088)、[L1141](../internal/store/store.go#L1141)
- 用户仍可能看到“0 条记录”或空概览，而不是明确的损坏提示。
- 设备快照损坏仍静默返回空 Map：[store.go L423](../internal/store/store.go#L423)
- 部门档案损坏仍静默返回空 Map：[store.go L1336](../internal/store/store.go#L1336)
- 操作审计损坏仍静默返回空列表：[store.go L1242](../internal/store/store.go#L1242)

业务影响：

- “写入时不再覆盖坏库”已经解决最危险的不可恢复问题。
- 但只读界面仍可能让用户误以为数据不存在，且快照损坏会造成矩阵整体失真。

关闭条件：

- 所有核心缓存采用统一的“严格读取、`.bak` 回退、坏文件隔离”模型。
- 服务接口返回恢复状态或损坏错误，前端显示明确告警。
- 快照、档案和审计至少增加滚动备份与启动一致性检查。

### M-07 业务成功后的刷新失败会误导用户

**第二轮状态：部分关闭。**

已完成的修复：

- 本地下发后的刷新已拆出主操作 `try`：[UsersView.tsx L713](../frontend/src/views/UsersView.tsx#L713)
- 吸纳后的刷新已拆出：[UsersView.tsx L785](../frontend/src/views/UsersView.tsx#L785)
- 从设备删除人员后的刷新已拆出：[UsersView.tsx L863](../frontend/src/views/UsersView.tsx#L863)
- 刷新失败现在提示“主操作已完成，但刷新失败”。

仍存在的同类路径：

- 清空生物识别成功后，刷新仍在同一个 `try` 中：[UsersView.tsx L908](../frontend/src/views/UsersView.tsx#L908)。刷新失败会显示“清理失败”，尽管设备清理已经完成。
- 图库删除人脸后仍直接刷新：[FacesView.tsx L572](../frontend/src/views/FacesView.tsx#L572)
- 图库上传、下载、批量操作也普遍在同一个 `try` 中刷新。

关闭条件：

- 把“操作结果”和“刷新结果”建模为两个独立状态。
- 主操作成功后即使刷新失败，也不得改写主操作成功状态。

### M-08 请求的部分 PIN 缺失时未必明确报告

**第二轮状态：部分关闭。**

已完成的修复：

- Worker 的 `read_user_bundle` 返回 `missing_pins`：[main.go L1373](../cmd/zk-worker/main.go#L1373)
- 吸纳响应增加 `MissingPINs`，并写入错误摘要：[master_users.go L726](../internal/service/master_users.go#L726)
- 跨机同步计算缺失 PIN 并写入响应：[users_ops.go L343](../internal/service/users_ops.go#L343)

仍未关闭的原因：

- 跨机同步没有前端入口，`MissingPINs` 实际无法展示。
- 跨机同步审计的 `allSyncOK` 只检查目标写入结果，不因缺失 PIN 置为失败：[users_ops.go L403](../internal/service/users_ops.go#L403)
- 吸纳前端只根据 `errors` 长度调整提示级别，没有单独展示缺失 PIN 列表：[UsersView.tsx L782](../frontend/src/views/UsersView.tsx#L782)
- 多源设备吸纳时，只统计“所选设备整体是否找到”，不能说明某个 PIN 在哪些设备缺失。
- Wails 绑定未包含 `missingPins`：[models.ts L402](../frontend/bindings/zk_mac/internal/models/models.ts#L402)

关闭条件：

- 前端结果弹窗和审计统一展示缺失 PIN。
- 跨机同步缺失 PIN 应影响“完全成功”判断。
- 多设备场景按设备返回 `found/missing` 明细。
- 重新生成前端绑定后再发布。

---

## 6. 低优先级问题复核

### L-01 人脸图库可能遗漏仅本地存在的工号

**第二轮状态：未关闭。**

- 图库仍只遍历人员矩阵行：[faces.go L33](../internal/service/faces.go#L33)
- 只存在于本地人脸目录、但既不在主库也不在设备快照中的工号不会显示。
- 批量上传先缓存成功、后续设备上传全部失败时，仍可能产生“本地有图但图库不可见”的状态。

建议将人员矩阵与本地人脸索引合并，并增加“仅本地缓存”标记。

### L-02 关键 Worker 和前端测试边界不足

**第二轮状态：部分改善。**

新增测试有效覆盖：

- 指纹摘要矩阵比较和智能补齐计划。
- 非数字/重复 SensorID 与 ABT 重复导入。
- 备份失败中止删除、下发、吸纳。
- 主库 PIN 校验和安全备份路径。
- 累计考勤库损坏隔离、备份恢复、双坏拒绝覆盖。

仍缺：

- Windows Worker 没有可注入的 Fake SDK，`BatchUpdate=false`、模板读取 false、人脸删除部分成功等核心路径无法自动测试。
- React 前端没有测试脚本或组件测试。
- 真实 COM/Windows 运行未验证。

### L-03 敏感数据以明文保存在本地

**第二轮状态：未关闭。**

- 设备密码、人员密码、指纹模板仍以明文 JSON 保存。
- 人脸仍为普通 JPEG 文件。
- 主要保护仍是 `0600/0700` 文件权限。
- 本轮新增跨机同步备份会包含 Base64 人脸；备份目录的敏感数据暴露面进一步扩大。

建议在 UI 中明确备份包含敏感数据，中期可接入 Keychain/Credential Manager 或应用层加密。

---

## 7. 功能闭环复核

| 功能域 | 第二轮评价 | 说明 |
|---|---|---|
| 设备管理 | 中上 | 新配置 SensorID 校验和重复检查有效；空值默认导出仍会碰撞 |
| 本地人员主库 | 中上 | 主要入口 PIN 校验、滚动备份明显改善；备份导入和档案双写仍不完整 |
| 人员刷新与差异矩阵 | 中 | 指纹摘要比较正确性提高；`include_fp=false` 刷新会破坏指纹快照 |
| 人员吸纳 | 中 | 分块和错误传播改善；模板/人脸读取 false 返回仍可能生成不完整数据 |
| 主库下发 | 中 | `BatchUpdate` 已正确检查；目标多余指纹不清理，备份不可恢复 |
| 跨机同步 | 中 | 分块、缺失 PIN、备份阻断已有改善；无前端入口，缺失不影响审计全成功 |
| 人脸管理 | 中低 | 后端失败识别改善；前端忽略结果、部分渠道成功和删除员工残留仍存在 |
| 考勤拉取 | 中 | 明细 COM 异常已传播；false/错误码结束语义和 120 秒全局重置仍未解决 |
| 考勤累计库 | 中 | `.bak` 和双坏拒绝覆盖是重要修复；全量读写和只读吞错仍在 |
| 导入导出 | 中上 | ABT 重复 SensorID 已拒绝；空值映射和档案 PIN 校验仍有缺口 |
| 审计 | 中 | 人脸删除审计开始反映真实结果；跨机缺失 PIN 和部分 UI 假成功仍会造成语义冲突 |

功能层面最重要的结论是：项目已经不是“功能缺失”问题，而是“错误结果和部分成功如何被系统准确表达”的问题。下一阶段应优先建立统一的设备操作结果模型和读取完整性模型，而不是继续增加业务入口。

---

## 8. 验证与回归结果

### 8.1 本轮执行命令

| 检查项 | 命令 | 结果 |
|---|---|---|
| 后端竞态测试 | `go test -race -count=1 ./internal/...` | 通过 |
| 全仓库 Go 测试 | `go test -count=1 ./...` | 通过 |
| Go 静态检查 | `go vet ./...` | 通过 |
| Windows Worker 交叉静态检查 | `GOOS=windows GOARCH=amd64 go vet ./cmd/zk-worker` | 通过 |
| Windows Worker 交叉编译 | `GOOS=windows GOARCH=amd64 go build -o /tmp/zk_worker_round2.exe ./cmd/zk-worker` | 通过 |
| 后端覆盖率 | `go test -count=1 -cover ./internal/...` | exporter 71.6%、service 41.4%、store 43.7%、worker 52.4% |
| 前端生产构建 | `npm run build` | 通过，Vite 产物正常生成 |
| 前端依赖审计 | `npm audit --omit=dev` | 0 个漏洞 |
| 差异格式检查 | `git diff --check` | 通过 |

### 8.2 构建告警

- macOS 链接器报告若干 `object file ... built for newer macOS version` 警告。
- 测试和构建均成功，警告不影响本轮结论，但建议后续统一部署目标和工具链版本。
- `npm` 报告未知项目配置 `minimum-release-age`，当前仅警告，后续 npm 主版本可能失效。

### 8.3 新增测试覆盖

| 测试 | 覆盖内容 |
|---|---|
| `TestFingerprintDigestComparisonMatrixAndSmartSync` | 同数量不同模板、同数量不同槽位、智能补齐检测 |
| `TestSaveDeviceSensorIDValidationAndABTConflict` | SensorID 非数字、重复配置、ABT 重复导入 |
| `TestBackupFailureAbortsDestructiveOps` | 备份目录不可用时删除、下发、吸纳中止 |
| `TestStoreMasterPINValidationAndSafeBackupPath` | 主库 PIN 校验和备份路径安全 |
| `TestStoreAttendanceArchiveCorruptProtectionAndRecovery` | 累计库 `.bak` 恢复、双坏拒绝覆盖 |

### 8.4 未验证边界

- 未连接真实中控考勤机。
- 未执行 Windows COM 真实调用。
- 未模拟 `BatchUpdate=false` 的真实 SDK 返回。
- 未模拟模板读取 false、单枚指纹读取异常、人脸照片读取异常。
- 未执行 500 张以上人脸或 1000 人规模压力测试。
- 未执行前端交互级测试。
- 未执行安装包升级、数据目录兼容和跨版本恢复测试。

因此，本轮“测试通过”只能证明当前代码可编译、现有自动化路径无回归，不能证明硬件错误路径已经闭合。

---

## 9. 发布门槛与建议路线

### 9.1 P0：进入重新验收前必须完成

1. **指纹真正收敛**
   - 明确并实现目标多余槽位策略。
   - 修复 `include_fp=false` 刷新覆盖完整快照的问题。
   - 下发后读回槽位集合和 digest，至少能够解释剩余差异。

2. **读取完整性**
   - 模板缓存、单枚模板、人脸列表、单张人脸、日志全部增加 false/error 三态。
   - 增加 `complete` 元数据，服务层禁止用不完整读取覆盖快照。

3. **删除与清空结果闭环**
   - `DeleteFacePhoto` 全部失败返回 error，部分成功返回部分失败。
   - 图库前端逐设备检查结果。
   - 删除员工不再忽略照片删除结果。
   - 清空指纹/人脸后读回验证。

4. **64 MB 硬上限**
   - 从按人数分块升级为按序列化字节预算分块。
   - 人脸数据移出人员 Bundle 或使用独立传输通道。
   - 完成等价大脸图压力测试。

### 9.2 P1：正式生产前应完成

1. 备份内容改为真实设备状态，或明确降级命名为操作记录。
2. 主库删除、恢复前备份、恢复导入全部 fail-closed。
3. 所有外部输入 PIN 全量校验，包括备份和部门档案。
4. 消除部门档案双写不一致，明确唯一数据源。
5. SensorID 强制唯一或为空值生成稳定标识。
6. 重新生成前端绑定，并展示缺失 PIN。

### 9.3 P2：稳定性与长期维护

1. 累计库只读接口传播损坏错误，快照/档案/审计增加备份与隔离。
2. 考勤累计库迁移 SQLite 或分片增量存储。
3. 单设备超时不再重置整个 Worker。
4. 增加 Worker Fake SDK、前端组件测试和真实设备回归矩阵。
5. 拆分超大 Worker Handler 和前端页面，降低错误路径遗漏概率。

---

## 10. 最终结论

第二轮修改有效解决了第一轮中最明确的一类问题：`BatchUpdate` 假成功、主库 PIN 和备份路径、主要读取异常、备份失败仍继续写入、累计库损坏覆盖、刷新失败误报。尤其是新增测试不是形式性覆盖，能验证本次若干关键设计判断。

但本轮不能给出“全部关闭”或“可以正式生产”的结论。最核心的剩余问题仍集中在“系统是否准确知道自己读到了什么、删掉了什么、目标是否真的与主库一致”：

- 指纹可以发现差异，但不能删除目标多余槽位。
- 人脸页面刷新会破坏指纹快照。
- 模板、单枚指纹和人脸读取仍可能把错误当成不存在。
- 人脸删除后端有失败结果，前端仍可能显示成功。
- 64 MB 风险只被分块降低，没有被字节预算或协议改造消除。

建议将当前版本继续定义为“内部试用版”。完成 P0 四项并重新执行真实设备回归后，再进行第三轮验收；届时才适合判断是否可以进入正式生产试用。

---

## 11. 审查记录

- 本报告只记录复核结果，没有修改业务源码。
- 第一轮报告保留不删，作为问题来源和证据基线。
- 本轮所有行号均对应当前未提交工作区。
- 若后续继续修改代码，应在新报告中重新定位行号，不能直接沿用本报告行号作为最终发布依据。
