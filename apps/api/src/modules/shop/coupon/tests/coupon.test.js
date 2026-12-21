// ধাপ ৪৭২/৪৭৪: মূল প্রবাহ ও প্রান্তিক অবস্থা।
import {test} from "node:test";
import assert from "node:assert/strict";
import {CouponService} from "../service.js";
const seller={tenantId:"t1",accountId:"seller1",role:"seller"};
const seller2={tenantId:"t1",accountId:"seller2",role:"seller"};
const admin={tenantId:"t1",accountId:"admin1",role:"platform_admin"};
const buyer={tenantId:"t1",accountId:"buyer1",role:"buyer"};
const buyer2={tenantId:"t1",accountId:"buyer2",role:"buyer"};
let now=1_000_000;
const catalog={p1:{tenantId:"t1",productId:"p1",sellerId:"seller1",categoryId:"course",priceMinor:100000,currency:"BDT",active:true},
 p2:{tenantId:"t1",productId:"p2",sellerId:"seller2",categoryId:"ebook",priceMinor:50000,currency:"BDT",active:true}};
function mk(extra={}){return new CouponService({now:()=>now,
 catalogPort:{getProduct:async({productId})=>catalog[productId]??null},
 orderPort:{getOrder:async()=>extra.order??null},...extra.ports});}
const base={code:"EID10",kind:"percent",percent:10,currency:"BDT",
 maxRedemptions:5,perBuyerLimit:1,expiresAt:now+10_000_000};
const paidOrder=(o={})=>({tenantId:"t1",orderId:"ord1",buyerId:"buyer1",status:"paid",
 currency:"BDT",couponCode:"EID10",items:[{productId:"p1",sellerId:"seller1",categoryId:"course",quantity:1,unitPriceMinor:100000}],
 subtotalMinor:100000,discountMinor:10000,totalMinor:90000,paidMinor:90000,...o});
const code=async fn=>{try{await fn();}catch(e){return e.code;}return null;};

test("বিক্রেতা কুপন তৈরি ও সার্ভার-হিসাবে quote; quote ব্যবহার খরচ করে না",async()=>{
 const s=mk();const c=s.createCoupon(seller,base);
 assert.equal(c.status,"active");assert.equal(c.bearer,"seller");
 const q=await s.quote(buyer,{code:"eid10",items:[{productId:"p1",quantity:2}]});
 assert.equal(q.subtotalMinor,200000);assert.equal(q.discountMinor,20000);
 assert.equal(q.totalMinor,180000);assert.equal(s.listCoupons(seller)[0].redeemedCount,0);
});
test("ক্রেতার পাঠানো ছাড়ের অঙ্ক বাতিল",async()=>{
 const s=mk();s.createCoupon(seller,base);
 assert.equal(await code(()=>s.quote(buyer,{code:"EID10",discountMinor:99999,items:[{productId:"p1"}]})),"CLIENT_AMOUNT_FORBIDDEN");
});
test("অন্য বিক্রেতার পণ্যে বিক্রেতার কুপন চলে না; নির্দিষ্ট পণ্য/ন্যূনতম অঙ্ক",async()=>{
 const s=mk();s.createCoupon(seller,{...base,minSubtotalMinor:150000});
 assert.equal(await code(()=>s.quote(buyer,{code:"EID10",items:[{productId:"p2"}]})),"COUPON_WRONG_PRODUCT");
 assert.equal(await code(()=>s.quote(buyer,{code:"EID10",items:[{productId:"p1"}]})),"COUPON_MIN_NOT_MET");
});
test("মেয়াদোত্তীর্ণ, শুরু-না-হওয়া ও বন্ধ কুপন চলে না",async()=>{
 const s=mk();const c=s.createCoupon(seller,base);
 s.createCoupon(seller,{...base,code:"LATER",startsAt:now+5000});
 assert.equal(await code(()=>s.quote(buyer,{code:"LATER",items:[{productId:"p1"}]})),"COUPON_NOT_STARTED");
 s.deactivateCoupon(seller,c.id);
 assert.equal(await code(()=>s.quote(buyer,{code:"EID10",items:[{productId:"p1"}]})),"COUPON_INACTIVE");
 const s2=mk();s2.createCoupon(seller,{...base,expiresAt:now+1000});
 now+=2000;
 assert.equal(await code(()=>s2.quote(buyer,{code:"EID10",items:[{productId:"p1"}]})),"COUPON_EXPIRED");
 now-=2000;
});
test("fixed কুপনে ছাড় মূল্যের বেশি হয় না, ঋণাত্মক মূল্য নয়; শূন্য মোটে পরিশোধ লাগে না",async()=>{
 const s=mk();s.createCoupon(admin,{code:"FULL",kind:"fixed",amountMinor:999999,
  currency:"BDT",maxRedemptions:2,expiresAt:now+99999});
 const q=await s.quote(buyer,{code:"FULL",items:[{productId:"p1"}]});
 assert.equal(q.discountMinor,100000);assert.equal(q.totalMinor,0);
 assert.equal(q.paymentRequired,false);
});
test("percent-এ maxDiscount সীমা কাজ করে",async()=>{
 const s=mk();s.createCoupon(seller,{...base,percent:50,maxDiscountMinor:30000});
 const q=await s.quote(buyer,{code:"EID10",items:[{productId:"p1",quantity:2}]});
 assert.equal(q.discountMinor,30000);
});
test("redemption শুধু পরিশোধিত অর্ডারে; অপরিশোধিত অর্ডারে কিছু লেখা হয় না",async()=>{
 const s=mk({order:paidOrder({status:"pending_payment",paidMinor:0})});
 s.createCoupon(seller,base);
 assert.equal(await code(()=>s.redeem(buyer,{orderId:"ord1",code:"EID10"})),"ORDER_NOT_PAID");
 assert.equal(s.listCoupons(seller)[0].redeemedCount,0);
});
test("পরিশোধিত অর্ডারে redemption, ledger যোগফল=ছাড়, পুনরায় একই ফল (idempotent)",async()=>{
 let posted=null;
 const s=mk({order:paidOrder(),ports:{ledgerPort:{post:async({entries})=>{posted=entries;return{entryIds:["le1"]};}}}});
 s.createCoupon(seller,base);
 const r=await s.redeem(buyer,{orderId:"ord1",code:"EID10"});
 assert.equal(r.discountMinor,10000);assert.equal(r.ledgerState,"posted");
 assert.equal(posted.reduce((n,e)=>n+e.debitMinor,0),10000);
 assert.equal(posted.reduce((n,e)=>n+e.creditMinor,0),10000);
 const again=await s.redeem(buyer,{orderId:"ord1",code:"EID10"});
 assert.equal(again.id,r.id);assert.equal(s.listCoupons(seller)[0].redeemedCount,1);
});
test("ledger পোর্ট না থাকলে not_posted, ভুয়া posted নয়",async()=>{
 const s=mk({order:paidOrder()});s.createCoupon(seller,base);
 const r=await s.redeem(buyer,{orderId:"ord1",code:"EID10"});
 assert.equal(r.ledgerState,"not_posted");assert.ok(r.ledgerLines.length>=2);
});
test("অর্ডারের ছাড়/মোট বদলানো থাকলে ORDER_MISMATCH, redemption নয়",async()=>{
 const s=mk({order:paidOrder({discountMinor:90000,totalMinor:10000,paidMinor:10000})});
 s.createCoupon(seller,base);
 assert.equal(await code(()=>s.redeem(buyer,{orderId:"ord1",code:"EID10"})),"ORDER_MISMATCH");
 assert.equal(s.listCoupons(seller)[0].redeemedCount,0);
});
test("শেষ ব্যবহারের প্রতিযোগিতা: দুই ক্রেতার একসঙ্গে চেষ্টায় একজনই জেতে",async()=>{
 const orders={ord1:paidOrder(),ord2:paidOrder({orderId:"ord2",buyerId:"buyer2"})};
 const s=mk({ports:{orderPort:{getOrder:async({orderId})=>orders[orderId]}}});
 s.createCoupon(seller,{...base,maxRedemptions:1});
 const res=await Promise.allSettled([s.redeem(buyer,{orderId:"ord1",code:"EID10"}),
  s.redeem(buyer2,{orderId:"ord2",code:"EID10"})]);
 assert.equal(res.filter(r=>r.status==="fulfilled").length,1);
 assert.equal(res.filter(r=>r.status==="rejected"&&r.reason.code==="COUPON_LIMIT_REACHED").length,1);
});
test("ব্যক্তিপ্রতি সীমা: একই ক্রেতা দ্বিতীয় অর্ডারে পারে না",async()=>{
 const orders={ord1:paidOrder(),ord2:paidOrder({orderId:"ord2"})};
 const s=mk({ports:{orderPort:{getOrder:async({orderId})=>orders[orderId]}}});
 s.createCoupon(seller,base);
 await s.redeem(buyer,{orderId:"ord1",code:"EID10"});
 assert.equal(await code(()=>s.redeem(buyer,{orderId:"ord2",code:"EID10"})),"COUPON_PER_BUYER_LIMIT");
});
test("আংশিক ফেরতে আনুপাতিক ছাড়-ফেরত, ব্যবহার ফেরে না; পূর্ণ ফেরতে ফেরে",async()=>{
 const s=mk({order:paidOrder()});s.createCoupon(seller,{...base,maxRedemptions:1});
 await s.redeem(buyer,{orderId:"ord1",code:"EID10"});
 const part=s.recordRefund(seller,{orderId:"ord1",refundedMinor:45000});
 assert.equal(part.discountReversedMinor,5000);assert.equal(part.status,"redeemed");
 assert.equal(s.listCoupons(seller)[0].remainingUses,0);
 const full=s.recordRefund(seller,{orderId:"ord1",refundedMinor:45000});
 assert.equal(full.status,"restored");assert.equal(full.discountReversedMinor,10000);
 assert.equal(s.listCoupons(seller)[0].remainingUses,1);
});
test("ভাগ-বহনকারী প্ল্যাটফর্ম কুপনে ledger দুই ভাগে ভাগ হয়",async()=>{
 const s=mk({order:paidOrder({couponCode:"SHARE"})});
 s.createCoupon(admin,{code:"SHARE",kind:"percent",percent:10,currency:"BDT",
  maxRedemptions:3,expiresAt:now+99999,bearer:"shared",platformSharePercent:40});
 const r=await s.redeem(buyer,{orderId:"ord1",code:"SHARE"});
 const debits=r.ledgerLines.filter(l=>l.debitMinor>0).map(l=>l.debitMinor).sort((x,y)=>x-y);
 assert.deepEqual(debits,[4000,6000]);
});
test("বিক্রেতা প্ল্যাটফর্মকে ব্যয় বহন করাতে পারে না; ক্রেতা কুপন বানাতে পারে না",async()=>{
 const s=mk();
 assert.equal(await code(()=>s.createCoupon(seller,{...base,bearer:"platform"})),"FORBIDDEN");
 assert.equal(await code(()=>s.createCoupon(buyer,base)),"FORBIDDEN");
 assert.equal(await code(()=>s.createCoupon(seller,{...base,maxRedemptions:undefined})),"VALIDATION");
});
test("একই কোড দুবার নয়; কার্ট বদলালে নতুন quote-এ শর্ত আবার যাচাই",async()=>{
 const s=mk();s.createCoupon(seller,{...base,minSubtotalMinor:150000});
 assert.equal(await code(()=>s.createCoupon(seller,base)),"COUPON_TAKEN");
 const q=await s.quote(buyer,{code:"EID10",items:[{productId:"p1",quantity:2}]});
 assert.equal(q.discountMinor,20000);
 assert.equal(await code(()=>s.quote(buyer,{code:"EID10",items:[{productId:"p1"}]})),"COUPON_MIN_NOT_MET");
});
test("ক্যাটালগ/অর্ডার পোর্ট না থাকলে সৎ 503",async()=>{
 const s=new CouponService({now:()=>now});
 s.createCoupon(seller,base);
 assert.equal(await code(()=>s.quote(buyer,{code:"EID10",items:[{productId:"p1"}]})),"CATALOG_UNAVAILABLE");
 assert.equal(await code(()=>s.redeem(buyer,{orderId:"ord1",code:"EID10"})),"ORDER_UNAVAILABLE");
});
