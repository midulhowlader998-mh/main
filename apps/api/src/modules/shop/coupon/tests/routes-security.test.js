// ধাপ ৪৭৩/৪৭৫: পর্দা-API মিলন, tenant বিচ্ছিন্নতা, অপব্যবহার সীমা, অডিট bn/en।
import {test} from "node:test";
import assert from "node:assert/strict";
import {CouponService} from "../service.js";
import {createCouponRoutes,COUPON_ROUTES} from "../routes.js";
import {screenForCouponList,screenForQuote} from "../screen.js";
const seller={tenantId:"t1",accountId:"seller1",role:"seller"};
const otherSeller={tenantId:"t1",accountId:"seller2",role:"seller"};
const otherTenant={tenantId:"t2",accountId:"seller1",role:"seller"};
const buyer={tenantId:"t1",accountId:"buyer1",role:"buyer"};
const ops={tenantId:"t1",accountId:"ops1",role:"ops"};
const now=2_000_000;
function setup(){
 const svc=new CouponService({now:()=>now,maxFailedAttempts:3,
  catalogPort:{getProduct:async()=>({tenantId:"t1",sellerId:"seller1",categoryId:"course",priceMinor:100000,currency:"BDT",active:true})}});
 const c=svc.createCoupon(seller,{code:"EID10",kind:"percent",percent:10,currency:"BDT",maxRedemptions:5,expiresAt:now+999999});
 return{svc,c,handle:createCouponRoutes(svc)};
}
test("রুট তালিকা ও তৈরি/quote API দিয়ে চলে, body-র role/tenant উপেক্ষিত",async()=>{
 const{handle}=setup();
 assert.ok(COUPON_ROUTES.includes("POST /api/checkout/apply-coupon"));
 const r=await handle({method:"POST",path:"/api/checkout/apply-coupon",actor:buyer,
  body:{code:"EID10",items:[{productId:"p1"}],role:"platform_admin",tenantId:"t2",discountMinor:undefined}});
 assert.equal(r.status,200);assert.equal(r.body.data.discountMinor,10000);
 const bad=await handle({method:"POST",path:"/api/checkout/apply-coupon",actor:buyer,
  body:{code:"EID10",items:[{productId:"p1"}],discountMinor:99999}});
 assert.equal(bad.status,422);assert.equal(bad.body.error.code,"CLIENT_AMOUNT_FORBIDDEN");
 assert.ok(bad.body.error.message.bn&&bad.body.error.message.en);
});
test("অন্য বিক্রেতা/অন্য tenant কুপন দেখতে বা বন্ধ করতে পারে না",async()=>{
 const{svc,c,handle}=setup();
 assert.equal(svc.listCoupons(otherSeller).length,0);
 assert.equal(svc.listCoupons(otherTenant).length,0);
 const r=await handle({method:"POST",path:`/api/coupons/${c.id}/deactivate`,actor:otherSeller,body:{}});
 assert.equal(r.status,404);
 const r2=await handle({method:"POST",path:`/api/coupons/${c.id}/deactivate`,actor:otherTenant,body:{}});
 assert.equal(r2.status,404);
 assert.equal(svc.listCoupons(seller)[0].active,true);
});
test("বারবার ভুল কোডে সীমা ও অডিট সতর্কতা (bn/en)",async()=>{
 const{svc,handle}=setup();
 for(let i=0;i<3;i++){
  const r=await handle({method:"POST",path:"/api/checkout/apply-coupon",actor:buyer,
   body:{code:"GUESS"+i,items:[{productId:"p1"}]}});
  assert.equal(r.body.error.code,"COUPON_INVALID");
 }
 const r=await handle({method:"POST",path:"/api/checkout/apply-coupon",actor:buyer,
  body:{code:"EID10",items:[{productId:"p1"}]}});
 assert.equal(r.status,429);assert.equal(r.body.error.code,"RATE_LIMITED");
 const audit=svc.listAudit(ops);
 const alert=audit.find(x=>x.action==="coupon_guess_alert");
 assert.ok(alert);assert.ok(alert.message.bn.includes("ভুল"));assert.ok(alert.message.en);
 assert.equal(JSON.stringify(audit).includes("GUESS"),false);
});
test("অডিট শুধু ops/platform; ক্রেতা/বিক্রেতা পায় না",async()=>{
 const{svc}=setup();
 assert.throws(()=>svc.listAudit(buyer),e=>e.code==="FORBIDDEN");
 assert.throws(()=>svc.listAudit(seller),e=>e.code==="FORBIDDEN");
 assert.ok(svc.listAudit(ops).length>=1);
});
test("পর্দা bn/en: খালি অবস্থা, অবস্থা লেখায়, ছাড়ের লাইন, শূন্য মোট",()=>{
 assert.ok(screenForCouponList([],"bn").includes("কোনো কুপন নেই"));
 assert.ok(screenForCouponList([],"en").includes("No coupons"));
 const list=screenForCouponList([{code:"<X>",status:"expired",redeemedCount:2,maxRedemptions:5,remainingUses:3}],"bn");
 assert.ok(list.includes("মেয়াদ শেষ"));assert.ok(!list.includes("<X>"));
 const q=screenForQuote({code:"EID10",subtotalMinor:1000,discountMinor:1000,totalMinor:0,currency:"BDT",paymentRequired:false},"en");
 assert.ok(q.includes("No payment needed"));
 assert.ok(screenForQuote(null,"bn").includes("কুপন বসান"));
});
test("অজানা পথ 404, ভুল পদ্ধতি 405, ত্রুটিতে bn/en দুটোই",async()=>{
 const{handle}=setup();
 const a=await handle({method:"GET",path:"/api/nope",actor:buyer});
 assert.equal(a.status,404);assert.ok(a.body.error.message.bn);
 const b=await handle({method:"DELETE",path:"/api/coupons",actor:seller});
 assert.equal(b.status,405);
});
