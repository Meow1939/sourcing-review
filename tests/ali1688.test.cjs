'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {create1688Client,findOffers} = require('../lib/ali1688.cjs');

const hit = {offerId:86100000001, subject:'合成支架', priceInfo:{price:'1.25'}};
const sku = {skuId:781, skuAttributes:[{attributeName:'颜色',value:'黑色'}, {attributeName:'厚度',value:'3mm'}],
  amountOnSale:80, price:'12.60', packQuantity:4};
const sale = {unitInfo:{unit:'包'}, minOrderQuantity:5,quoteType:1};
const detail = {offerId:hit.offerId, subject:'合成支架', productSaleInfo:sale, productSkuInfos:[sku]};
const envelope = data => ({result:{success:true,result:data}});
const ranges = [{startQuantity:20,price:'16'}, {startQuantity:5,price:'19',promotionPrice:'12'}];
const one = async product => (await findOffers({offerId:hit.offerId},async()=>product))[0];

test('1688 关键词搜索按商品去重，详情保留各 SKU 和完整的原始计价单位', async () => {
  const calls = [];
  const results = await findOffers({keyword:'支架',limit:2,asin:'DEMO'},async(name,args)=>{
    calls.push([name,args]);
    if (name === 'product.search.keywordQuery') return envelope({data:[hit,hit,{offerId:82},{offerId:83}]});
    if (args.offerId === 82) throw new Error('hidden raw error');
    return envelope({...detail,productSkuInfos:[sku,{skuId:782,price:'17',skuTitle:'折叠款'}]});
  });
  assert.deepEqual(calls,[
    ['product.search.keywordQuery',{country:'en',keyword:'支架',beginPage:1,pageSize:2}],
    ['product.search.queryProductDetail',{country:'en',offerId:hit.offerId}],
    ['product.search.queryProductDetail',{country:'en',offerId:82}]
  ]);
  assert.equal(results.length,3);
  assert.equal(results[0].sku,'颜色=黑色 / 厚度=3mm');
  assert.equal(results[0].offerId,String(hit.offerId));
  assert.equal(results[0].skuId,'781');
  assert.equal(results[0].unit,'包');
  assert.equal(results[0].pack,4);
  assert.equal(results[0].quote,12.60);
  assert.equal(results[0].minPrice,1.25);
  assert.equal(results[0].moq,5);
  assert.equal(results[0].url,'https://detail.1688.com/offer/86100000001.html');
  assert.equal(results[1].quote,17);
  assert.equal(results[1].pack,undefined);
  assert.ok(results[2].detailError);
  assert.equal(results[2].quote,undefined);
  assert.doesNotMatch(JSON.stringify(results), /hidden raw error/);
});

test('1688 区分 SKU 阶梯、商品共享阶梯与仅供参考的整页区间', async ()=>{
  const product = { ...detail, productSaleInfo:{unit:'套',priceRangeList:ranges,quoteType:2},
    productSkuInfos:[{skuId:5,price:null}]};
  const common = await one(product);
  assert.equal(common.quote,19);
  assert.equal(common.moq,5);
  assert.equal(common.tierMin,5);
  assert.deepEqual(common.tiers,[{tierMin:5,quote:19},{tierMin:20,quote:16}]);
  const unbound = await one({...product,productSaleInfo:{priceRangeList:ranges}});
  assert.equal(unbound.quote,undefined);
  assert.deepEqual(unbound.offerTiers,common.tiers);
  const variant = await one({...product,productSaleInfo:{quoteType:3,priceRangeList:ranges},
    productSkuInfos:[{skuId:6,minOrderQuantity:12,priceRangeList:[{startQuantity:10,price:20}]}]});
  assert.equal(variant.moq,12);
  assert.equal(variant.tierMin,10);
  assert.equal(variant.quote,20);
  assert.deepEqual(variant.tiers,[{tierMin:10,quote:20}]);
});

test('1688 拒绝未知币种、缺 SKU ID、售罄、促销价、代发价、错误详情和未绑定的页面起价',async()=>{
  for(const item of [{...sku,currency:'USD'},{price:9}, {...sku,amountOnSale:0},
    {skuId:2,consignPrice:7,promotionPrice:6},{...sku,price:'6-9'}]){
    assert.equal((await one({...detail,productSkuInfos:[item]})).quote,undefined);
  }
  assert.equal((await one(hit)).quote,undefined);
  await assert.rejects(one({...detail,offerId:99}));
  await assert.rejects(one({result:{success:false,errorMessage:'private message'}}),/未返回有效结果/);
  const [incomplete] = await findOffers({keyword:'支架'},async name=>
    name.endsWith('keywordQuery')?[hit]:{...detail,offerId:99});
  assert.equal(incomplete.quote,undefined);
  assert.equal(incomplete.minPrice,1.25);
  assert.ok(incomplete.detailError);
});

test('1688 查详情优先且最多取 20 个 SKU，限制输入及图搜地址',async()=>{
  let calls = 0;
  const many = Array.from({length:25},(_,i)=>({...sku,skuId:800+i}));
  const rows = await findOffers({keyword:'demo',offerId:String(hit.offerId)}, async name=>{
    assert.equal(name,'product.search.queryProductDetail');
    calls++;
    return {...detail,productSkuInfos:many};
  });
  assert.equal(calls,1);
  assert.equal(rows.length,20);
  assert.ok(rows[0].skusTruncated);
  const imageUrl = 'https://cbu01.alicdn.com/demo.jpg';
  const empty = await findOffers({imageUrl},async(name,args)=>{
    assert.equal(name,'product.search.imageQuery');
    assert.equal(args.imageAddress,imageUrl);
    return {data:[]};
  });
  assert.deepEqual(empty,[]);
  for (const query of [{offerId:'bad'}, {keyword:'a',limit:11}, {keyword:'a',limit:0}, {},
    {imageUrl:'https://fake-alicdn.com/a'}, {imageUrl:imageUrl+'?secret=abc'}, {imageUrl:'ftp://img.alicdn.com/demo'}]) {
    await assert.rejects(findOffers(query,async()=>{calls++;return []}));
  }
  assert.equal(calls,1);
});

test('1688 参数签名使用固定网关，凭证不进入链接、报告或透传错误',async()=>{
  const config = {appKey:'sampleKey',appSecret:'sampleSecret',accessToken:'sampleToken',memberId:'demo'};
  const client = create1688Client({...config,fetchImpl:async(url,options)=>{
    assert.equal(url,'https://gw.open.1688.com/openapi/param2/1/com.alibaba.fenxiao.crossborder/product.search.queryProductDetail/sampleKey');
    assert.equal(options.redirect,'error');
    assert.equal(options.method,'POST');
    assert.equal(options.body.get('_aop_signature'),'9C99C1123CB6B2578AD3C9A8D47895CD081FC32A');
    assert.equal(options.body.get('access_token'), 'sampleToken');
    assert.deepEqual(JSON.parse(options.body.get('offerDetailParam')),{country:'en',offerId:hit.offerId,outMemberId:'demo'});
    return Response.json(envelope(detail));
  }});
  const results = await findOffers({offerId:hit.offerId},client);
  assert.equal(results[0].quote,12.60);
  assert.doesNotMatch(JSON.stringify(results),/sampleToken|sampleSecret/);
  assert.throws(()=>create1688Client({}), /ALI1688_APP_KEY/);
  await assert.rejects(client('test.other',{}),/不支持/);
  const failed = create1688Client({...config,fetchImpl:async()=>{throw new Error(config.accessToken)}});
  await assert.rejects(findOffers({offerId:hit.offerId},failed),/1688 网关/);
});
