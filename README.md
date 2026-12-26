# ios7-template

> **Objective-C 原生壳 + TypeScript 编译 ES5 跑 iOS 7 JavaScriptCore（JSC）** 的六边形同源仓库模板。

同一份 TypeScript 业务代码同时运行在 **iOS 7 JavaScriptCore (ES5.1)** 与 **Node.js (本地开发 / 2 秒离线仿真测试)**，并通过自动化测试固化目录分层、文件命名、AST 依赖矩阵、JSC API 兼容与三方桥接符号契约。

---

## 快速开始（基于本模板开启新项目）

### 1. 修改单一事实来源 `app.manifest.json`

只需编辑 `app.manifest.json` 中的项目元信息（应用名、Bundle ID、Daemon 名、Tweak 名、Darwin 通知前缀、端口、TCC 服务列表等）：

```json
{
  "name": "my-ios7-tool",
  "displayName": "MyTool",
  "bundleId": "com.local.mytool",
  "daemonName": "mytoold",
  "daemonLabel": "com.local.mytoold",
  "tweakName": "MyToolToggle",
  "notifyPrefix": "com.local.mytool",
  "runtimeDir": "/var/mobile/Library/MyTool",
  "defaultPort": 8787
}
```

### 2. 一键同步原生配置

```bash
npm install
npm run sync:manifest
```

该命令会自动更新 `package.json`、`src/native/includes/AppGeneratedConfig.h`、各子工程 `Makefile`、`Info.plist`、`entitlements.plist`、`LaunchDaemon.plist` 与 `TweakFilter.plist`。

### 3. 本地开发与测试

```bash
npm run typecheck   # 严格 TypeScript 类型检查
npm test            # 构建 ES5 + 架构门禁 + ES5/JSC API 兼容扫描 + 核心单测 + Node vm 仿真
npm start           # 启动 Node.js 本地调试服务（默认 http://127.0.0.1:8787/）
```

### 4. 编译 iOS 7 原生壳（`.ipa` + `.deb`）与秒级热更新

```bash
# Windows (自动调用 WSL2) / Linux / macOS 自举 Theos 打包 dist/*.ipa 与 dist/*.deb
npm run build:ios7

# 原生壳安装一次后，日常只热更新 JS 逻辑（<1 秒生效，无需重编 ObjC）
IOS_HOST=192.168.1.42 npm run deploy:js
```

---

## 目录结构

```text
.
├── app.manifest.json          # 单一事实来源
├── assets/                    # 单页 ES5 index.html + 双态图标
├── build.ts                   # TS -> ES5 构建 + acorn 语法 & iOS 7 JSC API 静态门禁
├── scripts/
│   ├── sync-manifest.ts       # manifest -> ObjC/Makefile/plist 同步与漂移校验
│   ├── build-ios7.ts          # 自举 Theos/SDK/Clang/ldid 编译链（支持 Windows WSL2）
│   ├── package-ios.sh         # 打包扁平 .ipa / .deb（含 libtinfo5 垫片与 .dSYM 清理）
│   └── deploy-js.ts           # SCP 覆盖 main.js + Darwin notify 热重载 JSContext
├── src/
│   ├── shared/                # 零依赖纯 ES5 编解码、校验与跨层类型
│   ├── port/                  # 平台无关契约接口 (*-port.ts)
│   ├── core/                  # 纯业务逻辑（路由、会话生命周期）
│   ├── adapter/               # 平台适配层 (cocoa-*.ts / node-*.ts)
│   ├── host/                  # 极薄组装入口 (仅 ios7.ts 与 node.ts)
│   └── native/                # ObjC 原生底座 (app / daemon / tweak / includes)
├── tests/                     # 架构断言、ES5/API 兼容、核心单测、Node vm 仿真
└── ARCHITECTURE.md            # 分层规则、命名断言、JSC 双铁律与新增能力清单
```

详细架构治理规范与开发清单请参阅 [ARCHITECTURE.md](./ARCHITECTURE.md)。
