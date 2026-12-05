/**
 * TaskVault — Offer wall gate
 *
 * Reads js/offers-config.js and, when offers are paused, marks the
 * Offers entry points with a small "Paused" badge so users are not led
 * into a dead end. Nothing is hidden, renamed or removed: the markup
 * keeps its normal links and labels, and the badge only exists while
 * the pause is on.
 *
 * Only real entry points are marked — the dashboard quick action, menu
 * rows, and anything opted in with `data-offers-entry`. Icon-only links
 * (the back button on the offers header, the bottom nav pill) are left
 * untouched so their layout is never disturbed.
 *
 * Requires js/offers-config.js to be loaded first. If it is missing the
 * gate fails open (offers stay available), matching the old behaviour.
 */

(function (global) {
  'use strict';

  var config = global.TaskVaultOffers || {};
  var enabled = config.enabled !== false; // default: open
  var badgeText = config.badge || 'Paused';
  var STYLE_ID = 'offersPausedBadgeStyles';

  var ENTRY_POINTS = [
    '.action-btn[href="offers.html"]',
    '.menu-item[href="offers.html"]',
    '[data-offers-entry][href="offers.html"]'
  ].join(', ');

  var BADGE_CSS =
    '.offers-paused-badge { display: inline-block; padding: 1px 6px; border-radius: 999px;' +
    ' background: #FEF3C7; color: #B45309; font-size: 9px; font-weight: 700;' +
    ' letter-spacing: .3px; text-transform: uppercase; line-height: 1.5; vertical-align: middle; }\n' +
    '.action-btn .offers-paused-badge { font-size: 8px; margin-top: 1px; }\n' +
    '.menu-item .offers-paused-badge { flex: 0 0 auto; margin-left: 4px; }\n';

  function ensureStyles(doc) {
    if (!doc || !doc.createElement) return;
    if (doc.getElementById && doc.getElementById(STYLE_ID)) return;
    var style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = BADGE_CSS;
    var parent = doc.head || doc.documentElement;
    if (parent && parent.appendChild) parent.appendChild(style);
  }

  /**
   * Adds the paused badge to every Offers entry point. Safe to call more
   * than once — an entry point is only ever marked once.
   * Returns the number of entry points newly marked.
   */
  function markEntryPoints(doc) {
    if (enabled) return 0;
    var root = doc || global.document;
    if (!root || !root.querySelectorAll || !root.createElement) return 0;

    var links = root.querySelectorAll(ENTRY_POINTS);
    if (!links || !links.length) return 0;

    var marked = 0;
    Array.prototype.forEach.call(links, function (link) {
      if (!link || typeof link.getAttribute !== 'function') return;
      if (link.getAttribute('data-offers-paused') === 'true') return;

      link.setAttribute('data-offers-paused', 'true');
      link.setAttribute('title', 'Offers are paused temporarily');

      var badge = root.createElement('span');
      badge.className = 'offers-paused-badge';
      badge.textContent = badgeText;

      // Menu rows end with a chevron; keep the badge in front of it.
      var arrow = link.querySelector ? link.querySelector('.menu-arrow') : null;
      if (arrow && link.insertBefore) {
        link.insertBefore(badge, arrow);
      } else if (link.appendChild) {
        link.appendChild(badge);
      }
      marked += 1;
    });

    if (marked > 0) ensureStyles(root);
    return marked;
  }

  global.TVOffers = {
    enabled: enabled,
    isEnabled: function () {
      return enabled;
    },
    badge: badgeText,
    pausedMessage: config.pausedMessage || '',
    markEntryPoints: markEntryPoints
  };

  if (global.document) {
    if (global.document.readyState === 'loading') {
      global.document.addEventListener('DOMContentLoaded', function () {
        markEntryPoints();
      });
    } else {
      markEntryPoints();
    }
  }
})(typeof window !== 'undefined' ? window : this);
