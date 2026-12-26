### 一、使用objc做壳，使用typescript编译为jsc可以使用的javascirpt做实现

1. **架构设计：跨越 20 年运行时代差的六边形同源架构**
   - **核心与平台彻底解耦**：[`FilePort`](file:///home/antigravity/rarnhe/windows11-ios7-transfer/src/port/file-port.ts) 与 [`HttpPort`](file:///home/antigravity/rarnhe/windows11-ios7-transfer/src/port/http-port.ts) 定义零平台依赖契约，[router.ts](file:///home/antigravity/rarnhe/windows11-ios7-transfer/src/core/router.ts)、[album.ts](file:///home/antigravity/rarnhe/windows11-ios7-transfer/src/core/album.ts) 与 [media.ts](file:///home/antigravity/rarnhe/windows11-ios7-transfer/src/shared/media.ts) 以同一份业务代码同时驱动 **Node.js (ESNext)**、**iOS 7 JavaScriptCore (ES5.1)** 与 **Windows WSH JScript (IE6/ES3)**。
   - **数据面下沉原生、控制面保留 JS**：大文件 I/O 在 WSH 侧交由内嵌 C# `.NET TcpListener`（[activex-http-source.ts](file:///home/antigravity/rarnhe/windows11-ios7-transfer/src/adapter/activex-http-source.ts)）直接 `FileStream` 落盘，在 iOS 7 侧交由 [src/native/daemon/main.m](file:///home/antigravity/rarnhe/windows11-ios7-transfer/src/native/daemon/main.m) 的 C 层非阻塞 Socket 直接流式写入临时文件，仅向 JS 传递 `bodyFilePath`（零 Base64 膨胀），彻底打破旧 JS 引擎的内存瓶颈。
   - **前端并发与后端串行的精准匹配**：对 Windows 启用多连接并发池吃满带宽；对 iOS 7 采用「前端单连接直推 + 守护进程秒回 HTTP 200 + 后台 `MediaImportSerialQueue` 严格 FIFO 异步入库」，兼顾百倍提速与相册严格顺序。

2. **文件层级设计：扁平职责分层 + “架构即测试”**
   - `src/` 各 TS 分层（`port`、`core`、`shared`、`adapter`、`host`）严格单层扁平、按职责命名，`src/host/` 严格收敛为 [node.ts](file:///home/antigravity/rarnhe/windows11-ios7-transfer/src/host/node.ts)、[ios7.ts](file:///home/antigravity/rarnhe/windows11-ios7-transfer/src/host/ios7.ts)、[wsh.ts](file:///home/antigravity/rarnhe/windows11-ios7-transfer/src/host/wsh.ts)、[wsh_legacy.js](file:///home/antigravity/rarnhe/windows11-ios7-transfer/src/host/wsh_legacy.js) 四个入口，`dist/` 扁平无子目录。
     
     | 目录 | 允许依赖 | 严禁依赖 |
| --- | --- | --- |
| shared | 无（纯标准库） | 其它所有目录 |
| port | shared（及少量 core 领域模型） | adapter, native, host |
| core | port, shared | adapter, native, host |
| native | shared（及平台原生 API） | core, port, host |
| adapter | port, shared, native（及外部库） | host（尽量不直接依赖 core 实现） |
| host | 全部（仅用于组装与启动） | — |

   - [tests/architecture.ts](file:///home/antigravity/rarnhe/windows11-ios7-transfer/tests/architecture.ts) 与 [build.ts](file:///home/antigravity/rarnhe/windows11-ios7-transfer/build.ts) 将目录层级、文件命名、UTF-16LE `.reg` BOM 以及 `acorn` ES3/ES5 AST 扫描固化为自动化门禁，防止架构随迭代腐化。

3. **守护进程与越狱原生五件套协同**
   - **控制面与执行面分离**：SpringBoard 插件 [Tweak.m](file:///home/antigravity/rarnhe/windows11-ios7-transfer/src/native/tweak/Tweak.m) 在桌面原地拦截点击、热换双态图标并直开 Safari（零黑屏闪屏、关闭态零内存）；后台 `transferd` 严禁链接 `UIKit`、以 `mobile` 用户运行、全部事件收敛于单一串行队列 `com.local.transfer.queue`。
   - **顺应系统进程所有权边界**：以写入照片为例：不从外部暴力改写 `Photos.sqlite`，而是通过 [TransferPhotos.m](file:///home/antigravity/rarnhe/windows11-ios7-transfer/src/native/photos/TransferPhotos.m) 在数据库宿主 `assetsd` 主线程事务中创建 `kind=1550` 独立同步相簿并从相机胶卷（`savedPhotosAlbum` / `kind=1000`）双向关系摘除；视频走 `StoreServices` `SSDownloadKindMovie`（`feature-movie`），持久通知走 SpringBoard `BBDataProvider`（[TransferBulletinDataProvider.m](file:///home/antigravity/rarnhe/windows11-ios7-transfer/src/native/bulletin/TransferBulletinDataProvider.m)）。

---

### 二、后续开发越狱 iOS 7（Objective-C + JS）可直接沿用的资产

1. **「SpringBoard 零闪屏开关 + 无 UIKit LaunchDaemon + 热更新 `main.js`」底座**（[com.local.transferd.plist](file:///home/antigravity/rarnhe/windows11-ios7-transfer/src/native/com.local.jscdaemon.plist)、[Tweak.m](file:///home/antigravity/rarnhe/windows11-ios7-transfer/src/native/tweak/Tweak.m)、[daemon/main.m](file:///home/antigravity/rarnhe/windows11-ios7-transfer/src/native/daemon/main.m)）：一次编译原生壳，日常只覆盖 `main.js` 即可秒级热更新。
2. **跨沙盒零依赖 IPC 组合拳**：`<notify.h>` 64 位寄存器传信号 + 目标沙盒白名单目录（如 `/var/mobile/Media/PhotoData/...`）下的 `writeToFile:atomically:YES` 原子 plist 传载荷，比私有 XPC/Mach Port 更稳且易排障。
3. **JSC 桥接双铁律**：全局单一串行 GCD 队列托管一切 `JSContext` 调用；大二进制流在 C/ObjC 层旁路落盘，只向 JS 传文件路径。
4. **命令行守护进程 TCC 静默授权模板**：链接期 `-sectcreate __TEXT __info_plist`（[daemon/Makefile](file:///home/antigravity/rarnhe/windows11-ios7-transfer/src/native/daemon/Makefile)）配合 `.deb` `postinst` 写入 `TCC.db`。
5. **零私有头文件的运行时反射**：`dlopen` + `dlsym` 解析 Apple 权威常量符号 + `NSClassFromString` / 显式函数指针调用 `IMP`，无惧 ARC 警告与小版本差异。
6. **Windows/WSL 自举式 Theos 编译链与 Node `vm` 仿真测试**（[build-ios7.ts](file:///home/antigravity/rarnhe/windows11-ios7-transfer/script/build-ios7.ts)、[package-ios.sh](file:///home/antigravity/rarnhe/windows11-ios7-transfer/script/package-ios.sh)、[tests/hosts.ts](file:///home/antigravity/rarnhe/windows11-ios7-transfer/tests/hosts.ts)）：内置 `libtinfo5` 垫片、LF 管道、`.dSYM` 过滤防 `ldid` 崩溃，以及脱离真机的 2 秒本地回归测试。

---

