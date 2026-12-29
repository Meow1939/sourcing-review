(function (root) {
  'use strict';

  const encoder = new TextEncoder();
  const bytes = value => encoder.encode(JSON.stringify(value)).byteLength;
  const maps = ['offers', 'evidence'];
  const record = value => value && typeof value === 'object' && !Array.isArray(value);

  // Each file is a standalone compact JSON snapshot. Account for each UTF-8 value
  // once, including JSON escaping and separators, without repeatedly encoding images.
  function splitSnapshot(snapshot, maxBytes = 8 * 1024 * 1024) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new RangeError('maxBytes 必须为正整数');
    if (snapshot?.mode !== 'snapshot' || !Array.isArray(snapshot.products) || !snapshot.products.length) {
      throw new TypeError('需要含商品的离线快照');
    }
    const ids = new Set();
    for (const p of snapshot.products) {
      if (typeof p?.asin !== 'string' || !/^[A-Z0-9]{10}$/.test(p.asin)) throw new TypeError('快照含无效 ASIN');
      if (ids.has(p.asin)) throw new TypeError('快照含重复 ASIN ' + p.asin);
      ids.add(p.asin);
    }
    const base = { ...snapshot, products: [] };
    for (const key of maps) {
      if (snapshot[key] === undefined) continue;
      if (!record(snapshot[key]) || Object.keys(snapshot[key]).some(asin => !ids.has(asin))) {
        throw new TypeError(key + ' 应按当前快照中的 ASIN 关联');
      }
      base[key] = {};
    }
    const issueSizes = new Map();
    const issues = snapshot.capture?.issues;
    let globalCount = 0;
    if (issues !== undefined) {
      if (!Array.isArray(issues)) throw new TypeError('capture.issues 须为数组');
      const shared = [];
      for (const issue of issues) {
        if (!record(issue) || (issue.asin && !ids.has(issue.asin))) throw new TypeError('采集异常与商品 ASIN 不匹配');
        if (!issue.asin) shared.push(issue);
        else issueSizes.set(issue.asin, (issueSizes.get(issue.asin) || 0) + bytes(issue) + 1);
      }
      globalCount = shared.length;
      base.capture = { ...snapshot.capture, issues: shared };
    }

    const fixed = bytes(base);
    const output = [];
    let group, used, populated;
    function reset() {
      group = new Set();
      used = fixed;
      populated = new Set();
    }
    function finish() {
      const part = { ...snapshot, products: snapshot.products.filter(p => group.has(p.asin)) };
      for (const key of maps) {
        if (base[key]) part[key] = Object.fromEntries(Object.entries(snapshot[key]).filter(([id]) => group.has(id)));
      }
      if (issues) {
        part.capture = { ...snapshot.capture, issues: issues.filter(i => !i.asin || group.has(i.asin)) };
      }
      output.push(part);
    }
    reset();
    for (const p of snapshot.products) {
      const id = p.asin;
      // An entry in an existing object contributes its key/value without the outer {}.
      const keys = maps.filter(key => base[key] && Object.hasOwn(snapshot[key], id));
      const entries = keys.reduce((sum, key) => sum + bytes({ [id]: snapshot[key][id] }) - 2, 0);
      const issueBytes = issueSizes.get(id) || 0;
      const single = bytes(p) + entries + issueBytes - (issueBytes && !globalCount ? 1 : 0);
      if (fixed + single > maxBytes) {
        throw new RangeError('单款 ASIN ' + id + ' 的完整快照为 ' + (fixed + single) +
          ' 字节，超过 ' + maxBytes + ' 字节上限，无法拆分');
      }
      if (issueBytes && !globalCount) keys.push('issues');
      const commas = group.size ? 1 + keys.filter(k => populated.has(k)).length : 0;
      if (used + single + commas > maxBytes) {
        finish();
        reset();
      }
      used += single + (group.size ? commas : 0);
      group.add(id);
      for (const key of keys) populated.add(key);
    }
    finish();
    return output;
  }

  root.SourcingTransfer = { splitSnapshot };
  if (typeof module === 'object' && module.exports) module.exports = root.SourcingTransfer;
})(globalThis);
