"""Convert an existing selection workbook to a local, unverified pipeline snapshot."""

import argparse
import base64
import io
import json
import math
import re
import sys
import unicodedata
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path
from urllib.parse import urlsplit
from zipfile import ZipFile

try:
    from openpyxl import load_workbook
except ImportError:
    raise SystemExit("请先安装 openpyxl 3.1+，参阅 docs/import-selection.md。")

try:
    from PIL import Image, ImageOps
except ImportError:
    Image = None

MAX_BYTES = 8 * 1024**2
EMPTY = {"待核", "待核实", "未核", "未知", "未确认", "未提供", "不详", "n.a.", "N/A", "-", "—", ""}
ASIN = re.compile(r"[A-Z0-9]{10}")
OFFER = re.compile(r"/offer/(\d{1,20})\.html")


def clean(obj):
    return {k: v for k, v in obj.items() if v not in (None, "", [], {})}


def norm(value):
    return re.sub(r"\s+", "", unicodedata.normalize("NFKC", str(value or ""))).replace("–", "-").casefold()


def value(record, *headers):
    for header in headers:
        c = record.get(norm(header))
        if c is not None and c.data_type != "e" and c.value is not None:
            v = c.value.strip() if isinstance(c.value, str) else c.value
            if v not in EMPTY:
                return v
    return None


def label(record, *headers):
    v = value(record, *headers)
    return str(v) if v is not None else None


def number(record, *headers, count=False, zero=False):
    v = value(record, *headers)
    if isinstance(v, bool) or v is None or not re.fullmatch(r"(?:\d+\.?\d*|\.\d+)", str(v)):
        return None
    num = float(v)
    if not math.isfinite(num) or num > 2**53 - 1 or (num == 0 and not zero):
        return None
    if count and not num.is_integer():
        return None
    return int(num) if num.is_integer() else num


def day(record, *headers):
    v = value(record, *headers)
    if isinstance(v, datetime):
        v = v.date()
    try:
        return date.fromisoformat(str(v)).isoformat()
    except ValueError:
        return None


def rate(c):
    """Interpret only explicit percentages, never infer a scale from magnitude."""
    if c is None:
        return None
    v = c.value
    if isinstance(v, str) and re.fullmatch(r"\d+(\.\d+)?%", v.strip()):
        n = float(v.strip()[:-1])
    elif isinstance(v, (float, int)) and "%" in c.number_format and '"%"' not in c.number_format:
        n = float(Decimal(str(v)) * 100)
    else:
        return None
    return n if 0 <= n <= 100 else None


def url(record, *headers, hosts):
    for name in headers:
        c = record.get(norm(name))
        if c is None:
            continue
        raw = c.hyperlink.target if c.hyperlink else c.value
        if not isinstance(raw, str) or re.search(r"[\s\\\x00-\x1f]", raw):
            continue
        try:
            u = urlsplit(raw)
            if u.scheme != "https" or u.netloc.lower() not in hosts:
                continue
            # Carry no query parameters, credentials, fragment or signed tokens.
            return f"https://{u.hostname}{u.path}"
        except ValueError:
            pass
    return None


def table(book, name, *, many=False):
    if name not in book.sheetnames:
        return {}, None, 0
    sheet = book[name]
    if sheet.max_column > 256 or sheet.max_row > 12000:
        raise ValueError(f"「{name}」的表格区域超出支持范围。")
    for i, cells in enumerate(sheet.iter_rows(max_row=min(40, sheet.max_row)), 1):
        headers = [norm(c.value) for c in cells]
        anchor = next((k for k in ("参考asin", "子asin", "asin") if k in headers), None)
        if anchor:
            break
    else:
        raise ValueError(f"「{name}」缺少 ASIN 表头。")
    usable = [h for h in headers if h]
    if len(usable) != len(set(usable)):
        raise ValueError(f"「{name}」存在重复表头。")
    records = {}
    for cells in sheet.iter_rows(min_row=i+1):
        record = {h: c for h, c in zip(headers, cells) if h}
        asin = (label(record, anchor) or "").upper()
        if not ASIN.fullmatch(asin):
            if name in ("待核", "已通过") and value(record, "产品名称") is not None:
                raise ValueError(f"「{name}」第 {cells[0].row} 行缺少有效子 ASIN。")
            continue
        if many:
            records.setdefault(asin, []).append(record)
        elif asin in records:
            raise ValueError(f"「{name}」第 {cells[0].row} 行子 ASIN 重复，无法唯一关联。")
        else:
            records[asin] = record
    return records, headers, i


def cost_settings(book, header_row):
    if not header_row:
        return {}, None
    fields = {norm(name): key for name, key in [
        ("汇率 ¥/$", "fx"), ("广告费率", "adBudget"), ("净利门槛", "target"),
        ("体积重除数", "divisor"), ("海运 ¥/kg", "seaRate"), ("仓储月数", "months")]}
    settings = {}
    for row in book["海运利润"].iter_rows(max_row=header_row-1):
        for left, right in zip(row, row[1:]):
            key = fields.get(norm(left.value))
            if key:
                settings[key] = (rate(right) if key in ("adBudget", "target") else
                                 number({"x": right}, "x", zero=key in ("months", "seaRate")))
    months = settings.pop("months", None)
    return clean(settings), months


def season(fees, prefix, months):
    combined = number(fees, prefix + "月配送仓储 $", zero=True)
    if combined is not None:
        return combined
    fba = number(fees, prefix + "月配送 $", zero=True)
    storage = number(fees, prefix + "月仓储 $/月", zero=True)
    if None not in (fba, storage, months):
        return float(Decimal(str(fba)) + Decimal(str(storage)) * Decimal(str(months)))
    return None


def traffic(record):
    result = {
        "organicWords": number(record, "自然词数", count=True, zero=True),
        "paidWords": number(record, "广告词数", count=True, zero=True),
        "trafficPeriod": label(record, "反查周期", "统计周期"),
        "trafficSource": url(record, "本轮反查", "来源", hosts={"www.sellersprite.com", "sellersprite.com"}),
    }
    organic = rate(record.get(norm("自然流量占比")))
    paid = rate(record.get(norm("广告流量占比")))
    if (organic is not None and paid is not None and organic + paid <= 100
            and result["trafficPeriod"] and result["trafficSource"]):
        result.update(organicTraffic=organic/100, paidTraffic=paid/100)
    return clean(result)


def peak_evidence(record):
    peaks, details, seen = [None] * 5, [], set()
    for i in range(1, 6):
        term = label(record, f"关键词 {i}")
        rank = number(record, f"第{i}词原排名", count=True)
        price = number(record, f"红色周峰 {i} $")
        week = label(record, f"峰值周 {i}") or ""
        if not (term and rank and price and re.fullmatch(r"\d{4}W(?:0[1-9]|[1-4]\d|5[0-3])", week)):
            continue
        if norm(term) in seen or (details and rank <= details[-1]["rank"]):
            continue
        peaks[i-1] = price
        seen.add(norm(term))
        details.append(dict(rank=rank, keyword=term, peak=price, week=week))
    return peaks, details


def candidate(record, direct=False):
    hosts = {"detail.1688.com"}
    link = url(record, "候选1688链接", "商品链接", "1688比对链接", hosts=hosts)
    match = OFFER.fullmatch(urlsplit(link).path) if link else None
    if not match:
        return None
    result = dict(offerId=match[1], url=link)
    source = url(record, "查价来源", hosts=hosts)
    if direct or link == source:
        sku = re.fullmatch(r"(?:SKU\s*)?(\d+)", label(record, "候选 SKU") or "", re.I)
        result.update(quote=number(record, "候选单价 ¥", "规格单价 ¥"),
                      moq=number(record, "候选起订量", "起订量", count=True),
                      skuId=sku[1] if sku else None, unit=label(record, "计价单位", "单位"),
                      sku=label(record, "候选规格", "1688 实查规格"),
                      supplier=label(record, "候选供应商", "1688 供应商"),
                      quotedAt=day(record, "查价日"), freightTax=label(record, "运费及税费"))
    return clean(result)


def collect_offers(records):
    result = {}
    for record, direct in records:
        item = candidate(record, direct)
        if not item:
            continue
        key = (item["offerId"], item.get("skuId", ""), item.get("sku", ""))
        if key not in result:
            result[key] = item
        else:
            result[key].update(item)
    # A bare link must not duplicate a more specific entry from another sheet.
    linked = {k[0] for k, item in result.items() if len(item) > 2}
    return [item for k, item in result.items() if len(item) > 2 or k[0] not in linked]


def embedded(sheet, headers):
    if Image is None or not headers or norm("产品主图") not in headers:
        return {}
    col = headers.index(norm("产品主图"))
    images = {}
    for image in sheet._images:
        anchor = getattr(image.anchor, "_from", None)
        if anchor is None or anchor.col != col or not isinstance(image.ref, io.BytesIO):
            continue
        n = anchor.row + 1
        if n in images:
            images[n] = None  # Ambiguous anchors must not be matched by position.
            continue
        try:
            with Image.open(image.ref, formats=["JPEG", "PNG"]) as im:
                if im.width * im.height > 16_000_000:
                    continue
                im.thumbnail((288, 288), Image.Resampling.LANCZOS)
                im = ImageOps.exif_transpose(im).convert("RGBA")
                dst = Image.new("RGB", im.size, "white")
                dst.paste(im, mask=im.getchannel("A"))
                out = io.BytesIO()
                dst.save(out, "JPEG", quality=82)
                images[n] = base64.b64encode(out.getvalue()).decode("ascii")
        except (OSError, ValueError, SyntaxError, Image.DecompressionBombError):
            continue
    return images


def convert(book):
    ads, _, _ = table(book, "广告明细")
    flows, _, _ = table(book, "流量核查")
    costs, _, start = table(book, "海运利润")
    facts, _, _ = table(book, "核验依据")
    supply, _, _ = table(book, "采购核价", many=True)
    recheck, _, _ = table(book, "1688复核", many=True)
    settings, months = cost_settings(book, start)
    products, offers, evidence, images = [], {}, {}, []
    for sheet in ("待核", "已通过"):
        main, headers, _ = table(book, sheet)
        if not main:
            continue
        if norm("产品名称") not in headers:
            raise ValueError("主表缺少产品名称字段。")
        photos = embedded(book[sheet], headers)
        for asin, rec in main.items():
            if asin in evidence:
                raise ValueError("同一子 ASIN 在多张主表重复。")
            src, fee = facts.get(asin, {}), costs.get(asin, {})
            peaks, details = peak_evidence(ads.get(asin, {}))
            country = label(src, "登记地")
            delivery = label(src, "配送信息") or label(rec, "配送方式")
            floor = re.fullmatch(r"(\d+)\+", label(rec, "近月购买量档位") or "")
            product = clean({
                "asin": asin, "name": label(rec, "产品名称"), "price": number(rec, "售价", "售价 $"),
                "category": label(rec, "亚马逊类目"), "keyword": label(rec, "核心关键词"),
                "monthlySearch": number(rec, "月搜索量", count=True, zero=True),
                "rating": number(rec, "评分"), "reviews": number(rec, "评论数", count=True, zero=True),
                "listed": day(rec, "上架时间"), "fbaSize": label(rec, "FBA尺寸"),
                "weight": number(fee, "包装毛重 kg") or number(rec, "包装重量", "包装毛重 kg"),
                "length": number(fee, "包装长 cm"), "width": number(fee, "包装宽 cm"),
                "height": number(fee, "包装高 cm"), "commission": rate(fee.get(norm("亚马逊佣金率"))),
                "lowFee": season(fee, "1–9", months), "highFee": season(fee, "10–12", months),
                "other": number(fee, "入库与其他 ¥", zero=True), "salesFloor": int(floor[1]) if floor else None,
                "sellerCountry": {"中国大陆": "CN", "中国香港": "HK"}.get(country, country),
                "fulfillment": {"亚马逊配送": "FBA", "FBA": "FBA", "FBM": "FBM"}.get(delivery),
                "destination": label(src, "收货地"), "categoryPath": label(src, "美国站类目路径"),
                "checkedAt": day(src, "复核日期"), "title": label(src, "参考listing标题") or label(rec, "参考listing标题"),
                "url": url(src, "美国站价格页", hosts={"www.amazon.com", "amazon.com"}),
                "imageUrl": url(src, "原始主图", hosts={"m.media-amazon.com", "images.amazon.com"}),
                "source": "历史选品工作簿", "peakEvidence": details, **traffic(flows.get(asin, {})),
            })
            products.append(product)
            photo = photos.get(rec[norm("产品名称")].row)
            if photo:
                images.append((product, photo))
            offers[asin] = collect_offers([(r, False) for r in supply.get(asin, [])] +
                                          [(r, True) for r in recheck.get(asin, [])] + [(rec, False)])
            evidence[asin] = {"peaks": peaks, "match": "unknown"}
    if not 1 <= len(products) <= 1000 or any(len(v) > 200 for v in offers.values()):
        raise ValueError("需要 1–1000 个唯一子 ASIN，每款最多 200 个候选报价。")
    job = dict(mode="snapshot", products=products, offers=offers, evidence=evidence, costs=settings)
    remaining = MAX_BYTES - len(encode(job))
    for product, photo in images:
        extra = len(photo) + len(',"imageBase64":""')
        if extra <= remaining:
            product["imageBase64"] = photo
            remaining -= extra
    return job


def encode(data):
    return json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    if args.input.suffix.lower() != ".xlsx" or args.output.suffix.lower() != ".json":
        parser.error("请提供 .xlsx 输入和 .json 输出文件名。")
    if any(str(p).startswith(("\\\\", "//")) for p in (args.input, args.output)):
        parser.error("请使用本地文件。")
    if args.output.exists():
        parser.error("拒绝覆盖已有文件，请换用新文件名。")
    if args.input.stat().st_size > 128 * 1024**2:
        parser.error("工作簿超过 128 MiB。")
    with ZipFile(args.input) as z:
        if len(z.infolist()) > 4096 or sum(e.file_size for e in z.infolist()) > 256 * 1024**2:
            parser.error("解压后内容过多。")
    # Opening a binary stream with 'rb' keeps the original workbook immutable. Normal
    # (non-streaming) openpyxl mode is necessary for image anchors and hyperlinks.
    with args.input.open("rb") as source:
        book = load_workbook(source, data_only=True, keep_links=False)
        try:
            data = convert(book)
        finally:
            book.close()
    payload = encode(data)
    if len(payload) > MAX_BYTES:
        parser.error("结构化数据本身超过 8 MiB，请拆分工作簿。")
    with args.output.open("xb") as f:
        f.write(payload)
    print(json.dumps(dict(products=len(data["products"]), images=sum("imageBase64" in p for p in data["products"]),
                          offers=sum(map(len, data["offers"].values())), bytes=len(payload))))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError) as exc:
        sys.exit(f"导入失败：{exc}")
    except Exception as exc:
        sys.exit(f"请检查工作簿结构与依赖（{type(exc).__name__}）。")
