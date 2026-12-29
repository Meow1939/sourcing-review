"""Synthetic history import, ASIN joins, safe accounting and snapshot execution."""

import base64
import io
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import openpyxl
from openpyxl.drawing.image import Image as Drawing
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
TOOL = ROOT / "tools/import_selection.py"
A, B = "TEST000001", "TEST000002"


def synthetic():
    book = openpyxl.Workbook()
    main = book.active
    main.title = "待核"
    main.append(["合成测试"])
    main.append(["产品主图", "参考 ASIN", "上架时间", "产品名称", "售价", "近月购买量档位", "美国站每套规格"])
    main.append([None, A, "2025-05-05", "虚构品甲", 42, "60+", "装箱详情待确认"])
    main.append([None, B, "2025-06-06", "虚构品乙", 51, "待核", "同件多包"])
    image = io.BytesIO()
    Image.new("RGB", (100, 40), "purple").save(image, format="PNG")
    image.seek(0)
    main.add_image(Drawing(image), "A4")
    ads = book.create_sheet("广告明细")
    header, full, partial = ["参考ASIN"], [B], [A]
    for i in range(1, 6):
        header.extend([f"第{i}词原排名", f"关键词 {i}", f"红色周峰 {i} $", f"蓝色建议价 {i} $", f"峰值周 {i}"])
        full.extend([i+2, f"Example {i}", 0.2 * i, 100, "2026W01"])
        partial.extend([i, "One", 0.4 if i < 5 else None, 100, "2026W02" if i != 2 else None])
    ads.append(header)
    ads.append(full)
    ads.append(partial)
    flows = book.create_sheet("流量核查")
    flows.append(["广告词数", "参考ASIN", "自然词数", "自然流量已知占比", "广告流量已知占比", "反查周期", "本轮反查"])
    flows.append([9, B, 22, 0.8, 0.1, "示例周期", "https://www.sellersprite.com/"])
    flows.append([7, A, 21, 0.8, 0.1, "示例周期", "https://www.sellersprite.com/"])
    quotes = book.create_sheet("采购核价")
    quotes.append(["参考ASIN", "候选1688链接", "候选单价 ¥", "候选起订量", "查价来源", "每套折算份数", "候选 SKU"])
    for n, asin in enumerate((B, A), 2):
        link = f"https://detail.1688.com/offer/{n}.html"
        quotes.append([asin, "对照", n+2, n, "查价", 6, f"SKU {n}"])
        quotes.cell(n, 2).hyperlink = link + "?ignored=1"
        quotes.cell(n, 5).hyperlink = link if n == 2 else "https://example.invalid/proxy"
    fees = book.create_sheet("海运利润")
    fees.append(["仓储月数", 2, "汇率 ¥/$", 7.5, "净利门槛", 0.37])
    fees["F1"].number_format = "0%"
    fees.append(["参考ASIN", "1–9月配送 $", "1–9月仓储 $/月", "亚马逊佣金率", "包装长 cm", "入库与其他 ¥"])
    fees.append([B, 1.4, 0.2, 0.08, 19, 0])
    fees["D3"].number_format = "0%"
    fees.append([A, 1, None, 0.11, 29, "=4+5"])
    return book


class ImportTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.src = Path(temp.name) / "历史 样表.xlsx"
        self.dest = self.src.with_name("快照.json")

    def convert(self, success=True):
        before = self.src.read_bytes()
        proc = subprocess.run([sys.executable, "-X", "utf8", "-B", TOOL, self.src, self.dest],
                              cwd=self.src.parent, capture_output=True, timeout=30)
        self.assertEqual(proc.returncode == 0, success, proc.stderr.decode("utf-8"))
        self.assertEqual(before, self.src.read_bytes())
        self.assertNotIn(A.encode(), proc.stdout + proc.stderr)
        if success:
            return json.loads(self.dest.read_bytes())

    def test_join_and_real_pipeline(self):
        synthetic().save(self.src)
        job = self.convert()
        self.assertEqual(job["mode"], "snapshot")
        self.assertEqual(job["costs"], {"fx": 7.5, "target": 37})
        a, b = job["products"]
        self.assertEqual((a["organicWords"], b["organicWords"]), (21, 22))
        self.assertEqual(a["salesFloor"], 60)
        self.assertNotIn("sales", a)
        self.assertNotIn("organicTraffic", a)
        self.assertNotIn("paidTraffic", b)
        self.assertNotIn("other", a)
        self.assertNotIn("commission", a)
        self.assertNotIn("lowFee", a)
        self.assertEqual((b["commission"], b["lowFee"], b["other"]), (8, 1.8, 0))
        self.assertNotIn("imageBase64", a)
        with Image.open(io.BytesIO(base64.b64decode(b["imageBase64"]))) as im:
            self.assertEqual(im.size, (100, 40))
        self.assertEqual(job["evidence"][A]["peaks"], [0.4, None, None, None, None])
        self.assertEqual(sum(v is not None for v in job["evidence"][B]["peaks"]), 5)
        self.assertEqual(job["offers"][B][0]["quote"], 4)
        self.assertNotIn("pack", job["offers"][B][0])
        self.assertNotIn("units", b)
        self.assertNotIn("quote", job["offers"][A][0])
        self.assertNotIn("?", job["offers"][B][0]["url"])
        self.assertEqual(job["evidence"][B]["match"], "unknown")
        script = ("const job=JSON.parse(require('node:fs').readFileSync(0,'utf8'));"
                  "require('./lib/pipeline.cjs').runPipeline(job).then(r=>console.log(JSON.stringify(r)))")
        report = json.loads(subprocess.check_output(
            [shutil.which("node"), "-e", script], input=self.dest.read_bytes(), cwd=ROOT))
        self.assertEqual(report["summary"]["total"], 2)
        self.assertEqual(report["summary"]["pass"], 0)
        self.assertTrue(all(r["cost"] is None for r in report["results"]))
        self.assertEqual(report["results"][1]["peakCount"], 5)

    def test_untrusted_headers_duplicate_asin_and_overwrite(self):
        for case in ("duplicate", "unknown", "ambiguous", "malformed"):
            book = synthetic()
            if case == "duplicate":
                book["广告明细"].append([A])
            elif case == "unknown":
                book.active["B2"] = "标题"
            elif case == "ambiguous":
                book.active["C2"] = "产品名称"
            else:
                book.active["B3"] = "BAD"
            book.save(self.src)
            self.convert(False)
            self.assertFalse(self.dest.exists())
        self.dest.write_text("existing", encoding="utf-8")
        self.convert(False)
        self.assertEqual(self.dest.read_text(encoding="utf-8"), "existing")


if __name__ == "__main__":
    unittest.main()
