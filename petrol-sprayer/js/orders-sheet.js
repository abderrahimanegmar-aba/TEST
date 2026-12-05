/**
 * Google Sheet + Admin panel order drop (no Firebase).
 * Sheet write is unchanged. Admin receives a parallel POST while the panel is running.
 */
(function (global) {
    var ORDERS_SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbwFR6sq_iWRbW47Nab2rwvyz43nva1BZdWiB_ZirRxXlQBz4LbWk83Vx1ej2ed2TYbC/exec';

    // Where the visitor came from — which platform (Instagram, Facebook, TikTok, Google…) and how (ad, bio / post,
    // search) — remembered 30 days on this browser and sent with the order: the admin panel shows it (« المصدر »).
    // Best results: ads carry utm_medium=paid (Meta: utm_source={{site_source_name}}&utm_medium=paid&utm_campaign={{campaign.name}}),
    // bio links carry ?src=ig-bio / fb-page / tt-bio.
    var AD_KEY = 'prumysl_ad_src';
    function readAd() {
        try {
            var v = JSON.parse(global.localStorage.getItem(AD_KEY) || 'null');
            return v && v.p && Date.now() - v.ts < 30 * 864e5 ? v : null;
        } catch (_) { return null; }
    }
    function detectVisit() {
        var q = new URLSearchParams(global.location.search || '');
        var us = String(q.get('utm_source') || '').toLowerCase();
        var um = String(q.get('utm_medium') || '').toLowerCase();
        var src = String(q.get('src') || '').toLowerCase();
        var ua = String((global.navigator && global.navigator.userAgent) || '');
        var ref = String((global.document && global.document.referrer) || '').toLowerCase();
        var host = ref.replace(/^https?:\/\//, '').split('/')[0];
        if (host && host.indexOf(global.location.hostname) !== -1) host = '';      // moving inside the site
        var tag = (src + ' ' + us).trim();
        // 1. the platform
        var p = '';
        if (/(^|[ _-])(ig|instagram)/.test(tag)) p = 'Instagram';
        else if (/(^|[ _-])(fb|facebook|meta|an)([ _-]|$)/.test(tag) || /^(fb|facebook|meta|an)/.test(tag)) p = 'Facebook';
        else if (/(^|[ _-])msg|messenger/.test(tag)) p = 'Messenger';
        else if (/tiktok|(^|[ _-])tt([ _-]|$)/.test(tag)) p = 'TikTok';
        else if (/google|adwords/.test(tag)) p = 'Google';
        else if (/whatsapp|(^|[ _-])wa([ _-]|$)/.test(tag)) p = 'WhatsApp';
        else if (/youtube|(^|[ _-])yt([ _-]|$)/.test(tag)) p = 'YouTube';
        else if (/snap/.test(tag)) p = 'Snapchat';
        else if (/Instagram/.test(ua)) p = 'Instagram';                              // in-app browsers
        else if (/FBAN|FBAV|FB_IAB|FB4A/.test(ua)) p = 'Facebook';
        else if (/musical_ly|BytedanceWebview|TikTok/i.test(ua)) p = 'TikTok';
        else if (/instagram/.test(host)) p = 'Instagram';
        else if (/facebook|fb\.|messenger/.test(host)) p = 'Facebook';
        else if (/tiktok/.test(host)) p = 'TikTok';
        else if (/google\./.test(host)) p = 'Google';
        else if (/whatsapp|wa\.me/.test(host)) p = 'WhatsApp';
        else if (q.get('ttclid')) p = 'TikTok';
        else if (q.get('gclid') || q.get('gbraid') || q.get('wbraid')) p = 'Google';
        else if (q.get('fbclid')) p = 'Facebook';
        else if (us) p = us.slice(0, 30);
        else if (host) p = host.replace(/^www\./, '').slice(0, 30);
        if (!p) return null;
        // 2. ad, or bio / post (organic)
        var paid = /paid|cpc|ppc|^ads?$|_ads?$|ads_|sponsored|boost/.test(um) || /^(fb|ig|an|msg)$/.test(us)
            || !!(q.get('ttclid') || q.get('gclid') || q.get('gbraid') || q.get('wbraid'));
        var kind;
        if (paid) kind = 'إعلان';
        else if (/bio|link_in_bio|linkinbio/.test(src + ' ' + um)) kind = 'البايو';
        else if (/story|stories/.test(src + ' ' + um)) kind = 'ستوري';
        else if (/post|reel|organic|social|page/.test(src + ' ' + um)) kind = 'منشور';
        else if ((p === 'Instagram' || p === 'Facebook') && q.get('fbclid')) kind = 'إعلان أو منشور';   // Meta marks both ad and post clicks: ads need utm_medium=paid to be told apart
        else if (p === 'Instagram') kind = 'البايو / منشور';
        else if (p === 'Facebook') kind = q.get('fbclid') ? 'إعلان أو منشور' : 'منشور / صفحة';
        else if (p === 'TikTok') kind = 'البايو / فيديو';
        else if (p === 'Google') kind = 'بحث';
        else kind = '';
        return { p: p + (kind ? ' · ' + kind : ''), c: String(q.get('utm_campaign') || '').slice(0, 60) };
    }
    (function captureVisit() {
        try {
            var v = detectVisit();
            if (!v) return;   // typed directly or moving inside the site: keep what is already known
            var old = readAd();
            // an ad click is not replaced by a later visit from the same platform's bio / post within the window
            if (old && / · إعلان$/.test(old.p) && v.p.indexOf(old.p.split(' · ')[0]) === 0 && !/ · إعلان$/.test(v.p)) return;
            global.localStorage.setItem(AD_KEY, JSON.stringify({ p: v.p, c: v.c, ts: Date.now() }));
        } catch (_) {}
    })();
    function adSource() {
        var v = readAd();
        return v ? v.p + (v.c ? ' / ' + v.c : '') : 'مباشر';
    }

    function detectSource() {
        try {
            var path = (global.location && global.location.pathname) || '';
            if (path.indexOf('moka-pro-max') !== -1) return 'moka-pro-max';
            if (path.indexOf('/moka') !== -1 || path.indexOf('MMPM') !== -1) return 'moka';
            if (path.indexOf('saqr') !== -1) return 'saqr';
            if (path.indexOf('guard') !== -1) return 'guard-corps';
            if (path.indexOf('projector') !== -1 || path.indexOf('Projector') !== -1) return 'projectors';
            return 'website';
        } catch (_) {
            return 'website';
        }
    }

    function normalizePhone(raw) {
        if (global.PrumyslPhone && global.PrumyslPhone.normalizeMoroccoPhone) {
            return global.PrumyslPhone.normalizeMoroccoPhone(raw);
        }
        var d = String(raw || '').replace(/\D/g, '');
        if (d.length === 12 && d.indexOf('212') === 0) d = '0' + d.slice(3);
        return /^0[67]\d{8}$/.test(d) ? d : '';
    }

    function defaultProduct(source) {
        var labels = {
            moka: 'كاميرا موكا',
            'moka-pro-max': 'موكا برو ماكس',
            saqr: 'كاميرا الصقر',
            'guard-corps': 'GUARD CORPS',
            projectors: 'بروجيكتور شمسي'
        };
        return labels[source] || 'طلب موقع';
    }

    function normalizeOrder(order) {
        var quantity = parseInt(order.quantity, 10);
        if (isNaN(quantity) || quantity < 1) quantity = 1;
        var priceRaw = order.price;
        var price = priceRaw === '' || priceRaw == null ? null : parseFloat(String(priceRaw).replace(',', '.'));
        if (price != null && isNaN(price)) price = null;
        var phone = normalizePhone(order.phone);
        var source = String(order.source || detectSource());
        var product = String(order.product || '').trim() || defaultProduct(source);
        return {
            name: String(order.name || '').trim(),
            city: String(order.city || '').trim(),
            phone: phone,
            product: product,
            quantity: quantity,
            price: price,
            status: 'new',
            source: source
        };
    }

    function adminOrdersUrl() {
        if (global.PRUMYSL_ADMIN_ORDERS_URL) return String(global.PRUMYSL_ADMIN_ORDERS_URL);
        // Local admin panel (npm run dev on Admin project)
        return 'http://localhost:5173/api/incoming-orders';
    }

    function submitOrderToAdmin(order) {
        var url = adminOrdersUrl();
        if (!url) return;

        var payload = {
            name: order.name || '',
            city: order.city || '',
            phone: order.phone || '',
            product: order.product || '',
            quantity: order.quantity != null ? order.quantity : '',
            price: order.price != null ? order.price : '',
            source: order.source || detectSource(),
            status: order.status || 'new',
            createdAt: new Date().toLocaleString('en-US', { hour12: false })
        };

        try {
            global.fetch(url, {
                method: 'POST',
                mode: 'cors',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
                keepalive: true
            }).then(function (res) {
                if (!res.ok) {
                    console.warn('[Prumysl] Admin order HTTP', res.status);
                    return;
                }
                console.info('[Prumysl] Order sent to admin panel');
            }).catch(function (err) {
                console.warn('[Prumysl] Admin panel unreachable (sheet still saved):', err && err.message ? err.message : err);
            });
        } catch (err) {
            console.warn('[Prumysl] Admin order failed:', err);
        }
    }

    function submitOrderToSheet(order) {
        var data = normalizeOrder(order || {});
        if (!data.phone) {
            console.warn('[Prumysl] Order skipped: phone must be 06/07 + 8 digits');
            return;
        }

        // 1) Google Sheet (unchanged)
        if (ORDERS_SCRIPT_URL) {
            var body = new URLSearchParams();
            body.set('name', data.name || '');
            body.set('city', data.city || '');
            body.set('phone', data.phone || '');
            body.set('product', data.product || '');
            body.set('quantity', String(data.quantity != null ? data.quantity : ''));
            body.set('price', String(data.price != null ? data.price : ''));
            body.set('source', (data.source || '') + ' · ' + adSource());
            global.fetch(ORDERS_SCRIPT_URL, {
                method: 'POST',
                mode: 'no-cors',
                body: body,
                keepalive: true
            }).catch(function () {});
        }

        // 2) Admin panel drop (direct — no Firebase)
        submitOrderToAdmin(data);
    }

    global.submitOrderToSheet = submitOrderToSheet;
    // Keep name for older form snippets; routes to sheet + admin only.
    global.submitOrderToFirebase = function (order) {
        submitOrderToSheet(order);
    };
})(typeof window !== 'undefined' ? window : this);
