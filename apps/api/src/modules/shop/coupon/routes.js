// Coupon API surface (step 473). Pure handler factory; shared wiring/
// OpenAPI are the Coordinator's — not claimed live until wired. Actor,
// tenant and role come from the host session argument only; body
// role/tenantId/buyerId/status are dropped by whitelists. Caller-sent
// amount fields are forwarded so the service rejects them loudly.
import {errorBody,CouponError} from "./errors.js";
import {screenForCouponList,screenForQuote} from "./screen.js";
export const COUPON_ROUTES=Object.freeze([
 "POST /api/coupons","GET /api/coupons",
 "POST /api/coupons/{id}/deactivate",
 "POST /api/checkout/apply-coupon",
 "POST /api/coupons/redeem","POST /api/coupons/refund",
 "GET /api/coupons/audit","GET /api/coupons/screen",
 "GET /api/checkout/coupon/screen"]);
const ID="([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const DEACT=new RegExp(`^/api/coupons/${ID}/deactivate$`);
const pick=(b,f)=>Object.fromEntries(f.filter(x=>b?.[x]!==undefined).map(x=>[x,b[x]]));
const FORBIDDEN=["priceMinor","unitPriceMinor","totalMinor","subtotalMinor",
 "discountMinor","discountPercent","eligibleMinor","price","total","discount"];
export function createCouponRoutes(service){
 return async function handle({method,path,actor,query={},body={}}={}){
  const locale=query.locale==="en"?"en":"bn";
  const clean=String(path??"").split("?")[0];
  const deact=clean.match(DEACT);
  const known=["/api/coupons","/api/checkout/apply-coupon","/api/coupons/redeem",
   "/api/coupons/refund","/api/coupons/audit","/api/coupons/screen",
   "/api/checkout/coupon/screen"].includes(clean)||Boolean(deact);
  try{
   if(method==="POST"&&clean==="/api/coupons")
    return{status:201,body:{data:service.createCoupon(actor,pick(body,
     ["code","kind","percent","amountMinor","currency","maxDiscountMinor",
      "minSubtotalMinor","productIds","categoryIds","maxRedemptions",
      "perBuyerLimit","bearer","platformSharePercent","startsAt","expiresAt",
      ...FORBIDDEN]))}};
   if(method==="GET"&&clean==="/api/coupons")
    return{status:200,body:{data:service.listCoupons(actor)}};
   if(method==="POST"&&deact)
    return{status:200,body:{data:service.deactivateCoupon(actor,deact[1])}};
   if(method==="POST"&&clean==="/api/checkout/apply-coupon")
    return{status:200,body:{data:await service.quote(actor,
     pick(body,["code","items",...FORBIDDEN]))}};
   if(method==="POST"&&clean==="/api/coupons/redeem")
    return{status:200,body:{data:await service.redeem(actor,
     pick(body,["orderId","code",...FORBIDDEN]))}};
   if(method==="POST"&&clean==="/api/coupons/refund")
    return{status:200,body:{data:service.recordRefund(actor,
     pick(body,["orderId","refundedMinor",...FORBIDDEN]))}};
   if(method==="GET"&&clean==="/api/coupons/audit")
    return{status:200,body:{data:service.listAudit(actor)}};
   if(method==="GET"&&clean==="/api/coupons/screen")
    return{status:200,body:{html:screenForCouponList(service.listCoupons(actor),locale)}};
   if(method==="GET"&&clean==="/api/checkout/coupon/screen")
    return{status:200,body:{html:screenForQuote(null,locale)}};
   if(known)return{status:405,body:errorBody("METHOD_NOT_ALLOWED")};
   return{status:404,body:errorBody("NOT_FOUND")};
  }catch(e){
   if(e instanceof CouponError)return{status:e.status,body:errorBody(e.code)};
   return{status:422,body:errorBody("VALIDATION")};
  }
 };
}
