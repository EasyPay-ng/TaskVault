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
 * What a pause does:
 *   - offers.html never builds or loads the BitcoTask offerwall URL,
 *     so no partner iframe is opened while offers are paused.
 *   - The offer wall area shows a "paused" panel instead, and the
 *     external-link button is hidden.
 *   - Offers entry points (dashboard quick action, menu row) get a
 *     small "Paused" badge so users know before they tap.
 *
 * What a pause does NOT do:
 *   - It does not delete or alter wallets, earned balances or the
 *     offers ledger. Offer History stays readable and admins can keep
 *     reconciling rows in admin-offers.html.
 *   - It is a client-side gate on a static site, so it hides the
 *     offerwall from the app rather than revoking the publisher link.
 *     Rotate/pause the publisher ID with BitcoTask if the partner side
 *     must be stopped too.
 *
 * Load order on every page that uses it:
 *   <script src="js/offers-config.js"></script>
 *   <script src="js/offers-gate.js"></script>
 */

window.TaskVaultOffers = {
  // Master switch. false = offers paused everywhere.
  enabled: false,

  // Badge shown on the Offers entry points while paused.
  badge: 'Paused',

  // Copy shown on offers.html while paused.
  pausedMessage:
    'Offers are paused temporarily while we review the offer wall with our partner. ' +
    'Nothing you already earned is affected — your balance and offer history stay exactly as they are. ' +
    'Please check back soon.',

  // Human-readable note for whoever finds this file later.
  updatedAt: '2026-12-05',
  note: 'Temporary pause. Flip `enabled` back to true to restore the offer wall.'
};
