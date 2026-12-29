"""Optional offline XLSX integration tests; run with python -B tests/excel_bridge_test.py."""

import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import openpyxl

ROOT = Path(__file__).resolve().parents[1]
BRIDGE = ROOT / "tools" / "excel_bridge.py"


class ExcelBridgeTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.input = Path(directory.name) / "待核 样例.xlsx"
        self.output = self.input.with_name("复核.xlsx")

    def bridge(self, *args, ok=True):
        result = subprocess.run(
            [sys.executable, "-B", "-X", "utf8", BRIDGE, *args],
            cwd=self.input.parent, capture_output=True, encoding="utf-8", timeout=75,
        )
        self.assertEqual(ok, result.returncode == 0, result.stderr)
        return result.stderr

    def test_template_and_real_cli_agree(self):
        self.bridge("template", self.input)
        template = openpyxl.load_workbook(self.input)
        self.assertEqual(template.sheetnames, ["输入", "填写说明"])
        self.assertEqual(template.active["A1"].value, "id")
        self.assertEqual(template.active["AC1"].value, "peak5")
        self.bridge("review", self.input, self.output)
        report = openpyxl.load_workbook(self.output)
        direct = json.loads(subprocess.check_output(
            [shutil.which("node"), "bin/cli.cjs", "review", "examples/input.csv"], cwd=ROOT,
        ))
        self.assertEqual(report.sheetnames, ["复核汇总", "复核通过", "待补证", "换货源", "未达标"])
        self.assertEqual(report.active["B2"].value, direct["summary"]["total"])
        for i, code in enumerate(("pass", "pending", "replace", "reject"), 1):
            sheet = report.worksheets[i]
            expected = [r for r in direct["results"] if r["status"] == code]
            self.assertEqual(sheet.max_row - 1, direct["summary"][code])
            for n, row in enumerate(expected, 2):
                self.assertEqual(sheet.cell(n, 1).value, row["id"])
                self.assertEqual(sheet.cell(n, 4).value, "\n".join(row["reasons"]))
                self.assertEqual(sheet.cell(n, 6).value, row["nextAction"])
                self.assertEqual(sheet.cell(n, 9).value, row["cost"])
                self.assertEqual(sheet.cell(n, 17).value, row["profit"])
        self.assertEqual(report["复核通过"]["T2"].value, 35)
        self.assertEqual(report["复核通过"]["Q2"].value, 7)
        self.assertIsNone(report["换货源"]["I2"].value)
        self.assertIsNone(report["未达标"]["T2"].value)

    def test_reject_invalid_layout_or_formula(self):
        for header, row, error in [
            (["name", "bad"], ["X"], "表头"),
            (["name", "name"], ["X"], "表头"),
            (["name", None, "price"], ["X"], "表头"),
            (["name"], ["X", "extra"], "超出"),
            (["name", "price"], ["X", "=1+1"], "公式"),
            (["name"], [None], "非空"),
            (["pack"], [1.2], "正整数"),
        ]:
            with self.subTest(header=header, row=row):
                book = openpyxl.Workbook()
                book.active.append(header)
                book.active.append(row)
                book.save(self.input)
                self.assertIn(error, self.bridge("review", self.input, self.output, ok=False))
                self.assertFalse(self.output.exists())

    def test_text_stays_literal_and_only_first_sheet_is_read(self):
        book = openpyxl.Workbook()
        sheet = book.active
        sheet.append(["name", "asin", "id", "source", "peak4"])
        sheet.append(["=2+2", "@SAMPLE", "003", "+123", 1.1])
        sheet["A2"].data_type = "s"
        book.create_sheet("ignored")["A1"] = "=1+2"
        book.save(self.input)
        self.bridge("review", self.input, self.output)
        out = openpyxl.load_workbook(self.output)["待补证"]
        self.assertEqual(out["A2"].value, "003")
        self.assertEqual(out["B2"].value, "=2+2")
        self.assertEqual(out["B2"].data_type, "s")
        self.assertEqual(out["R2"].value, 1)
        self.assertEqual(out["U2"].value, "+123")
        self.assertFalse(any(c.data_type == "f" for row in out for c in row))

    def test_excel_percent_points_and_no_overwrite(self):
        self.bridge("template", self.input)
        book = openpyxl.load_workbook(self.input)
        for address in ("V2", "X2"):
            book.active[address] = 0.35
            book.active[address].number_format = "0.00%"
        book.save(self.input)
        before = self.input.read_bytes()
        self.bridge("review", self.input, self.output)
        self.assertEqual(openpyxl.load_workbook(self.output)["复核通过"]["A2"].value, "DEMO-01")
        after = self.output.read_bytes()
        self.bridge("review", self.input, self.input, ok=False)
        self.bridge("review", self.input, self.output, ok=False)
        self.bridge("template", self.output, ok=False)
        self.assertEqual(before, self.input.read_bytes())
        self.assertEqual(after, self.output.read_bytes())


if __name__ == "__main__":
    unittest.main()
