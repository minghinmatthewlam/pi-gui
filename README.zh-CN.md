# pi-gui

[English](./README.md) | 简体中文

面向 [`pi`](https://github.com/earendil-works/pi) 编码智能体的 Codex 风格桌面应用。

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![Latest release](https://img.shields.io/github/v/release/minghinmatthewlam/pi-gui?include_prereleases&label=release)](https://github.com/minghinmatthewlam/pi-gui/releases)
[![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Linux-lightgrey.svg)](#安装)

pi-gui 为 `pi` 在桌面上安了个家：以时间线形式呈现你的智能体会话线程、每个线程对应一个 git worktree、内置集成终端与行内 diff 查看器，以及多智能体编排能力——所有数据都以 `pi` 自身的会话文件为唯一事实来源。它只是 [`@earendil-works/pi-coding-agent`](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) 的一层 UI 外壳，而不是另一套独立的智能体运行时：会话管理、模型/认证配置、智能体执行全部走上游 `pi`。

![pi-gui 实际效果](./docs/assets/demo.gif)

<sub>展开一次工具调用、查看 diff 面板、使用集成终端，以及切换主题。（[更高质量 MP4](./docs/assets/demo.mp4)）</sub>

## 截图

| 线程时间线（深色）                                        | 线程时间线（浅色）                                         |
| --------------------------------------------------------- | ----------------------------------------------------------- |
| ![线程视图，深色主题](./docs/assets/thread-dark.png)      | ![线程视图，浅色主题](./docs/assets/thread-light.png)      |

| 行内 diff 查看器                           | 集成终端                                                |
| ------------------------------------------ | ------------------------------------------------------- |
| ![Diff 面板](./docs/assets/diff-dark.png)  | ![集成终端](./docs/assets/terminal-dark.png)            |

## 功能特性

- **线程化时间线** —— 每个会话以消息流和可折叠工具调用的形式渲染，风格与 Codex 一致。
- **每个线程一个 Git worktree** —— 可直接在工作区中开启线程（`Local`），也可在隔离的 git worktree 中运行，并行工作互不冲突。
- **多智能体编排** —— 编排线程可以创建并监督子工作线程。
- **集成终端** —— 通过 `node-pty` 提供的真实 PTY 终端，停靠在应用内。
- **行内 diff 查看器** —— 在侧边面板中查看已修改文件（用 <kbd>⌘/Ctrl</kbd>+<kbd>D</kbd> 切换）。
- **输入框小助手** —— 使用 `@` 提及文件，粘贴或拖拽图片附件直接进入提示词。
- **技能与扩展** —— 在专门的视图中管理 `pi` 技能（skills）与扩展（extensions）。
- **外观主题** —— 支持浅色与深色，并可选择主题预设。
- **系统通知** —— 智能体运行结束时发送操作系统通知。
- **会话归档** —— 把已完成的线程归档，保持侧边栏整洁。
- **用编辑器打开** —— 右键侧栏中的仓库（或 **pi 历史记录** 中的文件夹），用自动检测到的编辑器打开（VS Code、Cursor、Trae、JetBrains 等），也可以直接交给文件资源管理器。
- **多种模型供应商** —— 在 **Settings → Providers** 中通过 OAuth 或 API Key 连接模型供应商。

## 安装

pi-gui 目前处于公开测试阶段，支持 **macOS（Apple Silicon）** 和 **Linux（AppImage）**。

### 从 GitHub Releases 安装

从 [Releases 页面](https://github.com/minghinmatthewlam/pi-gui/releases) 下载最新的 `.dmg`（macOS）或 `.AppImage`（Linux）。

在 macOS 上，把 `pi-gui.app` 拖入 `/Applications` 并启动。发布版本已签名并经过公证。升级时下载更新的版本并替换应用即可。

### 使用 Homebrew 安装（macOS）

```bash
brew tap minghinmatthewlam/tap
brew install --cask pi-gui
```

使用 `brew upgrade --cask pi-gui` 升级。在测试阶段，Homebrew 升级后可能会提示你重新确认 macOS 权限或 Dock 位置。

### 从源码构建

参见 [开发](#开发) 一节。从源码构建面向贡献者，并非主要的安装方式。

## 快速上手

1. 安装并启动 pi-gui。
2. 打开 **Settings → Providers**，连接一个模型供应商（OAuth 或 API Key）。
3. 添加一个工作区（本地项目文件夹）。
4. 点击 **New thread**，选择 `Local` 或 `Worktree`，然后发送你的第一条提示词。

你需要 `pi` 支持的、有效的模型/供应商认证；pi-gui 使用 `pi` 的认证与会话状态，因此你在 `pi` CLI 中已完成的配置会直接沿用。

## 架构

pi-gui 是一个 Electron 应用，围绕严格的 main/preload/renderer 边界组织，构建在 `pi` 运行时之上：

- **Renderer**（`apps/desktop/src`）—— React UI：时间线、输入框、diff 面板、终端、设置。它只通过一套带类型的 IPC 接口与主进程通信。
- **Preload**（`apps/desktop/electron/preload.ts`）—— 将 IPC 接口暴露给 renderer 的窄桥接层；renderer 不会获得宽泛的 Node 访问权限。
- **Main**（`apps/desktop/electron`）—— Node 侧：窗口管理、会话监督、worktree、终端 PTY、通知与持久化。
- **`packages/pi-sdk-driver`** —— 桌面应用与 `@earendil-works/pi-coding-agent` 之间的薄适配层。它紧贴上游 `pi`，不分叉、不重写运行时行为。
- **以 JSONL 会话文件为事实来源** —— `pi` 将每个会话以 JSONL 转录文件的形式持久化到磁盘；对于已关闭的会话，pi-gui 读取这些文件作为权威记录，而不会维护一份有偏差的副本。

辅助包：`packages/session-driver`（共享的会话驱动类型）和 `packages/catalogs`（轻量的工作区/会话目录状态）。

## 开发

需要 Node >=22.19.0 <26 以及 [pnpm](https://pnpm.io)（通过 `corepack` 管理）。pnpm 是被支持的包管理器，`pnpm-lock.yaml` 是权威锁文件。

```bash
corepack enable
pnpm install
```

常用命令（在仓库根目录运行）：

```bash
pnpm dev         # 以开发模式运行桌面应用（electron-vite，热重载）
pnpm check       # CI 基线：格式化、lint、renderer 边界、workspace 类型检查、guard/driver/release-helper 测试
pnpm build       # 构建所有 workspace
pnpm typecheck   # 类型检查所有 workspace
pnpm format      # 本地应用共享格式化规则
pnpm format:check # 只检查格式，不修改文件
pnpm lint        # 正确性规则，外加带类型的 promise 与 unsafe-any 检查
pnpm test        # 运行各 workspace 的测试（desktop 运行 core E2E 通道）
```

`pnpm check` 是本地与 CI 共享的基线。它不会启动 Electron，也不能替代 desktop、website 构建和包相关的 CI 任务。格式化是强制要求；带类型的 lint 会拒绝不安全的 `any` 用法，但不会禁止所有显式的 `any` 声明。CI 会拒绝 Playwright 的 `.only` 测试，防止某个聚焦测试掩盖整个测试套件。当前覆盖范围与后续计划见 [CI 采用计划](docs/ci-baseline.md)。

桌面端到端测试使用 Playwright + Electron 测试框架，并按通道（lane）组织。默认的 `pnpm test` 只运行 `core` 通道；要运行全部：

```bash
pnpm --filter @pi-gui/desktop run test:e2e:all   # core + live + native
```

通道细节与各平台的打包说明见 [`apps/desktop/README.md`](./apps/desktop/README.md)。在本地打包 Linux AppImage：

```bash
pnpm --filter @pi-gui/desktop run package:linux
```

## 仓库结构

- `apps/desktop` —— Electron 应用（renderer UI 与 main/preload）。
- `apps/website` —— 官网/落地页。
- `packages/pi-sdk-driver` —— 对 `@earendil-works/pi-coding-agent` 的适配层。
- `packages/session-driver` —— 共享的会话驱动类型。
- `packages/catalogs` —— 工作区/会话目录状态。

## 贡献

欢迎贡献——安装步骤、验证要求与桌面测试通道见 [CONTRIBUTING.md](./CONTRIBUTING.md)。桌面端改动需要在真实的 Electron 界面上验证，仅靠单元测试是不够的。

## 计算机操作（Computer use）

pi-gui 没有内置原生计算机操作能力。桌面/浏览器控制可通过作者独立维护的 [`computer-use-mcp`](https://github.com/minghinmatthewlam/computer-use-mcp) 服务器单独获得，任何支持 MCP 的智能体均可使用。

## 致谢

- 基于 [`@earendil-works/pi-coding-agent`](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) 构建。
- 上游运行时与生态由 [`earendil-works/pi`](https://github.com/earendil-works/pi) 提供。

## 许可证

[MIT](./LICENSE) © Matthew Lam
