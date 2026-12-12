import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const root = new URL('../', import.meta.url);
const read = file => readFileSync(new URL(file, root), 'utf8');
const pages = readdirSync(root).filter(file => file.endsWith('.html'));

test('the retired offerwall has no public, history or admin route or integration scripts', () => {
  const retired = [
    'offers.html', 'offer-history.html', 'admin-offers.html',
    'js/offers-config.js', 'js/offers-gate.js', 'js/offer-ledger.js',
  ];
  for (const file of retired) assert.ok(!existsSync(new URL(file, root)), file);
  const scripts = readdirSync(new URL('js/', root)).map(file => `js/${file}`);
  for (const file of [...pages, ...scripts, 'firebase-messaging-sw.js', 'manifest.json']) {
    const source = read(file);
    assert.ok(!retired.some(path => source.includes(path)), `Stale route or script in ${file}`);
    assert.ok(!/bitcotasks?|offer[ -]?wall|TaskVaultOffers|TVOffers/i.test(source), file);
  }
});

test('wallet, task and marketplace navigation still points to existing pages', () => {
  const links = {
    'dashboard.html': ['deposit.html', 'withdraw.html', 'games.html'],
    'menu.html': ['tasks.html', 'advertise.html', 'stake.html'],
    'admin.html': ['admin-tasks.html', 'admin-stakes.html', 'admin-ads.html'],
  };
  for (const [from, targets] of Object.entries(links)) {
    const html = read(from);
    for (const target of targets) {
      assert.ok(pages.includes(target) && html.includes(`href="${target}"`), `${from} → ${target}`);
    }
  }
});

test('the old ledger is not exposed through a collection group or a blanket user wildcard', () => {
  const config = JSON.parse(read('firebase.json')).firestore;
  const rules = read(config.rules);
  assert.doesNotMatch(rules, /\boffers\b|match\s+\/\{sub=\*\*\}/i);
  const { indexes, fieldOverrides } = JSON.parse(read(config.indexes));
  assert.ok(![...indexes, ...fieldOverrides].some(item => item.collectionGroup === 'offers'));
});

function loadBanners() {
  const context = { document: { addEventListener() {} } };
  runInNewContext(read('js/banner-ads.js'), context);
  return context.TVBanner;
}

test('banner slots and page choices target published pages or global inventory', () => {
  const banners = loadBanners();
  for (const { value } of banners.PAGES) {
    assert.ok(value === 'all' || pages.includes(`${value}.html`), value);
  }
  for (const slot of banners.SLOTS) assert.ok(banners.isPlacementAvailable(slot), slot.id);
  assert.equal(banners.getSlotById('offers-top'), null);
  assert.ok(banners.getSlotById('tasks-top'));
});

test('retired placements cannot be renewed, served or used as fallback pricing', async () => {
  const banners = loadBanners();
  const retired = { slotId: 'offers-top', page: 'offers', size: '728x90', durationDays: 7, price: 5 };
  const global = { page: 'all', size: '728x90', durationDays: 7, price: 3 };
  assert.ok(!banners.isPlacementAvailable(retired));
  assert.ok(!banners.isPlacementAvailable({ slotId: retired.slotId }));
  assert.equal(banners.findPrice([retired, global], retired.slotId, retired.size, retired.page, 7), null);
  assert.equal(banners.findPrice([retired, global], 'tasks-top', '728x90', 'tasks', 7), global);

  const ads = [retired, global].map(ad => ({ id: ad.page, data: () => ad }));
  banners.db = { collection: () => ({ where: () => ({ get: async () => ads }) }) };
  const active = await banners.fetchActiveAds();
  assert.deepEqual(Array.from(active, ad => ad.id), ['all']);
});
