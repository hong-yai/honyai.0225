/* =====================================================================
 * html2apk 自動狀態保存（app.json 的 autoRestore 為 true 時，編譯時自動加進每個頁面）
 *
 * 1. 自動記住：輸入框、勾選、下拉選單、捲動位置、最後停留的頁面
 *    App 被滑掉後再打開，會回到離開時的樣子。
 *    不想被記住的欄位，加上 data-no-save 屬性即可，例如 <input data-no-save>
 *
 * 2. 你自己用 localStorage.setItem() 存的資料，會同步備份到手機原生儲存區。
 *    就算 App 在剛寫入的幾秒內被滑掉、瀏覽器還沒把 localStorage 寫進手機，
 *    下次打開時也會從備份補回來。
 * ===================================================================== */
(function () {
  'use strict';
  if (window.__html2apkState) return;
  window.__html2apkState = true;

  var ls;
  try { ls = window.localStorage; ls.getItem('x'); } catch (e) { return; }
  var ss = window.sessionStorage;

  var NATIVE_PREFIX = 'ls:';
  // 「/」和「/index.html」是同一頁，統一成同一個名稱
  function normPath(p) { p = p || '/'; return /\/$/.test(p) ? p + 'index.html' : p; }
  var FORM_KEY = '__autoState:' + normPath(location.pathname);
  var LAST_PAGE_KEY = '__autoState:lastPage';
  var JUMPED_FLAG = '__autoState:jumped';
  var SYNCED_FLAG = '__autoState:synced';

  // ---------- 原生儲存（Capacitor Preferences 外掛）----------
  var cap = window.Capacitor;
  var hasNative = !!(cap && typeof cap.nativePromise === 'function' && cap.PluginHeaders &&
    cap.PluginHeaders.some(function (p) { return p && p.name === 'Preferences'; }));

  function native(method, options) {
    if (!hasNative) return Promise.resolve(null);
    try { return cap.nativePromise('Preferences', method, options || {}).catch(function () { return null; }); }
    catch (e) { return Promise.resolve(null); }
  }

  var origSet = Storage.prototype.setItem;
  var origRemove = Storage.prototype.removeItem;
  var origClear = Storage.prototype.clear;

  // 讀完原生備份之前，先不要寫進原生儲存區（避免用空資料蓋掉備份），排隊等一下
  var syncing = hasNative;
  var pending = [];
  function mirror(method, options) {
    if (syncing) pending.push([method, options]);
    else native(method, options);
  }

  if (hasNative) {
    Storage.prototype.setItem = function (k, v) {
      origSet.call(this, k, v);
      if (this === ls) mirror('set', { key: NATIVE_PREFIX + k, value: String(v) });
    };
    Storage.prototype.removeItem = function (k) {
      origRemove.call(this, k);
      if (this === ls) mirror('remove', { key: NATIVE_PREFIX + k });
    };
    Storage.prototype.clear = function () {
      var keys = [];
      if (this === ls) for (var i = 0; i < ls.length; i++) keys.push(ls.key(i));
      origClear.call(this);
      if (this === ls) keys.forEach(function (k) { mirror('remove', { key: NATIVE_PREFIX + k }); });
    };
  }

  // 啟動時：用原生備份補回 localStorage 遺失的寫入。
  // 回傳 Promise：true = 補了資料、正在重新載入；false = 可以繼續
  function syncFromNative() {
    if (!hasNative) return Promise.resolve(false);
    var work = native('keys').then(function (r) {
      var keys = ((r && r.keys) || []).filter(function (k) { return k.indexOf(NATIVE_PREFIX) === 0; });
      if (!keys.length) {
        // 第一次使用這個功能（例如從舊版 App 更新上來）：把現有資料備份到原生儲存區
        for (var i = 0; i < ls.length; i++) {
          var k = ls.key(i);
          native('set', { key: NATIVE_PREFIX + k, value: ls.getItem(k) });
        }
        return false;
      }
      return Promise.all(keys.map(function (nk) {
        return native('get', { key: nk }).then(function (g) { return [nk.slice(NATIVE_PREFIX.length), g ? g.value : null]; });
      })).then(function (pairs) {
        var changed = false;
        pairs.forEach(function (p) {
          if (p[1] != null && ls.getItem(p[0]) !== p[1]) { origSet.call(ls, p[0], p[1]); changed = true; }
        });
        if (changed && !ss.getItem(SYNCED_FLAG)) {
          ss.setItem(SYNCED_FLAG, '1');
          location.reload();          // 重新載入，讓你的程式讀到補回的資料（排隊中的寫入直接丟掉）
          return true;
        }
        return false;
      });
    });
    // 原生端沒回應就不要一直等（最多 2 秒）
    var timeout = new Promise(function (resolve) { setTimeout(function () { resolve(false); }, 2000); });
    return Promise.race([work, timeout]).then(function (reloading) {
      if (!reloading) {
        syncing = false;
        var q = pending; pending = [];
        q.forEach(function (op) { native(op[0], op[1]); });
      }
      return reloading;
    });
  }

  // ---------- 多頁網站：重新打開 App 時回到最後停留的頁面 ----------
  function isHome(p) { return /(^|\/)(index\.html?)?$/i.test(p.split(/[?#]/)[0]); }
  function jumpToLastPage() {
    var first = !ss.getItem(JUMPED_FLAG);
    ss.setItem(JUMPED_FLAG, '1');
    if (!first || !isHome(location.pathname)) return false;
    var last = ls.getItem(LAST_PAGE_KEY);
    if (last && !isHome(last) && normPath(last.split(/[?#]/)[0]) !== normPath(location.pathname)) {
      location.replace(last);
      return true;
    }
    return false;
  }

  // ---------- 表單欄位與捲動位置 ----------
  var restoring = false;
  var restored = false;     // 還原完成之前不存，避免把「還沒還原的空白畫面」存起來
  function fieldKey(el, i) {
    if (el.type === 'radio') return 'r:' + el.name + '=' + el.value;
    if (el.id) return '#' + el.id;
    if (el.name) return 'n:' + el.name;
    return 'i:' + i;
  }
  function fieldList() {
    return Array.prototype.filter.call(document.querySelectorAll('input, textarea, select'), function (el) {
      var t = (el.type || '').toLowerCase();
      return t !== 'password' && t !== 'file' && t !== 'hidden' && t !== 'submit' && t !== 'button' &&
        t !== 'reset' && t !== 'image' && !el.hasAttribute('data-no-save') && !el.closest('[data-no-save]');
    });
  }
  function saveNow() {
    if (restoring || syncing || !restored) return;
    var data = { f: {}, y: window.scrollY || 0 };
    fieldList().forEach(function (el, i) {
      if (el.type === 'checkbox' || el.type === 'radio') data.f[fieldKey(el, i)] = el.checked;
      else if (el.tagName === 'SELECT' && el.multiple) {
        data.f[fieldKey(el, i)] = Array.prototype.filter.call(el.options, function (o) { return o.selected; }).map(function (o) { return o.value; });
      } else data.f[fieldKey(el, i)] = el.value;
    });
    try {
      ls.setItem(FORM_KEY, JSON.stringify(data));
      ls.setItem(LAST_PAGE_KEY, normPath(location.pathname) + location.search + location.hash);
    } catch (e) { /* 空間不足等狀況，忽略 */ }
  }
  var timer = null;
  function saveSoon() { clearTimeout(timer); timer = setTimeout(saveNow, 250); }

  function restore() {
    var data = null;
    try { data = JSON.parse(ls.getItem(FORM_KEY)); } catch (e) { data = null; }
    if (data && data.f) {
      restoring = true;
      fieldList().forEach(function (el, i) {
        var v = data.f[fieldKey(el, i)];
        if (v === undefined) return;
        var evt = 'input';
        if (el.type === 'checkbox' || el.type === 'radio') { if (el.checked === v) return; el.checked = !!v; evt = 'change'; }
        else if (el.tagName === 'SELECT') {
          if (el.multiple && Array.isArray(v)) Array.prototype.forEach.call(el.options, function (o) { o.selected = v.indexOf(o.value) >= 0; });
          else { if (el.value === v) return; el.value = v; }
          evt = 'change';
        } else { if (el.value === v) return; el.value = v; }
        // 通知你原本的程式「值變了」，讓畫面跟著更新
        try { el.dispatchEvent(new Event(evt, { bubbles: true })); } catch (e) { /* ignore */ }
      });
      restoring = false;
    }
    restored = true;
    var y = data && data.y ? data.y : 0;
    if (y) {
      var scroll = function () { window.scrollTo(0, y); };
      scroll();
      if (document.readyState === 'complete') setTimeout(scroll, 50);
      else window.addEventListener('load', function () { setTimeout(scroll, 50); });
    }
    if (!data) saveNow();
  }

  // ---------- 啟動 ----------
  if (jumpToLastPage()) return;
  var domReady = new Promise(function (resolve) {
    // 等 DOM 好、而且你自己的程式先綁好事件，再還原
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { setTimeout(resolve, 0); });
    else setTimeout(resolve, 0);
  });
  Promise.all([syncFromNative(), domReady]).then(function (r) {
    if (!r[0]) restore();
  });
  document.addEventListener('input', saveSoon, true);
  document.addEventListener('change', saveSoon, true);
  window.addEventListener('scroll', saveSoon, { passive: true });
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') saveNow(); });
  window.addEventListener('pagehide', saveNow);
})();
