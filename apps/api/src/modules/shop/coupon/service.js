// Coupon service (steps 471-475). Seller/platform conditional coupons
// for digital products, courses and services (physical sellers use the
// same coupon shape; this module prices nothing itself).
//
// Server-side calculation: a quote reads every price from the host
// catalog port; caller-sent amounts are rejected loudly. A quote
// consumes nothing. Redemption is recorded ONLY against an order the
// host order port reports as paid, after recalculating the discount
// from the order's own server snapshot and matching its totals — a
// tampered discount/total, an unpaid order, or another buyer's order
// records nothing. The limit check and the redemption insert happen
// in one synchronous section after the port reads, so two buyers
// racing for the last use cannot both redeem (the PostgreSQL mirror
// pins the same with unique keys + a conditional counter update the
// Coordinator runs in one transaction).
//
// Bearer: seller coupons are borne by the seller; platform coupons by
// the platform or shared by a declared platform share. Ledger lines
// always sum to the discount and name the bearer, so creator income
// never silently shrinks. If no ledger port is bound the lines are
// returned as not_posted — never claimed posted.
// Abuse: failed code attempts are counted per tenant+buyer; past the
// limit quotes answer RATE_LIMITED and an audit alert is written.
// Refund: partial refunds reverse a proportional share of the
// discount and do NOT restore the use; a full refund restores it.
// Customers 0, revenue 0, pilot 0. In-memory reference store;
// migrations/ mirrors it in PostgreSQL (not yet run live).
import {randomUUID} from "node:crypto";
import {fail} from "./errors.js";
export const COUPON_KINDS=Object.freeze(["percent","fixed"]);
export const BEARERS=Object.freeze(["seller","platform","shared"]);
export const PAID_ORDER_STATUSES=Object.freeze(
 ["paid","paid_pending_fulfilment","fulfilled","completed"]);
const CREATORS=new Set(["seller","platform_admin","ops"]);
const AMOUNT_FIELDS=["priceMinor","unitPriceMinor","totalMinor","subtotalMinor",
 "discountMinor","discountPercent","eligibleMinor","price","total","amount","discount"];
const ID_RE=/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const CODE_RE=/^[A-Z0-9][A-Z0-9_-]{2,39}$/;
const AUDIT_MSG={
 coupon_created:["কুপন তৈরি হয়েছে।","Coupon created."],
 coupon_deactivated:["কুপন বন্ধ করা হয়েছে।","Coupon deactivated."],
 coupon_redeemed:["পরিশোধিত অর্ডারে কুপন ব্যবহার লেখা হয়েছে।","Coupon redeemed on a paid order."],
 coupon_refund_partial:["আংশিক ফেরতে ছাড় আনুপাতিকভাবে ফিরেছে; ব্যবহার ফেরেনি।","Partial refund reversed a proportional share; the use was not restored."],
 coupon_refund_full:["পূর্ণ ফেরতে কুপনের ব্যবহার ফিরে এসেছে।","Full refund restored the coupon use."],
 coupon_guess_alert:["বারবার ভুল কোডের চেষ্টা ধরা পড়েছে।","Repeated invalid code attempts detected."],
};
const reqId=v=>{if(typeof v!=="string"||!ID_RE.test(v))fail("VALIDATION");return v;};
const optMinor=(v,d=null)=>{if(v===undefined||v===null)return d;
 if(!Number.isSafeInteger(v)||v<0)fail("VALIDATION");return v;};
const reqInt=(v,min,max)=>{if(!Number.isSafeInteger(v)||v<min||v>max)fail("VALIDATION");return v;};
function rejectAmounts(input,allow=[]){
 if(!input||typeof input!=="object")return;
 for(const f of AMOUNT_FIELDS)if(!allow.includes(f)&&input[f]!==undefined)
  fail("CLIENT_AMOUNT_FORBIDDEN");
}
function idList(v){
 if(v===undefined||v===null)return[];
 if(!Array.isArray(v)||v.length>200)fail("VALIDATION");
 return[...new Set(v.map(reqId))];
}
export class CouponService{
 constructor({catalogPort=null,orderPort=null,ledgerPort=null,auditSink=null,
  now=()=>Date.now(),maxCouponsPerCreator=500,maxFailedAttempts=10,
  attemptWindowMs=600_000}={}){
  for(const v of[maxCouponsPerCreator,maxFailedAttempts,attemptWindowMs])
   if(!Number.isSafeInteger(v)||v<1)fail("VALIDATION");
  Object.assign(this,{catalogPort,orderPort,ledgerPort,auditSink,now,
   maxCouponsPerCreator,maxFailedAttempts,attemptWindowMs});
  this.state={coupons:[],redemptions:[],audit:[],attempts:[]};
 }
 actor(actor){
  if(!actor||typeof actor!=="object")fail("UNAUTHENTICATED");
  return{tenantId:reqId(actor.tenantId),accountId:reqId(actor.accountId),
   role:typeof actor.role==="string"?actor.role:"buyer"};
 }
 audit(a,action,couponId=null,detail={}){
  const[bn,en]=AUDIT_MSG[action]??[action,action];
  const entry={id:randomUUID(),tenantId:a.tenantId,actorId:a.accountId,
   role:a.role,action,couponId,detail,message:{bn,en},at:this.now()};
  if(this.auditSink){try{this.auditSink(entry);}catch{fail("AUDIT_UNAVAILABLE");}}
  this.state.audit.push(entry);return entry;
 }
 view(c){
  const used=this.state.redemptions.filter(r=>r.couponId===c.id&&r.status==="redeemed").length;
  return{id:c.id,code:c.code,ownerType:c.ownerType,ownerId:c.ownerId,kind:c.kind,
   percent:c.percent,amountMinor:c.amountMinor,currency:c.currency,
   maxDiscountMinor:c.maxDiscountMinor,minSubtotalMinor:c.minSubtotalMinor,
   productIds:[...c.productIds],categoryIds:[...c.categoryIds],
   maxRedemptions:c.maxRedemptions,perBuyerLimit:c.perBuyerLimit,
   bearer:c.bearer,platformSharePercent:c.platformSharePercent,
   startsAt:c.startsAt,expiresAt:c.expiresAt,active:c.active,
   status:!c.active?"inactive":this.now()>=c.expiresAt?"expired":
     this.now()<c.startsAt?"scheduled":used>=c.maxRedemptions?"exhausted":"active",
   redeemedCount:used,remainingUses:Math.max(0,c.maxRedemptions-used),
   createdAt:c.createdAt};
 }
 createCoupon(actor,input={}){
  const a=this.actor(actor);
  if(!CREATORS.has(a.role))fail("FORBIDDEN");
  rejectAmounts(input,["amountMinor"]);
  const isPlatform=a.role!=="seller";
  const code=typeof input.code==="string"?input.code.trim().toUpperCase():"";
  if(!CODE_RE.test(code))fail("VALIDATION");
  if(this.state.coupons.some(c=>c.tenantId===a.tenantId&&c.code===code))
   fail("COUPON_TAKEN");
  if(this.state.coupons.filter(c=>c.tenantId===a.tenantId&&c.ownerId===a.accountId
    &&c.active).length>=this.maxCouponsPerCreator)fail("LIMIT_EXCEEDED");
  const kind=input.kind;
  if(!COUPON_KINDS.includes(kind))fail("VALIDATION");
  const percent=kind==="percent"?reqInt(input.percent,1,100):null;
  const amountMinor=kind==="fixed"?reqInt(input.amountMinor,1,Number.MAX_SAFE_INTEGER):null;
  if(kind==="percent"&&input.amountMinor!==undefined)fail("VALIDATION");
  if(kind==="fixed"&&input.percent!==undefined)fail("VALIDATION");
  if(typeof input.currency!=="string"||!/^[A-Z]{3}$/.test(input.currency))fail("VALIDATION");
  const bearer=input.bearer??(isPlatform?"platform":"seller");
  if(!BEARERS.includes(bearer))fail("VALIDATION");
  // A seller cannot make the platform pay; a platform coupon is not
  // silently charged to a seller.
  if(!isPlatform&&bearer!=="seller")fail("FORBIDDEN");
  if(isPlatform&&bearer==="seller")fail("VALIDATION");
  const platformSharePercent=bearer==="shared"?reqInt(input.platformSharePercent,1,99)
   :bearer==="platform"?100:0;
  const startsAt=input.startsAt===undefined?this.now():reqInt(input.startsAt,0,Number.MAX_SAFE_INTEGER);
  const expiresAt=reqInt(input.expiresAt,1,Number.MAX_SAFE_INTEGER);
  if(expiresAt<=startsAt||expiresAt<=this.now())fail("VALIDATION");
  const c={id:randomUUID(),tenantId:a.tenantId,ownerType:isPlatform?"platform":"seller",
   ownerId:a.accountId,code,kind,percent,amountMinor,currency:input.currency,
   maxDiscountMinor:optMinor(input.maxDiscountMinor),
   minSubtotalMinor:optMinor(input.minSubtotalMinor,0),
   productIds:idList(input.productIds),categoryIds:idList(input.categoryIds),
   maxRedemptions:reqInt(input.maxRedemptions,1,1_000_000),
   perBuyerLimit:reqInt(input.perBuyerLimit??1,1,10_000),
   bearer,platformSharePercent,startsAt,expiresAt,active:true,createdAt:this.now()};
  if(c.maxDiscountMinor!==null&&c.maxDiscountMinor<1)fail("VALIDATION");
  this.audit(a,"coupon_created",c.id,{ownerType:c.ownerType,bearer});
  this.state.coupons.push(c);
  return this.view(c);
 }
 ownCoupon(a,id){
  const c=this.state.coupons.find(x=>x.id===id&&x.tenantId===a.tenantId);
  // Another seller's / tenant's coupon is indistinguishable from absent.
  if(!c||(c.ownerId!==a.accountId&&!(c.ownerType==="platform"&&a.role!=="seller")))
   fail("NOT_FOUND");
  return c;
 }
 listCoupons(actor){
  const a=this.actor(actor);
  if(!CREATORS.has(a.role))fail("FORBIDDEN");
  return this.state.coupons.filter(c=>c.tenantId===a.tenantId&&
   (a.role==="seller"?c.ownerId===a.accountId:c.ownerType==="platform"))
   .map(c=>this.view(c));
 }
 deactivateCoupon(actor,id){
  const a=this.actor(actor);
  if(!CREATORS.has(a.role))fail("FORBIDDEN");
  const c=this.ownCoupon(a,reqId(id));
  if(!c.active)return this.view(c);
  this.audit(a,"coupon_deactivated",c.id,{});
  c.active=false;return this.view(c);
 }
 // Eligible lines + server discount. `lines` are server records only:
 // catalog rows for a quote, the order snapshot for a redemption.
 eligible(c,lines){
  return lines.filter(l=>
   (c.ownerType!=="seller"||l.sellerId===c.ownerId)&&
   (c.productIds.length===0||c.productIds.includes(l.productId))&&
   (c.categoryIds.length===0||c.categoryIds.includes(l.categoryId)));
 }
 discountFor(c,eligibleMinor){
  let d=c.kind==="percent"?Math.floor(eligibleMinor*c.percent/100):c.amountMinor;
  if(c.maxDiscountMinor!==null)d=Math.min(d,c.maxDiscountMinor);
  return Math.min(d,eligibleMinor); // never a negative price
 }
 checkUsable(a,c,buyerId){
  const now=this.now();
  if(!c.active)fail("COUPON_INACTIVE");
  if(now<c.startsAt)fail("COUPON_NOT_STARTED");
  if(now>=c.expiresAt)fail("COUPON_EXPIRED");
  const live=this.state.redemptions.filter(r=>r.couponId===c.id&&r.status==="redeemed");
  if(live.length>=c.maxRedemptions)fail("COUPON_LIMIT_REACHED");
  if(live.filter(r=>r.buyerId===buyerId).length>=c.perBuyerLimit)
   fail("COUPON_PER_BUYER_LIMIT");
 }
 noteFailure(a){
  const cutoff=this.now()-this.attemptWindowMs;
  this.state.attempts=this.state.attempts.filter(x=>x.at>cutoff);
  this.state.attempts.push({tenantId:a.tenantId,accountId:a.accountId,at:this.now()});
  const n=this.state.attempts.filter(x=>x.tenantId===a.tenantId&&x.accountId===a.accountId).length;
  if(n===this.maxFailedAttempts)
   try{this.audit(a,"coupon_guess_alert",null,{failedAttempts:n});}catch{}
 }
 guardAttempts(a){
  const cutoff=this.now()-this.attemptWindowMs;
  const n=this.state.attempts.filter(x=>x.tenantId===a.tenantId&&
   x.accountId===a.accountId&&x.at>cutoff).length;
  if(n>=this.maxFailedAttempts)fail("RATE_LIMITED");
 }
 findByCode(a,code){
  const norm=typeof code==="string"?code.trim().toUpperCase():"";
  if(!CODE_RE.test(norm)){this.noteFailure(a);fail("COUPON_INVALID");}
  const c=this.state.coupons.find(x=>x.tenantId===a.tenantId&&x.code===norm);
  if(!c){this.noteFailure(a);fail("COUPON_INVALID");}
  return c;
 }
 async quote(actor,input={}){
  const a=this.actor(actor);
  rejectAmounts(input);
  this.guardAttempts(a);
  if(!this.catalogPort?.getProduct)fail("CATALOG_UNAVAILABLE");
  if(!Array.isArray(input.items)||input.items.length<1||input.items.length>100)
   fail("VALIDATION");
  const c=this.findByCode(a,input.code);
  const lines=[];
  for(const it of input.items){
   rejectAmounts(it);
   const productId=reqId(it?.productId);
   const quantity=reqInt(it?.quantity??1,1,100);
   const p=await this.catalogPort.getProduct({tenantId:a.tenantId,productId});
   if(!p||p.tenantId!==a.tenantId||p.active===false)fail("COUPON_WRONG_PRODUCT");
   if(!Number.isSafeInteger(p.priceMinor)||p.priceMinor<0||p.currency!==c.currency)
    fail("COUPON_WRONG_PRODUCT");
   lines.push({productId,sellerId:p.sellerId,categoryId:p.categoryId??null,
    quantity,unitPriceMinor:p.priceMinor,lineMinor:p.priceMinor*quantity});
  }
  try{
   this.checkUsable(a,c,a.accountId);
   const elig=this.eligible(c,lines);
   if(elig.length===0)fail("COUPON_WRONG_PRODUCT");
   const eligibleMinor=elig.reduce((s,l)=>s+l.lineMinor,0);
   const subtotalMinor=lines.reduce((s,l)=>s+l.lineMinor,0);
   if(eligibleMinor<c.minSubtotalMinor)fail("COUPON_MIN_NOT_MET");
   const discountMinor=this.discountFor(c,eligibleMinor);
   if(discountMinor<1)fail("COUPON_INVALID");
   const totalMinor=subtotalMinor-discountMinor;
   // A quote consumes nothing and promises nothing: conditions are
   // re-checked at redemption against the paid order. Bundle prices
   // come from the catalog already bundled; the coupon then applies
   // to the eligible lines only (one coupon per order).
   return{couponId:c.id,code:c.code,currency:c.currency,subtotalMinor,
    eligibleMinor,discountMinor,totalMinor,bearer:c.bearer,
    paymentRequired:totalMinor>0,
    snapshot:Object.freeze({code:c.code,kind:c.kind,percent:c.percent,
     amountMinor:c.amountMinor,bearer:c.bearer,
     platformSharePercent:c.platformSharePercent})};
  }catch(e){if(e?.code?.startsWith("COUPON_"))this.noteFailure(a);throw e;}
 }
 ledgerLines(c,discountMinor,orderId){
  const platformMinor=Math.floor(discountMinor*c.platformSharePercent/100);
  const sellerMinor=discountMinor-platformMinor;
  const lines=[];
  if(sellerMinor>0)lines.push({account:`seller:${c.ownerType==="seller"?c.ownerId:"order_seller"}`,
   debitMinor:sellerMinor,creditMinor:0,memo:"coupon_discount_bearer"});
  if(platformMinor>0)lines.push({account:"platform:coupon_discount",
   debitMinor:platformMinor,creditMinor:0,memo:"coupon_discount_bearer"});
  lines.push({account:`order:${orderId}:discount`,debitMinor:0,
   creditMinor:discountMinor,memo:"coupon_discount"});
  return lines;
 }
 async redeem(actor,input={}){
  const a=this.actor(actor);
  rejectAmounts(input);
  const orderId=reqId(input.orderId);
  const existing=this.state.redemptions.find(r=>r.tenantId===a.tenantId&&r.orderId===orderId);
  if(existing)return this.redemptionView(existing); // idempotent
  if(!this.orderPort?.getOrder)fail("ORDER_UNAVAILABLE");
  const order=await this.orderPort.getOrder({tenantId:a.tenantId,orderId});
  if(!order||order.tenantId!==a.tenantId||order.buyerId!==a.accountId)
   fail("NOT_FOUND");
  if(!PAID_ORDER_STATUSES.includes(order.status))fail("ORDER_NOT_PAID");
  const c=this.findByCode(a,input.code??order.couponCode);
  if(order.couponCode&&order.couponCode!==c.code)fail("ORDER_MISMATCH");
  if(order.currency!==c.currency||!Array.isArray(order.items)||order.items.length<1)
   fail("ORDER_MISMATCH");
  const lines=order.items.map(l=>({productId:reqId(l.productId),
   sellerId:l.sellerId,categoryId:l.categoryId??null,
   quantity:reqInt(l.quantity??1,1,100),
   unitPriceMinor:optMinor(l.unitPriceMinor),
   lineMinor:(optMinor(l.unitPriceMinor)??fail("ORDER_MISMATCH"))*(l.quantity??1)}));
  // --- synchronous critical section: no await below until insert ---
  this.checkUsable(a,c,a.accountId);
  const elig=this.eligible(c,lines);
  if(elig.length===0)fail("COUPON_WRONG_PRODUCT");
  const eligibleMinor=elig.reduce((s,l)=>s+l.lineMinor,0);
  const subtotalMinor=lines.reduce((s,l)=>s+l.lineMinor,0);
  if(eligibleMinor<c.minSubtotalMinor)fail("COUPON_MIN_NOT_MET");
  const discountMinor=this.discountFor(c,eligibleMinor);
  const totalMinor=subtotalMinor-discountMinor;
  if(order.subtotalMinor!==subtotalMinor||order.discountMinor!==discountMinor||
     order.totalMinor!==totalMinor)fail("ORDER_MISMATCH");
  // Zero-total orders are paid with paidMinor 0 and no payment step;
  // any other paid order must show the exact paid total.
  if(order.paidMinor!==totalMinor)fail("ORDER_MISMATCH");
  const linesLedger=this.ledgerLines(c,discountMinor,orderId);
  const r={id:randomUUID(),tenantId:a.tenantId,couponId:c.id,code:c.code,
   orderId,buyerId:a.accountId,currency:c.currency,subtotalMinor,
   eligibleMinor,discountMinor,totalMinor,paidMinor:order.paidMinor,
   bearer:c.bearer,platformSharePercent:c.platformSharePercent,
   snapshot:Object.freeze({code:c.code,kind:c.kind,percent:c.percent,
    amountMinor:c.amountMinor,bearer:c.bearer,
    platformSharePercent:c.platformSharePercent}),
   status:"redeemed",refundedMinor:0,discountReversedMinor:0,
   ledgerLines:linesLedger,ledgerState:"not_posted",at:this.now()};
  this.audit(a,"coupon_redeemed",c.id,{orderId,discountMinor,bearer:c.bearer});
  this.state.redemptions.push(r);
  // --- end critical section; ledger posting after the insert ---
  if(this.ledgerPort?.post){
   try{const out=await this.ledgerPort.post({tenantId:a.tenantId,
     orderId,entries:linesLedger});
    r.ledgerState="posted";r.ledgerEntryIds=out?.entryIds??[];}
   catch{r.ledgerState="post_failed";}
  }
  return this.redemptionView(r);
 }
 redemptionView(r){
  return{id:r.id,couponId:r.couponId,code:r.code,orderId:r.orderId,
   buyerId:r.buyerId,currency:r.currency,subtotalMinor:r.subtotalMinor,
   eligibleMinor:r.eligibleMinor,discountMinor:r.discountMinor,
   totalMinor:r.totalMinor,bearer:r.bearer,snapshot:r.snapshot,
   status:r.status,refundedMinor:r.refundedMinor,
   discountReversedMinor:r.discountReversedMinor,
   ledgerLines:r.ledgerLines.map(l=>({...l})),ledgerState:r.ledgerState,
   ...(r.ledgerEntryIds?{ledgerEntryIds:r.ledgerEntryIds}:{}),at:r.at};
 }
 recordRefund(actor,input={}){
  const a=this.actor(actor);
  if(!CREATORS.has(a.role))fail("FORBIDDEN");
  const orderId=reqId(input.orderId);
  const r=this.state.redemptions.find(x=>x.tenantId===a.tenantId&&x.orderId===orderId);
  if(!r)fail("NOT_FOUND");
  const c=this.state.coupons.find(x=>x.id===r.couponId);
  if(a.role==="seller"&&c?.ownerId!==a.accountId)fail("NOT_FOUND");
  if(r.status==="restored")return this.redemptionView(r);
  const refundedMinor=reqInt(input.refundedMinor,1,Number.MAX_SAFE_INTEGER);
  const cumulative=r.refundedMinor+refundedMinor;
  if(cumulative>r.paidMinor&&r.paidMinor>0)fail("VALIDATION");
  const full=r.paidMinor===0||cumulative>=r.paidMinor;
  const reversed=full?r.discountMinor
   :Math.min(r.discountMinor,Math.floor(r.discountMinor*cumulative/r.paidMinor));
  this.audit(a,full?"coupon_refund_full":"coupon_refund_partial",r.couponId,
   {orderId,refundedMinor,discountReversedMinor:reversed});
  r.refundedMinor=cumulative;r.discountReversedMinor=reversed;
  if(full)r.status="restored";
  return this.redemptionView(r);
 }
 listAudit(actor){
  const a=this.actor(actor);
  if(!["platform_admin","ops"].includes(a.role))fail("FORBIDDEN");
  return this.state.audit.filter(x=>x.tenantId===a.tenantId)
   .map(x=>({...x,detail:{...x.detail},message:{...x.message}}));
 }
}
