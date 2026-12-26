# 架构与治理规范 (ARCHITECTURE)

本文档定义 `ios7-template` 的强制架构约束。所有核心约束均已固化在 `tests/architecture.ts`、`tests/compat.ts` 与 `build.ts` 中，任何破坏均会在 `npm test` 阶段直接失败。

---

## 1. 六边形单向依赖矩阵（AST 静态门禁）

TS 五层（`shared`、`port`、`core`、`adapter`、`host`）均要求**严格单层扁平**（严禁嵌套子目录）：

| 目录 | 允许依赖 | 严禁依赖 |
| :--- | :--- | :--- |
| `src/shared` | 仅 `shared`（纯 ES5 标准库） | 其它所有目录、`node:*`、第三方运行时包 |
| `src/port` | `shared` | `core`、`adapter`、`native`、`host`、`node:*` |
| `src/core` | `port`、`shared` | `adapter`、`native`、`host`、`node:*` |
| `src/adapter` | `port`、`shared`、同平台前缀 `adapter`（`node-*` 可引入 `node:*`） | `core`、`host`、跨平台 `adapter`（`cocoa-*` 禁 `node:*`） |
| `src/host` | `core`、`port`、`shared`、对应平台 `adapter`（薄装配 `<=120` 行） | `ios7.ts` 禁 `node:*` 与 `node-*` |
| `src/native` | `src/native/includes` 与 iOS 系统框架 | `.ts` 文件；`daemon` 严禁链接 `UIKit` |

---

## 2. 文件命名断言

| 层级 | 强制正则 / 白名单 | 禁止规则 |
| :--- | :--- | :--- |
| `src/shared/` | `^[a-z0-9]+(-[a-z0-9]+)*\.ts$` | 禁 `utils.ts`、`helpers.ts`、`common.ts`、`index.ts`、`http.ts`、`fs.ts`、`ios7.ts`、`node.ts` 等 |
| `src/port/` | `^[a-z0-9]+(-[a-z0-9]+)*-port\.ts$` | 禁 `node`/`cocoa`/`wsh`/`activex`/`sqlite` 等实现词 |
| `src/core/` | `^[a-z0-9]+(-[a-z0-9]+)*\.ts$` | 同 `shared` 黑名单，强制按业务领域命名 |
| `src/adapter/` | `^(cocoa\|node)-[a-z0-9]+(-[a-z0-9]+)*\.ts$` | 必须带平台前缀 |
| `src/host/` | 精确白名单 `['ios7.ts', 'node.ts']` | 禁额外入口，每文件 `<= 120` 行 |
| `src/native/` | 顶层仅 `Makefile` + `app`/`daemon`/`includes`/`tweak`；源码 `UpperCamelCase.m/.h`（`main.m`/`Tweak.m` 例外） | 禁 `.ts` 文件 |
| `assets/` | 仅单一 `index.html` 作为 HTML 文件 | 禁多 HTML 碎片页 |
| `dist/` | 严格扁平零子目录，仅允许单一目标 `.js`（及 `.ipa`/`.deb`） | 禁子目录、禁提交外部二进制工具 |

---

## 3. iOS 7 原生壳与 JSC 双铁律

1. **单一串行 GCD 队列托管全部 `JSContext` 调用**：
   `src/native/daemon/main.m` 中所有脚本加载、HTTP 请求回调、Timer 触发与 Darwin Notification 响应全部收敛到单一串行队列 `APP_QUEUE_LABEL`，杜绝 JSC 多线程竞态崩溃。
2. **数据面下沉原生、控制面保留 JS**：
   大文件上传在 C 层非阻塞 Socket 直接流式落盘至临时文件，仅向 JS 传递 `HttpRequest.bodyFilePath`；大文件下载通过 `HttpResponse.filePath` 由 C 层直接从磁盘流式回写 Socket，彻底避免 JSC 堆内存膨胀与 Base64 开销。
3. **最小权限与零 UIKit 后台进程**：
   `src/native/daemon/Makefile` 严禁链接 `UIKit`，`LaunchDaemon.plist` 强制 `UserName = mobile`；桌面点击由 SpringBoard 插件 `src/native/tweak/Tweak.m` 原地拦截并热切双态图标。
4. **跨沙盒零依赖 IPC 组合拳**：
   `src/native/includes/AppIPC.h` 封装 `<notify.h>` 64 位寄存器状态同步 + `writeToFile:atomically:YES` 原子 plist 载荷传递；`src/native/includes/AppRuntime.h` 封装 `dlopen`/`dlsym` + 显式 `IMP` 反射调用。

---

## 4. 新增一项跨端能力的 5 步清单

当需要新增原生系统能力（例如新的硬件/系统服务接口）时，按顺序执行：

1. **定义契约 (`src/port/*-port.ts`)**：只依赖 `src/shared/types.ts`，不暴露任何 Objective-C 或 Node 类型。
2. **编写纯业务 (`src/core/*.ts`)**：仅调用 Port 接口，并在 `tests/core.ts` 用内存替身覆盖单测。
3. **注册三方对齐的原生桥接**：
   - 在 `src/native/daemon/main.m` 注册 `ctx[@"__ios7YourAction"] = ...`
   - 在 `src/adapter/cocoa-bridge.ts` 将 `__ios7YourAction` 加入 `IOS7_BRIDGE_SYMBOLS` 与接口定义
   - 在 `tests/hosts.ts` 将同名 mock 加入 `IOS7_VM_MOCK_SYMBOLS` 与 `vm` sandbox
4. **实现两端适配器**：分别在 `src/adapter/cocoa-*.ts` 与 `src/adapter/node-*.ts` 实现 Port。
5. **运行全量门禁**：执行 `npm run typecheck && npm test`，验证 AST 依赖矩阵、三方桥接对齐、ES5/JSC API 兼容与 Node `vm` 仿真全部通过。
