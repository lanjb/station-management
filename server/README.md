# 换电站管理 · 统一后端

PC 端与小程序共用的**唯一数据源与业务规则中心**。两端不再各存一份演示数据。

## 一、它解决什么问题

改造前，PC 端把数据写死在 `index.html` 里、小程序写死在 `utils/store.js` 里，结果是：

| 项 | PC 端 | 小程序 | 后果 |
|---|---|---|---|
| 合作方 | `PA-01` 杭州巧储 | `P1` 华数（萧山） | 同一区县两个主体 |
| 站点 | `ST01`~`ST04` | `ST001`/`ST002` | 站点无法对应 |
| 工单 | `WO-2026-0101` | `WO001` | 同一工单两端两个号 |
| 点位编号 | `XJ-2026-0008` = 临浦镇老街口 | `XJ-2026-0008` = 临浦镇客运站 | **同号不同现场** |
| 工单回单后 | 停在「已回单」，由平台闭环 | 直接「已闭环」 | 状态机不一致 |

合并后：一套 ID、一套枚举、一套状态机、一个库。

## 二、启动

```bash
cd server
npm start            # 或 node index.js，默认 8787，可用 PORT 覆盖
```

启动后：

- PC 端页面：`http://127.0.0.1:8787/`（后端直接托管，同源免 CORS）
- 接口自检：`http://127.0.0.1:8787/api/health`
- 结构自检：`http://127.0.0.1:8787/api/schema`（返回全库外键/枚举校验结果）

## 三、目录

```
server/
├── index.js              HTTP 服务：路由 + 静态托管 PC 端
├── lib/schema.js         实体定义、枚举字典、字段校验、编号生成
├── lib/rules.js          业务规则（权限/状态机/账务口径），纯函数
├── lib/store.js          数据读写 + 全部业务动作（唯一写入入口）
├── data/seed.json        统一种子库（合并产物，勿手改）
├── data/db.json          运行时库（首次启动由 seed 复制生成）
├── tools/merge-seed.js   双端数据合并脚本（可重复执行）
├── tools/sync-online.js  线上库搬运：pull / push / check（部署前后必用）
├── tools/check-wx.js     微信能力自检
└── tests/*.test.js       接口与规则测试
```

## 四、接口

统一响应：`{ ok: true, data, meta }` / `{ ok: false, code, message }`
身份：请求头 `X-User-Id` 或 body 里 `userId`，服务端据此判权限与数据范围。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/bootstrap?userId=` | 一次性拉全量（按身份裁剪） |
| GET | `/api/dashboard` | 工作台 KPI |
| GET | `/api/{points,stations,cabinets,orders,...}` | 集合查询，支持 stage/status/period/keyword |
| GET | `/api/points/:id` | 点位详情（含方案/任务/验收/可用性判定） |
| POST | `/api/points` | 上报初选点位（校验三类照片 + 坐标 + 同现场去重） |
| POST | `/api/points/:id/receive` | 接收点位 → 进入规划 |
| POST | `/api/points/:id/plan` | 规划结论（不建设必须归档 + 原因；支持再激活） |
| POST | `/api/points/:id/reactivate` | 再激活已归档点位 |
| POST | `/api/points/:id/scheme` | 下达建设方案 → 进入建设 |
| PUT | `/api/schemes/:id` | 修改已下达方案。仅「建设中 + 未提交建设结果 + 未验收 + 最新版本」可改，同步更新任务单；`files` 不传 = 保持原样 |
| POST | `/api/points/:id/construction` | 提交完工（柜位 / 供电 / 现场三类照片齐备）。可带 `meterReading`（电表首读，kWh）、`meterNo`、`deviceCount`、`deviceNos`，落 `builds` 与点位 `buildInfo`；挂起中返回 `ON_HOLD` |
| POST | `/api/points/:id/hold` | 现场申请挂起（`build.submit`）：`reason` 必填、`note` ≥5 字。点位停在建设阶段，`hold.active=true`，任务单转「已挂起」，通知我方运营 |
| POST | `/api/points/:id/resume` | 平台恢复建设（`scheme.issue`）：关闭 `hold`、任务单回「施工中」、通知现场 |
| POST | `/api/points/:id/site-record` | 验收现场配合（不判定结论） |
| POST | `/api/points/:id/accept` | 验收判定（复验不限次）；合格写 `acceptedAt/By/Round`，已合格再判合格回 `ALREADY`，判不合格放行（撤销合格） |
| POST | `/api/stations/:id/activate` | 启用站点 → 柜位转可租赁 |
| POST | `/api/orders/:id/{dispatch,accept,submit,close}` | 派单 / 接单 / 回单 / 闭环 |
| POST | `/api/inspections` | 提交巡检（异常自动生成工单） |
| POST | `/api/repairs` | 租户报修 |
| GET | `/api/billing/{payable,receivable,vacancy}` | 应付 / 应收 / 空置成本 |
| POST/PUT | `/api/{stations,cabinets,partners,meters,...}` | 通用建档与改档（走 schema 校验） |
| GET | `/api/admin/backup` | 整库导出（仅 `*`，含密码散列，勿外传） |
| POST | `/api/admin/restore` | 整库恢复（仅 `*`，body 需 `confirm:"RESTORE"`） |
| POST | `/api/admin/purge` | 清空业务数据（仅 `*`，body 需 `confirm:"PURGE"` + `scope`） |
| POST | `/api/photos` | 上传现场照片（base64，≤1.5 MB）。返回**完整地址**（含 `?k=` 与 sharecode），`urlPath` 是站内相对地址 |
| GET | `/api/photos/:id` | 取图。三种放行：单图通行证 `?k=`（长期有效）/ `?token=` / 测试用 `?userId=` |
| POST | `/api/attachments` | 上传方案附件（图片 / PDF，base64，单个 ≤8 MB）。返回 `{id,name,size,mime,url,urlPath}`；请求体上限 12 MB |
| GET | `/api/attachments/:id` | 取附件。`?k=` 免登录；带 `?dl=1` 下发 `Content-Disposition: attachment`（另存为原文件名），否则 `inline`（图片 / PDF 浏览器直接预览） |

### 方案附件与现场照片的区别

| 项 | 现场照片 `db.photos` | 方案附件 `db.attachments` |
| --- | --- | --- |
| 用途 | 点位上报的三类现场照，参与「缺哪类」校验 | 建设方案图纸与效果图，参与方案下达 |
| 格式 | 仅 `image/jpeg,png,webp` | 追加 `image/gif`、`application/pdf`（**dwg/zip/exe 一律拒收**：浏览器打不开，收进来就是死附件） |
| 体积 | ≤1.5 MB | ≤8 MB |
| 计数口径 | `photoStats()`、清空提示里的「照片 N 张」 | 独立 `attachmentStats()`，不混进照片计数 |

两者共同点：都存 `db.json`（云托管新容器会丢容器磁盘文件，只有 db.json 走 backup/restore 与 `tools/sync-online.js` 搬运），都带只对本条有效的 `?k=` 通行证，都按点位数据范围裁剪。

**完工照片靠 `label` 分类，不靠张数**：`submitConstruction` 判定「柜位 / 供电 / 现场」是否齐备，是拿 `photos[].label` 做包含匹配（且 `cat` 必须是 `build`）。因此小程序 `services/api.js` 的 `flattenPhotos()` 必须在归一化时按分组补上类别名（`BUILD_SLOT_LABEL`），否则现场四类照片明明都传了，服务端仍回「完工照片需柜位/供电/现场三类齐备，缺：柜位、供…」——2026-11-30 踩过这一次。同理，建设页的 `photos` 键（cabinet / power / site / meter / device）会与初选三类（site / around / power）重名，提交时必须包成 `{ build: photos }`。

**电表度数是选填**：留空存 `null`，PC 端资料链显示「未抄表」，日志记「电表度数待补」。填了就必须是 ≥0 的数字，否则前后端都拒。

`schemes.files` / `tasks.files` 的元素是对象 `{id,name,size,mime,url}`；**历史数据是纯文件名字符串**，`normFiles()` 会转成 `{name, legacy:true}`（无 `url`），页面显示「仅登记文件名，未上传实体文件」，不画点不开的按钮。

### 照片地址的三层约定（改动前务必读）

1. **库里只存站内相对地址** `/api/photos/PIC-0001?k=<24 位随机>`：不存域名（换环境就失效）、不存 sharecode（换分享码就失效）、不存 token（会过期）。
2. **上传接口返回完整地址**：`https://<PUBLIC_ORIGIN>/api/photos/PIC-0001?k=...&sharecode=...`。原因是旧版小程序把 `url` 直接塞进 `<image src>`，而 `<image>` 既不会拼域名、也带不了请求头、还过不了网关的 sharecode 校验（缺 sharecode 网关直接回 403 HTML）。
3. **显示层负责拼**：`photoSrc()`（PC 端 / 小程序各一份）把握相对地址补成完整地址；`<image>` 加载失败时 `photoFallback()` 改用 `wx.request`（request 域名）取图并转 data URI，绕开「downloadFile 合法域名」未登记导致的白块。

环境变量：`PUBLIC_ORIGIN`（默认 `https://station-management-28501.app.workbuddy.host`）、`PUBLIC_SHARECODE`（默认 `CKGYIV223D`）。网关会在转发前剥掉 query 里的 sharecode，服务端读不到，只能配置。

## 五、业务口径（与需求 §4.2 一致）

- **应付合作方** = `N × R_in` + `Q × (E_base + dE_in)` + `M_in × N`，场租按落柜数计，**不看出租情况**
- **应收租户** 与应付**两段独立出账，不合并**
- **空置成本**单列，不计入应付
- **电费**只按 `止读数 − 起读数`，读数无效时不出金额
- 参数未确认（`value: null`）→ 金额返回 `null` 且列出 `pending`，两端一律显示「待确认」
- **同现场去重 = 100 米内 + 名称对得上**（`R.sameSiteName`：归一化去括注/空格/标点后相等或包含，短名需 ≥4 字）。
  只看距离会误杀：同一小区南门/北门两个点位常隔几十米，后一个会被静默吞掉，现场变成「提交成功但两端都找不到」。
  - 同名同现场 → 判重复，**按类别把本次照片回填到原点位**（补死链/补缺类），返回 `duplicated`、`photosRefilled`、`distance`
  - 不同名但 100 米内 → **照常新建**，返回 `nearby {code,name,distance}` 供客户端提示「附近已有 X」，只提醒不拦截
- **现场备注（`point.remark`）**：现场上报时手填的纯文本，≤200 字（服务端 `cleanRemark` 去控制字符 + 截断），
  随 `bootstrap` 下发，PC 端在「初选点位接收」列表与点位详情展示。
  - 重报时原点位没备注 → 补记，返回 `remarkFilled: true`；**已有备注不覆盖**（可能是别的同事到现场写的）

## 六、数据持久化（重要）

当前用 `data/db.json` 单文件落盘，写操作是「临时文件 + 原子替换」。

- 本地/自有服务器：正常可用。
- 云托管容器：**文件系统通常随实例重启重置**，数据不能当作长期存储。上生产需换成真实数据库（MySQL/PostgreSQL），替换 `lib/store.js` 的 `load/save` 两个函数即可，`rules.js` 与业务动作不用动。

### 六之二、部署会覆盖线上库 —— 部署前后必须搬库

云托管每次部署都是「新容器 + 上传整包」，包里的 `data/db.json` 会**原样覆盖线上正在跑的库**。
只要本地这份比线上旧，一部署就把用户在线上建的区县、合作方、点位、账号全冲掉。
典型症状：页面还开着（区域列表是旧的），点保存报「区县不存在：C-01」「区域不存在：C-0x」。

安全顺序（务必照做）：

```bash
cd server
node tools/sync-online.js pull     # 1) 线上库 → 本地 data/db.json
#   ……部署 server……
node tools/sync-online.js check    # 2) 核对条数，不一致会 exit 2 提醒
```

- `check` 只读；`pull` 会把拉取前的本地文件存成 `data/db.before-pull.json`；
  `push` 是本地覆盖线上（带 confirm），只在需要回滚时用。
- 搬运接口：`GET /api/admin/backup`、`POST /api/admin/restore`（body 需 `confirm: "RESTORE"`），
  都要最高权限 `*`，且**导出的整库带密码散列与 openid，属于敏感数据，不要外传**。
- 页面侧兜底：写操作遇到「不存在」类错误会提示「页面数据已过期，请按 F5 刷新后重试」；
  新增/编辑合作方、新增/编辑/划转/删除区域前都会先拉一次最新数据，避免拿过期区县提交。
- 验收合格落点：`node tools/fix-accepted-at.js`（演练）/ `--write`（写盘）。给早期版本只写了
  `accepts` 记录、点位没有 `acceptedAt` 的历史数据补落点，幂等，已有值不动。
- 线上联调：`node tools/verify-accept-status-online.js`（自动 backup → 判合格/重复判/撤销/复验 → restore）。
  同类脚本还有 `verify-build-hold-online.js`、`verify-photo-slots-online.js`、`verify-scheme-edit-online.js`、
  `verify-attachment-online.js`；**跑完请删掉 `data/db.verify-*.json`**，这些快照含密码散列与 openid，不该进部署包。
- `tools/sync-online.js pull` 的「拉取前快照」与 `tools/repair-builds.js --write` 的「修复前快照」
  现在都写到项目根目录 `备份/`，不再落在 `server/data/`——云托管是整包上传，data/ 里的大快照会被一起打进容器。

### 清空业务数据（准备录真实数据时用）

```bash
POST /api/admin/purge   { "confirm": "PURGE", "scope": "business" }
```

- **不能只删 `points`**：`stations.pointId`、`schemes.pointId`、`tasks.pointId`、`accepts.pointId`
  都是必填外键，只删点位会留下一整片悬空引用，页面直接报「引用不存在」。所以按依赖整条清。
- `scope: "business"`（默认）清 14 个集合：点位、站点、柜位、方案、施工任务、完工资料、验收、
  合同、表计、账单、巡检、工单、消息、地图标记；`scope: "chain"` 只清前 12 个（保留消息与标记）。
- **保留**：区域、合作方、租户、账号、角色、参数、操作日志（`logs` 只增不删，清理动作本身要留痕）。
- 清理前自动把整库写到 `data/backup-purge-<时间>.json` 并返回文件名；容器重启该文件会丢，
  所以调用方应同时用 `GET /api/admin/backup` 在本地留一份（本项目存在 `换电站管理/备份/`）。
- 回滚：`POST /api/admin/restore { "confirm": "RESTORE", db: <备份里的 db> }`。
- 空库再调用是幂等的：`total: 0`、不再写备份文件、不动数据。

### 清库用脚本，别手点

```bash
cd server
node tools/purge-online.js            # 体检：备份到 备份/ 并列出各集合条数
node tools/purge-online.js --write    # 真清空（scope=business），清完自动复核账号仍在
```

脚本会：① 先 `GET /api/admin/backup` 把整库写到 `换电站管理/备份/backup-线上清空前-<时间>.json`；
② 打印业务集合与保留集合条数；③ `--write` 才调 purge；④ 清完立刻复核「业务归零 / 账号数未变」。
清库后务必再 `node tools/sync-online.js pull`，否则本地旧库会在下次部署时把数据推回去。

## 七、两端如何接入

**PC 端**（`PC端/index.html`）：启动时 `GET /api/bootstrap`，成功后覆盖本地常量，左下角显示「统一数据库 · 已连接」；接口不可用时回退内置演示数据并显示「离线演示」。

**小程序**（`utils/config.js`）：

```js
apiBase: 'https://你的域名/api'   // 必须是 https，且在小程序后台配置为 request 合法域名
```

未配置或不可达时自动降级到本地 `utils/store.js`，功能仍可点通但不进共享库。

## 八、微信手机号登录（小程序侧）

小程序不发短信、不要密码：按钮给出 `code`，服务端凭 `AppID + AppSecret` 向微信换手机号，再查 `users.phone` 签发令牌。

配置二选一（环境变量优先）：

```bash
WX_APPID=wx883f6f12ba310053 WX_SECRET=xxxxx     # 环境变量
# 或 server/data/wx.json: { "appid": "...", "secret": "..." }
```

- 线上已配好 `data/wx.json`；`GET /api/auth/methods` 的 `wxConfigured` 表示是否可用。
- 取 token 走 `stable_token`（失败回退普通 token），避免与其他系统共用 appid 时互相顶掉。
- **未配置**时才允许直接提交 `phone` 做演示兜底；配置后自动关闭（`WX_PHONE_MOCK=0` 可强制关闭）。
- 自检：`node tools/check-wx.js` → 打印配置、token、换手机号接口三步结果。
- 微信侧要求：已认证的非个人主体小程序、基础库 ≥ 2.21.2。

## 八之二、小程序登录（openid + 手机号匹配）

手机号快速验证要求小程序「非个人主体 **且已认证**」；未认证时微信直接返回
`getPhoneNumber:fail operateWXData:fail jsapi has no permission`（errno 102），不发 code。
所以主通道改用 openid + **手机号匹配**，不要密码、不要短信、也不要管理员先代绑：

```
wx.login() code → POST /api/auth/wx-openid { code, phone? }
  ├─ openid 已记在某个账号上 → 直接签发令牌（打开即进）
  ├─ 未记过 + 没带 phone      → 返回 { needPhone: true }，登录页给手机号输入框
  └─ 未记过 + 带了 phone      → 按 users.phone 匹配账号
        匹配上 → 把这个 openid 记到账号上 + 签发令牌（boundNow: true）
        没匹配 → 404 NO_ACCOUNT「该手机号还没有开通账号」
        已被别的微信占用 → 409 WX_TAKEN（提示先在 PC 端解绑）
```

- **绑定是登录的副产物**：手机号对上了就自动记下微信，之后打开小程序直接进，没有「绑定码」这一环。
- 一个手机号只对一个微信；换手机/换人时管理员在 PC 端「用户 · 权限 · 日志」点「解绑微信」，
  对方用手机号重新登录即可（`DELETE /api/users/:id/openid`，`user.manage`）。
- 手机号因此是身份凭据：注册账号必须填**对方真实手机号**（PC 端注册表单里已写明）。
- 接口只下发掩码（`oTes****0001`），完整 openid 永不出服务端（`sanitizeUser` 已剔除）。
- 测试可用 `WX_OPENID_MOCK=1` + `{ openid, phone }` 直通；线上不设该开关。
- 已认证主体仍可用「微信手机号一键登录」（`POST /api/auth/wx-phone`），走的是换手机号那条路。

### 登录失败怎么查：`GET /api/auth/diag`（免登录）

真机上「登录失败，请检查网络」这句话本身不含任何信息，必须分清三种情况：

| diag 返回 | 含义 | 处理 |
| --- | --- | --- |
| `tries === 0` | 服务端**从未收到**小程序的登录请求 | 微信后台「开发管理 → 开发设置 → 服务器域名 → request 合法域名」登记后端域名（必须 https、已备案） |
| `tokenOk === false` | 服务端取不到微信 `access_token` | 看 `tokenErr`；多为 appid/secret 写错或被重置 |
| `lastTry.errcode` | 微信拒了 code | `40029`/`40163`：code 已被用过或过期（重复点击、多端同时登录）；`40013`：小程序 appid 与服务端不一致 |

返回值只有脱敏信息（appid、掩码 openid、code 前 6 位、微信原始 errmsg），不含 secret。
小程序登录页失败时会自动拉这个接口，把结论显示在红色报错条下方，并可一键复制。

## 八之三、用户名登录（PC 端第二标识）

手机号是强制标识，用户名是可选别名——内部管理账号用短名（如 `Admin`）登录更省事：

- 字段：`users.username`，2–20 位、字母开头，只能字母数字与 `_ . -`；不区分大小写，全局唯一。
- 接口：`POST /api/auth/password-login` 的 `account`（兼容 `username` / `phone` 入参名），
  纯数字按 11 位手机号解析，其余按用户名解析；两条通道同一账号、同一份数据。
- 权限：仅 `user.manage` 可设置/修改用户名（本人不能给自己换登录名）。
- 锁定：错 5 次锁 10 分钟，按登录名各自计数。
- 密码下限已放宽到 4 位（内部短口令可用），弱口令黑名单仍生效。

内置管理账号用脚本生成（**同时写 `data/db.json` 与 `data/seed.json`**，
因为 `tests/*.test.js` 收尾会 `DB.reset()` 用种子库覆盖主库，只写主库会丢）：

```bash
node tools/add-admin.js                          # 建/重置 Admin / Admin
node tools/add-admin.js --name Boss --pwd Qs@8888
node tools/add-admin.js --dry                    # 只看会做什么
```

> ⚠ `Admin / Admin` 是内部演示口子，上线前改口令或停用。

## 八之四、区域（区县）管理

区县是四级台账顶层，也是合作方「区域属性」与数据范围边界。归属关系存两处
（`counties.partnerId`、`partners.countyIds`），**`saveRegion` 是唯一入口**，一次写两边；
直接走通用 `PUT /api/counties/:id` 只改前者，会让数据范围与页面显示不一致。

| 方法 | 路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/regions` | 按身份裁剪 | 列表 + 汇总 + `canManage`；合作方只回本主体区域 |
| POST | `/api/regions` | `region.manage` | 新增，编码自动 `C-01` 起（避开存量语义码 C-XS/C-YH） |
| PUT | `/api/regions/:id` | `region.manage` | 改名 / 改城市 / 改归属；`moveAssets` 一并划转资产 |
| DELETE | `/api/regions/:id` | `region.manage` | 仅空区域（无点位、无站点、未归属） |

约束与错误码：

| 场景 | 错误码 | 处理 |
| --- | --- | --- |
| 区域内仍有原合作方站点/点位，未确认划转 | `REGION_IN_USE` (409) | 勾选「同时划转站点与点位」或先到台账迁移 |
| 原合作方只剩这一个区域 | `PARTNER_NO_REGION` (409) | 先迁站点，或终止该合作方 |
| 目标合作方已终止 | `PARTNER_CLOSED` (409) | 换合作方或恢复合作 |
| 删除已归属 / 有资产的区域 | `REGION_ASSIGNED` / `REGION_IN_USE` (409) | 先解除归属、迁空资产 |
| 重名 / 名称不合法 | `REGION_EXISTS` (409) / `INVALID` (400) | 2–20 字、全站唯一 |

> 所有校验都在改数据之前完成：`load()` 返回的是进程内同一份对象，
> 先改后抛会让库停在半改状态，下一次 `save()` 就把脏数据写盘。

## 九、测试

```bash
node tests/api.test.js                              # 后端 45 项
node tests/auth.test.js                             # 登录与账号 33 项（含用户名登录）
node tests/wx-openid.test.js                        # 小程序登录（openid + 手机号匹配）+ 登录诊断 17 项
node tests/partner.test.js                          # 合作方模块 31 项
node tests/region.test.js                           # 区域管理 20 项（含脏数据防护）
node tests/backup.test.js                           # 整库备份/恢复/清空业务数据 11 项
node tests/photo.test.js                            # 现场照片上传/取图/归属 20 项
node tests/attachment.test.js                       # 方案附件上传/格式限制/下载头/方案联动 14 项
node tests/scheme-edit.test.js                      # 方案修改与锁定窗口/任务单同步 8 项
node tests/build-hold.test.js                       # 站点挂起/恢复/电表首读与柜体信息 15 项
node tests/accept-status.test.js                    # 验收合格落点/重复判定拦截/撤销合格/复验轮次 8 项
node tests/point-dedup.test.js                      # 同现场判定 + 照片/备注回填 8 项
cd ../PC端
node tests/pages.test.js                            # 15 页渲染 + 交互入口 + 备注展示 31 项
node tests/detail-panel.test.js                     # 点位/站点详情面板 30 项
node tests/scheme-attachment.test.js                # 方案附件渲染（图片/PDF/历史文件名）27 项
node tests/empty-data.test.js                       # 清库后各页面不崩 23 项
node tests/region-page.test.js                      # 区域管理页 32 项
node tests/identity-render.test.js                  # 按身份渲染 35 项
node tests/login.test.js                            # PC 端登录 11 项
node tests/tabs.test.js                             # 顶部多页签：新开/切换/关闭/越权清理/落盘恢复 24 项
node tests/build-hold-page.test.js                  # 建设与验收页挂起横幅 / 恢复按钮 / 电表首读 13 项
node tests/accept-status-page.test.js               # 验收合格后状态同步 / 结案块 / 撤销返工 / 启用页认验收 23 项
cd ../小程序/src/换电站管理
node tests/store.test.js                            # 数据层 69 项（含站点挂起、电表选填、验收状态推导）
node tests/construction-page.test.js                # 站点建设页：看方案/挂起/照片分类/验收状态 58 项
node tests/ui-audit.js                              # 静态审计 26 项
node tests/ui-smoke.js                              # 全页面冒烟 127 项
node tests/remote-link.test.js                      # 两端一致性 30 项
node tests/login-flow.test.js                       # 登录端到端 21 项
node tests/openid-login.test.js                     # 手机号匹配登录端到端 21 项
node tests/login-page.test.js                       # 登录页静态检查（无绑定码 / 手机号主入口）19 项
node tests/online-link.test.js                      # 线上连通 13 项
```

> 测试文件开头会设 `WX_PHONE_MOCK=1`（本机造不出微信 code），线上不设该开关，因此手工手机号在线上会被拒。
