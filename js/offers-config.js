/**
 * TaskVault — Offer wall configuration (single source of truth)
 * =====================================================================
 *
 * TO PAUSE OFFERS        -> set `enabled` to false
 * TO RESUME OFFERS       -> set `enabled` to true
 *
 * This is the only switch. Everything else (offers.html, the Offers
 * entry points on the dashboard and menu, the "open full screen" button)
 * reads from this file, so flipping one value pauses the feature
 * everywhere at once — no page-by-page edits and nothing to un-pick later.
 *
 * When enabled, the authenticated user can open the BitcoTask offerwall.
 * Offer history and admin reconciliation remain available independently
 * of this client-side switch.
 *
 * Load order on every page that uses it:
 *   <script src="js/offers-config.js"></script>
 *   <script src="js/offers-gate.js"></script>
 */

window.TaskVaultOffers = {
  // Master switch. true = offers available everywhere.
  enabled: true,

  // Badge and message are used only when offers are paused.
  badge: 'Paused',
  pausedMessage:
    'Offers are paused temporarily. Nothing you already earned is affected — your balance and offer history stay exactly as they are. Please check back soon.',

  // Human-readable note for whoever finds this file later.
  updatedAt: '2026-12-12',
  note: 'Offers enabled.'
};
