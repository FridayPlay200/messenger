'use strict';

/* Local-first storage for Nest.
 *
 * The chat list, the open conversations and every message that has not reached the server yet
 * live in IndexedDB, not in localStorage. localStorage is synchronous, capped at ~5 MB and
 * serialises the entire snapshot on every save, which is why a large family chat used to
 * freeze the main thread on send. IndexedDB stores rows individually and survives the app
 * being killed mid-upload.
 *
 * Stores:
 *   users          profile rows, keyed by id
 *   chats          chat rows, keyed by id
 *   messages       message rows, keyed by id, indexed by chatId
 *   stories        story rows, keyed by id
 *   sticker_packs  sticker pack rows, keyed by id
 *   drafts         one draft per chat, keyed by chatId
 *   media_cache    blob metadata keyed by media id (the blob itself lives in Cache Storage)
 *   outbox_queue   messages waiting to be sent, keyed by clientId
 *
 * Everything is promise-based and every call resolves to a harmless value when IndexedDB is
 * missing (private browsing in an old WebView), so callers never need a feature test.
 */
(function () {
  var w = window;
  var DB_NAME = 'nest_local';
  var DB_VERSION = 1;
  var STORES = [
    'users',
    'chats',
    'messages',
    'stories',
    'sticker_packs',
    'drafts',
    'media_cache',
    'outbox_queue'
  ];

  var dbPromise = null;
  var broken = false;

  function openDb() {
    if (broken) return Promise.resolve(null);
    if (dbPromise) return dbPromise;
    if (!w.indexedDB) { broken = true; return Promise.resolve(null); }
    dbPromise = new Promise(function (resolve) {
      var req;
      try {
        req = w.indexedDB.open(DB_NAME, DB_VERSION);
      } catch (e) {
        broken = true;
        resolve(null);
        return;
      }
      req.onupgradeneeded = function (event) {
        var db = event.target.result;
        for (var i = 0; i < STORES.length; i += 1) {
          var name = STORES[i];
          if (db.objectStoreNames.contains(name)) continue;
          if (name === 'messages') {
            var store = db.createObjectStore('messages', { keyPath: 'id' });
            store.createIndex('chatId', 'chatId', { unique: false });
          } else if (name === 'drafts') {
            db.createObjectStore('drafts', { keyPath: 'chatId' });
          } else if (name === 'outbox_queue') {
            var outbox = db.createObjectStore('outbox_queue', { keyPath: 'clientId' });
            outbox.createIndex('chatId', 'chatId', { unique: false });
            outbox.createIndex('createdAt', 'createdAt', { unique: false });
          } else {
            db.createObjectStore(name, { keyPath: 'id' });
          }
        }
      };
      req.onsuccess = function () {
        var db = req.result;
        db.onversionchange = function () { try { db.close(); } catch (e) { /* ignore */ } };
        resolve(db);
      };
      req.onerror = function () { broken = true; resolve(null); };
      req.onblocked = function () { resolve(null); };
    });
    return dbPromise;
  }

  function tx(storeName, mode, run) {
    return openDb().then(function (db) {
      if (!db) return null;
      return new Promise(function (resolve) {
        var transaction;
        try {
          transaction = db.transaction(storeName, mode);
        } catch (e) {
          resolve(null);
          return;
        }
        var store = transaction.objectStore(storeName);
        var result;
        try {
          result = run(store, transaction);
        } catch (e) {
          resolve(null);
          return;
        }
        transaction.oncomplete = function () { resolve(result && result.value !== undefined ? result.value : result); };
        transaction.onerror = function () { resolve(null); };
        transaction.onabort = function () { resolve(null); };
      });
    });
  }

  function put(storeName, value) {
    return tx(storeName, 'readwrite', function (store) {
      store.put(value);
      return { value: value };
    });
  }

  function putAll(storeName, values) {
    if (!values || !values.length) return Promise.resolve(true);
    return tx(storeName, 'readwrite', function (store) {
      for (var i = 0; i < values.length; i += 1) store.put(values[i]);
      return { value: true };
    });
  }

  function get(storeName, key) {
    return openDb().then(function (db) {
      if (!db) return null;
      return new Promise(function (resolve) {
        var transaction;
        try { transaction = db.transaction(storeName, 'readonly'); }
        catch (e) { resolve(null); return; }
        var req = transaction.objectStore(storeName).get(key);
        req.onsuccess = function () { resolve(req.result === undefined ? null : req.result); };
        req.onerror = function () { resolve(null); };
      });
    });
  }

  function getAll(storeName) {
    return openDb().then(function (db) {
      if (!db) return [];
      return new Promise(function (resolve) {
        var transaction;
        try { transaction = db.transaction(storeName, 'readonly'); }
        catch (e) { resolve([]); return; }
        var req = transaction.objectStore(storeName).getAll();
        req.onsuccess = function () { resolve(req.result || []); };
        req.onerror = function () { resolve([]); };
      });
    });
  }

  function remove(storeName, key) {
    return tx(storeName, 'readwrite', function (store) {
      store.delete(key);
      return { value: true };
    });
  }

  function clear(storeName) {
    return tx(storeName, 'readwrite', function (store) {
      store.clear();
      return { value: true };
    });
  }

  /* Messages are read per conversation, newest last. The index makes that a range scan
     instead of loading every message the account ever received. */
  function messagesFor(chatId, limit) {
    return openDb().then(function (db) {
      if (!db) return [];
      return new Promise(function (resolve) {
        var out = [];
        var transaction;
        try {
          transaction = db.transaction('messages', 'readonly');
        } catch (e) { resolve([]); return; }
        var index = transaction.objectStore('messages').index('chatId');
        var req = index.openCursor(IDBKeyRange.only(Number(chatId)));
        req.onsuccess = function () {
          var cursor = req.result;
          if (!cursor) {
            /* `seq` is the server's total order and is what the chat renders by; createdAt
               can tie when two messages arrive in the same millisecond. */
            out.sort(function (a, b) {
              var as = a.seq == null ? 0 : a.seq;
              var bs = b.seq == null ? 0 : b.seq;
              if (as !== bs) return as - bs;
              return (a.createdAt || 0) - (b.createdAt || 0);
            });
            resolve(limit ? out.slice(-limit) : out);
            return;
          }
          out.push(cursor.value);
          cursor.continue();
        };
        req.onerror = function () { resolve(out); };
      });
    });
  }

  function replaceMessages(chatId, list) {
    var id = Number(chatId);
    return openDb().then(function (db) {
      if (!db) return false;
      return new Promise(function (resolve) {
        var transaction;
        try {
          transaction = db.transaction('messages', 'readwrite');
        } catch (e) { resolve(false); return; }
        var store = transaction.objectStore('messages');
        var index = store.index('chatId');
        var req = index.openCursor(IDBKeyRange.only(id));
        req.onsuccess = function () {
          var cursor = req.result;
          if (cursor) {
            cursor.delete();
            cursor.continue();
            return;
          }
          for (var i = 0; i < (list || []).length; i += 1) {
            var row = list[i];
            if (!row || row.id == null) continue;
            store.put(Object.assign({}, row, { chatId: id }));
          }
        };
        transaction.oncomplete = function () { resolve(true); };
        transaction.onerror = function () { resolve(false); };
        transaction.onabort = function () { resolve(false); };
      });
    });
  }

  /* ---------------------------------------------------------------- */
  /* outbox                                                           */
  /* ---------------------------------------------------------------- */
  /* A message is queued before the first attempt, not after a failure, so killing the app
     mid-request still leaves a copy that will be retried. The server deduplicates on
     clientId, so replaying an item that did arrive is safe. */
  function queueSend(item) {
    if (!item || !item.clientId) return Promise.resolve(false);
    var row = Object.assign({}, item, {
      clientId: String(item.clientId),
      createdAt: item.createdAt || Date.now(),
      attempts: item.attempts || 0
    });
    return put('outbox_queue', row).then(function (result) { return !!result; });
  }

  function pendingSends() {
    return getAll('outbox_queue').then(function (rows) {
      return (rows || []).sort(function (a, b) { return (a.createdAt || 0) - (b.createdAt || 0); });
    });
  }

  function markAttempt(clientId, error) {
    return get('outbox_queue', String(clientId)).then(function (row) {
      if (!row) return false;
      row.attempts = (row.attempts || 0) + 1;
      row.lastError = error || '';
      row.lastAttemptAt = Date.now();
      return put('outbox_queue', row);
    });
  }

  function dropSend(clientId) {
    return remove('outbox_queue', String(clientId));
  }

  function clearOutbox() {
    return clear('outbox_queue');
  }

  /* ---------------------------------------------------------------- */
  /* drafts, cache metadata                                           */
  /* ---------------------------------------------------------------- */
  function saveDraft(chatId, text) {
    var id = Number(chatId);
    if (!id) return Promise.resolve(false);
    if (!text) return remove('drafts', id);
    return put('drafts', { chatId: id, text: String(text), updatedAt: Date.now() });
  }

  function loadDraft(chatId) {
    return get('drafts', Number(chatId)).then(function (row) { return row ? row.text : ''; });
  }

  function rememberMedia(meta) {
    if (!meta || meta.id == null) return Promise.resolve(false);
    return put('media_cache', Object.assign({}, meta, { at: Date.now() }));
  }

  function wipe() {
    return openDb().then(function (db) {
      if (!db) return false;
      return Promise.all(STORES.map(function (name) { return clear(name); })).then(function () { return true; });
    });
  }

  w.NestDB = {
    open: openDb,
    put: put,
    putAll: putAll,
    get: get,
    getAll: getAll,
    remove: remove,
    clear: clear,
    messagesFor: messagesFor,
    replaceMessages: replaceMessages,
    queueSend: queueSend,
    pendingSends: pendingSends,
    markAttempt: markAttempt,
    dropSend: dropSend,
    clearOutbox: clearOutbox,
    saveDraft: saveDraft,
    loadDraft: loadDraft,
    rememberMedia: rememberMedia,
    wipe: wipe
  };
})();
