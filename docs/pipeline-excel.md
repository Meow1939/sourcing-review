# 带商品主图和货源明细的 Excel 报告

这个可选导出器把上游流程的 JSON 结果保存为静态工作簿。它沿用上游状态和核算值，不重新选品、取数或下载图片。已有普通 Excel 输入表时，请使用[标准模板适配器](excel.md)。

## 本地运行

准备 Python 3.10+、openpyxl 3.1+。嵌图需 Pillow 10+。若在联网环境配置依赖，可在独立虚拟环境执行 `python -m pip install "openpyxl>=3.1,<4" "Pillow>=10"`。导出过程不需要网络。

在仓库根目录运行以下命令。输入是 **UTF-8 完整流程报告**，标准输入仅接收一个 JSON 对象。输出必须是尚未存在的本地 `.xlsx` 文件。

```sh
python -B tools/pipeline_excel.py report.xlsx < report.json
```

在 PowerShell 7 中可用以下写法。

```powershell
Get-Content -LiteralPath report.json -Raw -Encoding utf8 | python -B tools/pipeline_excel.py report.xlsx
```

成功时标准输出返回文件路径和工作表数量。文件已存在、模式无效、状态与汇总计数不一致或报告无法解析时，以非零状态退出。每份输入最多 128 MiB 和 1,000 条商品记录。报告较大时建议按批拆分。

## 结果怎么读

| 工作表 | 内容 |
|---|---|
| 复核汇总 | 原始模式、报告创建时间、各状态数量、实际嵌图数、货源与异常数 |
| 已通过、待核、换货源、未达标 | 每个商品仅在所属状态页出现一次，编号为输入顺序。B 列显示完整缩略图或无法嵌入的原因，E 列为五词占比，Q 列为已核同款采购价，R–T 列保留原因、缺项和下一步 |
| 流量核查 | 子体销量和父体销量分列。其他销量、月销口径、销量下限和 SP 广告词数仅作线索 |
| 广告明细、海运利润 | 五词周峰与竞价占比、两季广告前净利率、独立预算及较低季广告后利润 |
| 采购核价 | 按子 ASIN 展开候选货源，附所选规格、起订量、阶梯、原始报价、同款证据和链接 |
| 核验依据、采集异常 | 商品链接、完整标题、主图来源、上架和评分数线索、筛选标记、异常阶段与原因 |

空白代表缺证或不适用。仅当 `input.match` 为 `verified` 且有成本时，正式成本和利润才会显示。五词未齐时，不显示完整占比。流量占比原始值为 0–1 的比例，核算输出中百分数则采用百分点。读取工作簿做二次计算时请留意两种存储口径。

## Agent 调用契约

- 顶层需要 `mode`、`createdAt`、`summary`、`results`，可附 `issues`。模式使用 `demo`、`live` 或 `snapshot`。示例与快照均不能当作当前实时报价。
- `summary` 含 `total`、`pass`、`pending`、`replace`、`reject`。每条结果在[核心复核结果](data-contract.md)上附 `input`、`product`、`offers`、`selectedOffer`。如果所选阶梯与原始规格价不同，保留两者以便对照。
- 每条结果可附 `imageBase64`，值为 PNG 或 JPEG 的纯 Base64。不要传文件路径、网址或带前缀的 Data URL。单图编码最多 8 MiB，解码后不超过 1,600 万像素。缺图或格式错误时仍输出商品行，并记录原因。
- `issues` 是由 `stage`、可选 `asin`、`message` 组成的对象数组。外部数据均作为静态文本或数值保存。Amazon、1688 和卖家精灵的指定 HTTPS 域名可生成点击链接，未识别地址仅展示文本。程序不会访问输入中给出的本地路径或外部地址。

## 本地测试

```sh
python -B tests/pipeline_excel_test.py
```

测试额外需要 Node.js 22+。使用真实 CLI 的合成样本并在临时目录检查嵌图位置与比例、阶梯报价、线索字段、公式防护、空批次和防覆盖。
