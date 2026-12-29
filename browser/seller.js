(function (root, build) {
  'use strict';
  const api = build();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SellerPage = api;
})(globalThis, function () {
  'use strict';

  // No page state, form values, scripts, account metadata or network access.
  function visible(node) {
    if (!node || node.closest?.('[hidden], [aria-hidden="true"], script, style, template, noscript')) return false;
    if (typeof node.checkVisibility === 'function') {
      return node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, contentVisibilityAuto: true,
        opacityProperty: true, visibilityProperty: true });
    }
    const view = node.ownerDocument?.defaultView;
    for (let p = node; p; p = p.parentElement) {
      const s = view?.getComputedStyle?.(p) ?? p.style;
      if (p.hidden || s?.display === 'none' || s?.visibility === 'hidden' || s?.opacity === '0') return false;
    }
    return true;
  }
  const find = (node, selector) => Array.from(node.querySelectorAll(selector)).filter(visible);
  const rendered = node => visible(node) ? (node.innerText || '').trim() : '';
  const norm = s => s.normalize('NFKC').toLowerCase().replace(/[\s():：_]/g, '');
  const lines = s => s.split(/[\r\n\t]+/).map(t => t.trim()).filter(Boolean);
  const compact = obj => Object.fromEntries(Object.entries(obj).filter(([, v]) => v != null && v !== ''));
  const stop = (issue, kind = 'unknown') => ({ kind, products: [], issue });

  const headers = {
    asin: 'ASIN|子ASIN|子体ASIN|Child ASIN',
    info: '产品|商品|产品信息|商品信息|商品详情|Product|Product info|Product details|Product information',
    title: '产品名称|产品标题|商品标题|标题|产品名|商品名称|Listing标题|Product name|Product title|Title',
    category: '类目|类目路径|亚马逊类目|所属类目|Category|Category path',
    keyword: '核心关键词|核心词|Main keyword|Core keyword',
    monthlySearch: '月搜索量|Monthly searches|Monthly search volume',
    price: '售价|价格|售价($)|价格($)|售价(USD)|价格(USD)|Price|Price($)|Price(USD)|Selling price',
    rating: '评分|评分值|星级|评分星级|Rating|Star rating|Stars',
    ratings: '评分数|评分人数|Ratings|Rating count',
    reviews: '文字评论数|评论数|评论数量|Reviews|Review count|Customer reviews',
    sales: '子ASIN近30天销量|近30天子ASIN销量|子体近30天销量|近30天子体销量|子ASIN近30日销量|子ASIN销量(近30天)|Child ASIN sales (last 30 days)|Child sales (last 30 days)',
    otherSales: '月销|月销量|近30天销量|月销量估算|Monthly sales|Sales (last 30 days)',
    parentSales: '父体月销量|父ASIN月销量|Parent sales|Parent monthly sales',
    listed: '上架时间|上架日期|Date first available|Listing date|Listed on',
    sellerCountry: '卖家所属地|卖家所在地|卖家国家|卖家国籍|Seller country|Seller location|Seller nation',
    seller: '卖家|卖家名称|Seller|Seller name',
    fulfillment: '配送方式|配送类型|发货方式|Fulfillment|Fulfillment method|Fulfilled by',
    dimensions: '包装尺寸|打包尺寸|外包装尺寸|Package dimensions|Package size|Packaging dimensions',
    weight: '包装重量|包装毛重|打包重量|包装实重|Package weight|Shipping weight|Gross package weight',
    fbaEstimate: 'FBA费用|FBA配送费|FBA费|FBA fee|FBA fees',
    fbaSize: 'FBA尺寸|FBA尺寸等级|FBA size|FBA size tier',
    organicWords: '自然搜索词|自然搜索词数|自然流量词|自然流量词数|自然关键词数|自然词数|Organic keywords|Organic keyword count|Organic search terms|Organic search keywords',
    paidWords: '广告流量词|广告流量词数|广告关键词数|广告词|广告词数|Paid keywords|Advertising keywords|Paid keyword count|Ad keywords',
    spWords: 'SP广告词|SP广告词数|SP关键词数|SP keywords',
    trafficPeriod: '统计周期|流量周期|Traffic period|Reporting period',
    organicTraffic: '自然流量|自然搜索流量|自然流量占比|自然搜索流量占比|Organic traffic|Organic traffic share',
    paidTraffic: '广告流量|广告流量占比|Paid traffic|Paid traffic share|Ad traffic|Ad traffic share'
  };
  const aliases = new Map();
  for (const [key, names] of Object.entries(headers)) {
    for (const name of names.split('|')) aliases.set(norm(name), key);
  }
  function field(label) {
    const name = label.normalize('NFKC').trim();
    const direct = aliases.get(norm(name));
    if (direct) return { key: direct };
    const unit = name.match(/^(.+?)\s*\((cm|mm|in|kg|g|oz|lb|厘米|毫米|英寸|千克|克)\)$/i);
    const key = unit && aliases.get(norm(unit[1]));
    if (key === 'dimensions' || key === 'weight') return { key, unit: unit[2] };
  }
  function put(dict, entry, text) {
    if (!entry || !text || /^(-+|—|N\/A|暂无|未知)$/i.test(text.trim())) return;
    const { key, unit } = entry;
    const value = text.trim() + (unit && /\d$/.test(text.trim()) ? ' ' + unit : '');
    // Contradictory repeats never silently overwrite earlier evidence.
    if (!Object.hasOwn(dict, key)) dict[key] = value;
    else if (dict[key] !== value) dict[key] = null;
  }
  function labelled(text, dict = {}) {
    const parts = lines(text);
    for (let i = 0; i < parts.length; i++) {
      const s = parts[i];
      const whole = field(s);
      if (whole) {
        if (parts[i + 1] && !field(parts[i + 1])) put(dict, whole, parts[++i]);
        continue;
      }
      const pair = s.match(/^(.{1,60}?)\s*[:：]\s*(.+)$/) ||
        s.match(/^(.{1,60}?)\s+((?:US\$|\$)?[\d,.]+(?:\s*[%+]|\s*[(（][\d.]+%[)）])?|[A-Z0-9]{10}|FBA|FBM)$/i);
      if (pair) put(dict, field(pair[1]), pair[2]);
    }
    return dict;
  }
  function numeric(s, integer = false) {
    if (!s || !/^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(s)) return;
    const n = Number(s.replace(/,/g, ''));
    if (n <= Number.MAX_SAFE_INTEGER && (!integer || Number.isSafeInteger(n))) return n;
  }
  const count = s => numeric(s?.replace(/\s*(?:个|条|词|keywords?)$/i, ''), true);
  const usd = s => numeric(s?.replace(/^(?:USD|US\$|\$)\s*|\s*USD$/gi, '')) || undefined;
  function share(s) {
    const value = s?.match(/^(\d+(?:\.\d+)?)\s*[%％]$/);
    if (value && +value[1] <= 100) return +value[1] / 100;
  }
  function date(s) {
    const match = s?.match(/^(\d{4})[年./-](\d{1,2})[月./-](\d{1,2})日?$/);
    if (!match) return;
    const iso = [match[1], match[2].padStart(2, '0'), match[3].padStart(2, '0')].join('-');
    if (Number.isFinite(Date.parse(iso)) && new Date(iso).toISOString().startsWith(iso)) return iso;
  }
  function traffic(d) {
    const words = s => count(s?.replace(/\s*[(（][\d.]+%[)）]$/, ''));
    return compact({
      organicWords: words(d.organicWords), paidWords: words(d.paidWords), spWords: words(d.spWords),
      organicTraffic: share(d.organicTraffic), paidTraffic: share(d.paidTraffic)
    });
  }
  function packaging(d) {
    const out = { packageDimensionsRaw: d.dimensions, packageWeightRaw: d.weight };
    const weights = { kg: 1, 千克: 1, 公斤: 1, kilograms: 1, kilogram: 1, g: 0.001, 克: 0.001, grams: 0.001,
      oz: 0.028349523125, ounces: 0.028349523125, ounce: 0.028349523125, lb: 0.45359237,
      lbs: 0.45359237, pounds: 0.45359237, pound: 0.45359237 };
    const lengths = { cm: 1, 厘米: 1, mm: 0.1, 毫米: 0.1, in: 2.54, inches: 2.54, inch: 2.54, 英寸: 2.54, '"': 2.54 };
    const measure = s => s?.toLowerCase().trim().match(/^(\d+(?:\.\d+)?)\s*([a-z"一-龥]+)?$/);
    const w = measure(d.weight);
    if (w && Object.hasOwn(weights, w[2]) && numeric(w[1])) out.weight = +w[1] * weights[w[2]];
    const sides = d.dimensions?.split(/[xX×*]/).map(measure);
    if (sides?.length === 3 && sides.every(m => m && numeric(m[1])) &&
        Boolean(sides[0][2]) === Boolean(sides[1][2]) &&
        sides.every(m => Object.hasOwn(lengths, m[2] || sides[2][2]))) {
      [out.length, out.width, out.height] = sides.map(m => +m[1] * lengths[m[2] || sides[2][2]]);
    }
    return out;
  }

  function amazonLinks(node) {
    const keys = new Set();
    let foreign = false, title;
    for (const a of find(node, 'a[href]')) {
      let url;
      try { url = new URL(a.href); } catch { continue; }
      const path = url.pathname.match(/\/(?:dp|gp\/product)\/([a-z0-9]{10})(?:\/|$)/i);
      if (!path || !/^https?:$/.test(url.protocol)) continue;
      if (/^(?:www\.)?amazon\.com$/.test(url.hostname)) {
        keys.add(path[1].toUpperCase());
        const label = rendered(a);
        if (!title && label.length > 4 && !/asin|amazon|^[a-z0-9]{10}$/i.test(label)) title = label;
      } else if (/^(?:www\.)?amazon\./.test(url.hostname)) foreign = true;
    }
    return { keys, foreign, title };
  }
  function image(node) {
    for (const img of find(node, 'img')) {
      let u;
      try { u = new URL(img.currentSrc || img.src); } catch { continue; }
      if (u.protocol === 'https:' && !u.port && !u.username && !u.password &&
          /^(?:m\.media-amazon\.com|images(?:-[a-z]+)?\.ssl-images-amazon\.com|images\.amazon\.com)$/.test(u.hostname)) {
        return u.origin + u.pathname;
      }
    }
  }
  function asin(s) {
    const m = s?.match(/^(?:(?:子体?|Child\s*)?ASIN\s*[:：]?\s*)?([A-Z0-9]{10})$/i);
    return m?.[1].toUpperCase();
  }
  function product(node, d, us) {
    const links = amazonLinks(node);
    if (links.foreign || (!us && !links.keys.size) || d.asin === null || (d.asin && !asin(d.asin))) return;
    if (asin(d.asin)) links.keys.add(asin(d.asin));
    if (links.keys.size !== 1) return;
    const [key] = links.keys;
    const title = d.title || links.title;
    const price = usd(d.price);
    const rating = numeric(d.rating?.replace(/\s*(?:星|\/\s*5|out of 5(?: stars)?)$/i, ''));
    const salesFloor = d.sales?.endsWith('+') ? count(d.sales.slice(0, -1).trim()) : undefined;
    return compact({
      asin: key, name: title, title, url: 'https://www.amazon.com/dp/' + key,
      source: 'SellerSprite US · visible page', imageUrl: image(node),
      keyword: d.keyword, monthlySearch: count(d.monthlySearch), category: d.category, price,
      currency: price ? 'USD' : undefined, rating: rating && rating <= 5 ? rating : undefined,
      ratings: count(d.ratings), reviews: count(d.reviews), listed: date(d.listed),
      sales: count(d.sales), salesFloor, parentSales: count(d.parentSales), otherSales: count(d.otherSales),
      childSalesHint: count(d.childSalesHint),
      sellerCountry: d.sellerCountry, seller: d.seller, fulfillment: d.fulfillment?.toUpperCase(),
      fbaSize: d.fbaSize, fbaEstimate: usd(d.fbaEstimate), ...packaging(d), ...traffic(d), trafficPeriod: d.trafficPeriod
    });
  }

  // Public product research table stacks two different metrics in one column.
  // Keep the first rendered line only when it matches the primary metric.
  const stacked = new Map([
    ['产品信息数据解释', ['info']],
    ['价格q&a', ['price', /^(?:US\$|USD|\$)\s*[\d,.]+$/i]],
    ['评分数月新增', ['ratings', /^[\d,]+$/]],
    ['评分留评率', ['rating', /^[0-5](?:\.\d+)?(?:\s*星)?$/]],
    ['销量父增长率', ['parentSales', /^[\d,]+$/]],
    ['子体销量子体销售额', ['childSalesHint', /^[\d,]+$/]],
    ['fba毛利率', ['fbaEstimate', /^(?:US\$|USD|\$)\s*[\d,.]+$/i]],
    ['配送买家运费', ['fulfillment', /^(?:FBA|FBM|AMZ)$/i]]
  ]);
  function column(label, recent) {
    const pair = stacked.get(norm(label));
    if (pair) {
      const [key, primary] = pair;
      return { key: key === 'childSalesHint' && recent ? 'sales' : key, primary };
    }
    if (norm(label) === '子体销量') return { key: recent ? 'sales' : 'childSalesHint' };
    return field(label);
  }
  function tableRows(table, recent) {
    let fields = [], perKeyword = false;
    const output = [];
    for (const row of find(table, 'tr, [role="row"]')) {
      const cells = find(row, 'th, td, [role="columnheader"], [role="cell"], [role="gridcell"]');
      if (!cells.length) continue;
      if (cells.some(c => c.tagName === 'TH' || c.getAttribute('role') === 'columnheader')) {
        fields = cells.map(c => column(rendered(c), recent));
        perKeyword = cells.some(c => /^(?:关键词|搜索词|keyword|searchterm)$/i.test(norm(rendered(c))));
        continue;
      }
      if (fields.length !== cells.length || cells.some(c => c.colSpan > 1 || c.rowSpan > 1)) continue;
      const d = {};
      cells.forEach((cell, i) => {
        const value = rendered(cell);
        if (fields[i]?.key === 'info') {
          labelled(value, d);
          const first = lines(value)[0];
          if (first && !d.title && !asin(first) && !field(first) && !/[:：]/.test(first)) d.title = first;
        }
        else if (fields[i]?.primary) {
          const [first] = lines(value);
          if (first && fields[i].primary.test(first)) put(d, fields[i], first);
        }
        else if (fields[i]?.key === 'listed' && date(lines(value)[0])) put(d, fields[i], lines(value)[0]);
        else put(d, fields[i], value);
      });
      output.push({ row, d, perKeyword });
    }
    return output;
  }
  function market(text) {
    const us = /美国站|(?:站点|市场|Marketplace)\s*[:：]?\s*(?:美国|US\b|USA\b|United States\b)|\bAmazon\.com(?![.\w])/i;
    const foreign = /(?:英国|加拿大|德国|法国|西班牙|意大利|日本|印度|澳大?利亚|墨西哥|巴西|阿联酋|荷兰|波兰|瑞典|新加坡)站|(?:站点|市场|Marketplace)\s*[:：]?\s*(?:英国|加拿大|德国|法国|日本|UK\b|GB\b|CA\b|DE\b|FR\b|JP\b|AU\b|ES\b|IT\b|IN\b|MX\b|BR\b|Canada\b|United Kingdom\b)|\bAmazon\.(?:co\.uk|de|ca|fr|co\.jp|com\.au|es|it|in|com\.mx)\b/i;
    if (foreign.test(text)) return 'foreign';
    if (us.test(text)) return 'US';
  }
  function read(document, location, intent) {
    let url;
    try { url = new URL(location.href || location); } catch { return stop('无法识别页面地址'); }
    if (url.protocol !== 'https:' || !/^(?:(?:www|cn)\.)?sellersprite\.com$/.test(url.hostname)) return stop('请打开卖家精灵页面');
    const body = rendered(document.body);
    if (/\/(?:login|sign-in|captcha|verify)(?:\/|$)/i.test(url.pathname) ||
        /请先登[录陆]|登录后(?:再|可|查看|继续)|安全验证|滑动验证|拖动滑块|请完成验证|人机验证|verify you are human|security verification|(?:sign|log) in to (?:continue|view)/i.test(body) ||
        find(document, 'input[type="password"], .captcha, #captcha, .geetest_panel, .nc-container').length) {
      return stop('请在卖家精灵页面完成登录或安全验证后重试', 'blocked');
    }
    const selectors = find(document, '.marketplace, .marketplace-selector, .country-selector, .site-selector, [role="combobox"]');
    const active = find(document, '[aria-selected="true"], [aria-checked="true"], .active, .is-active, .selected, .is-selected').map(rendered);
    const recent = active.some(s => /^(?:最近|近)\s*30\s*天$|^last 30 days$/i.test(s)) &&
      !active.some(s => /^20\d\d[-年/]\d{1,2}月?$/.test(s));
    const selected = [...selectors.map(rendered), ...active].map(s => s.replace(/站$/, ''))
      .filter(s => /^(?:美国|US|USA|United States|英国|加拿大|德国|法国|日本|意大利|西班牙|印度|墨西哥|UK|GB|CA|DE|FR|JP|AU|ES|IT|IN|MX|BR|Canada|United Kingdom)$/i.test(s));
    // A complete marketplace switcher is navigation, never proof of the chosen country.
    // Still require independent US evidence and keep explicit foreign selections blocking.
    const content = body.replace(/美国站\s*日本站\s*英国站\s*德国站\s*法国站(?:\s*意大利站?\s*西班牙站?\s*加拿大站?\s*印度站?\s*墨西哥站?)?/g, '');
    const site = market([content, ...selected.map(s => 'Marketplace: ' + s)].join('\n'));
    if (site === 'foreign' || selected.some(s => !/^(美国|US|USA|United States)$/i.test(s)))
      return stop('页面含非美国站或多个站点，请切换到单一美国站');
    const us = site === 'US';
    const rows = find(document, 'table, [role="table"], [role="grid"], .el-table, .ant-table').flatMap(t => tableRows(t, recent));
    const cards = find(document, 'article, .product-card, .product-item, .asin-card, .asin-item, [role="listitem"]');
    const products = new Map();
    for (const { row, d, perKeyword } of rows.concat(cards.map(row => ({ row, d: labelled(rendered(row)) })))) {
      if (perKeyword) continue;
      const item = product(row, d, us);
      if (!item || !(item.name || item.price || item.imageUrl || item.category || item.sales != null || item.rating)) continue;
      if (!products.has(item.asin)) products.set(item.asin, item);
    }
    const lookup = /关键词反查|流量分析|流量来源|reverse asin|traffic analysis|traffic sources/i.test(body);
    if (intent !== 'traffic' && products.size && (!lookup || [...products.values()].some(p => p.price || p.category || p.sales != null))) {
      return { kind: 'products', products: Array.from(products.values()) };
    }
    const summary = labelled(body);
    const totals = rows.filter(({ d, perKeyword }) => !perKeyword && Object.keys(traffic(d)).length && asin(d.asin));
    const ids = new Set(totals.map(({ d }) => asin(d.asin)));
    for (const line of lines(body)) {
      const key = asin(line);
      if (key && (/\basin\b/i.test(line) || /^子体?asin/i.test(line) || /^B0/i.test(line))) ids.add(key);
      if (/^(?:(?:子体?|child\s*)?asins?\s*[:：]|B0[A-Z0-9]{8}\b)/i.test(line)) {
        for (const id of line.match(/\b[A-Z0-9]{10}\b/gi) || []) ids.add(id.toUpperCase());
      }
    }
    if (asin(summary.asin)) ids.add(asin(summary.asin));
    const metrics = totals.length === 1 ? traffic(totals[0].d) : traffic(summary);
    const aligned = Array.from(products.keys()).every(id => ids.has(id));
    if (us && aligned && ids.size === 1 && totals.length <= 1 && Object.keys(metrics).length && (lookup || !products.size)) {
      return { kind: 'traffic', products: [], asin: Array.from(ids)[0],
        traffic: compact({ ...metrics, trafficPeriod: totals[0]?.d.trafficPeriod || summary.trafficPeriod,
          trafficSource: 'SellerSprite US · visible page' }) };
    }
    if (intent !== 'traffic' && products.size && !Object.keys(metrics).length) return { kind: 'products', products: Array.from(products.values()) };
    return stop(!us ? '未确认美国站，请显示站点或美国站商品链接' :
      '未识别商品结果或唯一子 ASIN 的流量汇总，请检查表头及页面加载状态');
  }
  return { read };
});
