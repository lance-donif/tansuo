# Scripts

This directory contains helper scripts for working with PICT models and test cases.

## Overview

本目录提供 [`pict_helper.py`](./pict_helper.py) 辅助脚本（Python 3.7+ 标准库实现），用于将 JSON 配置转换为 PICT 模型文本，并将制表符分隔的 PICT 输出结果格式化为 Markdown 表格或解析为 JSON 数组。当前脚本为占位/示例实现，仅依赖 Python 标准库（`sys`、`json`、`typing`），尚未直接调用 `pypict`。

## Interface

CLI 入口：`python pict_helper.py <command> <file>`

- `generate <config.json>` -> 调用 `generate_model(config_file: str) -> str`，读取包含 `parameters`（键到字符串列表）与可选 `constraints`（字符串列表）的 JSON，向 `stdout` 输出 PICT 模型文本。
- `format <output.txt>` -> 调用 `format_output(output_file: str) -> str`，读取首行为表头、`\t` 分隔的 PICT 输出文本，向 `stdout` 输出 Markdown 表格（空文件返回 `"No output to format"`）。
- `parse <output.txt>` -> 调用 `parse_output(output_file: str) -> List[Dict[str, str]]`，读取 `\t` 分隔的 PICT 输出，向 `stdout` 输出带 1-based `"test_id"` 字段的缩进 JSON 数组（空文件返回 `[]`）。

## Invariants

- 输入文件由 `generate_model` / `format_output` / `parse_output` 只读打开；不会修改或删除输入文件。
- `generate_model` 会自动为不以 `;` 结尾的每条约束补全分号 `;`。
- `format_output` 与 `parse_output` 假定输入文本以 `\t` 分隔且第一行非空为列名；`parse_output` 中每条记录的 `test_id` 从 `1` 开始递增。
- 参数不足（`len(sys.argv) < 2`）或子命令未知/缺少文件路径时，`main()` 退出码为 `1`；若命令名有效但文件读取或 JSON 解析抛出异常，当前辅助函数捕获异常后向 `stderr` 打印错误并返回空字符串或 `[]`（进程退出码仍为 `0`）。

## Side Effects

- 无磁盘写入、网络请求或外部进程调用；仅向 `stdout` 输出结果、向 `stderr` 输出诊断信息并设置进程退出码。

## Verification

- Run: `python -m py_compile skills/pict-test-designer/scripts/pict_helper.py && pnpm test`

## Available Scripts

### pict_helper.py

A Python utility for:
- Generating PICT models from JSON configuration
- Formatting PICT output as markdown tables
- Parsing PICT output into JSON

**Installation:**
```bash
pip install pypict --break-system-packages
```

**Usage:**

1. **Generate PICT model from config:**
   ```bash
   python pict_helper.py generate config.json > model.txt
   ```

2. **Format PICT output as markdown:**
   ```bash
   python pict_helper.py format output.txt
   ```

3. **Parse PICT output to JSON:**
   ```bash
   python pict_helper.py parse output.txt
   ```

**Example config.json:**
```json
{
    "parameters": {
        "Browser": ["Chrome", "Firefox", "Safari"],
        "OS": ["Windows", "MacOS", "Linux"],
        "Memory": ["4GB", "8GB", "16GB"]
    },
    "constraints": [
        "IF [OS] = \"MacOS\" THEN [Browser] <> \"IE\"",
        "IF [Memory] = \"4GB\" THEN [OS] <> \"MacOS\""
    ]
}
```

## Future Scripts

We welcome contributions for:
- Test automation generators
- Export to test management tools (JIRA, TestRail)
- Integration with CI/CD pipelines
- Coverage analysis tools
- Constraint validation utilities

## Contributing

Have a useful script to share?

1. Add your script to this directory
2. Update this README with usage instructions
3. Add comments and examples in your script
4. Submit a pull request

See [CONTRIBUTING.md](../CONTRIBUTING.md) for guidelines.

## Dependencies

Current scripts use:
- Python 3.7+
- pypict (optional, for direct PICT integration)

All dependencies should be clearly documented in each script.
