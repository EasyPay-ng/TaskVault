import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const offers = read('offers.html');
const config = read('js/offers-config.js');

/** Reads `enabled` from the config file without executing it. */
const configEnabled = () => /enabled:\s*(true|false)/.exec(config)[1] === 'true';

test('BitcoTask offerwall uses the authenticated user and existing publisher', () => {
  assert.match(offers, /https:\/\/bitcotasks\.com\/offerwall/);
  assert.match(offers, /tbu29ve20maefttxlnv0938gl5syyt/);
  assert.match(offers, /loadOfferwall\(currentUser\.uid\)/);
  assert.match(offers, /\$\{BITCOTASK_BASE_URL\}\/\$\{BITCOTASK_PUBLISHER_ID\}\/\$\{userId\}/);
  assert.match(offers, /iframe\.src = offerwallUrl/);
  assert.match(offers, /onclick="reloadOfferwall\(\)"/);
  assert.match(offers, /onclick="openFullOfferwall\(\)"/);
});

test('offers retains navigation and entry points keep their Offers label', () => {
  assert.match(offers, /href="dashboard\.html"/);
  assert.match(offers, /href="offer-history\.html"/);
  for (const file of ['dashboard.html', 'menu.html']) {
    assert.match(read(file), /<a href="offers\.html"[^>]*>[\s\S]*?>Offers<\/[\s\S]*?<\/a>/);
    assert.doesNotMatch(read(file), /Offers \(Paused\)/);
  }
});

// ---------------------------------------------------------------- pause switch

test('offers has a single kill-switch shared by every page that links to it', () => {
  assert.match(config, /enabled:\s*(true|false)/);
  for (const file of ['dashboard.html', 'menu.html']) {
    const html = read(file);
    assert.match(html, /<script src="js\/offers-config\.js"><\/script>/, `${file} loads the switch`);
    assert.match(html, /<script src="js\/offers-gate\.js"><\/script>/, `${file} loads the gate`);
  }
  assert.match(offers, /<script src="js\/offers-config\.js"><\/script>/);
  assert.match(offers, /<script src="js\/offers-gate\.js"><\/script>/);
});

test('a pause never loads the partner offerwall', () => {
  // The URL must only be built behind the enabled check, and every entry
  // point into the offerwall must bail out while paused.
  assert.match(offers, /const OFFERS_ENABLED = !\(window\.TVOffers && window\.TVOffers\.enabled === false\)/);
  for (const fn of ['startOfferwall', 'loadOfferwall', 'reloadOfferwall', 'openFullOfferwall']) {
    // The guard must be the first statement in the body, before any
    // call that could reach the partner offerwall.
    const body = offers.match(new RegExp(`function ${fn}\\([^)]*\\)\\s*\\{([\\s\\S]{0,260})`));
    assert.ok(body, `${fn} should exist`);
    const guardAt = body[1].search(/if \(!OFFERS_ENABLED\)/);
    assert.notEqual(guardAt, -1, `${fn} must bail out while paused`);
    const firstCallAt = body[1].search(/(loadOfferwall|iframe\.src|window\.open|startBalanceListener)\(|iframe\.src =/);
    assert.ok(firstCallAt === -1 || guardAt < firstCallAt, `${fn} must check the switch first`);
  }
  // The paused branch of the auth listener must not call fetchUserData,
  // which is what creates the profile doc and starts the offerwall.
  const pausedBranch = offers.match(/if \(!OFFERS_ENABLED\) \{([\s\S]*?)\n            \}\n\n            if \(user && !user\.isAnonymous\)/);
  assert.ok(pausedBranch, 'expected the paused auth branch');
  assert.doesNotMatch(pausedBranch[1], /fetchUserData\(|startOfferwall\(/);
});

test('a paused offers page shows an honest panel, not a spinner or an error', () => {
  assert.match(offers, /id="pausedState"/);
  assert.match(offers, /Offers paused temporarily/);
  assert.match(offers, /function showPausedState\(\)/);
  // Users keep a way out, and history stays reachable.
  assert.match(offers, /id="pausedState"[\s\S]*?href="dashboard\.html"[\s\S]*?href="offer-history\.html"/);
  assert.match(offers, /fullBtn\.style\.display = 'none'/);
});

test('the shipped state is paused and says how to resume it', () => {
  assert.equal(configEnabled(), false, 'offers should ship paused');
  assert.match(config, /enabled: false[\s\S]*?(resume|flip)/i);
  assert.match(config, /updatedAt/);
});

test('pausing leaves offer history and admin reconciliation alone', () => {
  // Nothing in the pause path may touch the offers ledger or wallets.
  assert.doesNotMatch(offers, /\.delete\(\)|deleteField|collection\('offers'\)/);
  const history = read('offer-history.html');
  assert.match(history, /fetchOfferHistory/);
  assert.match(read('admin-offers.html'), /db\.collectionGroup\('offers'\)/);
});
