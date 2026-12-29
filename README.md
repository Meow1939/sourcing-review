# Sourcing Review · 跨境选品复核台

**让 Agent 从美国站选品开始，查 1688 候选货源，核对每套成本，把结论和证据缺口写进 Excel。**

Local-first sourcing review for Amazon US and 1688. One calculation engine for a browser workbench, CLI, MCP, and optional Excel reports. Fully open source under MIT.

[下载源码和采集器](https://github.com/Meow1939/sourcing-review/releases/download/v0.4.0/sourcing-review-v0.4.0.zip) · [已登录浏览器采集](docs/browser.md) · [下载离线网页版](https://github.com/Meow1939/sourcing-review/releases/download/v0.4.0/sourcing-review.html) · [Agent 接入](docs/agents.md) · [任务清单](docs/roadmap.md) · [English](docs/en.md)

![离线工作台界面示意，层板支架每套采购上限与成本均为 30 元](docs/workbench.svg)

**MIT 开源，全部功能免费。** v0.4 浏览器采集预览版通过已登录的 Chrome / Edge 读取网页，使用现有网页权限，无需付费 API。项目不读取 Cookie，不代为登录或解决验证码。也保留离线复核和独立的可选官方接口。网页解析与报告已做离线测试，实际登录页仍待验收。

## 使用浏览器里的登录状态

1. 将解压后包含 [manifest.json](browser/manifest.json) 的 `browser` 目录加载为 Chrome 或 Edge 扩展。在同一浏览器登录卖家精灵和 1688，打开美国站的选品结果页。
2. 按下节准备 Node.js 和 Python 依赖。Windows 用户双击 [start-browser.cmd](start-browser.cmd)，其他系统运行 `node bin/cli.cjs browser examples/browser.json`。Agent 可直接调用 MCP 的 `browser_start`，无需同时运行 CLI。
3. 点击扩展图标，填写一次性配对码，选择选品页，核对检索词并开始。程序按 ASIN 去重、初筛、查找 1688 货源，再由本机生成快照和 Excel。用 `browser_status` 获取结果。也可仅下载 JSON 后离线导出。

使用当前源码时，更新后请在扩展管理页重新加载并打开新的采集页。Agent 可通过 `browser_status.phase` 区分等待配对、已连接和正在提交。导出完成后用 `excel.audit` 核对商品、主图和有价规格行数。若仅有起价或缺少规格依据，先在「采购核价」核实原始链接。

[安装与配对教程](docs/browser.md) · [卖家精灵网页字段](docs/browser-seller.md) · [1688 报价规则](docs/browser-supplier.md) · [独立扩展压缩包](https://github.com/Meow1939/sourcing-review/releases/download/v0.4.0/sourcing-browser-v0.4.0.zip)

## 一次运行生成 11 张工作表

下载源码解压，准备 Node.js 22+、Python 3.10+，在项目根目录试跑。核心无需 npm 安装。

```sh
python -m pip install "openpyxl>=3.1,<4" "Pillow>=10"
node bin/cli.cjs doctor
node bin/cli.cjs pipeline demo --excel demo.xlsx --brief
```

打开 [完整示例报告](https://github.com/Meow1939/sourcing-review/releases/download/v0.4.0/pipeline-demo.xlsx)。8 款合成商品分为已通过、待核、换货源和未达标各 2 款。明细表保留流量、广告、海运、报价、证据和采集异常。可[从历史工作簿导入](docs/import-selection.md)，也可按 [JSON 快照](examples/snapshot.json) 离线补证。

| 步骤 | 输入与输出 |
| --- | --- |
| 1. 查商品 | [卖家精灵](docs/sellersprite.md) 按标题查询，按子 ASIN 反查关键词，区分流量占比、词数与月购下限 |
| 2. 初筛 | 对照价格、评论、评分、类目、卖家、销量、流量和产品属性，先跳过明确不合格商品 |
| 3. 找货源 | [1688](docs/1688.md) 按检索词或商品 ID 获取商品、SKU、阶梯价与起订量，未核同款不进入正式成本 |
| 4. 复算 | 依据每套件数、两季平台费和海运计算成本上限，单独处理广告预算与五词周峰占比 |
| 5. 交付 | [图文 Excel](docs/pipeline-excel.md) 按 ASIN 关联主图、证据和候选货源。可同步保存 JSON 快照和报告 |

**Agent 试跑**　按 [MCP 配置](docs/agents.md) 注册工具后，先调用 `sourcing_status`，再调用 `run_sourcing` 并传入 `{"mode":"demo","exportExcel":true,"brief":true}`。输出的 `excel.file` 是本机工作簿路径。真实任务优先按 `/collect` 查看浏览器采集步骤。另有[官方 API 接入说明](docs/pipeline.md)，仅在主动配置后使用，可能消耗平台额度。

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
- **MCP** 以 `node bin/cli.cjs mcp` 启动本地 stdio 服务。只读工具 `review_batch` 接受 `{"rows":[...]}`，不发起网络请求。`browser_start`、`browser_status`、`browser_cancel` 管理本机网页任务。另有 `sourcing_status`、`seller_search`、`find_1688` 和 `run_sourcing`。官方 API 联网能力默认关闭。
- **其他程序** 可直接 `require('./review.js').reviewBatch(rows)`。每次 1–1,000 条。网页文件和 CLI 输入最多 8 MiB，MCP 按每条请求限制 8 MiB。大批次建议保留在本机跑 CLI。

复制给 Agent 的示例任务

> 用 sourcing-review 复核 examples/batch.json。通过 review_batch 或本地 CLI 调用同一引擎。按 status 分组，逐条列出 cap、cost、missing 和 nextAction。缺项留空，未确认同款时不要给出正式利润。请指出需要先换货源的行，并解释原因。

[Codex 与 Claude Code 的具体配置、输入示例、返回值和退出码](docs/agents.md)

## 基础复核如何判断

| 状态 | 原因 | 后续操作 |
| --- | --- | --- |
| `pass` 已达标 | 输入齐全，采购、费用及五词指标满足所填门槛 | 另核类目、销量、流量、商标等选品要求 |
| `pending` 待补证 | 关键数字或同款确认缺失 | 读 `missing` 和 `nextAction`，修正原始输入后重算 |
| `replace` 换货源 | 型号、规格或配件冲突 | 保留商品，更换供方 SKU |
| `reject` 未达标 | 已知成本或竞价已超限 | 检查本次方案，避免继续投入无效核价时间 |

**计算约定**　按同质可拆分商品折算。美版整套报价只计一次。只有人工核实且标为 `verified` 的报价计入 `cost`。起订货款单列，不能替代每套成本。海运按实重与体积重中的较大值计费。两季分别计算，取费用较高的一季反推上限。缺入库费用时只给乐观上限。

示例使用 35% 广告前净利率下限、35% 五词峰值占比上限、30% 广告预算。三者分别可调。**五词占比是自定义筛查指标**，不同词峰值可能来自不同周，不代表实际广告支出、ACOS 或 TACOS。

## 文件与数据

[下载 Excel 输入模板](https://github.com/Meow1939/sourcing-review/releases/download/v0.4.0/input-template.xlsx) · [查看合成示例报告](https://github.com/Meow1939/sourcing-review/releases/download/v0.4.0/example-report.xlsx)

- [JSON 输入示例](examples/batch.json) · [CSV 模板](examples/input.csv) · [JSON Schema](schema.json)。缺少费用时留空，已核实免费才填 0。百分数 35 表示 35%。
- **Excel 适配器** 需要 Python 3.10+、openpyxl 3.1+ 和 Node.js。使用 `python tools/excel_bridge.py template input.xlsx` 建表，再用 `python tools/excel_bridge.py review input.xlsx result.xlsx` 生成汇总及四类分表。[Excel 说明](docs/excel.md)
- 网页和授权接口均支持批内去重。主图 Logo 判断、逐款同款确认、红线周峰取值仍需提供证据。凭证、真实采购价、快照和报表应保留在仓库外。连接外部模型前检查客户端的数据处理设置。

## 开发与验证

```sh
npm test
npm run build
python -B -m unittest discover -s tests -p "*_test.py"
```

前两条分别核对示例、运行 Node 测试和生成 `dist/sourcing-review.html`。最后一条只在需要验证可选 Excel 功能时运行。修改字段、样例或 Skill 后用 `npm run generate` 同步生成文件。

[贡献指南](CONTRIBUTING.md) · [开发任务与验收标准](docs/roadmap.md) · [MIT License](LICENSE)
