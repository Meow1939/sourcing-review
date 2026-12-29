"""Exercise the stdin exporter with the real review CLI and synthetic images."""

import base64
import io
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile

import openpyxl
from PIL import Image
from tools import pipeline_excel

ROOT = Path(__file__).resolve().parents[1]
TOOL = ROOT / "tools/pipeline_excel.py"


def picture(fmt, dimensions):
    data = io.BytesIO()
    Image.new("RGB", dimensions, "#19715f").save(data, format=fmt)
    return base64.b64encode(data.getvalue()).decode("ascii")


def sample_report():
    batch = json.loads((ROOT / "examples/batch.json").read_text(encoding="utf-8"))
    report = json.loads(subprocess.check_output(
        [shutil.which("node"), "bin/cli.cjs", "review", "examples/batch.json"], cwd=ROOT))
    report.update(mode="demo", createdAt="2026-01-01T00:00:00Z", issues=[
        {"stage": "test", "asin": "DEMOA00001", "message": "=1+2"},
    ])
    for i, (item, inputs) in enumerate(zip(report["results"], batch["rows"], strict=True)):
        item["input"] = inputs
        item["product"] = {
            "asin": f"DEMOA{i+1:05d}", "name": inputs["name"], "price": inputs["price"],
            "title": "=1+2", "url": f"https://www.amazon.com/dp/DEMOA{i+1:05d}",
            "imageUrl": "file:///untrusted.png", "sellerCountry": "CN",
            "salesFloor": 50, "monthlySalesScope": "parent", "otherSales": 101,
            "parentSales": 122, "ratings": 146, "spWords": 22, "listedHint": "2026-01",
        }
    sku = {"offerId": "001", "skuId": "02", "sku": "two", "pack": 2, "quote": 15,
           "url": "https://detail.1688.com/offer/001.html", "title": "=3+4"}
    other = {**sku, "skuId": "03", "url": "https://detail.1688.com.invalid/fake"}
    report["results"][0].update(
        selectedOffer=sku, offers=[other, sku], imageBase64=picture("PNG", (400, 200)))
    report["results"][1].update(imageBase64=picture("JPEG", (20, 40)))
    report["results"][2].update(imageBase64="broken!")
    return report


class PipelineExcelTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "离线报告.xlsx"

    def run_tool(self, report, ok=True):
        process = subprocess.run(
            [sys.executable, "-B", "-X", "utf8", TOOL, self.path],
            input=json.dumps(report, ensure_ascii=False).encode("utf-8"),
            cwd=self.path.parent, capture_output=True, timeout=60)
        self.assertEqual(process.returncode == 0, ok, process.stderr.decode("utf-8"))
        if ok:
            return openpyxl.load_workbook(self.path)

    def test_embedded_images_links_and_derived_values(self):
        book = self.run_tool(sample_report())
        self.assertIn("演示", book.active["A1"].value)
        self.assertEqual(book.active["B5"].value, 8)
        self.assertEqual(book.active["B10"].value, 2)
        self.assertEqual(book.active["B12"].value, 7)
        self.assertEqual([book[s].max_row for s in ("已通过", "待核", "换货源", "未达标")], [6]*4)
        for sheet, ratio in (("已通过", 2), ("待核", 0.5)):
            image, = book[sheet]._images
            self.assertEqual((image.anchor._from.col, image.anchor._from.row), (1, 4))
            self.assertAlmostEqual(image.anchor.ext.cx / image.anchor.ext.cy, ratio)
        self.assertEqual(book["已通过"]["E5"].value, 35)
        self.assertEqual(book["已通过"]["Q5"].value, 30)
        self.assertEqual(book["海运利润"]["M5"].value, 7)
        self.assertIsNone(book["待核"]["Q5"].value)
        self.assertIsNone(book["未达标"]["E5"].value)
        self.assertIn("无效", book["未达标"]["B5"].value)
        self.assertEqual(book["采购核价"]["C6"].value, "是")
        self.assertEqual(book["采购核价"]["E6"].value, "02")
        self.assertEqual(book["采购核价"]["R6"].hyperlink.target, "https://detail.1688.com/offer/001.html")
        self.assertIsNone(book["采购核价"]["R5"].hyperlink)
        self.assertIsNone(book["核验依据"]["F5"].hyperlink)
        self.assertEqual(book["复核汇总"]["B11"].value, 2)
        self.assertEqual(book["采集异常"]["C5"].value, "=1+2")
        self.assertFalse(any(c.data_type == "f" for s in book for line in s for c in line))
        with ZipFile(self.path) as package:
            self.assertEqual(sum(k.startswith("xl/media/") for k in package.namelist()), 2)
            self.assertIsNone(package.testzip())

    def test_snapshot_preserves_hints_separately_and_blocks_unverified_cost(self):
        source = sample_report()
        source["mode"] = "snapshot"
        item = source["results"][1]
        item.update(cost=100, lowMargin=50, highMargin=40, profit=40)
        item["product"].update(organicTraffic=0.89, logo=False)
        item["offers"] = [{"offerId": "3", "skuId": "1", "quote": 42, "moq": 1}]
        item["selectedOffer"] = {**item["offers"][0], "quote": 33.8, "moq": 20, "tierMin": 20}
        book = self.run_tool(source)
        self.assertIn("快照", book["待核"]["A1"].value)
        for addr in ("K5", "P5", "Q5", "Y5"):
            self.assertIsNone(book["待核"][addr].value)
        self.assertIsNone(book["海运利润"]["I6"].value)
        self.assertEqual(book["核验依据"]["N6"].value, "2026-01")
        self.assertEqual(book["核验依据"]["O6"].value, 146)
        self.assertEqual(book["核验依据"]["U6"].value, "否")
        quotes = book["采购核价"]
        self.assertEqual(quotes.max_row, 7)
        self.assertEqual(quotes["G7"].value, 33.8)
        self.assertEqual(quotes["X7"].value, 42)
        traffic = book["流量核查"]
        self.assertEqual(traffic["E6"].number_format, "0.00%")
        self.assertIsNone(traffic["I6"].value)
        self.assertEqual([traffic.cell(6, j).value for j in range(14, 18)], [101, "parent", 50, 22])

    def test_web_readback_checks_image_anchors_traffic_sources_and_offer_identity(self):
        source = sample_report()
        source.update(mode="snapshot", capturedAt="2026-01-01T00:00:00Z")
        for result in source["results"]:
            result["asin"] = result["product"]["asin"]
        first = source["results"][0]
        first["product"]["trafficConflict"] = {
            "selection": {"organicWords": 8, "paidWords": 15},
            "reverse": {"organicWords": 4, "paidWords": 10},
        }
        first["offers"].append({"offerId": "998", "minPrice": 1.0, "detailError": "未展开规格"})

        def verify(change=None):
            book = pipeline_excel.build(source)
            if change:
                change(book)
            file = io.BytesIO()
            book.save(file)
            return pipeline_excel.verify_browser(file, source)

        self.assertEqual(verify(), {"products": len(source["results"]), "pictures": 2,
                                    "offerRows": 3, "pricedRows": 2})
        with self.assertRaisesRegex(ValueError, "主图位置"):
            verify(lambda wb: setattr(wb["已通过"]._images[0].anchor._from, "row", 6))
        with self.assertRaisesRegex(ValueError, "货源关联"):
            verify(lambda wb: setattr(wb["采购核价"]["G7"], "value", 1.0))
        book = self.run_tool(source)
        self.assertEqual(json.loads(book["流量核查"]["R5"].value)["organicWords"], 8)
        self.assertEqual(json.loads(book["流量核查"]["S5"].value)["paidWords"], 10)
        self.assertEqual(book["采购核价"]["C7"].value, "否")
        self.assertIsNone(book["采购核价"]["G7"].value)
        self.assertEqual(book["采购核价"]["M7"].value, 1)
        self.assertIsNone(book["采购核价"]["T7"].value)

    def test_no_overwrite_invalid_summary_and_empty_report(self):
        source = sample_report()
        source["summary"]["total"] += 1
        self.run_tool(source, ok=False)
        self.assertFalse(self.path.exists())
        source.update(mode="live", results=[], summary={k: 0 for k in source["summary"]})
        book = self.run_tool(source)
        self.assertIn("在线采集", book.active["A1"].value)
        self.assertEqual(book["已通过"].max_row, 4)
        before = self.path.read_bytes()
        self.run_tool(source, ok=False)
        self.assertEqual(before, self.path.read_bytes())


if __name__ == "__main__":
    unittest.main()
