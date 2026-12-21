// ধাপ ৫২৮ QA: রুট ও পর্দার মিল, বাংলা-ইংরেজি, সৎ খালি অবস্থা।
import {test} from "node:test";
import assert from "node:assert/strict";
import {MultiVendorService} from "../service.js";
import {createMultiVendorRoutes,MULTI_VENDOR_ROUTES} from "../routes.js";
import {screenForStorefront,screenForSeller,screenForAdminQueue} from "../screen.js";

const admin={tenantId:"t1",accountId:"admin1",role:"marketplace_admin"};
const buyer={tenantId:"t1",accountId:"buyer1",role:"buyer"};
const sellerA={tenantId:"t1",accountId:"seller-a",role:"seller"};

async function setup(){
 const svc=new MultiVendorService();
 const handle=createMultiVendorRoutes(svc);
 const applied=await handle({method:"POST",path:"/sellers/apply",
  actor:sellerA,body:{storeName:"আলফা <script>",slug:"alpha-shop"}});
 const decided=await handle({method:"POST",
  path:`/admin/sellers/${applied.body.data.id}/decision`,actor:admin,
  body:{decision:"approve",commissionBps:1000,reasonCode:"verified_docs"}});
 const listing=await handle({method:"POST",path:"/seller/listings",
  actor:sellerA,body:{title:"পণ্য <b>এক</b>",kind:"physical",
   priceMinor:10000,currency:"BDT"}});
 return{svc,handle,vendor:decided.body.data.vendor,listing:listing.body.data};
}

test("রুট তালিকায় chunk-এর পাঁচটি প্রান্তবিন্দু আছে",()=>{
 for(const r of["POST /sellers/apply","GET /sellers/{slug}",
  "POST /seller/listings","GET /seller/orders",
  "POST /admin/sellers/{id}/decision"])
  assert.ok(MULTI_VENDOR_ROUTES.includes(r),r);
});

test("রুট দিয়ে আবেদন, অনুমোদন, পণ্য ও প্রকাশ্য দোকান চলে",async()=>{
 const {handle}=await setup();
 const store=await handle({method:"GET",path:"/sellers/alpha-shop",actor:buyer});
 assert.equal(store.status,200);
 assert.equal(store.body.data.listings.length,1);
 const orders=await handle({method:"GET",path:"/seller/orders",actor:sellerA});
 assert.deepEqual(orders.body.data,[]);
 const balance=await handle({method:"GET",path:"/seller/balance",actor:sellerA});
 assert.equal(balance.body.data.payoutConnected,false);
});

test("রুটের body দিয়ে ভূমিকা বা ভাড়াটে বদলানো যায় না",async()=>{
 const {handle}=await setup();
 const res=await handle({method:"POST",path:"/seller/listings",actor:buyer,
  body:{title:"ভুয়া পণ্য",kind:"digital",priceMinor:1,currency:"BDT",
   role:"seller",tenantId:"t2"}});
 assert.equal(res.status,422);
 assert.equal(res.body.error.code,"EXTRA_FIELD");
 assert.ok(res.body.error.message.bn.length>0);
 assert.ok(res.body.error.message.en.length>0);
});

test("পেআউট রুট port ছাড়া 503 দেয়, সাফল্য দেখায় না",async()=>{
 const {handle}=await setup();
 const res=await handle({method:"POST",path:"/seller/payouts",actor:sellerA,
  body:{amountMinor:1000,currency:"BDT",idempotencyKey:"pay1"}});
 assert.equal(res.status,503);
 assert.equal(res.body.error.code,"PAYOUT_UNAVAILABLE");
});

test("অজানা পথ 404, ভুল পদ্ধতি 405",async()=>{
 const {handle}=await setup();
 assert.equal((await handle({method:"GET",path:"/nope",actor:buyer})).status,404);
 assert.equal((await handle({method:"DELETE",path:"/seller/orders",
  actor:sellerA})).status,405);
});

test("দোকানের পর্দায় লেখা escape হয়, দুই ভাষায় label থাকে",async()=>{
 const {svc}=await setup();
 const store=svc.publicStorefront(buyer,"alpha-shop");
 const bn=screenForStorefront(store,"bn");
 assert.ok(bn.includes("&lt;script&gt;"));
 assert.ok(!bn.includes("<script>"));
 assert.ok(bn.includes("দাম"));
 assert.ok(screenForStorefront(store,"en").includes("Price"));
 assert.ok(bn.includes("min-height:44px"));
});

test("বিক্রেতার পর্দায় খালি অর্ডার সৎ খালি, পেআউট বন্ধ থাকলে তা লেখা থাকে",async()=>{
 const {svc,handle}=await setup();
 const res=await handle({method:"GET",path:"/seller/screen",actor:sellerA});
 assert.equal(res.status,200);
 assert.ok(res.body.html.includes("কোনো অর্ডার নেই।"));
 assert.ok(res.body.html.includes("পেআউটের ব্যবস্থা এখনো যুক্ত হয়নি।"));
 const en=screenForSeller(null,"en");
 assert.ok(en.includes("not an approved vendor"));
 assert.ok(screenForSeller(null,"bn").includes("অনুমোদিত বিক্রেতা নন"));
 assert.ok(svc);
});

test("পরিচালকের সারির পর্দা খালি হলে সৎ খালি দেখায়",()=>{
 assert.ok(screenForAdminQueue([],"bn").includes("কোনো আবেদন নেই।"));
 assert.ok(screenForAdminQueue([],"en").includes("No applications yet."));
});
