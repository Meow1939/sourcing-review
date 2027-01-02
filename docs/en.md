# Sourcing Review

**A 1688 supplier sells in packs of two. Your Amazon US listing sells four at a time. How much can you pay per pack and still meet your margin target?**

**[Try the demo · 在线试算](https://meow1939.github.io/sourcing-review/)** · [Download the offline app](https://github.com/Meow1939/sourcing-review/releases/download/v0.4.0/sourcing-review.html) · [Sample Excel report](https://github.com/Meow1939/sourcing-review/releases/download/v0.4.0/pipeline-demo.xlsx) · [中文](../README.md)

Sourcing Review compares the cost of the packs you need for one sale with a spending limit based on your price, freight and seasonal fees. The browser app, CLI and MCP server share the same calculations. The code is free under the [MIT license](../LICENSE).

## Try a price change

The browser app uses Simplified Chinese. You can try all eight synthetic examples without an account or extension.

1. Start with **层板支架** (shelf brackets), the first item. At ¥15 per pack, two packs cost ¥30. That meets the 35% margin target before advertising, even in the season with higher fees.
2. Click **报价改为 ¥15.01** in the online demo, or edit **供方每包报价** (CNY per supplier pack) from `15` to `15.01` in either version. Two packs now cost ¥30.02, above the ¥30 limit. The status changes from **已达标** (pass) to **未达标** (reject). Click **恢复 ¥15.00** in the demo to reset the quote.
3. Select **金属杯架** (metal cup holder). The estimated value is ¥67.60. The supplier match is unverified, so the app leaves final cost and profit blank.

Reloading resets the examples. For sensitive quotes, use the offline HTML file or open `index.html` in a local checkout. Choose **导出** (Export) and save an input snapshot before you close or reload the page. Use the snapshot to resume work.

## Run a local batch

Use [v0.3.0](https://github.com/Meow1939/sourcing-review/releases/tag/v0.3.0) for the stable CLI and Excel workflow. The downloads in this guide point to the [v0.4.0 preview](https://github.com/Meow1939/sourcing-review/releases/tag/v0.4.0), which also includes the optional browser extension. The online demo does not run the extension.

With Node.js 22 or later, [download and extract the source](https://github.com/Meow1939/sourcing-review/releases/download/v0.4.0/sourcing-review-v0.4.0.zip) or clone the repository. Run these commands from the project root. No npm installation is required.

```sh
node bin/cli.cjs review examples/batch.json
node bin/cli.cjs review examples/input.csv --format csv --output results.csv
node bin/cli.cjs schema
```

The first command prints a JSON report with this `summary`.

```json
{"total":8,"pass":2,"pending":2,"reject":2,"replace":2}
```

| Code | Meaning |
| --- | --- |
| pass | Supplied cost, margin and bid conditions passed. Verify marketplace eligibility separately. |
| pending | Complete the missing fields or supplier evidence. |
| replace | Try a different supplier SKU for this item. |
| reject | Known costs or bids already break the current rules. |

## Use MCP or export to Excel

Configure your MCP client to run `node` with arguments `["/absolute/path/to/bin/cli.cjs","mcp"]`. Call `review_batch` with the contents of [batch.json](../examples/batch.json). Check `structuredContent.summary` and `structuredContent.results` for each item's ID, status, missing fields and next step. Each batch accepts 1–1,000 rows. The CLI input limit and the MCP limit per message are both 8 MiB. For large batches, prefer the local CLI.

For a short offline [pipeline](pipeline.md) report, run `node bin/cli.cjs pipeline demo --brief`. To generate the 11-sheet Excel workbook, install Python 3.10+ and run the following commands.

```sh
python -m pip install "openpyxl>=3.1,<4" "Pillow>=10"
node bin/cli.cjs doctor
node bin/cli.cjs pipeline demo --excel demo.xlsx --brief
```

With the same dependencies, call `sourcing_status` and send `{"mode":"demo","exportExcel":true,"brief":true}` to `run_sourcing` over MCP. Find the workbook path in `excel.file`. For a basic input template and a smaller report, use `python tools/excel_bridge.py template input.xlsx` followed by `python tools/excel_bridge.py review input.xlsx results.xlsx`.

## Optional collection tools

**Chrome / Edge preview (v0.4).** The standalone HTML can prepare a job with `/collect`. To collect from signed-in pages, use the full checkout and the [extension](browser.md). It uses your existing access without reading cookies or requiring a paid API. Tests cover simulated pages. Verify a few items against the actual sites before relying on the results.

1. Load the unpacked `browser` folder as an extension. Sign in to SellerSprite and 1688 in the same browser and open the US product results tab in SellerSprite.
2. Run `node bin/cli.cjs browser examples/browser.json` or call the MCP tool `browser_start`.
3. Enter the pairing code in the extension and confirm collection. If you started the job through MCP, use `browser_status` or `browser_cancel` in the same session.

**Platform APIs.** Live API calls through MCP, including `seller_search` and `find_1688`, require `SOURCING_ENABLE_LIVE=1` on the host and separate platform credentials. Third-party quotas and fees may apply. The adapters have been tested with simulated responses. Authenticated production calls still need verification.

## Input and calculation rules

Give each record a unique ID and one quote. Use USD for the selling price, seasonal FBA plus storage and keyword peaks. Use CNY per USD for FX and CNY for the supplier pack quote and other fees. Enter percentages as whole percentage points. Dimensions are packed cm and weight is kg. Leave unknown data empty. Mark `match` as `verified` only after checking manufacturer or brand, model, dimensions, materials, pack size and accessories.

`cap` is the maximum procurement cost per sale in CNY. `reference` is the prorated value, assuming divisible identical items. Only verified offers produce `cost` and profit. The sum of five historical peak bids divided by the selling price is a custom screening heuristic, separate from budgeted or actual advertising costs.

Keep real seller data, credentials and quotes out of the repository.

Run `npm test` and `npm run build` to test the core and build the offline bundle. See [agent setup](agents.md), [input schema](../schema.json) and [roadmap](roadmap.md).

If you plan to check another quote, **Star** the repository to find it again. If a pack size or fee rule gives an unexpected result, [open an issue](https://github.com/Meow1939/sourcing-review/issues) with a synthetic example.
