# DSH 桌面端（自己调试过的版本）

这台机器上**实际在跑的那份 DSH Desktop**：上游 `deepseek-ai/deepseek-harness` **0.2.2-rc.3**
+ **5 个文件被改（+207 / −11 行）+ 2 个新增文件**。

> 为什么不是"整个 9.2 GB 目录"：那里面有 8.5 GB 是 `node_modules`，可一键重装；
> 真正属于"你自己调试出来的东西"只有下面这 7 个文件。**备份的是改动，不是缓存。**

| 项 | 值 |
|---|---|
| 上游 | https://github.com/deepseek-ai/deepseek-harness |
| 基线 commit | `38a6a5c965aa99ab525161efb7cc5cf1fe62fced`（release dsh 0.2.2-rc.3） |
| Node / pnpm | 24.21.0 / 11.28.5 |
| 本机路径 | `J:\dsh-022rc3` |
| 采集时间 | 2026-11-30 |

---

## 目录

```
patches/
  dsh-desktop-0.2.2-rc.3-local.patch   对着基线 commit 的完整 diff（5 个文件）
  NEW-files/                           2 个新增文件原文（untracked，diff 里没有）
source/                                改后文件的**完整原文**，可直接覆盖
build/                                构建配置：root/（仓库根 manifest + pnpm-lock/workspace）、desktop/（apps/desktop manifest + tsdown/tsconfig/electron-builder）、desktop-runtime.json
upstream.json                          上游身份（commit / 版本 / 改动清单）
manifests/                             逐文件 sha256
recovery/restore.ps1                   把 source/ 覆盖回一个干净的 checkout
```

## 改了什么（5 处 + 2 个新文件）

### 1. `apps/desktop/scripts/prepare-primary-runtime.ts` —— 启动不再重复解压运行时

新增 `reusePreparedRuntime()`：按 `payloadDigest` + Desktop 版本 + `node/bin/node(.exe)` 是否存在
判断"已准备好的运行时还能不能用"，能复用就直接 `smoke` 通过返回，**跳过解压 + 拷贝约 1 GB**
（Python 发行版 / wheels / Node / pnpm）。smoke 失败则回退到完整重建。

### 2. `apps/desktop/src/host-process.ts` —— 宿主进程堆上限拉到 16 GB

```ts
'--max-old-space-size=16384',
'--heapsnapshot-near-heap-limit=1',
```

### 3. `packages/boot/hmr/src/index.ts` + 新增 `fingerprint.ts` / `fingerprint.spec.ts` —— **HMR 指纹改成语义级**

这是最重要的一处。上游的 HMR 是**字节级**比对（`readFileSync(filename,"utf8")` 整文件比较），
改一行注释、加个空行都会触发 `reconcileProfile()` → 插件重组 → Agent dispose → 前端输入框永久 disabled。

本地改成**语义指纹**：忽略注释 / 空白 / 缩进等不改变语义的差异，只有真正的配置变化才重载。
新增的 `fingerprint.spec.ts` 是它的测试。

> 判断生效没有：`Select-String -Path <你的 dsh-desktop>\lib\index.js -Pattern 'semantic:' -SimpleMatch`
> —— **有输出才说明编译进去了**，只改源码不重新构建是不生效的。

### 4/5. `packages/session-query/session-log-export/src/index.ts` + `src/client/index.ts` —— 会话日志导出增强

服务端 +60 行、客户端 +79 行（新增导出相关能力）。

---

## 怎么重建（新电脑 / 重装后）

```powershell
# 0) 先关掉换行符自动转换，否则打出来的文件是 CRLF，和本机原文件（LF）字节不同
git config core.autocrlf false

# 1) 拉上游，切到基线
git clone https://github.com/deepseek-ai/deepseek-harness.git J:\dsh-022rc3
cd J:\dsh-022rc3
git checkout 38a6a5c965aa99ab525161efb7cc5cf1fe62fced

# 2) 打补丁（或直接覆盖 source/ 下的同名文件，二选一）
git apply --check  <本仓库>\patches\dsh-desktop-0.2.2-rc.3-local.patch
git apply          <本仓库>\patches\dsh-desktop-0.2.2-rc.3-local.patch
copy <本仓库>\patches\NEW-files\fingerprint.ts       packages\boot\hmr\src\fingerprint.ts
copy <本仓库>\patches\NEW-files\fingerprint.spec.ts  packages\boot\hmr\tests\fingerprint.spec.ts

# 3) 依赖 + 构建
corepack enable
pnpm install
pnpm run build:desktop          # 产出 apps/desktop/.desktop-build/
pnpm run package:desktop:win:x64:dir   # 需要可分发目录时再跑这个

# 4) 验收：语义指纹真的编进去了
Select-String -Path 'J:\dsh-022rc3\apps\desktop\.desktop-build\**\lib\index.js' -Pattern 'semantic:' -SimpleMatch
```

**注意**：`build/` 里的 `pnpm-lock.yaml` 是当时的锁定版本，重建时如遇依赖漂移，
优先 `pnpm install --frozen-lockfile`。

## 恢复脚本

```powershell
pwsh -File recovery/restore.ps1 -UpstreamRoot J:\dsh-022rc3 -Check
pwsh -File recovery/restore.ps1 -UpstreamRoot J:\dsh-022rc3 -Apply    # 会先备份被覆盖的文件
```

## 不进仓库的东西

| 排除 | 原因 |
|---|---|
| `node_modules`（8.5 GB） | `pnpm install` 重建 |
| `.desktop-build/`（0.35 GB，含 265 MB 运行时） | 构建产物，按上面的命令重建 |
| `*.bak-*` 改前副本 | 噪音（改动本身已在 diff 里） |
| 其它未改动源码 | 上游公开仓库里有 |
