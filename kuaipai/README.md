# 快拍 Kuaipai

给 DeepSeek Harness（DSH）桌面版用的 Android USB 拍照传图插件。

用数据线连好 Android 手机，在 DSH 任意对话的输入框里输入「快拍」，手机就进入拍照监听：之后拍的每张新照片会按拍摄顺序自动出现在**当前输入框的附件栏**，等你手动按发送。不自动发送，不安装手机 App，不修改手机相册。

当前版本：**1.1.0**，目前只面向 **Windows**。

## 它是怎么工作的

- `plugin/` 是 DSH 插件本体：输入框下方的「快拍 · 待命」胶囊、识别「快拍」指令、把新照片放进附件栏
- `plugin/server.mjs` 是随插件自带的本机后端：通过 Android 官方 ADB 只读地列出并读取手机相机里的新照片，文件只通过 USB 在本机流转
- `scripts/get-adb.ps1` 是可选的小工具：从 Google 官方地址下载 Windows 版 platform-tools，供不想手动配置 ADB 的人使用

## 使用前提

- Windows 10 / 11 上的 DeepSeek Harness 桌面版
- 一根能传数据（不只是充电）的 USB 数据线，Android 手机
- 手机已打开「开发者选项 → USB 调试」；第一次连接时在手机上点「允许 USB 调试」
- Android 官方 ADB（`platform-tools`）。它属于 Google 的第三方工具，**没有放进本仓库**，下面会讲怎么准备
- Node.js 18 或更高版本。DSH 桌面版一般自带运行时，插件会优先使用它，不需要另外装

## 安装步骤

### 1. 获取本仓库

```powershell
git clone https://github.com/bambooluck/dsh-plugins.git
```

也可以在 GitHub 页面点 Code → Download ZIP，然后解压到一个你找得到的位置（路径里有空格或中文都可以）。

### 2. 准备 ADB（连手机的工具）

三选一即可：

**方式 A（推荐新手）：运行下载脚本**

在仓库根目录打开 PowerShell：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\get-adb.ps1
```

脚本只从 Google 官方地址下载 `platform-tools-latest-windows.zip`，解压到：

```text
%LOCALAPPDATA%\Kuaipai\adb\platform-tools\adb.exe
```

快拍会自动找到这里。如果下载较慢或网络需要代理，可以加代理参数，例如：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\get-adb.ps1 -Proxy http://127.0.0.1:7890
```

想重新下载时加 `-Force`。如果已经手动下好了官方 zip，也可以离线解压，例如 `-ZipPath D:\Downloads\platform-tools-latest-windows.zip`。

**方式 B：已经装过 ADB**

如果 `adb` 已经在系统 `PATH` 里，或者装了 Android Studio（默认在 `%LOCALAPPDATA%\Android\Sdk\platform-tools`），快拍会自动识别，不用再下载。

**方式 C：手动下载**

从 Google 官方页面下载 Windows 版 platform-tools：<https://developer.android.com/tools/releases/platform-tools>

解压后让 `adb.exe` 位于下面任意一个位置即可：

- `%LOCALAPPDATA%\Kuaipai\adb\platform-tools\adb.exe`
- `kuaipai\plugin\adb\platform-tools\adb.exe`（放在插件目录旁边，仅本地直接加载时有效）
- 系统 `PATH` 中能找到 `adb.exe`

也可以用环境变量 `KUAIPAI_ADB` 直接写 `adb.exe` 的完整路径。

### 3. 把插件装进 DSH

1. 打开 DeepSeek Harness 桌面版，进入「插件 / Plugins」页面
2. 选择「添加插件 / Add plugin」一类的本地安装入口，选中本仓库里的 **`kuaipai\plugin`** 文件夹（里面直接有 `package.json`，不是选整个仓库，也不是选 `kuaipai`）
3. 安装完成后确认插件列表里有「快拍」且已启用；按 DSH 提示重开或新开一个会话
4. 对话输入框下方出现「快拍 · 待命」胶囊，就说明插件界面的部分已经加载好了

> DSH 不同版本的插件安装入口名称可能略有差别。快拍使用的是标准本地插件包结构；如果安装时 DSH 提示版本不兼容，请以你当前 DSH 版本的提示为准。

### 4. 连手机并开始

1. 用数据线把手机连到电脑，解锁手机；手机上弹出「允许 USB 调试吗？」时点允许（建议勾选始终允许这台电脑）
2. 可以先在 PowerShell 运行 `adb devices` 检查：列表里手机序列号后面显示 `device` 才是就绪；显示 `unauthorized` 表示还没在手机上点允许
3. 在 DSH 对话输入框里输入「快拍」两个字（不用按发送，输入框内容正好是这两个字就会触发），或者点输入框下方「快拍 · 待命」胶囊
4. 胶囊变成「快拍 · 监听中」后，用手机相机拍一张新照片；几秒后它会出现在当前输入框的附件栏，写着「照片已放进输入框，等你自己发送」
5. 确认照片没问题，由你自己按发送。再拍一张也会继续进来
6. 想停止时点一下胶囊切换，或者直接拔掉数据线；拔线后停止监听，还没放进输入框的临时照片会被清理

## 它只拍新照片，不会翻你的旧相册

- 开始监听时先记下手机相机里已有的文件，旧照片不会导入
- 只认开始监听之后新出现（或新写入完成）的照片，按拍摄时间排序，连拍也按顺序
- 默认只读手机相机目录 `/sdcard/DCIM/Camera` 下的图片，忽略文件名里带 `Screenshot` 的截图；支持 JPG / PNG / WebP / HEIC / HEIF
- 同一张照片即使换了文件名也只出现一次
- 全程只通过 ADB 读取，不往手机写入、不删除手机照片、不改相册，也不需要在手机上装任何东西

## 隐私与临时文件

- 后端只监听 `127.0.0.1`（本机回环），只允许回环地址上的 DSH 页面跨域访问，其他网站不能调用它；没有云端账号，也不向任何服务器上传照片
- 照片经 USB 读到本机后，临时放在插件目录的 `work/` 下；你手动发送后临时副本立即删除
- 拔线、停止监听或退出 DSH 时清理未发送的临时照片
- ADB 自己的运行状态放在插件目录的 `adb-home/`，错误只在内存/进程输出里，不另外落盘写日志
- **DSH 自己的对话记录和附件**由 DSH 保存在它原本的数据目录里，这是 DSH 的正常行为，不属于快拍插件的临时文件
- 仓库里不包含 ADB 二进制、日志、缓存或任何真实照片

## 常见问题

**一直显示「快拍服务未启动」**

多半是 Node 没找到或插件目录不完整。确认 `kuaipai\plugin` 里同时有 `index.js`、`client.js`、`server.mjs` 和 `package.json`；确认系统装了 Node.js 18+，或者你使用的是自带完整运行时的 DSH 桌面版。也可以用环境变量 `KUAIPAI_NODE` 指定 `node.exe` 的完整路径后重开 DSH。

**提示「没找到 ADB」或「ADB 没启动起来」**

按上面第 2 步准备 ADB，然后完全退出并重开 DSH，让插件重新启动后端。若仍失败，打开 PowerShell 运行 `adb version` 和 `adb devices` 看具体报错。

**提示「手机没允许 USB 调试」**

解锁手机，看屏幕上有没有 RSA 授权弹窗，点「允许」。如果没弹出，可以在手机上撤销 USB 调试授权后重新插线，或检查是否装了手机厂商的驱动/换一根能传数据的线。

**提示「没检测到手机」或「读不到手机相机文件夹」**

确认数据线不是只能充电的线、手机已解锁、USB 模式允许文件传输/调试；部分手机需要把 USB 连接模式切到「传输文件」。如果 `adb devices` 能看到手机但读不到相机目录，可能是厂商把相机照片放在别的目录，当前版本只支持 `/sdcard/DCIM/Camera`。

**照片没出现在 DSH 里，但胶囊显示监听中**

先确认拍的是新照片且尺寸足够大、已经稳定保存；某些手机连续拍摄时文件需要一两秒才写完。再确认当前会话页面在最前面、相机照片不是存在 SD 卡或其他自定义目录。仍不行时停止再重新输入「快拍」试一次。

**能不能同时连多台手机？**

当前版本一次只监听一台手机，默认取第一台状态为 `device` 的设备。

**端口冲突怎么办？**

后端固定使用本机 `127.0.0.1:38456`，同一时间只跑一个快拍服务。如果这个端口被别的程序占用，服务会启动失败；目前没有在界面里提供改端口的功能。

## 已知限制

- 仅在 Windows 上测试和验证；macOS / Linux 没有验证
- 只在较新的 DSH 桌面版和一台 Android 手机上做过实际联调；DSH 插件接口若发生大改，旧版插件可能需要更新
- 只支持默认相机目录，不保证所有厂商的自定义相机路径、动态照片、RAW 等格式
- 一次一台手机；固定端口；没有自动更新器
- 需要手动在手机弹窗里允许 USB 调试；手机锁屏或断线时会停止监听

## 目录结构

```text
kuaipai/
├── README.md                 本说明
└── plugin/                   DSH 插件包 dsh-jianglan-kuaipai 1.1.0
    ├── package.json          插件清单
    ├── index.js              DSH 宿主入口：启动随包自带的后端
    ├── server.mjs            本机 ADB 监听后端
    ├── client.js             输入框下方胶囊和照片注入
    ├── cordis.patch.yml      DSH 插件挂载配置
    ├── icon.svg              图标
    ├── locale/               中英文界面文案
    └── docs/DETAIL.md        插件内说明
```

## 许可证

[MIT License](../LICENSE)，Copyright (c) 2026 bambooluck。Android platform-tools 是 Google 的第三方软件，不包含在本仓库中，受其自身许可约束。
