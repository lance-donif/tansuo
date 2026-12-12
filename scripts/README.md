# scripts

## Overview

`scripts` 目录包含 AI Tester 离线分发包构建入口 [`build-bundle.mjs`](./build-bundle.mjs#L1-L326) 以及离线自检夹具子目录。该脚本负责按目标平台组装可离线运行的产物目录、递归拷贝生产依赖、生成平台启动器以及输出带 SHA-256 校验清单的 `bundle-manifest.json`。

## Interface

* 子目录契约：[doctor-fixture](./doctor-fixture/README.md) — 离线 `doctor` 夹具辅助模块与静态 HTML 页面。
* [`build-bundle.mjs:SUPPORTED_PLATFORMS`](./build-bundle.mjs#L19)：受支持的目标平台集合，当前仅包含 `"win32-x64"` 与 `"linux-x64"`。
* [`build-bundle.mjs:parseArgs`](./build-bundle.mjs#L21-L66)：CLI 参数解析入口，支持 `--platform <win32-x64|linux-x64>`（必填）、`--out <dir>`、`--node-dir <dir>`、`--browsers-dir <dir>`、`--models-dir <dir>`、`--skip-build` 及 `--help` / `-h`（支持 `--platform=` 与 `--out=` 写法）。
* [`build-bundle.mjs:readJsonFile`](./build-bundle.mjs#L68-L70)：按 UTF-8 读取并解析 JSON 文件。
* [`build-bundle.mjs:resolveDepDir`](./build-bundle.mjs#L72-L82)：优先在当前 `node_modules`、其次在仓库根 `node_modules` 中解析依赖包的真实路径（`realpathSync`）。
* [`build-bundle.mjs:copyProdDependencies`](./build-bundle.mjs#L84-L148)：依据根 `package.json` 的 `dependencies` 递归拷贝生产依赖及传递 `dependencies` / `optionalDependencies`，遇到版本路径冲突时将子依赖写入对应包下的嵌套 `node_modules`。
* [`build-bundle.mjs:collectManifestFiles`](./build-bundle.mjs#L150-L171)：遍历输出目录（跳过 `bundle-manifest.json` 本身），计算各文件的字节大小与 SHA-256 十六进制摘要，返回按 `/` 路径升序排列的清单列表。
* [`build-bundle.mjs:writeLaunchers`](./build-bundle.mjs#L173-L207)：针对 `win32-x64` 生成 `aitest.cmd`（CRLF），针对 `linux-x64` 生成 `aitest` Shell 脚本（LF 并尝试 `chmod 0o755`）；优先调用打包内置的 `node`（`node\node.exe` 或 `node/bin/node`），缺失时回退到环境中的 `node` 执行 `dist/cli/index.js`。
* [`build-bundle.mjs:main`](./build-bundle.mjs#L209-L324)：构建主流程入口。除非指定 `--skip-build`，否则先执行 `pnpm run build`（Windows 下为 `pnpm.cmd`）；随后组装输出目录并写入精简版 `package.json` 与 `bundle-manifest.json`。

## Invariants

* [`build-bundle.mjs:parseArgs`](./build-bundle.mjs#L59-L63) 强制校验 `--platform` 必须属于 `SUPPORTED_PLATFORMS`（`"win32-x64"` 或 `"linux-x64"`），未知参数或非法平台值会抛出 `Error`。
* [`build-bundle.mjs:main`](./build-bundle.mjs#L223-L226) 要求构建产物目录 `dist` 必须存在，否则抛出 `Error`。
* [`build-bundle.mjs:copyProdDependencies`](./build-bundle.mjs#L141-L145) 要求根 `package.json` `dependencies` 中的所有顶层运行时依赖均能在 `node_modules` 解析到真实目录，否则抛出 `Error`；拷贝时使用 `dereference: true` 消除符号链接。
* [`build-bundle.mjs:collectManifestFiles`](./build-bundle.mjs#L158-L170) 生成的文件清单统一使用 `/` 作为路径分隔符，排除 `bundle-manifest.json` 自身并按 `path` 排序。
* [`build-bundle.mjs:main`](./build-bundle.mjs#L293-L313) 生成的 `bundle-manifest.json` 固定声明 `schema_version: 1` 与 `node_target: "26.15.0"`，并在 `included` 字段准确反映 `doctor_fixture`、`models`、`browsers` 与 `portable_node` 是否实际打入。

## Side Effects

* [`build-bundle.mjs:main`](./build-bundle.mjs#L218-L221)：未传入 `--skip-build` 时在仓库根目录执行子进程 `pnpm run build`（或 `pnpm.cmd run build`）。
* [`build-bundle.mjs:main`](./build-bundle.mjs#L228-L289)：删除并重建输出目录（默认为 `dist-bundle/ai-tester-<platform>`），向其中拷贝 `dist`、`skills`、可选静态资源 `src/web/static`（同时写入 `dist/web/static` 与 `src/web/static`）、可选 `scripts/doctor-fixture`、DSH 组合包配置 `cordis.patch.yml`、可选示例配置（`aitest.config.example.yaml`、`accounts.example.yaml`）、生产 `node_modules` 以及可选 `models`/`browsers`/`node`。
* [`build-bundle.mjs:main`](./build-bundle.mjs#L267-L323) 与 [`build-bundle.mjs:writeLaunchers`](./build-bundle.mjs#L173-L207)：在输出目录写入精简 `package.json`、启动脚本（`aitest.cmd` 或 `aitest`，非 Windows 下尝试设置 `0o755` 权限）与 `bundle-manifest.json`，并向标准输出打印构建摘要。

## Verification

- `pnpm run test:dsh` 使用真实 DSH Web 与临时配置，见[插件说明](../plugins/dsh-ai-tester/README.md)。

* Run: `node scripts/build-bundle.mjs --help`
* Run: `pnpm test`
