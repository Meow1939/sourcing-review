# Sourcing Review · 跨境选品复核台

**给一条 Amazon 美国站商品和一份 1688 报价，先看整套采购上限，再看还有哪些证据要补。**

Local-first sourcing review for Amazon US and 1688. One calculation engine for a browser workbench, CLI, MCP, and optional Excel reports. Fully open source under MIT.

[下载单文件网页版](https://github.com/Meow1939/sourcing-review/releases/latest/download/sourcing-review.html) · [Agent 接入](docs/agents.md) · [Excel 操作](docs/excel.md) · [字段与公式](docs/data-contract.md) · [开发任务清单](docs/roadmap.md) · [English](docs/en.md)

![离线工作台界面示意，层板支架每套采购上限与成本均为 30 元](docs/workbench.svg)

**完全开源，永久免费。** 本项目所有功能使用同一份代码，无付费层、账号要求、API Key 或遥测。网页和 Node.js 核心无需安装第三方运行依赖。工具基于你提供的数据计算。其他平台、模型客户端或数据服务的使用条件由各自提供方决定。

## 30 秒上手

下载上方单文件 HTML 并用现代浏览器打开，或下载完整仓库解压后打开 `index.html`。默认批次含 8 条虚构记录，不调用外部服务。

1. **试临界值。** 选中「层板支架」。供方 15 元一包，每包 2 件，美版每套 4 件，每套成本 30 元。把每包报价改成 15.01 元，成本变成 30.02 元，较低季广告前净利率低于目标，状态随即改变。
2. **试缺证。** 选中「金属杯架」。参考货值 67.60 元，高于 61.05 元采购上限。同款仍待确认，正式成本和利润保持空缺。
3. **试提前停止。** 选中「圆形餐盘」。三个已知周峰合计 8 美元，已经超过 21 美元售价的 35%，无需凑满五词才提示超限。

左栏按商品切换，中央填写包装、海运和费用，右栏可在结果和 JSON 间切换。按 `Ctrl/⌘ K` 搜索，按 `/` 打开命令菜单。输入框只执行内置命令或解析数据。刷新前请**导出输入快照**，以后可以导入重算。结果报告用于交接，不能当作输入表。

在工作台更换子 ASIN 会清空旧的周峰值并重置同款确认。修改美版或供方件数也会重置同款确认。切换商品时请另核售价、报价和平台费用。CLI 和 MCP 只接收本次输入，调用方需自行更新这些字段。

## 给 Agent 的最短路径

准备 Node.js 22+，在仓库根目录运行。无需 `npm install`。

```sh
git clone https://github.com/Meow1939/sourcing-review.git
cd sourcing-review
node bin/cli.cjs review examples/batch.json
node bin/cli.cjs review examples/input.csv --format csv --output report.csv
node bin/cli.cjs schema
```

首条复核命令输出完整 JSON。合成示例的 `summary` 如下。

```json
{"total":8,"pass":2,"pending":2,"reject":2,"replace":2}
```

- **Codex / Claude Code** 可从仓库内的 `$sourcing-review` 或 `/sourcing-review` Skill 开始。没有 MCP 时也可直接调用 CLI，支持 `review -` 从 stdin 输入。
- **MCP** 以 `node bin/cli.cjs mcp` 启动本地 stdio 服务。只读工具 `review_batch` 接受 `{"rows":[...]}`，返回 `structuredContent` 和 JSON 文本。工具不接受文件路径，不发起网络请求。
- **其他程序** 可直接 `require('./review.js').reviewBatch(rows)`。每次 1–1,000 条。网页文件和 CLI 输入最多 8 MiB，MCP 按每条请求限制 8 MiB。大批次建议保留在本机跑 CLI。

复制给 Agent 的示例任务

> 用 sourcing-review 复核 examples/batch.json。通过 review_batch 或本地 CLI 调用同一引擎。按 status 分组，逐条列出 cap、cost、missing 和 nextAction。缺项留空，未确认同款时不要给出正式利润。请指出需要先换货源的行，并解释原因。

[Codex 与 Claude Code 的具体配置、输入示例、返回值和退出码](docs/agents.md)

## 如何判断

| 状态 | 原因 | 后续操作 |
| --- | --- | --- |
| `pass` 已达标 | 输入齐全，采购、费用及五词指标满足所填门槛 | 另核类目、销量、流量、商标等选品要求 |
| `pending` 待补证 | 关键数字或同款确认缺失 | 读 `missing` 和 `nextAction`，修正原始输入后重算 |
| `replace` 换货源 | 型号、规格或配件冲突 | 保留商品，更换供方 SKU |
| `reject` 未达标 | 已知成本或竞价已超限 | 检查本次方案，避免继续投入无效核价时间 |

**计算约定**　按同质可拆分商品折算。美版整套报价只计一次。只有人工核实且标为 `verified` 的报价计入 `cost`。起订货款单列，不能替代每套成本。海运按实重与体积重中的较大值计费。两季分别计算，取费用较高的一季反推上限。缺入库费用时只给乐观上限。

示例使用 35% 广告前净利率下限、35% 五词峰值占比上限、30% 广告预算。三者分别可调。**五词占比是自定义筛查指标**，不同词峰值可能来自不同周，不代表实际广告支出、ACOS 或 TACOS。

## 文件与数据

[下载 Excel 输入模板](https://github.com/Meow1939/sourcing-review/releases/latest/download/input-template.xlsx) · [查看合成示例报告](https://github.com/Meow1939/sourcing-review/releases/latest/download/example-report.xlsx)

- [JSON 输入示例](examples/batch.json) · [CSV 模板](examples/input.csv) · [JSON Schema](schema.json)。缺少费用时留空，已核实免费才填 0。百分数 35 表示 35%。
- **Excel 适配器** 需要 Python 3.10+、openpyxl 3.1+ 和 Node.js。使用 `python tools/excel_bridge.py template input.xlsx` 建表，再用 `python tools/excel_bridge.py review input.xlsx result.xlsx` 生成汇总及四类分表。[Excel 说明](docs/excel.md)
- v0.2 按输入执行复核，支持批内去重。自动查价、网页采集、图片识别和跨批历史检索还未接入。真实采购价、原始报表和账号凭证应保留在仓库外。连接外部模型前检查客户端的数据处理设置。

## 开发与验证

```sh
npm test
npm run build
python -B tests/excel_bridge_test.py
```

前两条分别核对示例、运行 Node 测试和生成 `dist/sourcing-review.html`。最后一条只在需要验证可选 Excel 功能时运行。修改字段、样例或 Skill 后用 `npm run generate` 同步生成文件。

[贡献指南](CONTRIBUTING.md) · [开发任务与验收标准](docs/roadmap.md) · [MIT License](LICENSE)
