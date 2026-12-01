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

const MAIN_SCRIPT = (() => {
  for (const match of adminOffers.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/\bsrc\s*=/i.test(match[1] || '')) continue;
    if ((match[2] || '').includes('firebase.initializeApp')) return match[2];
  }
  throw new Error('admin-offers.html main script not found');
})();

function makeDom() {
  const elements = new Map();

  const makeElement = (id) => {
    const classes = new Set();
    const listeners = {};
    return {
      id,
      innerHTML: '',
      textContent: '',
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
      addEventListener: (type, handler) => {
        listeners[type] = handlers(type, handler);
      },
      focus() {},
      querySelectorAll: () => [],
      _classes: classes
    };
    function handlers(_type, handler) {
      return handler;
    }
  };

  const document = {
    hidden: false,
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
  const docRefs = new Map();

  const refFor = (path) => {
    if (!docRefs.has(path)) docRefs.set(path, { path });
    return docRefs.get(path);
  };

  const pageQueue = [offerDocs.slice(0, 300)];
  if (offerDocs.length > 300) pageQueue.push(offerDocs.slice(300));
  pageQueue.push([]);

  let pageIndex = 0;

  const makeSnapshot = (rows) => ({
    empty: rows.length === 0,
    size: rows.length,
    docs: rows,
    forEach(callback) {
      rows.forEach(callback);
    }
  });

  const collectionGroupQuery = {
    ordered: false,
    limit() { return this; },
    startAfter() { return this; },
    orderBy() { this.ordered = true; return this; },
    async get() {
      if (this.ordered && options.probeError) throw options.probeError;
      const page = pageQueue[Math.min(pageIndex, pageQueue.length - 1)];
      pageIndex += 1;
      return makeSnapshot(page);
    }
  };

  const db = {
    collectionGroup: () => collectionGroupQuery,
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

  vm.runInContext(MAIN_SCRIPT, context, { filename: 'admin-offers.html' });

  return {
    context,
    elements,
    document,
    store,
    signIn: (email) => authCallback({ email, uid: 'admin-uid' })
  };
}

const flush = async () => {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

function offerDoc({ uid, id, data }) {
  return {
    id,
    ref: { path: `users/${uid}/offers/${id}`, parent: { parent: { id: uid } } },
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
