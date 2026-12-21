// ধাপ ৫৩০ Security: বিক্রেতা-বিচ্ছিন্নতা, ভাড়াটে সীমানা, ভুয়া বিক্রি,
// ভূমিকা বাড়ানো ও দ্বৈত পেআউটের আক্রমণ-পরীক্ষা।
import {test} from "node:test";
import assert from "node:assert/strict";
import {MultiVendorService} from "../service.js";

const admin={tenantId:"t1",accountId:"admin1",role:"marketplace_admin"};
const internal={tenantId:"t1",accountId:"svc1",role:"internal_service"};
const buyer={tenantId:"t1",accountId:"buyer1",role:"buyer"};
const sellerA={tenantId:"t1",accountId:"seller-a",role:"seller"};
const sellerB={tenantId:"t1",accountId:"seller-b",role:"seller"};
const otherTenantAdmin={tenantId:"t2",accountId:"admin2",role:"platform_admin"};
const otherTenantBuyer={tenantId:"t2",accountId:"buyer2",role:"buyer"};

function setup(ports={}){
 const svc=new MultiVendorService(ports);
 const mk=(actor,slug,bps)=>{
  const app=svc.apply(actor,{storeName:`দোকান ${slug}`,slug});
  return svc.decide(admin,app.id,{decision:"approve",commissionBps:bps,
   reasonCode:"verified_docs"}).vendor;
 };
 const va=mk(sellerA,"alpha-shop",1000),vb=mk(sellerB,"beta-shop",2000);
 const la=svc.createListing(sellerA,{title:"পণ্য আলফা",kind:"digital",
  priceMinor:10000,currency:"BDT"});
 const lb=svc.createListing(sellerB,{title:"পণ্য বিটা",kind:"digital",
  priceMinor:5000,currency:"BDT"});
 return{svc,va,vb,la,lb};
}
const order=(ctx,extra={})=>({tenantId:"t1",orderId:"ord1",buyerId:"buyer1",
 status:"paid",currency:"BDT",
 items:[{listingId:ctx.la.id,vendorId:ctx.va.id,quantity:1,unitPriceMinor:10000},
        {listingId:ctx.lb.id,vendorId:ctx.vb.id,quantity:1,unitPriceMinor:5000}],
 totalMinor:15000,paidMinor:15000,...extra});

test("অন্য বিক্রেতার পণ্য বদলানো বা বন্ধ করা যায় না, অস্তিত্বও ফাঁস হয় না",()=>{
 const {svc,la}=setup();
 assert.throws(()=>svc.updateListing(sellerB,la.id,{priceMinor:1}),
  e=>e.code==="NOT_FOUND");
 assert.throws(()=>svc.updateListing(sellerB,"no-such-id",{priceMinor:1}),
  e=>e.code==="NOT_FOUND");
 assert.equal(svc.listOwnListings(sellerA)[0].priceMinor,10000);
});

test("বিক্রেতা শুধু নিজের অর্ডার ও ব্যালেন্স দেখেন, ক্রেতার পরিচয় দেখেন না",async()=>{
 const ctx=setup();
 ctx.svc.orderPort={getOrder:async()=>order(ctx)};
 await ctx.svc.recordSale(internal,{orderId:"ord1"});
 const mine=ctx.svc.listOwnOrders(sellerA);
 assert.equal(mine.length,1);
 assert.equal(mine[0].vendorId,ctx.va.id);
 assert.equal("buyerId" in mine[0],false);
 assert.equal(ctx.svc.ownBalance(sellerA).balances[0].availableMinor,9000);
 assert.equal(ctx.svc.ownBalance(sellerB).balances[0].availableMinor,4000);
 assert.throws(()=>ctx.svc.adminVendorBalance(sellerA,ctx.vb.id),
  e=>e.code==="FORBIDDEN");
});

test("ক্রেতা বা বিক্রেতা আবেদনের সিদ্ধান্ত, স্থগিতকরণ বা হার বদল করতে পারেন না",()=>{
 const svc=new MultiVendorService();
 const app=svc.apply(sellerA,{storeName:"আলফা",slug:"alpha-shop"});
 for(const actor of[buyer,sellerB,internal])
  assert.throws(()=>svc.decide(actor,app.id,
   {decision:"approve",commissionBps:0,reasonCode:"self_approve"}),
   e=>e.code==="FORBIDDEN");
 const {svc:svc2,va}=setup();
 assert.throws(()=>svc2.suspendVendor(sellerB,va.id,{reasonCode:"rival"}),
  e=>e.code==="FORBIDDEN");
 assert.throws(()=>svc2.setCommission(sellerA,va.id,
  {commissionBps:0,reasonCode:"free_please"}),e=>e.code==="FORBIDDEN");
});

test("পরিচালক নিজের আবেদনের সিদ্ধান্ত নিজে দিতে পারেন না",()=>{
 const svc=new MultiVendorService();
 const asBuyer={tenantId:"t1",accountId:"admin1",role:"buyer"};
 const app=svc.apply(asBuyer,{storeName:"নিজের দোকান",slug:"own-shop"});
 assert.throws(()=>svc.decide(admin,app.id,
  {decision:"approve",commissionBps:0,reasonCode:"mine"}),
  e=>e.code==="FORBIDDEN");
});

test("ইনপুটে tenant, ভূমিকা, বিক্রেতা বা কমিশন ঢোকালে প্রত্যাখ্যাত",()=>{
 const {svc}=setup();
 assert.throws(()=>svc.apply(buyer,{storeName:"নতুন",slug:"new-shop",
  tenantId:"t2"}),e=>e.code==="EXTRA_FIELD");
 assert.throws(()=>svc.createListing(sellerA,{title:"পণ্য",kind:"digital",
  priceMinor:100,currency:"BDT",vendorId:"someone-else"}),
  e=>e.code==="EXTRA_FIELD");
 assert.throws(()=>svc.splitOrder(buyer,{items:[],role:"platform_admin"}),
  e=>e.code==="EXTRA_FIELD");
});

test("অর্ডার port বাঁধা না থাকলে বিক্রি বা কমিশন লেখা হয় না",async()=>{
 const {svc}=setup();
 await assert.rejects(svc.recordSale(internal,{orderId:"ord1"}),
  e=>e.code==="ORDER_UNAVAILABLE"&&e.status===503);
 assert.deepEqual(svc.ownBalance(sellerA).balances,[]);
});

test("অপরিশোধিত বা হিসাব-না-মেলা অর্ডারে কমিশন লেখা হয় না",async()=>{
 const ctx=setup();
 ctx.svc.orderPort={getOrder:async()=>order(ctx,{status:"pending"})};
 await assert.rejects(ctx.svc.recordSale(internal,{orderId:"ord1"}),
  e=>e.code==="ORDER_NOT_VERIFIED");
 ctx.svc.orderPort={getOrder:async()=>order(ctx,{totalMinor:1,paidMinor:1})};
 await assert.rejects(ctx.svc.recordSale(internal,{orderId:"ord1"}),
  e=>e.code==="ORDER_MISMATCH");
 ctx.svc.orderPort={getOrder:async()=>order(ctx,{paidMinor:14000})};
 await assert.rejects(ctx.svc.recordSale(internal,{orderId:"ord1"}),
  e=>e.code==="ORDER_MISMATCH");
 assert.deepEqual(ctx.svc.ownBalance(sellerA).balances,[]);
 assert.equal(ctx.svc.listOwnOrders(sellerB).length,0);
});

test("অন্য বিক্রেতার পণ্য নিজের নামে অর্ডারে বসালে পুরো বিক্রি আটকায়",async()=>{
 const ctx=setup();
 const forged=order(ctx);
 forged.items[0].vendorId=ctx.vb.id; // alpha listing claimed by beta
 ctx.svc.orderPort={getOrder:async()=>forged};
 await assert.rejects(ctx.svc.recordSale(internal,{orderId:"ord1"}),
  e=>e.code==="ORDER_MISMATCH");
 assert.equal(ctx.svc.listOwnOrders(sellerA).length,0);
 assert.equal(ctx.svc.listOwnOrders(sellerB).length,0);
});

test("শুধু internal সেবাই বিক্রি বা ফেরত লিখতে পারে",async()=>{
 const ctx=setup();
 ctx.svc.orderPort={getOrder:async()=>order(ctx)};
 for(const actor of[buyer,sellerA,admin])
  await assert.rejects(ctx.svc.recordSale(actor,{orderId:"ord1"}),
   e=>e.code==="FORBIDDEN");
 await assert.rejects(ctx.svc.recordRefund(sellerA,
  {refundId:"r1",orderId:"ord1",vendorId:ctx.va.id}),
  e=>e.code==="FORBIDDEN");
});

test("নিজের দোকান থেকে কেনা ভাগেও আটকায়, যাচাইকৃত অর্ডারেও আটকায়",async()=>{
 const ctx=setup();
 assert.throws(()=>ctx.svc.splitOrder(sellerA,{items:[{listingId:ctx.la.id}]}),
  e=>e.code==="SELF_PURCHASE");
 ctx.svc.orderPort={getOrder:async()=>order(ctx,{buyerId:"seller-a"})};
 await assert.rejects(ctx.svc.recordSale(internal,{orderId:"ord1"}),
  e=>e.code==="SELF_PURCHASE");
 assert.equal(ctx.svc.listOwnOrders(sellerB).length,0);
});

test("সংরক্ষিত ও নেওয়া দোকান-নাম ব্যবহার করা যায় না",()=>{
 const {svc}=setup();
 assert.throws(()=>svc.apply(buyer,{storeName:"ভুয়া অফিসিয়াল",slug:"official"}),
  e=>e.code==="SLUG_RESERVED");
 assert.throws(()=>svc.apply(buyer,{storeName:"নকল আলফা",slug:"alpha-shop"}),
  e=>e.code==="SLUG_TAKEN");
});

test("অন্য ভাড়াটের দোকান, আবেদন, বিক্রেতা ও audit দেখা যায় না",async()=>{
 const ctx=setup();
 ctx.svc.orderPort={getOrder:async()=>order(ctx)};
 await ctx.svc.recordSale(internal,{orderId:"ord1"});
 assert.throws(()=>ctx.svc.publicStorefront(otherTenantBuyer,"alpha-shop"),
  e=>e.code==="NOT_FOUND");
 assert.deepEqual(ctx.svc.listApplications(otherTenantAdmin),[]);
 assert.deepEqual(ctx.svc.listVendors(otherTenantAdmin),[]);
 assert.deepEqual(ctx.svc.listAudit(otherTenantAdmin),[]);
 assert.throws(()=>ctx.svc.adminVendorBalance(otherTenantAdmin,ctx.va.id),
  e=>e.code==="NOT_FOUND");
 assert.throws(()=>ctx.svc.suspendVendor(otherTenantAdmin,ctx.va.id,
  {reasonCode:"cross_tenant"}),e=>e.code==="NOT_FOUND");
 // নিজের ভাড়াটের audit-এ অন্য ভাড়াটের ভুক্তি নেই
 const rows=ctx.svc.listAudit(admin);
 assert.ok(rows.every(r=>r.tenantId==="t1"));
});

test("ফেরত port না থাকলে বা যাচাই না হলে ব্যালেন্স বদলায় না",async()=>{
 const ctx=setup();
 ctx.svc.orderPort={getOrder:async()=>order(ctx)};
 await ctx.svc.recordSale(internal,{orderId:"ord1"});
 await assert.rejects(ctx.svc.recordRefund(internal,
  {refundId:"r1",orderId:"ord1",vendorId:ctx.va.id}),
  e=>e.code==="REFUND_UNAVAILABLE");
 ctx.svc.refundPort={getRefund:async()=>({tenantId:"t1",refundId:"r1",
  orderId:"ord1",vendorId:ctx.va.id,status:"pending",
  refundedMinor:10000,currency:"BDT"})};
 await assert.rejects(ctx.svc.recordRefund(internal,
  {refundId:"r1",orderId:"ord1",vendorId:ctx.va.id}),
  e=>e.code==="REFUND_NOT_VERIFIED");
 assert.equal(ctx.svc.ownBalance(sellerA).balances[0].availableMinor,9000);
});

test("ফেরত বিক্রির অঙ্ক ছাড়াতে পারে না",async()=>{
 const ctx=setup();
 ctx.svc.orderPort={getOrder:async()=>order(ctx)};
 await ctx.svc.recordSale(internal,{orderId:"ord1"});
 ctx.svc.refundPort={getRefund:async()=>({tenantId:"t1",refundId:"r1",
  orderId:"ord1",vendorId:ctx.va.id,status:"verified",
  refundedMinor:10001,currency:"BDT"})};
 await assert.rejects(ctx.svc.recordRefund(internal,
  {refundId:"r1",orderId:"ord1",vendorId:ctx.va.id}),
  e=>e.code==="VALIDATION");
 assert.equal(ctx.svc.ownBalance(sellerA).balances[0].availableMinor,9000);
});

test("একসঙ্গে দুই পেআউট একই টাকা দুইবার খরচ করতে পারে না",async()=>{
 let release;
 const gate=new Promise(r=>{release=r;});
 const ctx=setup({payoutPort:{pay:async()=>{await gate;
  return{status:"paid",providerRef:"prov1"};}}});
 ctx.svc.orderPort={getOrder:async()=>order(ctx)};
 await ctx.svc.recordSale(internal,{orderId:"ord1"}); // A available 9000
 const first=ctx.svc.requestPayout(sellerA,
  {amountMinor:9000,currency:"BDT",idempotencyKey:"pay-a"});
 await assert.rejects(ctx.svc.requestPayout(sellerA,
  {amountMinor:9000,currency:"BDT",idempotencyKey:"pay-b"}),
  e=>e.code==="INSUFFICIENT_BALANCE");
 release();
 assert.equal((await first).status,"paid");
 assert.equal(ctx.svc.ownBalance(sellerA).balances[0].availableMinor,0);
});

test("কমিশনের হার সীমার বাইরে বসানো যায় না",()=>{
 const svc=new MultiVendorService();
 const app=svc.apply(sellerA,{storeName:"আলফা",slug:"alpha-shop"});
 assert.throws(()=>svc.decide(admin,app.id,
  {decision:"approve",commissionBps:9000,reasonCode:"greedy"}),
  e=>e.code==="VALIDATION");
 assert.equal(svc.myApplication(sellerA).application.status,"pending");
});

test("লগইন ছাড়া বা অজানা ভূমিকায় কিছুই করা যায় না",()=>{
 const {svc}=setup();
 assert.throws(()=>svc.publicStorefront(null,"alpha-shop"),
  e=>e.code==="UNAUTHENTICATED");
 assert.throws(()=>svc.listVendors({tenantId:"t1",accountId:"x",role:"king"}),
  e=>e.code==="FORBIDDEN");
});

test("বিক্রেতার অ্যাকাউন্ট হলেও বিক্রেতা-ভূমিকা ছাড়া বিক্রেতার কাজ চলে না",()=>{
 const {svc}=setup();
 const asBuyer={tenantId:"t1",accountId:"seller-a",role:"buyer"};
 assert.throws(()=>svc.listOwnOrders(asBuyer),e=>e.code==="FORBIDDEN");
 assert.throws(()=>svc.ownBalance(asBuyer),e=>e.code==="FORBIDDEN");
});
