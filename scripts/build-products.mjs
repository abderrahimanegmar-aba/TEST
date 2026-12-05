/**
 * Prumysl — build product pages from simple product files.
 *
 *   products/<folder>/product.json   the texts, price and photo names (copy products/_example and fill it)
 *   products/<folder>/images/        the photos
 *
 *   node scripts/build-products.mjs            build every product
 *   node scripts/build-products.mjs my-cam     build one product
 *
 * Each product becomes a page at https://prumysl.cc/<slug>/ with the same design, order form, tracking
 * (Meta, TikTok, Google Ads) and thank-you page as Guard Corps. Orders go to the main store's Google Sheet.
 * Existing hand-made pages (moka, guard-corps, …) are never touched: a folder is only written when it was
 * made by this script (it holds .built-by-products).
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'products');
const BASE = path.join(ROOT, 'guard-corps');          // the design every new product page copies
const MARK = '.built-by-products';
const SITE = 'https://prumysl.cc';
const HOME_START = '<!-- products:auto:start -->';
const HOME_END = '<!-- products:auto:end -->';

// ---------- small helpers ----------
const read = (p) => fs.readFileSync(p, 'utf8');
const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// text with **bold** → HTML (everything else escaped)
const rich = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/\n/g, '<br>');
const plain = (s) => String(s == null ? '' : s).replace(/\*\*/g, '');
const js = (s) => JSON.stringify(String(s == null ? '' : s));
function between(text, start, end, label) {
  const a = text.indexOf(start);
  const b = a < 0 ? -1 : text.indexOf(end, a + start.length);
  if (a < 0 || b < 0) throw new Error('guard-corps/index.html changed: cannot find ' + label);
  return text.slice(a, b + end.length);
}
function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const f of fs.readdirSync(from)) {
    const s = path.join(from, f), d = path.join(to, f);
    if (fs.statSync(s).isDirectory()) copyDir(s, d); else fs.copyFileSync(s, d);
  }
}

// ---------- reading and checking a product file ----------
function load(folder) {
  const dir = path.join(SRC, folder);
  const file = path.join(dir, 'product.json');
  let p;
  try { p = JSON.parse(read(file)); }
  catch (e) { throw new Error(folder + '/product.json: ' + (e.code === 'ENOENT' ? 'missing' : 'not valid JSON — ' + e.message) + ' (check commas and quotes)'); }
  const err = [];
  const need = (v, label) => { if (v == null || String(v).trim() === '') err.push(label + ' is empty'); };
  need(p.slug, 'slug'); need(p.name, 'name'); need(p.price, 'price'); need(p.title, 'title'); need(p.description, 'description');
  need(p.headline, 'headline'); need(p.hero && p.hero.image, 'hero.image');
  if (p.slug && !/^[a-z0-9][a-z0-9-]{1,40}$/.test(p.slug)) err.push('slug: use small latin letters, numbers and - only (example: solar-cam-x)');
  if (p.price && !(Number(p.price) > 0)) err.push('price must be a number, like 799');
  if (p.oldPrice && !(Number(p.oldPrice) > Number(p.price))) err.push('oldPrice must be higher than price (or remove it)');
  const imgs = [p.hero && p.hero.image].concat((p.features && p.features.items || []).map((x) => x.image), (p.gallery || []).map((x) => x.image)).filter(Boolean);
  for (const im of imgs) if (!fs.existsSync(path.join(dir, 'images', im))) err.push('photo not found: images/' + im);
  if (!(p.features && (p.features.items || []).length)) err.push('features.items: add at least one feature');
  if (!(p.faq || []).length) err.push('faq: add at least one question');
  if (err.length) throw new Error(folder + '/product.json:\n  - ' + err.join('\n  - '));
  p.price = Number(p.price);
  p.sku = p.sku || p.slug.toUpperCase();
  p.unit = p.unit || ['قطعة', 'قطع'];
  p.dir = dir;
  return p;
}

// ---------- the product page ----------
function pageHtml(p, base) {
  const url = SITE + '/' + p.slug + '/';
  const img = url + 'images/' + p.hero.image;
  const price = p.price;
  const pixels = between(base, '    <script>\n    !function(f,b,e,v,n,t,s)', '    </style>', 'the tracking scripts and styles');
  const topOfBody = between(base, '    <a class="skip-link"', '    <main id="main-content">', 'the top bar and header');
  const footer = between(base, '    </main>', '    <script src="js/load-orders-backend.js"></script>', 'the footer');
  let script = between(base, '    <script>\n        const MOKA_TTQ_CONTENT_ID', '    </script>', 'the order script');
  // the order script: same tracking, this product's id, name, price and source
  script = script
    .split("'GUARD-CORPS-4G-TRIPLE'").join(js(p.sku).replace(/"/g, "'"))
    .split("'Prumysl Guard Corps'").join(js('Prumysl ' + plain(p.name)))
    .split("product: 'كاميرا Guard Corps',").join('product: ' + js(p.name) + ',\n                    source: ' + js(p.slug) + ',')
    .split("prumyslSetOrderPending('guard-corps')").join('prumyslSetOrderPending(' + js(p.slug) + ')')
    .split("'prumysl-guard-corps|'").join(js('prumysl-' + p.slug + '|'))
    .replace(/\b999\b/g, String(price));
  if (script.indexOf('source: ' + js(p.slug)) < 0 || /GUARD-CORPS-4G-TRIPLE|'guard-corps'|prumysl-guard-corps/.test(script)) throw new Error('guard-corps order script changed: update scripts/build-products.mjs');

  const ld = {
    '@context': 'https://schema.org',
    '@graph': [
      { '@type': 'Organization', '@id': SITE + '/#organization', name: 'Prumysl', url: SITE + '/', logo: { '@type': 'ImageObject', url: SITE + '/images/logo.svg' }, areaServed: { '@type': 'Country', name: 'Morocco' } },
      { '@type': 'WebPage', '@id': url + '#webpage', url: url, name: plain(p.title), description: plain(p.description), inLanguage: 'ar', about: { '@id': url + '#product' }, primaryImageOfPage: { '@type': 'ImageObject', url: img } },
      { '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Prumysl', item: SITE + '/' }, { '@type': 'ListItem', position: 2, name: plain(p.name), item: url }] },
      { '@type': 'Product', '@id': url + '#product', name: 'Prumysl ' + plain(p.name), description: plain(p.description), image: [img], brand: { '@type': 'Brand', name: 'Prumysl' }, sku: p.sku,
        offers: { '@type': 'Offer', url: url, priceCurrency: 'MAD', price: String(price), availability: 'https://schema.org/InStock', priceValidUntil: (new Date().getFullYear() + 1) + '-12-31', seller: { '@id': SITE + '/#organization' } } },
      { '@type': 'FAQPage', mainEntity: p.faq.map((f) => ({ '@type': 'Question', name: plain(f.q), acceptedAnswer: { '@type': 'Answer', text: plain(f.a) } })) }
    ]
  };
  const priceHtml = '<span class="price-highlight">' + price + ' درهم</span>';
  const oldHtml = p.oldPrice ? '\n                <span class="old-price-line">بدل <s>' + Number(p.oldPrice) + ' درهم</s></span>' : '';
  const form = (id, btn, reassure, ph) => `            <form class="order-form" id="${id}">
                <input type="hidden" name="connection_type" value="${esc(p.connection || '')}">
                <input type="hidden" name="product_offer" value="1_camera">

                <div class="desktop-form-row">
                <div class="form-group">
                    <label>الاسم الكامل</label>
                    <input type="text" name="name" placeholder="${ph[0]}">
                </div>
                <div class="form-group">
                    <label>المدينة</label>
                    <input type="text" name="city" placeholder="${ph[1]}">
                </div>
                </div>
                <div class="form-group">
                    <label>رقم الهاتف</label>
                    <input type="tel" name="phone" placeholder="رقم الهاتف" inputmode="numeric" maxlength="12" required>
                </div>

                <button type="submit" class="submit-btn">${btn}</button>

                <div class="reassure">
                    ${reassure}
                </div>
            </form>`;
  const cta = '            <div class="features-cta-wrap">\n                <a href="#order" class="submit-btn features-cta-btn">تأكيد الطلب الآن ✅ — الدفع عند الاستلام</a>\n            </div>';
  const yt = p.video ? String(p.video).match(/(?:youtu\.be\/|v=|embed\/|shorts\/)([\w-]{11})/) || (/^[\w-]{11}$/.test(p.video) ? [0, p.video] : null) : null;
  const reviews = (p.reviews || []).map((r) => `                <div class="review-card">
                    <div class="review-header">
                        <div class="user-info">
                            <div class="user-avatar">${esc(r.initials || String(r.name || '').trim().slice(0, 1))}</div>
                            <div><span class="review-name">${esc(r.name)}</span><span class="verified-badge">✓ زبون مؤكد</span></div>
                        </div>
                        <div class="stars">★★★★★</div>
                    </div>
                    <p class="review-text">"${rich(r.text)}"</p>
                </div>`).join('\n\n');

  return `<!DOCTYPE html>
<!-- Built by scripts/build-products.mjs from products/${esc(path.basename(p.dir))}/product.json — edit that file, not this one. -->
<html lang="ar" dir="rtl">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">

    <title>${esc(plain(p.title))}</title>

    <meta name="description" content="${esc(plain(p.description))}">
${p.keywords ? '    <meta name="keywords" content="' + esc(p.keywords) + '">\n' : ''}    <meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1">
    <meta name="author" content="Prumysl">
    <meta name="geo.region" content="MA">
    <meta name="geo.placename" content="Morocco">

    <link rel="canonical" href="${url}">
    <link rel="alternate" hreflang="ar" href="${url}">
    <link rel="alternate" hreflang="x-default" href="${url}">

    <link rel="preload" href="images/${esc(p.hero.image)}" as="image" fetchpriority="high">

    <meta property="og:title" content="${esc(plain(p.title))}">
    <meta property="og:description" content="${esc(plain(p.description))}">
    <meta property="og:type" content="website">
    <meta property="og:url" content="${url}">
    <meta property="og:image" content="${img}">
    <meta property="og:image:alt" content="${esc(plain(p.hero.alt || p.name))}">
    <meta property="og:locale" content="ar_MA">
    <meta property="og:site_name" content="Prumysl">

    <meta name="twitter:card" content="summary_large_image">
    <meta name="twitter:title" content="${esc(plain(p.title))}">
    <meta name="twitter:description" content="${esc(plain(p.description))}">
    <meta name="twitter:image" content="${img}">

    <meta name="theme-color" content="#202895">

    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800&display=swap" rel="stylesheet">
    <link rel="stylesheet" href="css/style.css">
    <link rel="stylesheet" href="css/brand.css">
    <link rel="stylesheet" href="css/desktop-landing.css">
    <link rel="stylesheet" href="../css/social-footer.css">

    <script type="application/ld+json">
${JSON.stringify(ld, null, 1).replace(/</g, '\\u003c')}
    </script>

${pixels}
    <style>.old-price-line { display: block; margin-top: 4px; color: #8b8fa8; font-size: .55em; font-weight: 600; }</style>
</head>
<body class="guard-corps-page">
${topOfBody}
    <div class="desktop-fold">
        <section class="hero-section">
        <a href="#order" aria-label="الانتقال إلى نموذج الطلب">
            <img src="images/${esc(p.hero.image)}" alt="${esc(plain(p.hero.alt || p.name))}" width="900" height="600" fetchpriority="high" decoding="async">
        </a>
    </section>

    <section class="order-section" id="order">
        <div class="container">
            <h1 class="order-title seo-main-heading">
                <span class="seo-h1-product">${rich(p.headline)}</span>
                <span class="seo-h1-cta">اطلب دابا بـ ${priceHtml} فقط</span>${oldHtml}
            </h1>
${p.subtitle ? '            <p class="order-subtitle">\n                ' + rich(p.subtitle) + '\n            </p>\n' : ''}
            <div class="urgency-box">
                <div class="line1">🔥 عرض اليوم: توصيل مجاني + الدفع عند الاستلام</div>
                <div class="line2">الكمية محدودة — أكّد طلبك دابا ✅</div>
                <div class="timer" id="offerTimer">⏳ العرض كيسالي ف: 10:00</div>
            </div>

${form('main-order-form', 'تأكيد الطلب الآن ✅ — الدفع عند الاستلام', '🤝 ماكاين حتى مخاطرة: كتخلّص غير ملي توصلك وتشوفها والتوصيل مجاني لجميع المدن.', ['الاسم الكامل', 'المدينة'])}
        </div>
    </section>
    </div>

    <section class="features-section">
        <div class="container">
            <div class="section-divider">
                <h2>${esc(p.features.title || ('لماذا تختار ' + plain(p.name) + '؟'))}</h2>
            </div>
${p.features.lead ? '\n            <p class="section-lead">\n                ' + rich(p.features.lead) + '\n            </p>\n' : ''}
            <div class="features-grid">
${p.features.items.map((f) => `                <div class="feature-box">
${f.image ? '                    <div class="feature-img"><img src="images/' + esc(f.image) + '" alt="' + esc(plain(f.title)) + '"></div>\n' : ''}                    <h3>${rich(f.title)}</h3>
                    <p>${rich(f.text)}</p>
                </div>`).join('\n\n')}
            </div>
${cta}
        </div>
    </section>
${yt ? `
    <section class="specs-section">
        <div class="container">
            <div class="short-video-wrap">
                <h3>شاهد ${esc(plain(p.name))} فيديو</h3>
                <div class="short-video-embed">
                    <iframe
                        src="https://www.youtube-nocookie.com/embed/${yt[1]}?rel=0&amp;modestbranding=1"
                        title="فيديو ${esc(plain(p.name))} — Prumysl"
                        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                        allowfullscreen
                        loading="lazy"
                        referrerpolicy="strict-origin-when-cross-origin"
                    ></iframe>
                </div>
            </div>
        </div>
    </section>
` : ''}${(p.specs || []).length ? `
    <section class="specs-section">
        <div class="container">
            <div class="section-divider"><h2>المواصفات التقنية</h2></div>
            <div class="specs-table-wrap">
                <table class="specs-table">
                    <tbody>
${p.specs.map((s) => '                        <tr><th scope="row">' + esc(s[0]) + '</th><td>' + rich(s[1]) + '</td></tr>').join('\n')}
                    </tbody>
                </table>
            </div>
        </div>
    </section>
` : ''}${reviews ? `
    <section class="reviews-section">
        <div class="container">
            <div class="section-divider">
                <h2>آراء زبنائنا في المغرب</h2>
            </div>

            <p class="section-lead">
                ناس بحالك جرّبوها… والنتيجة: <span class="accent-green">رضا وثقة</span> ✅
            </p>

            <div class="reviews-wrapper">
${reviews}
            </div>
        </div>
    </section>
` : ''}${(p.gallery || []).length ? `
    <section class="gallery-section">
        <div class="container">
            <div class="section-divider">
                <h2>معرض الصور</h2>
            </div>

            <p class="section-lead">
                ${rich(p.galleryLead || 'شوف الجودة بعينيك 👇 (صور حقيقية كتبيّن التفاصيل والوضوح)')}
            </p>

            <div class="gallery-grid">
${p.gallery.map((g) => '                <div class="gallery-item"><img src="images/' + esc(g.image) + '" alt="' + esc(plain(g.alt || p.name)) + '" loading="lazy" width="400" height="400"></div>').join('\n')}
            </div>
${cta}
        </div>
    </section>
` : ''}
    <section class="faq-section">
        <div class="container">
            <div class="section-divider">
                <h2>الأسئلة الشائعة</h2>
            </div>

${p.faq.map((f) => `            <div class="faq-item">
                <button type="button" class="faq-question" aria-expanded="false">${esc(plain(f.q))}</button>
                <div class="faq-answer">
                    ${rich(f.a)}
                </div>
            </div>`).join('\n\n')}
        </div>
    </section>

    <section class="retarget-section">
        <div class="container">
            <h2 class="order-title">اطلب دابا بـ ${priceHtml} فقط</h2>
            <p class="order-subtitle">
                ${rich(p.retarget || ('**' + plain(p.name) + '** — توصيل مجاني والدفع عند الاستلام.'))}
            </p>

${form('retarget-order-form', 'اطلب الآن ✅ — الدفع عند الاستلام', '✅ توصيل مجاني | ✅ تأكيد عبر الهاتف | ✅ كتخلّص ملي توصلك', ['أدخل اسمك هنا', 'مدينتك'])}
        </div>
    </section>

${footer}
${script}
    <script src="../js/social-footer.js" defer></script>
</body>
</html>
`;
}

// ---------- the thank-you page ----------
function thankYouHtml(p, base) {
  let t = base;
  const thumb = '../images/' + p.hero.image;
  t = t.replace(/<img id="productThumbImg" src="[^"]*" alt="[^"]*"/, '<img id="productThumbImg" src="' + esc(thumb) + '" alt="' + esc(plain(p.name)) + '"');
  t = t.split('>العودة لصفحة Guard Corps<').join('>العودة لصفحة المنتج<');
  const a = t.indexOf('        const SAQR_UNIT = 1999;'), b = t.indexOf('        function purchasePayload(');
  if (a < 0 || b < 0) throw new Error('guard-corps/thank-you/index.html changed: update scripts/build-products.mjs');
  const meta = { label: plain(p.name), contentId: p.sku, unit: p.price, back: '../', thumb: thumb, thumbAlt: plain(p.name), isSaqr: false, source: p.slug };
  t = t.slice(0, a) + `        // ${p.slug}: built by scripts/build-products.mjs
        const SAQR_UNIT = ${p.price};
        const GUARD_CORPS_UNIT = ${p.price};
        const PRODUCT_META = { ${js(p.slug)}: ${JSON.stringify(meta)} };

        function getParams() {
            return new URLSearchParams(window.location.search);
        }

        function formatPrice(n) {
            const num = parseInt(String(n).replace(/\\D/g, ''), 10);
            if (!num || Number.isNaN(num)) return '—';
            return num.toLocaleString('ar-MA') + ' درهم';
        }

        function resolveProduct() {
            return { key: ${js(p.slug)}, ...PRODUCT_META[${js(p.slug)}] };
        }

` + t.slice(b);
  t = t.replace(/const qtyUnit = \([\s\S]*?\n\s*: \(qtyNum === 1 \? ' كاميرا' : ' كاميرات'\);/, 'const qtyUnit = qtyNum === 1 ? ' + js(' ' + p.unit[0]) + ' : ' + js(' ' + (p.unit[1] || p.unit[0])) + ';');
  if (t.indexOf('const qtyUnit = qtyNum === 1') < 0) throw new Error('guard-corps/thank-you/index.html changed (quantity text): update scripts/build-products.mjs');
  return t.replace('<html lang="ar" dir="rtl">', '<!-- Built by scripts/build-products.mjs — edit products/' + esc(path.basename(p.dir)) + '/product.json, not this file. -->\n<html lang="ar" dir="rtl">');
}

// ---------- the homepage card ----------
function homeCard(p) {
  const h = p.home || {};
  return `                    <article class="product-card">
                        <a class="product-card__media" href="${p.slug}/">
                            <img src="${p.slug}/images/${esc(p.hero.image)}" alt="${esc(plain(p.hero.alt || p.name))}" width="400" height="300" loading="lazy" decoding="async">
                        </a>
                        <div class="product-card__body">
${h.tag ? '                            <span class="product-card__tag">' + esc(h.tag) + '</span>\n' : ''}                            <h3>${esc(plain(p.name))}</h3>
                            <p class="product-card__desc">${esc(plain(h.text || p.description)).slice(0, 160)}</p>
                            <div class="product-card__footer">
                                <div class="product-card__price">${p.price} <small>درهم</small></div>
                                <a class="product-card__cta" href="${p.slug}/">عرض التفاصيل</a>
                            </div>
                        </div>
                    </article>`;
}

// ---------- build ----------
function build(p, base, baseTy) {
  const out = path.join(ROOT, p.slug);
  if (fs.existsSync(out) && !fs.existsSync(path.join(out, MARK))) {
    throw new Error(p.slug + ': the folder /' + p.slug + '/ already exists and was not made by this script — choose another slug');
  }
  // everything is prepared first, so a problem never leaves a half-built page behind
  const page = pageHtml(p, base), ty = thankYouHtml(p, baseTy);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, MARK), 'Built from products/' + path.basename(p.dir) + '/product.json by scripts/build-products.mjs — do not edit by hand.\n');
  copyDir(path.join(BASE, 'css'), path.join(out, 'css'));
  copyDir(path.join(BASE, 'js'), path.join(out, 'js'));
  fs.mkdirSync(path.join(out, 'images'), { recursive: true });
  for (const f of ['logo.svg', 'whatsapp.png']) fs.copyFileSync(path.join(BASE, 'images', f), path.join(out, 'images', f));
  copyDir(path.join(p.dir, 'images'), path.join(out, 'images'));
  fs.copyFileSync(path.join(BASE, 'redirect.html'), path.join(out, 'redirect.html'));
  // the thank-you tracking knows the hand-made products by name: let it use this product's own key
  const tyc = path.join(out, 'js', 'thank-you-conversion.js');
  const tycSrc = read(tyc);
  const hook = 'if (!meta) return null;';
  if (tycSrc.indexOf(hook) < 0) throw new Error('guard-corps/js/thank-you-conversion.js changed: update scripts/build-products.mjs');
  fs.writeFileSync(tyc, tycSrc.replace(hook, hook + '\n        if (meta.source) return meta.source;   // products built by scripts/build-products.mjs'));
  fs.writeFileSync(path.join(out, 'index.html'), page);
  fs.mkdirSync(path.join(out, 'thank-you'), { recursive: true });
  fs.writeFileSync(path.join(out, 'thank-you', 'index.html'), ty);
}

function updateHome(products) {
  const file = path.join(ROOT, 'index.html');
  const home = read(file);
  const a = home.indexOf(HOME_START), b = home.indexOf(HOME_END);
  if (a < 0 || b < 0) { console.warn('! homepage: markers ' + HOME_START + ' not found — cards not added'); return; }
  const cards = products.filter((p) => p.home !== false).map(homeCard).join('\n\n');
  fs.writeFileSync(file, home.slice(0, a + HOME_START.length) + (cards ? '\n' + cards + '\n                    ' : '') + home.slice(b));
}

const only = process.argv[2];
if (!fs.existsSync(SRC)) { console.error('No products/ folder.'); process.exit(1); }
const base = read(path.join(BASE, 'index.html'));
const baseTy = read(path.join(BASE, 'thank-you', 'index.html'));
const folders = fs.readdirSync(SRC).filter((f) => !f.startsWith('_') && fs.statSync(path.join(SRC, f)).isDirectory());
const all = [], problems = [];
for (const f of folders) {
  try { all.push(load(f)); } catch (e) { problems.push(e.message); }
}
const slugs = {};
for (const p of all) { if (slugs[p.slug]) problems.push('two products use the slug "' + p.slug + '"'); slugs[p.slug] = 1; }
if (problems.length) { console.error('Nothing built — fix these first:\n\n' + problems.join('\n\n')); process.exit(1); }
const todo = only ? all.filter((p) => p.slug === only || path.basename(p.dir) === only) : all;
if (only && !todo.length) { console.error('No product "' + only + '" in products/.'); process.exit(1); }
for (const p of todo) {
  build(p, base, baseTy);
  console.log('✓ ' + p.name + ' → /' + p.slug + '/  (' + p.price + ' درهم)');
}
updateHome(all);
console.log('\nDone: ' + todo.length + ' page(s). Preview: npm run serve, then open http://localhost:8765/' + (todo[0] ? todo[0].slug + '/' : ''));
