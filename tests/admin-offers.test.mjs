import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

const rules = read('firestore.rules');
const firebaseJson = JSON.parse(read('firebase.json'));
const indexes = JSON.parse(read('firestore.indexes.json'));
const adminOffers = read('admin-offers.html');

// ---------------------------------------------------------------- static

test('firestore rules allow the offers collection group for admins', () => {
  // Collection-group queries are refused unless a `{path=**}` rule exists.
  assert.match(rules, /match \/\{path=\*\*\}\/offers\/\{offerId\}\s*\{/);
  const ruleBlock = rules.match(/match \/\{path=\*\*\}\/offers\/\{offerId\}\s*\{([\s\S]*?)\n    \}/);
  assert.ok(ruleBlock, 'expected the offers collection-group rule block');
  assert.match(ruleBlock[1], /allow read, create, update, delete: if isAdmin\(\);/);
});

test('firestore indexes ship a collection group index for offers', () => {
  assert.equal(firebaseJson.firestore.indexes, 'firestore.indexes.json');
  assert.ok(Array.isArray(indexes.indexes) && indexes.indexes.length > 0);
  const groupIndex = indexes.indexes.find(
    (index) => index.collectionGroup === 'offers' && index.queryScope === 'COLLECTION_GROUP'
  );
  assert.ok(groupIndex, 'expected a COLLECTION_GROUP index on offers');
  assert.ok(
    groupIndex.fields.some((field) => field.fieldPath === 'timestamp' && field.order === 'DESCENDING'),
    'expected the offers index to cover timestamp desc'
  );
});

test('admin offers page no longer hides rows behind a status `in` filter', () => {
  assert.match(adminOffers, /db\.collectionGroup\('offers'\)/);
  assert.doesNotMatch(adminOffers, /\.where\('status', 'in'/);
  assert.doesNotMatch(adminOffers, /Index build processing/);
  // Deep scan must stay unordered so no document is dropped for a missing
  // timestamp field and no composite index is required.
  assert.match(adminOffers, /db\.collectionGroup\('offers'\)\.limit\(SCAN_PAGE\)/);
});

test('admin offers page can approve, reject and reverse transactions', () => {
  assert.match(adminOffers, /async function approveOffer\(/);
  assert.match(adminOffers, /async function rejectOffer\(/);
  assert.match(adminOffers, /db\.runTransaction\(/);
  assert.match(adminOffers, /reviewedBy:/);
  assert.match(adminOffers, /rejectionReason:/);
  // Reversal must never push a wallet negative.
  assert.match(adminOffers, /Math\.max\(balance - reversed, 0\)/);
  // The UI gate stays in place.
  assert.match(adminOffers, /ADMIN_EMAILS/);
  assert.match(adminOffers, /beniwealth70@gmail\.com/);
});

test('admin offers page reports permission and index problems honestly', () => {
  assert.match(adminOffers, /classifyError/);
  assert.match(adminOffers, /permission-denied/);
  assert.match(adminOffers, /firestore\.indexes\.json/);
  assert.match(adminOffers, /match \/\{path=\*\*\}\/offers\/\{offerId\}/);
});

test('admin offers page coerces ids before string operations', () => {
  // `userId.substring()` on a numeric subId used to throw and kill the list.
  assert.doesNotMatch(adminOffers, /tx\.userId\.substring/);
  assert.match(adminOffers, /String\(data\.userId \|\| data\.uid \|\| data\.subId/);
});

test('offers and offer history no longer attempt anonymous sign-in', () => {
  for (const file of ['offers.html', 'offer-history.html']) {
    const html = read(file);
    assert.doesNotMatch(html, /auth\.signInAnonymously\(\)/, `${file} should gate on a real account`);
    assert.match(html, /href="login\.html"/);
    assert.match(html, /isAnonymous/);
  }
});

test('offer history surfaces read failures instead of pretending it is empty', () => {
  const history = read('offer-history.html');
  assert.match(history, /Promise\.allSettled/);
  assert.match(history, /function renderErrorState\(/);
  assert.match(history, /onclick="retryFetch\(\)"/);
  assert.doesNotMatch(history, /\.catch\(\(\) => \(\{ empty: true, docs: \[\] \}\)\)/);
});

test('offers page does not fake a timeout error for a healthy offerwall', () => {
  const offers = read('offers.html');
  assert.doesNotMatch(offers, /iframe\.contentWindow/);
  assert.match(offers, /iframe\.onerror/);
  assert.match(offers, /showSignInState/);
});

// ---------------------------------------------------------------- runtime

function mainScript(page) {
  const html = read(page);
  assert.ok(html.indexOf('<script src="js/offer-ledger.js"></script>') >= 0);
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/\bsrc\s*=/i.test(match[1] || '')) continue;
    if ((match[2] || '').includes('firebase.initializeApp')) return match[2];
  }
  throw new Error(`${page} main script not found`);
}

function makeDom() {
  const elements = new Map();

  const makeElement = (id) => {
    const classes = new Set();
    const listeners = {};
    let text = '';
    return {
      id,
      innerHTML: '',
      get textContent() { return text; },
      set textContent(value) {
        text = String(value);
        this.innerHTML = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
      },
      appendChild(child) { this.innerHTML += child.innerHTML; },
      value: '',
      checked: false,
      disabled: false,
      style: {},
      dataset: {},
      classList: {
        add: (name) => classes.add(name),
        remove: (name) => classes.delete(name),
        toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)),
        contains: (name) => classes.has(name)
      },
      addEventListener(type, handler) { listeners[type] = handler; },
      dispatch(type) { return listeners[type]({ preventDefault() {} }); },
      focus() {},
      querySelectorAll: () => [],
      _classes: classes
    };
  };

  const document = {
    hidden: false,
    addEventListener() {},
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, makeElement(id));
      return elements.get(id);
    },
    querySelectorAll: () => [],
    createElement: (tag) => makeElement(tag)
  };

  return { document, elements };
}

function makeHarness(offerDocs, userDocs, options = {}) {
  const { document, elements } = makeDom();
  const store = new Map(Object.entries(userDocs || {}));
  // The offer documents themselves exist in Firestore; the page's
  // transactions re-read them, so seed them into the fake store.
  for (const doc of offerDocs) store.set(doc.ref.path, { ...doc.data() });
  const requests = [];
  const refFor = (path) => ({
    path,
    collection: (name) => {
      const collection = `${path}/${name}`;
      const docs = name === 'offers' ? offerDocs : options.activities || [];
      return query(collection, docs.filter(doc => doc.ref.path.startsWith(`${collection}/`)));
    }
  });

  const makeSnapshot = (rows) => ({
    empty: rows.length === 0,
    size: rows.length,
    docs: rows,
    forEach(callback) {
      rows.forEach(callback);
    }
  });

  // Model independent Firestore queries. Only startAfter advances the cursor;
  // a newest-first probe must not advance the unordered scan (or vice versa).
  function query(path, rows, params = {}) {
    return {
      limit(count) { return query(path, rows, { ...params, count }); },
      startAfter(doc) { return query(path, rows, { ...params, after: doc.ref.path }); },
      orderBy(field) { return query(path, options.probeDocs || [], { ...params, field }); },
      where(field, op, value) {
        assert.equal(op, '==');
        return query(path, rows.filter(doc => doc.data()[field] === value), params);
      },
      async get({ source } = {}) {
        requests.push({ path, source, ...params });
        if (params.field && options.probeError) throw options.probeError;
        if (options.fail === path) throw Object.assign(new Error('Offline'), { code: 'unavailable' });
        const start = params.after ? rows.findIndex(doc => doc.ref.path === params.after) + 1 : 0;
        return makeSnapshot(rows.slice(start, start + params.count));
      }
    };
  }

  const db = {
    collectionGroup: (name) => query(name, offerDocs),
    collection: (name) => ({
      doc: (id) => refFor(`${name}/${id}`)
    }),
    doc: (path) => refFor(path),
    runTransaction: async (work) => {
      const transaction = {
        async get(ref) {
          const data = store.get(ref.path);
          return { exists: data !== undefined, data: () => ({ ...(data || {}) }) };
        },
        update(ref, patch) {
          store.set(ref.path, { ...(store.get(ref.path) || {}), ...patch });
        },
        set(ref, value) {
          store.set(ref.path, { ...value });
        }
      };
      return work(transaction);
    }
  };

  let authCallback = null;
  const firebase = {
    initializeApp() {},
    auth: () => ({
      onAuthStateChanged: (callback) => { authCallback = callback; },
      signOut: async () => {}
    }),
    firestore: Object.assign(() => db, {
      FieldValue: { serverTimestamp: () => 'SERVER_TS' }
    })
  };

  const context = vm.createContext({
    firebase,
    document,
    console: { log() {}, warn() {}, error() {} },
    setTimeout: (fn) => { fn(); return 0; },
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {},
    Date,
    Math,
    Number,
    String,
    Object,
    Array,
    JSON,
    parseFloat,
    isNaN,
    Set,
    Map,
    Promise
  });

  const page = options.history ? 'offer-history.html' : 'admin-offers.html';
  vm.runInContext(read('js/offer-ledger.js'), context, { filename: 'js/offer-ledger.js' });
  vm.runInContext(mainScript(page), context, { filename: page });

  return {
    context,
    elements,
    document,
    store,
    requests,
    signIn: (email, uid = 'admin-uid') => authCallback({ email, uid }),
    signOut: () => authCallback(null)
  };
}

const flush = async () => {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

function offerDoc({ uid, id, data, collection = 'offers' }) {
  return {
    id,
    ref: { path: `users/${uid}/${collection}/${id}`, parent: { parent: { id: uid } } },
    data: () => data
  };
}

const SAMPLE = [
  offerDoc({
    uid: 'userOneUid',
    id: 'offer-1',
    data: {
      offer_id: 'BT-1001',
      offer_name: 'Install app',
      username: 'alice',
      amount: 0.25,
      status: '1',
      timestamp: { toDate: () => new Date('2026-11-30T10:00:00Z') },
      ip: '102.89.1.1',
      country: 'NG'
    }
  }),
  offerDoc({
    uid: 'userTwoUid',
    id: 'offer-2',
    data: {
      offer_id: 'BT-1002',
      offer_name: 'Survey',
      username: 'bob',
      reward: '0.10',
      status: 'pending',
      createdAt: { toDate: () => new Date('2026-11-29T09:00:00Z') }
    }
  }),
  offerDoc({
    uid: 'userThreeUid',
    id: 'offer-3',
    data: {
      offer_id: 'BT-1003',
      offer_name: 'Sign up',
      username: 'carol',
      amount: 0.05,
      status: '2',
      // no timestamp at all: an orderBy query would have dropped this row
      country: 'NG'
    }
  })
];

test('admin offers page renders every row regardless of status or timestamp field', async () => {
  const harness = makeHarness(SAMPLE, {
    'users/userOneUid': { balance: 1, totalEarned: 1 },
    'users/userTwoUid': { balance: 0, totalEarned: 0 },
    'users/userThreeUid': { balance: 0.5, totalEarned: 0.5 }
  });

  harness.signIn('beniwealth70@gmail.com');
  await flush();

  const { elements, document: dom } = harness;
  assert.equal(dom.getElementById('accessDenied').classList.contains('show'), false);
  assert.equal(elements.get('statTotalTx').textContent, '3');
  assert.equal(elements.get('statPending').textContent, '1');
  assert.equal(elements.get('statRejected').textContent, '1');
  assert.equal(elements.get('scopeNote').textContent.includes('Deep scan complete'), true);

  const listHtml = elements.get('transactionList').innerHTML;
  assert.match(listHtml, /@alice/);
  assert.match(listHtml, /@bob/);
  assert.match(listHtml, /@carol/);
  assert.match(listHtml, /BT-1001/);
  assert.match(listHtml, /Reject &amp; refund/);
  assert.match(listHtml, /Approve/);
  // The credited value only counts completed rows: 0.25.
  assert.equal(elements.get('statTotalPaid').textContent, '$0.250000');
});

test('approving a pending offer credits the wallet in the same transaction', async () => {
  const harness = makeHarness(SAMPLE, {
    'users/userTwoUid': { balance: 2, totalEarned: 2 }
  });

  harness.signIn('baasituoppor01@gmail.com');
  await flush();

  await vm.runInContext(
    "approveOffer(rowIndex.get('users/userTwoUid/offers/offer-2'), true)",
    harness.context
  );

  const wallet = harness.store.get('users/userTwoUid');
  assert.equal(wallet.balance, 2.1);
  assert.equal(wallet.totalEarned, 2.1);

  const row = harness.store.get('users/userTwoUid/offers/offer-2');
  assert.equal(row.status, 'completed');
  assert.equal(row.credited, true);
  assert.equal(row.creditedAmount, 0.1);
  assert.equal(row.reviewedBy, 'baasituoppor01@gmail.com');
});

test('rejecting an offer reverses the reward but never below zero', async () => {
  const harness = makeHarness(SAMPLE, {
    'users/userOneUid': { balance: 0.05, totalEarned: 0.05 }
  });

  harness.signIn('beniwealth70@gmail.com');
  await flush();

  await vm.runInContext(
    "rejectOffer(rowIndex.get('users/userOneUid/offers/offer-1'), 'duplicate account', true)",
    harness.context
  );

  const wallet = harness.store.get('users/userOneUid');
  assert.equal(wallet.balance, 0, 'balance must clamp at zero, not go negative');

  const row = harness.store.get('users/userOneUid/offers/offer-1');
  assert.equal(row.status, 'rejected');
  assert.equal(row.refundedAmount, 0.05);
  assert.equal(row.rejectionReason, 'duplicate account');
});

test('approving twice is refused so a reward cannot be paid twice', async () => {
  const harness = makeHarness(SAMPLE, {
    'users/userTwoUid': { balance: 0, totalEarned: 0 }
  });

  harness.signIn('beniwealth70@gmail.com');
  await flush();

  await vm.runInContext("approveOffer(rowIndex.get('users/userTwoUid/offers/offer-2'), true)", harness.context);
  await assert.rejects(
    vm.runInContext("approveOffer(rowIndex.get('users/userTwoUid/offers/offer-2'), true)", harness.context),
    /already credited/i
  );
  assert.equal(harness.store.get('users/userTwoUid').balance, 0.1);
});

test('normalisation maps numeric and legacy statuses consistently', async () => {
  const harness = makeHarness([], {});
  harness.signIn('beniwealth70@gmail.com');
  await flush();

  const evaluate = (code) => vm.runInContext(code, harness.context);
  assert.equal(evaluate("normalizeStatus('1')"), 'completed');
  assert.equal(evaluate("normalizeStatus('approved')"), 'completed');
  assert.equal(evaluate("normalizeStatus(0)"), 'pending');
  assert.equal(evaluate("normalizeStatus('2')"), 'rejected');
  assert.equal(evaluate("normalizeStatus(undefined)"), 'pending');
  assert.equal(evaluate("pickAmount({ reward: '0.10' }).value"), 0.1);
  assert.equal(evaluate("pickAmount({ amount: '$1,200' }).value"), 1200);
  assert.equal(evaluate("formatMoney(0.1)"), '$0.100000');
});

test('filtering and searching narrow the visible rows', async () => {
  const harness = makeHarness(SAMPLE, {
    'users/userOneUid': { balance: 1 },
    'users/userTwoUid': { balance: 0 },
    'users/userThreeUid': { balance: 0.5 }
  });

  harness.signIn('beniwealth70@gmail.com');
  await flush();

  vm.runInContext("setFilter('pending')", harness.context);
  assert.equal(harness.elements.get('txCount').textContent, '1 record');
  assert.match(harness.elements.get('transactionList').innerHTML, /@bob/);
  assert.doesNotMatch(harness.elements.get('transactionList').innerHTML, /@alice/);

  vm.runInContext("setFilter('all')", harness.context);
  vm.runInContext("searchQuery = 'carol'; render();", harness.context);
  assert.match(harness.elements.get('transactionList').innerHTML, /@carol/);
  assert.doesNotMatch(harness.elements.get('transactionList').innerHTML, /@bob/);
});

test('approve modal does not pre-tick the credit box for an already credited row', async () => {
  const credited = [
    offerDoc({
      uid: 'userOneUid',
      id: 'offer-9',
      data: {
        offer_id: 'BT-9',
        username: 'dave',
        amount: 0.3,
        status: 'pending',
        credited: true,
        timestamp: { toDate: () => new Date('2026-11-30T10:00:00Z') }
      }
    })
  ];

  const harness = makeHarness(credited, { 'users/userOneUid': { balance: 0.3 } });
  harness.signIn('beniwealth70@gmail.com');
  await flush();

  await vm.runInContext("openApproveModal(rowIndex.get('users/userOneUid/offers/offer-9'))", harness.context);

  assert.equal(harness.elements.get('approveCredit').checked, false);
  assert.equal(harness.elements.get('approveModal').classList.contains('show'), true);
  assert.match(harness.elements.get('approveSummary').innerHTML, /@dave/);
});

test('a missing index only warns, it never blanks the page', async () => {
  const harness = makeHarness(SAMPLE, {}, {
    probeError: Object.assign(new Error('The query requires an index.'), { code: 'failed-precondition' })
  });

  harness.signIn('beniwealth70@gmail.com');
  await flush();

  await vm.runInContext('probeNewest()', harness.context);

  assert.equal(harness.elements.get('noticeWarn').classList.contains('show'), true);
  assert.match(harness.elements.get('noticeWarnText').innerHTML, /firestore\.indexes\.json/);
  assert.equal(harness.elements.get('noticeError').classList.contains('show'), false);
  assert.equal(harness.elements.get('statTotalTx').textContent, '3');
});

test('a permission error explains the rules fix instead of showing an empty ledger', async () => {
  const harness = makeHarness([], {});
  harness.signIn('beniwealth70@gmail.com');
  await flush();

  const denied = Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });
  await vm.runInContext('handleLoadError(error)', Object.assign(harness.context, { error: denied }));

  assert.equal(harness.elements.get('noticeError').classList.contains('show'), true);
  assert.match(harness.elements.get('noticeErrorText').innerHTML, /path=\*\*\}\/offers/);
});

test('deep scan pages past the first 300 rows without losing any', async () => {
  const many = [];
  for (let i = 0; i < 320; i += 1) {
    many.push(offerDoc({
      uid: `uid${i}`,
      id: `offer-${i}`,
      data: {
        offer_id: `BT-${i}`,
        username: `user${i}`,
        amount: 0.01,
        status: i % 2 === 0 ? '1' : 'pending',
        timestamp: { toDate: () => new Date(Date.UTC(2026, 10, 1, 0, i % 60)) }
      }
    }));
  }

  const harness = makeHarness(many, {});
  harness.signIn('beniwealth70@gmail.com');
  await flush();

  assert.equal(harness.elements.get('statTotalTx').textContent, '320');
  assert.equal(harness.elements.get('statPending').textContent, '160');
  assert.equal(harness.elements.get('txCount').textContent, '320 records');
  assert.equal(harness.elements.get('loadMoreContainer').style.display, 'block');

  vm.runInContext('showMore()', harness.context);
  // 50 revealed per click, so the page still needs more after one click.
  assert.equal(harness.elements.get('loadMoreContainer').style.display, 'block');
});

// ---------------------------------------------------------------- BitcoTasks reconciliation

const ADMIN = 'beniwealth70@gmail.com';
const september = '2026-09-20T12:00:00Z';
const december = '2026-12-10T09:30:00Z';

async function checkTransaction(harness, uid, transaction) {
  const el = id => harness.document.getElementById(id);
  el('checkUid').value = uid;
  el('checkTx').value = transaction;
  await el('postbackCheck').dispatch('submit');
  return el('checkResult').textContent;
}

test('history pages through both user ledgers before sorting and counts repeated tasks, not mirrors', async () => {
  const uid = 'member';
  const task = { subId: uid, offer_id: 'repeatable', status: 1, amount: '0.01', timestamp: september };
  const offers = Array.from({ length: 200 }, (_, i) => offerDoc({
    uid, id: `row-${i}`, data: { ...task, transId: `BT-${i}` }
  }));
  const activities = offers.map((_, i) => offerDoc({
    uid, id: `activity-${i}`, collection: 'activities',
    data: { type: 'offer', transactionId: `BT-${i}`, amount: 999, timestamp: december, status: 2 }
  }));
  offers.push(
    offerDoc({ uid, id: 'dec', data: { ...task, timestamp: null, created_at: String(Date.parse(december) / 1000), transId: 'BT-DEC' } }),
    offerDoc({ uid, id: 'legacy-a', data: { ...task } }),
    offerDoc({ uid, id: 'legacy-b', data: { ...task, timestamp: null } }),
    offerDoc({ uid: 'another', id: 'private', data: { ...task, transId: 'not-mine' } })
  );
  activities.push(
    offerDoc({ uid, id: 'mirror', collection: 'activities', data: { type: 'offer', offerId: 'dec', amount: 999 } }),
    offerDoc({ uid, id: 'extra', collection: 'activities', data: { type: 'offer', transaction_id: 'BT-NOV', date: '2026-11-30' } }),
    offerDoc({ uid, id: 'deposit', collection: 'activities', data: { type: 'deposit', amount: 999 } })
  );

  const h = makeHarness(offers, {}, { history: true, activities });
  h.signIn('user@example.com', uid);
  await flush();
  assert.equal(h.requests.length, 4, 'two pages from each ledger');
  assert.ok(h.requests.every(r => r.source === 'server' && r.path.startsWith('users/member/')));
  assert.equal(h.elements.get('totalOffers').textContent, '204');
  assert.match(h.elements.get('historyNote').textContent, /Dec 2026.*UTC/);
  assert.equal(h.elements.get('totalEarned').textContent, '$2.030000');
  assert.equal(h.elements.get('pendingCount').textContent, '1');
  assert.equal(vm.runInContext('allOffers[0].transactionId', h.context), 'BT-DEC');
  assert.equal(vm.runInContext('allOffers[1].transactionId', h.context), 'BT-NOV');
  assert.equal(vm.runInContext('allOffers.at(-1).id', h.context), 'legacy-b');
  assert.match(h.elements.get('offerList').innerHTML, /TX: BT-DEC/);
  assert.equal(h.elements.get('historyMore').style.display, 'block');
  vm.runInContext("setFilter('pending')", h.context);
  assert.equal(h.elements.get('historyMore').style.display, 'none');
  assert.match(h.elements.get('offerList').innerHTML, /BT-NOV/);
  assert.equal(vm.runInContext('formatTimeAgo(null)', h.context), 'Unknown date');
});

test('an unavailable ledger is not presented as empty, and a refresh uses fresh server data', async () => {
  const options = { history: true, fail: 'users/member/offers' };
  const docs = [];
  const h = makeHarness(docs, {}, options);
  h.signIn('user@example.com', 'member');
  await flush();
  assert.match(h.elements.get('offerList').innerHTML, /Could not load history/);
  assert.equal(h.elements.get('totalOffers').textContent, '—');

  docs.push(offerDoc({ uid: 'member', id: 'one', data: { transId: 'BT-1', receivedAt: { _seconds: Date.parse(december) / 1000 } } }));
  options.fail = 'users/member/activities';
  vm.runInContext('retryFetch()', h.context);
  await flush();
  assert.match(h.elements.get('offerList').innerHTML, /BT-1/);
  assert.match(h.elements.get('historyNote').textContent, /older activity could not be checked/);
  assert.equal(vm.runInContext('allOffers[0].timestamp.getTime()', h.context), Date.parse(december));
  h.signOut();
  vm.runInContext("setFilter('all')", h.context);
  assert.doesNotMatch(h.elements.get('offerList').innerHTML, /BT-1/);
});

test('an admin can check a transaction past 3,000 documents and continue the scan without duplicates', async () => {
  const rows = Array.from({ length: 3000 }, (_, i) => offerDoc({
    uid: `uid${i}`, id: `old-${i}`, data: { timestamp: september, status: 1 }
  }));
  const recent = offerDoc({ uid: 'z', id: 'generated', data: { transId: 'BT-NEW', offer_id: 'PTC', createdAt: String(Date.parse(december)), status: 1 } });
  const other = offerDoc({ uid: 'z', id: 'undated', data: { status: 2 } });
  const h = makeHarness([...rows, recent, other], { 'users/z': { balance: 10 } }, {
    probeError: Object.assign(new Error('Missing index'), { code: 'failed-precondition' })
  });
  h.signIn(ADMIN);
  await flush();
  assert.match(h.elements.get('scopeNote').textContent, /Partial scan/);
  assert.match(h.elements.get('latestRecord').textContent, /Sept? 2026/);
  assert.equal(h.elements.get('scanMore').style.display, 'block');
  assert.equal(h.requests.filter(r => !r.field).length, 10);

  assert.match(await checkTransaction(h, 'z', 'BT-NEW'), /Found in Offers: completed.*Dec 2026/);
  assert.equal(h.requests.at(-1).path, 'users/z/offers');
  assert.match(h.elements.get('latestRecord').textContent, /Dec 2026/);
  await vm.runInContext('scanOffers()', h.context);
  assert.equal(h.requests.at(-1).after, rows.at(-1).ref.path);
  assert.ok(h.requests.every(r => r.source === 'server'));
  assert.match(h.elements.get('scopeNote').textContent, /Deep scan complete/);
  assert.equal(h.elements.get('scanMore').style.display, 'none');
  assert.equal(vm.runInContext('rowIndex.size', h.context), 3002);
  assert.equal(h.elements.get('statRejected').textContent, '1');
  vm.runInContext("searchQuery = 'bt-new'; render();", h.context);
  assert.equal(h.elements.get('txCount').textContent, '1 record');
  assert.match(h.elements.get('transactionList').innerHTML, /BT-NEW[\s\S]*PTC/);
  assert.deepEqual(h.store.get('users/z'), { balance: 10 });
  assert.deepEqual(h.store.get(recent.ref.path), recent.data());
});

test('newest-first reads replace stale snapshots of the same path instead of ignoring or duplicating them', async () => {
  const initial = { uid: 'a', id: 'same' };
  const h = makeHarness([offerDoc({ ...initial, data: { timestamp: september, status: 0 } })], {}, {
    probeDocs: [offerDoc({ ...initial, data: { timestamp: { seconds: Date.parse(december) / 1000 }, status: 2, transId: 1234 } })]
  });
  h.signIn(ADMIN);
  await flush();
  await vm.runInContext('probeNewest()', h.context);
  assert.equal(h.elements.get('statTotalTx').textContent, '1');
  assert.equal(h.elements.get('statPending').textContent, '0');
  assert.equal(h.elements.get('statRejected').textContent, '1');
  assert.match(h.elements.get('latestRecord').textContent, /Dec 2026/);
  assert.match(h.elements.get('transactionList').innerHTML, /1234/);
});

test('postback check distinguishes missing, activity-only, unknown and unauthorized; it never pays or posts', async () => {
  const options = { activities: [
    offerDoc({ uid: 'u', id: 'act', collection: 'activities', data: { type: 'offer', transaction_id: 'BT-ACT' } })
  ] };
  const doc = offerDoc({ uid: 'u', id: 'record', data: { subId: 'u', offer_id: 'task', transId: 'BT-1' } });
  const h = makeHarness([doc], { 'users/u': { balance: 5 } }, options);
  const before = new Map(h.store);
  h.signIn('not-an-admin@example.com');
  await checkTransaction(h, 'u', 'BT-1');
  assert.equal(h.requests.length, 0);
  h.signIn(ADMIN);
  await flush();
  assert.match(await checkTransaction(h, 'u', 'record'), /Found in Offers/);
  assert.match(await checkTransaction(h, 'u', 'BT-ACT'), /activity only/);
  assert.match(await checkTransaction(h, 'u', 'task'), /task ID only/);
  assert.match(await checkTransaction(h, 'other-user', 'BT-1'), /No matching/);
  assert.match(await checkTransaction(h, 'bad/path', 'BT-1'), /not a document path/);
  options.fail = 'users/u/offers';
  assert.match(await checkTransaction(h, 'u', 'BT-1'), /Could not verify/);
  assert.deepEqual(h.store, before);
  assert.doesNotMatch(adminOffers, /fetch\s*\(|XMLHttpRequest/);
});
