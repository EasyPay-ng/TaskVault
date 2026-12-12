# TaskVault — Admin Access & Data Security

## How admin access works

The two admin accounts are:

- `beniwealth70@gmail.com`
- `baasituoppor01@gmail.com`

**Every admin page** (`admin.html`, `admin-deposits.html`, `admin-kyc.html`,
`admin-offers.html`, `admin-stakes.html`, `admin-tasks.html`,
`admin-withdrawals.html`, `admin-game.html`) already checks the signed-in
email against this list (case-insensitive) and shows an access-denied
screen to everyone else. The allowlist is duplicated on each page on
purpose — the pages use different Firebase SDK versions, so a shared
module would be fragile. **If you add a new admin, add the email to all
8 pages AND to `firestore.rules` (`isAdmin()` function).**

The email check on a page is only a **UI gate** — anyone can read page
source. The real enforcement is the Firestore security rules below, which
run on Google's servers and block any request that the rules don't allow,
even a raw SDK call from a browser console.

## The security rules (`firestore.rules`)

Deploy once with the Firebase CLI:

```bash
npm install -g firebase-tools
firebase login
firebase deploy --only firestore:rules,firestore:indexes
```

…or open **Firebase Console → Firestore Database → Rules**, paste the
file and press **Publish**.

What the rules lock down:

| Data | Regular user | Admin |
|---|---|---|
| Own profile (`users/{ownUid}`) | read + update | read + update |
| **Anyone else's profile** | credit-only: may increase `balance` / `totalGameWon` / `totalReferralCommission` / `totalEarned` / `updatedAt` (needed for game prizes, P2P receives, referral commission, task rewards). **Cannot touch name, email, plan, KYC, referral code, or decrease anyone's balance** | full access |
| `withdrawals` status (approve/reject/refund) | ❌ cannot update | ✅ |
| `transactions` (deposits/activation) status | ❌ | ✅ |
| `verification` (KYC) status | ❌ | ✅ |
| `advertise_tasks` | read/create own, edit **own** tasks (approve & pay workers) | ✅ |
| `advert_submissions` | create own; move pending → approved/rejected (bookkeeping only) | ✅ |
| `gameSettings` (entry fee, 1st–5th prizes, max entries, status) | read only | ✅ |
| `referralCommissions` | read own | ✅ only writer |
| Stake `products` | buy/sell stock (`available` only) — price/name/setup locked | ✅ |
| Stake `buybacks` | `unitsBought`/`status` only | ✅ |
| `orders` | update orders they are a party to | ✅ (+delete) |
| Game round entries | create/update **own entry only** | ✅ |
| Offerwall ledger (`users/{uid}/offers`) — collection group | read/write **own rows** | ✅ read + write (approve / reject / reverse from `admin-offers.html`) |
| Everything else (incl. old 2D-shooter collections) | ❌ denied | ❌ denied |

### Verifying it works

1. Sign in to the Firebase console as one of the admin accounts, open
   DevTools (F12) → Console on any page, and run:
   ```js
   db.collection('gameSettings').doc('default').update({ entryFee: 999 })
   ```
   as a **regular** user → should throw `permission-denied`.
2. As a regular user, try
   `db.collection('withdrawals').doc('<anyId>').update({ status: 'approved' })`
   → `permission-denied`.
3. Confirm normal features still work: referral page loads, entering a
   game, P2P transfer, stake buy/sell, deposit/withdrawal request.

## Deposit system — manual admin verification (sender name + transaction ID)

The old flow let any user type in a number and be credited instantly. The
current flow:

1. **Request** — `deposit.html` creates a `transactions` doc with
   `status: 'awaiting_payment'`, a **unique remark** (`CC-XXXXXX-NNNN`),
   the exact ₦ amount, and a **30-minute window** to make the transfer.
   No balance change. (User-facing copy promises approval **within 24
   hours**, most in minutes.)
2. **Pay** — user transfers the exact amount with the exact remark.
3. **Submit** — user enters their **sender name** (prefilled from KYC)
   and the **bank transaction ID** (≥ 24 digits), which moves the doc to
   `pending`. If the 30-minute window lapses first, the request becomes
   `expired`.
4. **Admin decision** — in `admin-deposits.html` the admin sees the
   remark, amount, sender name and transaction ID for each pending
   deposit, matches **all four** against the bank statement/app, then
   **Approve** (credits the balance) or **Reject** (with a reason shown
   to the user).

Why this is safe now: the user can only ever do
`awaiting_payment → pending` (or `→ expired`) on their **own** deposit —
the Firestore rules forbid any other self-update, so a user can never
set `completed`, touch a balance, or approve anything. Only the two admin
emails (server-side, per `firestore.rules`) can credit.

**Operational notes**

- The bank account's statement is the ground truth: a "pending" deposit
  is only real money if the matching transfer (remark + exact amount +
  sender + reference) actually appears. If it doesn't, reject.
- Approve same-day wherever possible — users are promised 24 hours.
- Repeated rejected deposits from the same account → consider a KYC
  hold or account block.
- Later upgrades that slot in without breaking this flow: automatic
  receipt-image verification, or Paystack/Flutterwave transfer
  verification (gateway confirms the transfer server-side, webhook
  credits the balance — zero humans).

## Offerwall ledger & the admin Offers page

Offerwall rows are stored at `users/{uid}/offers/{offerId}` (written by the
BitcoTask postback). `admin-offers.html` reads them across **every** user
with a collection-group query, and Firestore only allows a collection-group
query when a rule with a leading `{path=**}` wildcard exists:

```
match /{path=**}/offers/{offerId} {
  allow read, create, update, delete: if isAdmin();
}
```

Without that rule the admin page fails with `permission-denied` **even for
an admin** — that is why the Offers page used to look empty. Keep it in the
ruleset, and keep `firestore.indexes.json` deployed (it ships a
`COLLECTION_GROUP` index on `offers.timestamp`, used for newest-first
paging).

Both pages request fresh records from **Firestore**, not a BitcoTasks
transaction feed. Publish `js/offer-ledger.js` with `admin-offers.html` and
`offer-history.html`. No payment processing changes are needed.

- **Admin → Offers** reads the `offers` collection group in pages of 300
  without a status filter or `orderBy`. The default order is by document
  path, not transaction date. **Continue scan** retrieves another batch
  (up to 3,000 per click). While the scan is partial, totals, latest date
  and search refer only to loaded documents. **Load More** displays more
  of those documents. A separate newest-first query checks `timestamp`;
  a missing index doesn't block the scan. A fresh snapshot of the same
  path replaces the old status and date.
- **Offer History** pages through the signed-in user's `offers` and legacy
  `activities` of type `offer`, then sorts by date. It prefers an offer over
  its activity mirror by transaction or record ID. A user or campaign can
  have many completions. Missing dates are shown as unknown, not recent.

### When BitcoTasks has a newer record than TaskVault

1. Pick one **live** transaction in the BitcoTasks app used by `offers.html`.
   In **Admin → Offers → Check a BitcoTasks transaction**, enter its `subId`
   (the Firebase UID passed to the wall) and `transId` (not the campaign ID).
   This reads that user's Firestore records independently of the main scan,
   including records with generated document IDs. It never sends a postback,
   modifies a record or credits a wallet.
2. **Found in Offers:** compare the status and UTC date. Clear search and
   filters, refresh the user's history, and check the UID. **Activity only:**
   a legacy activity is not an offer document; check the receiver's ledger
   write. **No matching ID:** check the original server logs. This result
   is not proof of non-payment — older rows may lack the transaction ID.
   A read failure is inconclusive.
3. The receiver at `https://api.taskvault.name.ng/` runs on a **separate
   server**, not this static site. For the same transaction, compare the
   provider delivery log with the server's route, HTTP response and write
   result. A browser GET does not exercise this endpoint. BitcoTasks sends
   an HTTP **POST** and expects exactly `ok` (lowercase, no whitespace)
   within 60 seconds. A redirect, HTML response or error can leave delivery
   marked failed even if a payment happened. [1](https://bitcotasks.com/documentations)
4. On that server, verify the signature against the original `subId`,
   `transId`, unmodified `reward` string and server-only secret per the
   provider spec. Distinguish test (`debug=1`) from live, credit (`status=1`)
   from chargeback (`status=2`), and user currency (`reward`) from USD
   `payout`. [1](https://bitcotasks.com/documentations) Never put a secret,
   bearer token or service-account key in this site. Check the receiver's
   write permissions and confirm that valid live events are saved in
   **Firestore** (project `taskvault-412a0`) at
   `users/{subId}/offers/{documentId}` with `transId` (or that ID as the
   document ID), `timestamp` and `status`. Acknowledge only after durable
   processing. Don't open client write permissions to fix a server-side error.
5. **Before any resend or backfill**, reconcile the original offer, activity,
   wallet and reversal records against the server's processing log. Confirm
   that retries are idempotent by transaction and that a chargeback cannot
   be applied twice. Restore a missing ledger record separately if the user
   was already paid. Refreshing a page cannot recover a postback that the
   external server never saved.

### Manual actions (separate from the read-only check)

**Approve** marks the row `completed` and can optionally credit the reward to
`users/{uid}.balance` / `totalEarned` in the same transaction. Completed
value is therefore not a payment receipt. **Reject** records a reason and
optionally reverses the reward, clamped at zero. Both write `reviewedBy` /
`reviewedAt` audit fields.

**Residual risk (by design):** the blanket `users/{uid}/{sub=**}` rule still
lets a user write their own `offers` rows, so treat those rows as *a record
of what the postback reported*, not as proof of payment. Closing this
completely means moving offer crediting into a Cloud Function and making
`users/{uid}/offers` server-written only.

## Honest limitations (what rules alone can't fix)

This site runs its whole economy client-side, so a determined user can
always run arbitrary JS in their own browser. The rules stop them from
touching **other people's and the platform's** data, but they can still:

1. **Edit their own profile/balance fields** — the app itself updates the
   user's own balance in the browser (task rewards, game prizes, daily
   claim), so the rules must allow it. A user can do the same thing
   manually from DevTools.
2. **Trigger a game-round end from their own client** (the lobby does
   this client-side), which controls when prizes are paid out.
3. **List all withdrawals/commissions** (they can query their own
   records, and the query permission applies to the whole collection).
4. **Write their own offerwall rows** — the postback ledger lives under
   their own profile, so the admin Offers page is evidence of what was
   reported, not proof of payment (see the section above).

The permanent fix for all three is moving money movement into **Cloud
Functions** (server-side): the function approves withdrawals + pays the
5% commission, ends game rounds on a schedule, and credits balances.
Until then, the rules above are the strongest protection this
static-architecture app can have — they make all *admin* data
(read/write of settings, approvals, tasks, KYC, other users) impossible
to touch from any non-admin browser.

## Adding a new admin (checklist)

1. Firebase Console → **Authentication**: make sure the account exists.
2. `firestore.rules` → add the email to `isAdmin()` → deploy rules.
3. Add the email to `ADMIN_EMAILS` in **all 8** admin pages.
4. Push/deploy the site.
