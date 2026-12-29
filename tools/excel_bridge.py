"""Local XLSX adapter. All business decisions are made by bin/cli.cjs."""

import argparse
import csv
import io
import json
import math
import shutil
import subprocess
import sys
from decimal import Decimal
from pathlib import Path
from zipfile import ZipFile

try:
    import openpyxl
    from openpyxl.comments import Comment
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter
    from openpyxl.worksheet.datavalidation import DataValidation
except ImportError:
    raise SystemExit("Excel 适配器需要 openpyxl 3.1+。请参阅 docs/excel.md。")

ROOT = Path(__file__).resolve().parents[1]
SAMPLE = ROOT / "examples" / "input.csv"
SCHEMA = json.loads((ROOT / "schema.json").read_text(encoding="utf-8"))
ROWS = SCHEMA["properties"]["rows"]
LIMIT = ROWS["maxItems"]
LABELS = {k: v["title"] for k, v in ROWS["items"]["properties"].items()}
PEAKS = tuple(f"peak{i}" for i in range(1, 6))
HEADERS = {key for key in LABELS if key != "peaks"} | set(PEAKS)
PERCENT = {"target", "commission", "adLimit", "adBudget"}
TEXT = {"id", "name", "asin", "source", "match"}
STATUSES = {
    "pass": ("复核通过", "0A6659", "转入类目、流量、销量与主图等条件核验。"),
    "pending": ("待补证", "885314", "按缺项补齐证据，再用原输入表重新运行。"),
    "replace": ("换货源", "4A5685", "保留商品，改查同规格的货源。"),
    "reject": ("未达标", "983E39", "停止当前方案，检查超限原因。"),
}


def write(sheet, values):
    """Preserve user text literally even when it starts with '=' or '#N/A'."""
    line = sheet.max_row + 1 if sheet["A1"].value is not None else 1
    for index, value in enumerate(values, 1):
        if value is None:
            continue
        cell = sheet.cell(line, index, value)
        if isinstance(value, str):
            cell.data_type = "s"
    return line


def style(sheet, widths, *, color="163B43", freeze="B2", filters=True):
    sheet.freeze_panes = freeze
    sheet.sheet_view.showGridLines = False
    sheet.sheet_properties.pageSetUpPr.fitToPage = True
    sheet.sheet_properties.tabColor = color
    sheet.page_setup.orientation = "landscape"
    sheet.page_setup.fitToWidth = 1
    sheet.page_setup.fitToHeight = 0
    sheet.print_title_rows = "1:1"
    sheet.row_dimensions[1].height = 32
    for col, width in enumerate(widths, 1):
        sheet.column_dimensions[get_column_letter(col)].width = width
    if filters:
        sheet.auto_filter.ref = sheet.dimensions
    header = PatternFill("solid", fgColor=color)
    shade = PatternFill("solid", fgColor="F0F6F6")
    white = Font(name="Calibri", color="FFFFFF", bold=True, size=11)
    for i, cells in enumerate(sheet.iter_rows(), 1):
        lines = 1
        for cell, width in zip(cells, widths):
            if i == 1:
                cell.font, cell.fill = white, header
            elif i % 2 == 0:
                cell.fill = shade
            cell.alignment = Alignment(vertical="center", wrap_text=True)
            if isinstance(cell.value, str):
                lines = max(lines, sum(1 + len(s) * 2 // width for s in cell.value.split("\n")))
        if i > 1:
            sheet.row_dimensions[i].height = min(300, 10 + 16 * lines)


def template():
    book = openpyxl.Workbook()
    sheet = book.active
    sheet.title = "输入"
    with SAMPLE.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.reader(stream)
        keys = next(reader)
        if len(keys) != len(HEADERS) or set(keys) != HEADERS:
            raise ValueError("示例表头和 schema.json 不一致。")
        write(sheet, keys)
        for row in reader:
            write(sheet, [v if key in TEXT else (float(v) if v else None)
                          for key, v in zip(keys, row, strict=True)])
    style(sheet, [22 if key in TEXT else 15 for key in keys], freeze="C2")
    selector = DataValidation(type="list", formula1='"verified,unknown,mismatch"', allow_blank=True)
    selector.showErrorMessage = True
    selector.error = "请从列表选择，无法核实时留空。"
    sheet.add_data_validation(selector)
    match_col = get_column_letter(keys.index("match") + 1)
    selector.add(f"{match_col}2:{match_col}{LIMIT + 1}")

    guide = book.create_sheet("填写说明")
    notes = {
        "id": "批内唯一。保留前导零时填文本。缺省由引擎按记录顺序编号。",
        "asin": "以文本填子 ASIN，非空时批内唯一。",
        "source": "写证据出处或日期，不填登录凭证。链接只当文本。",
        "quote": "单个供货包装的人民币报价。先确认适用阶梯和起订量。",
        "match": "verified 已核同款与附件。unknown 待核。mismatch 需换源。",
        "other": "单位为人民币元 / 美版套。空白表示未知，已确认免费时填 0。",
        "lowFee": "1–9 月每套美元费用，含配送与仓储。",
        "highFee": "10–12 月每套美元费用，含配送与仓储。",
        "peaks": "按反查顺序录入有效周峰，每格一个美元数值。缺项留空。",
    }
    write(guide, ["英文字段", "含义及单位", "填写提示"])
    write(guide, ["开始", "首表为合成示例", f"清空示例行，再填 1–{LIMIT} 条。第一行保留英文表头，禁止公式。"])
    for i, key in enumerate(keys, 1):
        source = "peaks" if key in PEAKS else key
        hint = "百分数建议填 35 表示 35%。" if key in PERCENT else notes.get(source, "缺项可留空。")
        write(guide, [key, LABELS[source], hint])
        sheet.cell(1, i).comment = Comment(LABELS[source] + "\n" + hint, "Sourcing Review")
    style(guide, [19, 35, 76], filters=False)
    return book


def normalize(cell, key):
    v = cell.value
    if cell.data_type in ("f", "e"):
        raise ValueError(f"{cell.coordinate} 含公式或错误值，请先粘贴为值。")
    if isinstance(v, str):
        return v.strip()
    if v is None:
        return None
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
        raise ValueError(f"{cell.coordinate} 仅接受数字、文本或空白。")
    if key == "id" and int(v) == v:
        return str(int(v))
    if key in TEXT:
        raise ValueError(f"{cell.coordinate} 的 {key} 请用文本格式填写。")
    # Excel stores a displayed 35% as 0.35. Keep the engine's percent-point convention.
    if "%" in cell.number_format:
        if key not in PERCENT or cell.number_format not in ("0%", "0.0%", "0.00%"):
            raise ValueError(f"{cell.coordinate} 百分比格式不明确，请改为普通数字。")
        return str(Decimal(str(v)) * 100)
    return v


def load_rows(path):
    if path.stat().st_size > 8 * 1024**2:
        raise ValueError("输入工作簿超过 8 MiB。")
    with ZipFile(path) as package:
        if len(package.infolist()) > 2048 or sum(i.file_size for i in package.infolist()) > 64 * 1024**2:
            raise ValueError("工作簿解压后过大，请先移除无关内容。")
    book = openpyxl.load_workbook(path, read_only=True, data_only=False, keep_links=False)
    try:
        sheet = book.worksheets[0]
        # Do not let stale Excel dimension metadata hide rows, formulas or extra columns.
        sheet.reset_dimensions()
        stream = sheet.iter_rows()
        header = next(stream, ())
        if not header or len(header) > len(HEADERS):
            raise ValueError("首行须为标准英文字段名。")
        keys = []
        for col, cell in enumerate(header, 1):
            key = cell.value.strip() if isinstance(cell.value, str) else None
            if cell.data_type == "f" or key not in HEADERS or key in keys:
                raise ValueError(f"第 {col} 列表头为空、重复或不是标准字段。")
            keys.append(key)
        rows = []
        for line, cells in enumerate(stream, 2):
            if line > 10001 or len(rows) > LIMIT:
                raise ValueError(f"最多 {LIMIT} 条记录，数据应位于前 10000 个数据行。")
            row = {}
            for i, cell in enumerate(cells):
                if cell.value is None:
                    continue
                if i >= len(keys):
                    raise ValueError(f"{cell.coordinate} 超出已声明的表头。")
                key = keys[i]
                value = normalize(cell, key)
                if value in ("", None):
                    continue
                if key in PEAKS:
                    row.setdefault("peaks", [None] * 5)[PEAKS.index(key)] = value
                else:
                    row[key] = value
            if row:
                rows.append(row)
        if not 1 <= len(rows) <= LIMIT:
            raise ValueError(f"输入需要 1 至 {LIMIT} 条非空记录。")
        return rows
    finally:
        book.close()


def invoke(rows):
    node = shutil.which("node")
    if not node:
        raise ValueError("未找到 Node.js 22+。")
    proc = subprocess.run(
        [node, "bin/cli.cjs", "review", "-"], cwd=ROOT, capture_output=True,
        input=json.dumps({"rows": rows}, ensure_ascii=False).encode("utf-8"), timeout=60,
    )
    if proc.returncode:
        try:
            message = json.loads(proc.stderr)["error"]["message"]
        except (ValueError, KeyError, TypeError):
            message = "请确认 Node.js 22+ 已安装，并从完整项目运行。"
        raise ValueError("复核引擎报错（行号按非空数据计）：" + message)
    report = json.loads(proc.stdout)
    if report.get("version") != "1" or len(report["results"]) != len(rows):
        raise ValueError("复核引擎返回版本或记录数不匹配。")
    return report


def workbook(report):
    book = openpyxl.Workbook()
    overview = book.active
    overview.title = "复核汇总"
    write(overview, ["复核状态", "数量", "处理建议"])
    write(overview, ["总计", report["summary"]["total"], "仅筛查报价、费用与五词指标。所有结果均为本次输入的静态快照。"])
    columns = [
        ("id", "行标识", 19), ("name", "商品名称", 23), ("asin", "子 ASIN", 18),
        ("reasons", "判定原因", 52), ("missing", "待补字段", 32), ("nextAction", "下一步", 44),
        ("cap", "采购上限 ¥", 18), ("reference", "参考货值 ¥", 18), ("cost", "已核采购成本 ¥", 20),
        ("order", "起订货款 ¥", 18), ("volumeKg", "体积重 kg", 15), ("billKg", "计费重 kg", 15),
        ("sea", "海运 ¥", 16), ("lowMargin", "1–9 月广告前净利率", 24),
        ("highMargin", "10–12 月广告前净利率", 25), ("netMargin", "较低季广告后净利率", 24),
        ("profit", "较低季广告后利润 ¥", 23), ("peakCount", "已核词数", 13),
        ("peakSum", "已核峰值合计 $", 20), ("adRatio", "五词占比", 16), ("source", "证据来源", 36),
        ("headroom", "采购余量 ¥（负值超限）", 28),
    ]
    for status, (title, color, help_text) in STATUSES.items():
        write(overview, [title, report["summary"][status], help_text])
        sheet = book.create_sheet(title)
        write(sheet, [label for _, label, _ in columns])
        for result in report["results"]:
            if result["status"] != status:
                continue
            values = []
            for key, _, _ in columns:
                value = result[key]
                if key == "missing":
                    value = "、".join(LABELS[k] for k in value)
                if key == "reasons":
                    value = "\n".join(value)
                values.append(value)
            row_number = write(sheet, values)
            for j, (key, _, _) in enumerate(columns, 1):
                cell = sheet.cell(row_number, j)
                if key in {"lowMargin", "highMargin", "netMargin", "adRatio"}:
                    cell.number_format = '0.00####"%"'
                elif cell.data_type == "n" and key != "peakCount":
                    cell.number_format = '#,##0.00####'
        style(sheet, [width for _, _, width in columns], color=color, freeze="C2")
    write(overview, ["空白", None, "未取得或不适用。入库与其他费用缺失时，采购上限为未扣除该项的乐观上限。"])
    write(overview, ["金额", None, "订单起订货款和每套采购成本分别列示。每套按可拆包的同质商品分摊。"])
    write(overview, ["判定", None, "引擎按未舍入值判定。五词占比用于筛查，广告后利润另按广告预算测算。"])
    style(overview, [20, 13, 83], filters=False)
    return book


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("template").add_argument("output", type=Path)
    review = commands.add_parser("review")
    review.add_argument("input", type=Path)
    review.add_argument("output", type=Path)
    args = parser.parse_args()
    if any(p.suffix.lower() != ".xlsx" for p in (args.output, getattr(args, "input", args.output))):
        parser.error("只接受 .xlsx 路径。")
    if args.output.exists():
        parser.error("目标已存在，请选择新文件名。")
    book = template() if args.command == "template" else workbook(invoke(load_rows(args.input)))
    # Fully serialize first, then create exclusively so a race cannot overwrite existing work.
    buffer = io.BytesIO()
    book.save(buffer)
    with args.output.open("xb") as output:
        output.write(buffer.getbuffer())
    print(args.output)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, subprocess.TimeoutExpired) as exc:
        sys.exit(f"Excel 复核失败：{exc}")
    except Exception as exc:
        sys.exit(f"工作簿处理失败（{type(exc).__name__}），请检查文件格式与依赖。")
