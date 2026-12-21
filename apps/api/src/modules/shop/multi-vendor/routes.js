// Multi-vendor API surface (step 528). Pure handler factory; shared
// wiring/OpenAPI are the Coordinator's — not claimed live until wired.
// Actor, tenant and role come from the host session argument only.
// Bodies are whitelisted per route AND strict-checked in the service,
// so tenantId/role/vendorId/commission/balance fields sent by a caller
// are rejected loudly instead of silently trusted or dropped.
import {errorBody,MultiVendorError} from "./errors.js";
import {screenForStorefront,screenForSeller,screenForAdminQueue} from "./screen.js";
export const MULTI_VENDOR_ROUTES=Object.freeze([
 "POST /sellers/apply","GET /sellers/me","GET /sellers/{slug}",
 "GET /sellers/{slug}/screen","POST /seller/listings","GET /seller/listings",
 "POST /seller/listings/{id}/update","GET /seller/orders","GET /seller/balance",
 "GET /seller/payouts","POST /seller/payouts","GET /seller/screen",
 "POST /marketplace/split","POST /internal/multi-vendor/sales",
 "POST /internal/multi-vendor/refunds","GET /admin/sellers/applications",
 "POST /admin/sellers/{id}/decision","GET /admin/sellers",
 "POST /admin/sellers/{id}/suspend","POST /admin/sellers/{id}/reinstate",
 "POST /admin/sellers/{id}/commission","GET /admin/sellers/{id}/balance",
 "GET /admin/sellers/screen","GET /admin/multi-vendor/audit"]);
const ID="([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const SLUG="([a-z0-9][a-z0-9-]{1,62}[a-z0-9])";
const RE={
 storefront:new RegExp(`^/sellers/${SLUG}$`),
 storefrontScreen:new RegExp(`^/sellers/${SLUG}/screen$`),
 listingUpdate:new RegExp(`^/seller/listings/${ID}/update$`),
 decision:new RegExp(`^/admin/sellers/${ID}/decision$`),
 suspend:new RegExp(`^/admin/sellers/${ID}/suspend$`),
 reinstate:new RegExp(`^/admin/sellers/${ID}/reinstate$`),
 commission:new RegExp(`^/admin/sellers/${ID}/commission$`),
 adminBalance:new RegExp(`^/admin/sellers/${ID}/balance$`),
};
const FIXED=new Set(["/sellers/apply","/sellers/me","/seller/listings",
 "/seller/orders","/seller/balance","/seller/payouts","/seller/screen",
 "/marketplace/split","/internal/multi-vendor/sales",
 "/internal/multi-vendor/refunds","/admin/sellers/applications",
 "/admin/sellers","/admin/sellers/screen","/admin/multi-vendor/audit"]);
export function createMultiVendorRoutes(service){
 return async function handle({method,path,actor,query={},body={}}={}){
  const locale=query.locale==="en"?"en":"bn";
  const clean=String(path??"").split("?")[0];
  const m=Object.fromEntries(Object.entries(RE)
   .map(([k,re])=>[k,clean.match(re)]));
  const known=FIXED.has(clean)||Object.values(m).some(Boolean);
  try{
   if(method==="POST"&&clean==="/sellers/apply")
    return{status:201,body:{data:service.apply(actor,body)}};
   if(method==="GET"&&clean==="/sellers/me")
    return{status:200,body:{data:service.myApplication(actor)}};
   if(method==="GET"&&m.storefrontScreen)
    return{status:200,body:{html:screenForStorefront(
     service.publicStorefront(actor,m.storefrontScreen[1]),locale)}};
   if(method==="GET"&&m.storefront)
    return{status:200,body:{data:service.publicStorefront(actor,m.storefront[1])}};
   if(method==="POST"&&clean==="/seller/listings")
    return{status:201,body:{data:service.createListing(actor,body)}};
   if(method==="GET"&&clean==="/seller/listings")
    return{status:200,body:{data:service.listOwnListings(actor)}};
   if(method==="POST"&&m.listingUpdate)
    return{status:200,body:{data:service.updateListing(actor,m.listingUpdate[1],body)}};
   if(method==="GET"&&clean==="/seller/orders")
    return{status:200,body:{data:service.listOwnOrders(actor)}};
   if(method==="GET"&&clean==="/seller/balance")
    return{status:200,body:{data:service.ownBalance(actor)}};
   if(method==="GET"&&clean==="/seller/payouts")
    return{status:200,body:{data:service.listOwnPayouts(actor)}};
   if(method==="POST"&&clean==="/seller/payouts")
    return{status:200,body:{data:await service.requestPayout(actor,body)}};
   if(method==="GET"&&clean==="/seller/screen"){
    const me=service.myApplication(actor);
    const data=me.vendor?{vendor:me.vendor,
     listings:service.listOwnListings(actor),
     orders:service.listOwnOrders(actor),
     balance:service.ownBalance(actor)}:null;
    return{status:200,body:{html:screenForSeller(data,locale)}};
   }
   if(method==="POST"&&clean==="/marketplace/split")
    return{status:200,body:{data:service.splitOrder(actor,body)}};
   if(method==="POST"&&clean==="/internal/multi-vendor/sales")
    return{status:200,body:{data:await service.recordSale(actor,body)}};
   if(method==="POST"&&clean==="/internal/multi-vendor/refunds")
    return{status:200,body:{data:await service.recordRefund(actor,body)}};
   if(method==="GET"&&clean==="/admin/sellers/applications")
    return{status:200,body:{data:service.listApplications(actor)}};
   if(method==="POST"&&m.decision)
    return{status:200,body:{data:service.decide(actor,m.decision[1],body)}};
   if(method==="GET"&&clean==="/admin/sellers")
    return{status:200,body:{data:service.listVendors(actor)}};
   if(method==="POST"&&m.suspend)
    return{status:200,body:{data:service.suspendVendor(actor,m.suspend[1],body)}};
   if(method==="POST"&&m.reinstate)
    return{status:200,body:{data:service.reinstateVendor(actor,m.reinstate[1],body)}};
   if(method==="POST"&&m.commission)
    return{status:200,body:{data:service.setCommission(actor,m.commission[1],body)}};
   if(method==="GET"&&m.adminBalance)
    return{status:200,body:{data:service.adminVendorBalance(actor,m.adminBalance[1])}};
   if(method==="GET"&&clean==="/admin/sellers/screen")
    return{status:200,body:{html:screenForAdminQueue(
     service.listApplications(actor),locale)}};
   if(method==="GET"&&clean==="/admin/multi-vendor/audit")
    return{status:200,body:{data:service.listAudit(actor)}};
   if(known)return{status:405,body:errorBody("METHOD_NOT_ALLOWED")};
   return{status:404,body:errorBody("NOT_FOUND")};
  }catch(e){
   if(e instanceof MultiVendorError)
    return{status:e.status,body:errorBody(e.code)};
   return{status:422,body:errorBody("VALIDATION")};
  }
 };
}
