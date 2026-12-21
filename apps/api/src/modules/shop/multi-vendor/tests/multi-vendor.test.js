// ধাপ ৫২৬–৫৩০ QA: বহু বিক্রেতা মূল প্রবাহ। Fixture port দিয়ে পরীক্ষা;
// আসল অর্ডার/ফেরত/পেআউট ব্যবস্থা এখানে প্রমাণিত নয়।
import {test} from "node:test";
import assert from "node:assert/strict";
import {MultiVendorService} from "../service.js";

const admin={tenantId:"t1",accountId:"admin1",role:"marketplace_admin"};
const superAdmin={tenantId:"t1",accountId:"root1",role:"platform_admin"};
const internal={tenantId:"t1",accountId:"svc1",role:"internal_service"};
const buyer={tenantId:"t1",accountId:"buyer1",role:"buyer"};
const sellerA={tenantId:"t1",accountId:"seller-a",role:"seller"};
const sellerB={tenantId:"t1",accountId:"seller-b",role:"seller"};

function approveVendor(svc,actor,slug,commissionBps=1000){
 const app=svc.apply(actor,{storeName:`দোকান ${slug}`,slug,
  description:"বর্ণনা",categories:["general"]});
 const decided=svc.decide(admin,app.id,
  {decision:"approve",commissionBps,reasonCode:"verified_docs"});
 return decided.vendor;
}
function twoVendors(ports={}){
 const svc=new MultiVendorService(ports);
 const va=approveVendor(svc,sellerA,"alpha-shop",1000); // 10%
 const vb=approveVendor(svc,sellerB,"beta-shop",2000);  // 20%
 const la=svc.createListing(sellerA,{title:"শারীরিক পণ্য",kind:"physical",
  priceMinor:10000,currency:"BDT"});
 const lb=svc.createListing(sellerB,{title:"ডিজিটাল কোর্স",kind:"course",
  priceMinor:5000,currency:"BDT"});
 return{svc,va,vb,la,lb};
}
const paidOrder=(va,vb,la,lb,extra={})=>({tenantId:"t1",orderId:"ord1",
 buyerId:"buyer1",status:"paid",currency:"BDT",
 items:[{listingId:la.id,vendorId:va.id,quantity:2,unitPriceMinor:10000},
        {listingId:lb.id,vendorId:vb.id,quantity:1,unitPriceMinor:5000}],
 totalMinor:25000,paidMinor:25000,...extra});

test("আবেদন অনুমোদন ছাড়া পণ্য তোলা যায় না, অনুমোদনের পর যায়",()=>{
 const svc=new MultiVendorService();
 assert.throws(()=>svc.createListing(sellerA,
  {title:"পণ্য এক",kind:"digital",priceMinor:100,currency:"BDT"}),
  e=>e.code==="VENDOR_NOT_APPROVED");
 const app=svc.apply(sellerA,{storeName:"আলফা",slug:"alpha-shop"});
 assert.equal(app.status,"pending");
 assert.throws(()=>svc.createListing(sellerA,
  {title:"পণ্য এক",kind:"digital",priceMinor:100,currency:"BDT"}),
  e=>e.code==="VENDOR_NOT_APPROVED");
 svc.decide(admin,app.id,{decision:"approve",commissionBps:1000,
  reasonCode:"verified_docs"});
 const l=svc.createListing(sellerA,{title:"পণ্য এক",kind:"digital",
  priceMinor:100,currency:"BDT"});
 assert.equal(l.active,true);
});

test("প্রত্যাখ্যাত আবেদনকারী আবার আবেদন করতে পারেন",()=>{
 const svc=new MultiVendorService();
 const app=svc.apply(sellerA,{storeName:"আলফা",slug:"alpha-shop"});
 svc.decide(admin,app.id,{decision:"reject",reasonCode:"incomplete_info"});
 const again=svc.apply(sellerA,{storeName:"আলফা নতুন",slug:"alpha-shop"});
 assert.equal(again.status,"pending");
});

test("একই অ্যাকাউন্টের দ্বিতীয় অপেক্ষমাণ আবেদন বা দোকান হয় না",()=>{
 const {svc}=twoVendors();
 assert.throws(()=>svc.apply(sellerA,{storeName:"আরেক",slug:"another-shop"}),
  e=>e.code==="APPLICATION_EXISTS");
});

test("দুই বিক্রেতার অর্ডার ভাগে হিসাব মেলে, কিন্তু কিছু লেখা হয় না",()=>{
 const {svc,la,lb}=twoVendors();
 const split=svc.splitOrder(buyer,{items:[
  {listingId:la.id,quantity:2},{listingId:lb.id,quantity:1}]});
 assert.equal(split.totalMinor,25000);
 assert.equal(split.vendors.length,2);
 assert.equal(split.recorded,false);
 const a=split.vendors.find(v=>v.slug==="alpha-shop");
 assert.equal(a.subtotalMinor,20000);
 assert.equal(a.commissionPreviewMinor,2000);
 assert.equal(a.netPreviewMinor,18000);
 assert.equal(svc.listOwnOrders(sellerA).length,0);
 assert.deepEqual(svc.ownBalance(sellerA).balances,[]);
});

test("যাচাইকৃত পরিশোধিত অর্ডারেই কমিশন লেখা হয়, বিক্রেতা অনুযায়ী ভাগসহ",async()=>{
 const ctx=twoVendors();
 ctx.svc.orderPort={getOrder:async()=>paidOrder(ctx.va,ctx.vb,ctx.la,ctx.lb)};
 const out=await ctx.svc.recordSale(internal,{orderId:"ord1"});
 assert.equal(out.sales.length,2);
 const a=out.sales.find(s=>s.vendorId===ctx.va.id);
 assert.deepEqual([a.grossMinor,a.commissionMinor,a.netMinor],[20000,2000,18000]);
 const b=out.sales.find(s=>s.vendorId===ctx.vb.id);
 assert.deepEqual([b.grossMinor,b.commissionMinor,b.netMinor],[5000,1000,4000]);
 const bal=ctx.svc.ownBalance(sellerA).balances[0];
 assert.equal(bal.availableMinor,18000);
});

test("একই অর্ডার আবার লিখলে দ্বৈত কমিশন হয় না",async()=>{
 const ctx=twoVendors();
 ctx.svc.orderPort={getOrder:async()=>paidOrder(ctx.va,ctx.vb,ctx.la,ctx.lb)};
 await ctx.svc.recordSale(internal,{orderId:"ord1"});
 const again=await ctx.svc.recordSale(internal,{orderId:"ord1"});
 assert.equal(again.idempotent,true);
 assert.equal(ctx.svc.listOwnOrders(sellerA).length,1);
 assert.equal(ctx.svc.ownBalance(sellerA).balances[0].availableMinor,18000);
});

test("কমিশনের হার বদলালে পুরোনো বিক্রি বদলায় না, অর্ডারের snapshot হার জেতে",async()=>{
 const ctx=twoVendors();
 ctx.svc.orderPort={getOrder:async()=>paidOrder(ctx.va,ctx.vb,ctx.la,ctx.lb,
  {commissionBpsByVendor:{[ctx.va.id]:500}})};
 const out=await ctx.svc.recordSale(internal,{orderId:"ord1"});
 const a=out.sales.find(s=>s.vendorId===ctx.va.id);
 assert.equal(a.commissionBps,500);
 assert.equal(a.commissionMinor,1000);
 ctx.svc.setCommission(admin,ctx.va.id,
  {commissionBps:3000,reasonCode:"policy_change"});
 assert.equal(ctx.svc.listOwnOrders(sellerA)[0].commissionMinor,1000);
 assert.equal(ctx.svc.ownBalance(sellerA).balances[0].availableMinor,19000);
});

test("দাম বদলালে লেখা বিক্রির হিসাব বদলায় না",async()=>{
 const ctx=twoVendors();
 ctx.svc.orderPort={getOrder:async()=>paidOrder(ctx.va,ctx.vb,ctx.la,ctx.lb)};
 await ctx.svc.recordSale(internal,{orderId:"ord1"});
 ctx.svc.updateListing(sellerA,ctx.la.id,{priceMinor:1});
 assert.equal(ctx.svc.listOwnOrders(sellerA)[0].grossMinor,20000);
});

test("এক বিক্রেতার ফেরতে অন্য বিক্রেতার ব্যালেন্স বদলায় না, কমিশন আনুপাতিক ফেরে",async()=>{
 const ctx=twoVendors();
 ctx.svc.orderPort={getOrder:async()=>paidOrder(ctx.va,ctx.vb,ctx.la,ctx.lb)};
 await ctx.svc.recordSale(internal,{orderId:"ord1"});
 ctx.svc.refundPort={getRefund:async()=>({tenantId:"t1",refundId:"ref1",
  orderId:"ord1",vendorId:ctx.va.id,status:"verified",
  refundedMinor:10000,currency:"BDT"})};
 const r=await ctx.svc.recordRefund(internal,
  {refundId:"ref1",orderId:"ord1",vendorId:ctx.va.id});
 assert.equal(r.commissionReversedMinor,1000);
 assert.equal(r.netReversedMinor,9000);
 assert.equal(ctx.svc.ownBalance(sellerA).balances[0].availableMinor,9000);
 assert.equal(ctx.svc.ownBalance(sellerB).balances[0].availableMinor,4000);
 const again=await ctx.svc.recordRefund(internal,
  {refundId:"ref1",orderId:"ord1",vendorId:ctx.va.id});
 assert.equal(again.idempotent,true);
 assert.equal(ctx.svc.ownBalance(sellerA).balances[0].availableMinor,9000);
});

test("পূর্ণ ফেরতে পুরো কমিশন ফেরে",async()=>{
 const ctx=twoVendors();
 ctx.svc.orderPort={getOrder:async()=>paidOrder(ctx.va,ctx.vb,ctx.la,ctx.lb)};
 await ctx.svc.recordSale(internal,{orderId:"ord1"});
 ctx.svc.refundPort={getRefund:async()=>({tenantId:"t1",refundId:"ref-full",
  orderId:"ord1",vendorId:ctx.vb.id,status:"verified",
  refundedMinor:5000,currency:"BDT"})};
 const r=await ctx.svc.recordRefund(internal,
  {refundId:"ref-full",orderId:"ord1",vendorId:ctx.vb.id});
 assert.equal(r.commissionReversedMinor,1000);
 assert.equal(ctx.svc.ownBalance(sellerB).balances[0].availableMinor,0);
});

test("পেআউট port বাঁধা না থাকলে সৎ ব্লক, কোনো পেআউট শুরু হয় না",async()=>{
 const ctx=twoVendors();
 ctx.svc.orderPort={getOrder:async()=>paidOrder(ctx.va,ctx.vb,ctx.la,ctx.lb)};
 await ctx.svc.recordSale(internal,{orderId:"ord1"});
 await assert.rejects(ctx.svc.requestPayout(sellerA,
  {amountMinor:1000,currency:"BDT",idempotencyKey:"pay1"}),
  e=>e.code==="PAYOUT_UNAVAILABLE"&&e.status===503);
 assert.equal(ctx.svc.listOwnPayouts(sellerA).length,0);
 assert.equal(ctx.svc.ownBalance(sellerA).balances[0].availableMinor,18000);
 assert.equal(ctx.svc.ownBalance(sellerA).payoutConnected,false);
});

test("পেআউট সফল হলে ব্যালেন্স কমে, একই চাবিতে দ্বৈত পেআউট হয় না",async()=>{
 const ctx=twoVendors({payoutPort:{pay:async()=>({status:"paid",providerRef:"prov1"})}});
 ctx.svc.orderPort={getOrder:async()=>paidOrder(ctx.va,ctx.vb,ctx.la,ctx.lb)};
 await ctx.svc.recordSale(internal,{orderId:"ord1"});
 const p=await ctx.svc.requestPayout(sellerA,
  {amountMinor:8000,currency:"BDT",idempotencyKey:"pay1"});
 assert.equal(p.status,"paid");
 assert.equal(ctx.svc.ownBalance(sellerA).balances[0].availableMinor,10000);
 const again=await ctx.svc.requestPayout(sellerA,
  {amountMinor:8000,currency:"BDT",idempotencyKey:"pay1"});
 assert.equal(again.idempotent,true);
 assert.equal(ctx.svc.ownBalance(sellerA).balances[0].availableMinor,10000);
});

test("পেআউট ব্যর্থ হলে টাকা কাটে না, সংরক্ষণ ছেড়ে দেওয়া হয়",async()=>{
 const ctx=twoVendors({payoutPort:{pay:async()=>{throw new Error("down");}}});
 ctx.svc.orderPort={getOrder:async()=>paidOrder(ctx.va,ctx.vb,ctx.la,ctx.lb)};
 await ctx.svc.recordSale(internal,{orderId:"ord1"});
 await assert.rejects(ctx.svc.requestPayout(sellerA,
  {amountMinor:8000,currency:"BDT",idempotencyKey:"pay1"}),
  e=>e.code==="PAYOUT_FAILED");
 const bal=ctx.svc.ownBalance(sellerA).balances[0];
 assert.equal(bal.availableMinor,18000);
 assert.equal(bal.reservedMinor,0);
 assert.equal(ctx.svc.listOwnPayouts(sellerA)[0].status,"failed");
});

test("ব্যালেন্সের বেশি বা ন্যূনতমের কম পেআউট হয় না",async()=>{
 const ctx=twoVendors({payoutPort:{pay:async()=>({status:"paid"})}});
 ctx.svc.orderPort={getOrder:async()=>paidOrder(ctx.va,ctx.vb,ctx.la,ctx.lb)};
 await ctx.svc.recordSale(internal,{orderId:"ord1"});
 await assert.rejects(ctx.svc.requestPayout(sellerA,
  {amountMinor:18001,currency:"BDT",idempotencyKey:"pay-big"}),
  e=>e.code==="INSUFFICIENT_BALANCE");
 await assert.rejects(ctx.svc.requestPayout(sellerA,
  {amountMinor:50,currency:"BDT",idempotencyKey:"pay-small"}),
  e=>e.code==="INSUFFICIENT_BALANCE");
});

test("স্থগিত বিক্রেতার পণ্য কেনা যায় না, কিন্তু ব্যালেন্স ও অর্ডার অক্ষত থাকে",async()=>{
 const ctx=twoVendors({payoutPort:{pay:async()=>({status:"paid"})}});
 ctx.svc.orderPort={getOrder:async()=>paidOrder(ctx.va,ctx.vb,ctx.la,ctx.lb)};
 await ctx.svc.recordSale(internal,{orderId:"ord1"});
 ctx.svc.suspendVendor(admin,ctx.va.id,{reasonCode:"policy_review"});
 assert.throws(()=>ctx.svc.splitOrder(buyer,{items:[{listingId:ctx.la.id}]}),
  e=>e.code==="LISTING_UNAVAILABLE");
 assert.throws(()=>ctx.svc.publicStorefront(buyer,"alpha-shop"),
  e=>e.code==="NOT_FOUND");
 assert.throws(()=>ctx.svc.createListing(sellerA,
  {title:"নতুন পণ্য",kind:"digital",priceMinor:100,currency:"BDT"}),
  e=>e.code==="VENDOR_SUSPENDED");
 await assert.rejects(ctx.svc.requestPayout(sellerA,
  {amountMinor:1000,currency:"BDT",idempotencyKey:"pay-s"}),
  e=>e.code==="VENDOR_SUSPENDED");
 assert.equal(ctx.svc.listOwnOrders(sellerA).length,1);
 assert.equal(ctx.svc.ownBalance(sellerA).balances[0].availableMinor,18000);
 ctx.svc.reinstateVendor(superAdmin,ctx.va.id,{reasonCode:"review_done"});
 assert.equal(ctx.svc.publicStorefront(buyer,"alpha-shop").listings.length,1);
});

test("প্রকাশ্য দোকানে শুধু সক্রিয় পণ্য, অ্যাকাউন্ট বা কমিশন নয়",()=>{
 const {svc,sellerA:_,la}=twoVendors();
 svc.updateListing(sellerA,la.id,{active:false});
 const store=svc.publicStorefront(buyer,"alpha-shop");
 assert.equal(store.listings.length,0);
 assert.equal("accountId" in store,false);
 assert.equal("commissionBps" in store,false);
 assert.equal("balances" in store,false);
});

test("শারীরিকসহ সব ঘোষিত পণ্য-ধরন তোলা যায়, অজানা ধরন নয়",()=>{
 const svc=new MultiVendorService();
 approveVendor(svc,sellerA,"alpha-shop");
 for(const kind of["physical","digital","course","ebook","theme","service"])
  assert.equal(svc.createListing(sellerA,
   {title:`পণ্য ${kind}`,kind,priceMinor:100,currency:"BDT"}).kind,kind);
 assert.throws(()=>svc.createListing(sellerA,
  {title:"জমি বিক্রি",kind:"real_estate",priceMinor:100,currency:"BDT"}),
  e=>e.code==="VALIDATION");
});

test("audit ভুক্তিতে বাংলা ও ইংরেজি বার্তা থাকে",async()=>{
 const ctx=twoVendors();
 ctx.svc.orderPort={getOrder:async()=>paidOrder(ctx.va,ctx.vb,ctx.la,ctx.lb)};
 await ctx.svc.recordSale(internal,{orderId:"ord1"});
 const rows=ctx.svc.listAudit(admin);
 assert.ok(rows.length>=5);
 for(const r of rows){
  assert.ok(r.message.bn.length>0);
  assert.ok(r.message.en.length>0);
  assert.equal(r.tenantId,"t1");
 }
 assert.ok(rows.some(r=>r.action==="sale_recorded"));
});

test("audit ব্যর্থ হলে অবস্থা বদলায় না",()=>{
 const svc=new MultiVendorService({auditSink:()=>{throw new Error("down");}});
 assert.throws(()=>svc.apply(sellerA,{storeName:"আলফা",slug:"alpha-shop"}),
  e=>e.code==="AUDIT_UNAVAILABLE");
 assert.equal(svc.myApplication(sellerA).application,null);
});

test("পেআউটের audit ব্যর্থ হলে পেআউট শুরুই হয় না, ব্যালেন্স অক্ষত থাকে",async()=>{
 let failAudit=false;
 const ctx=twoVendors({payoutPort:{pay:async()=>({status:"paid",providerRef:"prov1"})},
  auditSink:()=>{if(failAudit)throw new Error("down");}});
 ctx.svc.orderPort={getOrder:async()=>paidOrder(ctx.va,ctx.vb,ctx.la,ctx.lb)};
 await ctx.svc.recordSale(internal,{orderId:"ord1"});
 failAudit=true;
 // payout_requested audit-ই আটকালে পেআউট শুরুই হয় না
 await assert.rejects(ctx.svc.requestPayout(sellerA,
  {amountMinor:1000,currency:"BDT",idempotencyKey:"pay-audit"}),
  e=>e.code==="AUDIT_UNAVAILABLE");
 assert.equal(ctx.svc.listOwnPayouts(sellerA).length,0);
 assert.equal(ctx.svc.ownBalance(sellerA).balances[0].availableMinor,18000);
});
