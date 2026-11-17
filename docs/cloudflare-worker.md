# نقل المتجر إلى Cloudflare Workers

الموقع بيصير **Worker واحد** على حساب Cloudflare جديد خاص بـ ECHOCORE:

- **الملفات الثابتة** (`dist/`) بتنخدم مباشرة من Cloudflare، بدون ما يشتغل أي كود، ومجانية.
- **سكربت صغير** ([`worker/index.js`](../worker/index.js)) بيشتغل بس على `/` و`/game/*` و`/sitemap.xml`:
  - لكل صفحة لعبة وباقة: عنوان ووصف وصورة مشاركة و canonical خاصين فيها، مع JSON-LD (Product وسعر حقيقي من Supabase). هيك جوجل وواتساب وتيليغرام بيشوفوا تفاصيل اللعبة بدون ما يشغّلوا JavaScript.
  - `sitemap.xml` حي، فيه كل لعبة فعّالة تلقائياً.
  - الألعاب أو الباقات اللي مش موجودة بترجع **404 حقيقي** مع `noindex`.
  - إذا Supabase وقع، الصفحة بتنفتح عادي بالشكل القديم.
- رؤوس الأمان والـ cache بملف [`public/_headers`](../public/_headers).

الإعدادات بـ [`wrangler.jsonc`](../wrangler.jsonc)، والنشر بـ [`.github/workflows/deploy-cloudflare.yml`](../.github/workflows/deploy-cloudflare.yml).

> **المتجر التاني ما بيتأثر:** هاد حساب Cloudflare منفصل، والنطاق `echocore412.com` بس هو اللي بينتقل.
> Supabase والـ Edge Functions وبوت تيليغرام والـ webhooks ما بيتغيّر فيهم شي، لأن النطاق ضل نفسه.

---

## 1. إنشاء الحساب وإضافة النطاق

1. افتح حساب جديد على [dash.cloudflare.com](https://dash.cloudflare.com).
2. **Add a domain** ← `echocore412.com` ← خطة **Free**.
3. Cloudflare بيستورد سجلات الـ DNS من GoDaddy. راجعها وتأكد إنه موجودين:
   - `www` → CNAME → `gh-zx.github.io` (هاد GitHub Pages الحالي، خليه لهلأ)
   - سجلات الـ apex: A → `185.199.108.153` / `109` / `110` / `111`
   - أي سجلات **MX / TXT** (إيميل، تحقق جوجل…) **لازم تضل**
   - احذف سجلات A الغريبة على الـ apex (`15.197…` / `3.33…`)، متل ما مذكور بـ [domain-dns.md](./domain-dns.md)
4. بـ **GoDaddy** ← Nameservers ← غيّرهم للاسمين اللي عطاك ياهم Cloudflare.
5. استنى لحتى يصير النطاق **Active** بـ Cloudflare (من دقائق لـ 24 ساعة). الموقع بيضل شغّال على GitHub Pages طول هالوقت.
6. **SSL/TLS** ← Overview ← **Full**، وفعّل **Always Use HTTPS** من Edge Certificates.

## 2. مفاتيح النشر

1. Cloudflare ← My Profile ← **API Tokens** ← Create Token ← قالب **Edit Cloudflare Workers**:
   - Account: حساب ECHOCORE
   - Zone: `echocore412.com`
2. انسخ **Account ID** من صفحة Workers & Pages (يمين الشاشة).
3. GitHub ← الريبو ← Settings ← **Secrets and variables → Actions** ← New repository secret:
   - `CLOUDFLARE_API_TOKEN`
   - `CLOUDFLARE_ACCOUNT_ID`

   (أسرار `VITE_*` الموجودة بتنستعمل متل ما هي.)

## 3. تجربة على رابط مؤقت (preview)

1. GitHub ← **Actions** ← **Deploy to Cloudflare** ← Run workflow ← `preview`.
2. افتح `https://echocore-store-preview.<اسم-حسابك>.workers.dev` وجرّب:
   - الرئيسية، صفحة لعبة، صفحة باقة، السلة
   - `…/sitemap.xml` لازم يطلع فيه كل الألعاب
   - `…/game/xyz` لازم يرجع صفحة "غير موجود"
3. تسجيل الدخول ممكن ما يزبط على رابط workers.dev، لأن Supabase Auth مضبوط على `www.echocore412.com`. هاد طبيعي، بيزبط بعد التحويل.

## 4. التحويل (دقيقة أو دقيقتين)

1. بـ Cloudflare ← DNS ← **احذف سجل `www`** (CNAME → `gh-zx.github.io`).
2. **فوراً** بعدها: Actions ← Deploy to Cloudflare ← Run workflow ← `production`.
   الـ Worker بيربط `www.echocore412.com` لحاله ويطلّع شهادة SSL.
3. الـ apex → www: Rules ← **Redirect Rules** ← Create rule:
   - If: Hostname equals `echocore412.com`
   - Then: Dynamic redirect ← `concat("https://www.echocore412.com", http.request.uri.path)` ← **301** ← Preserve query string ✔
   - سجلات A للـ apex لازم تكون **Proxied** (برتقالي) لحتى تشتغل القاعدة.
4. تأكد إنه `https://www.echocore412.com` شغّال، وإنه `https://echocore412.com/faq` بيحوّل لـ www.

## 5. بعد ما يشتغل

1. GitHub ← Settings ← Variables ← New variable: `CLOUDFLARE_DEPLOY` = `true`.
   من هون ورايح كل push على main بينشر على Cloudflare.
2. Actions ← **Deploy static content to Pages** ← ⋯ ← **Disable workflow**.
3. GitHub ← Settings ← Pages ← احذف الـ Custom domain.
4. **Google Search Console** ← Add property ← Domain `echocore412.com`. التحقق بسجل TXT، وCloudflare بيضيفه لحاله إذا وافقت.
   بعدين **Sitemaps** ← `https://www.echocore412.com/sitemap.xml`.
5. **Bing Webmaster Tools** ← Import from Google Search Console.
6. جرّب رابط لعبة بـ واتساب أو تيليغرام، لازم تطلع صورة اللعبة وسعرها.

## الرجوع لـ GitHub Pages (إذا صار شي)

1. Workers ← `echocore-store` ← Settings ← Domains ← احذف `www.echocore412.com`.
2. DNS ← رجّع `www` CNAME → `gh-zx.github.io` (**DNS only**، رمادي).
3. فعّل workflow **Deploy static content to Pages** وشغّله، ورجّع الـ Custom domain بإعدادات Pages.

## أوامر محلية

```bash
npm run build
npx wrangler@4 dev --port 8790      # يحتاج .dev.vars فيه SUPABASE_URL و SUPABASE_ANON_KEY
npx wrangler@4 deploy --dry-run --env production
```
