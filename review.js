// 浏览器、CLI 和 MCP 共用此输入契约。所有金额与阈值判定都交给 core.js。
(function (root, create) {
  "use strict";
  if (typeof module === "object" && module.exports) module.exports = create(require("./core.js"));
  else root.ReviewKit = create(root.SourcingReview);
})(globalThis, function (core) {
  "use strict";

  const MAX_ROWS = 1000;
  const definitions = {
    id:         ["行标识", "", "id"],
    name:       ["商品名称", "", "text"],
    asin:       ["子 ASIN", "", "text"],
    source:     ["证据来源", "", "text"],
    price:      ["美国站售价", "USD"],
    fx:         ["美元兑人民币", "CNY/USD"],
    quote:      ["供方每包报价", "元"],
    pack:       ["供方每包件数", "件", "count"],
    units:      ["美版每套件数", "件", "count"],
    moq:        ["起订数量", "包", "count"],
    match:      ["同款核验", "", "match"],
    commission: ["佣金率", "%", "percent"],
    lowFee:     ["1–9 月配送及仓储", "USD", "fee"],
    highFee:    ["10–12 月配送及仓储", "USD", "fee"],
    other:      ["入库及其他费用", "元", "fee"],
    length:     ["包装长", "cm"],
    width:      ["包装宽", "cm"],
    height:     ["包装高", "cm"],
    weight:     ["包装毛重", "kg"],
    divisor:    ["体积重除数", "cm³/kg"],
    seaRate:    ["海运单价", "元/kg", "fee"],
    target:     ["广告前净利率下限", "%", "percent"],
    adBudget:   ["广告预算", "%", "percent"],
    adLimit:    ["五词占比上限", "%", "percent"],
    peaks:      ["五词周线峰值", "USD", "peaks"],
  };
  const entries = Object.entries(definitions);
  const fields = Object.fromEntries(entries.map(([key, [label, unit]]) => [key, {label, unit}]));
  const types = Object.fromEntries(entries.map(([k, [, , kind]]) => [k, kind || "positive"]));
  const decimal = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
  const matchOptions = ["verified", "unknown", "mismatch", ""];
  const blank = value => value == null || (typeof value === "string" && value.trim() === "");

  function numberSchema(kind) {
    const domain = {
      count:    {type:"integer", minimum:1},
      percent:  {type:"number", minimum:0, maximum:100},
      fee:      {type:"number", minimum:0},
      positive: {type:"number", exclusiveMinimum:0},
    }[kind];
    return {anyOf:[
      {maximum:Number.MAX_SAFE_INTEGER, ...domain},
      {type:"string", pattern:"^\\s*(?:" + decimal.source.slice(1,-1) + ")?\\s*$",
        description:"十进制数字文本须符合对应数值范围。空白表示待核。"},
      {type:"null"},
    ]};
  }
  function property(key) {
    switch (types[key]) {
      case "id": return {type:["string","integer","null"], description:"可省略，自动生成 ROW-行号。"};
      case "text": return {type:["string","null"]};
      case "match": return {enum:[...matchOptions, null], description:"verified 已核同款，unknown 待核，mismatch 规格不符。"};
      case "peaks": return {
        anyOf:[{type:"array", maxItems:5, items:numberSchema("positive")}, {type:"null"}, {const:""}],
        description:"按有效关键词原顺序提供最多五个周峰值。缺项填 null 或空串。",
      };
      default: return numberSchema(types[key]);
    }
  }
  const inputSchema = {
    title:"Sourcing Review · 单品复核输入",
    type:"object",
    description:"每行对应一个美版子商品和一个供方 SKU。缺省数据保持待核，百分数直接填 35 表示 35%。",
    additionalProperties:false,
    properties:Object.fromEntries(entries.map(([key,[label,unit]]) => [
      key, {title:label + (unit ? " ("+unit+")" : ""), ...property(key)},
    ])),
  };

  const common = {
    asin:"", source:"合成示例", price:20, fx:7, quote:15, pack:2, units:4, moq:10, match:"verified",
    commission:15, lowFee:3, highFee:4, other:2, length:30, width:20, height:10, weight:0.8,
    divisor:6000, seaRate:10, target:35, adBudget:30, adLimit:35,
  };
  function sample(id, name, changes) {
    return {id:"DEMO-0"+id, name, ...common, peaks:[1,1.1,1.2,1.3,2.4], ...changes};
  }
  const exampleRows = [
    sample(1,"层板支架",{}),
    sample(2,"金属杯架",{price:35.9, quote:33.8, pack:1, units:2, moq:20, lowFee:6.3,
      highFee:6.8, weight:1.2, other:5, match:"unknown", peaks:[1.4,1.8,2.1,1.6,1.5]}),
    sample(3,"圆形餐盘",{price:21, quote:12, pack:4, units:8, moq:30, match:"unknown",
      peaks:[2.7,2.8,2.5,"",""]}),
    sample(4,"挂钩轨道",{match:"mismatch", price:28, quote:24, pack:1, units:1}),
    sample(5,"不锈钢夹",{price:24.5, quote:31.6, pack:12, units:6, weight:1.4, moq:5}),
    sample(6,"烘焙网架",{price:34, units:2, pack:2, other:"", peaks:[1.5,1.7,1.3,"",""]}),
    sample(7,"铸铁锅垫",{price:23, weight:2.8, quote:19, units:4, pack:2}),
    sample(8,"门用锁扣",{price:31.5, quote:9.9, units:2, pack:1, match:"mismatch"}),
  ];

  function invalid(row, key, message) {
    throw new TypeError("第 " + row + " 行 " + key + " " + message);
  }
  function checkNumber(value, kind, row, key) {
    if (blank(value)) return;
    const raw = (typeof value === "number" || typeof value === "string") ? String(value).trim() : "";
    if (raw.length > 48 || !decimal.test(raw)) invalid(row, key, "应为十进制数，缺项可留空");
    const [mantissa, exp = 0] = raw.toLowerCase().split("e");
    const scale = (mantissa.split(".")[1] || "").length - Number(exp);
    if (Math.abs(scale) > 24) invalid(row, key, "超出可处理的精度");
    // 数字文本先逐位检查，不能让浮点转换把 1.00000000000000001 件舍入成 1。
    const scaled = BigInt(mantissa.replace(".", "")) * 10n ** BigInt(Math.max(0,-scale));
    const unit = 10n ** BigInt(Math.max(0,scale));
    if (scaled > BigInt(Number.MAX_SAFE_INTEGER) * unit) invalid(row, key, "数值过大");
    if (kind === "count" && (scaled === 0n || scaled % unit)) invalid(row, key, "应为正整数");
    if (kind === "percent" && scaled > 100n * unit) invalid(row, key, "百分数须在 0 到 100 之间");
    if (kind === "positive" && scaled === 0n) invalid(row, key, "须大于 0，缺项可留空");
  }
  function validate(value, line) {
    if (Object.prototype.toString.call(value) !== "[object Object]") invalid(line,"","应为单品对象");
    const row = Object.create(null);
    for (const [key,v] of Object.entries(value)) {
      if (!Object.hasOwn(types, key)) invalid(line, key, "是未知字段，请核对 schema");
      if (blank(v)) continue;
      switch (types[key]) {
        case "id":
        case "text":
          if (typeof v !== "string" && !(key === "id" && Number.isSafeInteger(v))) {
            invalid(line, key, "应为文本");
          }
          row[key] = String(v).trim();
          break;
        case "match":
          if (!matchOptions.includes(v)) invalid(line, key, "须为 verified、unknown 或 mismatch");
          row[key] = v;
          break;
        case "peaks":
          if (!Array.isArray(v) || v.length > 5) invalid(line, key, "应为最多五个周峰值组成的数组");
          v.forEach((p,i) => checkNumber(p,"positive",line,"peaks["+i+"]"));
          row[key] = v;
          break;
        default:
          checkNumber(v,types[key],line,key);
          row[key] = v;
      }
    }
    return row;
  }

  function action(result, missing) {
    if (result.status === "reject") return "停止当前方案，复查首个超限项。";
    if (result.status === "replace") return "保留商品，更换货源后重核规格与报价。";
    if (result.status === "pass") return "转入类目、流量、销量及主图等选品条件复核。";
    if (missing.includes("match")) return "核对供方 SKU、装箱件数与附件清单。";
    if (missing[0] === "peaks") return "按反查顺序补齐剩余 " + (5-result.peakCount) + " 个有效周峰值。";
    return "补充" + fields[missing[0]].label + "后重新计算。";
  }

  function reviewBatch(rows) {
    if (!Array.isArray(rows) || !rows.length || rows.length > MAX_ROWS) {
      throw new TypeError("rows 须为包含 1 至 " + MAX_ROWS + " 个单品对象的数组");
    }
    const seen = {id:new Map(), asin:new Map()};
    const summary = {total:rows.length, pass:0, pending:0, reject:0, replace:0};
    const results = Array.from(rows,(raw,index)=>{
      const line = index + 1;
      const row = validate(raw,line);
      const {id="ROW-"+line, name="", asin="", source=""} = row;
      for (const [key,value] of Object.entries({id,asin})) {
        if (!value) continue;
        const token = value.normalize("NFKC").trim().toUpperCase();
        if (seen[key].has(token)) invalid(line,key,"与第 "+seen[key].get(token)+" 行重复");
        seen[key].set(token,line);
      }
      const result = core.evaluate(row);
      const missing = Object.keys(types).filter(key=>{
        if (types[key] === "text" || key === "id") return false;
        if (key === "match") return !row.match || row.match === "unknown";
        if (key === "peaks") return result.peakCount < 5;
        return blank(row[key]);
      });
      summary[result.status]++;
      return {id,name,asin,source,...result,missing,nextAction:action(result,missing)};
    });
    return {version:"1",summary,results};
  }

  // 按字符扫描，保留引号内的换行、逗号、双引号及峰值空位。
  const peakColumns = ["peak1","peak2","peak3","peak4","peak5"];
  const inputColumns = new Set([...Object.keys(types).filter(k=>k!=="peaks"), ...peakColumns]);
  function parseCSV(text) {
    if (typeof text !== "string") throw new TypeError("CSV 输入须为 UTF-8 文本");
    const rows = [];
    let headers, cols = [], field = "", state = "start";
    function fail(reason) { throw new SyntaxError("CSV 第 "+(headers?rows.length+2:1)+" 条记录"+reason); }
    function closeField() {
      if (cols.length >= inputColumns.size) fail("列数过多");
      cols.push(field);
      field = "";
      state = "start";
    }
    function closeRow() {
      if (!cols.length && state === "start") return;
      closeField();
      if (!headers) {
        const seen = new Set();
        headers = cols.map(value=>{
          const key = value.trim();
          if (!inputColumns.has(key)) fail("含未知列名 "+JSON.stringify(key));
          if (seen.has(key)) fail("含重复列名 "+key);
          seen.add(key);
          return key;
        });
      } else {
        if (rows.length >= MAX_ROWS) fail("超过 "+MAX_ROWS+" 行上限");
        if (cols.length !== headers.length) fail("列数与表头不符");
        const row = {};
        headers.forEach((key,i)=>{
          const part = peakColumns.indexOf(key);
          if (part >= 0) (row.peaks ??= Array(5).fill(""))[part] = cols[i].trim();
          else row[key] = cols[i].trim();
        });
        rows.push(row);
      }
      cols = [];
    }
    for (let i = text.startsWith("\ufeff") ? 1 : 0; i < text.length; i++) {
      const ch = text[i];
      if (state === "quoted") {
        if (ch !== '"') field += ch;
        else if (text[i+1] === '"') { field += '"'; i++; }
        else state = "closed";
      } else if (ch === ",") closeField();
      else if (ch === "\n" || ch === "\r") {
        closeRow();
        if (ch === "\r" && text[i+1] === "\n") i++;
      } else if (ch === '"' && state === "start") state = "quoted";
      else if (state === "closed" || ch === '"') fail("含格式错误的引号");
      else { state = "plain"; field += ch; }
    }
    if (state === "quoted") fail("包含未闭合的引号");
    closeRow();
    if (!rows.length) throw new SyntaxError("CSV 需要表头和至少一行数据");
    return rows;
  }

  const columns = ["id","name","asin","source","status","cap","reference","cost","order",
    "volumeKg","billKg","sea","lowMargin","highMargin","netMargin","profit","peakCount",
    "peakSum","adRatio","missing","reasons","nextAction","headroom"];
  function csvCell(value) {
    if (value == null) return "";
    if (typeof value === "number") return String(value);
    let s = String(value);
    // Excel 即使看到带引号的 CSV 单元格也可能解释公式。防护只用于文本。
    if (/^[\s\p{Cf}\p{Cc}]*[=+@-]/u.test(s.normalize("NFKC"))) s = "'" + s;
    return /[",\n\r]/.test(s) ? '"' + s.replaceAll('"','""') + '"' : s;
  }
  function toCSV(report) {
    const lines = report.results.map(row => columns.map(key => {
      const v = row[key];
      return csvCell(Array.isArray(v) ? v.join(" | ") : v);
    }).join(","));
    return "\ufeff"+[columns.join(","),...lines].join("\r\n")+"\r\n";
  }
  // An edited sales unit cannot inherit the previous SKU's confirmation.
  function editRow(row, key, value) {
    const next = {...row, [key]:value};
    const token = v => String(v ?? "").normalize("NFKC").trim().toUpperCase();
    if (token(row[key]) === token(value)) return next;
    if (key === "asin") next.peaks = [];
    if (["asin", "pack", "units"].includes(key)) next.match = "unknown";
    return next;
  }
  return {reviewBatch, parseCSV, toCSV, exampleRows, fields, inputSchema, editRow};
});
