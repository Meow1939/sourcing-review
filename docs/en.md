# Sourcing Review

Check the maximum affordable sourcing cost of an Amazon US sales unit against a supplier's pack quote. Free, MIT licensed, no sign-in, no telemetry. All sample rows are synthetic.

[Download the offline app](https://github.com/Meow1939/sourcing-review/releases/download/v0.4.0/sourcing-review.html) or open `index.html` in a checkout. The workbench currently uses Simplified Chinese. Export an input snapshot before reloading. The single HTML file contains the browser app only.

## For agents

Version 0.4 adds a [Chrome / Edge extension](browser.md) for signed-in pages. Load the unpacked `browser` folder. Open the US product results tab in SellerSprite. Run `node bin/cli.cjs browser examples/browser.json` or use the MCP tool `browser_start`. Enter the one-time pairing code in the extension and confirm collection there. Use `browser_status` or `browser_cancel` in the same MCP session. This workflow does not require paid APIs or read cookies. It has been tested against local page fixtures. Authenticated pages still require field verification.

Version 0.3 includes an [end-to-end sourcing pipeline](pipeline.md). Run `node bin/cli.cjs doctor` and `node bin/cli.cjs pipeline demo --excel demo.xlsx --brief`. For the full Excel report install Python 3.10+, openpyxl 3.1+ and Pillow 10+. The offline HTML can prepare a job with `/collect`. Execute it with the full checkout.

MCP exposes `sourcing_status`, `seller_search`, `find_1688`, `run_sourcing` and `review_batch`. Send `{"mode":"demo","exportExcel":true,"brief":true}` to `run_sourcing` to test offline. Live MCP access requires host opt-in via `SOURCING_ENABLE_LIVE=1` plus platform credentials. Third-party quotas and fees may apply. The live adapters have been tested against simulated responses. Testing authenticated production calls is still pending.

From the checkout with Node.js 22 or later, no npm installation is required.

```sh
node bin/cli.cjs example | node bin/cli.cjs review -
node bin/cli.cjs review examples/input.csv --format csv --output results.csv
node bin/cli.cjs schema
```

For MCP, configure the command `node` with arguments `["/absolute/path/to/bin/cli.cjs","mcp"]`. Call `review_batch` with the contents of [batch.json](../examples/batch.json). Read `structuredContent.summary` and `structuredContent.results`. Each result includes a stable ID, a status, the missing fields, and a suggested next step. Run the CLI locally for large files. Each batch accepts 1–1,000 rows. CLI input and individual stdio frames are limited to 8 MiB.

| Code | Meaning |
| --- | --- |
| pass | Supplied cost, margin and bid conditions passed. Verify marketplace eligibility separately. |
| pending | Complete the missing fields or supplier evidence. |
| replace | Try a different supplier SKU for this item. |
| reject | Known costs or bids already break the current rules. |

Give each record a unique ID and one quote. Use USD for the selling price, seasonal FBA plus storage and keyword peaks. Use CNY per USD for FX and CNY for the supplier pack quote and other fees. Enter percentages as whole percentage points. Dimensions are packed cm and weight is kg. Leave unknown data empty. Mark `match` as `verified` only after checking manufacturer or brand, model, dimensions, materials, pack size and accessories.

`cap` is the maximum procurement cost per sale in CNY. `reference` is the prorated value, assuming divisible identical items. Only verified offers produce `cost` and profit. The sum of five historical peak bids divided by the selling price is a custom screening heuristic, separate from budgeted or actual advertising costs.

For optional Excel support install openpyxl 3.1+ with Python 3.10+. Run `python tools/excel_bridge.py template input.xlsx` and `python tools/excel_bridge.py review input.xlsx results.xlsx`. Never commit real seller data, credentials or quotes.

Run `npm test` and `npm run build` for the core and offline bundle. See [agent setup](agents.md), [input schema](../schema.json), [roadmap](roadmap.md) and [MIT license](../LICENSE).
