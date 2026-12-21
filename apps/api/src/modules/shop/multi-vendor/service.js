// Multi-vendor marketplace service (steps 526-530).
//
// Many independent vendors sell in one marketplace — physical and
// digital products, courses, ebooks, themes and services alike (the
// platform owner sells no physical goods; platform vendors may).
// Delivery/logistics is not built here and is not claimed.
//
// Vendor isolation is the core rule: a vendor is derived from the host
// actor, never from input, and every vendor-scoped read/write filters
// by tenant + vendor. Another vendor's listing, order, balance or
// payout is indistinguishable from absent (NOT_FOUND). The public
// storefront shows only an approved vendor's active listings — never
// the account id, commission rate, balance or buyer list.
//
// Commission exists ONLY on verified sales: recordSale is internal
// only and reads the order from the host order port; the order must
// be paid, its totals must add up exactly, every line must belong to
// the named vendor, and the buyer must not be the vendor. Caller-sent
// amounts, rates or vendor ids are rejected. The commission rate is
// snapshotted per sale (an order-level rate snapshot wins over the
// vendor's current rate), so a later rate or price change never
// rewrites a recorded sale. Balances are always recomputed from the
// sale/refund/payout ledger rows, never stored as a mutable number.
// Refunds likewise need a verified refund from the host refund port
// and touch only that vendor's sale. Payout needs a bound payout
// port: unbound means PAYOUT_UNAVAILABLE and nothing is started,
// queued or marked — never a fake success. A payout reserves against
// the verified balance before the port is called, so two payouts
// cannot spend the same money; a failed port call releases the
// reservation. Suspended vendors keep their recorded sales and
// balance (nothing is confiscated) but cannot list, sell or pay out.
//
// Customers 0, revenue 0, pilot 0. In-memory reference store;
// migrations/ mirrors it in PostgreSQL (not yet run live). Shared
// routing/OpenAPI and port binding are the Coordinator's.
import {randomUUID,createHash} from "node:crypto";
import {fail} from "./errors.js";
export const VENDOR_ROLES=Object.freeze(
 ["buyer","applicant","seller","marketplace_admin","platform_admin","internal_service"]);
export const LISTING_KINDS=Object.freeze(
 ["physical","digital","course","ebook","theme","service"]);
export const PAID_ORDER_STATUSES=Object.freeze(
 ["paid","paid_pending_fulfilment","fulfilled","completed"]);
export const MAX_COMMISSION_BPS=5000; // 50% ceiling, declared in design
export const RESERVED_SLUGS=Object.freeze(["admin","api","seller","sellers",
 "platform","support","help","official","marketplace","shop","store",
 "login","account","billing","payout","ukeea","main"]);
const ADMINS=new Set(["marketplace_admin","platform_admin"]);
const APPLICANTS=new Set(["buyer","applicant","seller"]);
const ID_RE=/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE=/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;
const REASON_RE=/^[a-z][a-z0-9_]{1,63}$/;
const AUDIT_MSG={
 application_submitted:["বিক্রেতা আবেদন জমা হয়েছে।","Vendor application submitted."],
 application_approved:["বিক্রেতা আবেদন অনুমোদিত হয়েছে।","Vendor application approved."],
 application_rejected:["বিক্রেতা আবেদন প্রত্যাখ্যাত হয়েছে।","Vendor application rejected."],
 vendor_suspended:["বিক্রেতা স্থগিত করা হয়েছে।","Vendor suspended."],
 vendor_reinstated:["বিক্রেতা আবার চালু করা হয়েছে।","Vendor reinstated."],
 commission_changed:["কমিশনের হার বদলানো হয়েছে; আগের বিক্রিতে প্রভাব নেই।","Commission rate changed; recorded sales are unaffected."],
 listing_created:["পণ্য তালিকায় যোগ হয়েছে।","Listing created."],
 listing_updated:["পণ্য হালনাগাদ হয়েছে।","Listing updated."],
 sale_recorded:["যাচাইকৃত পরিশোধিত অর্ডার থেকে বিক্রি ও কমিশন লেখা হয়েছে।","Sale and commission recorded from a verified paid order."],
 refund_recorded:["যাচাইকৃত ফেরতে শুধু সংশ্লিষ্ট বিক্রেতার হিসাব বদলেছে।","Verified refund changed only the named vendor's balance."],
 payout_requested:["পেআউটের জন্য যাচাইকৃত ব্যালেন্স সংরক্ষিত হয়েছে।","Verified balance reserved for payout."],
 payout_paid:["পেআউট সম্পন্ন হয়েছে।","Payout completed."],
 payout_failed:["পেআউট সম্পন্ন হয়নি; সংরক্ষণ ছেড়ে দেওয়া হয়েছে।","Payout did not complete; the reservation was released."],
 audit_read:["বাজার পরিচালক অডিট খাতা পড়েছেন।","Marketplace admin read the audit log."],
};
const reqId=v=>{if(typeof v!=="string"||!ID_RE.test(v))fail("VALIDATION");return v;};
const reqInt=(v,min,max)=>{if(!Number.isSafeInteger(v)||v<min||v>max)fail("VALIDATION");return v;};
const reqText=(v,min,max)=>{if(typeof v!=="string")fail("VALIDATION");
 const t=v.trim();if(t.length<min||t.length>max)fail("VALIDATION");return t;};
const reqCurrency=v=>{if(typeof v!=="string"||!/^[A-Z]{3}$/.test(v))fail("VALIDATION");return v;};
function strict(input,allowed){
 if(!input||typeof input!=="object"||Array.isArray(input))fail("VALIDATION");
 for(const k of Object.keys(input))if(!allowed.includes(k))fail("EXTRA_FIELD");
 return input;
}
function idList(v,max=10){
 if(v===undefined||v===null)return[];
 if(!Array.isArray(v)||v.length>max)fail("VALIDATION");
 return[...new Set(v.map(x=>reqText(x,1,64)))];
}
const fingerprint=o=>createHash("sha256").update(JSON.stringify(o)).digest("hex");

export class MultiVendorService{
 constructor({orderPort=null,refundPort=null,payoutPort=null,auditSink=null,
  minPayoutMinor=100,maxListingsPerVendor=1000,maxRecords=100000}={}){
  for(const v of[minPayoutMinor,maxListingsPerVendor,maxRecords])
   if(!Number.isSafeInteger(v)||v<1)fail("VALIDATION");
  Object.assign(this,{orderPort,refundPort,payoutPort,auditSink,
   minPayoutMinor,maxListingsPerVendor,maxRecords});
  this.state={applications:[],vendors:[],listings:[],sales:[],
   refunds:[],payouts:[],audit:[],seq:0};
 }
 actor(actor){
  if(!actor||typeof actor!=="object")fail("UNAUTHENTICATED");
  const role=typeof actor.role==="string"?actor.role:"buyer";
  if(!VENDOR_ROLES.includes(role))fail("FORBIDDEN");
  return{tenantId:reqId(actor.tenantId),accountId:reqId(actor.accountId),role};
 }
 guardCapacity(){
  const n=this.state.applications.length+this.state.vendors.length+
   this.state.listings.length+this.state.sales.length+
   this.state.refunds.length+this.state.payouts.length;
  if(n>=this.maxRecords)fail("LIMIT_EXCEEDED");
 }
 audit(a,action,subjectId=null,detail={}){
  const[bn,en]=AUDIT_MSG[action]??[action,action];
  const entry={id:randomUUID(),seq:++this.state.seq,tenantId:a.tenantId,
   actorId:a.accountId,role:a.role,action,subjectId,detail,message:{bn,en}};
  // Audit first: if the sink refuses, the caller must not mutate.
  if(this.auditSink){try{this.auditSink(entry);}catch{fail("AUDIT_UNAVAILABLE");}}
  this.state.audit.push(entry);return entry;
 }
 // ---- views (copies; internal fields never leave) ----
 applicationView(x){return{id:x.id,storeName:x.storeName,slug:x.slug,
  description:x.description,categories:[...x.categories],status:x.status,
  decisionReasonCode:x.decisionReasonCode,vendorId:x.vendorId};}
 vendorAdminView(v){return{id:v.id,accountId:v.accountId,storeName:v.storeName,
  slug:v.slug,description:v.description,categories:[...v.categories],
  status:v.status,commissionBps:v.commissionBps};}
 vendorOwnView(v){return{id:v.id,storeName:v.storeName,slug:v.slug,
  description:v.description,categories:[...v.categories],status:v.status,
  commissionBps:v.commissionBps};}
 listingView(l){return{id:l.id,vendorId:l.vendorId,title:l.title,kind:l.kind,
  priceMinor:l.priceMinor,currency:l.currency,active:l.active};}
 saleView(s){return{id:s.id,orderId:s.orderId,vendorId:s.vendorId,
  currency:s.currency,grossMinor:s.grossMinor,commissionBps:s.commissionBps,
  commissionMinor:s.commissionMinor,netMinor:s.netMinor,
  refundedMinor:s.refundedMinor,commissionReversedMinor:s.commissionReversedMinor,
  items:s.items.map(i=>({...i}))};}
 payoutView(p){return{id:p.id,vendorId:p.vendorId,amountMinor:p.amountMinor,
  currency:p.currency,status:p.status,
  ...(p.providerRef?{providerRef:p.providerRef}:{})};}

 // ---- application & decision (steps 526-527) ----
 apply(actor,input={}){
  const a=this.actor(actor);
  if(!APPLICANTS.has(a.role))fail("FORBIDDEN");
  strict(input,["storeName","slug","description","categories"]);
  const storeName=reqText(input.storeName,2,80);
  const slug=typeof input.slug==="string"?input.slug.trim().toLowerCase():"";
  if(!SLUG_RE.test(slug))fail("VALIDATION");
  if(RESERVED_SLUGS.includes(slug))fail("SLUG_RESERVED");
  const description=input.description===undefined?"":reqText(input.description,0,1000);
  const categories=idList(input.categories);
  if(this.state.vendors.some(v=>v.tenantId===a.tenantId&&v.accountId===a.accountId))
   fail("APPLICATION_EXISTS");
  if(this.state.applications.some(x=>x.tenantId===a.tenantId&&
     x.accountId===a.accountId&&x.status==="pending"))fail("APPLICATION_EXISTS");
  const slugHeld=this.state.vendors.some(v=>v.tenantId===a.tenantId&&v.slug===slug)||
   this.state.applications.some(x=>x.tenantId===a.tenantId&&x.slug===slug&&
     x.status==="pending"&&x.accountId!==a.accountId);
  if(slugHeld)fail("SLUG_TAKEN");
  this.guardCapacity();
  const app={id:randomUUID(),tenantId:a.tenantId,accountId:a.accountId,
   storeName,slug,description,categories,status:"pending",
   decisionReasonCode:null,vendorId:null};
  this.audit(a,"application_submitted",app.id,{slug});
  this.state.applications.push(app);
  return this.applicationView(app);
 }
 myApplication(actor){
  const a=this.actor(actor);
  const mine=this.state.applications.filter(x=>x.tenantId===a.tenantId&&
   x.accountId===a.accountId);
  const vendor=this.state.vendors.find(v=>v.tenantId===a.tenantId&&
   v.accountId===a.accountId);
  return{application:mine.length?this.applicationView(mine[mine.length-1]):null,
   vendor:vendor?this.vendorOwnView(vendor):null};
 }
 listApplications(actor){
  const a=this.actor(actor);
  if(!ADMINS.has(a.role))fail("FORBIDDEN");
  return this.state.applications.filter(x=>x.tenantId===a.tenantId)
   .map(x=>({...this.applicationView(x),accountId:x.accountId}));
 }
 decide(actor,applicationId,input={}){
  const a=this.actor(actor);
  if(!ADMINS.has(a.role))fail("FORBIDDEN");
  strict(input,["decision","commissionBps","reasonCode"]);
  const app=this.state.applications.find(x=>x.id===reqId(applicationId)&&
   x.tenantId===a.tenantId);
  if(!app)fail("NOT_FOUND");
  if(app.accountId===a.accountId)fail("FORBIDDEN"); // never decide own case
  if(app.status!=="pending")fail("INVALID_TRANSITION");
  const reasonCode=reqText(input.reasonCode,2,64);
  if(!REASON_RE.test(reasonCode))fail("VALIDATION");
  if(input.decision==="reject"){
   if(input.commissionBps!==undefined)fail("VALIDATION");
   this.audit(a,"application_rejected",app.id,{reasonCode});
   app.status="rejected";app.decisionReasonCode=reasonCode;
   return this.applicationView(app);
  }
  if(input.decision!=="approve")fail("VALIDATION");
  const commissionBps=reqInt(input.commissionBps,0,MAX_COMMISSION_BPS);
  if(this.state.vendors.some(v=>v.tenantId===a.tenantId&&v.slug===app.slug))
   fail("SLUG_TAKEN");
  if(this.state.vendors.some(v=>v.tenantId===a.tenantId&&v.accountId===app.accountId))
   fail("APPLICATION_EXISTS");
  this.guardCapacity();
  const vendor={id:randomUUID(),tenantId:a.tenantId,accountId:app.accountId,
   applicationId:app.id,storeName:app.storeName,slug:app.slug,
   description:app.description,categories:[...app.categories],
   status:"approved",commissionBps};
  this.audit(a,"application_approved",app.id,{slug:app.slug,commissionBps});
  this.state.vendors.push(vendor);
  app.status="approved";app.decisionReasonCode=reasonCode;app.vendorId=vendor.id;
  return{...this.applicationView(app),vendor:this.vendorAdminView(vendor)};
 }
 // ---- vendor administration ----
 vendorById(a,id){
  const v=this.state.vendors.find(x=>x.id===id&&x.tenantId===a.tenantId);
  if(!v)fail("NOT_FOUND");return v;
 }
 listVendors(actor){
  const a=this.actor(actor);
  if(!ADMINS.has(a.role))fail("FORBIDDEN");
  return this.state.vendors.filter(v=>v.tenantId===a.tenantId)
   .map(v=>this.vendorAdminView(v));
 }
 setVendorStatus(actor,vendorId,status,input={}){
  const a=this.actor(actor);
  if(!ADMINS.has(a.role))fail("FORBIDDEN");
  strict(input,["reasonCode"]);
  const v=this.vendorById(a,reqId(vendorId));
  if(v.accountId===a.accountId)fail("FORBIDDEN");
  const reasonCode=reqText(input.reasonCode,2,64);
  if(!REASON_RE.test(reasonCode))fail("VALIDATION");
  if(v.status===status)return this.vendorAdminView(v); // idempotent
  this.audit(a,status==="suspended"?"vendor_suspended":"vendor_reinstated",
   v.id,{reasonCode});
  v.status=status;
  return this.vendorAdminView(v);
 }
 suspendVendor(actor,vendorId,input){return this.setVendorStatus(actor,vendorId,"suspended",input);}
 reinstateVendor(actor,vendorId,input){return this.setVendorStatus(actor,vendorId,"approved",input);}
 setCommission(actor,vendorId,input={}){
  const a=this.actor(actor);
  if(!ADMINS.has(a.role))fail("FORBIDDEN");
  strict(input,["commissionBps","reasonCode"]);
  const v=this.vendorById(a,reqId(vendorId));
  if(v.accountId===a.accountId)fail("FORBIDDEN");
  const commissionBps=reqInt(input.commissionBps,0,MAX_COMMISSION_BPS);
  const reasonCode=reqText(input.reasonCode,2,64);
  if(!REASON_RE.test(reasonCode))fail("VALIDATION");
  this.audit(a,"commission_changed",v.id,
   {fromBps:v.commissionBps,toBps:commissionBps,reasonCode});
  v.commissionBps=commissionBps;
  return this.vendorAdminView(v);
 }
 // ---- own vendor resolution: actor-derived, never input ----
 ownVendor(a,{mustBeApproved=false}={}){
  if(a.role!=="seller")fail("FORBIDDEN");
  const v=this.state.vendors.find(x=>x.tenantId===a.tenantId&&
   x.accountId===a.accountId);
  if(!v)fail("VENDOR_NOT_APPROVED");
  if(mustBeApproved&&v.status!=="approved")fail("VENDOR_SUSPENDED");
  return v;
 }
 // ---- listings ----
 createListing(actor,input={}){
  const a=this.actor(actor);
  strict(input,["title","kind","priceMinor","currency"]);
  const v=this.ownVendor(a,{mustBeApproved:true});
  const title=reqText(input.title,2,160);
  if(!LISTING_KINDS.includes(input.kind))fail("VALIDATION");
  const priceMinor=reqInt(input.priceMinor,0,Number.MAX_SAFE_INTEGER);
  const currency=reqCurrency(input.currency);
  if(this.state.listings.filter(l=>l.vendorId===v.id).length>=
     this.maxListingsPerVendor)fail("LIMIT_EXCEEDED");
  this.guardCapacity();
  const l={id:randomUUID(),tenantId:a.tenantId,vendorId:v.id,title,
   kind:input.kind,priceMinor,currency,active:true};
  this.audit(a,"listing_created",l.id,{kind:l.kind});
  this.state.listings.push(l);
  return this.listingView(l);
 }
 ownListing(a,id){
  const v=this.ownVendor(a);
  const l=this.state.listings.find(x=>x.id===id&&x.tenantId===a.tenantId&&
   x.vendorId===v.id);
  if(!l)fail("NOT_FOUND");return l;
 }
 listOwnListings(actor){
  const a=this.actor(actor);
  const v=this.ownVendor(a);
  return this.state.listings.filter(l=>l.tenantId===a.tenantId&&l.vendorId===v.id)
   .map(l=>this.listingView(l));
 }
 updateListing(actor,listingId,input={}){
  const a=this.actor(actor);
  strict(input,["title","priceMinor","active"]);
  const l=this.ownListing(a,reqId(listingId));
  const next={title:l.title,priceMinor:l.priceMinor,active:l.active};
  if(input.title!==undefined)next.title=reqText(input.title,2,160);
  if(input.priceMinor!==undefined)
   next.priceMinor=reqInt(input.priceMinor,0,Number.MAX_SAFE_INTEGER);
  if(input.active!==undefined){
   if(typeof input.active!=="boolean")fail("VALIDATION");
   if(input.active&&this.ownVendor(a).status!=="approved")fail("VENDOR_SUSPENDED");
   next.active=input.active;
  }
  this.audit(a,"listing_updated",l.id,{});
  Object.assign(l,next);
  return this.listingView(l);
 }
 // ---- public storefront (step 528): approved + active only ----
 publicStorefront(actor,slug){
  const a=this.actor(actor);
  const s=typeof slug==="string"?slug.trim().toLowerCase():"";
  if(!SLUG_RE.test(s))fail("NOT_FOUND");
  const v=this.state.vendors.find(x=>x.tenantId===a.tenantId&&x.slug===s&&
   x.status==="approved");
  if(!v)fail("NOT_FOUND"); // suspended/pending/absent look the same
  return{storeName:v.storeName,slug:v.slug,description:v.description,
   categories:[...v.categories],
   listings:this.state.listings.filter(l=>l.tenantId===a.tenantId&&
     l.vendorId===v.id&&l.active).map(l=>this.listingView(l))};
 }
 // ---- order split preview: server prices, records nothing ----
 splitOrder(actor,input={}){
  const a=this.actor(actor);
  strict(input,["items"]);
  if(!Array.isArray(input.items)||input.items.length<1||input.items.length>100)
   fail("VALIDATION");
  const groups=new Map();let currency=null;
  for(const it of input.items){
   strict(it,["listingId","quantity"]);
   const listingId=reqId(it.listingId);
   const quantity=reqInt(it.quantity??1,1,1000);
   const l=this.state.listings.find(x=>x.id===listingId&&
     x.tenantId===a.tenantId&&x.active);
   if(!l)fail("LISTING_UNAVAILABLE");
   const v=this.state.vendors.find(x=>x.id===l.vendorId&&
     x.tenantId===a.tenantId&&x.status==="approved");
   if(!v)fail("LISTING_UNAVAILABLE");
   if(v.accountId===a.accountId)fail("SELF_PURCHASE");
   if(currency===null)currency=l.currency;
   else if(l.currency!==currency)fail("CURRENCY_MISMATCH");
   const lineMinor=l.priceMinor*quantity;
   if(!Number.isSafeInteger(lineMinor))fail("VALIDATION");
   if(!groups.has(v.id))groups.set(v.id,{vendorId:v.id,slug:v.slug,
    storeName:v.storeName,commissionBps:v.commissionBps,lines:[],subtotalMinor:0});
   const g=groups.get(v.id);
   g.lines.push({listingId:l.id,title:l.title,kind:l.kind,quantity,
    unitPriceMinor:l.priceMinor,lineMinor});
   g.subtotalMinor+=lineMinor;
  }
  const vendors=[...groups.values()].map(g=>{
   const commissionPreviewMinor=Math.floor(g.subtotalMinor*g.commissionBps/10000);
   return{...g,commissionPreviewMinor,
    netPreviewMinor:g.subtotalMinor-commissionPreviewMinor};
  });
  return{currency,vendors,
   totalMinor:vendors.reduce((s,g)=>s+g.subtotalMinor,0),
   recorded:false}; // a preview is not a sale and earns no commission
 }
 // ---- verified sale: the only path that creates commission ----
 async recordSale(actor,input={}){
  const a=this.actor(actor);
  if(a.role!=="internal_service")fail("FORBIDDEN");
  strict(input,["orderId"]);
  const orderId=reqId(input.orderId);
  if(!this.orderPort?.getOrder)fail("ORDER_UNAVAILABLE");
  const order=await this.orderPort.getOrder({tenantId:a.tenantId,orderId});
  if(!order||order.tenantId!==a.tenantId||order.orderId!==orderId)
   fail("ORDER_NOT_VERIFIED");
  const buyerId=reqId(order.buyerId);
  if(!PAID_ORDER_STATUSES.includes(order.status))fail("ORDER_NOT_VERIFIED");
  const currency=reqCurrency(order.currency);
  if(!Array.isArray(order.items)||order.items.length<1||order.items.length>100)
   fail("ORDER_MISMATCH");
  const items=order.items.map(it=>({listingId:reqId(it?.listingId),
   vendorId:reqId(it?.vendorId),quantity:reqInt(it?.quantity??1,1,1000),
   unitPriceMinor:reqInt(it?.unitPriceMinor,0,Number.MAX_SAFE_INTEGER)}));
  const totalMinor=items.reduce((s,i)=>s+i.unitPriceMinor*i.quantity,0);
  if(!Number.isSafeInteger(totalMinor)||order.totalMinor!==totalMinor||
     order.paidMinor!==totalMinor)fail("ORDER_MISMATCH");
  const fp=fingerprint({orderId,buyerId,currency,totalMinor,items,
   rates:order.commissionBpsByVendor??null});
  const existing=this.state.sales.filter(s=>s.tenantId===a.tenantId&&s.orderId===orderId);
  if(existing.length){
   if(existing[0].fingerprint!==fp)fail("CONFLICT");
   return{orderId,sales:existing.map(s=>this.saleView(s)),idempotent:true};
  }
  // Validate every vendor group before writing any of them.
  const byVendor=new Map();
  for(const it of items){
   const l=this.state.listings.find(x=>x.id===it.listingId&&
     x.tenantId===a.tenantId&&x.vendorId===it.vendorId);
   if(!l)fail("ORDER_MISMATCH");
   const v=this.state.vendors.find(x=>x.id===it.vendorId&&x.tenantId===a.tenantId);
   if(!v)fail("ORDER_MISMATCH");
   if(v.accountId===buyerId)fail("SELF_PURCHASE");
   if(!byVendor.has(v.id))byVendor.set(v.id,{vendor:v,items:[],grossMinor:0});
   const g=byVendor.get(v.id);
   g.items.push({...it,title:l.title,kind:l.kind,
    lineMinor:it.unitPriceMinor*it.quantity});
   g.grossMinor+=it.unitPriceMinor*it.quantity;
  }
  const sales=[...byVendor.values()].map(g=>{
   const rate=order.commissionBpsByVendor?.[g.vendor.id]??g.vendor.commissionBps;
   const commissionBps=reqInt(rate,0,MAX_COMMISSION_BPS);
   const commissionMinor=Math.floor(g.grossMinor*commissionBps/10000);
   return{id:randomUUID(),tenantId:a.tenantId,orderId,vendorId:g.vendor.id,
    buyerId,currency,grossMinor:g.grossMinor,commissionBps,commissionMinor,
    netMinor:g.grossMinor-commissionMinor,refundedMinor:0,
    commissionReversedMinor:0,items:g.items,fingerprint:fp};
  });
  this.guardCapacity();
  this.audit(a,"sale_recorded",orderId,
   {vendorCount:sales.length,grossMinor:totalMinor,currency});
  this.state.sales.push(...sales);
  return{orderId,sales:sales.map(s=>this.saleView(s)),idempotent:false};
 }
 listOwnOrders(actor){
  const a=this.actor(actor);
  const v=this.ownVendor(a);
  // Own sales only; buyer identity is not exposed to vendors.
  return this.state.sales.filter(s=>s.tenantId===a.tenantId&&s.vendorId===v.id)
   .map(s=>this.saleView(s));
 }
 // ---- verified refund: only the named vendor's sale moves ----
 async recordRefund(actor,input={}){
  const a=this.actor(actor);
  if(a.role!=="internal_service")fail("FORBIDDEN");
  strict(input,["refundId","orderId","vendorId"]);
  const refundId=reqId(input.refundId),orderId=reqId(input.orderId),
   vendorId=reqId(input.vendorId);
  if(!this.refundPort?.getRefund)fail("REFUND_UNAVAILABLE");
  const refund=await this.refundPort.getRefund(
   {tenantId:a.tenantId,refundId,orderId,vendorId});
  if(!refund||refund.tenantId!==a.tenantId||refund.refundId!==refundId||
     refund.orderId!==orderId||refund.vendorId!==vendorId||
     refund.status!=="verified")fail("REFUND_NOT_VERIFIED");
  const refundedMinor=reqInt(refund.refundedMinor,1,Number.MAX_SAFE_INTEGER);
  const fp=fingerprint({refundId,orderId,vendorId,refundedMinor,
   currency:refund.currency});
  const prior=this.state.refunds.find(r=>r.tenantId===a.tenantId&&r.refundId===refundId);
  if(prior){
   if(prior.fingerprint!==fp)fail("CONFLICT");
   return{...priorView(prior),idempotent:true};
  }
  const sale=this.state.sales.find(s=>s.tenantId===a.tenantId&&
   s.orderId===orderId&&s.vendorId===vendorId);
  if(!sale)fail("NOT_FOUND");
  if(refund.currency!==sale.currency)fail("ORDER_MISMATCH");
  const cumulative=sale.refundedMinor+refundedMinor;
  if(cumulative>sale.grossMinor)fail("VALIDATION");
  const totalReversed=sale.grossMinor===0?0:
   Math.floor(sale.commissionMinor*cumulative/sale.grossMinor);
  const commissionReversedMinor=totalReversed-sale.commissionReversedMinor;
  const record={id:randomUUID(),tenantId:a.tenantId,refundId,orderId,vendorId,
   currency:sale.currency,refundedMinor,commissionReversedMinor,
   netReversedMinor:refundedMinor-commissionReversedMinor,fingerprint:fp};
  this.guardCapacity();
  this.audit(a,"refund_recorded",refundId,{orderId,vendorId,refundedMinor});
  this.state.refunds.push(record);
  sale.refundedMinor=cumulative;
  sale.commissionReversedMinor=totalReversed;
  return{...priorView(record),idempotent:false};
 }
 // ---- balance: always recomputed from ledger rows ----
 balanceFor(tenantId,vendorId){
  const byCurrency=new Map();
  const row=c=>{if(!byCurrency.has(c))byCurrency.set(c,{currency:c,
   grossMinor:0,commissionMinor:0,refundedMinor:0,commissionReversedMinor:0,
   netEarnedMinor:0,paidOutMinor:0,reservedMinor:0,availableMinor:0});
   return byCurrency.get(c);};
  for(const s of this.state.sales)
   if(s.tenantId===tenantId&&s.vendorId===vendorId){
    const r=row(s.currency);r.grossMinor+=s.grossMinor;
    r.commissionMinor+=s.commissionMinor;r.netEarnedMinor+=s.netMinor;}
  for(const r0 of this.state.refunds)
   if(r0.tenantId===tenantId&&r0.vendorId===vendorId){
    const r=row(r0.currency);r.refundedMinor+=r0.refundedMinor;
    r.commissionReversedMinor+=r0.commissionReversedMinor;
    r.netEarnedMinor-=r0.netReversedMinor;}
  for(const p of this.state.payouts)
   if(p.tenantId===tenantId&&p.vendorId===vendorId){
    const r=row(p.currency);
    if(p.status==="paid")r.paidOutMinor+=p.amountMinor;
    else if(p.status==="processing")r.reservedMinor+=p.amountMinor;}
  for(const r of byCurrency.values())
   r.availableMinor=r.netEarnedMinor-r.paidOutMinor-r.reservedMinor;
  return[...byCurrency.values()];
 }
 ownBalance(actor){
  const a=this.actor(actor);
  const v=this.ownVendor(a);
  return{vendorId:v.id,status:v.status,balances:this.balanceFor(a.tenantId,v.id),
   payoutConnected:Boolean(this.payoutPort?.pay)};
 }
 adminVendorBalance(actor,vendorId){
  const a=this.actor(actor);
  if(!ADMINS.has(a.role))fail("FORBIDDEN");
  const v=this.vendorById(a,reqId(vendorId));
  return{vendorId:v.id,status:v.status,balances:this.balanceFor(a.tenantId,v.id)};
 }
 listOwnPayouts(actor){
  const a=this.actor(actor);
  const v=this.ownVendor(a);
  return this.state.payouts.filter(p=>p.tenantId===a.tenantId&&p.vendorId===v.id)
   .map(p=>this.payoutView(p));
 }
 // ---- payout: unbound port = honest block, nothing started ----
 async requestPayout(actor,input={}){
  const a=this.actor(actor);
  strict(input,["amountMinor","currency","idempotencyKey"]);
  const v=this.ownVendor(a,{mustBeApproved:true});
  const amountMinor=reqInt(input.amountMinor,1,Number.MAX_SAFE_INTEGER);
  const currency=reqCurrency(input.currency);
  const idempotencyKey=reqId(input.idempotencyKey);
  const fp=fingerprint({vendorId:v.id,amountMinor,currency});
  const prior=this.state.payouts.find(p=>p.tenantId===a.tenantId&&
   p.vendorId===v.id&&p.idempotencyKey===idempotencyKey);
  if(prior){
   if(prior.fingerprint!==fp)fail("CONFLICT");
   return{...this.payoutView(prior),idempotent:true};
  }
  if(!this.payoutPort?.pay)fail("PAYOUT_UNAVAILABLE");
  if(amountMinor<this.minPayoutMinor)fail("INSUFFICIENT_BALANCE");
  const bal=this.balanceFor(a.tenantId,v.id).find(b=>b.currency===currency);
  if(!bal||bal.availableMinor<amountMinor)fail("INSUFFICIENT_BALANCE");
  this.guardCapacity();
  const payout={id:randomUUID(),tenantId:a.tenantId,vendorId:v.id,
   amountMinor,currency,status:"processing",providerRef:null,
   idempotencyKey,fingerprint:fp};
  this.audit(a,"payout_requested",payout.id,{amountMinor,currency});
  // Reservation is visible before any await: concurrent payouts see it.
  this.state.payouts.push(payout);
  let out=null;
  try{out=await this.payoutPort.pay({tenantId:a.tenantId,vendorId:v.id,
    amountMinor,currency,idempotencyKey});}catch{out=null;}
  if(!out||out.status!=="paid"){
   payout.status="failed";
   try{this.audit(a,"payout_failed",payout.id,{amountMinor,currency});}catch{}
   fail("PAYOUT_FAILED");
  }
  // Money moved at the port; only claim paid once audit accepts it.
  // If audit refuses, status stays processing for reconciliation —
  // the balance stays reserved and nothing is double-spendable.
  try{this.audit(a,"payout_paid",payout.id,{amountMinor,currency});}
  catch{return{...this.payoutView(payout),idempotent:false};}
  payout.status="paid";
  payout.providerRef=typeof out.providerRef==="string"&&ID_RE.test(out.providerRef)
   ?out.providerRef:null;
  return{...this.payoutView(payout),idempotent:false};
 }
 // ---- audit: tenant-scoped for every role, bn/en ----
 listAudit(actor){
  const a=this.actor(actor);
  if(!ADMINS.has(a.role))fail("FORBIDDEN");
  const rows=this.state.audit.filter(x=>x.tenantId===a.tenantId)
   .map(x=>({...x,detail:{...x.detail},message:{...x.message}}));
  this.audit(a,"audit_read",null,{count:rows.length});
  return rows;
 }
}
function priorView(r){return{id:r.id,refundId:r.refundId,orderId:r.orderId,
 vendorId:r.vendorId,currency:r.currency,refundedMinor:r.refundedMinor,
 commissionReversedMinor:r.commissionReversedMinor,
 netReversedMinor:r.netReversedMinor};}
