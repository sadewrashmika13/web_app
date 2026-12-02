const pino = require('pino');

// =====================================================================
// 🛡️ Bounded LRU + TTL Cache for Baileys Signal Key Store
// =====================================================================
function createBoundedKeyCache(maxEntries = 500, ttlMs = 10 * 60 * 1000) {
    const store = new Map();

    return {
        _store: store,
        get(key) {
            const entry = store.get(key);
            if (!entry) return undefined;
            if (entry.expiresAt && Date.now() > entry.expiresAt) {
                store.delete(key);
                return undefined;
            }
            // LRU touch
            store.delete(key);
            store.set(key, entry);
            return entry.value;
        },
        set(key, value) {
            if (store.has(key)) store.delete(key);
            const effectiveTtl = (value === null || value === undefined)
                ? Math.min(ttlMs, 60 * 1000)
                : ttlMs;
            store.set(key, {
                value,
                expiresAt: effectiveTtl > 0 ? Date.now() + effectiveTtl : 0
            });
            if (store.size > maxEntries) {
                const oldestKey = store.keys().next().value;
                store.delete(oldestKey);
            }
        },
        del(key) {
            store.delete(key);
        },
        deleteBySubstring(substr) {
            if (!substr) return 0;
            let removed = 0;
            for (const k of Array.from(store.keys())) {
                if (k.includes(substr)) {
                    store.delete(k);
                    removed++;
                }
            }
            return removed;
        },
        flushAll() {
            store.clear();
        }
    };
}

// =====================================================================
// 🧹 Session Record Sub-Session Pruner (stops 40x Bad MAC cascade & bloat)
// =====================================================================
function pruneSessionRecord(sessionVal, maxClosed = 5) {
    if (!sessionVal || typeof sessionVal !== 'object' || !sessionVal._sessions || typeof sessionVal._sessions !== 'object') {
        return sessionVal;
    }
    const entries = Object.entries(sessionVal._sessions);
    if (entries.length <= maxClosed + 2) {
        return sessionVal;
    }

    const open = [];
    const closed = [];
    for (const [k, s] of entries) {
        if (s && s.indexInfo && s.indexInfo.closed === -1) {
            open.push([k, s]);
        } else {
            closed.push([k, s]);
        }
    }

    closed.sort((a, b) => {
        const ta = (a[1]?.indexInfo?.used || a[1]?.indexInfo?.closed || 0);
        const tb = (b[1]?.indexInfo?.used || b[1]?.indexInfo?.closed || 0);
        return tb - ta;
    });

    const prunedSessions = {};
    for (const [k, s] of open) prunedSessions[k] = s;
    for (const [k, s] of closed.slice(0, maxClosed)) prunedSessions[k] = s;

    return {
        ...sessionVal,
        _sessions: prunedSessions
    };
}

// =====================================================================
// 🛡️ Error Classification Helpers
// =====================================================================
const SESSION_DECRYPT_ERR_PATTERNS = [
    'Bad MAC',
    'bad mac',
    'No matching sessions',
    'No session record',
    'No sessions available',
    'MessageCounterError',
    'Key used already',
    'Invalid WhisperMessage',
    'SessionError',
    'Incompatible version number'
];

const GROUP_DECRYPT_ERR_PATTERNS = [
    'InvalidMessageException',
    'old counter',
    'messages into the future',
    'No sender message key',
    'Expected Buffer instead of',
    'Bad MAC',
    'bad mac'
];

function isSessionDecryptError(err) {
    const msg = String(err?.message || err || '');
    const name = String(err?.name || '');
    return SESSION_DECRYPT_ERR_PATTERNS.some(p => msg.includes(p) || name.includes(p));
}

function isGroupDecryptError(err) {
    const msg = String(err?.message || err || '');
    return GROUP_DECRYPT_ERR_PATTERNS.some(p => msg.includes(p));
}

// Track recently healed keys per bot so console fallback doesn't double-heal
const recentHealedBySignalRepo = new Map(); // `${botNumber}:${digits}` -> timestamp

function markHealedRecently(botNumber, idStr) {
    const digits = String(idStr || '').match(/(\d{7,18})/)?.[1];
    if (!digits) return;
    const key = `${botNumber}:${digits}`;
    recentHealedBySignalRepo.set(key, Date.now());
    if (recentHealedBySignalRepo.size > 2000) {
        const cutoff = Date.now() - 60000;
        for (const [k, ts] of recentHealedBySignalRepo.entries()) {
            if (ts < cutoff) recentHealedBySignalRepo.delete(k);
        }
    }
}

function wasHealedRecentlyByRepo(digits, windowMs = 5000) {
    const now = Date.now();
    for (const [k, ts] of recentHealedBySignalRepo.entries()) {
        if (k.endsWith(`:${digits}`) && (now - ts) < windowMs) {
            return true;
        }
    }
    return false;
}

// =====================================================================
// 🔒 Per-Bot Safe Signal Repository Factory (Zero Cross-Bot Collateral)
// =====================================================================
function createSafeSignalRepositoryFactory({ botNumber, keyCache, AuthModel, jidDecode }) {
    const baileys = require('baileys');
    const baseMakeSignalRepository = baileys.DEFAULT_CONNECTION_CONFIG?.makeSignalRepository;
    if (typeof baseMakeSignalRepository !== 'function') {
        throw new Error('Baileys DEFAULT_CONNECTION_CONFIG.makeSignalRepository not found');
    }

    const logThrottle = new Map();
    function shouldLogHeal(tag) {
        const now = Date.now();
        const prev = logThrottle.get(tag) || 0;
        if (now - prev < 15000) return false;
        logThrottle.set(tag, now);
        if (logThrottle.size > 500) {
            for (const [k, ts] of logThrottle.entries()) {
                if (now - ts > 60000) logThrottle.delete(k);
            }
        }
        return true;
    }

    return (auth, logger, pnToLIDFunc) => {
        const repo = baseMakeSignalRepository(auth, logger, pnToLIDFunc);
        const peerLocks = new Map(); // canonicalPeerKey -> tail Promise

        function runWithPeerLock(lockKey, fn) {
            const prev = peerLocks.get(lockKey) || Promise.resolve();
            const current = prev.then(() => fn(), () => fn());
            const tail = current.catch(() => {});
            peerLocks.set(lockKey, tail);
            tail.finally(() => {
                if (peerLocks.get(lockKey) === tail) {
                    peerLocks.delete(lockKey);
                }
            });
            return current;
        }

        async function resolveCanonicalAddresses(jid) {
            const addrs = new Set();
            let rawAddr = null;
            try {
                rawAddr = repo.jidToSignalProtocolAddress(jid);
                if (rawAddr) addrs.add(rawAddr);
            } catch (_) {}

            let lidJid = null;
            try {
                const decoded = jidDecode(jid);
                if (decoded?.user) {
                    const lidDomain = (decoded.domainType === 2 || decoded.server === 'hosted') ? 'hosted.lid' : 'lid';
                    // Fast path: check in-memory LID mapping cache (0ms, no USync!)
                    const cachedLidUser = repo.lidMapping?.mappingCache?.get?.(`pn:${decoded.user}`);
                    if (cachedLidUser && typeof cachedLidUser === 'string') {
                        const dev = decoded.device || 0;
                        lidJid = `${cachedLidUser}${dev ? `:${dev}` : ''}@${lidDomain}`;
                    } else if (!jid.endsWith('@lid') && !jid.endsWith('@hosted.lid')) {
                        // Safe DB/cache lookup without triggering network USync
                        const stored = await auth.keys.get('lid-mapping', [decoded.user]).catch(() => null);
                        const lidUser = stored?.[decoded.user];
                        if (lidUser && typeof lidUser === 'string') {
                            const dev = decoded.device || 0;
                            lidJid = `${lidUser}${dev ? `:${dev}` : ''}@${lidDomain}`;
                        }
                    }
                }
                if (lidJid) {
                    const lidAddr = repo.jidToSignalProtocolAddress(lidJid);
                    if (lidAddr) addrs.add(lidAddr);
                }
            } catch (_) {}

            // Canonical lock key: normalize across PN and LID so encrypt & decrypt never race!
            let lockKey = rawAddr || jid;
            if (lidJid) {
                try { lockKey = repo.jidToSignalProtocolAddress(lidJid); } catch (_) {}
            }
            return { addrs: Array.from(addrs), lockKey };
        }

        async function purgeBotSessionAddrs(addrs) {
            if (!addrs.length) return 0;
            const dbKeys = [];
            for (const addr of addrs) {
                keyCache.del(`session.${addr}`);
                dbKeys.push(`session-${addr}`);
                // Also clean any other device variants if exact addr failed? Keep exact addr to avoid collateral!
            }
            try {
                const res = await AuthModel.deleteMany({
                    sessionId: botNumber,
                    key: { $in: dbKeys }
                });
                return res?.deletedCount || 0;
            } catch (e) {
                return 0;
            }
        }

        async function purgeBotSenderKey(group, authorJid) {
            try {
                const authorAddr = repo.jidToSignalProtocolAddress(authorJid);
                const senderKeyName = `${group}::${authorAddr}`;
                keyCache.del(`sender-key.${senderKeyName}`);
                const res = await AuthModel.deleteOne({
                    sessionId: botNumber,
                    key: `sender-key-${senderKeyName}`
                });
                return res?.deletedCount || 0;
            } catch (_) {
                return 0;
            }
        }

        const origDecryptMessage = repo.decryptMessage.bind(repo);
        const origEncryptMessage = repo.encryptMessage.bind(repo);
        const origDecryptGroupMessage = repo.decryptGroupMessage.bind(repo);
        const origInjectE2ESession = repo.injectE2ESession ? repo.injectE2ESession.bind(repo) : null;

        if (origInjectE2ESession) {
            repo.injectE2ESession = async (params) => {
                const { jid } = params || {};
                const { lockKey } = await resolveCanonicalAddresses(jid);
                return runWithPeerLock(lockKey, async () => origInjectE2ESession(params));
            };
        }

        repo.decryptMessage = async (params) => {
            const { jid } = params || {};
            const { addrs, lockKey } = await resolveCanonicalAddresses(jid);
            return runWithPeerLock(lockKey, async () => {
                try {
                    return await origDecryptMessage(params);
                } catch (err) {
                    if (isSessionDecryptError(err)) {
                        for (const addr of addrs) markHealedRecently(botNumber, addr);
                        const deleted = await purgeBotSessionAddrs(addrs);
                        if (shouldLogHeal(`sess:${botNumber}:${lockKey}`)) {
                            console.log(`🛡️ [AUTO-HEAL:${botNumber}] Purged broken Signal session (${addrs.join(', ')}) [db=${deleted}] — auto-renegotiating cleanly.`);
                        }
                    }
                    throw err;
                }
            });
        };

        repo.encryptMessage = async (params) => {
            const { jid } = params || {};
            const { lockKey } = await resolveCanonicalAddresses(jid);
            return runWithPeerLock(lockKey, async () => origEncryptMessage(params));
        };

        repo.decryptGroupMessage = async (params) => {
            const { group, authorJid } = params || {};
            const groupLockKey = `grp:${group}:${authorJid}`;
            return runWithPeerLock(groupLockKey, async () => {
                try {
                    return await origDecryptGroupMessage(params);
                } catch (err) {
                    if (isGroupDecryptError(err)) {
                        markHealedRecently(botNumber, authorJid);
                        const deleted = await purgeBotSenderKey(group, authorJid);
                        if (shouldLogHeal(`grp:${botNumber}:${groupLockKey}`)) {
                            console.log(`🛡️ [AUTO-HEAL:${botNumber}] Purged broken group sender-key (${group} / ${authorJid}) [db=${deleted}] — waiting for fresh key.`);
                        }
                    }
                    throw err;
                }
            });
        };

        return repo;
    };
}

// =====================================================================
// 📝 Per-Bot Filtered Pino Logge
// =====================================================================
function createBotLogger(botNumber) {
    const stream = {
        write: (data) => {
            const logText = String(data);
            if (
                logText.includes('Bad MAC') ||
                logText.includes('bad mac') ||
                logText.includes('Session error') ||
                logText.includes('failed to decrypt message') ||
                logText.includes('Failed to decrypt message') ||
                logText.includes('messages into the future') ||
                logText.includes('SessionError') ||
                logText.includes('MessageCounterError') ||
                logText.includes('Key used already') ||
                logText.includes('status@broadcast') ||
                logText.includes('error in sending message again') ||
                logText.includes('jidDecode') ||
                logText.includes('transaction failed, rolling back') ||
                logText.includes('No session found to decrypt message') ||
                logText.includes('PreKeyError') ||
                logText.includes('Decrypted message with closed session')
            ) {
                return;
            }
            process.stdout.write(logText);
        }
    };
    return pino({ level: 'error' }, stream);
}

module.exports = {
    createBoundedKeyCache,
    pruneSessionRecord,
    isSessionDecryptError,
    isGroupDecryptError,
    createSafeSignalRepositoryFactory,
    createBotLogger,
    wasHealedRecentlyByRepo
};