# 卖家精灵美国站采集

[`discover(query, call)`](../lib/sellersprite.cjs) 读取一页美国站标题搜索结果，按子 ASIN 去重，返回扁平商品数组。它负责收集证据，筛选和利润复核由上层流程执行。

## 接入和调用量

根据[卖家精灵 MCP 官方说明](https://cn.sellersprite.com/v3/knowledge/feature/mcp-interface-description)，[传输层](../lib/seller-transport.cjs) 连接 `https://mcp.sellersprite.com/v2/mcp`，以 `secret-key` 请求头鉴权。仅在本机进程环境中设置 `SELLERSPRITE_SECRET_KEY`，不要把密钥放进任务、聊天或仓库。网页登录状态不能替代 MCP 密钥。项目免费开源，第三方接口的账号权限、调用额度和计费以服务方为准。

调用示例会实际访问卖家精灵并使用账号额度。在项目根目录运行。

```js
const { discover } = require('./lib/sellersprite.cjs');
const { createSellerClient } = require('./lib/seller-transport.cjs');
const query = { keyword: 'steel bracket', page: 1, limit: 5, traffic: false };
discover(query, createSellerClient()).then(rows => console.log(rows.length));
```

- `keyword` 必填。请求 `asin_list`，固定美国站和标题匹配，省略归档月份，使用近 30 天口径。
- 直接调用适配器时，`limit` 默认 10，可设 1–100。上层任务可以显式指定其他页长。`page` 默认 1，偏移量为 `(page - 1) × limit`，最高 2,000。翻页时保持页长一致。商品无效或重复会使返回条数减少，单页结果不能证明市场已查完。
- `traffic` 默认关闭，仅调用一次商品工具。打开后，每个有效子 ASIN 再串行调用一次 `keyword_asin_list`，只取近 30 天的首 100 个词。每次任务最多调用 `1 + limit` 次业务工具，不自动追页或重试。单独查每个子体可避免多 ASIN 合并造成的流量分母变化。
- 商品工具失败会报错。单品反查失败保留商品，标记 `trafficStatus=unavailable`。返回部分证据时标记 `partial`，词数与流量占比都有完整依据时标记 `complete`。关闭反查时省略此字段。

## 商品字段和待核项

| 输出 | 如何解释 |
|---|---|
| `asin`、`parentAsin`、`name`、`title`、`url` | 子体、父体、原始标题及美国站商品链接。名称沿用标题。 |
| `keyword`、`category`、`imageUrl` | 搜索词、类目路径、主图地址。关键词沿用本次输入。图片可用于复核，链接本身无法说明主体是否有标识。 |
| `price`、`currency`、`fbaEstimate` | 美国站商品价格和单个 FBA 估费，单位为美元。显式返回其他币种时跳过两笔金额。仍需核验收货地售价、佣金和分季费用。 |
| `seller`、`sellerCountry`、`fulfillment` | 卖家名、`sellerNation` 原值和履约方式。例如 `CN` 代表中国，`FBA` 或 `FBM` 表示本条商品的履约方式。 |
| `rating`、`reviews`、`ratings`、`childRatings` | 星级、文字评论数、评分人数、子体评分人数。文字评论取 `totalReview`，数值 10000 可能表示 10000 及以上。缺失时不以评分人数替补。 |
| `salesFloor`、`amzUnitDate` | 亚马逊公布的子体近 30 天购买量取正数档位和统计日期。保守按下限解释。下限超过 1000 可以淘汰，落在范围内仍需核实准确销量。 |
| `otherSales`、`monthlySalesScope` | 代表变体月销估计及其口径。不可按同一父体下的每个规格累加。 |
| `listedHint` | `availableDate` 有可能来自首评日期，只提供线索。 |
| `length`、`width`、`height`、`weight` | 包装长宽高统一换算为厘米，包装重量换为千克。只解析单位明确的写法，如 `10 x 5 x 2 inches`、`400 g`。原文保留在 `packageDimensionsRaw` 和 `packageWeightRaw`。 |
| `packageTier`、`dimensionsType` | 原始包装尺寸等级和商品尺寸等级。FBA 计费档位需另行核实。 |

缺证据的字段省略。商品清单不会填入确切子体销量 `sales`、已核实上架日 `listed`、收货地核验 `usPriceVerified`、分季配送费 `lowFee` 和 `highFee`、佣金 `commission` 或广告周峰值 `peaks`。将独立核验的值按子 ASIN 关联到任务证据。

## 关键词和流量

- `monthlySearch` 只取与输入词匹配的搜索量，忽略大小写和多余空白。未命中时留空。可用 `trafficPeriod` 和 `trafficSnapshot` 核对窗口与快照。
- `organicWords` 取汇总自然词数。`spWords`、`sponsorBrandWords`、`sponsorVideoWords` 分列广告类型。一个词可同时属于多个类型。仅在关键词清单完整、类型可识别且与汇总相符时，按 `ADS`、`SPONSOR_BRAND`、`SPONSOR_VIDEO` 的并集计入 `paidWords`。
- `organicTraffic` 与 `paidTraffic` 为 0–1 占比。分别累加每个词的流量权重乘该子体在该词下的自然或广告比例。须满足无截断、无下一页、词数与去重明细相符、子体匹配、逐词比例齐备且权重和与 1 相差不超过 0.000001。缺少任一条件时不填流量占比。
- `summary.organicShare` 与 `summary.adShare` 描述词数构成，不能代替真实访问占比。广告词数、广告流量和广告花费各有独立口径。

使用 `node --test tests/sellersprite.test.cjs` 运行[离线合成测试](../tests/sellersprite.test.cjs)。测试不读取凭证，也不证明线上权限或配额可用。服务升级时先核对官方说明和 MCP 的 `tools/list`。
