# AGENTS.md

本文件约束 AI 编码代理在本仓库中的行为，以下规则优先于模型的默认习惯。

## 代码语言

- 所有代码注释一律使用英文：行内注释（`//`、`#`）、块注释（`/* */`）、文档注释、JSDoc/TSDoc 全部英文。
- 所有标识符一律使用英文：变量、函数、方法、类、接口、类型、枚举、常量、文件名、目录名。
- 禁止在源码和注释中出现中文；面向用户的界面文案统一走 i18n 资源。
- Git 提交信息使用英文。

## 前端样式

- 优先使用 UnoCSS 原子类，不要新增独立 CSS 文件。
- 只有原子类无法表达时才写 `<style>` 或样式文件（复杂动画、伪元素、深度选择器），并在注释里说明原因。
- 新增主题 token、快捷方式（shortcuts）、预设时，改 `uno.config.*`，不要散落在组件内部。
- 不擅自引入新的 CSS 框架或 UI 组件库。

## Vue 组件（renderer）

- **自动导入优先与校验**：编写或修改 `.vue` 文件前，先核对 `electron.vite.config.ts` 中的 `AutoImport` / `Components` 配置与自动生成的 `src/renderer/src/typings/auto-imports.d.ts`、`components.d.ts`。当前 `AutoImport` 覆盖 `vue`、`vue-router`、`pinia` 与 `ElMessage` / `ElMessageBox`，`Components` 自动注册 `src/renderer/src/components/` 下的组件及 Element Plus 组件。禁止盲目手写已被自动导入的冗余 `import`（如 `computed`、`ref`、`watch`、`useRouter` 或已注册的组件）。
- **何时保留显式导入**：只在插件未覆盖、需要类型导入（例如 `import type { FormRules } from 'element-plus'`）、命名冲突或显式别名、本地模块/状态仓库/组合式函数、第三方 API 时保留手动 `import`。不要为了"看起来完整"重复导入；删除后若出现冲突或解析失败，再以显式导入修复。
- **生成的声明与测试环境**：不要手改生成的 `auto-imports.d.ts`、`components.d.ts`；配置变化后通过开发服务器或构建让插件重新生成并一并提交。渲染层测试配置 `vitest.config.mts` 应与本地组件自动注册保持一致（Element Plus 组件在测试中仍由用例显式 stub），调整自动导入/组件注册相关配置时同步核对测试环境。
- **脚本头部注释**：新建或修改 `.vue` 文件时，`<script>` / `<script setup>` 标签头部必须保留简洁、准确的英文功能注释，说明组件职责与关键取舍，不要写空洞或复述代码的注释；组件职责变化时同步更新。
- **提交前自检**：检查是否有未使用导入或与自动导入重复的导入；至少运行 `npm run typecheck`、`npm run lint` 与 `npm run build`，涉及渲染层交互时再运行相关渲染层测试（例如 `node scripts/run-vitest.mjs run --project renderer`），确认没有因清理导入出现的未定义引用或模板组件解析失败。

## Shell 约定

- 除非明确需要使用 PowerShell 工具，命令一律在 Git Bash（bash 5）中执行；不要把 `powershell` / `pwsh` 内联进 bash 命令。
- 禁止依赖 PowerShell 行为的写法：`&&` 在 PowerShell 5.1 会解析失败，`curl` 是 `Invoke-WebRequest` 的别名，双引号内的 `$` 会被展开。
- 逻辑超过一层管道时改用 Node（`node -e` 或 `scripts/*.mjs`），不依赖本机不存在的 `jq` / `rg`。
- `npm scripts` 只写「CLI + `&&`」，不写 `$VAR`、`VAR=1` 前缀、嵌套引号、`rm -rf` 或依赖 shell 展开的 glob，保证三端一致。
- 跨平台脚本首行用 `#!/usr/bin/env bash`，不要写 `#!/bin/sh`；macOS 自带的 `/bin/bash` 是 3.2，缺少 `mapfile`、关联数组等特性，复杂脚本优先 `.mjs`。
- Python 统一用 `python -m pip`，不要直接调用 `pip`，避免解释器与包管理器版本错位。

## 开发流程

- 修改前先阅读相关文件，遵循现有目录结构、命名与代码风格。
- 只做任务要求的改动，不做无关重构或格式化。
- 修改后运行项目已有的 lint / typecheck / test，确保通过。
- 新增逻辑时写必要的英文注释解释"为什么"，不要逐行复述"做了什么"。

## 提交规范（Conventional Commits）

提交信息遵循 [Conventional Commits v1.0.0](https://www.conventionalcommits.org/en/v1.0.0/)，格式：

```text
<type>(<scope>): <description>

[optional body]

[optional footer(s)]
```

- `type` 只能取：`feat`、`fix`、`docs`、`style`、`refactor`、`perf`、`test`、`build`、`ci`、`chore`、`revert`。
- `scope` 可选，英文小写，表示影响范围（如 `renderer`、`main`、`db`、`i18n`）。
- `description` 用英文祈使语气，首字母小写，结尾不加句号。
- 破坏性变更：在 type 后加 `!`（如 `feat(core)!: ...`），并在 footer 写 `BREAKING CHANGE: <说明>`。
- 关联 issue 时在 footer 写 `Closes #123` 或 `Refs #123`。
- 一次提交只做一件事，不混入无关改动。
- body 只在存在非显然取舍时写：更换实现方案、绕过已知缺陷、在性能与可读性之间做了权衡。
- 纯机械改动（重命名、格式化、依赖升级、文案修正）不写 body。
- body 只解释「为什么这么做」和「放弃了哪个备选方案」，不复述 diff 已经表达的内容。

## 变更日志（Keep a Changelog）

`CHANGELOG.md` 遵循 [Keep a Changelog v1.1.0](https://keepachangelog.com/en/1.1.0/)，版本号遵循 [Semantic Versioning](https://semver.org/)。

- 始终保留 `## [Unreleased]` 段，未发布的改动先写在这里。
- 版本段格式：`## [1.2.0] - YYYY-MM-DD`。
- 只用以下小节：`### Added`、`### Changed`、`### Deprecated`、`### Removed`、`### Fixed`、`### Security`。
- 条目用英文，描述对使用者的影响，而不是罗列 commit。
- 发布时把 `Unreleased` 的内容移到新版本段下，并补上日期。
- 文件末尾维护版本比较链接（如 `[Unreleased]: https://github.com/Jhamtan/Mutsumi/compare/v1.0.1...HEAD`）。
