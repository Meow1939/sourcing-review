# 从选品到 Excel

使用现有网页登录时，请先看 [浏览器扩展路径](browser.md)。该路径独立于下文的官方 API，不需要设置平台密钥。

`run_sourcing` 和 `node bin/cli.cjs pipeline` 共用一套流程。项目免费，网络接口由数据平台授权并可能扣除额度。演示和快照复核可以全程离线运行。

## 先用 8 款合成样例检查安装

从[源码包](https://github.com/Meow1939/sourcing-review/releases/download/v0.4.0/sourcing-review-v0.4.0.zip)解压或克隆仓库，在项目根目录执行。核心需要 Node.js 22+，完整报告另需 Python 3.10+、openpyxl 3.1+ 和 Pillow 10+。有多个 Python 环境时，将 `SOURCING_PYTHON` 指向安装了依赖的解释器。

```sh
python -m pip install "openpyxl>=3.1,<4" "Pillow>=10"
node bin/cli.cjs doctor
node bin/cli.cjs pipeline demo --excel demo.xlsx --brief
node bin/cli.cjs pipeline examples/snapshot.json --excel verified.xlsx --brief
```

- `doctor` 只检查本机是否能导入依赖、哪些变量缺失及 MCP 联网开关。它不测试令牌有效性或权限。所有输出都应使用新文件名。
- 演示报告包含 8 个虚构 ASIN，四种状态各 2 行。单品[快照示例](../examples/snapshot.json)有两个 SKU，选定 A 型每包 15 元，每套 4 件需两包，整套成本 30 元，扣除广告预算后的利润 7 元。
- 使用旧版中文选品表时，可[从原有 Excel 导入](import-selection.md)。示例文件中的验证标志、价格和汇率都不可直接套用到真实商品。

## 让 Agent 调用

先按 [Agent 接入](agents.md) 配置本地 stdio 服务。Agent 能使用以下工具。

| 工具 | 输入举例 | 作用 |
| --- | --- | --- |
| `sourcing_status` | `{}` | 只返回本机配置状态和缺失的变量名 |
| `seller_search` | `{"keyword":"shelf bracket","limit":3,"traffic":true}` | 查询美国站商品，可选反查流量词 |
| `find_1688` | `{"keyword":"层板支架","limit":2}` | 查候选和 SKU 详情。检索词、字符串 `offerId`、已授权公开的 alicdn.com 子域图片 `imageUrl` 三选一 |
| `run_sourcing` | `{"mode":"demo","exportExcel":true,"brief":true}` | 串联选品、寻源、核算和报告 |
| `review_batch` | `{"rows":[...]}` | 保留 v0.2 的纯本地成本复核接口 |

`run_sourcing` 直接接收任务对象，无需包一层 `job`。运行后读取 `structuredContent.summary`、`issues` 与 `results`。工具失败检查 `isError`。请求 `exportExcel:true` 时，服务自动在用户主目录的 `SourcingReview/reports` 创建唯一文件，路径见 `excel.file`。运行服务的主机可用 `SOURCING_OUTPUT_DIR` 调整目录。工具参数不能读写任意路径。MCP 不回传图片字节，大报告可能自动精简并带 `truncated:true`。

> 先调用 sourcing_status。用 run_sourcing 运行 demo，exportExcel 和 brief 都设为 true。给出 Excel 路径和四类数量。真实任务仅限明确授权的关键词和限额，缺数据不能用样例补齐。联网失败时列出具体环节，不要将 demo 当成真实结果。

## 连接两个平台

1. 对照 [卖家精灵连接说明](sellersprite.md) 与 [1688 连接说明](1688.md)，在本机用环境变量或密钥管理器配置账号授权。密钥不要写进聊天、任务、脚本、Excel 或 Git。
2. 卖家精灵用 `SELLERSPRITE_SECRET_KEY`。1688 用 `ALI1688_APP_KEY`、`ALI1688_APP_SECRET`、`ALI1688_ACCESS_TOKEN`，部分应用还需 `ALI1688_MEMBER_ID`。普通网页登录与这两组授权分开管理。
3. **MCP 额外开关**　启动 MCP 服务器的进程需继承 `SOURCING_ENABLE_LIVE=1` 才能调用联网工具。设置后重启客户端服务，再用 `sourcing_status` 确认。CLI 直接执行显式的 `mode: "live"` 任务，无需这个开关。
4. 先审阅[小批联网任务](../examples/live.json)，或在工作台按 `/collect` 再选择“其他方式 · 官方 API”生成自己的 JSON。确认查询内容和平台额度后才运行以下命令。任务会发出实际请求。

```sh
node bin/cli.cjs pipeline examples/live.json --snapshot evidence.json --excel sourcing.xlsx --output report.json
```

`--output` 留存核算报告，`--snapshot` 留存可再编辑的证据，`--excel` 导出[图文工作簿](pipeline-excel.md)。不指定输出时结果写到 stdout。`--brief` 可压缩结果，保留摘要、原因与行动项。标准输入用 `pipeline -`，输入文件及每条 MCP 请求上限 8 MiB。

### 联网任务范围

| 字段 | 说明 |
| --- | --- |
| `keyword`、`page`、`limit` | 卖家精灵美国站标题查询，默认第一页、5 条，最多 100 条。跨页需按 ASIN 另行去重 |
| `traffic` | 默认关闭。开启后每款最多多查一次近 30 天反查。首 100 词不全时保留部分证据 |
| `suppliers` | 默认开启。可设为 false 单查美站。先拦截明确超限项，再为其余商品找候选 |
| `supplierKeyword` | 供货检索词。同词共用候选，按 ASIN 分别核对。优先用 `evidence[asin].offerId` 直接查详情，其次用逐款的 `supplierKeyword`，再用任务检索词，缺省时使用商品标题前 80 字符或美站检索词 |
| `offersPerProduct` | 每个不同检索词默认取 2 个商品，范围 1–10。最多 1 次搜索加所取商品数的详情请求。单商品最多保留 20 个 SKU |
| `images` | 默认关闭。仅联网模式下载支持的 Amazon 图片域名上的 JPEG/PNG，用于该次报告，不向 1688 上传主图。下载失败有异常记录 |
| `products` | 在 live 任务提供授权获取的商品数组可跳过卖家精灵，最多 100 行。显式提供 `limit` 时只取前 N 行 |
| `costs` | 可填 `fx, commission, lowFee, highFee, other, divisor, seaRate, target, adBudget, adLimit`，逐款实测费用优先。单位见[数据契约](data-contract.md) |

缺卖家精灵密钥且没有自带商品时直接报错。1688 缺授权、未搜到或详情失败时保留已取得的商品，在 `issues` 标明问题。无自动充值、循环重试或购买操作。调用前请确认检索词和商品标题允许发送给相应平台。

## 从快照补证

`snapshot` 只用传入数据，最多 1,000 款。副本可从 `--snapshot` 取得，或参照 [snapshot.json](../examples/snapshot.json) 构建。CLI 保存的快照不重复保存本次联网下载的图片。需要离线嵌图时在对应商品提供 PNG/JPEG 的 `imageBase64`。补证后运行下列命令，保留原快照供追溯。

```sh
node bin/cli.cjs pipeline evidence.json --excel checked.xlsx --brief
```

1. `products` 每款一行，`asin` 为 10 位大写字母或数字。只在有证据时填当前售价、包装、类目、卖家、销量等。按相同子 ASIN、相同统计区间比较流量和词数。`organicTraffic` 与 `paidTraffic` 使用 0–1 比例。
2. `offers[asin]` 放候选 SKU 数组。搜索页起价保留在 `minPrice`。正式报价 `quote` 填人民币每包价格，`moq` 填起订包数。不同价格阶梯保存在 `tiers`。
3. `evidence[asin]` 填实际核对过的 `offerId`、`skuId`、`pack`、`units`、核验证据 `proof` 和 `match`。核实型号、材质、尺寸、附件、装量及供应价格后才使用 `verified`。建议附 `expectedQuote` 防止价格变动。指定阶梯用 `tierMin`。同款不能仅凭图片、关键词或最低价自动成立。更换账号、商品、报价或包装时须重新核对。
4. `evidence[asin].peaks` 是按反查顺序取到的最多 5 个有效词红线周峰。缺值留空，不能用建议竞价替代。广告前净利率下限和五词占比上限默认均为 35%，广告预算默认 30%。五词占比不等于广告账单。海运默认取实重和体积重较大者，除数 6000，单价每公斤 10 元。
5. 卖家精灵返回的代表变体月销、月购下限、可能由评论日期推定的上架日、FBA 估费均为线索。可在 `evidence[asin]` 补充 `sales`、`listed`、`usPriceVerified` 和两季含仓储的费用。不要同时把不同观测值填入两个位置。冲突项会阻止通过。

默认金属选品条件为售价 15–60 美元、评分 ≥ 4.0、评论数 ≤ 800、子 ASIN 近 30 天销量 30–1,000、2025–2026 上架、中国大陆卖家、FBA 或 FBM、排除 Toys & Games。自然词数和自然流量均须分别高于广告值。已知硬条件超限则未达标。金属材质 `metal`、带电 `powered`、电子类 `electronic`、工具套装 `toolSet`、主体商标 `logo` 需有明确布尔证据。同款多件装可保留。缺少必要证据时进入待核，规格冲突时换货源。

**上线验收范围**　合成接口响应已覆盖两端的解析和衔接，授权账号上的真实接口结果、权限和额度仍需小批验证。当前版本没有自动识别主体 Logo、自动比对同款或自动读取五词周峰的能力。
