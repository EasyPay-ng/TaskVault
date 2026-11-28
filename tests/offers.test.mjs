import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const offers = read('offers.html');

test('BitcoTask offerwall uses the authenticated user and existing publisher', () => {
  assert.match(offers, /https:\/\/bitcotasks\.com\/offerwall/);
  assert.match(offers, /tbu29ve20maefttxlnv0938gl5syyt/);
  assert.match(offers, /loadOfferwall\(currentUser\.uid\)/);
  assert.match(offers, /\$\{BITCOTASK_BASE_URL\}\/\$\{BITCOTASK_PUBLISHER_ID\}\/\$\{userId\}/);
  assert.match(offers, /iframe\.src = offerwallUrl/);
  assert.match(offers, /onclick="reloadOfferwall\(\)"/);
  assert.match(offers, /onclick="openFullOfferwall\(\)"/);
  assert.doesNotMatch(offers, /Offers temporarily unavailable|paused for all users/i);
});

test('offers retains navigation and entry points are not marked paused', () => {
  assert.match(offers, /href="dashboard\.html"/);
  assert.match(offers, /href="offer-history\.html"/);
  for (const file of ['dashboard.html', 'menu.html']) {
    assert.match(read(file), /<a href="offers\.html"[^>]*>[\s\S]*?>Offers<\/[\s\S]*?<\/a>/);
    assert.doesNotMatch(read(file), /Offers \(Paused\)/);
  }
});
