# تشغيل المشروع (ECHOCORE Store)

**الموقع المباشر:** https://www.echocore412.com

**فهرس الوثائق:** [docs/README.md](./docs/README.md) · **لصاحب المتجر:** [docs/for-owners.md](./docs/for-owners.md)

## المتطلبات

- Node.js 18+
- npm
- مشروع Supabase (انظر [SUPABASE_SETUP.ar.md](./SUPABASE_SETUP.ar.md))

---

## التشغيل محلياً

```bash
git clone https://github.com/GH-ZX/echocore-store.git
cd echocore-store
npm install
cp .env.example .env
```

أضف `VITE_SUPABASE_URL` و `VITE_SUPABASE_ANON_KEY` في `.env`.

```bash
npm run dev
```

افتح: http://localhost:5173

---

## قاعدة البيانات

شغّل ملفاً واحداً في Supabase SQL Editor:

**[supabase_echocore_full.sql](./supabase_echocore_full.sql)**

---

## البناء والمعاينة

```bash
npm run build
npm run preview
```

---

## النشر (GitHub Pages)

- الدفع إلى فرع `main` يفعّل `.github/workflows/deploy.yml`
- الناتج في `dist/` يُرفع تلقائياً
- النطاق: **www.echocore412.com** (عبر `VITE_SITE_DOMAIN` في أسرار GitHub)

### أسرار GitHub Actions المطلوبة

| السر | القيمة |
|------|--------|
| `VITE_SUPABASE_URL` | رابط مشروع Supabase |
| `VITE_SUPABASE_ANON_KEY` | مفتاح anon |
| `VITE_SITE_DOMAIN` | `www.echocore412.com` |
| `VITE_BASE_PATH` | `/` |

### Supabase Auth (إنتاج)

- Site URL: `https://www.echocore412.com`
- Redirect: `https://www.echocore412.com/login` و `https://www.echocore412.com/**`

### النطاق و DNS

الدليل الكامل (GoDaddy cleanup + Cloudflare اختياري):

👉 **[docs/domain-dns.md](./docs/domain-dns.md)**

- النطاق الأساسي: **www.echocore412.com**
- النقل لـ Cloudflare Workers (استضافة + SEO لكل صفحة): **[docs/cloudflare-worker.md](./docs/cloudflare-worker.md)**
- احذف سجلات A الزائدة على الـ apex (`15.197…` / `3.33…`) — تُفسد HTTPS على `echocore412.com`

### أسرار Edge (G2Bulk / Sam)

👉 **[docs/edge-secrets.md](./docs/edge-secrets.md)**

لا تضع مفاتيح API في الواجهة؛ Edge Secrets + RPC مقنّع فقط.

---

## أوامر مفيدة

| الأمر | الوصف |
|-------|--------|
| `npm run dev` | التطوير |
| `npm run build` | بناء الإنتاج |
| `npm run lint` | ESLint |
| `npm run preview` | معاينة `dist/` |

---

## إدارة المتجر

1. سجّل حساباً ثم `role = admin` في `profiles`
2. افتح `/dashboard`
3. الصور تُرفع إلى bucket `product-images` في Supabase

للتفاصيل: `vite.config.js` · `.github/workflows/deploy.yml` · [PROJECT_MAP.md](./PROJECT_MAP.md)