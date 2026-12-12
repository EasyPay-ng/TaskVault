// Shared by Offer History and the admin Offers page. All reads are from
// Firestore; the BitcoTasks postback URL is not a transaction-list API.
const OfferLedger = (() => {
    const TRANSACTION_KEYS = ['transId', 'trans_id', 'transid', 'transactionId', 'transaction_id', 'txId', 'tx_id', 'txid'];
    const AMOUNT_KEYS = ['amount', 'payout', 'reward', 'coins', 'points', 'value', 'reward_amount', 'coin'];
    const TIME_KEYS = [
        'timestamp', 'createdAt', 'created_at', 'completedAt', 'completed_at',
        'receivedAt', 'received_at', 'creditedAt', 'credited_at', 'date', 'time',
        // A later admin review should not displace an original transaction date.
        'reviewedAt', 'reviewed_at', 'updatedAt', 'updated_at'
    ];

    // subId identifies the user and offer_id may identify a repeatable task.
    // Neither identifies a particular completion.
    function transactionId(data) {
        for (const key of TRANSACTION_KEYS) {
            const value = data[key];
            if (typeof value !== 'string' && typeof value !== 'number') continue;
            const id = String(value).trim();
            if (id) return id;
        }
        return '';
    }

    function pickAmount(data) {
        for (const key of AMOUNT_KEYS) {
            const raw = data[key];
            if (raw === undefined || raw === null || raw === '') continue;
            const value = typeof raw === 'number' ? raw : parseFloat(String(raw).replace(/[^0-9.\-]/g, ''));
            if (Number.isFinite(value) && value !== 0) return { value: Math.abs(value), field: key };
        }
        return { value: 0, field: null };
    }

    function parseDate(raw) {
        if (raw == null) return null;
        if (typeof raw.toDate === 'function') {
            try { return raw.toDate(); } catch (_) { return null; }
        }
        if (raw instanceof Date) return raw;
        if (typeof raw === 'object') {
            // Timestamps serialized by a server SDK rather than stored as a Firestore Timestamp.
            const seconds = raw.seconds ?? raw._seconds;
            if (seconds == null) return null;
            const nanos = raw.nanoseconds ?? raw._nanoseconds ?? 0;
            return new Date(Number(seconds) * 1000 + Number(nanos) / 1e6);
        }
        if (typeof raw === 'string') {
            raw = raw.trim();
            if (!raw) return null;
            if (!/^\d+(\.\d+)?$/.test(raw)) return new Date(raw);
            raw = Number(raw);
        }
        if (!Number.isFinite(raw) || raw <= 0) return null;
        return new Date(raw < 1e12 ? raw * 1000 : raw);
    }

    function pickDate(data) {
        for (const key of TIME_KEYS) {
            const date = parseDate(data[key]);
            if (date instanceof Date && Number.isFinite(date.getTime())) return { date, field: key };
        }
        return { date: null, field: null };
    }

    // Use an unambiguous date and timezone when comparing records across screens.
    const utcFormat = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'
    });
    function formatUTC(date) {
        return date ? `${utcFormat.format(date)} UTC` : 'Unknown date';
    }

    function normalizeStatus(raw) {
        const value = String(raw ?? '').trim().toLowerCase();
        if (['1', 'completed', 'complete', 'approved', 'credited', 'paid', 'success', 'done', 'settled'].includes(value)) return 'completed';
        if (['2', '3', '-1', 'rejected', 'declined', 'denied', 'chargeback', 'reversed', 'refunded', 'cancelled', 'canceled', 'failed'].includes(value)) return 'rejected';
        return 'pending';
    }

    // Firestore's default ordering is by document path, NOT completion date.
    // Walk every page, including records without a timestamp. A targeted admin
    // check can stop as soon as it finds the transaction, without reading other users.
    async function* userDocuments(userRef, source) {
        const pageSize = 200;
        let query = userRef.collection(source);
        if (source === 'activities') query = query.where('type', '==', 'offer');
        let cursor = null;
        while (true) {
            let page = query.limit(pageSize);
            if (cursor) page = page.startAfter(cursor);
            const { docs } = await page.get({ source: 'server' });
            yield* docs;
            if (docs.length < pageSize) return;
            cursor = docs[docs.length - 1];
        }
    }

    return { transactionId, pickAmount, pickDate, formatUTC, normalizeStatus, userDocuments };
})();
