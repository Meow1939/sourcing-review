'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {read} = require('../browser/supplier.js');
const search = 'https://s.1688.com/selloffer/offer_search.htm?keywords=demo';
const detail = 'https://detail.1688.com/offer/981111111111.html';
const id = '981111111111';

// Tiny DOM doubles expose rendered text, public hrefs and visible row boundaries only.
function node(innerText, options={}) {
  return {
    innerText, tagName:'DIV', ...options,
    checkVisibility() { return !options.invisible; },
    getAttribute(key) {
      assert.equal(key,'href');
      return options.href;
    },
    closest(selector) {
      if (selector.includes('article')) return options.card;
      if (selector.includes('aside')) return options.recommended;
      return null;
    },
    querySelectorAll(selector) {
      if (selector==='a[href]') return this.links || [];
      if (selector==='span') return options.spans || [];
      if (selector.startsWith('h1,') || selector.startsWith('h2,')) return options.titles || [];
      if (selector.startsWith('tr,')) return options.rows || [];
      if (selector.includes('sku-filter-button.active')) return options.selected || [];
      if (selector==='.sku-filter-button') return options.buttons || [];
      return [];
    },
    get textContent() { throw Error('no hidden text'); },
    get value() { throw Error('no form data'); }
  };
}
const link = (href, label='', options={})=>node(label,{href,tagName:'A',...options});
function page(body, options={}) {
  const d = node('',options);
  d.body = node(body);
  Object.defineProperty(d,'cookie',{get(){throw Error('no cookie access');}});
  return d;
}
function table(rows, header='规格', options={}) {
  const title='铝合金挂钩';
  const body=[title,header,...rows.filter(r=>!r.invisible && !r.hidden).map(r=>r.innerText),'立即下单'].join('\n');
  return page(body,{titles:[node(title)],rows,...options});
}

test('UMD browser entry runs without Node, a network or a live document',()=>{
  const vm = require('node:vm');
  const fs = require('node:fs');
  const context = {URL};
  vm.runInNewContext(fs.readFileSync(require.resolve('../browser/supplier.js'),'utf8'),context);
  assert.equal(context.SupplierPage.read(page(''),{href:search}).kind,'search');
});

test('search gets distinct public offers and starting prices, strips query and never issues a quote',()=>{
  const card = node('不锈钢挂钩\n￥ 2 . 90 ~ ￥8.10\n2件起批',{titles:[node('不锈钢挂钩')]});
  card.links=[link(detail+'?from=demo#1','',{card}),link(detail,'挂钩',{card})];
  const result = read(page('登录', {links:[
    ...card.links,
    link('//detail.1688.com/offer/201.html','门窗支架\n新人价 ¥0.01'),
    link('https://detail.1688.com.evil.example/offer/202.html','伪链接 ¥1'),
    link('https://detail.1688.com/offer/203.html','屏蔽商品\n¥1',{invisible:true})
  ]}),search);
  assert.equal(result.kind,'search');
  assert.deepEqual(result.offers,[
    {offerId:id,url:detail,title:'不锈钢挂钩',minPrice:2.9},
    {offerId:'201',url:'https://detail.1688.com/offer/201.html',title:'门窗支架'}
  ]);
  assert.equal(read(page('未找到商品'),search).offers.length,0);
});

test('search does not share a price between unrelated items in one container',()=>{
  const card=node('两种不同商品\n￥9');
  card.links=[link(detail,'不同商品一',{card}),link('//detail.1688.com/offer/302.html','不同商品二',{card})];
  const result=read(page(card.innerText,{links:card.links}),search);
  assert.equal(result.offers.length,2);
  assert.ok(result.offers.every(o=>!('minPrice' in o) && !('quote' in o)));
});

test('detail keeps visible selected option, explicit pack, SKU ID and common minimum',()=>{
  const rows=[
    node('20mm 4个装 SKU ID: 20001 ¥12.50/包 库存 118'),
    node('25mm 8个装 ￥20/包 库存 17',{links:[link(detail+'?skuId=20002&trace=demo')]}),
    node('30mm ￥20/包 库存 17')
  ];
  const result=read(table(rows,'2包起批\n规格',{selected:[node('银色')]}),{href:detail+'?skuId=999'});
  assert.equal(result.kind,'detail');
  assert.deepEqual(result.offers[0],{
    offerId:id,url:detail,title:'铝合金挂钩',skuId:'20001',sku:'银色 / 20mm 4个装',
    quote:12.5,pack:4,unit:'包',moq:2,tierMin:2,currency:'CNY'
  });
  assert.equal(result.offers[1].skuId,'20002');
  assert.equal(result.offers[1].pack,8);
  assert.equal(result.offers[2].sku,'银色 / 30mm');
  assert.equal(result.offers[2].quote,20);
  assert.ok(!('skuId' in result.offers[2]) && !('pack' in result.offers[2]));
  assert.ok(result.offers.every(o=>!('match' in o) && !('verified' in o)));
});

test('prices and rows kept separate even with adjacent stock spans or a local MOQ',()=>{
  const result = read(table([
    node('A 5件起批 ￥9.899998',{spans:[node('￥9.8'),node('99998')]}),
    node('B 7.9元/件 库存90'),
    node('C ¥9.899998')
  ],'规格\n单价 库存'),detail);
  assert.deepEqual(result.offers.map(o=>[o.sku,o.quote,o.moq]),[['A',9.8,5],['B',7.9,undefined]]);
});

test('unambiguous increasing price break quantities preserve the first applicable price',()=>{
  const result=read(table([
    node('A 每包10个 5-19包 ¥10 ≥20包 ¥8.5'),
    node('B ¥23 3套起批 ¥21 ≥10套'),
    node('C 3件起批 ¥8 ≥2件 ¥7'),
    node('D 2件起批 ¥8 ≥20盒 ¥7')
  ]),detail);
  assert.equal(result.offers.length,2);
  assert.deepEqual(result.offers[0].tiers,[{tierMin:5,quote:10},{tierMin:20,quote:8.5}]);
  assert.equal(result.offers[0].pack,10);
  assert.deepEqual(result.offers.map(o=>[o.sku,o.quote,o.moq,o.tierMin,o.unit]),[
    ['A 每包10个',10,5,5,'包'],['B',23,3,3,'套']
  ]);
});

test('ambiguous prices, sold-out items, inconsistent IDs and recommendations never become quotes',()=>{
  const rows=[
    ...['A ¥2~6','B ¥2-¥6','C 2-6元','D ¥22 起','E 新人价 ¥3','F USD 2.99',
      'G ¥12 库存0','H 缺货 ¥5','I ¥0','J 运费 4元','K ¥5 ≥30件 ¥3',
      'L 1,234元','M ¥1,100','N ¥9/套','O SKU ID 121 SKU ID 122 ¥8','P ¥2/10件',
      'Q ¥11 红 ¥14','R 2-7元/件'].map(t=>node(t)),
    node('S ¥20',{recommended:true}),
    node('T ¥3',{links:[link('//detail.1688.com/offer/302.html')]}),
    node('U ¥9.0 库存22',{links:[link(detail+'?skuId=33'),link(detail+'?skuId=44')]}),
    node('V ¥20',{invisible:true})
  ];
  const result=read(table(rows,'2件起批\n规格'),detail);
  assert.ok(result.issue);
  assert.deepEqual(result.offers,[{offerId:id,url:detail,title:'铝合金挂钩',unit:'件',moq:2}]);
});

test('text-only fallback binds price between variant and stock, stops before recommendations',()=>{
  const result=read(page('批发价 ¥3-12\n型号\n长款\n¥11.9\n库存 20\n短款 ¥8 库存60\n猜你喜欢\n其他款 ¥1 库存500'),detail);
  assert.deepEqual(result.offers.map(o=>[o.sku,o.quote]),[['长款',11.9],['短款',8]]);
  const absent=read(page('¥3~¥8\n3件起批\n已售20件'),detail);
  assert.ok(absent.issue && !('quote' in absent.offers[0]));
});

test('a partial tier, ambiguous selection or inconsistent minimum never sets the quote',()=>{
  const results=[
    read(table([node('A ≥10件 ¥11'),node('B 2-9件 ¥8'),node('C 20件以上 ¥12')]),detail),
    read(table([node('D ¥2')],'规格',{buttons:[node('红'),node('蓝')]}),detail),
    read(table([node('E 2-10套 ¥11 ≥7套 ¥9')]),detail),
    read(table([node('F 2-10套 ¥11 ≥11套 ¥9')],'20套起订\n规格'),detail)
  ];
  for (const value of results) assert.ok(value.issue && value.offers.every(o=>!('quote' in o)));
});

test('login, risk controls and unrelated domains cannot leak candidates',()=>{
  const d=table([node('红色 ¥9.9')]);
  for (const href of ['https://login.1688.com/','https://detail.1688.com/verify.htm']) {
    assert.equal(read(d,href).kind,'blocked');
  }
  for (const warning of ['请完成安全验证','请向右滑动','登录后可见','访问过于频繁']) {
    const result=read(table([node('绿色 ￥55')],warning),detail);
    assert.ok(result.kind==='blocked' && !result.offers.length && result.issue);
  }
  for (const href of ['https://other.example/offer/981111111111.html','https://1688.com/','javascript:alert(1)','']) {
    assert.equal(read(d,href).kind,'unknown');
  }
});

test('hidden content and forms are never used, search stops at the cap',()=>{
  const bad=node('',{tagName:'SCRIPT'});
  Object.defineProperty(bad,'innerText',{get(){throw Error('hidden');}});
  const hidden=link(detail,'',{hidden:true});
  Object.defineProperty(hidden,'innerText',{get(){throw Error('hidden');}});
  const results=read(page('产品', {links:[hidden,bad,...Array.from({length:55},(_,i)=>
    link('//detail.1688.com/offer/'+(i+1)+'.html','挂钩A '+i))]}),search);
  assert.equal(results.offers.length,40);
  const rows=Array.from({length:130},(_,i)=>node('款式 '+i+' ￥10 库存50'));
  assert.equal(read(table(rows),detail).offers.length,120);
});
