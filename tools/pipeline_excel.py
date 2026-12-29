"""Render one pipeline JSON document from stdin. No URLs or input paths are opened."""

import argparse
import base64
import io
import json
import math
import re
import sys
from collections import Counter
from pathlib import Path
from urllib.parse import urlsplit

try:
    import openpyxl
    from openpyxl.drawing.image import Image as Drawing
    from openpyxl.drawing.spreadsheet_drawing import AnchorMarker, OneCellAnchor
    from openpyxl.drawing.xdr import XDRPositiveSize2D
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter
    from openpyxl.utils.units import pixels_to_EMU as emu
except ImportError:
    raise SystemExit("请先安装 openpyxl 3.1+，参阅 docs/pipeline-excel.md。")

try:
    from PIL import Image, ImageOps
except ImportError:
    Image = None

MODES = {"demo": "演示 · 合成数据", "snapshot": "快照 · 非实时数据", "live": "在线采集 · 以来源为准"}
STATES = {"pass": ("已通过", "156656"), "pending": ("待核", "8F5515"),
          "replace": ("换货源", "46558E"), "reject": ("未达标", "943B35")}
MONEY = '#,##0.00####'
PCT = '0.00####"%"'  # Values from the Node engine are already in percentage points.
WEIGHT = '0.0000##'
BAD = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]")
NAVY = "153847"
HEADER = PatternFill("solid", fgColor="E1EFEC")
ALT = PatternFill("solid", fgColor="F3F7F8")
TITLE_FONT = Font(name="Microsoft YaHei", bold=True, color="FFFFFF", size=13)
HEAD_FONT = Font(name="Microsoft YaHei", bold=True, color=NAVY, size=10)
LINK_FONT = Font(name="Microsoft YaHei", color="086A84", underline="single", size=10)
ALIGN = Alignment(vertical="center", wrap_text=True)


def first(*values):
    return next((v for v in values if v not in (None, "", [], {})), None)


def yesno(value):
    return "是" if value is True else "否" if value is False else None


def variants(item):
    """Merge an applied tier back into the matching SKU without losing its base price."""
    selected = item.get("selectedOffer")
    candidates = list(item.get("offers") or [])
    chosen = None
    if selected:
        if selected in candidates:
            chosen = candidates.index(selected)
        elif selected.get("offerId") is not None:
            same = [i for i, o in enumerate(candidates)
                    if all(text(o.get(k)) == text(selected.get(k)) for k in ("offerId", "skuId"))]
            if len(same) == 1:
                chosen = same[0]
        if chosen is None:
            chosen = len(candidates)
            candidates.append(selected)
    for i, original in enumerate(candidates):
        yield i == chosen, original, ({**original, **selected} if i == chosen else original)


def text(value):
    if isinstance(value, list):
        return "\n".join(text(v) for v in value)
    if isinstance(value, dict):
        return json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    return str(value) if value is not None else ""


def cell(sheet, row, col, value):
    if isinstance(value, (list, dict)):
        value = text(value)
    if isinstance(value, float) and not math.isfinite(value):
        raise ValueError("数值必须有限。")
    if isinstance(value, str):
        value = BAD.sub("�", value)
        if len(value) > 32767:
            raise ValueError(f"{sheet.title} 第 {row} 行文本超出 Excel 上限。")
    c = sheet.cell(row, col, value)
    # Force literal text even for strings starting with '=', '+', '-' or '@'.
    if isinstance(value, str):
        c.data_type = "s"
    c.alignment = ALIGN
    return c


def hyperlink(c, url):
    """Limit clickable references to known HTTPS sources. Never resolve or fetch."""
    if not isinstance(url, str) or len(url) > 2048 or re.search(r"[\s\\\x00-\x1f]", url):
        return
    try:
        u = urlsplit(url)
        if u.scheme != "https" or u.username is not None or u.password is not None or u.port not in (None, 443):
            return
        host = u.hostname or ""
    except ValueError:
        return
    if re.fullmatch(r"(?:[a-z0-9-]+\.)*(?:amazon\.com|media-amazon\.com|1688\.com|sellersprite\.com)", host):
        c.hyperlink = url
        c.font = LINK_FONT


def row(sheet, values, formats=None, minimum=42):
    n = sheet.cursor
    sheet.cursor += 1
    height = minimum
    for i, value in enumerate(values, 1):
        c = cell(sheet, n, i, value)
        if n % 2 == 0:
            c.fill = ALT
        if formats and i in formats:
            c.number_format = formats[i]
        if isinstance(c.value, str):
            width = sheet.column_dimensions[get_column_letter(i)].width
            lines = sum(1 + int(len(v) * 2 / width) for v in c.value.split("\n"))
            height = max(height, lines * 16 + 8)
    sheet.row_dimensions[n].height = min(300, height)
    return n


def table(book, title, subtitle, headers, widths, color=NAVY, frozen="B5"):
    sheet = book.create_sheet(title)
    sheet.sheet_view.showGridLines = False
    sheet.sheet_properties.tabColor = color
    sheet.freeze_panes = frozen
    sheet.print_title_rows = "1:4"
    sheet.cursor = 5
    stop = min(7, len(headers))
    for n, value in [(1, title + "   /   " + book.banner), (2, subtitle)]:
        sheet.merge_cells(start_row=n, start_column=1, end_row=n, end_column=stop)
        c = cell(sheet, n, 1, value)
        c.font = TITLE_FONT if n == 1 else HEAD_FONT
        c.fill = PatternFill("solid", fgColor=color) if n == 1 else ALT
        sheet.row_dimensions[n].height = 33 if n == 1 else 39
    sheet.row_dimensions[3].height = 6
    sheet.row_dimensions[4].height = 34
    for i, (label, width) in enumerate(zip(headers, widths, strict=True), 1):
        sheet.column_dimensions[get_column_letter(i)].width = width
        c = cell(sheet, 4, i, label)
        c.fill, c.font = HEADER, HEAD_FONT
    return sheet


def picture(sheet, n, encoded):
    if not encoded:
        return "未提供主图数据"
    if Image is None:
        return "缺少 Pillow，未嵌图"
    if not isinstance(encoded, str) or len(encoded) > 8 * 1024**2:
        return "主图格式错误或过大"
    try:
        blob = base64.b64decode(encoded, validate=True)
        with Image.open(io.BytesIO(blob), formats=["PNG", "JPEG"]) as im:
            if im.width * im.height > 16_000_000:
                return "主图超过 1600 万像素"
            im = ImageOps.exif_transpose(im)
            im.thumbnail((288, 240), Image.Resampling.LANCZOS)
            thumb = io.BytesIO()
            im.convert("RGBA").save(thumb, format="PNG")
            ratio = min(120 / im.width, 100 / im.height)
            w, h = max(1, round(im.width * ratio)), max(1, round(im.height * ratio))
        thumb.seek(0)
        drawing = Drawing(thumb)
        anchor = AnchorMarker(col=1, row=n - 1, colOff=emu((141 - w) // 2), rowOff=emu((120 - h) // 2))
        drawing.anchor = OneCellAnchor(_from=anchor, ext=XDRPositiveSize2D(emu(w), emu(h)))
        sheet.add_image(drawing)
        return ""
    except (ValueError, OSError, SyntaxError, Image.DecompressionBombError):
        return "主图无效，仅接受 PNG/JPEG"


MAIN = ["排名", "产品主图", "产品名称", "参考 ASIN", "广告花费占比", "核心关键词", "亚马逊类目",
        "月搜索量", "售价 $", "评分", "评论数", "星级", "FBA 尺寸", "包装尺寸 cm", "包装毛重 kg",
        "上架时间", "1688 采购价 ¥", "判定原因", "待补字段", "下一步", "采购上限 ¥", "参考货值 ¥",
        "同款核验", "已核词数", "较低季广告后利润 ¥", "行标识"]
WIDTHS = [9, 21, 26, 18, 16, 25, 27, 14, 12, 10, 12, 10, 19, 26, 16, 16, 18, 53, 32, 44, 16, 16, 16, 12, 22, 18]


def build(data):
    mode, items, summary = data["mode"], data["results"], data["summary"]
    if mode not in MODES or not isinstance(items, list) or len(items) > 1000:
        raise ValueError("请检查报告模式与记录数量，单次最多 1000 条。")
    counts = Counter(item["status"] for item in items)
    if set(counts) - STATES.keys() or len(items) != summary["total"] or any(
            counts[key] != summary[key] for key in STATES):
        raise ValueError("汇总数量或状态与结果不符。")
    book = openpyxl.Workbook()
    book.remove(book.active)
    book.banner = MODES[mode] + "   ·   " + text(data.get("createdAt"))
    if mode == "snapshot" and data.get("capturedAt"):
        book.banner = "网页快照   ·   采集于 " + text(data["capturedAt"]) + "   ·   报告生成于 " + text(data.get("createdAt"))
    overview = table(book, "复核汇总", "静态报告，所有结论来自输入。演示数据不能用于采购。主图缺失和来源异常见「采集异常」。",
                     ["范围", "数量", "说明"], [20, 14, 82], "875116" if mode != "live" else NAVY)
    mains = {key: table(book, title, "按原输入顺序编号。E 列为五词峰值占比，Q 列仅列出已核同款成本。具体原因和补证建议见 R–T 列。",
                        MAIN, WIDTHS, color, "E5") for key, (title, color) in STATES.items()}
    traffic = table(book, "流量核查", "流量按来源原值展示。仅在同站点、同子 ASIN、同来源和同周期下进行比较。",
                    ["子 ASIN", "商品名称", "自然词数", "广告词数", "自然占比", "广告占比", "统计周期", "来源",
                     "子体月销", "父体月销", "卖家登记地", "配送", "行标识",
                     "其他销量线索", "月销口径", "销量下限", "广告词线索（spWords）",
                     "冲突时 · 选品页原值", "冲突时 · 反查页原值", "子体销量线索（周期待核）"],
                    [18, 28, 14, 14, 15, 15, 27, 38, 16, 16, 18, 20, 18, 22, 24, 16, 30, 50, 50, 27])
    ads = table(book, "广告明细", "金额单位为美元。按有效词顺序记录周峰，空白待核。五词合计除以售价，与利润中的广告预算分列。",
                ["子 ASIN", "商品名称", "售价 $", "已核词数", "已核峰值合计 $", "五词占比", "占比上限",
                 "周峰 1", "周峰 2", "周峰 3", "周峰 4", "周峰 5", "原始词证据", "行标识"],
                [18, 26, 12, 15, 18, 15, 15, 12, 12, 12, 12, 12, 52, 18])
    profit = table(book, "海运利润", "体积重取长宽高之积除以体积重除数。实重和体积重取大值计费。缺入库费用时，上限为乐观值。",
                   ["子 ASIN", "商品名称", "售价 $", "汇率 ¥/$", "体积重 kg", "计费重 kg", "海运 ¥", "每套成本 ¥",
                    "1–9 月广告前净利率", "10–12 月广告前净利率", "广告预算", "较低季广告后净利率", "广告后利润 ¥",
                    "净利门槛", "采购上限 ¥", "预算余额 ¥", "佣金率", "1–9 月配送仓储 $", "10–12 月配送仓储 $",
                    "入库与其他 ¥", "体积重除数", "海运 ¥/kg", "行标识"],
                   [18, 26, 12, 14, 15, 15, 15, 18, 24, 24, 15, 24, 19, 15, 18, 17, 15, 22, 22, 18, 16, 17, 18])
    offers = table(book, "采购核价", "每个报价独占一行。选中只代表本次对照的规格，不能证明同款。页面起价不得代替规格报价。",
                   ["子 ASIN", "商品名称", "是否选中", "货源编号", "SKU 编号", "规格", "每包报价 ¥", "计价单位",
                    "每包件数", "美版每套件数", "起订数量", "阶梯起点", "页面起价 ¥", "起订货款 ¥", "同款核验",
                    "供应商", "货源标题", "详情链接", "SKU 阶梯", "采价时间", "运税口径", "行标识", "原始起订量",
                    "原始规格价 ¥", "页面阶梯参考", "货号", "售罄", "同款证据或来源", "详情异常"],
                   [18, 25, 12, 21, 21, 36, 17, 13, 12, 17, 13, 14, 16, 18, 18, 30, 44, 48, 32, 25, 32, 18,
                    16, 18, 32, 20, 14, 36, 25])
    evidence = table(book, "核验依据", "链接由上游提供。仅允许指定平台的 HTTPS 网址作为超链接，其余按文本展示。工作簿生成期间不下载图片。",
                     ["子 ASIN", "商品名称", "状态", "完整 listing 标题", "商品链接", "主图来源", "主图状态",
                      "类目路径", "卖家", "报价收货地", "核验时间", "商品来源", "行标识",
                      "上架日期线索", "评分数量线索", "美区价格已核", "含金属", "带电", "电子产品", "工具套装", "主体标识"],
                     [18, 26, 14, 62, 48, 48, 28, 46, 22, 24, 25, 38, 18, 26, 19, 18, 14, 12, 14, 14, 14])
    issues = table(book, "采集异常", "复核流程上报的问题与本地嵌图失败记录。未取得的数据不应按零处理。",
                   ["处理阶段", "子 ASIN", "异常说明"], [24, 20, 82], "943B35")
    for issue in data.get("issues") or []:
        row(issues, [issue.get("stage"), issue.get("asin"), issue.get("message")])
    pictures = 0
    for rank, item in enumerate(items, 1):
        x, p = item.get("input") or {}, item.get("product") or {}
        key = item.get("id")
        asin = first(item.get("asin"), p.get("asin"), x.get("asin"))
        name = first(item.get("name"), p.get("name"), x.get("name"))
        price = first(x.get("price"), p.get("price"))
        ident = [asin, name]
        sheet = mains[item["status"]]
        dims = [first(x.get(k), p.get(k)) for k in ("length", "width", "height")]
        size = " × ".join(map(str, dims)) if None not in dims else None
        verified = x.get("match") == "verified" and item.get("cost") is not None
        cost = item.get("cost") if verified else None
        earnings = item.get("profit") if verified else None
        ratio = item.get("adRatio") if item.get("peakCount") == 5 else None
        n = row(sheet, [rank, None, name, asin, ratio, p.get("keyword"), p.get("category"), p.get("monthlySearch"),
                        price, p.get("rating"), p.get("reviews"), p.get("rating"), p.get("fbaSize"), size,
                        first(x.get("weight"), p.get("weight")), p.get("listed"), cost, item.get("reasons"),
                        item.get("missing"), item.get("nextAction"), item.get("cap"), item.get("reference"),
                        x.get("match"), item.get("peakCount"), earnings, key],
                {5: PCT, 9: MONEY, 10: "0.0", 12: '0.0" 星"', 15: WEIGHT, 17: MONEY, 21: MONEY, 22: MONEY, 25: MONEY}, 90)
        problem = picture(sheet, n, first(item.get("imageBase64"), p.get("imageBase64")))
        if problem:
            cell(sheet, n, 2, problem)
            row(issues, ["主图嵌入", asin, problem + " · " + text(first(key, name))])
        else:
            pictures += 1
        conflict = p.get("trafficConflict") if isinstance(p.get("trafficConflict"), dict) else {}
        row(traffic, [*ident, p.get("organicWords"), p.get("paidWords"), p.get("organicTraffic"), p.get("paidTraffic"),
                      first(p.get("trafficPeriod"), p.get("period")), first(p.get("trafficSource"), item.get("source")),
                      p.get("sales"), p.get("parentSales"), p.get("sellerCountry"), p.get("fulfillment"), key,
                      p.get("otherSales"), p.get("monthlySalesScope"), p.get("salesFloor"), p.get("spWords"),
                      conflict.get("selection"), conflict.get("reverse"), p.get("childSalesHint")],
            {5: "0.00%", 6: "0.00%"})
        peaks = x.get("peaks") or []
        if not isinstance(peaks, list) or len(peaks) > 5:
            raise ValueError("peaks 只接受最多 5 个位置。")
        row(ads, [*ident, price, item.get("peakCount"), item.get("peakSum"), ratio, x.get("adLimit"),
                  *peaks, *([None] * (5 - len(peaks))), first(item.get("peakEvidence"), p.get("peakEvidence")), key],
            {3: MONEY, 5: MONEY, 6: PCT, 7: PCT})
        row(profit, [*ident, price, x.get("fx"), item.get("volumeKg"), item.get("billKg"), item.get("sea"), cost,
                     item.get("lowMargin") if verified else None, item.get("highMargin") if verified else None,
                     x.get("adBudget"), item.get("netMargin") if verified else None, earnings, x.get("target"),
                     item.get("cap"), item.get("headroom"), x.get("commission"), x.get("lowFee"), x.get("highFee"),
                     x.get("other"), x.get("divisor"), x.get("seaRate"), key],
            {3: MONEY, 5: WEIGHT, 6: WEIGHT, 7: MONEY, 8: MONEY, 9: PCT, 10: PCT, 11: PCT, 12: PCT, 13: MONEY,
             14: PCT, 15: MONEY, 16: MONEY, 17: PCT})
        n = row(evidence, [*ident, STATES[item["status"]][0], first(p.get("title"), p.get("listingTitle")),
                           first(p.get("url"), p.get("productUrl"), p.get("amazonUrl")), p.get("imageUrl"),
                           problem or "已嵌入", first(p.get("categoryPath"), p.get("category")), p.get("seller"),
                           first(p.get("destination"), p.get("shipTo")), first(p.get("checkedAt"), data.get("createdAt")),
                           first(p.get("source"), item.get("source")), key, p.get("listedHint"), p.get("ratings"),
                           *[yesno(p.get(k)) for k in ("usPriceVerified", "metal", "powered", "electronic", "toolSet", "logo")]])
        for col in (5, 6, 12):
            link = evidence.cell(n, col)
            hyperlink(link, link.value)
        for chosen, original, offer in variants(item):
            n = row(offers, [*ident, "是" if chosen else "否", text(offer.get("offerId")), text(offer.get("skuId")),
                             offer.get("sku"), offer.get("quote"), offer.get("unit"), offer.get("pack"), x.get("units"),
                             offer.get("moq"), offer.get("tierMin"), offer.get("minPrice"), item.get("order") if chosen else None,
                             x.get("match") if chosen else None, offer.get("supplier"), offer.get("title"), offer.get("url"),
                             offer.get("tiers"), offer.get("quotedAt"), offer.get("freightTax"), key,
                             original.get("moq"), original.get("quote"), offer.get("offerTiers"), offer.get("model"),
                             yesno(offer.get("soldOut")), x.get("source") if chosen else None, offer.get("detailError")],
                    {7: MONEY, 13: MONEY, 14: MONEY, 24: MONEY})
            hyperlink(offers.cell(n, 18), offer.get("url"))
    row(overview, ["商品", len(items), "每个结果占一行。序号保留输入顺序，各状态页独立展示。"])
    for code, explanation in [("pass", "仅代表本次引擎及上游已检查的条件通过，其他要求另核。"),
                              ("pending", "证据不全，按待补字段和下一步继续核对。"),
                              ("replace", "商品可保留，更换候选货源后重新复核。"),
                              ("reject", "当前方案未达标，先核对已知超限项。")]:
        row(overview, [STATES[code][0], summary[code], explanation])
    row(overview, ["主图", pictures, "成功嵌入的商品图片数。未嵌入时各状态页 B 列注明原因。"])
    row(overview, ["货源", offers.cursor - 5, "候选报价按货源与规格展开。未核同款只列参考货值。"])
    row(overview, ["异常", issues.cursor - 5, "包括上游异常及本地图片缺失，同一商品可有多项。"])
    row(overview, ["口径", None, "人民币金额按美版每套，起订货款按笔。百分数以百分点保存，空白表示未取得或不适用。"])
    for sheet in book:
        if sheet is not overview and sheet.cursor > 5:
            sheet.auto_filter.ref = f"A4:{get_column_letter(sheet.max_column)}{sheet.cursor-1}"
    return book


def verify_browser(payload, data):
    """Read back the serialized browser report before creating the destination file."""
    payload.seek(0)
    book = openpyxl.load_workbook(payload)
    pictures = quotes = offer_count = 0
    expected = data["results"]

    def check(ok, label):
        if not ok:
            raise ValueError("网页报告回读核验失败，" + label)

    def equal(value, original):
        if isinstance(original, (int, float)) and isinstance(value, (int, float)):
            return math.isclose(value, original, rel_tol=1e-12)
        return value == (None if original == "" else original)

    try:
        for code, (title, _) in STATES.items():
            sheet = book[title]
            records = [(i, r) for i, r in enumerate(expected, 1) if r["status"] == code]
            check(sheet.max_row == 4 + len(records), title + " 行数不符")
            anchors = Counter((img.anchor._from.row + 1, img.anchor._from.col + 1) for img in sheet._images)
            for n, (rank, record) in enumerate(records, 5):
                asin = record["asin"]
                check(sheet.cell(n, 1).value == rank and sheet.cell(n, 4).value == asin, title + " ASIN 错位")
                price = first(record["input"].get("price"), record["product"].get("price"))
                check(equal(sheet.cell(n, 9).value, price), asin + " 售价不符")
                cost = record.get("cost") if record["input"].get("match") == "verified" else None
                check(equal(sheet.cell(n, 17).value, cost), asin + " 同款成本不符")
                embedded = book["核验依据"].cell(rank + 4, 7).value == "已嵌入"
                check(anchors.pop((n, 2), 0) == int(embedded), asin + " 主图位置或数量不符")
                pictures += int(embedded)
            check(not anchors, title + " 存在未关联图片")
        offers = book["采购核价"]
        for n, record in enumerate(expected, 5):
            asin = record["asin"]
            for title in ("核验依据", "流量核查", "广告明细", "海运利润"):
                check(book[title].cell(n, 1).value == asin, title + " ASIN 错位")
            for chosen, _, offer in variants(record):
                offer_count += 1
                invoice = {1: asin, 3: "是" if chosen else "否", 4: text(offer.get("offerId")),
                           5: text(offer.get("skuId")), 7: offer.get("quote"), 11: offer.get("moq"),
                           13: offer.get("minPrice"), 18: offer.get("url"), 20: offer.get("quotedAt")}
                check(all(equal(offers.cell(4 + offer_count, col).value, value) for col, value in invoice.items()),
                      asin + " 规格、报价或货源关联不符")
                amount = offer.get("quote")
                if not offer.get("soldOut") and not offer.get("detailError") and isinstance(amount, (float, int)):
                    quotes += int(amount > 0)
        check(offers.max_row == 4 + offer_count, "货源行数不符")
        stats = dict(book["复核汇总"].iter_rows(min_row=5, max_col=2, values_only=True))
        check(stats.get("主图") == pictures and stats.get("货源") == offer_count and
              stats.get("商品") == len(expected), "商品、主图或货源数量与汇总不符")
        return {"products": len(expected), "pictures": pictures, "offerRows": offer_count, "pricedRows": quotes}
    finally:
        book.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    path = parser.parse_args().output
    if path.suffix.lower() != ".xlsx" or str(path).startswith(("\\\\", "//")):
        parser.error("输出须为本地 .xlsx 文件。")
    if path.exists():
        parser.error("目标已存在，请选择新的文件名。")
    limit = 128 * 1024**2
    payload = sys.stdin.buffer.read(limit + 1)
    if len(payload) > limit:
        raise ValueError("报告超过 128 MiB，请分批处理。")
    data = json.loads(payload.decode("utf-8-sig"))
    book = build(data)
    output = io.BytesIO()
    book.save(output)
    result = {"file": str(path), "sheets": len(book.worksheets)}
    if data.get("mode") == "snapshot" and data.get("capturedAt"):
        result["audit"] = verify_browser(output, data)
    with path.open("xb") as stream:
        stream.write(output.getbuffer())
    print(json.dumps(result))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError) as error:
        sys.exit(f"Excel 导出失败：{error}")
    except Exception as error:
        sys.exit(f"报告格式或工作簿生成失败（{type(error).__name__}）。")
