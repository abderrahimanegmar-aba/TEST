/**
 * Prumysl — SIFT.ma delivery connection (add next to admin-api.gs, in the main store's project AND in the pliers project:
 * each store has its own SIFT store, so each project gets its own key).
 *
 * Setup (once per project):
 *   Project Settings › Script properties › add  SIFT_API_KEY = <the key from app.sift.ma › Intégrations › Clés API>
 *   (the key is never written in these files nor sent to the panel).
 *   Then in the admin panel › التوصيل › « تفعيل التحديث التلقائي » registers the webhook with SIFT.
 *
 * Flow:
 *   • An order set to « مؤكد » in the panel is created in SIFT (customOrderNo = our order number, idempotent) and booked:
 *     the tracking number is saved in column Q « SIFT » and in the order's history.
 *   • SIFT sends shipment.status_changed to this script's /exec URL (?sift=<secret token>). Apps Script cannot read the
 *     request's signature header, so the message is only used as a hint: the script re-reads the shipment from SIFT's API
 *     with the key and only trusts that answer.
 *   • SIFT status → panel status: picked up / with the carrier → « تم الشحن », delivered → « تم التسليم »,
 *     returned → « مرتجع », cancelled → « ملغي ». Stock moves follow (stock-api.gs) as for any status change.
 *   • « مزامنة الآن » in the panel (or the optional 15-minute trigger, installSiftTrigger) catches anything missed.
 */

var SIFT_BASE = 'https://app.sift.ma/api/v1';
var SIFT_COL = 17; // Q
var SIFT_HEADER = 'SIFT';
var SIFT_LABELS = {
  draft: 'مسودة', pickup_requested: 'طلب الاستلام', pickup_scheduled: 'استلام مبرمج', out_for_pickup: 'في الطريق للاستلام',
  pickup_failed: 'فشل الاستلام', picked_up: 'تم الاستلام', at_sift_hub: 'في مستودع SIFT', ready_for_carrier: 'جاهز للناقل',
  on_hold_at_hub: 'متوقف في المستودع', handed_to_carrier: 'عند الناقل', in_transit: 'في الطريق', out_for_delivery: 'خرج للتوصيل',
  at_pickup_point: 'في نقطة الاستلام', no_answer: 'الزبون لا يجيب', unreachable: 'الهاتف غير متاح', attempt_failed: 'محاولة فاشلة',
  postponed: 'مؤجل', delivery_issue: 'مشكل في التوصيل', refused: 'رفض الاستلام', return_pending: 'إرجاع قيد الانتظار',
  returning_to_hub: 'في طريق الإرجاع', return_at_hub: 'الإرجاع في المستودع', return_scheduled: 'إرجاع مبرمج',
  return_out_for_delivery: 'الإرجاع في الطريق إليك', return_delivery_failed: 'فشل تسليم الإرجاع', return_handed_over: 'تم تسليم الإرجاع',
  delivered: 'تم التسليم', returned: 'مرتجع', cancelled: 'ملغى', lost: 'ضائع'
};
var SIFT_BEFORE_PICKUP = ['draft', 'pickup_requested', 'pickup_scheduled', 'out_for_pickup', 'pickup_failed'];
var SIFT_ACTIONS = ['sift_status', 'sift_setup', 'sift_sync', 'sift_push', 'sift_cities'];
/** SIFT's cities [latin name, arabic name] for the order forms (kept 6 hours). */
function siftCities_() {
  var cache = CacheService.getScriptCache();
  var c = cache.get('sift_cities');
  if (c) { try { return { ok: true, cities: JSON.parse(c) }; } catch (err) {} }
  if (!siftKey_()) return { ok: true, cities: [] };
  var res = siftFetch_('get', '/cities');
  if (!res.ok) return { ok: false, error: 'sift', message: siftErrText_(res.error, res.message) };
  var list = (Object.prototype.toString.call(res.data) === '[object Array]' ? res.data : (res.data && res.data.items) || [])
    .filter(function (x) { return x && x.name && x.active !== false; })
    .map(function (x) { return [String(x.name), String(x.nameAr || '')]; });
  try { cache.put('sift_cities', JSON.stringify(list), 21600); } catch (err) {}
  return { ok: true, cities: list };
}

function siftKey_() { return String(PropertiesService.getScriptProperties().getProperty('SIFT_API_KEY') || '').trim(); }

/** SIFT shipment status → panel status ('' = leave the panel status as it is). */
function siftPanelStatus_(st) {
  if (!st) return '';
  if (st === 'delivered') return 'تم التسليم';
  if (st === 'returned' || st === 'return_handed_over') return 'مرتجع';
  if (st === 'cancelled') return 'ملغي';
  if (st === 'lost') return '';
  if (SIFT_BEFORE_PICKUP.indexOf(st) >= 0) return '';
  return 'تم الشحن';
}

/** One call to SIFT's API. Returns { ok, status, data, error, message }. */
function siftFetch_(method, path, body, idem) {
  var key = siftKey_();
  if (!key) return { ok: false, error: 'SIFT_NO_KEY', message: 'مفتاح SIFT غير مُعدّ (SIFT_API_KEY في خصائص السكربت).' };
  var opt = { method: method, muteHttpExceptions: true, followRedirects: true, headers: { 'x-api-key': key, Accept: 'application/json' } };
  if (idem) opt.headers['Idempotency-Key'] = idem;
  if (body != null) { opt.contentType = 'application/json'; opt.payload = JSON.stringify(body); }
  var resp;
  try { resp = UrlFetchApp.fetch(SIFT_BASE + path, opt); } catch (err) { return { ok: false, error: 'SIFT_NETWORK', message: String(err && err.message || err) }; }
  var code = resp.getResponseCode();
  var text = resp.getContentText();
  var data = null;
  try { data = text ? JSON.parse(text) : null; } catch (err) { data = null; }
  if (code >= 200 && code < 300) return { ok: true, status: code, data: data };
  var e = data && (data.error || data) || {};
  var ecode = code === 401 ? 'HTTP_401' : code === 403 ? 'HTTP_403' : String(e.code || e.error || ('HTTP_' + code));
  return { ok: false, status: code, error: ecode, message: String(e.message || e.detail || e.title || text || '').slice(0, 300), data: data };
}

function siftState_(cell) {
  try { var s = JSON.parse(cell || '{}'); return s && typeof s === 'object' ? s : {}; } catch (err) { return {}; }
}

/** City for SIFT: the part before " - " / "," of the city column (it often holds "CITY - address"). */
function siftSplitCity_(text) {
  var t = String(text || '').replace(/\s+/g, ' ').trim();
  var m = t.split(/\s+-\s+|\s*[,،]\s*|\s*\/\s*/);
  return { city: (m[0] || t).trim(), address: t };
}

function siftRecipientPhone_(p) {
  var d = String(p || '').replace(/\D/g, '');
  if (d.length === 9 && /^[5-7]/.test(d)) d = '0' + d;
  return d;
}

/**
 * Creates (or finds, thanks to the idempotency key) the order in SIFT and books it.
 * r = order row (A..Q). Returns the new SIFT state object for column Q, plus a history note.
 */
function siftPushRow_(r) {
  var st = siftState_(r[SIFT_COL - 1]);
  var orderId = String(r[ADMIN_COL.id - 1] || '');
  var out = { state: st, note: '' };
  if (st.tracking) return out;                       // already booked
  var where = siftSplitCity_(r[2]);
  var qty = Math.max(1, parseInt(r[5], 10) || 1);
  var total = parseFloat(String(r[6] == null ? '' : r[6]).replace(',', '.')) || 0;
  var product = String(r[4] || '').trim() || 'طلب';
  var items = [{ name: product.slice(0, 200), quantity: qty }];
  if (adminSd_(r[ADMIN_COL.sd - 1], r[4]) && !ADMIN_SD_RE.test(product)) items.push({ name: 'بطاقة ذاكرة SD', quantity: qty });
  var body = {
    recipient: { name: String(r[1] || 'Client').trim().slice(0, 120) || 'Client', phone: siftRecipientPhone_(r[3]), address: where.address.slice(0, 500) || where.city, city: where.city.slice(0, 120) },
    description: items.map(function (x) { return x.name + (x.quantity > 1 ? ' × ' + x.quantity : ''); }).join(' + ').slice(0, 500),
    codAmountCents: Math.round(total * 100),
    customOrderNo: orderId,
    items: items
  };
  if (st.id) {
    // a draft is already in SIFT (e.g. refused for its city): send the corrected details before booking again
    var u = siftFetch_('patch', '/orders/' + encodeURIComponent(st.id), body);
    if (!u.ok && u.status !== 404 && siftCheckBusy_(st, out)) return out;
    if (!u.ok && u.status !== 404) {
      st.error = u.error; st.message = u.message; st.at = stockNowSafe_();
      out.note = 'SIFT: تعذّر تحديث الطلب هناك — ' + siftErrText_(u.error, u.message);
      return out;
    }
    if (!u.ok) { delete st.id; st.retry = (st.retry || 0) + 1; }   // gone from SIFT (deleted there): create it again below
  }
  if (!st.id) {
    var c = siftFetch_('post', '/orders', body, 'prumysl-' + adminPrefix_() + '-' + orderId + (st.retry ? '-' + st.retry : ''));
    if (!c.ok) {
      st.error = c.error; st.message = c.message; st.at = stockNowSafe_();
      out.note = 'SIFT: لم يُرسل الطلب — ' + siftErrText_(c.error, c.message);
      return out;
    }
    st.id = c.data.id; st.state = c.data.state; st.tracking = c.data.trackingNumber || '';
    delete st.error; delete st.message;
  }
  if (!st.tracking) {
    var b = siftFetch_('post', '/orders/bookings', { orderIds: [st.id] });
    var res = b.ok && b.data && b.data.results ? b.data.results[0] || {} : {};
    if (b.ok && (res.status === 'booked' || res.result === 'booked' || res.trackingNumber)) {
      st.tracking = res.trackingNumber || ''; st.state = 'booked';
    } else {
      st.error = String(res.errorCode || res.code || b.error || res.status || 'NOT_BOOKED');
      st.message = String(res.message || b.message || '');
      st.state = 'draft';
      if (siftCheckBusy_(st, out)) return out;
    }
  }
  st.at = stockNowSafe_();
  if (st.tracking) { delete st.error; delete st.message; out.note = 'أُرسل إلى SIFT — رقم التتبع ' + st.tracking; }
  else out.note = 'SIFT: الطلب أُنشئ لكن لم يُحجز بعد — ' + siftErrText_(st.error, st.message);
  out.state = st;
  return out;
}

/**
 * SIFT is still handing the order to the carrier (state « submitting »): the order is locked there for a moment.
 * That is not an error: mark it as being sent, the sync fills in the tracking number once it is booked.
 */
function siftCheckBusy_(st, out) {
  if (!st.id) return false;
  var g = siftFetch_('get', '/orders/' + encodeURIComponent(st.id));
  if (!g.ok || !g.data) return false;
  if (g.data.trackingNumber) {
    st.tracking = g.data.trackingNumber; st.state = g.data.state || 'booked';
    delete st.error; delete st.message; st.at = stockNowSafe_();
    out.note = 'أُرسل إلى SIFT — رقم التتبع ' + st.tracking; out.state = st;
    return true;
  }
  if (g.data.state !== 'submitting') return false;
  st.state = 'submitting'; delete st.error; delete st.message; st.at = stockNowSafe_();
  out.note = 'SIFT: قيد الإرسال إلى شركة التوصيل — سيظهر رقم التتبع تلقائياً';
  out.state = st;
  return true;
}

function siftErrText_(code, msg) {
  var map = {
    SIFT_NO_KEY: 'مفتاح SIFT غير مُعدّ', CITY_UNKNOWN: 'المدينة غير معروفة عند SIFT (صحّحها في الطلب أو في SIFT)',
    NO_ASSIGNMENT: 'لا يوجد ناقل لهذه المدينة', STOCK_SHORT: 'المخزون في SIFT غير كافٍ', ORDER_NOT_BOOKABLE: 'الطلب غير قابل للحجز',
    FORBIDDEN: 'المفتاح لا يملك الصلاحية', HTTP_401: 'مفتاح SIFT غير صحيح', HTTP_403: 'المفتاح لا يملك الصلاحية', SIFT_NETWORK: 'تعذّر الاتصال بـ SIFT',
    VALIDATION_ERROR: 'بيانات ناقصة أو غير صحيحة'
  };
  return (map[code] || code || 'خطأ') + (msg && !map[code] ? ' (' + String(msg).slice(0, 160) + ')' : '');
}
function stockNowSafe_() { return Utilities.formatDate(new Date(), ADMIN_TZ, 'dd/MM/yyyy HH:mm'); }

/**
 * Called by adminUpdate_ inside its lock when the panel changes an order's status.
 * Returns { cell, note } for column Q / the history, or null.
 */
function siftOrderHook_(r, status) {
  if (!siftKey_()) return null;
  var st = siftState_(r[SIFT_COL - 1]);
  if (status === 'مؤكد' && !st.tracking) {
    var p = siftPushRow_(r);
    return { cell: JSON.stringify(p.state), note: p.note, sift: p.state };
  }
  // cancelled in the panel before SIFT picked it up: cancel it in SIFT too
  if (status === 'ملغي' && st.id && (!st.status || SIFT_BEFORE_PICKUP.indexOf(st.status) >= 0) && st.state !== 'cancelled') {
    var c = siftFetch_('post', '/orders/' + encodeURIComponent(st.id) + '/cancellation', {});
    if (c.ok) { st.state = 'cancelled'; st.status = 'cancelled'; return { cell: JSON.stringify(st), note: 'أُلغي الطلب في SIFT أيضاً', sift: st }; }
    return { cell: JSON.stringify(st), note: 'SIFT: تعذّر إلغاء الطلب هناك — ' + siftErrText_(c.error, c.message) + ' (ألغه يدوياً في SIFT)', sift: st };
  }
  return null;
}

// ---------- status updates from SIFT ----------
/** Finds the order row for a SIFT order / shipment. */
function siftFindRow_(values, siftId, customNo) {
  for (var i = 0; i < values.length; i++) {
    if (customNo && String(values[i][ADMIN_COL.id - 1]).trim() === String(customNo)) return i;
    if (siftId && siftState_(values[i][SIFT_COL - 1]).id === siftId) return i;
  }
  return -1;
}

/** Applies a SIFT order (as returned by GET /orders or /shipments) to our sheet. Returns true when something changed. */
function siftApply_(sheet, values, o) {
  if (!o) return false;
  var ship = o.shipment || {};
  var i = siftFindRow_(values, o.id, o.customOrderNo);
  if (i < 0) return false;
  var r = values[i];
  var rowNumber = i + 2;
  var st = siftState_(r[SIFT_COL - 1]);
  var newSift = ship.status || (o.state === 'cancelled' ? 'cancelled' : st.status || '');
  var changed = false;
  if (!st.id && o.id) { st.id = o.id; changed = true; }
  if (o.trackingNumber && st.tracking !== o.trackingNumber) { st.tracking = o.trackingNumber; delete st.error; delete st.message; changed = true; }
  if (o.state && st.state !== o.state) { st.state = o.state; changed = true; }
  var hist = adminHist_(r[ADMIN_COL.hist - 1]);
  var at = stockNowSafe_();
  if (newSift && st.status !== newSift) {
    hist.push({ at: at, note: 'SIFT: ' + (SIFT_LABELS[newSift] || newSift) + (ship.rawStatusLabel ? ' — ' + ship.rawStatusLabel : '') });
    st.status = newSift; st.statusAt = ship.statusChangedAt || at; changed = true;
    delete st.error; delete st.message;
  }
  if (!changed) return false;
  // panel status follows SIFT (never back to « جديد » / « مؤكد »)
  var cur = adminStatus_(r[ADMIN_COL.status - 1]);
  var target = siftPanelStatus_(newSift);
  if (target && target !== cur && !(target === 'تم الشحن' && (cur === 'تم التسليم' || cur === 'مرتجع'))) {
    hist.push({ at: at, from: cur, to: target, by: 'sift' });
    r[ADMIN_COL.status - 1] = target;
    sheet.getRange(rowNumber, ADMIN_COL.status).setValue(target);
    if (typeof stockOrderHook_ === 'function') {
      var sk = stockOrderHook_(r, target, at);
      if (sk) {
        r[ADMIN_COL.stock - 1] = sk.cell;
        sheet.getRange(rowNumber, ADMIN_COL.stock).setValue(sk.cell);
        if (sk.note) hist.push({ at: at, note: sk.note });
      }
    }
  }
  if (hist.length > 60) hist = hist.slice(-60);
  r[SIFT_COL - 1] = JSON.stringify(st);
  r[ADMIN_COL.updated - 1] = at;
  r[ADMIN_COL.hist - 1] = JSON.stringify(hist);
  sheet.getRange(rowNumber, ADMIN_COL.updated, 1, 2).setValues([[at, r[ADMIN_COL.hist - 1]]]);
  sheet.getRange(rowNumber, SIFT_COL).setValue(r[SIFT_COL - 1]);
  return true;
}

/** Webhook from SIFT (POST …/exec?sift=<token>). The payload is only a hint: the order is re-read from SIFT's API. */
function siftWebhook_(e) {
  var token = String(PropertiesService.getScriptProperties().getProperty('SIFT_HOOK_TOKEN') || '');
  if (!token || !adminSafeEq_(String(e.parameter.sift || ''), token)) return jsonOut_({ ok: false });
  var d = {};
  try { d = JSON.parse(e.postData.contents || '{}') || {}; } catch (err) { d = {}; }
  var data = d.data || {};
  var hint = data.shipment || data.order || {};
  if (!hint.id && !hint.customOrderNo) return jsonOut_({ ok: true, ignored: true });
  var got = hint.id ? siftFetch_('get', '/orders/' + encodeURIComponent(hint.id)) : { ok: false };
  if (!got.ok) return jsonOut_({ ok: false, error: got.error });
  var sheet = adminSheet_();                      // before the lock: it may take the lock itself the first time
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return jsonOut_({ ok: false, error: 'busy' });
  try {
    var last = sheet.getLastRow();
    if (last <= 1) return jsonOut_({ ok: true });
    var values = sheet.getRange(2, 1, last - 1, ADMIN_TOTAL_COLS).getValues();
    var changed = siftApply_(sheet, values, got.data);
    return jsonOut_({ ok: true, changed: changed });
  } finally {
    lock.releaseLock();
  }
}

/** Reads every SIFT order changed since the last sync and applies it. */
function siftSync_(full) {
  var props = PropertiesService.getScriptProperties();
  var since = full ? '' : String(props.getProperty('SIFT_SYNC_FROM') || '');
  var started = new Date(Date.now() - 2 * 60000).toISOString();
  var items = [], cursor = '', pages = 0;
  do {
    // SIFT only accepts a plain date here (2026-11-27; a date-time is refused as « Invalid ISO date »):
    // ask from the day before the last sync, so no change is missed whatever the time zone
    var q = '?limit=100' + (since ? '&updatedFrom=' + new Date(Date.parse(since) - 86400000).toISOString().slice(0, 10) : '') + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
    var res = siftFetch_('get', '/orders' + q);
    if (!res.ok) return { ok: false, error: res.error, message: siftErrText_(res.error, res.message) };
    items = items.concat(res.data.items || []);
    cursor = res.data.nextCursor || '';
    pages++;
  } while (cursor && pages < 20);
  var sheet = adminSheet_();
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, error: 'busy' };
  var changed = 0;
  try {
    var last = sheet.getLastRow();
    if (last > 1) {
      var values = sheet.getRange(2, 1, last - 1, ADMIN_TOTAL_COLS).getValues();
      items.forEach(function (o) { if (siftApply_(sheet, values, o)) changed++; });
    }
    props.setProperty('SIFT_SYNC_FROM', started);
  } finally {
    lock.releaseLock();
  }
  return { ok: true, checked: items.length, changed: changed };
}

/** Optional: run once from the editor to also sync every 15 minutes (in case a webhook is missed). */
function installSiftTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'siftSyncTrigger') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('siftSyncTrigger').timeBased().everyMinutes(15).create();
  Logger.log('SIFT sync every 15 minutes: installed.');
}
function siftSyncTrigger() { siftSync_(false); }

// ---------- admin actions (panel › التوصيل) ----------
function siftApi_(d, auth) {
  var rt = retApi_(d, auth);   // returns (المرتجعات)
  if (rt) return rt;
  if (SIFT_ACTIONS.indexOf(d.action) < 0) return null;
  if (d.action === 'sift_cities') return siftCities_();   // order forms (permission checked in adminApi_)
  if (auth.role !== 'admin' && !(d.action === 'sift_push' && adminCan_(auth, 'orders'))) return { ok: false, error: 'forbidden' };
  var props = PropertiesService.getScriptProperties();
  if (d.action === 'sift_status') {
    var info = { ok: true, hasKey: !!siftKey_(), webhook: !!props.getProperty('SIFT_HOOK_ID'), lastSync: props.getProperty('SIFT_SYNC_FROM') || '' };
    if (info.hasKey) {
      var t = siftFetch_('get', '/orders?limit=1');
      info.connected = t.ok;
      if (!t.ok) info.message = siftErrText_(t.error, t.message);
    }
    return info;
  }
  if (d.action === 'sift_setup') {
    if (!siftKey_()) return { ok: false, error: 'sift', message: siftErrText_('SIFT_NO_KEY') };
    var url = ScriptApp.getService().getUrl();
    if (!url) return { ok: false, error: 'sift', message: 'افتح اللوحة عبر رابط النشر (exec) ثم أعد المحاولة.' };
    var token = props.getProperty('SIFT_HOOK_TOKEN');
    if (!token) { token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, ''); props.setProperty('SIFT_HOOK_TOKEN', token); }
    // remove every webhook that already points to this script (no duplicates), then register one
    var old = props.getProperty('SIFT_HOOK_ID');
    var existing = siftFetch_('get', '/webhook-endpoints');
    var list = existing.ok ? (Object.prototype.toString.call(existing.data) === '[object Array]' ? existing.data : (existing.data && (existing.data.items || existing.data.endpoints || existing.data.data)) || []) : [];
    var removed = 0;
    list.forEach(function (w) {
      var wid = w && (w.id || (w.endpoint && w.endpoint.id));
      var wurl = String(w && (w.url || (w.endpoint && w.endpoint.url)) || '');
      if (wid && (wurl.indexOf(url) === 0 || wid === old)) { if (siftFetch_('delete', '/webhook-endpoints/' + encodeURIComponent(wid)).ok) removed++; }
    });
    if (old && !list.length) siftFetch_('delete', '/webhook-endpoints/' + encodeURIComponent(old));
    var reg = siftFetch_('post', '/webhook-endpoints', { url: url + '?sift=' + token, eventTypes: ['shipment.created', 'shipment.status_changed', 'order.cancelled'], description: 'Prumysl admin panel (' + adminPrefix_() + ')' });
    if (!reg.ok) return { ok: false, error: 'sift', message: siftErrText_(reg.error, reg.message) };
    var newId = reg.data && ((reg.data.endpoint && reg.data.endpoint.id) || reg.data.id) || '';
    props.setProperty('SIFT_HOOK_ID', String(newId || 'registered'));
    return { ok: true, webhook: true, removed: removed };
  }
  if (d.action === 'sift_sync') {
    var s = siftSync_(!!d.full);
    return s.ok ? s : { ok: false, error: 'sift', message: s.message || s.error };
  }
  if (d.action === 'sift_push') {
    // retry sending one confirmed order (after fixing its city, phone…)
    var sheet = adminSheet_();
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(20000)) return { ok: false, error: 'busy' };
    try {
      var last = sheet.getLastRow();
      var values = last > 1 ? sheet.getRange(2, 1, last - 1, ADMIN_TOTAL_COLS).getValues() : [];
      var i = siftFindRow_(values, '', String(d.id || ''));
      if (i < 0) return { ok: false, error: 'not_found' };
      var r = values[i];
      var p = siftPushRow_(r);
      var hist = adminHist_(r[ADMIN_COL.hist - 1]);
      var at = stockNowSafe_();
      if (p.note) hist.push({ at: at, note: p.note });
      r[SIFT_COL - 1] = JSON.stringify(p.state);
      r[ADMIN_COL.updated - 1] = at;
      r[ADMIN_COL.hist - 1] = JSON.stringify(hist.slice(-60));
      sheet.getRange(i + 2, ADMIN_COL.updated, 1, 2).setValues([[at, r[ADMIN_COL.hist - 1]]]);
      sheet.getRange(i + 2, SIFT_COL).setValue(r[SIFT_COL - 1]);
      return { ok: true, order: adminRowToOrder_(r, i + 2) };
    } finally {
      lock.releaseLock();
    }
  }
  return null;
}

// ---------- returns (panel › المرتجعات): parcels on their way back, scanned when they arrive ----------
/*
 * The list = SIFT orders in a return state (refused, return_pending « Retour demandé », returning…, returned) of the
 * last 60 days — also the ones created by hand on SIFT's website — plus the sheet's orders set to « مرتجع ».
 * Scanning the parcel (its tracking number, or our order number) records it in the « Retours » tab
 * (date · who) and, for the main store, puts the items back into the depot (stock-api.gs › stockReturnIn_).
 * Until then a returned order stays out of the stock: returns count only once they are really back.
 */
var RET_SIFT = ['refused', 'return_pending', 'returning_to_hub', 'return_at_hub', 'return_scheduled', 'return_out_for_delivery',
  'return_delivery_failed', 'return_handed_over', 'returned'];
var RET_SHEET = 'Retours';
var RET_HEAD = ['Tracking', 'Order ID', 'Name', 'Phone', 'City', 'Product', 'Amount', 'SIFT status', 'Received at', 'By', 'Stock'];
var RET_ACTIONS = ['returns_list', 'return_receive', 'return_undo', 'returns_hide'];
// parcels taken off the list (« إخفاء »): their codes, so old returns already dealt with stop showing — they can still be scanned
function retHidden_() { try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('RET_HIDDEN') || '[]') || []; } catch (err) { return []; } }

function retNorm_(s) { return String(s == null ? '' : s).toUpperCase().replace(/[^A-Z0-9]/g, ''); }

function retSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(RET_SHEET);
  if (!sh) sh = ss.insertSheet(RET_SHEET);
  if (sh.getLastRow() < 1) sh.getRange(1, 1, 1, RET_HEAD.length).setValues([RET_HEAD]).setFontWeight('bold');
  else if (!String(sh.getRange(1, RET_HEAD.length).getValue() || '').trim()) sh.getRange(1, RET_HEAD.length).setValue(RET_HEAD[RET_HEAD.length - 1]).setFontWeight('bold');
  retFixDates_(sh);
  return sh;
}
/**
 * Once: the first version wrote « Received at » as text (01/12/2026 15:43), which Google Sheets read month-first
 * (12 January). Those cells are dates whose day and month are swapped: put them back.
 */
function retFixDates_(sh) {
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('RET_DATES_FIXED') === '1') return;
  var last = sh.getLastRow();
  if (last >= 2) {
    var rng = sh.getRange(2, 9, last - 1, 1);
    var vals = rng.getValues().map(function (r) {
      var v = r[0];
      if (!(v instanceof Date) || isNaN(v.getTime())) return [v];
      var p = Utilities.formatDate(v, ADMIN_TZ, 'dd/MM/yyyy HH:mm').match(/^(\d\d)\/(\d\d)\/(\d{4}) (\d\d):(\d\d)$/);
      if (!p || Number(p[1]) > 12) return [v];
      return [Utilities.parseDate(p[2] + '/' + p[1] + '/' + p[3] + ' ' + p[4] + ':' + p[5], ADMIN_TZ, 'dd/MM/yyyy HH:mm')];
    });
    rng.setValues(vals).setNumberFormat('dd/MM/yyyy HH:mm');
  }
  props.setProperty('RET_DATES_FIXED', '1');
}
/** Received parcels: { CODE: { row, at, by } } — keyed by tracking number and by order number. */
function retReceived_(sh) {
  var out = {};
  var last = sh.getLastRow();
  if (last < 2) return out;
  sh.getRange(2, 1, last - 1, RET_HEAD.length).getValues().forEach(function (r, i) {
    var e = { row: i + 2, at: r[8] instanceof Date ? Utilities.formatDate(r[8], ADMIN_TZ, 'dd/MM/yyyy HH:mm') : String(r[8] || ''), by: String(r[9] || ''), stock: String(r[10] || ''),
      data: { tracking: String(r[0] || ''), id: String(r[1] || ''), name: String(r[2] || ''), phone: String(r[3] || ''), city: String(r[4] || ''), product: String(r[5] || ''), total: Number(r[6]) || 0, label: String(r[7] || '') } };
    if (retNorm_(r[0])) out[retNorm_(r[0])] = e;
    if (retNorm_(r[1]) && !out[retNorm_(r[1])]) out[retNorm_(r[1])] = e;
  });
  return out;
}

/** SIFT orders in a return state, updated in the last 60 days (cached 2 minutes). */
function retSiftItems_(fresh) {
  if (!siftKey_()) return { items: [] };
  var cache = CacheService.getScriptCache();
  if (!fresh) { var c = cache.get('ret_sift'); if (c) { try { return JSON.parse(c); } catch (err) {} } }
  var since = new Date(Date.now() - 60 * 86400000).toISOString().slice(0, 10);
  var items = [], cursor = '', pages = 0;
  do {
    var res = siftFetch_('get', '/orders?limit=100&updatedFrom=' + since + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
    if (!res.ok) return { items: items, error: siftErrText_(res.error, res.message) };
    (res.data.items || []).forEach(function (o) {
      var ship = o.shipment || {};
      if (RET_SIFT.indexOf(ship.status || '') < 0) return;
      var rc = o.recipient || {};
      items.push({ siftId: o.id, tracking: o.trackingNumber || '', no: o.customOrderNo || '', name: rc.name || '', phone: rc.phone || '', city: rc.city || o.catalogCityName || '',
        product: o.description || (o.items || []).map(function (x) { return x.name + (x.quantity > 1 ? ' × ' + x.quantity : ''); }).join(' + '),
        items: (o.items || []).map(function (x) { return { name: x.name || '', qty: x.quantity || 1 }; }),
        total: Math.round(o.codAmountCents || 0) / 100, sift: ship.status, raw: ship.rawStatusLabel || '', at: ship.statusChangedAt || o.updatedAt || '' });
    });
    cursor = res.data.nextCursor || '';
    pages++;
  } while (cursor && pages < 30);
  var out = { items: items };
  try { cache.put('ret_sift', JSON.stringify(out), 120); } catch (err) {}
  return out;
}

/** The returns of this store: SIFT returns + sheet rows set to « مرتجع », each marked received or not. */
function retList_(fresh) {
  var sift = retSiftItems_(fresh);
  var sheet = adminSheet_();
  var last = sheet.getLastRow();
  var values = last > 1 ? sheet.getRange(2, 1, last - 1, ADMIN_TOTAL_COLS).getValues() : [];
  var byKey = {};
  values.forEach(function (r, i) {
    if (adminIsEmptyRow_(r)) return;
    var s = siftState_(r[SIFT_COL - 1]);
    [r[ADMIN_COL.id - 1], s.tracking, s.id].forEach(function (k) { if (retNorm_(k)) byKey[retNorm_(k)] = i; });
  });
  var rec = retReceived_(retSheet_());
  var hid = {}; retHidden_().forEach(function (k) { hid[k] = true; });
  var list = [], seen = {};
  function add(e, i) {
    if (i >= 0) {
      var r = values[i];
      seen[i] = true;
      e.id = String(r[ADMIN_COL.id - 1] || ''); e.row = i + 2; e.status = adminStatus_(r[ADMIN_COL.status - 1]);
      e.name = String(r[1] || '').trim() || e.name; e.phone = String(r[3] || '').trim() || e.phone; e.city = String(r[2] || '').trim() || e.city;
      e.product = String(r[4] || '').trim() || e.product; e.qty = Math.max(1, parseInt(r[5], 10) || 1);
      var t = parseFloat(String(r[6] == null ? '' : r[6]).replace(',', '.')); if (!isNaN(t)) e.total = t;
      e.linked = true;
    }
    var got = rec[retNorm_(e.tracking)] || rec[retNorm_(e.id)];
    e.received = got ? { at: got.at, by: got.by } : null;
    e.code = e.tracking || e.id || e.no || '';
    if (!e.received && (hid[retNorm_(e.tracking)] || hid[retNorm_(e.id)])) e.hidden = true;
    e.label = e.sift ? (SIFT_LABELS[e.sift] || e.sift) : '';
    list.push(e);
  }
  sift.items.forEach(function (it) {
    var hit = [it.no, it.tracking, it.siftId].map(retNorm_).filter(function (k) { return k && byKey[k] != null; })[0];
    add({ siftId: it.siftId, items: it.items, tracking: it.tracking, no: it.no, id: it.no, name: it.name, phone: it.phone, city: it.city, product: it.product, qty: 1, total: it.total,
      sift: it.sift, raw: it.raw, at: it.at, linked: false }, hit ? byKey[hit] : -1);
  });
  values.forEach(function (r, i) {
    if (seen[i] || adminIsEmptyRow_(r)) return;
    var s = siftState_(r[SIFT_COL - 1]);
    if (adminStatus_(r[ADMIN_COL.status - 1]) !== 'مرتجع' && RET_SIFT.indexOf(s.status) < 0) return;
    add({ siftId: s.id || '', tracking: s.tracking || '', sift: s.status || '', at: s.statusAt || adminFmt_(r[ADMIN_COL.updated - 1]) }, i);
  });
  // parcels received before SIFT listed them as a return: they are in « Retours », show them under « وصلت »
  var listed = {};
  list.forEach(function (e) { [e.tracking, e.id].forEach(function (k) { if (retNorm_(k)) listed[retNorm_(k)] = true; }); });
  var rows = {};
  Object.keys(rec).forEach(function (k) { rows[rec[k].row] = rec[k]; });
  Object.keys(rows).forEach(function (n) {
    var g = rows[n], x = g.data;
    if (listed[retNorm_(x.tracking)] || listed[retNorm_(x.id)]) return;
    list.push({ tracking: x.tracking, id: x.id, name: x.name, phone: x.phone, city: x.city, product: x.product, total: x.total, qty: 1,
      label: x.label, sift: '', code: x.tracking || x.id, received: { at: g.at, by: g.by }, early: true, linked: false });
  });
  return { list: list, siftError: sift.error || '' };
}

/**
 * A scanned parcel SIFT does not list as a return (yet): the scan means it is in our hands, so find it anyway —
 * among this store's orders (order number, SIFT tracking or id), then in this store's SIFT account.
 */
function retLookup_(code) {
  var c = retNorm_(code);
  if (!c) return null;
  var sheet = adminSheet_();
  var last = sheet.getLastRow();
  var values = last > 1 ? sheet.getRange(2, 1, last - 1, ADMIN_TOTAL_COLS).getValues() : [];
  var fromRow = function (i, base) {
    var r = values[i], s = siftState_(r[SIFT_COL - 1]);
    var e = base || {};
    e.tracking = e.tracking || s.tracking || ''; e.siftId = e.siftId || s.id || ''; e.sift = e.sift || s.status || '';
    e.id = String(r[ADMIN_COL.id - 1] || ''); e.row = i + 2; e.status = adminStatus_(r[ADMIN_COL.status - 1]);
    e.name = String(r[1] || '').trim() || e.name || ''; e.phone = String(r[3] || '').trim() || e.phone || ''; e.city = String(r[2] || '').trim() || e.city || '';
    e.product = String(r[4] || '').trim() || e.product || ''; e.qty = Math.max(1, parseInt(r[5], 10) || 1);
    var t = parseFloat(String(r[6] == null ? '' : r[6]).replace(',', '.')); e.total = isNaN(t) ? (e.total || 0) : t;
    e.linked = true;
    return e;
  };
  var rowOf = function (keys) {
    for (var i = 0; i < values.length; i++) {
      if (adminIsEmptyRow_(values[i])) continue;
      var s = siftState_(values[i][SIFT_COL - 1]);
      var own = [values[i][ADMIN_COL.id - 1], s.tracking, s.id].map(retNorm_);
      if (keys.some(function (k) { return k && own.indexOf(k) >= 0; })) return i;
    }
    return -1;
  };
  var e = null;
  var i = rowOf([c]);
  if (i >= 0) e = fromRow(i, {});
  else if (siftKey_()) {
    var res = siftFetch_('get', '/orders?limit=20&search=' + encodeURIComponent(code));
    var hit = res.ok ? ((res.data && res.data.items) || []).filter(function (o) { return [o.trackingNumber, o.customOrderNo, o.id].map(retNorm_).indexOf(c) >= 0; })[0] : null;
    if (hit) {
      var ship = hit.shipment || {}, rc = hit.recipient || {};
      e = { siftId: hit.id, tracking: hit.trackingNumber || '', no: hit.customOrderNo || '', id: hit.customOrderNo || '', name: rc.name || '', phone: rc.phone || '', city: rc.city || hit.catalogCityName || '',
        product: hit.description || (hit.items || []).map(function (x) { return x.name + (x.quantity > 1 ? ' × ' + x.quantity : ''); }).join(' + '),
        items: (hit.items || []).map(function (x) { return { name: x.name || '', qty: x.quantity || 1 }; }), qty: 1, total: Math.round(hit.codAmountCents || 0) / 100,
        sift: ship.status || hit.state || '', linked: false };
      var j = rowOf([hit.customOrderNo, hit.trackingNumber, hit.id].map(retNorm_));
      if (j >= 0) e = fromRow(j, e);
    }
  }
  if (!e) return null;
  e.code = e.tracking || e.id || e.no || '';
  e.label = e.sift ? (SIFT_LABELS[e.sift] || e.sift) : '';
  e.early = RET_SIFT.indexOf(e.sift) < 0;   // received before SIFT shows it as a return
  var rec = retReceived_(retSheet_());
  var got = rec[retNorm_(e.tracking)] || rec[retNorm_(e.id)];
  e.received = got ? { at: got.at, by: got.by } : null;
  return e;
}

function retFind_(list, code) {
  var c = retNorm_(code);
  if (!c) return null;
  return list.filter(function (e) { return retNorm_(e.tracking) === c || retNorm_(e.id) === c || retNorm_(e.no) === c || retNorm_(e.siftId) === c; })[0] || null;
}

function retReceive_(d, auth) {
  var who = auth && auth.role !== 'admin' ? auth.name : 'المدير';
  var e = retFind_(retList_(false).list, d.code) || retFind_(retList_(true).list, d.code) || retLookup_(d.code);
  if (!e) return { ok: false, error: 'ret_unknown' };
  if (e.received) return { ok: true, already: true, ret: e };
  var lock = adminLock_();
  if (!lock) return { ok: false, error: 'busy' };
  var at = Utilities.formatDate(new Date(), ADMIN_TZ, 'dd/MM/yyyy HH:mm');
  var stockNote = '';
  try {
    var sh = retSheet_();
    var rec = retReceived_(sh);
    if (rec[retNorm_(e.tracking)] || rec[retNorm_(e.id)]) return { ok: true, already: true, ret: e };
    var stockCell = '', need = null;
    if (!e.row) {
      // not an order of our sheet (created on SIFT's website): its items go into the shop
      var list = (e.items && e.items.length) ? e.items : [{ name: e.product, qty: e.qty || 1 }];
      if (typeof stockReturnAdd_ === 'function') { var ad = stockReturnAdd_(list, e.tracking || e.id); stockNote = ad.note; stockCell = JSON.stringify({ loc: 'shop', items: ad.items }); }
      else { need = list; stockCell = JSON.stringify({ loc: 'shop', via: 'main', list: list }); }
    }
    // the date goes in as a real date: typed as text, Google Sheets reads 01/12 month-first (12 January)
    sh.appendRow([e.tracking, e.id || '', e.name, e.phone, e.city, e.product, e.total, e.label || '', new Date(), who, stockCell]);
    sh.getRange(sh.getLastRow(), 9).setNumberFormat('dd/MM/yyyy HH:mm');
    if (e.row) {
      var sheet = adminSheet_();
      var r = sheet.getRange(e.row, 1, 1, ADMIN_TOTAL_COLS).getValues()[0];
      if (String(r[ADMIN_COL.id - 1]) === String(e.id)) {
        var hist = adminHist_(r[ADMIN_COL.hist - 1]);
        var cur = adminStatus_(r[ADMIN_COL.status - 1]);
        if (cur !== 'مرتجع') {
          hist.push({ at: at, from: cur, to: 'مرتجع', who: who });
          sheet.getRange(e.row, ADMIN_COL.status).setValue('مرتجع');
          e.status = 'مرتجع';
        }
        if (typeof stockReturnIn_ === 'function') {
          var sk = stockReturnIn_(r, at);
          if (sk) { if (sk.cell) sheet.getRange(e.row, ADMIN_COL.stock).setValue(sk.cell); stockNote = sk.note; }
        } else {
          // pliers store: no stock here — the panel adds it to the main store's shop (return_stock)
          need = [{ name: String(r[4] || ''), qty: Math.max(1, parseInt(r[5], 10) || 1) }].concat(adminSd_(r[ADMIN_COL.sd - 1], r[4]) && !ADMIN_SD_RE.test(String(r[4] || '')) ? [{ name: 'SD', qty: Math.max(1, parseInt(r[5], 10) || 1), sd: true }] : []);
          sh.getRange(sh.getLastRow(), RET_HEAD.length).setValue(JSON.stringify({ loc: 'shop', via: 'main', list: need }));
        }
        hist.push({ at: at, note: 'استُلم المرتجع في المستودع — ' + who + (stockNote ? ' · ' + stockNote : '') });
        sheet.getRange(e.row, ADMIN_COL.updated, 1, 2).setValues([[at, JSON.stringify(hist.slice(-50))]]);
      }
    }
  } finally {
    lock.releaseLock();
  }
  e.received = { at: at, by: who };
  return { ok: true, ret: e, stock: stockNote, needStock: need };
}

/** A parcel scanned by mistake: removes it from « Retours » and takes its items out of the depot again. */
function retUndo_(d, auth) {
  var who = auth && auth.role !== 'admin' ? auth.name : 'المدير';
  var c = retNorm_(d.code);
  if (!c) return { ok: false, error: 'ret_unknown' };
  var lock = adminLock_();
  if (!lock) return { ok: false, error: 'busy' };
  var stockNote = '', unStock = null;
  try {
    var sh = retSheet_();
    var got = retReceived_(sh)[c];
    if (!got) return { ok: false, error: 'ret_unknown' };
    var rr = sh.getRange(got.row, 1, 1, RET_HEAD.length).getValues()[0];
    sh.deleteRow(got.row);
    var sc = {}; try { sc = JSON.parse(String(rr[10] || '') || '{}') || {}; } catch (err) { sc = {}; }
    if (sc.via === 'main') unStock = sc.list || [];
    else if (sc.loc === 'shop' && (sc.items || []).length && typeof stockReturnMove_ === 'function') {
      var un = stockReturnMove_(sc.items, -1, String(rr[0] || rr[1] || ''), stockProducts_());
      if (un.length) stockNote = 'خُصم من المحل: ' + un.join('، ');
    }
    var id = String(rr[1] || '').trim();
    if (id) {
      var sheet = adminSheet_();
      var last = sheet.getLastRow();
      var col = last > 1 ? sheet.getRange(2, ADMIN_COL.id, last - 1, 1).getValues() : [];
      for (var i = 0; i < col.length; i++) {
        if (String(col[i][0]).trim() !== id) continue;
        var row = i + 2;
        var r = sheet.getRange(row, 1, 1, ADMIN_TOTAL_COLS).getValues()[0];
        var at = Utilities.formatDate(new Date(), ADMIN_TZ, 'dd/MM/yyyy HH:mm');
        if (typeof stockReturnUndo_ === 'function') {
          var sk = stockReturnUndo_(r, at);
          if (sk) { sheet.getRange(row, ADMIN_COL.stock).setValue(sk.cell); stockNote = sk.note; }
        }
        var hist = adminHist_(r[ADMIN_COL.hist - 1]);
        hist.push({ at: at, note: 'إلغاء استلام المرتجع — ' + who + (stockNote ? ' · ' + stockNote : '') });
        sheet.getRange(row, ADMIN_COL.updated, 1, 2).setValues([[at, JSON.stringify(hist.slice(-50))]]);
        break;
      }
    }
  } finally {
    lock.releaseLock();
  }
  return { ok: true, stock: stockNote, unStock: unStock };
}

/** « إخفاء »: the parcels still on the list (not scanned) stop showing. Admin only. */
function retHide_(d) {
  var codes = {};
  retHidden_().forEach(function (k) { codes[k] = true; });
  var n = 0;
  retList_(false).list.forEach(function (e) { if (e.received || e.hidden) return; var k = retNorm_(e.tracking || e.id); if (k && !codes[k]) { codes[k] = true; n++; } });
  if (d.show) { codes = {}; }
  PropertiesService.getScriptProperties().setProperty('RET_HIDDEN', JSON.stringify(Object.keys(codes).slice(-550)));   // stays under the 9 KB property limit
  return { ok: true, hidden: d.show ? 0 : n };
}

function retApi_(d, auth) {
  if (RET_ACTIONS.indexOf(d.action) < 0) return null;
  if (d.action === 'returns_list') { var l = retList_(!!d.fresh); return { ok: true, returns: l.list, siftError: l.siftError }; }
  if (d.action === 'return_receive') return retReceive_(d, auth);
  if (d.action === 'returns_hide') return auth && auth.role === 'admin' ? retHide_(d) : { ok: false, error: 'forbidden' };
  return retUndo_(d, auth);
}
