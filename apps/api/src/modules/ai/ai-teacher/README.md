# AI শিক্ষক (ধাপ ৩৩১–৩৩৫)

পাঠ-প্রসঙ্গ-বাঁধা hint/explain, hint সিঁড়ি ১–৩, পরীক্ষায় hint-only, শিশু-নিরাপত্তা,
শিক্ষক তদারকি (flag-সারাংশ), quota/খরচ ছাদ, ভাড়াটে বিচ্ছিন্নতা, বাংলা+EN পর্দা-লেখা।
বিদ্যমান `../guardrails.js`/`../errors.js` import করা হয়, ছোঁয়া হয় না।
আসল provider/key নেই → `AI_TEACHER_PROVIDER_NOT_CONFIGURED` 503, ভুয়া উত্তর নয়।
নকশা: `docs/architecture/steps-0331-0335-ai-teacher-design.md`।
পরীক্ষা: `node --test tests/*.test.js` (১৫টি)। Route: spec-এর ৩টি + teacher-flags/admin-usage/parent-summary; lesson/exam host port, payload দাবি বাদ; অজানা বয়স অপ্রাপ্তবয়স্ক, অনুমান নয়; audit hook ব্যর্থ হলে rollback।
