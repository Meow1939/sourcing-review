# 数据契约 v1

一行表示一个美国站销售包装与一条供方 SKU 报价。只复核输入的采购、费用及竞价条件。调用方负责确认实际收货地区、子 ASIN、报价时间、货源证据和平台费率。程序不会打开来源链接或自动验证同款。

## 批次输入

推荐按 [JSON Schema](../schema.json) 传入 `{"rows":[...]}`。批量函数 `reviewBatch(rows)` 直接接收数组。CLI 还接受单行 JSON 对象、裸数组和 UTF-8 CSV。可用 [JSON 示例](../examples/batch.json) 或 [CSV 模板](../examples/input.csv) 开始。

- 每批 1–1,000 行。键名区分大小写。未知字段、错误类型、越界数值、重复列名或错列都会导致整批失败。
- 输入可缺字段。省略、空串或 `null` 表示未知。费用确实为零时填 `0`。缺失的费用、汇率、件数和门槛不会自动套用示例值。
- 数值接受 JSON 数字或十进制文本。高精度小数建议传文本。去掉货币符号、千分位和百分号。百分数 `35` 代表 35%。运行时还会验证数字文本的范围和精度。
- 行标识和非空 ASIN 分别在批内去重，比较时去掉首尾空白，统一 Unicode NFKC 和大小写。同一 ASIN 的多个候选供方可分批比较。

| 输入键 | 中文含义 | 类型及单位 |
|---|---|---|
| `id` | 行标识 | 文本或安全整数，省略时按输入顺序生成 `ROW-1` 等 |
| `name`、`asin`、`source` | 商品名、子 ASIN、证据来源 | 可选文本，`source` 可填本地凭证编号 |
| `price`、`fx` | 每套售价、美元兑人民币汇率 | 正数，分别为 USD/套、CNY/USD |
| `quote` | 供方选定规格每包报价 | 正数，CNY/包 |
| `pack`、`units`、`moq` | 供方每包件数、美版每套件数、起订包数 | 正整数，分别为件/包、件/套、包 |
| `match` | 同款核验结果 | `verified` 已核、`unknown` 未核、`mismatch` 不符 |
| `commission` | 销售佣金率 | 0–100，% |
| `lowFee`、`highFee` | 1–9 月、10–12 月每套配送与仓储费用 | 非负数，USD/套 |
| `other` | 入库、运税等其他已分摊费用 | 非负数，CNY/套，避免重复计费 |
| `length`、`width`、`height`、`weight` | 美版整套包装长、宽、高、毛重 | 正数，前三项 cm，毛重 kg |
| `divisor`、`seaRate` | 体积重除数、海运单价 | 正数 cm³/kg、非负数 CNY/kg |
| `target`、`adBudget`、`adLimit` | 广告前净利率下限、广告预算、五词占比上限 | 各为 0–100，% |
| `peaks` | 按反查顺序取得的有效词周线峰值 | JSON 数组，至多 5 个槽位，正数 USD 或留空。CSV 拆为 `peak1` 至 `peak5` |

## 计算及证据边界

下式中的金额按美版每套计算，单独标明币种或用途的字段除外。

```text
volumeKg  = length × width × height ÷ divisor
billKg    = max(weight, volumeKg)
sea       = billKg × seaRate
reference = quote × units ÷ pack
order     = quote × moq
收入      = price × fx
季费用    = 收入 × commission ÷ 100 + 当季配送仓储费用 × fx + sea + other
cap       = 收入 × (1 − target ÷ 100) − 两季较高费用
季净利率  = (收入 − 季费用 − cost) ÷ 收入 × 100
netMargin = min(lowMargin, highMargin) − adBudget
profit    = 收入 × netMargin ÷ 100
adRatio   = peakSum ÷ price × 100
```

- `reference` 假设同质商品可按件分摊。整套直接报价时，`pack` 与 `units` 相同。只有 `match=verified` 才将参考货值记为 `cost`。调用方应先核对品牌或制造商、型号、材质、尺寸、配件、件数和适用价格阶梯。起订货款 `order` 单独展示，若采用其他阶梯价，需另核起订量对应的真实报价。
- `cap` 是采购预算上限，向下取至人民币分。仅缺 `other` 时仍能给出未扣该项的乐观上限，此时实际利润待核。门槛判定使用未舍入的数值。
- 取同一子 ASIN 在同一反查口径下五个不同有效词的周线最高值。无有效数据的词顺延。保留原排名、词、周次及来源以备核查。此版本只接收峰值，不能识别重复词或核验图表。五词占比只用于筛查，独立于广告预算和真实广告账单。

## 返回值与状态

JSON 报告包含字符串 `version`（当前为 `"1"`）、计数对象 `summary`（`total`、`pass`、`pending`、`reject`、`replace`）以及按输入顺序排列的 `results` 数组。每个结果包含下列字段。

| 输出键 | 值 |
|---|---|
| `id`、`name`、`asin`、`source` | 文本，缺失的可选元数据返回空串 |
| `status`、`nextAction` | 状态码、建议下一步。程序应按状态码分支 |
| `reasons`、`missing` | 中文原因数组、缺少的输入键数组。峰值不足时仅列一次 `peaks` |
| `volumeKg`、`billKg` | 体积重、计费重，kg |
| `sea`、`cap`、`reference`、`cost`、`profit` | 海运、采购上限、参考货值、已核采购成本、较低季广告后利润，CNY/套 |
| `headroom` | 未舍入的采购上限减参考货值，负值表示超出预算，CNY/套。同款未核时仅供参考 |
| `order` | 按输入单价估算的起订货款，CNY/笔 |
| `lowMargin`、`highMargin`、`netMargin` | 1–9 月、10–12 月广告前净利率及较低季广告后净利率，% |
| `peakCount`、`peakSum`、`adRatio` | 已核词数、已核峰值合计 USD、五词占比 % |

无法计算的数值为 `null`。已核词数和合计从 0 起累计，缺词时 `adRatio` 仍为 `null`。CSV 报告用空单元格表示缺值，数组以 ` | ` 分隔。请保留原始输入以便重算，结果 CSV 使用不同的表头。

状态按下表从上往下取第一项。即使已判超限，`missing` 仍保留其他缺口。

| 优先级 | 状态 | 触发条件 |
|---|---|---|
| 1 | `reject` | 已核峰值合计超过售价允许的上限，或已知必要费用及已核成本已使利润目标无法实现 |
| 2 | `replace` | 规格不符，换供方或 SKU 后重算 |
| 3 | `pending` | 所需输入或同款证据不全。未经核实的高价仅提示风险 |
| 4 | `pass` | 本次核算条件全部满足，等于门槛可通过。类目、实际销量、流量和主图等须另核 |

**合成例子。** 样本 `DEMO-01` 的供方报价为每包 15 元、每包 2 件，美版每套 4 件。已核采购成本 30 元，恰好等于上限。五词合计 7 美元，售价 20 美元，占比 35%。较低季广告前净利率为 35%，扣 30% 广告预算后剩 5%，每套利润为 7 元。若将同款状态改为 `unknown`，参考货值仍为 30 元，正式成本和利润改为 `null`。
