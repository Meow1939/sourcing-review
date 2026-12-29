// 只核算所填的报价、费用和竞价证据。无网络请求，无持久化。
(function (root) {
  "use strict";

  // 用分数比较阈值，避免 0.1 + 0.2 一类误差误杀边界商品。
  // 输入用十进制，内部不逐项四舍五入。只有采购上限须向下取至分。
  class Fraction {
    constructor(n, d = 1n) {
      // 约分防止多个高精度输入连乘时，分子分母转成浮点后溢出。
      let a = n < 0n ? -n : n, b = d;
      while (b) [a, b] = [b, a % b];
      this.n = n / a;
      this.d = d / a;
    }
    add(b) { return new Fraction(this.n * b.d + b.n * this.d, this.d * b.d); }
    sub(b) { return new Fraction(this.n * b.d - b.n * this.d, this.d * b.d); }
    mul(b) { return new Fraction(this.n * b.n, this.d * b.d); }
    div(b) { return new Fraction(this.n * b.d, this.d * b.n); }
    above(b) { return this.n * b.d > b.n * this.d; }
    floorCents() {
      const cents = this.n * 100n;
      const floored = cents / this.d - (cents % this.d < 0n ? 1n : 0n);
      return new Fraction(floored, 100n);
    }
  }
  const zero = new Fraction(0n);
  const hundred = new Fraction(100n);
  const max = (a, b) => a.above(b) ? a : b;
  const blank = v => v == null || (typeof v === "string" && v.trim() === "");

  function parse(raw, kind = "positive") {
    if (typeof raw !== "number" && typeof raw !== "string") return null;
    const s = String(raw).trim();
    if (s.length > 48 || !/^(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(s)) return null;
    const [mantissa, exponent = "0"] = s.toLowerCase().split("e");
    const [whole, digits = ""] = mantissa.split(".");
    const scale = digits.length - Number(exponent);
    if (Math.abs(scale) > 24) return null;
    const n = BigInt(whole + digits) * 10n ** BigInt(Math.max(0, -scale));
    const d = 10n ** BigInt(Math.max(0, scale));
    if (n > BigInt(Number.MAX_SAFE_INTEGER) * d) return null;
    if ((kind === "positive" || kind === "count") && n === 0n) return null;
    if (kind === "count" && n % d !== 0n) return null;
    if (kind === "percent" && n > 100n * d) return null;
    return new Fraction(n, d);
  }

  function evaluate(input = {}) {
    const x = input || {};
    const gaps = [], failures = [], notes = [];
    function read(key, label, kind) {
      const value = parse(x[key], kind);
      if (!value) gaps.push(label + (blank(x[key]) ? "待补充" : "输入无效"));
      return value;
    }
    const price = read("price", "美国站售价");
    const fx = read("fx", "汇率");
    const commission = read("commission", "佣金率", "percent");
    const lowFee = read("lowFee", "1–9 月费用", "fee");
    const highFee = read("highFee", "10–12 月费用", "fee");
    const other = read("other", "入库与其他费用", "fee");
    const target = read("target", "净利率门槛", "percent");
    const adBudget = read("adBudget", "广告预算比例", "percent");
    const adLimit = read("adLimit", "五词占比上限", "percent");
    const length = read("length", "包装长");
    const width = read("width", "包装宽");
    const height = read("height", "包装高");
    const weight = read("weight", "包装毛重");
    const divisor = read("divisor", "体积重除数");
    const seaRate = read("seaRate", "海运单价", "fee");
    const quote = read("quote", "每包报价");
    const pack = read("pack", "每包件数", "count");
    const units = read("units", "美版每套件数", "count");
    const moq = read("moq", "起订包数", "count");

    const volumeKg = length && width && height && divisor && length.mul(width).mul(height).div(divisor);
    const billKg = weight && volumeKg && max(weight, volumeKg);
    const sea = billKg && seaRate && billKg.mul(seaRate);
    // 允许将同款整包拆零使用，按件分摊。起订货款单独计算。
    const reference = quote && units && pack && quote.mul(units).div(pack);
    const cost = x.match === "verified" ? reference : null;
    const order = quote && moq && quote.mul(moq);
    if (x.match === "mismatch") notes.push("规格不符，请更换货源");
    else if (x.match !== "verified") gaps.push("同款及装箱内容待核");

    // 五个位置对应已按排名顺延的有效词。未知峰值不参与求和。
    const peaks = Array.isArray(x.peaks) ? x.peaks : [];
    const valid = Array.from({length: 5}, (_, i) => parse(peaks[i])).filter(Boolean);
    const peakCount = valid.length;
    const peakSum = valid.reduce((sum, v) => sum.add(v), zero);
    const adRatio = peakCount === 5 && price ? peakSum.mul(hundred).div(price) : null;
    if (price && adLimit && peakSum.mul(hundred).above(price.mul(adLimit))) {
      failures.push("已核竞价之和已超过广告占比上限");
    } else if (peakCount < 5) {
      gaps.push("尚缺 " + (5 - peakCount) + " 个有效周峰值");
    }

    const revenue = price && fx && price.mul(fx);
    const referral = revenue && commission && revenue.mul(commission).div(hundred);
    const allowance = revenue && target && revenue.mul(hundred.sub(target)).div(hundred);
    const seasonFee = fx && max(lowFee || zero, highFee || zero).mul(fx);
    // 缺费用时只做必要开支下界判断。未知款式报价绝不用于淘汰。
    if (allowance) {
      const freightFloor = seaRate && max(weight || zero, volumeKg || zero).mul(seaRate);
      const fixedFloor = seasonFee.add(referral || zero).add(freightFloor || zero).add(other || zero);
      if (fixedFloor.above(allowance)) failures.push("已知费用已超过净利目标允许的总成本");
      else if (cost && fixedFloor.add(cost).above(allowance)) failures.push("已核整套成本使广告前净利率低于门槛");
    }

    let cap = null, headroom = null, lowMargin = null, highMargin = null, netMargin = null, profit = null;
    if (revenue && referral && lowFee && highFee && sea) {
      if (allowance && (other || blank(x.other))) {
        const limit = allowance.sub(referral).sub(seasonFee).sub(sea).sub(other || zero);
        cap = limit.floorCents();
        headroom = reference && limit.sub(reference);
        if (!other) notes.push("采购上限尚未扣除入库与其他费用");
        if (!cost && reference && reference.above(limit)) notes.push("参考货值超过上限，需另核货源");
      }
      if (cost && other) {
        const balance = revenue.sub(referral).sub(sea).sub(other).sub(cost);
        const percent = amount => amount.mul(hundred).div(revenue);
        lowMargin = percent(balance.sub(lowFee.mul(fx)));
        highMargin = percent(balance.sub(highFee.mul(fx)));
        if (adBudget) {
          profit = balance.sub(seasonFee).sub(revenue.mul(adBudget).div(hundred));
          netMargin = percent(profit);
        }
      }
    }
    const status = failures.length ? "reject" : x.match === "mismatch" ? "replace" : gaps.length ? "pending" : "pass";
    const reasons = [...failures, ...notes, ...gaps];
    if (status === "pass") reasons.push("本次采购、费用与五词占比复核通过");
    const amounts = {volumeKg, billKg, sea, cap, headroom, reference, cost, order, lowMargin, highMargin,
      netMargin, profit, peakSum, adRatio};
    const result = {status, reasons, peakCount};
    for (const [key, v] of Object.entries(amounts)) {
      result[key] = v ? Number(v.n) / Number(v.d) : null;
    }
    return result;
  }

  if (typeof module === "object" && module.exports) module.exports = {evaluate};
  else root.SourcingReview = {evaluate};
})(globalThis);
