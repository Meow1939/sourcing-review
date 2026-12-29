# 用已登录的 Chrome 或 Edge 采集并导出 Excel

网页模式使用当前浏览器的正常登录状态。无需卖家精灵 MCP、1688 开放平台密钥或付费 API。能读取的内容取决于账号原有的网页权限、可见字段和站点限制。浏览器不会向本项目交出 Cookie 或密码。

**验证范围**　已用合成页面测试解析、暂停、去重、关联和本机导出，也用历史记录回放字段转换。真实登录页面的结构、账号权限和实时取数仍需现场核对。请先用一至三款验收，再扩大批量。

## 1. 准备一次

1. 下载[完整项目](https://github.com/Meow1939/sourcing-review/releases/download/v0.4.0/sourcing-review-v0.4.0.zip)并解压，找到包含 [manifest.json](../browser/manifest.json) 的 `browser` 目录。单文件网页只提供说明和成本复核。
2. 在已登录的浏览器访问 `chrome://extensions` 或 `edge://extensions`。开启开发人员模式，选择“加载已解压的扩展”，选中 `browser` 目录。请仅加载自己检查过的代码。更新后在扩展管理页重新加载并重新打开采集页。[Edge 官方加载说明](https://learn.microsoft.com/en-us/microsoft-edge/extensions/getting-started/extension-sideloading)
3. 在同一浏览器配置和同一窗口完成两个站点的正常登录。在卖家精灵打开美国站“选产品”，按需要设置查询条件，等结果表格或商品卡显示。需要流量时，打开要关联的单个子 ASIN 反查页，保留可见的美国站、ASIN 和指标标识。[卖家精灵选产品说明](https://www.sellersprite.com/cn/v3/knowledge/feature/product-research-for-beginners)
4. 生成 Excel 需要 Node.js 22+、Python 3.10+、openpyxl 3.1+ 和 Pillow 10+。在项目根目录执行下面的准备命令。已有依赖时可以跳过安装。

```sh
python -m pip install "openpyxl>=3.1,<4" "Pillow>=10"
node bin/cli.cjs doctor
```

只需确认 `excelReady` 为 true。`missing` 和 `liveEnabled` 是另一条官方 API 路径的配置，网页模式不需要填它们。若有多个 Python 环境，可把 `SOURCING_PYTHON` 指向已安装依赖的解释器。

## 2. 跑一批

**直接生成 Excel**　Windows 用户双击项目根目录的 [start-browser.cmd](../start-browser.cmd)，其他系统执行下面一条命令。保持终端打开，在 15 分钟内完成首次配对。当前源码版配对成功后为该扩展预留 60 分钟采集时间。重复连接不会延长时限，一次提交后接收服务关闭。

```sh
node bin/cli.cjs browser examples/browser.json
```

1. 点击浏览器工具栏中的「Sourcing Review · 网页采集」。粘贴本机给出的 16 位配对码，点击「连接」。配对前先确认接收服务由自己在本机启动。配对成功后，任务参数会填入左栏。
2. 选中卖家精灵美国站结果标签页。初次只选 1 页、最多 3 款、每组词最多 1 个货源。勾选需要的反查和主图。按 ASIN 指定中文检索词通常更容易对应目标规格。
3. 点击「开始采集」。任务按页读取、按子 ASIN 去重、应用初筛，随后串行查询 1688。采集台和终端需保持打开。登录或验证提示出现时，点「查看原页」，本人处理后回采集台点击「继续」。也可选择跳过或停止并保留结果。
4. 自动提交完成后，在终端读取 `excel.file` 和 `snapshot`。默认输出目录是用户主目录下的 `SourcingReview/reports`。每次以独立文件名写入，工作簿包含 11 个工作表。导出器会重新打开生成的工作簿并核对商品、图片锚点和采购明细。用 `excel.audit` 查看商品数、已嵌主图数、货源行数及有价行数。该检查只核对导出内容与输入，仍需对照原网页确认同款。
5. 如果提交时会话过期，点击「下载快照」。用下面的离线命令生成 Excel，或再次开启接收任务并重新配对，点击「发送到本机」。不要为重做报告重复访问平台。

**不运行接收服务**　可以先跳过配对，使用扩展「下载快照」，再用实际下载的 `sourcing-web-*.json` 文件路径代替示例中的文件名。

```sh
node bin/cli.cjs pipeline snapshot.json --excel checked.xlsx --brief
```

## 3. Agent 调用

按 [接入说明](agents.md) 注册本地 MCP。由同一服务进程管理一次任务。网页通道不会回退到付费接口。

| 工具 | 参数 | 输出 |
| --- | --- | --- |
| `browser_start` | [任务参数示例](../examples/browser.json) | `state=waiting`、本地配对码、失效时间和默认配置 |
| `browser_status` | `{}` | 等待期间 `phase` 依次为 `waiting`（未配对）、`paired`（已连接，尚未提交）、`submitting`（正在保存）。完成时有 Excel 路径、快照路径、回读统计和逐行缺项 |
| `browser_cancel` | `{}` | 关闭本机接收。正在采集的页面还需在扩展里停止，已生成文件保留 |

可以直接给 Agent 以下指令

> 只使用网页模式。调用 browser_start，最多读取 3 款商品、1 页、每组检索词 1 个候选。给我本机配对码。等我在扩展中确认采集后，用 browser_status 获取 Excel 路径，汇总每个 ASIN 的报价、缺失证据和采集异常。不要调用 seller_search、find_1688 或 live 接口，不要用旧数据补当前批次。

`browser_start` 只提供任务参数并等待本人在浏览器确认。不会暗中启动网页操作。MCP 服务在连接断开后关闭本机接收。一个端口同时只接收一批，不要同时启动 CLI 和 MCP 两份任务。

**判断本次是否取得两端数据**　`completed` 只表示已生成报告。检查 `coverage.capturedDuringSession` 判断网页快照时间是否在接收任务启动与提交之间。查看 `coverage.withBoth` 和 `coverage.withMoq` 统计本次同时有美区售价及 1688 规格报价的 ASIN 数，以及其中有起订量的数量。`coverage.rows` 按子 ASIN 列出明细。同词共用货源按涉及的 ASIN 计数，旧报价、搜索起价、售罄或货号不一致的记录不计入。这些检查使用本机时间和网页字段，不能验证商品同款或证明来源真实性。

## 4. 任务与证据

| 参数 | 含义 |
| --- | --- |
| `limit`、`pages` | 最多 50 款、5 页，按顺序读取实际渲染的商品。若未发现可用的下一页控件，保留当前结果 |
| `traffic` | 关联同窗口已打开的单 ASIN 反查页。缺少可辨认的子 ASIN、多个反查页冲突或口径不清时留空 |
| `images` | 尝试从受支持的 Amazon 图片域名读取主图，以完整比例缩小。失败不影响其他数据 |
| `suppliers` | 允许在本浏览器搜索 1688。关闭后仅采集选品数据 |
| `supplierKeyword` | 所有商品共用的检索词。留空使用核心词或商品名称前 65 字。请先确认可将这些词发给 1688 |
| `queries` | 按子 ASIN 覆盖检索词。例如 `{"DEMO000001":"不锈钢层板支架","DEMO000002":"#123456789"}`。编号前加 # 表示直接查一个商品详情 |
| `offersPerProduct` | 每个不同关键词取 1–5 个 1688 商品，每个详情最多保留 20 个可辨认的规格。相同查询在本批共用结果 |

选择详情页时，如同一窗口恰好打开了一个相同货号的页面，优先复用其已展开的规格。否则打开新标签页。页面改版、虚拟列表、折叠选项、库存变化、登录跳转都可能导致漏项。一个检索词对应多个 ASIN 时，候选货源不会被当成已证同款。

- [卖家精灵解析边界](browser-seller.md)区分父体销量、月购下限、实际子体销量和自然/广告词数。选品页未提供的证据请继续核对。
- [1688 解析边界](browser-supplier.md)区分搜索起价、规格单价和数量阶梯。核对型号、材质、配件、件数和供应商后，在快照的 `evidence` 补充已核依据，再[离线重算](pipeline.md)。自动采集不会将同款改为已验证。
- 网页读取不能替代核查主体商标、美国收货地、两季费用、每套件数、五词红线周峰等。缺项保持待核，阈值超限仍会淘汰。工作簿 [采集异常页](pipeline-excel.md) 记录失败环节。

## 5. 本机权限与排错

扩展只在点击后打开采集台。使用 [Chrome scripting](https://developer.chrome.com/docs/extensions/reference/api/scripting) 读取获准站点上的已渲染内容。无 Cookie、调试器和任意站点权限。扩展通过 HTTP POST 连接固定地址 `127.0.0.1:17654`，服务仅监听本机，校验 Host、扩展来源、配对码、内容类型和大小。首次配对后绑定同一扩展来源。只接收一个网页快照，不允许上传方指定文件路径或执行命令。快照上限 8 MiB。

- 标签页列表为空时，在同一窗口打开卖家精灵美国站结果，检查扩展的站点访问权限，再点击刷新。
- 若网页仅有起价或跳转到其他货号，保持待核。核对详情页规格，必要时使用明确的商品编号重查。
- `snapshot_failed` 表示文件未写入，请在采集页下载快照并检查本地目录。遇到 `pipeline_failed` 或 `excel_failed`，原始 JSON 已保存。检查数据或 Excel 环境后，可直接用 `pipeline` 复算。开始新任务前先保存所需结果，避免上批数据被清空。
- 提交超过 8 MiB 时，扩展按 ASIN 提供分批下载按钮，逐份下载并执行离线命令。分批会保留每款的主图、货源和异常说明。单款仍超过上限时会标出 ASIN 并请求保存原始备份，须减小体积后再复核。
- 业务快照、报告、登录截图和配对码请保留在本地。卸载时在扩展管理页移除扩展即可。
