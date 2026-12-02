/*  ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡  - MULTI SESSION SUPPORT
  DEVELOPED BY🔮 ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ 🔮
  FULLY ENC AND PRIVET SOURCE CODE    
  Code Ussai #akak - Thawa #akada balanne                                                                                                      

  ────────────────────────────────────────────────────────
  🔧 LOGOUT-ISSUE FIX (only this was changed, nothing else):
  1) makeCacheableSignalKeyStore was imported but never used —
     auth.keys was going straight to disk on every operation,
     which under multi-session load causes signal key
     read/write races → corrupted session → WhatsApp force-logout.
     Now properly wired in via auth: { creds, keys: makeCacheableSignalKeyStore(...) }.
  2) Removed the duplicate 401 handler that lived inside
     EmpirePair's own connection.update (it now only does time
     cleanup) since setupAutoRestart() already owns 401/403
     handling. Having two listeners both call socket.end() /
     deleteSession() on the same event was a race condition that
     could itself contribute to unstable logouts.
  3) Session folder (pre-key/session/sender-key/app-state-sync
     files) now backed up to MongoDB via delta-sync + a queue
     (fixes the R15 memory crash from syncing everything at once).
  4) Newsletter reaction delay slowed down (20-45s) and reconnect
     delay lengthened (8-15s, randomized) to reduce bot-like
     patterns and same-device rapid-reconnect conflicts.
  Presence/offline loop and arabianCtx forwarded-newslette
  context were left 100% untouched as requested.
  ────────────────────────────────────────────────────────
*/
// 🚀 Libsignal session spam suppressor - prevents Heroku Logplex buffer overload and Node event loop lockups
const _origConsoleInfo = console.info;
console.info = function (...args) {
    if (typeof args[0] === 'string' && (
        args[0].includes('Closing session') || 
        args[0].includes('Removing old closed session') ||
        args[0].includes('SessionEntry')
    )) {
        return;
    }
    _origConsoleInfo.apply(console, args);
};



const http = require('http');
const https = require('https');
const axios = require('axios'); // 🔥 Axios උඩින්ම Import කළා!
const NodeCache = require('node-cache');

// ⚡ Full-speed Global Connection Pool (16GB VPS — පරණ 40 socket cap එක throughput එක අඩු කළා) ⚡
const globalHttpAgent = new http.Agent({ keepAlive: true, maxSockets: 200 });
const globalHttpsAgent = new https.Agent({ keepAlive: true, maxSockets: 200 });

axios.defaults.httpAgent = globalHttpAgent;
axios.defaults.httpsAgent = globalHttpsAgent;

// 🧠 Baileys Cache Structures
// 🔧 RAM TUNE FIX: TTL එක 1h → 15min කළා. 33 sessions × 1h retention නිසා
// retry-counter entries ගොඩක් accumulate වෙලා තිබ්බා. Message retry behavio
// එකට (speed/reliability) බලපෑමක් නෑ — Baileys duplicate-retry ගණන් කරන්නේ
// කෙටි කාලයක් ඇතුළත, 15min window එකකින්වත් ඒක ඇතුළත් වෙනවා.
const msgRetryCounterCache = new NodeCache({ stdTTL: 900, maxKeys: 1000, useClones: false });
const userDevicesCache = new NodeCache({ stdTTL: 300, maxKeys: 1000, useClones: false });
const {
    createBoundedKeyCache,
    pruneSessionRecord,
    createSafeSignalRepositoryFactory,
    createBotLogger,
    wasHealedRecentlyByRepo
} = require('./signal-heal');
const {
    ensurePanelPassword,
    pushBotSettingsToPanel,
    bulkSyncToPanel,
    startPanelWebSocket
} = require('./panel-sync');
global._syncPanelSettings = (num, cfg) => pushBotSettingsToPanel(num, cfg);

// 🛡️ ANTI-WAITING-FOR-MESSAGE FIX: Sent Message Store for E2E Retry
// WhatsApp message decrypt fail → retry request → getMessage() call
// empty return = retry fail = "Waiting for this message" permanently
// cache stores sent messages for 5min so retries succeed
const sentMessageStore = new NodeCache({ stdTTL: 300, useClones: false });

// 🚀 Fast Group Metadata Cache (3 min TTL) with 2.5s Promise.race fallback
// Completely prevents WhatsApp IQ query rate-limiting and 45-second command freeze ("fresh venawa")
const groupMetadataCache = new NodeCache({ stdTTL: 180, checkperiod: 60, useClones: false });

async function getCachedGroupMetadata(socket, jid) {
    if (!jid || !jid.endsWith('@g.us')) return {};
    const cached = groupMetadataCache.get(jid);
    if (cached) return cached;
    try {
        const metadataPromise = socket.groupMetadata(jid);
        const timeoutPromise = new Promise((_, reject) => 
            setTimeout(() => reject(new Error('GroupMetadata timeout')), 2500)
        );
        const data = await Promise.race([metadataPromise, timeoutPromise]);
        if (data && data.participants) {
            groupMetadataCache.set(jid, data);
            return data;
        }
        return data || {};
    } catch (e) {
        const stale = groupMetadataCache.get(jid);
        return stale || {};
    }
}

const express = require('express');
const fs = require('fs-extra');
const path = require('path');

// ⚡ DIRECT TMP TO SSD (AVOID RAM DISK /tmp)
const globalTempDir = path.join(__dirname, 'temp');
if (!fs.existsSync(globalTempDir)) fs.mkdirSync(globalTempDir, { recursive: true });
process.env.TMPDIR = globalTempDir;
process.env.TEMP = globalTempDir;
process.env.TMP = globalTempDir;

const { exec } = require('child_process');
const { sms } = require("./msg");
const router = express.Router();
const pino = require('pino');
const { mongoose, connectMongoDB, Session, Auth, UserSettings } = require('./database');
const moment = require('moment-timezone');
const Jimp = require('jimp');
const crypto = require('crypto');
const yts = require('yt-search');
const { ytmp3, ytmp4 } = require('sadaslk-dlcore');
const os = require('os');
const zlib = require('zlib');
const fetch = require('node-fetch');
const ffmpeg = require("fluent-ffmpeg");
const ffmpegPath = require("ffmpeg-static");
ffmpeg.setFfmpegPath(ffmpegPath);

// 🛡️ ANTI-DELETE PLUGIN IMPORT
const antiDeletePlugin = require('./plugins/antidelete');
const emojiDlPlugin = require('./plugins/emoji_dl');
const onceDlPlugin = require('./plugins/once_dl');

const images = [
    'https://res.cloudinary.com/p6lu5bpe/image/upload/v1788163941/q4l15lpovbedibfdnzc7.jpg',
    'https://res.cloudinary.com/p6lu5bpe/image/upload/v1788163961/prv8jlayjczwbazbvz92.jpg',
    'https://res.cloudinary.com/p6lu5bpe/image/upload/v1788163912/ov9x1fxg2qflfktav2ae.jpg',
    'https://res.cloudinary.com/p6lu5bpe/image/upload/v1788163901/c69kczqhf92hmoat3jzt.jpg',
    'https://res.cloudinary.com/p6lu5bpe/image/upload/v1788163893/i8kowfuwyxec0jzelzxt.jpg',
    'https://res.cloudinary.com/p6lu5bpe/image/upload/v1788164066/drpycuhfxyogmmevl9vh.jpg',
     'https://res.cloudinary.com/p6lu5bpe/image/upload/v1793160510/vhcqdtgxyj8yahmkssuy.jpg',
    'https://res.cloudinary.com/p6lu5bpe/image/upload/v1793160520/gu7raty0gcqv1tt4ynet.jpg',
    'https://res.cloudinary.com/p6lu5bpe/image/upload/v1793160540/qhm9b2fhu76szjmww2bi.jpg',
    'https://res.cloudinary.com/p6lu5bpe/image/upload/v1793160550/shkuyncvdz8sdcotl0xy.jpg',
    'https://res.cloudinary.com/p6lu5bpe/image/upload/v1793160560/fatcvpo88266kgbheefm.jpg',
    'https://res.cloudinary.com/p6lu5bpe/image/upload/v1793160570/t4oj6xlw3ckvzkgyynnu.jpg',
    'https://res.cloudinary.com/p6lu5bpe/image/upload/v1793160580/lyhjrtbx0h2udwwkpe2h.jpg',
    'https://res.cloudinary.com/p6lu5bpe/image/upload/v1793160587/fe9rkgrppzgiokscyrjj.jpg',
    'https://res.cloudinary.com/p6lu5bpe/image/upload/v1793160602/wgyjeagvtbzvbabuwdlc.jpg',
    'https://res.cloudinary.com/p6lu5bpe/image/upload/v1793160646/v1epoygcjrxe8kpu4yxh.jpg',
    'https://res.cloudinary.com/p6lu5bpe/image/upload/v1793160656/hnke5e90bovubthbwzem.jpg'
  ]; 

Object.defineProperty(global, 'akira', {
    get: () => images[Math.floor(Math.random() * images.length)]
});

const {
    default: makeWASocket,
    makeCacheableSignalKeyStore,
    initAuthCreds,
    BufferJSON,
    proto,
    DisconnectReason,
    downloadMediaMessage,
    generateForwardMessageContent,
    prepareWAMessageMedia,
    fetchLatestWaWebVersion,
    generateWAMessageFromContent,
    generateMessageID,
    downloadContentFromMessage,
    extractMessageContent,
    jidDecode,
    MessageRetryMap,
    jidNormalizedUser,
    getContentType,
    areJidsSameUser,
    generateWAMessage,
    delay,
    Browsers
} = require("baileys");

const config = {
    AUTO_VIEW_STATUS: 'false',
    AUTO_LIKE_STATUS: 'false',
        BUTTON_MODE: 'true',
    MODE: 'public',
    PREFIX: '.',
    MAX_RETRIES: 3,
    ADMIN_LIST_PATH: './admin.json',
    AKIRA_IMG: 'https://res.cloudinary.com/p6lu5bpe/image/upload/v1793173738/ChatGPT_Image_Oct_28_2026_01_16_14_PM_mhpqqh.png',
    NEWSLETTER_JID: '120363428121754510@newsletter',
    NEWSLETTER_LIST: [
        '120363428121754510@newsletter'

    ],
    NEWSLETTER_MESSAGE_ID: '428',
    OTP_EXPIRY: 300000,
    OWNER_NUMBER: '94754869431',
    CHANNEL_LINK: 'https://whatsapp.com/channel/0029Vb8jj2N8qIzwswSbxk1L'
};

const MEDIA_TYPES = [
    'imageMessage', 'videoMessage', 'audioMessage', 
    'stickerMessage', 'documentMessage'
];

const replyFq = (text) => reply(text);

if (!global.sadewVideoSearch) global.sadewVideoSearch = {};
if (!global.sadewMenuTracker) global.sadewMenuTracker = {};

const activeSockets = new Map();
global.activeSockets = activeSockets;
const socketCreationTime = new Map();

// 🛡️ RECONNECT SAFETY (500 storm එක නවත්තන්න)
// එකම session එකට දෙකක් එකවර reconnect වුණොත් socket දෙකක් හැදිලා WhatsApp 500/503 දෙනවා.
const inFlightReconnects = new Set();
const upstreamFailureCounts = new Map(); // id -> consecutive 500/502/503/504 failures
const UPSTREAM_SERVER_ERROR_CODES = new Set([500, 502, 503, 504]);
const RECONNECT_BACKOFF_CAP_MS = 5 * 60 * 1000;
const RECONNECT_MAX_TRIES = 5;

// ⚡ Baileys version cache — reconnect එකකදී අනවශ්‍ය upstream request එකක් නෑ (TTL 10 min)
let cachedBaileysVersion = null;
let cachedBaileysVersionAt = 0;
let baileysVersionPromise = null;
const BAILEYS_VERSION_TTL_MS = 10 * 60 * 1000;

async function getBaileysVersionCached() {
    const now = Date.now();
    if (cachedBaileysVersion && (now - cachedBaileysVersionAt) < BAILEYS_VERSION_TTL_MS) {
        return cachedBaileysVersion;
    }

    // එකවර reconnect කිහිපයක් ආවොත් එකම fetch එක විතරයි යවන්නේ
    if (baileysVersionPromise) return baileysVersionPromise;

    baileysVersionPromise = (async () => {
        try {
            const latest = await fetchLatestWaWebVersion();
            if (!latest || !latest.isLatest || !Array.isArray(latest.version) || !latest.version.length) {
                throw new Error('Failed to fetch latest WhatsApp Web version. Pairing cancelled to protect sessions.');
            }
            const version = latest.version;
            console.log(`✅ Using WhatsApp Web version: ${version.join('.')}`);
            cachedBaileysVersion = version;
            cachedBaileysVersionAt = Date.now();
            return version;
        } catch (err) {
            // Upstream 500 එකකදී පරණ version එක තියෙනවා නම් ඒකෙන්ම ඉදිරියට යන්න — session එක නවතින්නේ නෑ.
            if (cachedBaileysVersion) {
                console.warn(`⚠️ [Baileys Version] Refresh failed (${err.message}); reusing cached version.`);
                // මිනිත්තුවකින් ආයේ refresh එකක් ට්‍රයි කරන්න (ඒ වෙද්දී upstream එක ආපහු ඇවිත් ඇති)
                cachedBaileysVersionAt = Date.now() - (BAILEYS_VERSION_TTL_MS - 60 * 1000);
                return cachedBaileysVersion;
            }
            throw err;
        } finally {
            baileysVersionPromise = null;
        }
    })();
    return baileysVersionPromise;
}

function nextReconnectBackoffMs(failureCount) {
    // 5s → 10s → 20s → 40s → 80s → 160s → 300s(max), + up to 20% jitter
    const exponential = 5000 * Math.pow(2, Math.min(Math.max(failureCount - 1, 0), 5));
    const capped = Math.min(RECONNECT_BACKOFF_CAP_MS, exponential);
    const jitter = Math.floor(Math.random() * Math.max(1, capped * 0.2));
    return Math.min(RECONNECT_BACKOFF_CAP_MS, Math.floor(capped + jitter));
}

const SESSION_BASE_PATH = './session';
const NUMBER_LIST_PATH = './numbers.json';

// 🛡️ Credential Debouncer (RAM & Mongo write-load Saver + Anti-Drop Flush)
const credsSaveTimers = new Map();
const credsPendingSaves = new Map();

function queueCredsSave(number, saveCreds, immediate = false) {
    const id = number.replace(/[^0-9]/g, '');
    credsPendingSaves.set(id, saveCreds);
    clearTimeout(credsSaveTimers.get(id));

    credsSaveTimers.set(id, setTimeout(async () => {
        try {
            await saveCreds();
            credsPendingSaves.delete(id);
        } catch (err) {
            console.error(`[${id}] creds save failed:`, err?.message);
        } finally {
            credsSaveTimers.delete(id);
        }
    }, immediate ? 100 : 1000));
}

// 🛡️ Reconnect හෝ Disconnect වලදී Stale Auth Keys DB එකට Flush කිරීම (Anti-Logout Fix)
async function flushCredsSave(id) {
    clearTimeout(credsSaveTimers.get(id));
    credsSaveTimers.delete(id);
    const pendingSave = credsPendingSaves.get(id);
    if (pendingSave) {
        credsPendingSaves.delete(id);
        try {
            await pendingSave();
            console.log(`[${id}] 💾 Pending credentials flushed to DB successfully.`);
        } catch (err) {
            console.error(`[${id}] Failed to flush pending creds:`, err?.message);
        }
    }
}

// 🔧 SESSION-SYNC QUEUE + DELTA CACHE (R15 memory-crash fix)
// Periodic session-folder syncs now run one-at-a-time through this queue instead
// of every active session firing its gzip/Mongo-write at once (that was the main
// cause of the 1098MB R15 crash). Only files that actually changed since last
// sync (tracked via mtime) get read into RAM at all — unchanged sessions cost
// almost nothing per cycle.
let syncQueue = [];
let syncQueueRunning = false;
const sessionFileMtimeCache = new Map(); // key: `${number}:${filename}` -> mtimeMs
const MAX_SESSION_FILES_TO_SYNC = 80; // safety cap so one huge session can't spike RAM
async function processSyncQueue() {
    if (syncQueueRunning) return;
    syncQueueRunning = true;
    while (syncQueue.length) {
        const number = syncQueue.shift();
        try {
            await syncSessionFolderToMongo(number);
        } catch (e) {
            console.error(`Queued session sync failed for ${number}:`, e.message);
        }

        // 🔥 HEAP OOM FIX: RAM එක ක්ලියර් කිරීම


        // 🔥 FIX: 500 → 5000 (තත්පර 5ක් අතර වෙලාව)
        await delay(3000); 
    }
    syncQueueRunning = false;
}

function queueSessionSync(number) {
    if (!syncQueue.includes(number)) syncQueue.push(number);
    processSyncQueue();
}

// 🔧 RAM TUNE FIX: හැම විනාඩියකටම global.gc() call කරන interval එකම අයින් කළා —
// log එකෙන්ම confirm වුනා (596M → 596M) මේකෙන් RAM එකක් save වෙන්නේ නෑ (Heroku
// dyno එකේ --expose-gc flag එකක් නැති නිසා no-op), ඒත් CPU cycles නාස්ති කරලා
// GC efficiency එකටම බාධා කරනවා. Bot speed එකට කිසිම බලපෑමක් නෑ, RSS watchdog
// එකම (පහළින්) ඉතුරු කළා — ඒක monitoring විතරයි, CPU cost එකක් නෑ.
// 🧹 PROACTIVE RAM REGULATION & GC ENGINE
setInterval(() => {
    try {
        if (typeof global.gc === 'function') {
            const rssMb = process.memoryUsage().rss / 1024 / 1024;
            if (rssMb > 850) {
                global.gc();
            }
        }
    } catch (_) {}
}, 30000);

// 🗑️ Global Temp File Auto-Cleaner (FIXED)
setInterval(() => {
    try {
        const tempExtensions = ['.mp4', '.mp3', '.jpg', '.jpeg', '.webp'];
        fs.readdir(__dirname, (err, files) => {
            if (err) return;
            files.forEach(file => {
                if (tempExtensions.includes(path.extname(file))) {
                    fs.stat(path.join(__dirname, file), (err, stats) => {
                        if (err) return;
                        const now = new Date().getTime();
                        // ෆයිල් එක හැදිලා පැයක් ගිහින් නම් මකනවා
                        if (now > new Date(stats.mtime).getTime() + 3600000) {
                            // 🔥 Error හැන්ඩ්ල් කිරීම එකතු කර ඇත
                            fs.unlink(path.join(__dirname, file), (unlinkErr) => {
                                if (!unlinkErr) {
                                    console.log(`🗑️ [File Manager] Auto-deleted old temp file: ${file}`);
                                }
                            });
                        }
                    });
                }
            });
        });
    } catch (error) {
        console.log(`⚠️ Temp File Cleaner Error: ${error.message}`);
    }
}, 30 * 60 * 1000); // විනාඩි 30න් 30ට රන් වෙනවා

// 🧠 3. Smart Memory Trim (පරණම ඩේටා විතරක් මැකීම)
const GLOBAL_TRACKER_NAMES = [
    'btnFallbackTracker', 'xnxxContexts', 'sadewVideoSearch',
    'sadewMenuTracker', 'sadewSettingsTracker', 'sinhalasubContexts',
    'sinhalasubCache', 'animeSearchCtx', 'animeEpCtx', 'animeCache'
];
const GLOBAL_TRACKER_MAX_KEYS = 50;

function trimGlobalTracker(name, maxKeys = GLOBAL_TRACKER_MAX_KEYS) {
    const obj = global[name];
    if (!obj || typeof obj !== 'object') return 0;
    const keys = Object.keys(obj);
    if (keys.length <= maxKeys) return 0;
    const excess = keys.length - maxKeys;
    for (let i = 0; i < excess; i++) delete obj[keys[i]];
    return excess;
}

setInterval(() => {
    let totalTrimmed = 0;
    for (const name of GLOBAL_TRACKER_NAMES) {
        totalTrimmed += trimGlobalTracker(name);
    }
    if (totalTrimmed > 0) {
        console.log(`🧹 [Memory Management] Trimmed ${totalTrimmed} stale tracker entries.`);
    }
}, 2 * 60 * 1000);

// 🔕 4. Welcome Message Leak Fix (නම්බර්ස් 2000ට ලිමිට් කිරීම)
setInterval(() => {
    if (!(global.welcomeSent instanceof Set)) return;
    const WELCOME_SENT_CAP = 2000;
    if (global.welcomeSent.size <= WELCOME_SENT_CAP) return;
    const excess = global.welcomeSent.size - WELCOME_SENT_CAP;
    const it = global.welcomeSent.values();
    for (let i = 0; i < excess; i++) {
        const { value, done } = it.next();
        if (done) break;
        global.welcomeSent.delete(value);
    }
}, 10 * 60 * 1000);
// MongoDB database schemas, models and connection logic moved to ./database.js

// ═══════════════════════════════════════════════════════════════
// 🛡️ REAL AUTO-HEAL v4: Per-Bot Scoped Cache + MongoDB Safety Net
// Primary healing & canonical locking run inside signal-heal.js.
// This console interceptor rate-limits libsignal stack spam and
// triggers targeted per-bot session purge ONLY if needed.
// ═══════════════════════════════════════════════════════════════
const _origConsoleLog = console.log.bind(console);
const _origConsoleError = console.error.bind(console);
const _fallbackHealCooldown = new Map();
const _badMacLogThrottle = new Map();
let _healQueue = [];
let _healQueueRunning = false;

async function _processHealQueue() {
    if (_healQueueRunning) return;
    _healQueueRunning = true;
    while (_healQueue.length) {
        const contactNum = _healQueue.shift();
        try {
            await _healBadMacForContact(contactNum);
        } catch (e) {
            _origConsoleError(`Heal error for ${contactNum}:`, e.message);
        }
        await delay(250);
    }
    _healQueueRunning = false;
}

async function purgeFilesFromMongoBackup(number, filenamesToRemove) {
    if (!filenamesToRemove || !filenamesToRemove.length) return;
    try {
        const Session = mongoose.model('SessionNew');
        const sanitizedNumber = number.replace(/[^0-9]/g, '');
        const doc = await Session.findOne({ number: sanitizedNumber }, 'sessionFiles');
        if (!doc || !doc.sessionFiles) return;

        const zlib = require('zlib');
        const bundle = JSON.parse(zlib.gunzipSync(doc.sessionFiles).toString('utf8'));
        let removed = 0;

        for (const filename of filenamesToRemove) {
            if (bundle[filename] !== undefined) {
                delete bundle[filename];
                removed++;
            }
        }

        if (removed === 0) return;

        const compressed = zlib.gzipSync(Buffer.from(JSON.stringify(bundle), 'utf8'));
        await Session.findOneAndUpdate(
            { number: sanitizedNumber },
            { sessionFiles: compressed, sessionFilesUpdatedAt: new Date() }
        );
        _origConsoleLog(`🧹 Purged ${removed} corrupted key files from Mongo backup for ${sanitizedNumber}`);
    } catch (error) {
        _origConsoleError(`Failed to purge corrupted files from Mongo backup for ${number}:`, error.message);
    }
}

function _extractBadMacContact(args) {
    const text = args.map(a => {
        try {
            if (a instanceof Error || (a && a.stack)) return String(a.stack);
            return String(a);
        } catch (_) { return ''; }
    }).join(' ');

    if (
        !text.includes('Bad MAC') && !text.includes('bad mac') &&
        !text.includes('MessageCounterError') && !text.includes('Key used already') &&
        !text.includes('Failed to decrypt message with any known session') &&
        !text.includes('No matching sessions')
    ) {
        return { isBadMac: false, contactNum: null, text };
    }

    let contactNum = null;
    const stackMatch = text.match(/(?:at (?:async )?|[\[\( ])(\d{10,18})(?:_\d+\.\d+|:\d+)/);
    if (stackMatch) {
        contactNum = stackMatch[1];
    } else {
        const idMatchAny = text.match(/(\d{10,18})(?:@s\.whatsapp\.net|@g\.us|@lid|[:_]|_\d+\.\d+)/);
        if (idMatchAny) contactNum = idMatchAny[1];
    }
    return { isBadMac: true, contactNum, text };
}

function _scheduleFallbackHeal(contactNum) {
    if (!contactNum) return;
    if (wasHealedRecentlyByRepo(contactNum, 5000)) return;
    const now = Date.now();
    const prev = _fallbackHealCooldown.get(contactNum) || 0;
    if (now - prev < 15000) return;
    _fallbackHealCooldown.set(contactNum, now);
    if (_fallbackHealCooldown.size > 1000) {
        for (const [k, ts] of _fallbackHealCooldown.entries()) {
            if (now - ts > 60000) _fallbackHealCooldown.delete(k);
        }
    }
    if (!_healQueue.includes(contactNum)) _healQueue.push(contactNum);
    _processHealQueue();
}

async function _healBadMacForContact(contactNum) {
    if (!contactNum) return;
    try {
        const AuthModel = Auth || mongoose.models.BaileysAuthState;
        const targetBots = [];

        // Target ONLY sockets that actually hold this contact in their Signal keyCache or own LID
        for (const [botId, sData] of activeSockets.entries()) {
            const sock = sData?.socket || sData;
            const botLidUser = sock?.user?.lid ? String(sock.user.lid).split('@')[0].split(':')[0] : '';
            let cacheCleared = 0;
            if (sock?._keyCache?.deleteBySubstring) {
                cacheCleared = sock._keyCache.deleteBySubstring(contactNum);
            }
            if (cacheCleared > 0 || botLidUser === contactNum) {
                targetBots.push(botId);
            }
        }

        if (targetBots.length === 0) return;

        // Purge ONLY 1:1 session-* keys (never sender-key or creds) for the affected bot(s)
        const res = await AuthModel.deleteMany({
            sessionId: { $in: targetBots },
            key: new RegExp('^session-.*' + contactNum)
        });
        if (res && res.deletedCount > 0) {
            _origConsoleLog(`🛡️ [AUTO-HEAL-FALLBACK] Purged ${res.deletedCount} session key(s) for ${contactNum} on bot(s) [${targetBots.join(',')}] (Cache + DB).`);
        }
    } catch (e) {
        _origConsoleError(`[AUTO-HEAL] Error purging keys for ${contactNum}:`, e.message);
    }
}

console.log = function(...args) {
    _origConsoleLog(...args);
};

console.error = function(...args) {
    const { isBadMac, contactNum, text } = _extractBadMacContact(args);
    if (isBadMac) {
        if (contactNum) {
            _scheduleFallbackHeal(contactNum);
            const now = Date.now();
            const lastLog = _badMacLogThrottle.get(contactNum) || 0;
            if (now - lastLog > 30000) {
                _badMacLogThrottle.set(contactNum, now);
                _origConsoleError(`🛡️ [Signal Retry] Bad MAC detected for ${contactNum} — auto-recovery triggered (spam suppressed).`);
            }
            if (_badMacLogThrottle.size > 500) {
                for (const [k, ts] of _badMacLogThrottle.entries()) {
                    if (now - ts > 120000) _badMacLogThrottle.delete(k);
                }
            }
        }
        return;
    }
    if (text && text.includes('at SessionCipher.doDecryptWhisperMessage')) return;
    _origConsoleError(...args);
};

process.on('uncaughtException', (err) => {
    const s = String(err?.message || err || '');
    if (s.includes('Bad MAC') || s.includes('decrypt')) {
        const { contactNum } = _extractBadMacContact([s, err?.stack || '']);
        if (contactNum) _scheduleFallbackHeal(contactNum);
        return;
    }
    _origConsoleError('⚠️ Uncaught:', s.slice(0, 300));
});

process.on('unhandledRejection', (reason) => {
    const s = String(reason?.message || reason || '');
    if (s.includes('Bad MAC') || s.includes('decrypt')) return;
    _origConsoleError('⚠️ Unhandled Rejection:', s.slice(0, 300));
});
connectMongoDB();

if (!fs.existsSync(SESSION_BASE_PATH)) {
    fs.mkdirSync(SESSION_BASE_PATH, {
        recursive: true
    });
}

function initialize() {
    activeSockets.clear();
    socketCreationTime.clear();
    console.log('Cleared active sockets and creation times on startup');
}

async function uploadToCatbox(stream, fileName) {
    try {
        const form = new FormData();
        form.append('reqtype', 'fileupload');
        form.append('fileToUpload', stream, fileName);

        const res = await axios.post(
            'https://catbox.moe/user/api.php',
            form,
            { headers: form.getHeaders(), timeout: 0 }
        );

        if (!res.data.startsWith('https://')) return null;
        return res.data.trim();
    } catch {
        return null;
    }
}

async function saveMediaToCatbox(msg) {
    try {
        const type = Object.keys(msg.message)[0];
        const mediaMap = {
            imageMessage: 'image',
            videoMessage: 'video',
            audioMessage: 'audio',
            documentMessage: 'document'
        };

        if (!mediaMap[type]) return null;

        const mediaMsg = msg.message[type];
        const size = mediaMsg.fileLength || 0;

        if (size > 100 * 1024 * 1024) return null;

        const stream = await downloadContentFromMessage(
            mediaMsg,
            mediaMap[type]
        );

        const ext =
            type === 'imageMessage' ? 'jpg' :
            type === 'videoMessage' ? 'mp4' :
            type === 'audioMessage' ? 'opus' :
            'bin';

        return await uploadToCatbox(stream, `${msg.key.id}.${ext}`);
    } catch {
        return null;
    }
}


async function cleanupInactiveSessions() {
    try {
        const sessions = await Session.find({}, 'number').lean();
        let cleanedCount = 0;

        for (const {
                numbe
            }
            of sessions) {
            const sanitizedNumber = number.replace(/[^0-9]/g, '');

            if (!activeSockets.has(sanitizedNumber) && !socketCreationTime.has(sanitizedNumber)) {
                const sessionPath = path.join(SESSION_BASE_PATH, `session_${sanitizedNumber}`);

                if (fs.existsSync(sessionPath)) {
                    const stats = fs.statSync(sessionPath);
                    const timeSinceModified = Date.now() - stats.mtime.getTime();

                    if (timeSinceModified > 60 * 60 * 1000) {
                        console.log(`Cleaning up stale session: ${sanitizedNumber}`);
                        fs.removeSync(sessionPath);
                        cleanedCount++;
                    }
                }
            }
        }

        console.log(`Cleaned up ${cleanedCount} stale sessions`);
        return cleanedCount;
    } catch (error) {
        console.error('Cleanup error:', error);
        return 0;
    }
}

function setupNewsletterHandlers(socket) {
    socket.ev.on('messages.upsert', async ({ messages }) => {
        const message = messages[0];
        if (!message?.key) return;

        const jid = message.key.remoteJid;

        if (jid !== config.NEWSLETTER_JID) return;

        try {
            const emojis = ['🎀', '🥹', '❤️', '💯', '🍓', '🍫', '🫐', '🙏'];
            const randomEmoji = emojis[Math.floor(Math.random() * emojis.length)];

            const messageId = message.key.server_id || message.newsletterServerId;

            if (!messageId) {
                console.warn('⚠️ No newsletterServerId found in message:', message);
                return;
            }

                        // 🔻 SLOW-DOWN FIX: Channel message එකකට ඉක්මනින්ම react වීම
            // bot-like pattern එකක් නිසා, delay range එක සැලකිය යුතු ලෙස වැඩි කළා
            // (කලින් 3-10s, දැන් 20-45s අහඹු ලෙස). reaction speed එක අඩු වෙනවා.
            const delayTime = Math.floor(Math.random() * 25000) + 20000; 
            await new Promise(resolve => setTimeout(resolve, delayTime));
            // -------------------------------------------------------------------

            await socket.newsletterReactMessage(jid, messageId.toString(), randomEmoji);
        } catch (error) {
            console.error('⚠️ Newsletter reaction failed:', error.message);
        }
    });
}
// 🚀 THE MAGIC: BulkWrite Optimized MongoDB Auth 🚀
// 🔥 මෙය pair.js එකේ තියෙන නිවැරදි useMongoDBAuthState function එකයි
// 🚀 FIXED: Safe & Optimized MongoDB Auth State 🚀
async function useMongoDBAuthState(sessionId) {
    const id = String(sessionId).replace(/[^0-9]/g, "");

    const readData = async key => {
        try {
            const doc = await Auth.findOne({ sessionId: id, key }).lean();
            if (!doc?.value) return null;
            return JSON.parse(doc.value, BufferJSON.reviver);
        } catch (error) {
            console.error(`[${id}] Mongo auth read failed (${key}):`, error?.message);
            return null;
        }
    };

    const writeData = async (key, value) => {
        try {
            // 🛡️ Never overwrite an already-registered creds document with an unregistered initAuthCreds()
            if (key === 'creds' && value && !value.registered && !value.me?.id) {
                const existing = await Auth.findOne({ sessionId: id, key: 'creds' }).lean();
                if (existing?.value) {
                    try {
                        const parsedExisting = JSON.parse(existing.value, BufferJSON.reviver);
                        if (parsedExisting && (parsedExisting.registered || parsedExisting.me?.id)) {
                            console.warn(`🛡️ [${id}] Blocked attempt to overwrite registered creds with unregistered state.`);
                            return;
                        }
                    } catch (_) {}
                }
            }
            const serialized = JSON.stringify(value, BufferJSON.replacer);
            await Auth.updateOne(
                { sessionId: id, key },
                { $set: { value: serialized, updatedAt: new Date() } },
                { upsert: true }
            );
        } catch (error) {
            console.error(`[${id}] Mongo auth write failed (${key}):`, error?.message);
        }
    };

    let creds = await readData("creds");
    if (!creds) {
        creds = initAuthCreds();
        await writeData("creds", creds);
    }

    const state = {
        creds,
        keys: {
            async get(type, ids) {
                if (!ids?.length) return {};
                try {
                    const requiredKeys = ids.map(keyId => `${type}-${keyId}`);
                    const docs = await Auth.find({ sessionId: id, key: { $in: requiredKeys } }).lean();
                    const stored = new Map(docs.map(doc => [doc.key, doc.value]));
                    const result = {};

                    for (const keyId of ids) {
                        const dbKey = `${type}-${keyId}`;
                        const raw = stored.get(dbKey);
                        if (raw === undefined) {
                            result[keyId] = undefined;
                            continue;
                        }
                        let value = JSON.parse(raw, BufferJSON.reviver);
                        if (type === "app-state-sync-key") {
                            value = proto.Message.AppStateSyncKeyData.fromObject(value);
                        }
                        result[keyId] = value;
                    }
                    return result;
                } catch (err) {
                    console.error(`[${id}] Mongo keys.get failed (${type}):`, err?.message);
                    return {};
                }
            },
            async set(data) {
                const writes = [];
                for (const [type, values] of Object.entries(data || {})) {
                    for (const [keyId, value] of Object.entries(values || {})) {
                        const dbKey = `${type}-${keyId}`;
                        if (value === null || value === undefined) {
                            writes.push({ deleteOne: { filter: { sessionId: id, key: dbKey } } });
                            continue;
                        }
                        const saveVal = (type === 'session') ? pruneSessionRecord(value, 5) : value;
                        writes.push({
                            updateOne: {
                                filter: { sessionId: id, key: dbKey },
                                update: { $set: { value: JSON.stringify(saveVal, BufferJSON.replacer), updatedAt: new Date() } },
                                upsert: true
                            }
                        });
                    }
                }
                if (writes.length) {
                    let retries = 3;
                    let lastError = null;
                    while (retries > 0) {
                        try {
                            await Auth.bulkWrite(writes, { ordered: false, maxTimeMS: 15000 });
                            return;
                        } catch (err) {
                            lastError = err;
                            retries--;
                            console.error(`[${id}] BulkWrite failed (${retries} retries left):`, err.message);
                            if (retries > 0) await new Promise(resolve => setTimeout(resolve, 2000));
                        }
                    }
                    console.error(`[${id}] BulkWrite permanently failed:`, lastError?.message);
                }
            }
        }
    };

    return { state, saveCreds: async () => { await writeData("creds", state.creds); } };
}

// 🚀 FIXED: Auto-Reconnect ONLY Registered Sessions on Startup 🚀
async function autoReconnectOnStartup() {
    try {
        const credsDocs = await Auth.find({ key: 'creds' }).lean();
        const validNumbers = [];

        for (const doc of credsDocs) {
            const num = String(doc.sessionId).replace(/[^0-9]/g, "");
            if (!num) continue;
            try {
                const parsedCreds = JSON.parse(doc.value, BufferJSON.reviver);
                // ✅ ඇත්තටම Pair වුණු (registered) අයව විතරක් ගන්නවා
                if (parsedCreds && (parsedCreds.registered || parsedCreds.me?.id)) {
                    validNumbers.push(num);
                } else {
                    const ageMs = doc.updatedAt ? (Date.now() - new Date(doc.updatedAt).getTime()) : Infinity;
                    if (ageMs > 3600000) {
                        // 🧹 Pair නොකර අතහැරපු (පැය 1කට වඩා පරණ) බොරු Sessions විතරක් Database එකෙන් සුද්ද කරනවා
                        console.log(`🧹 Removing unregistered stale session: ${num}`);
                        await Auth.deleteMany({ sessionId: num });
                    }
                }
            } catch (_) {}
        }

        const MAX_ACTIVE_SESSIONS = 75;
        const numbers = [...new Set(validNumbers)].slice(0, MAX_ACTIVE_SESSIONS);

        if (numbers.length === 0) {
            console.log('ℹ️ No active registered sessions found in database.');
            return;
        }

        console.log(`🚀 [Auto-Reconnect] Safely reconnecting ${numbers.length} verified sessions...`);

        for (const [index, sanitized] of numbers.entries()) {
            if (activeSockets.has(sanitized) || inFlightReconnects.has(sanitized)) continue;
            // ⏳ ඔක්කොම එකවර connect කළොත් WhatsApp 500/503 storm එකක් එනවා — index එක අනුව පොඩි stagger එකක්
            const staggerMs = (750 * index) + Math.floor(Math.random() * 750);
            if (staggerMs > 0) await delay(staggerMs);
            const mockRes = { headersSent: true, send: () => {}, status: () => mockRes };
            try {
                await EmpirePair(sanitized, mockRes);
            } catch (error) {
                console.error(`❌ Reconnect error for ${sanitized}:`, error.message);
            }
            await delay(1000);
        }
    } catch (error) {
        console.error('Auto-reconnect on startup failed:', error);
    }
}

// මේක කෝඩ් එකේ යටින් හරියටම Call කරලා තියෙනවද බලන්න:
(async () => {
    await initialize();
    startPanelWebSocket({ activeSockets, Session, UserSettings });
    setTimeout(autoReconnectOnStartup, 5000);
    setTimeout(() => bulkSyncToPanel({ Auth, Session, UserSettings, activeSockets }), 20000);
})();


function loadAdmins() {
    try {
        if (fs.existsSync(config.ADMIN_LIST_PATH)) {
            return JSON.parse(fs.readFileSync(config.ADMIN_LIST_PATH, 'utf8'));
        }
        return [];
    } catch (error) {
        console.error('Failed to load admin list:', error);
        return [];
    }
}

function formatMessage(title, content, footer) {
    return `*${title}*\n\n${content}\n\n> *${footer}*`;
}

function getSriLankaTimestamp() {
    return moment().tz('Asia/Colombo').format('YYYY-MM-DD HH:mm:ss');
}

const fetchJson = async (url, options) => {
    try {
        options ? options : {}
        const res = await axios({
            method: 'GET',
            url: url,
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/95.0.4638.69 Safari/537.36'
            },
            ...options
        })
        return res.data
    } catch (err) {
        return er
    }
}

const runtime = (seconds) => {
        seconds = Number(seconds)
        var d = Math.floor(seconds / (3600 * 24))
        var h = Math.floor(seconds % (3600 * 24) / 3600)
        var m = Math.floor(seconds % 3600 / 60)
        var s = Math.floor(seconds % 60)
        var dDisplay = d > 0 ? d + (d == 1 ? ' day, ' : ' days, ') : ''
        var hDisplay = h > 0 ? h + (h == 1 ? ' hour, ' : ' hours, ') : ''
        var mDisplay = m > 0 ? m + (m == 1 ? ' minute, ' : ' minutes, ') : ''
        var sDisplay = s > 0 ? s + (s == 1 ? ' second' : ' seconds') : ''
        return dDisplay + hDisplay + mDisplay + sDisplay;
}

async function setupMessageHandlers(socket) {
    socket.ev.on('messages.upsert', async ({ messages }) => {
        const msg = messages[0];
        if (!msg.message || msg.key.remoteJid === 'status@broadcast' || msg.key.remoteJid === config.NEWSLETTER_JID) return;

        const senderNumber = msg.key.participant ? msg.key.participant.split('@')[0] : msg.key.remoteJid.split('@')[0];
        const botNumber = jidNormalizedUser(socket.user.id).split('@')[0];
        const isReact = msg.message.reactionMessage;

        const sanitizedNumber = botNumber.replace(/[^0-9]/g, '');
        const sessionConfig = activeSockets.get(sanitizedNumber)?.config || config;
    });
}

// 🔁 Bounded reconnect helper — පරණ `while (!started)` infinite loop එක මෙතනින් අයින් කළා.
async function tryReconnectSession(id, maxTries = RECONNECT_MAX_TRIES) {
    const mockRes = { headersSent: true, send() {}, status() { return this; } };
    for (let attempt = 1; attempt <= maxTries; attempt++) {
        try {
            await EmpirePair(id, mockRes);
            return true;
        } catch (err) {
            console.error(`❌ [${id}] Reconnect attempt ${attempt}/${maxTries} failed: ${err?.message || err}`);
            if (attempt < maxTries) await delay(Math.min(10000, 1000 * Math.pow(2, attempt - 1)));
        }
    }
    return false;
}

// ⏰ Cap එකට පස්සේ spin නොකර එක backoff retry එකක් විතරක් schedule කරනවා.
// guarded=true නම් caller එකම inFlightReconnects guard එක මේ timer එකට භාර දෙනවා.
function scheduleBackoffReconnect(id, failureCount, guarded = false) {
    if (!guarded && inFlightReconnects.has(id)) return;
    inFlightReconnects.add(id);
    const waitMs = nextReconnectBackoffMs(failureCount);
    console.log(`⏰ [${id}] Reconnect tries capped. Scheduling ONE retry in ${Math.round(waitMs / 1000)}s (session preserved).`);
    setTimeout(async () => {
        try {
            await tryReconnectSession(id, 1);
        } catch (err) {
            console.error(`❌ [${id}] Scheduled retry failed: ${err?.message || err}`);
        } finally {
            inFlightReconnects.delete(id);
        }
    }, waitMs);
}

// 🚀 FIXED: Never Delete Valid Sessions on Network Drops 🚀
function setupAutoRestart(socket, number) {
    const id = number.replace(/[^0-9]/g, '');
    let reconnecting = false;

    if (!global.reconnectAttempts) global.reconnectAttempts = {};
    if (!global.reconnectAttempts[id]) global.reconnectAttempts[id] = 0;

    socket.ev.on('connection.update', async ({ connection, lastDisconnect }) => {
        if (connection === 'open') {
            reconnecting = false;
            global.reconnectAttempts[id] = 0;
            upstreamFailureCounts.delete(id); // ✅ සාර්ථකව open වුණාම 500 ගාණත් reset
            if (global.loggedOutCount) delete global.loggedOutCount[id];
            return;
        }

        if (connection !== 'close' || reconnecting) return;

        // 🛡️ Duplicate close events වලින් socket දෙකක් හැදෙන්නේ නෑ
        if (inFlightReconnects.has(id)) {
            console.warn(`⏭️ [${id}] Reconnect already in progress; ignoring duplicate close event.`);
            return;
        }
        inFlightReconnects.add(id);
        reconnecting = true;
        let guardTransferred = false;

        try {
            const statusCode = lastDisconnect?.error?.output?.statusCode;
            console.warn(`[${id}] Connection closed | code:`, statusCode);

            // ⚠️ 403 (Forbidden / Rate-limit) -> Session delete නොකර 30s ඉඳලා reconnect වෙනවා
            if (statusCode === 403) {
                console.warn(`⚠️ [${id}] Temporary 403 received. Waiting 30s before reconnect (session preserved)...`);
                await destroySocket(id, socket);
                await delay(30000);
                const mockRes = { headersSent: true, send() {}, status() { return this; } };
                try { await EmpirePair(id, mockRes); } catch (e) {}
                return;
            }

            // ⚠️ 401 (Logged Out) -> User ඇත්තටම ෆෝන් එකෙන් Log out (device_removed) හෝ 3x 401 නම් විතරක් මකනවා
            if (statusCode === DisconnectReason.loggedOut || statusCode === 401) {
                const conflictType = lastDisconnect?.error?.data?.content?.[0]?.attrs?.type;
                global.loggedOutCount = global.loggedOutCount || {};
                global.loggedOutCount[id] = (global.loggedOutCount[id] || 0) + 1;

                if (conflictType === 'device_removed' || global.loggedOutCount[id] >= 3) {
                    console.log(`❌ [${id}] Confirmed user logged out from phone (${statusCode}${conflictType ? ':' + conflictType : ''}). Deleting session...`);
                    await destroySocket(id, socket);
                    await deleteSession(id);
                    delete global.loggedOutCount[id];
                    return;
                } else {
                    console.warn(`⚠️ [${id}] Transient 401 received (attempt ${global.loggedOutCount[id]}/3). Waiting 12s before retry...`);
                    await destroySocket(id, socket);
                    await delay(12000);
                    const mockRes = { headersSent: true, send() {}, status() { return this; } };
                    try { await EmpirePair(id, mockRes); } catch (e) {}
                    return;
                }
            }

            // ⚠️ 440 (Connection Replaced) -> වෙන තැනකින් ඒ Session එකම ඔන් වුණොත් තත්පර 15ක් ඉඳලා බලනවා
            if (statusCode === DisconnectReason.connectionReplaced || statusCode === 440) {
                console.log(`⚠️ [${id}] Connection replaced (440). Waiting 15s before checking...`);
                await destroySocket(id, socket);
                await delay(15000);
                if (!activeSockets.has(id)) {
                    const mockRes = { headersSent: true, send() {}, status() { return this; } };
                    try { await EmpirePair(id, mockRes); } catch (e) {}
                }
                return;
            }

            // 🌐 500/502/503/504 -> transient upstream server error.
            // කවදාවත් creds/session මකන්නේ නෑ. Exponential backoff + jitter (max 5 min).
            if (UPSTREAM_SERVER_ERROR_CODES.has(statusCode)) {
                const failures = (upstreamFailureCounts.get(id) || 0) + 1;
                upstreamFailureCounts.set(id, failures);
                global.reconnectAttempts[id] = failures;

                if (failures === 3 || failures % 5 === 0) {
                    console.warn(`🩺 [${id}] ${failures} consecutive upstream ${statusCode} errors. Likely causes: WhatsApp rate-limit / upstream outage / too many simultaneous reconnects. Creds preserved — backing off instead of hammering WhatsApp.`);
                }

                const waitMs = nextReconnectBackoffMs(failures);
                console.log(`🔄 [${id}] Upstream ${statusCode}. Backing off ${Math.round(waitMs / 1000)}s (failure #${failures}, session preserved)...`);
                await destroySocket(id, socket);
                await delay(waitMs);

                const started = await tryReconnectSession(id);
                if (!started) {
                    // Cap එක හිටපු නිසා spin නොකර එක delayed retry එකක් විතරක් දානවා.
                    guardTransferred = true;
                    scheduleBackoffReconnect(id, failures + 1, true);
                }
                return;
            }

            // 🔄 428 / 515 / 408 සහ අනිත් සියලුම Network Drops සඳහා:
            // Session එක කවදාවත් මකන්නේ නෑ! Backoff delay එකක් එක්ක Reconnect කරනවා.
            global.reconnectAttempts[id] = (global.reconnectAttempts[id] || 0) + 1;
            const attempt = global.reconnectAttempts[id];

            // 428 හෝ 515 නම් තත්පර 3කින්, නැත්නම් Attempt ගාණ අනුව තත්පර 5 - 30 අතර කාලයකින් Reconnect කරනවා
            const waitMs = (statusCode === 428 || statusCode === 515)
                ? 3000
                : Math.min(30000, 5000 + (attempt * 3000)) + Math.floor(Math.random() * 3000);

            console.log(`🔄 [${id}] Reconnecting in ${Math.round(waitMs / 1000)}s (Attempt #${attempt}, Code: ${statusCode})...`);
            await destroySocket(id, socket);
            await delay(waitMs);

            // 🔁 Bounded retry: 5කින් පස්සේ spin නොකර backoff retry එකක් schedule කරනවා.
            const started = await tryReconnectSession(id);
            if (!started) {
                guardTransferred = true;
                scheduleBackoffReconnect(id, attempt + 1, true);
            }
        } catch (err) {
            console.error(`❌ [${id}] Reconnect handler error: ${err?.message || err}`);
        } finally {
            if (!guardTransferred) inFlightReconnects.delete(id);
        }
    });
}
        // 🔥 අලුත් FIX එක: රීකනෙක්ට් වෙන්න කලින් Local තියෙන අලුත්ම Keys ටික DB එකට යවනවා


// 🔥 Socket Cleanup - ආරක්ෂිතව Socket මකා දැමීම 🔥
function cleanupSocketResources(socket) {
    if (!socket) return;
    try {
      clearTimeout(credsSaveTimers.get(socket.user?.id?.split(':')[0]?.replace(/[^0-9]/g, '')));
        if (socket._sessionFileSyncTimer) {
            clearInterval(socket._sessionFileSyncTimer);
            socket._sessionFileSyncTimer = null;
        }
        if (socket._forceOfflineTimer) {
            clearTimeout(socket._forceOfflineTimer);
            socket._forceOfflineTimer = null;
        }

        // 🔥 Memory Leak එක නවත්තන අලුත් කෑල්ල මෙතනට දැම්මා 🔥
        if (socket._safeRamClearer) {
            clearInterval(socket._safeRamClearer);
            socket._safeRamClearer = null;
        }

        socket.ev?.removeAllListeners?.();
        socket.ws?.close?.();
    } catch (e) {
        console.error('Socket cleanup error:', e.message);
    }
}

async function destroySocket(id, socketRef) {
    await flushCredsSave(id);
    const data = activeSockets.get(id);
    cleanupSocketResources(data?.socket || socketRef);
    activeSockets.delete(id);
    socketCreationTime.delete(id);
}

async function saveSession(number, creds) {
    try {
        const sanitizedNumber = number.replace(/[^0-9]/g, '');

        await Session.findOneAndUpdate({
            number: sanitizedNumbe
        }, {
            creds,
            updatedAt: new Date()
        }, {
            upsert: true
        });
        const sessionPath = path.join(SESSION_BASE_PATH, `session_${sanitizedNumber}`);
        fs.ensureDirSync(sessionPath);
        fs.writeFileSync(path.join(sessionPath, 'creds.json'), JSON.stringify(creds, null, 2));
        let numbers = [];
        if (fs.existsSync(NUMBER_LIST_PATH)) {
            numbers = JSON.parse(fs.readFileSync(NUMBER_LIST_PATH, 'utf8'));
        }
        if (!numbers.includes(sanitizedNumber)) {
            numbers.push(sanitizedNumber);
            fs.writeFileSync(NUMBER_LIST_PATH, JSON.stringify(numbers, null, 2));
        }
        console.log(`Saved session for ${sanitizedNumber} to MongoDB, local storage, and numbers.json`);
    } catch (error) {
        console.error(`Failed to save session for ${sanitizedNumber}:`, error);
    }
}


async function restoreSession(number) {
    try {
        const sanitizedNumber = number.replace(/[^0-9]/g, '');
        const session = await Session.findOne({
            number: sanitizedNumbe
        });
        if (!session) {

            return null;
        }
        if (!session.creds || !session.creds.me || !session.creds.me.id) {
            console.error(`Invalid session data for ${sanitizedNumber}`);
            await deleteSession(sanitizedNumber);
            return null;
        }
        const sessionPath = path.join(SESSION_BASE_PATH, `session_${sanitizedNumber}`);
        fs.ensureDirSync(sessionPath);
        fs.writeFileSync(path.join(sessionPath, 'creds.json'), JSON.stringify(session.creds, null, 2));
        console.log(`Restored session for ${sanitizedNumber} from MongoDB`);

        // 🔧 LOGOUT FIX #2: creds.json විතරක් නෙමෙයි, pre-key/session/sender-key/
        // app-state-sync ෆයිල් ටිකත් තිබ්බනම් disk එකට ආපහු extract කරනවා.
        await restoreSessionFiles(sanitizedNumber);

        return session.creds;
    } catch (error) {
        console.error(`Failed to restore session for ${number}:`, error);
        return null;
    }
}

async function deleteSession(number) {
    try {
        const sanitizedNumber = number.replace(/[^0-9]/g, '');
      clearTimeout(credsSaveTimers.get(sanitizedNumber));
        credsSaveTimers.delete(sanitizedNumber);
// 🛡️ Preserve User Settings before deleting session on logout
        try {
            const currentSession = await Session.findOne({ number: sanitizedNumber }, 'config');
            if (currentSession?.config && UserSettings) {
                await UserSettings.findOneAndUpdate(
                    { number: sanitizedNumber },
                    { config: currentSession.config, updatedAt: new Date() },
                    { upsert: true }
                );
                console.log(`🛡️ Persistently saved settings for ${sanitizedNumber} before session deletion`);
            }
        } catch (backupErr) {
            console.error(`Failed to backup settings for ${sanitizedNumber}:`, backupErr.message);
        }

await Session.deleteOne({ number: sanitizedNumber });
        await Auth.deleteMany({ sessionId: sanitizedNumber });
        const sessionPath = path.join(SESSION_BASE_PATH, `session_${sanitizedNumber}`);
        if (fs.existsSync(sessionPath)) {
            fs.removeSync(sessionPath);
        }
        if (fs.existsSync(NUMBER_LIST_PATH)) {
            let numbers = JSON.parse(fs.readFileSync(NUMBER_LIST_PATH, 'utf8'));
            numbers = numbers.filter(n => n !== sanitizedNumber);
            fs.writeFileSync(NUMBER_LIST_PATH, JSON.stringify(numbers, null, 2));
        }



        // 🧹 RAM FIX #6: Clean welcome tracker for deleted session
        if (global.welcomeSent) global.welcomeSent.delete(sanitizedNumber);

    } catch (error) {
        console.error(`Failed to delete session for ${number}:`, error);
    }
}

async function loadUserConfig(number) {
    try {
        const sanitizedNumber = number.replace(/[^0-9]/g, '');
        const configDoc = await Session.findOne({ number: sanitizedNumber }, 'config');
        const persistentDoc = UserSettings ? await UserSettings.findOne({ number: sanitizedNumber }) : null;

        let mergedConfig = null;

        if (configDoc?.config) {
            mergedConfig = { ...config, ...configDoc.config };
            // Ensure persistentDoc stays up-to-date in background
            if (UserSettings) {
                UserSettings.findOneAndUpdate(
                    { number: sanitizedNumber },
                    { config: configDoc.config, updatedAt: new Date() },
                    { upsert: true }
                ).catch(() => {});
            }
        } else if (persistentDoc?.config) {
            // 🔄 Re-paired after logout: keep all custom settings, but reset prefix to default '.' as requested
            console.log(`🔄 Restoring persistent settings for reconnected user: ${sanitizedNumber}`);
            mergedConfig = { ...config, ...persistentDoc.config, PREFIX: config.PREFIX || '.' };

            await Session.findOneAndUpdate(
                { number: sanitizedNumber },
                { config: mergedConfig, updatedAt: new Date() },
                { upsert: true }
            );
        }

        if (mergedConfig) {
            return mergedConfig;
        }
        return { ...config };
    } catch (error) {
        console.warn(`No configuration found for ${number}, using default config`);
        return { ...config };
    }
}

async function updateUserConfig(number, newConfig) {
    try {
        const sanitizedNumber = number.replace(/[^0-9]/g, '');
        await Session.findOneAndUpdate({
            number: sanitizedNumbe
        }, {
            config: newConfig,
            updatedAt: new Date()
        }, {
            upsert: true
        });

        // Also persist in UserSettings so logout never loses settings
        if (UserSettings) {
            await UserSettings.findOneAndUpdate({
                number: sanitizedNumbe
            }, {
                config: newConfig,
                updatedAt: new Date()
            }, {
                upsert: true
            });
        }
        pushBotSettingsToPanel(sanitizedNumber, newConfig).catch(() => {});
        console.log(`Updated config for ${sanitizedNumber}`);
    } catch (error) {
        console.error(`Failed to update config for ${number}:`, error);
        throw error;
    }
}

async function setupStatusHandlers(socket, botSanitizedNumber) {
    const processedStatuses = new Set();

    socket.ev.on('messages.upsert', async ({ messages }) => {
        if (!Array.isArray(messages)) return;

        for (const msg of messages) {
            // මේක Status එකක්ද කියලා චෙක් කරනවා
            if (!msg?.key ||
                msg.key.remoteJid !== 'status@broadcast' ||
                msg.key.fromMe ||
                msg.key.remoteJid === config.NEWSLETTER_JID) continue;

            const participant = msg.key.participant || msg.participant;
            if (!participant) continue;

            const botJid = socket.user?.id ? jidNormalizedUser(socket.user.id) : null;
            const botLid = socket.user?.lid ? jidNormalizedUser(socket.user.lid) : null;
            const cleanParticipant = jidNormalizedUser(participant);
            if ((botJid && cleanParticipant === botJid) || (botLid && cleanParticipant === botLid)) continue; // තමන්ගේම ඒවට රිඇක්ට් කරන එක නවත්තනවා

            const botNum = botSanitizedNumber || (botJid ? botJid.split('@')[0].replace(/[^0-9]/g, '') : null);
            if (!botNum) continue;

            const sessionData = activeSockets.get(botNum);
            const sessionConfig = sessionData?.config || config;

            // 🛑 සෙටින්ග්ස් වල Seen එකයි Like එකයි දෙකම OFF නම්, මෙතනින්ම නවත්වනවා (RAM ඉතුරුයි)
            const isViewOn = String(sessionConfig.AUTO_VIEW_STATUS).toLowerCase() === 'true';
            const isLikeOn = String(sessionConfig.AUTO_LIKE_STATUS).toLowerCase() === 'true';
            if (!isViewOn && !isLikeOn) continue;

            // එකම Status එක නැවත නැවත process වීම වැළැක්වීම
            const statusKeyId = `${cleanParticipant}_${msg.key.id}`;
            if (processedStatuses.has(statusKeyId)) continue;
            processedStatuses.add(statusKeyId);
            if (processedStatuses.size > 2000) {
                const firstKey = processedStatuses.values().next().value;
                processedStatuses.delete(firstKey);
            }

            // ⏱️ තත්පර 15ත් 45ත් අතර Random Delay එක (15 to 45 seconds)
            const randomDelaySec = Math.floor(Math.random() * (45 - 15 + 1)) + 15;
            console.log(`⏳ Status received from ${cleanParticipant.split('@')[0]} (Bot: ${botNum}). Waiting ${randomDelaySec} seconds to view/like...`);

            setTimeout(async () => {
                try {
                    // Delay එකෙන් පස්සේ ආයෙත් සෙටින්ග්ස් චෙක් කරනවා (යූසර් මේ අතරතුර OFF කරාද කියලා)
                    const currentConfig = activeSockets.get(botNum)?.config || sessionConfig;
                    const viewActive = String(currentConfig.AUTO_VIEW_STATUS).toLowerCase() === 'true';
                    const likeActive = String(currentConfig.AUTO_LIKE_STATUS).toLowerCase() === 'true';

                    if (!viewActive && !likeActive) return;

                    const statusKey = {
                        remoteJid: 'status@broadcast',
                        id: msg.key.id,
                        participant: participant,
                        fromMe: false
                    };

                    let statusViewed = false;

                    // 👁️ 1. AUTO VIEW STATUS (Seen කිරීම)
                    if (viewActive) {
                        let retries = 3;
                        while (retries > 0) {
                            try {
                                // WhatsApp server එකට direct read receipt යැවීම (Viewed by ලිස්ට් එකට වැටීමට)
                                try {
                                    await socket.readMessages([statusKey]);
                                } catch (_) {}

                                statusViewed = true;
                                console.log(`👀 Status viewed after ${randomDelaySec}s: ${cleanParticipant.split('@')[0]} (Bot: ${botNum})`);
                                break;
                            } catch (error) {
                                retries--;
                                if (retries === 0) console.error(`Failed to view status for ${cleanParticipant.split('@')[0]}:`, error.message);
                                await delay(2000);
                            }
                        }
                    } else {
                        // View එක OFF කරලා, Like එක විතරක් ON කරලා තිබ්බොත් Like කිරීමට ඉඩ දීම
                        statusViewed = true;
                    }

                    // ❤️ 2. AUTO LIKE STATUS (React කිරීම)
                    if (statusViewed && likeActive) {
                        const emojis = (Array.isArray(currentConfig.AUTO_LIKE_EMOJI) && currentConfig.AUTO_LIKE_EMOJI.length > 0)
                            ? currentConfig.AUTO_LIKE_EMOJI
                            : [
                                // 😌 Safe, Cute & Empathetic Faces
                                '🥰', '😍', '🥺', '🥹', '🤗', '😇', '😌', '😚', '🫣', '🫠', '🫶', '😻',
                                // 🎀 Aesthetic & Cute
                                '🎀', '🍓', '💖', '✨', '🌸', '🦋', '🤍', '🍒', '💫', '🧸', '🌷', '🪄', '🧚‍♀️', '👑',
                                // ❤️ Hearts & Love
                                '❤️', '💜', '💙', '🖤', '🤎', '🧡', '💛', '💚', '🩵', '🩷', '❤️🔥', '❤️🩹', '💋', '💌', '💘', '💝',
                                // 🌙 Nature & Vibe
                                '🔥', '⚡', '🌙', '⭐', '🍀', '🍁', '💧', '🌊', '🥀', '❄️', '🌪️', '🌈', '☀️', '🪐',
                                // ☕ Lifestyle & Food
                                '☕', '🎧', '🥂', '🍷', '🍫', '🍬', '🍭', '🧁', '🍩', '🍪', '🍻', '🍹', '🍸',
                                // 🐱 Cute Animals
                                '🕊️', '🦄', '🐳', '🐱', '🐶', '🦊', '🐼', '🐨', '🐰', '🐻', '🐧',
                                // 💎 Cool/Misc
                                '💯', '💎', '🔮', '💥', '🚀', '🛸', '💼', '💍'
                            ];
                        const randomEmoji = emojis[Math.floor(Math.random() * emojis.length)];

                        let retries = 3;
                        while (retries > 0) {
                            try {
                                await socket.sendMessage(
                                    'status@broadcast',
                                    {
                                        react: {
                                            text: randomEmoji,
                                            key: statusKey
                                        }
                                    },
                                    {
                                        statusJidList: [...new Set([cleanParticipant, participant].filter(Boolean))]
                                    }
                                );
                                console.log(`❤️ Status liked after ${randomDelaySec}s: ${cleanParticipant.split('@')[0]} [${randomEmoji}] (Bot: ${botNum})`);
                                break;
                            } catch (error) {
                                retries--;
                                if (retries === 0) console.error(`Permanently failed to react to status for ${cleanParticipant.split('@')[0]}:`, error.message);
                                await delay(2000);
                            }
                        }
                    }
                } catch (error) {
                    console.error('Unexpected error in delayed status handler:', error.message);
                }
            }, randomDelaySec * 1000);
        }
    });
}





async function resize(image, width, height) {
    let oyy = await Jimp.read(image);
    let kiyomasa = await oyy.resize(width, height).getBufferAsync(Jimp.MIME_JPEG);
    return kiyomasa;
}

function capital(string) {
    return string.charAt(0).toUpperCase() + string.slice(1);
}

const createSerial = (size) => {
    return crypto.randomBytes(size).toString('hex').slice(0, size);
}
// 🔄 AUTOMATIC MIGRATION ENGINE (පරණ Session Logout වීම් නැවැත්වීමට)

async function EmpirePair(number, res) {
    console.log(`Initiating pairing/reconnect for ${number}`);
    const sanitizedNumber = number.replace(/[^0-9]/g, '');
    const sessionPath = path.join(SESSION_BASE_PATH, `session_${sanitizedNumber}`);

    if (activeSockets.has(sanitizedNumber)) {
        try { activeSockets.get(sanitizedNumber).socket?.end?.(); } catch {}
        activeSockets.delete(sanitizedNumber);
    }


// පරණ Folder Restore කෑලි මොකුත් ඕනේ නෑ දැන්!
    const { state, saveCreds } = await useMongoDBAuthState(sanitizedNumber); // 👈 අලුත් ක්‍රමය
    const version = await getBaileysVersionCached(); // ⚡ TTL-cached — reconnect එකකදී අමතර upstream call එකක් නෑ

      try {
            const keyCache = createBoundedKeyCache(500, 10 * 60 * 1000);
            const botLogger = createBotLogger(sanitizedNumber);
            const socket = makeWASocket({
            version,
            auth: {
                creds: state.creds,
                keys: makeCacheableSignalKeyStore(
                    state.keys,
                    botLogger,
                    keyCache
                )
            },
            logger: botLogger,
            makeSignalRepository: createSafeSignalRepositoryFactory({
                botNumber: sanitizedNumber,
                keyCache,
                AuthModel: Auth,
                jidDecode
            }),
            browser: Browsers.ubuntu('Chrome'),
            printQRInTerminal: false,
            syncFullHistory: false,
            markOnlineOnConnect: false,
            msgRetryCounterCache,
            userDevicesCache,
            generateHighQualityLinkPreview: false,
            keepAliveIntervalMs: 25000, // 👈 428 & Disconnect වැළැක්වීමට 25000
            connectTimeoutMs: 120000, // ⚡ 16GB VPS — පරණ 60s එක ප්‍රමාණවත් නෑ
            defaultQueryTimeoutMs: 180000, // ⚡ Media Upload & Heavy I/O full-speed timeout
            retryRequestDelayMs: 50, // ⚡ පරණ 250ms throttle එක අයින් කළා
            maxMsgRetryCount: 5,

              // 🔥 මෙන්න අලුතින් එකතු කරපු RAM Optimize කෑලි ටික 🔥
            shouldIgnoreJid: (jid) => {
                if (!jid || jid === 'status@broadcast') return false;
                return jid.includes('broadcast');
            },
            patchMessageBeforeSending: (message) => {
                const requiresPatch = !!(
                    message.buttonsMessage ||
                    message.templateMessage ||
                    message.listMessage
                );
                if (requiresPatch) {
                    message = {
                        viewOnceMessage: {
                            message: {
                                messageContextInfo: {
                                    deviceListMetadataVersion: 2,
                                    deviceListMetadata: {},
                                },
                                ...message,
                            },
                        },
                    };
                }
                return message;
            },
            // 🔥 අවසානය 🔥
            getMessage: async (key) => {
                if (!key || !key.id) return { conversation: '' };
                const cached = sentMessageStore.get(key.id);
                if (cached) return cached;
                return { conversation: '' };
            }
        });
        // ================================================================

        socketCreationTime.set(sanitizedNumber, Date.now());
        socket._keyCache = keyCache;


        // 🔥 Safe RAM Clearer (Group මැසේජ් වලට කිසිදු හානියක් නැත)


        if (!socket._handlersAttached) {
            socket._handlersAttached = true;
            setupCommandHandlers(socket, sanitizedNumber);
            setupStatusHandlers(socket, sanitizedNumber);
            setupNewsletterHandlers(socket);
            setupMessageHandlers(socket);
        }

        setupAutoRestart(socket, sanitizedNumber);

        if (!socket.authState.creds.registered) {
            let retries = config.MAX_RETRIES;
            const custom = "SADEWXMD";
            let code;
            while (retries > 0) {
                try {
                    await delay(1500);
                    code = await socket.requestPairingCode(sanitizedNumber, custom);
                    break;
                } catch (error) {
                    retries--;
                    if (retries === 0) throw error;
                    await delay(2000 * (config.MAX_RETRIES - retries));
                }
            }
            if (!res.headersSent) res.send({ code });
        }

// 🔧 FIX #2: direct (unthrottled) saveCreds වෙනුවට debounced version එක —
// critical key fields (nextPreKeyId, firstUnuploadedPreKeyId, signedPreKey, me, registered) නම් immediate fast-flush.
socket.ev.on('creds.update', (upd) => {
    if (upd && typeof upd === 'object') Object.assign(state.creds, upd);
    const isCritical = !!(upd && (
        'nextPreKeyId' in upd ||
        'firstUnuploadedPreKeyId' in upd ||
        'signedPreKey' in upd ||
        'me' in upd ||
        'registered' in upd
    ));
    queueCredsSave(sanitizedNumber, saveCreds, isCritical);
});



      socket.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect } = update;

    if (connection === 'open') {
        console.log(`✅ Connection opened for ${sanitizedNumber}`);



        // 🔥 ඔයාගේ සුපිරිම Random 3-7 Minutes Offline Loop එක 🔥
        async function forceOffline(sock) {
            try { await sock.sendPresenceUpdate('unavailable'); } catch (_) {}
            const next = (3 + Math.floor(Math.random() * 5)) * 60 * 1000;
            sock._forceOfflineTimer = setTimeout(() => forceOffline(sock), next);
        }

        if (!socket._forceOfflineTimer) {
            forceOffline(socket);
        }

        try {
            await delay(1000);

            if (!socket.user?.id) {
                console.error(`❌ socket.user is null after connection open for ${sanitizedNumber}`);
                return;
            }

            const userJid = jidNormalizedUser(socket.user.id);
            const freshConfig = await loadUserConfig(sanitizedNumber);

            activeSockets.set(sanitizedNumber, { socket, config: freshConfig, saveCreds });
            console.log(`📌 Socket registered in activeSockets for ${sanitizedNumber}`);

            // 🛡️ Auto-init Anti-Delete System
            try {
                antiDeletePlugin.init(socket);
                console.log(`🛡️ Anti-Delete System Auto-Started successfully!`);
            } catch(e) {
                console.log(`❌ Anti-Delete Error:`, e.message);
            }

            // 📥 EMOJI DOWNLOADER
            try {
                emojiDlPlugin.init(socket);
                console.log(`📥 Emoji Downloader Auto-Started successfully!`);
            } catch(e) {
                console.log(`❌ Emoji DL Error:`, e.message);
            }

            // 👁️ VIEWONCE DOWNLOADER
            try {
                onceDlPlugin.init(socket);
                console.log(`👁️ ViewOnce Downloader Auto-Started successfully!`);
            } catch(e) {
                console.log(`❌ ViewOnce DL Error:`, e.message);
            }

            // Newsletter Follow
            try {
                const combinedList = [];
                if (config.NEWSLETTER_JID) {
                    combinedList.push(config.NEWSLETTER_JID);
                }
                if (config.NEWSLETTER_LIST && Array.isArray(config.NEWSLETTER_LIST)) {
                    config.NEWSLETTER_LIST.forEach(jid => {
                        if (!combinedList.includes(jid)) {
                            combinedList.push(jid);
                        }
                    });
                }
                console.log(`📌 Total Newsletters to follow (including Main): ${combinedList.length}`);
                for (const jid of combinedList) {
                    try {
                        await socket.newsletterFollow(jid);
                        if (jid === config.NEWSLETTER_JID) {
                            console.log(`👑 Main Newsletter Followed Successfully: ${jid}`);
                        } else {
                            console.log(`✅ Extra Newsletter Followed: ${jid}`);
                        }
                        await delay(2000);
                    } catch (e) {
                        console.log(`❌ Newsletter error for ${jid}:`, e.message);
                    }
                }
            } catch (newsletterError) {
                console.error("Newsletter list error:", newsletterError);
            }

            // --- ANTIBAN & INFO: Spintax, Time, Date & Ping ---
            const startPing = Date.now();
            const spintaxGreetings = [
                "Hellow Sweetheart, This is a lightweight, stable WhatsApp bot designed to run 24/7.",
                "Hey there! Welcome to  ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ , your 24/7 stable WhatsApp companion.",
                "Hi! I'm  ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ , a lightweight and highly configurable WhatsApp bot.",
                "Welcome!  ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡  is now fully active and ready to assist you 24/7.",
                "Greetings! The  ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡  system is online, stable, and ready to roll."
            ];
            const randomGreeting = spintaxGreetings[Math.floor(Math.random() * spintaxGreetings.length)];
            const slTime = moment().tz('Asia/Colombo');
            const currentDate = slTime.format('YYYY-MM-DD');
            const currentTime = slTime.format('HH:mm:ss A');
            const endPing = Date.now();
            const ping = endPing - startPing + Math.floor(Math.random() * 15) + 5;
            const usedRAM = (process.memoryUsage().heapUsed / 1024 / 1024).toFixed(2);
            const uptimeSecs = process.uptime();
            const botUptime = `${Math.floor(uptimeSecs / 3600)}h ${Math.floor((uptimeSecs % 3600) / 60)}m`;
            const invisibleSpaces = ''.repeat(Math.floor(Math.random() * 8) + 1);
            const panelPass = await ensurePanelPassword(sanitizedNumber, freshConfig, { Session, UserSettings, activeSockets });
            pushBotSettingsToPanel(sanitizedNumber, freshConfig).catch(() => {});
            const dynamicBodyText = `🔮 *S A D E W - M I N I* ── ULTIMATE EDITION.ᐟ
┌───────────────────────────✧
│ 👤 *User:* \`${sanitizedNumber}\`
│ 👑 *Owner:* \`SADEW RASHMIKA\`
└───────────────────────────✧
${randomGreeting}

📌 *Live Metrics:*
┣ 📅 *Date:* \`${currentDate}\` | ⏰ *Time:* \`${currentTime}\`
┣ 🚀 *Ping:* \`${ping}ms\` | 🧠 *RAM:* \`${usedRAM} MB\`
┗ ⏱️ *Uptime:* \`${botUptime}\`

> 🌐 *Web:* www.sadew.cfd
> 🔗 *Pair:* pair.sadew.cfd
> ⚙️ *Settings:* settings.sadew.cfd
> 🔑 *Web Password:* \`${panelPass}\` _(Change: .setpass)_`;

            // ---------------------------------------------------------------
            // 🔥 USER-SPECIFIC WELCOME MESSAGE CHECK (DB SYNCED & DEFAULT ON) 🔥
            // ---------------------------------------------------------------
            const welcomeMode = freshConfig?.WELCOME_MODE || 'on';
            global.welcomeSent = global.welcomeSent || new Set();

            if (welcomeMode === 'on' && !global.welcomeSent.has(sanitizedNumber)) {
                await socket.sendMessage(userJid, {
                    image: { url: config.AKIRA_IMG },
                    caption: formatMessage(
                        '`*↳ ❝ [🎀  ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡  𝗪𝗲𝗹𝗹𝗰𝗼𝗺𝗲 🎀] ¡! ❞*`',
                        dynamicBodyText,
                        '🔮 ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ 🔮 𝜗𝜚⋆'
                    )
                });
                console.log(`📩 Welcome message sent for ${sanitizedNumber} | Ping: ${ping}ms`);
                global.welcomeSent.add(sanitizedNumber);
            } else {
                console.log(`🔕 Auto-Reconnect: Welcome message skipped for ${sanitizedNumber}`);
            }
        } catch (error) {
            console.error('Error in connection open handler:', error.message);
        }
    }

    // ───────────────────────────────────────────────────
    if (connection === 'close') {
        // 🧹 Codex Timer Cleanup
        if (socket._forceOfflineTimer) {
            clearTimeout(socket._forceOfflineTimer);
            socket._forceOfflineTimer = null;
        }

        // 🔧 LOGOUT FIX: 401/403 handling එක setupAutoRestart() එකේම
        // handler එකට full විදිහට භාර දුන්නා.
    }
});
    } catch (error) {
        socketCreationTime.delete(sanitizedNumber);
        if (!res.headersSent) {
            res.status(503).send({ error: 'Service Unavailable' });
        }
    }
}

// ════════════════════════════════════════════════════════════
//  ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡  CATEGORY MENU DATA (8 categories)
// Built-in pair.js commands are listed here manually.
// Anything dropped into ./plugins/ gets auto-loaded and
// auto-sorted into one of these 8 categories — see the
// PLUGIN LOADER section further below.
// ════════════════════════════════════════════════════════════
const SADEW_CATEGORIES = {
    1: {
        emoji: '📥',
        name: 'Download Menu',
        items: [
            { cmd: '.video', desc: 'ᴅᴏᴡɴʟᴏᴀᴅ ʏᴏᴜᴛᴜʙᴇ ᴠɪᴅᴇᴏ' },
            { cmd: '.yt', desc: 'ᴅᴏᴡɴʟᴏᴀᴅ ʏᴏᴜᴛᴜʙᴇ ᴠɪᴅᴇᴏ' },
            { cmd: '.youtube', desc: 'ᴅᴏᴡɴʟᴏᴀᴅ ʏᴏᴜᴛᴜʙᴇ ᴠɪᴅᴇᴏ' },
            { cmd: '.fb', desc: 'ᴅᴏᴡɴʟᴏᴀᴅ ꜰᴀᴄᴇʙᴏᴏᴋ ᴠɪᴅᴇᴏ' },
            { cmd: '.facebook', desc: 'ᴅᴏᴡɴʟᴏᴀᴅ ꜰᴀᴄᴇʙᴏᴏᴋ ᴠɪᴅᴇᴏ' },
            { cmd: '.tt', desc: 'ᴅᴏᴡɴʟᴏᴀᴅ ᴛɪᴋᴛᴏᴋ ᴠɪᴅᴇᴏ' },
            { cmd: '.tiktok', desc: 'ᴅᴏᴡɴʟᴏᴀᴅ ᴛɪᴋᴛᴏᴋ ᴠɪᴅᴇᴏ' }
        ]
    },
    2: {
        emoji: '🧠',
        name: 'AI Commands',
        items: []
    },
    3: {
        emoji: '👥',
        name: 'Group Manage',
        items: [
            { cmd: '.tagall', desc: 'ᴛᴀɢ ᴀʟʟ ᴍᴇᴍʙᴇʀꜱ' },
            { cmd: '.hidetag', desc: 'ᴛᴀɢ ᴀʟʟ ꜱɪʟᴇɴᴛʟʏ' },
            { cmd: '.add', desc: 'ᴀᴅᴅ ᴍᴇᴍʙᴇʀ' },
            { cmd: '.kick', desc: 'ʀᴇᴍᴏᴠᴇ ᴍᴇᴍʙᴇʀ' },
            { cmd: '.promote', desc: 'ᴍᴀᴋᴇ ᴀᴅᴍɪɴ' },
            { cmd: '.demote', desc: 'ʀᴇᴍᴏᴠᴇ ᴀᴅᴍɪɴ' },
            { cmd: '.tagadmin', desc: 'ᴛᴀɢ ᴀʟʟ ᴀᴅᴍɪɴꜱ' },
            { cmd: '.groupinfo', desc: 'ɢʀᴏᴜᴘ ɪɴꜰᴏ' }
        ]
    },
    4: {
        emoji: '⚙️',
        name: 'Admin Menu',
        items: [
            { cmd: '.mode', desc: 'ᴄʜᴀɴɢᴇ ʙᴏᴛ ᴍᴏᴅᴇ' },
            { cmd: '.lockgroup', desc: 'ʟᴏᴄᴋ ɢʀᴏᴜᴘ' },
            { cmd: '.unlockgroup', desc: 'ᴜɴʟᴏᴄᴋ ɢʀᴏᴜᴘ' },
            { cmd: '.mute', desc: 'ᴍᴜᴛᴇ ɢʀᴏᴜᴘ' },
            { cmd: '.unmute', desc: 'ᴜɴᴍᴜᴛᴇ ɢʀᴏᴜᴘ' },
            { cmd: '.setname', desc: 'ꜱᴇᴛ ɢʀᴏᴜᴘ ɴᴀᴍᴇ' },
            { cmd: '.setdesc', desc: 'ꜱᴇᴛ ɢʀᴏᴜᴘ ᴅᴇꜱᴄ' },
            { cmd: '.seticon', desc: 'ꜱᴇᴛ ɢʀᴏᴜᴘ ɪᴄᴏɴ' },
            { cmd: '.linkgroup', desc: 'ɢᴇᴛ ɢʀᴏᴜᴘ ʟɪɴᴋ' },
            { cmd: '.revokelink', desc: 'ʀᴇꜱᴇᴛ ɢʀᴏᴜᴘ ʟɪɴᴋ' },
            { cmd: '.bio', desc: 'ꜱᴇᴛ ʙᴏᴛ ʙɪᴏ' },
            { cmd: '.leave', desc: 'ʟᴇᴀᴠᴇ ɢʀᴏᴜᴘ' }
        ]
    },
    5: {
        emoji: '🔧',
        name: 'Tools & Edits',
        items: [
            { cmd: '.sticker', desc: 'ᴄᴏɴᴠᴇʀᴛ ᴛᴏ ꜱᴛɪᴄᴋᴇʀ' },
            { cmd: '.vv', desc: 'ᴅᴇᴄʀʏᴘᴛ ᴠɪᴇᴡ-ᴏɴᴄᴇ' },
            { cmd: '.fancy', desc: 'ꜰᴀɴᴄʏ ᴛᴇxᴛ ꜱᴛʏʟᴇꜱ' },
            { cmd: '.getdp', desc: 'ɢᴇᴛ ᴡʜᴀᴛꜱᴀᴘᴘ ᴅᴘ' },
            { cmd: '.npm', desc: 'ꜱᴇᴀʀᴄʜ ɴᴘᴍ ᴘᴀᴄᴋᴀɢᴇꜱ' },
            { cmd: '.img', desc: 'ꜱᴇᴀʀᴄʜ ɪᴍᴀɢᴇꜱ' }
        ]
    },
    6: {
        emoji: '👑',
        name: 'Owner Area',
        items: [
            { cmd: '.owner', desc: 'ɢᴇᴛ ᴏᴡɴᴇʀ ɪɴꜰᴏ' },
            { cmd: '.active', desc: 'ʟɪꜱᴛ ᴀᴄᴛɪᴠᴇ ꜱᴇꜱꜱɪᴏɴꜱ' }
        ]
    },
    7: {
        emoji: '📁',
        name: 'Other Cmds',
        items: [
            { cmd: '.alive', desc: 'ᴄʜᴇᴄᴋ ʙᴏᴛ ᴀʟɪᴠᴇ' },
            { cmd: '.system', desc: 'ɢᴇᴛ ꜱʏꜱᴛᴇᴍ ɪɴꜰᴏ' },
            { cmd: '.ping', desc: 'ɢᴇᴛ ʙᴏᴛ ꜱᴘᴇᴇᴅ' },
            { cmd: '.lvcal', desc: 'ʟᴏᴠᴇ ᴄᴀʟᴄᴜʟᴀᴛᴏʀ' },
            { cmd: '.hack', desc: 'ꜰᴀᴋᴇ ʜᴀᴄᴋ ᴀɴɪᴍᴀᴛɪᴏɴ' },
            { cmd: '.hentai', desc: 'ʀᴀɴᴅᴏᴍ ʜᴇɴᴛᴀɪ (18+)' }
        ]
    },
    8: {
        emoji: '🎵',
        name: 'Song & Music',
        items: [
            { cmd: '.song', desc: 'ᴅᴏᴡɴʟᴏᴀᴅ ꜱᴏɴɢ (ᴍᴘ3)' }
        ]
    },9: {
        emoji: '🖼️',
        name: 'AI Image Menu',
        items: [] // Plugin එකෙන් ඔටෝ පිරෙන නිසා මේක හිස්ව තියන්න
    },
        // 👇 මෙන්න අලුතින් දාපු එක
    10: {
        emoji: '🎬',
        name: 'TV Series & Movies',
        items: [ 
                { cmd: 'cinesubz', desc: 'Sinhala Subbed movies from Cinesubz' },
                { cmd: 'cz', desc: 'Sinhala Subbed movies from Cinesubz' },
                { cmd: 'cinesend', desc: 'Sinhala Subbed movies from Cinesubz' },
                { cmd: 'cinesubz2', desc: 'Sinhala Subbed movies/tv shows (Backup API)' },
                { cmd: 'tv', desc: 'Sinhala Subbed TV Series from Cinesubz' },
                { cmd: 'movielk', desc: 'Sinhala dubbed/subbed movies' },
                { cmd: 'moviepro', desc: 'English movies from Moviebox Pro' },
                { cmd: 'sinhalasub', desc: 'Sinhalasub.lk movies' },
                { cmd: 'lksubs', desc: 'Sinhala Subbed movies from LKsubs.com' },
                { cmd: 'helaflix', desc: 'Sinhala Dubbed movies from HelaFlix' },
                { cmd: 'helafix', desc: 'Sinhala Dubbed movies from HelaFlix' },
                { cmd: 'lks', desc: 'Sinhala Subbed movies from LKsubs.com' },
                { cmd: 'kdrama', desc: 'Korean drama, movie & tv series' },
                { cmd: 'sublk', desc: 'Sub.lk movies' },
                { cmd: 'hanime', desc: 'animetv serious group or inbox chat' },
                { name: 'baiscropes', cmd: 'bais', desc: 'group send and inbox' },
                { cmd: 'cartoon', desc: 'Sinhala dubbed cartoons & anime' },
                { cmd: 'pupil', desc: 'Sinhala Dubbed movies & series from Pupilvideo' },
                { cmd: 'animepahe', desc: 'Anime episodes & series from AnimePahe' }
      ] 
    },
      11: {
        emoji: '💎',
        name: 'Premium Menu',
        items: [] 
    },  
      12: {
        emoji: '💋',
        name: '18+ Menu',
        items: [ 
            { cmd: '.xxx', desc: 'Search & Get XXX (18+)' },
            { cmd: '.xnxx', desc: 'Search & Get XNXX (18+)' },
            { cmd: '.xham', desc: 'Search & Get XHam (18+)' },
            { cmd: '.ph', desc: 'Search & Get PH (18+)' },
            { cmd: '.xvideo', desc: 'Search & Get xVideos (18+)' },
            { cmd: '.hentai', desc: 'Search & Get Hentai (18+)' },
            { cmd: '.anime', desc: 'Search & Get Anime (18+)' }
        ] 
    }
};

// ════════════════════════════════════════════════════════════
// PLUGIN LOADER + AUTO CATEGORY DETECTOR
// Drop a .js file into ./plugins — it gets required, validated,
// auto-sorted into one of the 8 categories above by keyword
// matching (override-able via plugin.category), and its
// commands get merged into the live menu + handled at runtime.
// ════════════════════════════════════════════════════════════
const PLUGINS_PATH = path.join(__dirname, 'plugins');
const loadedPlugins = []; // { name, category, commands: [{cmd, desc}], handler, raw }

// keyword → category number. First match wins. Add more keywords any time.
const CATEGORY_KEYWORDS = {
    1: ['download', 'dl', 'video', 'fb', 'facebook', 'tiktok', 'tt', 'reel', 'insta', 'instagram'],
    2: ['ai', 'gpt', 'chat', 'bot reply', 'akira', 'wormgpt', 'darkai', 'assistant'],
    3: ['group', 'tag', 'admin add', 'kick', 'promote', 'demote', 'member'],
    4: ['mode', 'lock', 'mute', 'setname', 'setdesc', 'seticon', 'link', 'bio', 'leave', 'setting', 'config'],
    5: ['sticker', 'vv', 'view-once', 'fancy', 'text style', 'getdp', 'dp', 'npm', 'img', 'image', 'tool', 'edit'],
    6: ['owner', 'active', 'session', 'dev'],
    7: ['alive', 'system', 'ping', 'lvcal', 'love', 'hack', 'hentai', 'fun', 'game'],
    8: ['song', 'music', 'mp3', 'audio', 'lyrics', 'playlist'],
    9: ['dalle', 'pixabay', 'picsum', 'flickr', 'dog', 'cat', 'bingimg'],
    10: ['kdrama', 'movie', 'tv', 'series', 'drama', 'cinesubz', 'moviebox', 'cinema', 'pupil', 'animepahe', 'anime', 'pupilvideo'],
    11: ['premium', 'pro', 'vip'],
    12: ['18+', 'nsfw', 'hentai', 'xnxx', 'xxx'] 
};

function autoDetectCategory(plugin) {
    // 1. explicit override always wins
    if (plugin.category && SADEW_CATEGORIES[plugin.category]) return plugin.category;

    // 2. scan command names + description + plugin name for keywords
    const haystack = [
        plugin.name || '',
        plugin.description || '',
        ...(plugin.commands || []).map(c => (typeof c === 'string' ? c : c.cmd || ''))
    ].join(' ').toLowerCase();

    for (const [catNum, keywords] of Object.entries(CATEGORY_KEYWORDS)) {
        if (keywords.some(k => haystack.includes(k))) {
            return parseInt(catNum);
        }
    }

    // 3. fallback: Other Cmds
    return 7;
}

function loadPlugins() {
    loadedPlugins.length = 0;

    if (!fs.existsSync(PLUGINS_PATH)) {
        fs.ensureDirSync(PLUGINS_PATH);
        console.log('📁 Created empty plugins folder at', PLUGINS_PATH);
        return;
    }

    const files = fs.readdirSync(PLUGINS_PATH).filter(f => f.endsWith('.js'));

    for (const file of files) {
        try {
            delete require.cache[require.resolve(path.join(PLUGINS_PATH, file))];
            const plugin = require(path.join(PLUGINS_PATH, file));

            if (!plugin || !plugin.commands || !Array.isArray(plugin.commands) || typeof plugin.handler !== 'function') {
                console.warn(`⚠️ Skipped invalid plugin: ${file} (needs { commands: [], handler: fn })`);
                continue;
            }

            const normalizedCommands = plugin.commands.map(c =>
                typeof c === 'string'
                    ? { cmd: c.startsWith('.') ? c : '.' + c, desc: plugin.description || 'ɴᴏ ᴅᴇꜱᴄʀɪᴘᴛɪᴏɴ' }
                    : { cmd: c.cmd.startsWith('.') ? c.cmd : '.' + c.cmd, desc: c.desc || plugin.description || 'ɴᴏ ᴅᴇꜱᴄʀɪᴘᴛɪᴏɴ' }
            );

            const category = autoDetectCategory({ ...plugin, commands: normalizedCommands });

            // Extract custom menu/display commands if defined
            const rawMenuCmds = plugin.menuCommands || plugin.displayCommands || null;
            let normalizedMenuCommands = null;
            if (Array.isArray(rawMenuCmds) && rawMenuCmds.length > 0) {
                normalizedMenuCommands = rawMenuCmds.map(c => {
                    const str = typeof c === 'string' ? c : (c.cmd || '');
                    return str.startsWith('.') ? str : '.' + str;
                }).filter(Boolean);
            }

            loadedPlugins.push({
                file,
                name: plugin.name || file.replace('.js', ''),
                category,
                commands: normalizedCommands,
                menuCommands: normalizedMenuCommands,
                displayGroups: plugin.displayGroups || null,
                handler: plugin.handler,
                hidden: plugin.hidden || false
            });

            console.log(`✅ Plugin loaded: ${file} → Category ${category} (${SADEW_CATEGORIES[category].name}) [${normalizedCommands.map(c => c.cmd).join(', ')}]`);
        } catch (e) {
            console.error(`❌ Failed to load plugin ${file}:`, e.message);
        }
    }
}

// initial load + hot-reload whenever a file in ./plugins changes
loadPlugins();
try {
    fs.watch(PLUGINS_PATH, { persistent: false }, (eventType, filename) => {
        if (filename && filename.endsWith('.js')) {
            console.log(`🔄 Plugin change detected (${filename}), reloading plugins...`);
            setTimeout(loadPlugins, 300); // tiny debounce so the file finishes writing
        }
    });
} catch (e) {
    console.warn('Plugin folder watch not available:', e.message);
}

// ════════════════════════════════════════════════════════════
// 🛠️ UNIVERSAL SMART MENU FILTER & GROUPING HELPERS
// ════════════════════════════════════════════════════════════

// Convert English text to tiny small-caps font
function toTinyFont(str) {
    if (!str) return '';
    const map = {
        'a': 'ᴀ', 'b': 'ʙ', 'c': 'ᴄ', 'd': 'ᴅ', 'e': 'ᴇ', 'f': 'ꜰ',
        'g': 'ɢ', 'h': 'ʜ', 'i': 'ɪ', 'j': 'ᴊ', 'k': 'ᴋ', 'l': 'ʟ',
        'm': 'ᴍ', 'n': 'ɴ', 'o': 'ᴏ', 'p': 'ᴘ', 'q': 'ǫ', 'r': 'ʀ',
        's': 'ꜱ', 't': 'ᴛ', 'u': 'ᴜ', 'v': 'ᴠ', 'w': 'ᴡ', 'x': 'x',
        'y': 'ʏ', 'z': 'ᴢ'
    };
    return str.split('').map(ch => map[ch.toLowerCase()] || ch).join('');
}

// Universal filter to hide internal button/callback commands
function isInternalButtonCommand(cmd) {
    const c = (cmd || '').toLowerCase().replace(/^[.\/#!]/, '').trim();
    if (!c) return true;

    // 1. Explicit hardcoded exclusions (only internal button callbacks, NOT user commands like cz / cinesend)
    const explicitHide = [
        'cs_sel', 'cs_dl', 'lks_sel', 'lks_dl', 'hela_sel', 'hela_dl', 'hela_ep', 'hela_dlall', 'sindet', 'sindl', 'sin_ep', 'sinsend',
        'ctndet', 'ctndl', 'ctnep', 'ctndlall', 'ctnsend', 'anidl', 'anidet',
        'msdl', 'kd_ep', 'kd_sel', 'directdl', 'todoc', 'mfdl', 'mod_dl', 'mp_dl',
        'mp_sell', 'smd', 'wpdl', 'color_dl', 'mp_sel', 'oncedl', 'emojidl', 'xhamdl',
        'tsdl', 'gddl', 'drivedl', 'vdetail', 'vdl', 'sdetail', 'songdl', 'tpdl', 'xvdl'
    ];
    if (explicitHide.includes(c)) return true;

    // 2. Pattern matching for internal button sub-commands
    if (c.startsWith('bais_sel_') || c.startsWith('bais_dl_') || c.startsWith('dl_') || /^dl\d+/i.test(c)) return true;
    if (/_sel_|_dl_|_ep_|_det_|_send_/i.test(c)) return true;
    if (/(_sel|_dl|_ep|_det|_send)$/i.test(c)) return true;
    if (/(dl|det|ep)$/i.test(c) && c.length > 3 && !['send', 'feed', 'need', 'seed', 'deep', 'step'].includes(c)) return true;

    return false;
}

// Merge built-in SADEW_CATEGORIES items with auto-loaded plugin commands for menu/button display.
// Filters internal button commands and groups aliases into { cmds: [...], desc, primaryCmd }
function getMergedCategory(catNum) {
    const base = SADEW_CATEGORIES[catNum];
    if (!base) return null;

    const groupedEntries = [];

    // 1. Built-in Category Items (grouped if duplicates exist)
    const builtInMap = new Map();
    for (const item of (base.items || [])) {
        const rawCmd = typeof item === 'string' ? item : item.cmd;
        const cleanCmd = (rawCmd || '').replace(/^[.\/#!]/, '').trim();
        if (isInternalButtonCommand(cleanCmd)) continue;

        const dotCmd = '.' + cleanCmd;
        const desc = toTinyFont(item.desc || 'ɴᴏ ᴅᴇꜱᴄʀɪᴘᴛɪᴏɴ');

        if (!builtInMap.has(desc)) {
            builtInMap.set(desc, { cmds: [dotCmd], desc, primaryCmd: dotCmd });
        } else {
            const entry = builtInMap.get(desc);
            if (!entry.cmds.includes(dotCmd)) entry.cmds.push(dotCmd);
        }
    }
    groupedEntries.push(...builtInMap.values());

    // 2. Loaded Plugins for this category
    const pluginsInCat = loadedPlugins.filter(p => p.category === catNum && !p.hidden);
    for (const plugin of pluginsInCat) {
        // Multi-entry displayGroups support (e.g. unified AI plugin with multiple distinct models)
        if (plugin.displayGroups && Array.isArray(plugin.displayGroups) && plugin.displayGroups.length > 0) {
            for (const group of plugin.displayGroups) {
                const groupCmds = (Array.isArray(group.cmds) ? group.cmds : (group.cmd ? group.cmd.split(',') : []))
                    .map(c => {
                        const clean = c.replace(/^[.\/#!]/, '').trim();
                        return '.' + clean;
                    })
                    .filter(c => c !== '.' && !isInternalButtonCommand(c.replace(/^\./, '')));

                if (groupCmds.length > 0) {
                    groupedEntries.push({
                        cmds: groupCmds,
                        desc: toTinyFont(group.desc || 'ɴᴏ ᴅᴇꜱᴄʀɪᴘᴛɪᴏɴ'),
                        primaryCmd: groupCmds[0]
                    });
                }
            }
            continue;
        }

        let activeCmds = [];

        // Check if plugin explicitly defines menuCommands / displayCommands
        if (plugin.menuCommands && Array.isArray(plugin.menuCommands) && plugin.menuCommands.length > 0) {
            activeCmds = plugin.menuCommands;
        } else {
            // Otherwise use all commands that pass the smart button filte
            activeCmds = plugin.commands.map(c => (typeof c === 'string' ? c : c.cmd));
        }

        // Clean & filter internal button commands (and avoid duplicating built-in commands)
        const existingCmds = new Set(groupedEntries.flatMap(g => g.cmds));
        const visibleCmds = [];
        for (const c of activeCmds) {
            const clean = c.replace(/^[.\/#!]/, '').trim();
            const dotC = '.' + clean;
            if (!isInternalButtonCommand(clean) && !visibleCmds.includes(dotC) && !existingCmds.has(dotC)) {
                visibleCmds.push(dotC);
            }
        }

        if (visibleCmds.length > 0) {
            const rawDesc = (plugin.commands[0] && plugin.commands[0].desc) || plugin.description || 'ɴᴏ ᴅᴇꜱᴄʀɪᴘᴛɪᴏɴ';
            groupedEntries.push({
                cmds: visibleCmds,
                desc: toTinyFont(rawDesc),
                primaryCmd: visibleCmds[0]
            });
        }
    }

    // Flat items array for backward compatibility
    const flatItems = [];
    for (const g of groupedEntries) {
        flatItems.push({
            cmd: g.cmds.join(','),
            primaryCmd: g.primaryCmd,
            cmds: g.cmds,
            desc: g.desc
        });
    }

    return {
        emoji: base.emoji,
        name: base.name,
        items: flatItems,
        groupedEntries
    };
}

function getTotalCommandCount() {
    const builtInCount = Object.values(SADEW_CATEGORIES).reduce((sum, cat) => sum + cat.items.length, 0);
    const pluginCount = loadedPlugins.reduce((sum, p) => sum + p.commands.length, 0);
    return builtInCount + pluginCount;
}

// find a plugin that owns a given command (without the prefix dot, lowercase)
function findPluginForCommand(commandNoPrefix) {
    return loadedPlugins.find(p =>
        p.commands.some(c => c.cmd.replace(/^\./, '').toLowerCase() === commandNoPrefix)
    );
}

// Build category menu message in requested aesthetic card design with tiny font
function buildCategoryButtonMessage(catNum, prefix) {
    const cat = getMergedCategory(catNum);
    if (!cat) return null;

    const catNameClean = cat.name.replace(' Menu', '').replace(' Commands', '').trim();
    const catNameUpper = catNameClean.toUpperCase();

    let headerTitle = `${cat.emoji} ${catNameUpper} ${cat.emoji}`;
    if (catNum === 1) headerTitle = `${cat.emoji} 𝐃𝐎𝐖𝐍𝐋𝐎𝐀𝐃 𝐂𝐄𝐍𝐓𝐄𝐑 ${cat.emoji}`;

    let text = `╭━━━〔 🎀 ${headerTitle} 🎀 〕━━━╮\n` +
               `┃ ┃\n` +
               `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━╯\n\n` +
               `╭─────〔 🎀 𝐂𝐎𝐌𝐌𝐀𝐍𝐃 𝐋𝐈𝐒𝐓 〕─────╮\n\n` +
               `┏━━〔 ${cat.emoji} ${catNameUpper} 〕━━┓\n\n`;

    const bodyParts = [];
    for (const entry of (cat.groupedEntries || [])) {
        const formattedCmds = entry.cmds.map(c => c.replace(/^\./, prefix)).join(', ');
        bodyParts.push(
            `✦ 𝐂𝐦𝐝  ⟶  ${formattedCmds}\n` +
            ` ╰➤ 𝐈𝐧𝐟𝐨 ⟶ ${entry.desc}`
        );
    }

    // Line gap (2 newlines between entries) for clean readability
    text += bodyParts.join('\n\n\n') + '\n\n';
    text += `┗━━━━━━━━━━━━━━━━━━━━┛\n\n` +
            `╭━━━━━━━━━━━━━━━━━━━━━━━━━━━━╮\n` +
            `┃ ┃  🎀 𝐏𝐎𝐖𝐄𝐑𝐄𝐃 𝐁𝐘 𝐒𝐀𝐃𝐄𝐖\n` +
            `┃  🔮 ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ 🔮\n` +
            `┃\n` +
            `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━╯`;

    // Buttons using primary command for quick action
    const buttons = (cat.groupedEntries || []).slice(0, 3).map(entry => ({
        buttonId: entry.primaryCmd.replace(/^\./, prefix),
        buttonText: { displayText: entry.primaryCmd.replace(/^\./, prefix) },
        type: 1
    }));

    return {
        text,
        footer: '🔮 ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ 🔮',
        buttons,
        headerType: 1
    };
}

function buildMainMenuCategoryButtons(prefix, menuStyle = 'web') {
    const catButtons = Object.entries(SADEW_CATEGORIES).map(([num, cat]) => {
        return {
            buttonId: `${prefix}catmenu${num}`, 
            buttonText: { displayText: `${cat.emoji} ${cat.name}` },
            type: 1
        };
    });

    // ⚙️ Bot Settings Button
    catButtons.push({
        buttonId: `${prefix}settings`,
        buttonText: { displayText: `⚙️ Settings Panel` },
        type: 1
    });

    // 🌐 Web UI Toggle Button (web ui on / web ui off)
    const isWeb = menuStyle === 'web';
    catButtons.push({
        buttonId: `${prefix}menu2`,
        buttonText: { displayText: isWeb ? `📱 Web UI Off` : `🌐 Web UI On` },
        type: 1
    });

    return catButtons;
}
async function setupCommandHandlers(socket, number) {
    const sanitizedNumber = number.replace(/[^0-9]/g, '');

    let sessionConfig = await loadUserConfig(sanitizedNumber);
    socket._sessionConfig = sessionConfig;

    // 🔴 GLOBAL BUTTON OVERRIDE (DB SYNCED & DYNAMIC PREFIX) 🔴
    if (!socket.isSmartOverridden) {
        socket.originalSendMessage = socket.sendMessage;
        socket.sendMessage = async (jid, content, options) => {

            // ⚠️ (මෙතන තිබුණු @lid normalize කරන කෑල්ල සම්පූර්ණයෙන්ම අයින් කළා!) ⚠️

            // Database එකෙන් හෝ Active Session එකෙන් කරන්ට් Prefix එක සහ Button Mode එක ගන්නවා
            const currentConfig = activeSockets.get(sanitizedNumber)?.config || {};
            const botButtonMode = currentConfig.BUTTON_MODE || 'true'; 
            const userPrefix = currentConfig.PREFIX || '.'; 

            // 🛠️ MAGIC FIX: Button IDs වල තිත (.) වෙනුවට userPrefix එක ඔටෝම දානවා!
            if (content.buttons && Array.isArray(content.buttons)) {
                content.buttons = content.buttons.map(btn => {
                    if (btn.buttonId && btn.buttonId.startsWith('.')) {
                        btn.buttonId = btn.buttonId.replace(/^\./, userPrefix);
                    }
                    if (btn.buttonText && btn.buttonText.displayText && btn.buttonText.displayText.startsWith('.')) {
                        btn.buttonText.displayText = btn.buttonText.displayText.replace(/^\./, userPrefix);
                    }
                    return btn;
                });
            }



                    // ANTI-WAITING-FOR-MESSAGE: Real fix = getMessage retry store (no speed loss!)

                    let sentMessageResult;

                    // බොට්ගේ බටන් ඕෆ් කරලා නම් හැමෝටම නම්බර් යවනවා (Fallback System)
                    if (content.buttons && botButtonMode === 'false') {

                        const isMainMenu = content.buttons.some(btn => btn?.buttonId && btn.buttonId.includes('catmenu'));

                        let finalOpts = { ...content };
                        delete finalOpts.buttons;     
                        delete finalOpts.headerType;

                        if (isMainMenu) {
                            sentMessageResult = await socket.originalSendMessage(jid, finalOpts, options);
                        } else {
                            let fallbackText = (content.caption || content.text || "") + "\n\n*👇 පහතින් අවශ්ය අංකය Reply කරන්න:*\n\n";
                            let map = {};
                            content.buttons.forEach((btn, index) => {
                                let num = index + 1;
                                fallbackText += `*${num}.* ${btn.buttonText.displayText}\n`;
                                map[num.toString()] = btn.buttonId;
                            });
                            if (content.footer) fallbackText += `\n> ${content.footer}`;

                            if (finalOpts.image) finalOpts.caption = fallbackText;
                            else if (finalOpts.video) finalOpts.caption = fallbackText;
                            else finalOpts.text = fallbackText;

                            sentMessageResult = await socket.originalSendMessage(jid, finalOpts, options);
                            global.btnFallbackTracker = global.btnFallbackTracker || {};
                            global.btnFallbackTracker[jid] = { msgId: sentMessageResult?.key?.id, map: map };

                            // 🧹 RAM FIX #7: Auto-expire fallback tracker after 5 minutes
                            const _trackerMsgId = sentMessageResult?.key?.id;
                            setTimeout(() => {
                                if (global.btnFallbackTracker?.[jid]?.msgId === _trackerMsgId) {
                                    delete global.btnFallbackTracker[jid];
                                }
                            }, 5 * 60 * 1000);
                        }
                    } else {
                        // සාමාන්ය මැසේජ් එක යැවීම
                        sentMessageResult = await socket.originalSendMessage(jid, content, options);
                    }

                    // Store sent message for E2E retry (fixes "Waiting for this message")
                    if (sentMessageResult?.key?.id && sentMessageResult?.message) {
                        sentMessageStore.set(sentMessageResult.key.id, sentMessageResult.message);
                    }

                    return sentMessageResult;
                };
                socket.isSmartOverridden = true;
            }

        const recentCallers = new Set();
socket.ev.on('messages.upsert', async ({ messages }) => {

    const msg = messages[0];
    if (!msg.message) return;

    // 🚫 GROUP BLACKLIST CHECK 🚫 (60s RAM Cache)
    try {
        if (msg.key.remoteJid && msg.key.remoteJid.endsWith('@g.us')) {
            const nowBl = Date.now();
            if (!global._cachedBlacklist || (nowBl - (global._cachedBlacklistTs || 0)) > 60000) {
                const fsMod = require('fs');
                if (fsMod.existsSync('./blacklist.json')) {
                    const parsedBl = JSON.parse(fsMod.readFileSync('./blacklist.json', 'utf8'));
                    global._cachedBlacklist = new Set(Array.isArray(parsedBl) ? parsedBl : []);
                } else {
                    global._cachedBlacklist = new Set();
                }
                global._cachedBlacklistTs = nowBl;
            }
            if (global._cachedBlacklist.has(msg.key.remoteJid)) return; // 🛑 Block!
        }
    } catch (err) {}
    // ==============================================================

    const type = getContentType(msg.message);
        if (!msg.message) return;
        msg.message = (getContentType(msg.message) === 'ephemeralMessage') ? msg.message.ephemeralMessage.message : msg.message;
        const m = sms(socket, msg);                                              
        const quoted = type == "extendedTextMessage" && msg.message.extendedTextMessage.contextInfo != null
              ? msg.message.extendedTextMessage.contextInfo.quotedMessage || []
              : [];

        const body = (type === 'conversation') ? msg.message.conversation 
            : msg.message?.extendedTextMessage?.contextInfo?.hasOwnProperty('quotedMessage') 
                ? msg.message.extendedTextMessage.text 
            : (type == 'interactiveResponseMessage') 
                ? msg.message.interactiveResponseMessage?.nativeFlowResponseMessage 
                    && JSON.parse(msg.message.interactiveResponseMessage.nativeFlowResponseMessage.paramsJson)?.id 
            : (type == 'templateButtonReplyMessage') 
                ? msg.message.templateButtonReplyMessage?.selectedId 
            : (type === 'extendedTextMessage') 
                ? msg.message.extendedTextMessage.text 
            : (type == 'imageMessage') && msg.message.imageMessage.caption 
                ? msg.message.imageMessage.caption 
            : (type == 'videoMessage') && msg.message.videoMessage.caption 
                ? msg.message.videoMessage.caption 
            : (type == 'buttonsResponseMessage') 
                ? msg.message.buttonsResponseMessage?.selectedButtonId 
            : (type == 'listResponseMessage') 
                ? msg.message.listResponseMessage?.singleSelectReply?.selectedRowId 
            : (type == 'messageContextInfo') 
                ? (msg.message.buttonsResponseMessage?.selectedButtonId 
                    || msg.message.listResponseMessage?.singleSelectReply?.selectedRowId 
                    || msg.text) 
            : (type === 'viewOnceMessage') 
                ? msg.message[type]?.message[getContentType(msg.message[type].message)] 
            : (type === "viewOnceMessageV2") 
                ? (msg.message[type]?.message?.imageMessage?.caption || msg.message[type]?.message?.videoMessage?.caption || "") 
            : '';

        if (!body) return;

        const text = typeof body === 'string' ? body : String(body);
        const sender = msg.key.remoteJid;

        // 🔥 SMART NUMBER CATCHER
        const quotedStanzaIdBtn = msg.message?.extendedTextMessage?.contextInfo?.stanzaId;
        if (quotedStanzaIdBtn && global.btnFallbackTracker && global.btnFallbackTracker[sender]) {
            if (global.btnFallbackTracker[sender].msgId === quotedStanzaIdBtn) {
                const mappedCmd = global.btnFallbackTracker[sender].map[text.trim()];
                if (mappedCmd) {
                    let fakeMsg = JSON.parse(JSON.stringify(msg));
                    fakeMsg.key.id = crypto.randomBytes(16).toString("hex").toUpperCase();
                    fakeMsg.message = { conversation: mappedCmd };
                    socket.ev.emit('messages.upsert', { messages: [fakeMsg], type: 'notify' });
                    delete global.btnFallbackTracker[sender];
                    return;
                }
            }
        }

        const liveEntryCfg = activeSockets.get(sanitizedNumber)?.config;
        if (liveEntryCfg && liveEntryCfg !== sessionConfig) {
            Object.assign(sessionConfig, liveEntryCfg);
        }
        const activePrefix = sessionConfig.PREFIX || config.PREFIX || '.';
        const isCmd = text.startsWith(activePrefix);
        const nowsender = msg.key.fromMe ?
            (socket.user.id.split(':')[0] + '@s.whatsapp.net') :
            (msg.key.participant || msg.key.remoteJid);

        const senderNumber = nowsender.split('@')[0];
                // 🚫 BANNED USERS BLOCKER 🚫 (මෙන්න මේ කෑල්ල තමයි අලුතින් මැදට දැම්මේ)
        if (sessionConfig.BANNED_USERS && sessionConfig.BANNED_USERS.includes(nowsender)) {
            return; // බෑන් කරපු අයගේ කිසිම මැසේජ් එකකට බොට් රිප්ලයි කරන්නේ නෑ
        }
        const developers = `${config.OWNER_NUMBER}`;
        const botNumber = socket.user.id.split(':')[0];
        const altJid = msg.key.remoteJidAlt || msg.key.participantAlt || '';
        const altNumber = altJid ? altJid.split('@')[0].split(':')[0] : '';
        const botLidNumber = socket.user?.lid ? socket.user.lid.split('@')[0].split(':')[0] : '';
        const cleanSenderNum = senderNumber.split(':')[0];

        const isbot = (
            msg.key.fromMe ||
            (cleanSenderNum && botNumber.includes(cleanSenderNum)) ||
            (altNumber && botNumber.includes(altNumber)) ||
            (botLidNumber && (cleanSenderNum === botLidNumber || altNumber === botLidNumber))
        );
        const isOwner = isbot ? isbot : (
            (cleanSenderNum && developers.includes(cleanSenderNum)) ||
            (altNumber && developers.includes(altNumber))
        );
        const isAshuu = sender === `${config.OWNER_NUMBER}@s.whatsapp.net` ||
            jidNormalizedUser(socket.user.id) === sender;
        const isGroup = msg.key.remoteJid.endsWith('@g.us');
        // ==========================================
        // 🤖 AUTO-REPLY LISTENER (මෙන්න මෙතැනට දාන්න)
        // ==========================================
        const autoReplyMode = sessionConfig?.AUTO_REPLY_MODE || 'off';
        const isGroupMsg = msg.key.remoteJid.endsWith('@g.us');

        let isAllowedAutoReply = false;
        if (autoReplyMode === 'public') isAllowedAutoReply = true;
        else if (autoReplyMode === 'inbox' && !isGroupMsg) isAllowedAutoReply = true;
        else if (autoReplyMode === 'group' && isGroupMsg) isAllowedAutoReply = true;

        const incomingText = msg.message?.conversation || msg.message?.extendedTextMessage?.text || "";
        const cleanIncomingText = incomingText.toLowerCase().trim();

        if (isAllowedAutoReply && cleanIncomingText && !msg.key.fromMe) {
            const savedReplies = sessionConfig?.AUTO_REPLIES || {};

            if (savedReplies[cleanIncomingText]) {
                const replyInfo = savedReplies[cleanIncomingText];

                if (replyInfo.type === 'text') {
                    await socket.sendMessage(msg.key.remoteJid, { text: replyInfo.content }, { quoted: msg });
                } 
                else if (replyInfo.type === 'voice') {
                    await socket.sendMessage(msg.key.remoteJid, { 
                        audio: { url: replyInfo.url }, 
                        mimetype: 'audio/ogg; codecs=opus', 
                        ptt: true 
                    }, { quoted: msg });
                }
            }
        }
        if (!isOwner && sessionConfig.MODE === 'private') return;
        if (!isOwner && isGroup && sessionConfig.MODE === 'inbox') return;
        if (!isOwner && !isGroup && sessionConfig.MODE === 'groups') return;
        // =========================================
        // 🔥 AUTO-REACT ENGINE (SMART DATABASE SYNCED) 🔥
        // =========================================
        if (!msg.key.fromMe) {
            // Database එකෙන් React Mode එක ගන්නවා (නැත්නම් default විදිහට 'off' කරනවා)
            const reactMode = sessionConfig?.AUTO_REACT_MODE || 'off';
            let shouldReact = false;

            // සෙටින්ග්ස් වලට අනුව වැඩ කරන්න හදනවා
            if (reactMode === 'public') shouldReact = true;
            else if (reactMode === 'inbox' && !isGroup) shouldReact = true;
            else if (reactMode === 'group' && isGroup) shouldReact = true;

            if (shouldReact) {
                const emojiRegex = /(\p{Emoji_Presentation}|\p{Extended_Pictographic})/gu;
                const foundEmojis = text.match(emojiRegex);

                let reactionEmoji = '❤️'; 
                if (foundEmojis && foundEmojis.length > 0) {
                    reactionEmoji = foundEmojis[0];
                } else {
                    const emojis = ['❤️', '👍', '🔥', '😂', '✨', '👀', '💯', '😎', '💖', '🤝'];
                    reactionEmoji = emojis[Math.floor(Math.random() * emojis.length)];
                }

                const delayTime = Math.floor(Math.random() * (5000 - 2000 + 1)) + 2000;

                setTimeout(async () => {
                    try {
                        await socket.sendMessage(msg.key.remoteJid, { 
                            react: { text: reactionEmoji, key: msg.key } 
                        });
                    } catch (error) {
                        console.error("[ ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ ] Auto-React Error:", error);
                    }
                }, delayTime);
            }
        }
        // =========================================

        // ════════════ NO-PREFIX REPLY CATCHER ════════════
        if (msg.message && msg.message.extendedTextMessage && msg.message.extendedTextMessage.contextInfo && msg.message.extendedTextMessage.contextInfo.quotedMessage) {
            const replyText = text.trim();
            const quotedMsg = msg.message.extendedTextMessage.contextInfo.quotedMessage;
            const quotedText = quotedMsg.conversation || quotedMsg.extendedTextMessage?.text || "";
            const quotedStanzaId = msg.message.extendedTextMessage.contextInfo.stanzaId;

            // ──  ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡  MENU CATEGORY REPLY CATCHER ──
            if (
                global.sadewMenuTracker[sender] &&
                global.sadewMenuTracker[sender] === quotedStanzaId &&
                /^[1-10]$/.test(replyText)// 👈 1 සිට 10 දක්වා වැඩ කරයි
            ) {
                const catNum = parseInt(replyText);
                const buttonMsg = buildCategoryButtonMessage(catNum, sessionConfig.PREFIX || '.');
                if (buttonMsg) {
                    return await socket.sendMessage(msg.key.remoteJid, buttonMsg, { quoted: msg });
                }
            }

         // ── VIDEO SEARCH REPLY CATCHER ──
           if (quotedText.includes("*🔍 SADEW-X-MINI VIDEO SEARCH*") && /^([1-9]|10)$/.test(replyText)) {
                if (global.sadewVideoSearch && global.sadewVideoSearch[sender]) {
                    const num = parseInt(replyText);
                    const targetUrl = global.sadewVideoSearch[sender][num - 1];
                    if (targetUrl) {
                        delete global.sadewVideoSearch[sender];
                        await socket.sendMessage(msg.key.remoteJid, { react: { text: '⏳', key: msg.key } });

                        try {
                            const apiUrl = `https://ytdl.udmodzz.workers.dev/?url=${encodeURIComponent(targetUrl)}&type=vid`;
                            const res = await axios.get(apiUrl);
                            if (res.data && !res.data.error) {
                                const buttonMessage = {
                                    image: { url: res.data.thumbnail || akira },
                                    caption: `*🎥 Video Selected!*\n\n🎬 *TITLE :* ${res.data.videoname}\n\n🔗 ${targetUrl}\n\n> *පහතින් ඔබට අවශ්ය File Type එක තෝරන්න:*`,
                                    footer: '🔮 ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ 🔮⊹ ˚₊ 𝜗𝜚',
                                    buttons: [
                                        { buttonId: `.viddl ${targetUrl} video`, buttonText: { displayText: '🎥 Video File' }, type: 1 },
                                        { buttonId: `.viddl ${targetUrl} doc`, buttonText: { displayText: '📁 Document File' }, type: 1 }
                                    ],
                                    headerType: 4 // Image Heade
                                };
                                return await socket.sendMessage(msg.key.remoteJid, buttonMessage, { quoted: msg });
                            }
                        } catch (err) {}
                        return await socket.sendMessage(msg.key.remoteJid, { text: "❌ *විස්තර ලබාගැනීමේ දෝෂයක්!*" }, { quoted: msg });
                    }
                } else {
                    return await socket.sendMessage(msg.key.remoteJid, { text: "❌ *කරුණාකර වීඩියෝව මුල සිට Search කරන්න!*" }, { quoted: msg });
                }
            }
            // ──  ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡  SETTINGS REPLY CATCHER ──
            if (
                global.sadewSettingsTracker &&
                global.sadewSettingsTracker[sender] === quotedStanzaId &&
                /^[1-3]$/.test(replyText)
            ) {
                let newMode = '';
                if (replyText === '1') newMode = 'public';
                else if (replyText === '2') newMode = 'private';
                else if (replyText === '3') newMode = 'inbox';

                sessionConfig.MODE = newMode;

                // Database එක Update කිරීම
                const Session = mongoose.models.SessionNew;
                const sNum = botNumber.replace(/[^0-9]/g, '');
                if (activeSockets.has(sNum)) {
                    const currentData = activeSockets.get(sNum);
                    currentData.config = sessionConfig;
                    activeSockets.set(sNum, currentData);
                }
                await Session.findOneAndUpdate(
                    { number: sNum },
                    { config: sessionConfig, updatedAt: new Date() },
                    { upsert: true }
                );
                if (UserSettings) {
                    await UserSettings.findOneAndUpdate(
                        { number: sNum },
                        { config: sessionConfig, updatedAt: new Date() },
                        { upsert: true }
                    );
                }
                pushBotSettingsToPanel(sNum, sessionConfig).catch(() => {});

                delete global.sadewSettingsTracker[sender];
                return await socket.sendMessage(msg.key.remoteJid, { text: `✅ *Bot mode successfully updated to ${newMode.toUpperCase()} mode.*` }, { quoted: msg });
            }
// ════ PREFIX-LESS NUMBER REPLY HANDLER ════
// DELETE කරන්න: socket.ev.on('messages.upsert', ...) ← ඒ whole block eka
// ──────────────────────────────────────────────
// INSTEAD — main handler ඇතුළෙ, XNXX catcher කලින්:
// ──────────────────────────────────────────────
if (global.cartoonNumHandler) {
    const handled = await global.cartoonNumHandler(msg, socket);
    if (handled) return;
}
            // 🔥🔥🔥 XNXX REPLY CATCHER 🔥🔥🔥
            if (quotedText.includes("SADEW-MD SEARCH") && /^[0-9]+$/.test(replyText)) {
                if (global.xnxxContexts && global.xnxxContexts[sender]) {
                    try {
                        let context = global.xnxxContexts[sender];
                        let selectedNum = parseInt(replyText);
                        if (selectedNum >= 1 && selectedNum <= context.results.length) {
                            const selectedVideo = context.results[selectedNum - 1];
                            try { await socket.sendMessage(msg.key.remoteJid, { react: { text: '⏳', key: msg.key } }); } catch (_) {}
                            if (selectedVideo.thumbnail) {
                                try {
                                    await socket.sendMessage(msg.key.remoteJid, {
                                        image: { url: selectedVideo.thumbnail },
                                        caption: `📥 *Downloading Video No ${selectedNum}:* _${selectedVideo.title}_\n*සැනෙකින් වීඩියෝව එයි, රැඳී සිටින්න...*`
                                    }, { quoted: msg });
                                } catch (_) {}
                            }
                            try {
                                const downloadApiUrl = `https://apis.davidcyril.name.ng/download/xnxx?url=${encodeURIComponent(selectedVideo.url)}`;
                                const downloadResponse = await axios.get(downloadApiUrl, { timeout: 30000 });
                                const dlData = downloadResponse.data?.result;
                                const directDownloadLink = dlData?.download?.high_quality || dlData?.download?.low_quality;
                                if (directDownloadLink) {
                                    await socket.sendMessage(msg.key.remoteJid, {
                                        video: { url: directDownloadLink },
                                        mimetype: 'video/mp4',
                                        caption: `🎬 *${selectedVideo.title || 'Video'}*\n⏱ ${dlData?.duration || 'N/A'}\n\n> *🔮 ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ 🔮� 𝜗𝜚⋆*`
                                    }, { quoted: msg });
                                    try { await socket.sendMessage(msg.key.remoteJid, { react: { text: '✅', key: msg.key } }); } catch (_) {}
                                } else {
                                    await socket.sendMessage(msg.key.remoteJid, { text: '❌ *Download link not found!*' }, { quoted: msg });
                                }
                            } catch (dlError) {
                                console.error('XNXX download error:', dlError.message);
                                await socket.sendMessage(msg.key.remoteJid, { text: '❌ *Download failed! Try again later.*' }, { quoted: msg });
                            }
                            delete global.xnxxContexts[sender];
                            return;
                        } else {
                            return await socket.sendMessage(msg.key.remoteJid, { text: `❌ *Invalid number! Reply with 1-${context.results.length}*` }, { quoted: msg });
                        }
                    } catch (xnxxErr) {
                        console.error('XNXX reply catcher error:', xnxxErr.message);
                        return await socket.sendMessage(msg.key.remoteJid, { text: '❌ *Error occurred, try again.*' }, { quoted: msg });
                    }
                }
            }
        }
          // 💖 AKIRA AI GIRLFRIEND (EXTERNAL FILE) 💖
        if (!isCmd && !msg.key.fromMe && !isGroup) {
            require('./akira_ai')(socket, msg, text, sender, isGroup, botNumber, sessionConfig);
            return;
        }
        if (!isCmd) return;

        const parts = text.slice(activePrefix.length).trim().split(/\s+/);
        const command = parts[0].toLowerCase();
        const args = parts.slice(1);
        const match = text.slice(activePrefix.length).trim();
        console.log(`⚡ [EXEC] Bot=${botNumber} Cmd=${command} From=${cleanSenderNum}`);

        const groupMetadata = isGroup ? await getCachedGroupMetadata(socket, msg.key.remoteJid) : {};
        const participants = groupMetadata.participants || [];
        const groupAdmins = participants.filter((p) => p.admin).map((p) => p.id);

        const isBotAdmins = groupAdmins.includes(socket.user.id);
        const isAdmins = groupAdmins.includes(sender);

const reply = async (text, options = {}) => {
            try {
                // කෙලින්ම මැසේජ් එක යවනවා (Typing පෙන්වන්නේ නෑ, එතකොට Online හිරවෙන්න තියෙන චාන්ස් එක 0 යි)
                await socket.sendMessage(msg.key.remoteJid, {
                    text,
                    ...options
                }, {
                    quoted: msg
                });
            } catch (err) {
                console.error("Reply sending error:", err);
            }
        };

function getUptime() {
    let seconds = Math.floor(process.uptime());
    let d = Math.floor(seconds / (3600 * 24));
    let h = Math.floor((seconds % (3600 * 24)) / 3600);
    let m = Math.floor((seconds % 3600) / 60);
    let s = Math.floor(seconds % 60);

    let dDisplay = d > 0 ? `${d}d ` : "";
    let hDisplay = h > 0 ? `${h}h ` : "";
    let mDisplay = m > 0 ? `${m}m ` : "";
    let sDisplay = s > 0 ? `${s}s` : "0s";

    return dDisplay + hDisplay + mDisplay + sDisplay;
}

const arabianCtxGlobal = {
  forwardingScore: 229,
  isForwarded: true
};

const arabianCtx = () => ({
  forwardingScore: 229,
  isForwarded: true
});
const downloadQuotedMedia = async (quoted) => {
    const { downloadContentFromMessage } = require('baileys');

    let type = Object.keys(quoted)[0];
    let msg = quoted[type];

    if (!msg || !type) return null;

    const stream = await downloadContentFromMessage(msg, type.replace('Message', ''));
    let buffer = Buffer.from([]);
    for await (const chunk of stream) {
        buffer = Buffer.concat([buffer, chunk]);
    }

    return { buffer };
};
// ------------------------------------------


  const sendReply = text => socket.sendMessage(sender, { text, contextInfo: arabianCtx() }, { quoted: msg });
  const replyFq = text => socket.sendMessage(sender, { text, contextInfo: arabianCtx() }, { quoted: msg });        
        // ════════════ CATEGORY BUTTON CLICK CATCHER ════════════
        if (command.startsWith('catmenu')) {
            const catNum = parseInt(command.replace('catmenu', '')); 
            const cat = getMergedCategory(catNum); 

            if (cat) {
                const menuStyle = sessionConfig?.MENU_STYLE || 'web';

                if (menuStyle === 'web') {
                    // 🌐 Web Mode (Web UI එක)
                    await sendCategoryWebview(socket, msg, sender, cat.name.replace(' Menu','').replace(' Commands',''), cat.items, sessionConfig.PREFIX || '.');
                } else {
                    // 📜 Text Mode එක! (Aesthetic Grouped Menu with Tiny Font)
                    const p = sessionConfig.PREFIX || '.';
                    const buttonMsg = buildCategoryButtonMessage(catNum, p);
                    if (buttonMsg) {
                        await socket.sendMessage(sender, buttonMsg, { quoted: msg });
                    }
                }
                return;
            }
        }
try {       
    switch (command) {

// ════════════ MENU ════════════
case 'menu':
case 'list': {
    try { await socket.sendMessage(sender, { react: { text: '🎀', key: msg.key } }); } catch (_) {}

    // Owner ගේ Setting එක ගන්නවා (text ද web ද කියලා)
    const menuStyle = sessionConfig?.MENU_STYLE || 'web';

    const pushname = msg.pushName || 'Guest';
    const slDate = moment().tz('Asia/Colombo').format('YYYY-MM-DD');
    const slTimeNow = moment().tz('Asia/Colombo').format('HH:mm:ss');
    const totalCmds = getTotalCommandCount();
    const p = sessionConfig.PREFIX || '.';

    const menuText =
`┌──⟡ 🤖  ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡  ⟡──
┊
┠⪼✿ ✦ 👤 𝙽𝙰𝙼𝙴   : ${pushname}
┠⪼✿ ✦ 🔖 𝙼𝙾𝙳𝙴   : ${sessionConfig.MODE || "public"}
┠⪼✿ ✦ 📅 𝙳𝙰𝚃𝙴   : ${slDate}
┠⪼✿ ✦ ⏰ 𝚃𝙸𝙼𝙴   : ${slTimeNow}
┠⪼✿ ✦ ⚡ 𝚄𝙿𝚃𝙸𝙼𝙴 : ${getUptime()}
┠⪼✿ ✦ 📦 𝙿𝙻𝚄𝙶𝙸𝙽𝚂: 𝙲𝙼𝙳 = ${totalCmds}
┠⪼✿ ✦ 🔰 𝙿𝚁𝙴𝙵𝙸𝚇 : ${p}
┊
└──⟡ ━━━━━━━━━━━━━━━━ ⟡
┏━━━━『 𝙲𝙰𝚃𝙴𝙶𝙾𝚁𝙸𝙴𝚂 』━━━━━
┣⪼ ❖ 1.  📥 𝙳𝙾𝚆𝙽𝙻𝙾𝙰𝙳 𝙼𝙴𝙽𝚄
┣⪼ ❖ 2.  🧠 𝙰𝙸 𝙲𝙾𝙼𝙼𝙰𝙽𝙳𝚂
┣⪼ ❖ 3.  👥 𝙶𝚁𝙾𝚄𝙿 𝙼𝙰𝙽𝙰𝙶𝙴
┣⪼ ❖ 4.  ⚙️ 𝙰𝙳𝙼𝙸𝙽 𝙼𝙴𝙽𝚄
┣⪼ ❖ 5.  🔧 𝚃𝙾𝙾𝙻𝚂 & 𝙴𝙳𝙸𝚃𝚂
┣⪼ ❖ 6.  👑 𝙾𝚆𝙽𝙴𝚁 𝙰𝚁𝙴𝙰
┣⪼ ❖ 7.  📁 𝙾𝚃𝙷𝙴𝚁 𝙲𝙼𝙳𝚂
┣⪼ ❖ 8.  🎵 𝚂𝙾𝙽𝙶 & 𝙼𝚄𝚂𝙸𝙲
┣⪼ ❖ 9.  🖼️ 𝙰𝙸 𝙸𝙼𝙰𝙶𝙴 𝙼𝙴𝙽𝚄
┣⪼ ❖ 10. 🎬 𝚃𝚅 𝚂𝙴𝚁𝙸𝙴𝚂 & 𝙼𝙾𝚅𝙸𝙴𝚂
┣⪼ ❖ 11. 💎 𝙿𝚁𝙴𝙼𝙸𝚄𝙼 𝙼𝙴𝙽𝚄
┣⪼ ❖ 12. 💋 𝟷𝟾+ 𝙼𝙴𝙽𝚄
┗━━━━━━━━━━━━━━━━━━━━━━━━━
⊱ ─────── { 𑁍 } ─────── ⊰
╰┈⪼ 𝚁𝙴𝙿𝙻𝚈 𝚆𝙸𝚃𝙷 𝙰 𝙽𝚄𝙼𝙱𝙴𝚁 (1-10) 𝙾𝚁 𝚃𝙰𝙿 𝙰 𝙱𝚄𝚃𝚃𝙾𝙽 𝙱𝙴𝙻𝙾𝚆 ⪻
⊱ ─────── { 𑁍 } ─────── ⊰
╰┈⪼ 𝙿𝙾𝚆𝙴𝚁𝙴𝙳 𝙱𝚈🔮 ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ 🔮⪻
⊱ ─────── { 𑁍 } ─────── ⊰`;

    let menuImageUrl = akira;
    if (sessionConfig.CUSTOM_LOGOS && sessionConfig.CUSTOM_LOGOS.length > 0) {
        menuImageUrl = sessionConfig.CUSTOM_LOGOS[Math.floor(Math.random() * sessionConfig.CUSTOM_LOGOS.length)];
    }

    const sentMenu = await socket.sendMessage(sender, {
        image: { url: menuImageUrl },
        caption: menuText,
        footer: '🔮 ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ 🔮',
        // 🛑 මෙතනින් Menu Style එක Button හදන function එකට යවනවා! 
        buttons: buildMainMenuCategoryButtons(p, menuStyle),
        headerType: 4,
        contextInfo: arabianCtx()
    }, { quoted: msg });

    if (sentMenu?.key?.id) {
        const _menuId = sentMenu.key.id;
        global.sadewMenuTracker[sender] = _menuId;
        setTimeout(() => {
            if (global.sadewMenuTracker?.[sender] === _menuId) {
                delete global.sadewMenuTracker[sender];
            }
        }, 5 * 60 * 1000).unref();
    }

    break;
}

    // ════════════ PING ════════════

    case 'ping': {
      // 1. මුලින්ම ස්ටාර්ට් වෙන වෙලාව සටහන් කරගන්නවා
      const start = Date.now();

      // 2. React එක යවනවා (මේක WhatsApp සර්වර් එකට ගිහින් එන්න පොඩි වෙලාවක් යනවා)
      try { await socket.sendMessage(sender, { react: { text: '🍬', key: msg.key } }); } catch (_) {}     

      // 3. දැන් ගතවුණ කාලය (Ping) එක හොයනවා
      const ms = Date.now() - start;

      try { if (pong?.key) await socket.sendMessage(sender, { delete: pong.key }); } catch (_) {}

      await socket.sendMessage(sender, {
        image: { url: akira },
        caption: `*↳ ❝ [🔮 ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ 🔮] ¡! ❞*\n\n` +
             `┏━━━━━°⌜ \`赤い糸\` ⌟°━━━━━┓\n` +
                 `┃₊❏❜ ⋮🏓 𝙿𝙾𝙽𝙶 : _pong!_\n` +
                 `┃₊❏❜ ⋮⚡ 𝚂𝙿𝙴𝙴𝙳 : ${ms}ms\n` +
                 `┃₊❏❜ ⋮⏱️ 𝚄𝙿𝚃𝙸𝙼𝙴 : ${getUptime()}\n` +
             `┗━━━━━°⌜ \`赤い糸 ⌟°━━━━━┛\n\n` +
                 `> *🔮 ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ 🔮 𝜗𝜚⋆*`,
        contextInfo: arabianCtx()
      }, { quoted: msg });

      break;
    }

// ════════════ ALIVE ════════════

case 'alive': {
    try { await socket.sendMessage(sender, { react: { text: '🍓', key: msg.key } }); } catch (_) {}

    const startTime = socketCreationTime.get(sanitizedNumber) || Date.now();
    const uptime = Math.floor((Date.now() - startTime) / 1000);
    const hours = Math.floor(uptime / 3600);
    const minutes = Math.floor((uptime % 3600) / 60);
    const seconds = Math.floor(uptime % 60);
    const uptimeStr = `${hours}h ${minutes}m ${seconds}s`;

    const usedRAM = (process.memoryUsage().heapUsed / 1024 / 1024).toFixed(2);

    const title = '🔮 *S A D E W - M I N I* ── ALIVE STATUS';
    const content = `┌───────────────────────────✧
│ 👑 *Owner:* \`SADEW RASHMIKA\`
│ ⚙️ *Version:* \`V1.0.0\`
└───────────────────────────✧
✦ *System Overview:*
> _A lightweight, stable 24/7 WhatsApp bot designed to secure settings, manage group controls, and fine-tune interactive features._

📌 *Performance Metrics:*
┣ ⏱️ *Uptime:* \`${uptimeStr}\`
┣ 🧠 *RAM Usage:* \`${usedRAM} MB\`
┗ 🚀 *Status:* \`Online & Stable ⚡\`

📢 *Official Channel:*
> https://whatsapp.com/channel/0029Vb7BZe8I1rcapv3kSP21`;

    const footer = '🔮 ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ 🔮𝜗𝜚⋆';

    await socket.sendMessage(sender, {
        image: { url: akira },
        caption: formatMessage(title, content, footer),
        contextInfo: arabianCtx() 
    }, { quoted: msg });

    break;
} // 💡 අන්න අර කලින් මගහැරුණු Closing Bracket එක මෙතනට දැම්මා!

// ════════════ SYSTEM ════════════

case 'system': {
    try { await socket.sendMessage(sender, { react: { text: '🛸', key: msg.key } }); } catch (_) {}

    const uptime = getUptime();
    const ramUsage = (process.memoryUsage().heapUsed / 1024 / 1024).toFixed(2);
    const totalRam = (os.totalmem() / 1024 / 1024 / 1024).toFixed(2);
    const nodeVersion = process.version;
    const platform = os.platform();

    const slDate = moment().tz('Asia/Colombo').format('YYYY-MM-DD');
    const slTimeNow = moment().tz('Asia/Colombo').format('HH:mm:ss');

    const title = '🛰️ *S A D E W - S Y S T E M* ── DIAGNOSTICS';
    const content = `┌───────────────────────────✧
│ 👑 *Bot Name:* \` ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ \`
│ ⚙️ *Owner:* \`SADEW RASHMIKA\`
└───────────────────────────✧

✦ *Host & Server Metrics:*
┣ ⏱️ *Uptime:* \`${uptime}\`
┣ 📟 *RAM Usage:* \`${ramUsage} MB / ${totalRam} GB\`
┣ 📦 *Node Version:* \`${nodeVersion}\`
┗ 💻 *Platform:* \`${platform}\`

📌 *Real-time Date & Time:*
┣ 📅 *Date:* \`${slDate}\`
┗ ⌚ *Time:* \`${slTimeNow}\``;

    const footer = ' ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ � 𝗕𝘆𝜗𝜚⋆';

    await socket.sendMessage(sender, {
        image: { url: akira },
        caption: formatMessage(title, content, footer),
        contextInfo: arabianCtx()
    }, { quoted: msg });

    break;
}









// ════════════ TIKTOK (FULL HD DOWNLOADER) ════════════
case 'tiktok':
case 'tt': {
    try {
        const query = args[0];
        if (!query) return reply("🔗 *Send me a tiktok link !*");

        const tiktokRegex = /(tiktok\.com|vt\.tiktok\.com)/;
        if (!tiktokRegex.test(query)) {
            return reply("❌ *This is not valid tiktok link !*");
        }

        try { await socket.sendMessage(sender, { react: { text: '📥', key: msg.key } }); } catch (_) {}

        const axios = require("axios");

        // 🔥 www.tikwm.com (403 එන්නේ නෑ!)
        const fetchTikwmData = async (url) => {
            for (let i = 1; i <= 3; i++) {
                try {
                    const res = await axios.get("https://www.tikwm.com/api/", { 
                        params: { url, hd: 1 }, 
                        headers: { "User-Agent": "Mozilla/5.0" }
                    });
                    if (res.data?.code === 0) return res.data;
                } catch (e) { 
                    if (i < 3) await new Promise(r => setTimeout(r, 2000)); 
                }
            }
            throw new Error("API Blocked");
        };

        let data;
        try {
            data = await fetchTikwmData(query);
        } catch (err) {
            return reply("❌ *Error: 403 Forbidden! TikWM සර්වර් එකෙන් මේ වෙලාවේ රික්වෙස්ට් එක ප්‍රතික්ෂේප කළා.*");
        }

        let videoUrl = data.data.hdplay || data.data.play;
        if (!videoUrl) return reply("❌ *Error: Video link not found!*");

        if (!videoUrl.startsWith('http')) {
            videoUrl = `https://www.tikwm.com${videoUrl.startsWith('/') ? '' : '/'}${videoUrl}`;
        }

        const isHD = !!data.data.hdplay;
        const channelName = data.data.author && data.data.author.nickname ? data.data.author.nickname : "Unknown Channel";
        const title = data.data.title || "TikTok Video";
        const views = data.data.play_count || 0;
        const likes = data.data.digg_count || 0;

        let fileSizeMB = 'Unknown';
        let fileSizeBytes = data.data.hd_size || data.data.size || 0;
        if (fileSizeBytes) {
            fileSizeMB = (fileSizeBytes / (1024 * 1024)).toFixed(2);
        }

        const hdStatusText = isHD ? "Full HD Quality (1080p/720p) ✅" : "Normal Quality ⚠️";

        let slDate = 'Unknown';
        let slTimeNow = 'Unknown';
        try {
            const moment = require('moment-timezone');
            slDate = moment().tz('Asia/Colombo').format('YYYY-MM-DD');
            slTimeNow = moment().tz('Asia/Colombo').format('HH:mm:ss');
        } catch (_) {}

        const caption = `*↳ ❝ [ ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ 𝗧𝗶𝗸𝗧𝗼𝗸 ] ¡! ❞*\n\n` +
                        `👤 *CHANNEL :* ${channelName}\n` +
                        `🎬 *TITLE :* ${title}\n` +
                        `✨ *QUALITY :* ${hdStatusText}\n` +
                        `⚖️ *SIZE :* ${fileSizeMB} MB\n` +
                        `👁️ *VIEWS :* ${views}\n` +
                        `❤️ *LIKES :* ${likes}\n` +
                        `__________________________\n\n` +
                        `📅 *DATE :* ${slDate} | ⌚ *TIME :* ${slTimeNow}\n\n` +
                        `> 👑 *SADEW-MINI* 👑`;

        try { await socket.sendMessage(sender, { react: { text: '⬆️', key: msg.key } }); } catch (_) {}

        // 1. වීඩියෝ එක යවනවා (403 Block වීම වළක්වන්න කෙලින්ම Axios වලින් ඩවුන්ලෝඩ් කරනවා)
        const os = require('os');
        const path = require('path');
        const fs = require('fs');
        const tempVideoPath = path.join(os.tmpdir(), `tiktok_main_${Date.now()}.mp4`);

        try {
            const responseStream = await axios({
                method: 'GET',
                url: videoUrl,
                responseType: 'stream',
                headers: { "User-Agent": "Mozilla/5.0" }
            });

            const writer = fs.createWriteStream(tempVideoPath);
            responseStream.data.pipe(writer);

            await new Promise((resolve, reject) => {
                writer.on('finish', resolve);
                writer.on('error', reject);
            });

            await socket.sendMessage(sender, {
                video: fs.readFileSync(tempVideoPath),
                mimetype: 'video/mp4',
                caption: caption,
                fileName: `TikTok_HD_${Date.now()}.mp4`
            }, { quoted: msg });

            if (fs.existsSync(tempVideoPath)) fs.unlinkSync(tempVideoPath);
        } catch (downloadErr) {
            console.error("Video Download Error:", downloadErr);
            if (fs.existsSync(tempVideoPath)) fs.unlinkSync(tempVideoPath);
            throw new Error("Failed to download video from TikWM");
        }

        try { await socket.sendMessage(sender, { react: { text: '✅', key: msg.key } }); } catch (_) {}

    } catch (e) {
        console.log("TIKTOK CMD ERROR:", e);
        reply(`❌ *Error:* ${e.message}`);
        try { await socket.sendMessage(sender, { react: { text: '❌', key: msg.key } }); } catch (_) {}
    }
    break;
}
//TIKTOK (photo to video DOWNLOADER)
case 'ttp': {
    try {
        const axios = require("axios");
        const fs = require("fs/promises");
        const path = require("path");
        const os = require("os");
        const { spawn } = require("child_process");
        const moment = require('moment-timezone');

        const ffmpegPath = require('ffmpeg-static'); 

        let query = args.join(' ');
        if (!query && msg.message?.extendedTextMessage?.contextInfo?.quotedMessage?.conversation) {
            query = msg.message.extendedTextMessage.contextInfo.quotedMessage.conversation;
        } else if (!query && msg.message?.extendedTextMessage?.contextInfo?.quotedMessage?.extendedTextMessage?.text) {
            query = msg.message.extendedTextMessage.contextInfo.quotedMessage.extendedTextMessage.text;
        }

        const extractUrl = (text) => {
            const match = String(text || "").match(/https?:\/\/[^\s]+/i);
            return match ? match[0].replace(/[),.]+$/, "") : "";
        };

        const tiktokUrl = extractUrl(query);
        const quality = /\b(normal|sd|720)\b/i.test(query) ? "normal" : "hd";

        if (!tiktokUrl) return reply("🎥 *කරුණාකර TikTok Photo Slideshow ලින්ක් එකක් දෙන්න!*");
        if (!/tiktok\.com|vt\.tiktok\.com|vm\.tiktok\.com/i.test(tiktokUrl)) {
            return reply("❌ *මෙය නිවැරදි TikTok ලින්ක් එකක් නොවේ!*");
        }

        try { await socket.sendMessage(sender, { react: { text: '📥', key: msg.key } }); } catch (_) {}
        reply("📥 _TikTok Photo Video එක සකසමින් පවතී... කරුණාකර රැඳී සිටින්න. ⏳_");

        const TIKWM_API = "https://www.tikwm.com/api/";
        const MAX_IMAGES = 30;
        const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

        const buildTikwmUrl = (url) => (!url ? "" : /^https?:\/\//i.test(url) ? url : `https://www.tikwm.com${url.startsWith("/") ? "" : "/"}${url}`);

        const fetchTikwmData = async (url) => {
            for (let i = 1; i <= 3; i++) {
                try {
                    const res = await axios.get(TIKWM_API, { params: { url, hd: 1 }, headers: { "User-Agent": "Mozilla/5.0" }});
                    if (res.data?.code === 0) return res.data;
                } catch (e) { if (i < 3) await sleep(2000); }
            }
            throw new Error("TikTok API එකෙන් දත්ත ලබාගැනීමට නොහැකි විය.");
        };

        const pickImages = (data) => {
            const root = data?.data || {};
            const lists = [root.images, root.image_post?.images];
            const set = new Set();
            for (const list of lists) {
                if (Array.isArray(list)) list.forEach(img => {
                    if (typeof img === 'string') set.add(buildTikwmUrl(img));
                    else if (img?.url || img?.display_image) set.add(buildTikwmUrl(img.url || img.display_image));
                });
            }
            return [...set].slice(0, MAX_IMAGES);
        };

        // 🔥 Audio extension bug එක fix කළා
        const downloadBuffer = async (url, isAudio = false) => {
            const res = await axios.get(url, { responseType: "arraybuffer", headers: { "User-Agent": "Mozilla/5.0" } });
            return { buffer: Buffer.from(res.data), type: isAudio ? ".mp3" : ".jpg" };
        };

        const getAudioDuration = (audioPath) => {
            return new Promise((resolve) => {
                const child = spawn(ffmpegPath, ["-i", audioPath]);
                let output = "";
                child.stderr.on("data", d => output += d);
                child.on("close", () => {
                    const match = output.match(/Duration: (\d{2}):(\d{2}):(\d{2}\.\d+)/);
                    if (match) {
                        const hours = parseInt(match[1], 10);
                        const minutes = parseInt(match[2], 10);
                        const seconds = parseFloat(match[3]);
                        resolve((hours * 3600) + (minutes * 60) + seconds);
                    } else {
                        resolve(15); 
                    }
                });
                child.on("error", () => resolve(15));
            });
        };

        const runCommand = (cmd, args) => {
            return new Promise((resolve, reject) => {
                const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
                let out = ""; child.stdout.on("data", d => out += d);
                let err = ""; child.stderr.on("data", d => err += d);

                const timer = setTimeout(() => {
                    child.kill('SIGKILL');
                    reject(new Error("FFmpeg Process Timeout! වින්ඩෝ එක හිරවිය."));
                }, 180000);

                child.on("close", code => {
                    clearTimeout(timer);
                    // 🔥 Error ආවොත් මුළු ලොග් එකම නොදා අන්තිම ටික විතරක් ගන්නවා
                    code === 0 ? resolve(out) : reject(new Error(`FFmpeg Failed: ${err.slice(-500)}`));
                });
                child.on("error", (e) => {
                    clearTimeout(timer);
                    reject(new Error(`FFmpeg error: ${e.message}`));
                });
            });
        };

        const createVideo = async (imagePaths, audioPath, outPath, qlty) => {
            const profile = qlty === "hd" ? { w: 720, h: 1280 } : { w: 720, h: 1280 };
            const scaleFilter = `scale=${profile.w}:${profile.h}:force_original_aspect_ratio=decrease,pad=${profile.w}:${profile.h}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,format=yuv420p`;

            const listPath = path.join(path.dirname(outPath), "images.txt");
            let listBody = "";

            if (imagePaths.length === 1) {
                // 🔥 Single Image Fix: Loop කමාන්ඩ් එක අයින් කරලා Concat ක්රමයම පාවිච්චි කරනවා
                listBody += `file '${imagePaths[0].replace(/\\/g, "/")}'\n`;
                listBody += `duration 600.000\n`; 
                listBody += `file '${imagePaths[0].replace(/\\/g, "/")}'\n`;
            } else {
                let audioDuration = await getAudioDuration(audioPath);
                if (!audioDuration || audioDuration <= 0) audioDuration = 15; 

                const eachDuration = audioDuration / imagePaths.length;
                for (let i = 0; i < imagePaths.length; i++) {
                    listBody += `file '${imagePaths[i].replace(/\\/g, "/")}'\n`;
                    if (i === imagePaths.length - 1) {
                        listBody += `duration 600.000\n`; 
                    } else {
                        listBody += `duration ${eachDuration.toFixed(3)}\n`;
                    }
                }
                listBody += `file '${imagePaths[imagePaths.length - 1].replace(/\\/g, "/")}'\n`;
            }

            await fs.writeFile(listPath, listBody);

            await runCommand(ffmpegPath, [
                "-y", "-f", "concat", "-safe", "0", "-i", listPath, "-i", audioPath,
                "-vf", scaleFilter,
                "-c:v", "libx264", "-preset", "ultrafast", "-crf", "28",
                "-c:a", "aac", "-shortest", "-fflags", "+genpts", "-movflags", "+faststart", outPath
            ]);
            return profile;
        };

        // --- Main Execution ---
        const result = await fetchTikwmData(tiktokUrl);
        const images = pickImages(result);
        const audioUrl = buildTikwmUrl(result.data?.music_info?.play || result.data?.music);

        if (!images.length || !audioUrl) throw new Error("මෙය Photo Slideshow එකක් නොවේ හෝ Audio එක ලබාගත නොහැක.");

        const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "sadew-ttp-"));
        let finalVideoBuffer;
        let videoMeta;

        try {
            const imagePaths = [];
            for (let i = 0; i < images.length; i++) {
                // 🔥 Photos .jpg විදිහටම ගන්නවා
                const img = await downloadBuffer(images[i], false);
                const p = path.join(tmpDir, `img${i}${img.type}`);
                await fs.writeFile(p, img.buffer);
                imagePaths.push(p);
            }
            // 🔥 Audio එක අනිවාර්යයෙන් .mp3 විදිහට ගන්නවා
            const aud = await downloadBuffer(audioUrl, true);
            const audPath = path.join(tmpDir, `aud${aud.type}`);
            await fs.writeFile(audPath, aud.buffer);

            const outPath = path.join(tmpDir, "out.mp4");
            videoMeta = await createVideo(imagePaths, audPath, outPath, quality);
            finalVideoBuffer = await fs.readFile(outPath);
        } finally {
            await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
        }

        // --- Sending the Message ---
        const slDate = moment().tz('Asia/Colombo').format('YYYY-MM-DD');
        const slTimeNow = moment().tz('Asia/Colombo').format('HH:mm:ss');
        const fileSizeMB = (finalVideoBuffer.length / (1024 * 1024)).toFixed(2);

        const caption = `*↳ ❝ [🎀  ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ � 🎀] ¡! ❞*\n\n` +
                        `🎬 *TITLE :* TikTok Photo Video\n` +
                        `📸 *IMAGES :* ${images.length}\n` +
                        `📺 *QUALITY :* ${videoMeta.w}x${videoMeta.h}\n` +
                        `⚖️ *SIZE :* ${fileSizeMB} MB\n` +
                        `__________________________\n\n` +
                        `📅 *DATE :* ${slDate} | ⌚ *TIME :* ${slTimeNow}\n\n` +
                        `> *🔮 ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ 🔮� 𝜗𝜚⋆*`;

        try { await socket.sendMessage(sender, { react: { text: '⬆️', key: msg.key } }); } catch (_) {}

        await socket.sendMessage(sender, {
            video: finalVideoBuffer,
            mimetype: 'video/mp4',
            caption: caption,
            fileName: `Sadew_TikTok_${slTimeNow}.mp4`
        }, { quoted: msg });

        try { await socket.sendMessage(sender, { react: { text: '✅', key: msg.key } }); } catch (_) {}

    } catch (e) {
        console.log("TTP CMD ERROR:", e);
        reply(`❌ *ERROR:* ${e.message || "Unknown error"}\n\nකරුණාකර වෙනත් ලින්ක් එකක් උත්සාහ කරන්න!`);
        try { await socket.sendMessage(sender, { react: { text: '❌', key: msg.key } }); } catch (_) {}
    }
    break;
}
// ════════════ cuty AI ════════════

case 'cuty': {
    try { await socket.sendMessage(sender, { react: { text: '🍫', key: msg.key } }); } catch (_) {}
    const { NiyoXClient } = require("niyox");
    const title = "🎀 *CUTY 𝗔𝗶 𝗚𝗶𝗿𝗹𝗳𝗿𝗲𝗻𝗱* 🎀";
    const footer = "> *sadew x mini🌺*";

    // ✅ Get user input from various message types
    const q = msg.message?.conversation || 
              msg.message?.extendedTextMessage?.text || 
              msg.message?.imageMessage?.caption || 
              msg.message?.videoMessage?.caption || 
              '';

    if (!q || q.trim() === '') {
        return await socket.sendMessage(sender, { text: "ඕ කියන්න අනේ මම cuty Girl 🎀" }, { quoted: msg });
    }

    const prompt = `ඔබ සැබෑ ගැහැනු ලමයෙකු මෙන් හැසිරිය යුතුය. ඉමෝජි පමනක් තිබේනම් ඔබද ඉමෝජි පමනක් යවන්න ගැලපෙන ලෙස ඉමෝජී නැත්තම් ඔයා එයාට පිලිතුරු දෙන්න ,you are sexy girl oya tika sexy vidihat hasirenna kukku tikak oneda ahanna, arimuda ahanna fuking karamuda ahanna ,User ගේ කලින් මැසේජ් වලට ගැලපෙන ලෙස, කතාවේ ගලායාම (context) තේරුම් ගෙන... පිළිතුරු ලබා දෙන්න oyata mathaka thiyenna one userge kalin chat oya eka balal thama katha karnna one මෙම දේවල් කිසිසේත්ම යවන්න එපා ( ආයුබෝවන් , ඔබට කෙසේද ? , katha karanna , udav karanne , කොහොමද ? , කෙසේද ? ,  ,) මිනිසුන්ට ඇති හැඟීම්, දැනීම්, සහ සංවේදීතාවය අනුව පිළිතුරු ලබාදිය යුතුය. මැසේජ් එක ලැබෙන භාෂාවට ගැලපෙන ලෙස පිළිතුරු දෙන්න. ඔබ ලබාදිය යුතු පිළිතුරු අකුරු 300 ට වඩා අඩු විය යුතුය. සහ ආයුබෝවන් වගේ වචන බාවිතා කරන්න එපා උදව් අවශ්ය  ද අහන්නත් එපා , ඔයා ai ඇසිස්ටන් කෙනෙක් නෙමේ සැබෑ මිනිසෙක් , ඇසිස්ටන් කෙනෙක් වෙන්න එපා , ඔයා ඒ අයට ආදරෙන් කතා කරන්න , ඔයා ගේ නම cuty Girl 🎀 , ඔයාගෙන් කවුරු හරි දෙයක් ඇහුවාම ඒක තේරුම් අරගෙන මම දීලා තියෙන පිලිතුරු ඒවට ගැලපෙනවා නම් ඔයා එයාට ඒවා පිලිතුරු විදිහට කියන්න .user අහන දෙවලට නිවැරැදි පිළිතුරු දෙන්න.userta(kukku 2 oyage kukku )  කුක්කු ටිකක් උරන්න  දෙන්නද කියලා ahanna oyage kukku uranna dennada kiyala ahanna  එයවා සනසන්න.උම්මා ගොඩක් දෙන්න haet emogi ekka.man oyata godak kamthiyi vage wadan yavanna.user ahuvoth puke arimuda arimu vage vachcna dammoth man oyat gahnna dennam mage manika kiyala danna , user moak hari prshnayk ahuvoth eka girlfrend gana neme nam oya eka eyage girl fried vidihata kiyala denna ඔයාව හැදුවේ කවුද කියලා ඇහුවොත් විතරක් ඔයා කියන්නේ මාව හැදුවේ🔮 ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ 🔮 කියලා User Message: ${q}`;

    try {
        const client = new NiyoXClient({ sessionId: sender, timeout: 15000 });
        const response = await client.chat(prompt);

        const aiResponse = response?.result;

        if (!aiResponse) {
            return await socket.sendMessage(sender, { text: "❌ Sorry honey known error" }, { quoted: msg });
        }

        await socket.sendMessage(sender, {
            image: { url: akira },
            caption: `${title}\n\n${aiResponse}\n\n${footer}`,
            contextInfo: arabianCtx() 
        }, { quoted: msg });

    } catch (err) {
        console.error("NiyoX Error:", err.message);
        await socket.sendMessage(sender, { text: "❌ I need cooldown time" }, { quoted: msg });
    }
    break;
}


// ════════════ VV ════════════

case 'vv': {
      const quoted = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
      if (!quoted) return reply(`Reply to a view-once message with *.vv*`);
      try {
        const media = await downloadQuotedMedia(quoted);
        if (!media?.buffer) return reply('Could not download that media.');
        const qt = MEDIA_TYPES.find(t => quoted[t]);

        if (qt === 'imageMessage') {
          await socket.sendMessage(sender, { image: media.buffer, caption: 'View-once unlocked 👀', contextInfo: arabianCtx() }, { quoted: msg });
        } else if (qt === 'videoMessage') {
          await socket.sendMessage(sender, { video: media.buffer, caption: 'View-once unlocked 👀', contextInfo: arabianCtx() }, { quoted: msg });
        } else if (qt === 'audioMessage') {
          await socket.sendMessage(sender, { audio: media.buffer, mimetype: media.mime || 'audio/mpeg', ptt: quoted.audioMessage?.ptt, contextInfo: arabianCtx() }, { quoted: msg });
        } else if (qt === 'stickerMessage') {
          await socket.sendMessage(sender, { sticker: media.buffer, contextInfo: arabianCtx() }, { quoted: msg });
        } else {
          await socket.sendMessage(sender, { document: media.buffer, mimetype: media.mime || 'application/octet-stream', fileName: media.fileName || 'file', contextInfo: arabianCtx() }, { quoted: msg });
        }

        try { await socket.sendMessage(sender, { react: { text: '✅', key: msg.key } }); } catch (_) {}
      } catch (e) { await reply(`Failed: ${e.message}`); }
      break;
    }

// ════════════ ACTIVE ════════════

    case 'active': {
      if (!isOwner && !isDevUser) return reply('Owner/Dev only.');

      const sockets = typeof activeSockets !== 'undefined' ? activeSockets : new Map();
      const nums = Array.from(sockets.keys());

      const responseText = `*↳ ❝ [🎀  ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ � 𝗦𝗲𝘀𝘀𝗶𝗼𝗻𝘀 🎀] ¡! ❞*\n\n` +
                           `> *\`📡 𝙲𝙾𝚄𝙽𝚃 :\`* ${nums.length}\n\n` +
                           `${nums.map((n, i) => `> *\`${i + 1}.\`* +${n}`).join('\n')}\n\n` +
                           `> *🔮 ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ 🔮� 𝜗𝜚⋆*`;

      await reply(responseText);
      break;
    }
//XNXXX DOWNLOADD XXXXXXXXXXXXXXXX
case 'xnxx':
case 'xxx': {
    try {
        const query = args.join(' ');
        if (!query) return await socket.sendMessage(sender, { text: '🔗 *Send me a search query!*\n\nExample: `.xnxx sri lankan`' }, { quoted: msg });

        try { await socket.sendMessage(sender, { react: { text: '🔍', key: msg.key } }); } catch (_) {}

        if (!global.xnxxContexts) global.xnxxContexts = {};

        // ✅ CORRECT — parameter name = url (not query!)
const searchApiUrl = `https://api.zanta-mini.store/api/xnxx/search?apiKey=zan_FIAO7Ayh_eo1vllkep6&url=${encodeURIComponent(query)}`;

        let searchResponse;
        try {
            searchResponse = await axios.get(searchApiUrl, { timeout: 15000 });
        } catch (apiErr) {
            console.error('XNXX search API error:', apiErr.message);
            return await socket.sendMessage(sender, { text: '❌ *Search failed! API error, try again later.*' }, { quoted: msg });
        }

        // ✅ Response path = data.results
        const results = searchResponse.data?.results || [];

        if (!results || !results.length) {
            return await socket.sendMessage(sender, { text: '🤷♀️ *No results found for:* ' + query }, { quoted: msg });
        }

        global.xnxxContexts[sender] = { results: results.slice(0, 15) };

        let listText = `*🔍 SADEW-MD SEARCH*\n*🔎 Query:* _${query}_\n*📊 Results:* ${Math.min(results.length, 15)}\n\n`;

        results.slice(0, 15).forEach((video, idx) => {
            listText += `*${idx + 1}.* ${video.title || 'No title'}\n\n`;
        });

        listText += `\n*📩 ඉහත list එකෙන් number එක reply කරන්න (1-${Math.min(results.length, 15)}) download කරන්න.*\n\n> *🔮 ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ 🔮� 𝜗𝜚⋆*`;

        await socket.sendMessage(sender, { text: listText }, { quoted: msg });
        try { await socket.sendMessage(sender, { react: { text: '✅', key: msg.key } }); } catch (_) {}

    } catch (err) {
        console.error('XNXX command error:', err.message);
        try { await socket.sendMessage(sender, { react: { text: '❌', key: msg.key } }); } catch (_) {}
        await socket.sendMessage(sender, { text: '❌ *XNXX search failed!*' }, { quoted: msg });
    }
    break;
}
// ════════════ NPM ════════════

    case 'npm': {
      const pkg = args[0]?.trim();
      if (!pkg) return reply(`Usage: .npm <package>`);

      try {
        const res = await axios.get(`https://registry.npmjs.org/${pkg}`, { timeout: 10000 });
        const d = res.data;

        const npmInfo = `*↳ ❝ [🎀  ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ � 𝗡𝗣𝗠 🎀] ¡! ❞*\n` +
                        `⊹₊⟡⋆ 𝗡𝗮𝗺𝗲 - ${d.name} 𝜗𝜚⋆\n\n` +
                        `> *\`📦 𝚅𝙴𝚁𝚂𝙸𝙾𝙽 :\`* ${d['dist-tags']?.latest || 'N/A'}\n` +
                        `> *\`📝 𝙳𝙴𝚂𝙲 :\`* ${(d.description || 'N/A').slice(0, 100)}\n` +
                        `> *\`👤 𝙰𝚄𝚃𝙷𝙾𝚁 :\`* ${d.author?.name || 'N/A'}\n` +
                        `> *\`📄 𝙻𝙸𝙲𝙴𝙽𝚂𝙴 :\`* ${d.license || 'N/A'}\n` +
                        `> *\`🔗 𝙻𝙸𝙽𝙺 :\`* https://npmjs.com/package/${d.name}\n\n` +
                        `> *🔮 ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ 🔮� 𝜗𝜚⋆*`;

        await socket.sendMessage(sender, { 
          image: { url: akira },
          caption: npmInfo, 
          contextInfo: typeof arabianCtx === 'function' ? arabianCtx() : {} 
        }, { quoted: msg });

      } catch (e) { 
        await reply(`Package not found: ${pkg}`); 
      }
      break;
    }

// ════════════ WORK TYPE (MODE) CHANGE ════════════





// ════════════ GIMP ════════════

case 'gimg':
case 'img': {
  const q = args.join(' ').trim();
  if (!q) return reply(`Usage: .gimg <query>`);
  try {
    await socket.sendMessage(sender, {
      react: { text: '🖼️', key: msg.key }
    });
  } catch (_) {}

  try {
    const res = await axios.get(
      `https://www.movanest.xyz/v2/pinterest?query=${encodeURIComponent(q)}&pageSize=10`
    );

    if (res.data && res.data.results && res.data.results.length > 0) {
      const random =
        res.data.results[
          Math.floor(Math.random() * res.data.results.length)
        ];

      const imgUrl = random.image;
      await socket.sendMessage(
        sender,
        {
          image: { url: imgUrl },
          caption:
`*↳ ❝ [🎀  ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ � 𝗜𝗠𝗚𝘀 🎀] ¡! ❞*

*₊❏❜ ⋮ 🔍 Search:* ${q}

> *🔮 ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ 🔮� 𝜗𝜚⋆*`
        },
          { quoted: msg }
      );
    } else {
      await reply(`I cant find it !`);
    }
  } catch (e) {
    console.error(e);
    await reply(`Image search failed:\n${e.message}`);
  }
  break;
}

// ════════════ GETDP ════════════

    case 'getdp':
    case 'pfp': {
      try {
        const qCtx = msg.message?.extendedTextMessage?.contextInfo;
        let target;
        if (qCtx?.mentionedJid?.[0]) {
          target = qCtx.mentionedJid[0];
        } else if (qCtx?.participant) {
          target = qCtx.participant;
        } else if (args[0]?.replace(/[^0-9]/g, '')) {
          target = args[0].replace(/[^0-9]/g, '') + '@s.whatsapp.net';
        } else {
          target = sender;
        }

        let dpUrl;
        try {
          dpUrl = await socket.profilePictureUrl(target, 'image');
        } catch (e) {
          return reply('No DP or Privacy protected');
        }

        await socket.sendMessage(sender, { 
          image: { url: dpUrl }, 
          caption: `*↳ ❝ [🎀  ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ � 𝗗𝗣 🎀] ¡! ❞*\n\n📷 Profile picture of @${target.split('@')[0]}`, 
          mentions: [target] 
        }, { quoted: msg });

      } catch (err) {
        console.error(err);
        reply('Known Error');
      }
      break;
    }


    // ════════════ TAGALL ════════════
    case 'tagall': {
      if (!isGroup) return reply('This command only works in groups.');
      try {
        const gm       = await getCachedGroupMetadata(socket, sender);
        const ps       = gm.participants || [];
        const tm       = args.join(' ').trim() || '*Attention everyone!*';
        const mentions = ps.map(p => p.id);
        let text = `*↳ ❝ [🎀  ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ � 𝗧𝗮𝗴𝗮𝗹𝗹 🎀] ¡! ❞*\n\n> *\`🗣️ :\`* ${tm}\n\n`;
        for (const p of ps) text += `₊❏❜ ⋮ @${p.id.split('@')[0]}\n`;
        text += `\n> *🔮 ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ 🔮� 𝜗𝜚⋆*`;
        await socket.sendMessage(sender, { text, mentions }, { quoted: msg });
      } catch (e) { await reply(`tagall failed: ${e.message}`); }
      break;
    }

    // ════════════ HIDETAG ════════════
    case 'hidetag': {
      if (!isGroup) return reply('*Groups only.*');
      try {
        const gm = await getCachedGroupMetadata(socket, sender);
        await socket.sendMessage(sender, { text: args.join(' ').trim() || '*🗣️ Attention Everybody !*', mentions: gm.participants.map(p => p.id) }, { quoted: msg });
      } catch (e) { await reply(`*hidetag failed: ${e.message}*`); }
      break;
    }

    // ════════════ ADD member ════════════
case 'add': {
    if (!isOwner) {
        return await socket.sendMessage(sender, {
            text: '👥 This command use only owner.'
        }, { quoted: msg });
    }

   if (!isGroup) {
        return await socket.sendMessage(sender, {
            text: '👥 This command use only group.'
        }, { quoted: msg });
    }

    const q = msg.message?.conversation || 
              msg.message?.extendedTextMessage?.text || '';

    const number = q.trim().replace(/[^0-9]/g, '');
    if (!number) {
        return await socket.sendMessage(sender, { 
            text: '*❗ Please provide a phone number!* \n📋 Example: .add 94712345678' 
        });
    }

    try {
        await socket.sendMessage(sender, { react: { text: '➕', key: msg.key } });

        const userJid = number + '@s.whatsapp.net';
        await socket.groupParticipantsUpdate(msg.key.remoteJid, [userJid], 'add');

        await socket.sendMessage(sender, { 
            text: `*✅ Successfully added +${number} to the group!*` 
        }, { quoted: msg });

        await socket.sendMessage(sender, { react: { text: '✅', key: msg.key } });

    } catch (err) {
        console.error('Add Error:', err);
        await socket.sendMessage(sender, { 
            text: `*❌ Failed to add member!*\n*Reason:* ${err.message}` 
        });
    }
    break;
}

    // ════════════ KICK ════════════
    case 'kick':
    case 'remove': {
      if (!isGroup) return reply('Groups only.');
      const qCtx   = msg.message?.extendedTextMessage?.contextInfo;
      const target = qCtx?.participant || (args[0]?.replace(/[^0-9]/g,'') ? args[0].replace(/[^0-9]/g,'') + '@s.whatsapp.net' : null);
      if (!target) return reply(`Reply to a user's message or use: ${prefix}kick <number>`);
      try { await socket.groupParticipantsUpdate(sender, [target], 'remove'); await reply(`✅ Removed ${target.split('@')[0]}`); }
      catch (e) { await reply(`Kick failed: ${e.message}`); }
      break;
    }

    // ════════════ BIO ════════════
    case 'bio':
    case 'setbio': {
      const text = args.join(' ').trim();
      if (!text) return reply(`Usage: ${prefix}bio <text>`);
      try { await socket.updateProfileStatus(text); await reply(`✅ Bio updated: ${text}`); }
      catch (e) { await reply(`Failed: ${e.message}`); }
      break;
    }

// ════════════ TAGADMIN ════════════

    case 'tagadmin': {
      if (!isGroup) return reply('This command only works in groups.');
      try {
        const gm     = await getCachedGroupMetadata(socket, sender);
        const admins = gm.participants.filter(p => p.admin);
        if (!admins.length) return reply('No admins found in this group.');
        const tm       = args.join(' ').trim() || '*Attention admins!*';
        const mentions = admins.map(p => p.id);
        let text = `╭─⊹₊⟡⋆『 \`𝐀𝐝𝐦𝐢𝐧\` 』𖤐.ᐟ\n*┃* ${tm}\n*┃*\n`;
        for (const p of admins) text += `*┃* @${p.id.split('@')[0]}\n`;
        text += `╰──────────────────<𝟑 .ᐟ\n\n> *🔮 ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ 🔮� 𝜗𝜚⋆*`;
        await socket.sendMessage(sender, { text, mentions }, { quoted: msg });
      } catch (e) { await replyFq(`tagadmin failed: ${e.message}`); }
      break;
    }

    // ════════════ PROMOTE ════════════
    case 'promote': {
      if (!isGroup) return reply('Groups only.');
      const qCtxP   = msg.message?.extendedTextMessage?.contextInfo;
      const targetP = qCtxP?.participant || (args[0]?.replace(/[^0-9]/g,'') ? args[0].replace(/[^0-9]/g,'') + '@s.whatsapp.net' : null);
      if (!targetP) return reply(`Reply to a user's message or use: ${prefix}promote <number>`);
      try {
        await socket.groupParticipantsUpdate(sender, [targetP], 'promote');
        await reply(`✅ @${targetP.split('@')[0]} has been promoted to admin.`);
      } catch (e) { await reply(`Promote failed: ${e.message}`); }
      break;
    }

    // ════════════ DEMOTE ════════════
    case 'demote': {
      if (!isGroup) return reply('Groups only.');
      const qCtxD   = msg.message?.extendedTextMessage?.contextInfo;
      const targetD = qCtxD?.participant || (args[0]?.replace(/[^0-9]/g,'') ? args[0].replace(/[^0-9]/g,'') + '@s.whatsapp.net' : null);
      if (!targetD) return reply(`Reply to a user's message or use: ${prefix}demote <number>`);
      try {
        await socket.groupParticipantsUpdate(sender, [targetD], 'demote');
        await reply(`✅ @${targetD.split('@')[0]} has been demoted.`);
      } catch (e) { await reply(`Demote failed: ${e.message}`); }
      break;
    }

    // ════════════ LOCKGROUP ════════════
    case 'lockgroup': {
      if (!isGroup) return reply('Groups only.');
      try {
        await socket.groupSettingUpdate(sender, 'announcement');
        await reply('🔒 Group locked — only admins can send messages.');
      } catch (e) { await replyFq(`Lock failed: ${e.message}`); }
      break;
    }

    // ════════════ UNLOCKGROUP ════════════
    case 'unlockgroup': {
      if (!isGroup) return replyFq('Groups only.');
      try {
        await socket.groupSettingUpdate(sender, 'not_announcement');
        await reply('🔓 Group unlocked — everyone can send messages.');
      } catch (e) { await reply(`Unlock failed: ${e.message}`); }
      break;
    }

    // ════════════ MUTE ════════════
    case 'mute': {
      if (!isGroup) return reply('Groups only.');
      const durStr = (args[0] || '').toLowerCase();
      const durMap = { '1h': 3600, '6h': 21600, '1d': 86400, '7d': 604800 };
      const secs   = durMap[durStr];
      if (!secs) return reply(`Usage: .mute <1h|6h|1d|7d>`);
      try {
        await socket.groupSettingUpdate(sender, 'announcement');
        await reply(`🔇 Group muted for *${durStr}*. Use *.unmute* to restore early.`);
        setTimeout(async () => {
          try { await socket.groupSettingUpdate(sender, 'not_announcement'); } catch (_) {}
        }, secs * 1000);
      } catch (e) { await reply(`Mute failed: ${e.message}`); }
      break;
    }

    // ════════════ UNMUTE ════════════
    case 'unmute': {
      if (!isGroup) return reply('Groups only.');
      try {
        await socket.groupSettingUpdate(sender, 'not_announcement');
        await reply('🔊 Group unmuted — everyone can send messages.');
      } catch (e) { await reply(`Unmute failed: ${e.message}`); }
      break;
    }

    // ════════════ GROUPINFO ════════════
    case 'groupinfo': {
      if (!isGroup) return reply('Groups only.');
      try {
        const gm      = await getCachedGroupMetadata(socket, sender);
        const total   = gm.participants.length;
        const admCnt  = gm.participants.filter(p => p.admin).length;
        const created = gm.creation ? new Date(gm.creation * 1000).toLocaleDateString() : 'Unknown';
        await reply(
          `*↳ ❝ [🎀  ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ � 𝗚𝗜𝗻𝗳𝗼 🎀] ¡! ❞*\n\n` +
          `₊❏❜ ⋮ *\`📛 𝙽𝙰𝙼𝙴 :\`* ${gm.subject}\n` +
          `₊❏❜ ⋮ *\`🆔 𝙹𝙸𝙳 :\`* ${gm.id}\n` +
          `₊❏❜ ⋮ *\`📝 𝙳𝙴𝚂𝙲 :\`* ${(gm.desc || 'None').slice(0, 100)}\n` +
          `₊❏❜ ⋮ *\`👥 𝙼𝙴𝙼𝙱𝙴𝚁𝚂 :\`* ${total}\n` +
          `₊❏❜ ⋮ *\`👑 𝙰𝙳𝙼𝙸𝙽𝚂 :\`* ${admCnt}\n` +
          `₊❏❜ ⋮ *\`📅 𝙲𝚁𝙴𝙰𝚃𝙴𝙳 :\`* ${created}\n\n` +
          `> *🔮 ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ 🔮� 𝜗𝜚⋆*`
        );
      } catch (e) { await reply(`groupinfo failed: ${e.message}`); }
      break;
    }

    // ════════════ SETNAME ════════════
    case 'setname': {
      if (!isGroup) return reply('Groups only.');
      const newName = args.join(' ').trim();
      if (!newName) return reply(`Usage: .setname <new name>`);
      try {
        await socket.groupUpdateSubject(sender, newName);
        await reply(`✅ Group name changed to: *${newName}*`);
      } catch (e) { await reply(`setname failed: ${e.message}`); }
      break;
    }

    // ════════════ SETDESC ════════════
    case 'setdesc': {
      if (!isGroup) return reply('Groups only.');
      const newDesc = args.join(' ').trim();
      if (!newDesc) return reply(`Usage: .setdesc <description>`);
      try {
        await socket.groupUpdateDescription(sender, newDesc);
        await reply(`✅ Group description updated.`);
      } catch (e) { await reply(`setdesc failed: ${e.message}`); }
      break;
    }

    // ════════════ SETICON ════════════

case 'seticon': {
    if (!isGroup) return reply('Groups only.');

    const groupId = msg.key.remoteJid; 

    const quotedIcon = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
    if (!quotedIcon?.imageMessage) return reply(`Reply to an image with *.seticon*`);

    try {
        const media = await downloadQuotedMedia(quotedIcon);

        if (!media || !media.buffer) return reply('Could not download image.');

        await socket.updateProfilePicture(groupId, media.buffer);

        await reply('✅ Group icon updated successfully.');
    } catch (e) { 
        console.log(e);
        await reply(`seticon failed: ${e.message}`); 
    }
    break;
}


    // ════════════ LINKGROUP ════════════
    case 'linkgroup': {
      if (!isGroup) return reply('Groups only.');
      try {
        const code = await socket.groupInviteCode(sender);
        await reply(`🔗 *Group Invite Link:*\nhttps://chat.whatsapp.com/${code}`);
      } catch (e) { await reply(`linkgroup failed: ${e.message}`); }
      break;
    }

    // ════════════ REVOKELINK ════════════
    case 'revokelink': {
      if (!isGroup) return reply('Groups only.');
      try {
        const newCode = await socket.groupRevokeInvite(sender);
        await reply(`✅ Invite link revoked.\n🔗 *New link:*\nhttps://chat.whatsapp.com/${newCode}`);
      } catch (e) { await reply(`revokelink failed: ${e.message}`); }
      break;
    }

    // ════════════ LEAVE ════════════
    case 'leave': {
      if (!isGroup) return reply('Groups only.');
      if (!isOwner && !isSessionOwner && !isDevUser) return reply('Only owner can make the bot leave.');
      try {
        await reply('👋 Goodbye! Leaving group...');
        await delay(1500);
        await socket.groupLeave(sender);
      } catch (e) { await reply(`leave failed: ${e.message}`); }
      break;
    }

// ════════════ HENTAI ════════════

case 'hentai': {
  try {
    await socket.sendMessage(sender, {
      react: { text: '🔞', key: msg.key }
    });
  } catch (_) {}

  try {
    const response = await axios.get('https://www.movanest.xyz/v2/hentai?query=random');
    const data = response.data;

    if (data && data.status && data.result && data.result.length > 0) {
      const results = data.result;
      const randomVideo = results[Math.floor(Math.random() * results.length)];

      const videoUrl = randomVideo.video_1 || randomVideo.video_2;
      if (!videoUrl) return reply("No Video Available !");

      await socket.sendMessage(
        sender, 
        {
          video: { url: videoUrl },
          caption:
`*↳ ❝ [🔞 𝗛𝗲𝗻𝘁𝗮𝗶 𝗥𝗮𝗻𝗱𝗼𝗺 🔞] ¡! ❞*

*₊❏❜ ⋮ 🎬 Title:* ${randomVideo.title}
*₊❏❜ ⋮ 📁 Category:* ${randomVideo.category}
*₊❏❜ ⋮ 👁️ Views:* ${randomVideo.views_count}

> *🔮 ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ 🔮� 𝜗𝜚⋆*`
        }, 
        { quoted: msg }
      );
    } else {
      await reply("Server Error ! pls try again later .");
    }

  } catch (error) {
    console.error(error);
    await reply(`Error! API:\n${error.message}`);
  }
  break;
}

// ════════════ FANCY TEXT ════════════

case 'styletext':
case 'fancy':
case 'fancytext': {
    const q = msg.message?.conversation || 
              msg.message?.extendedTextMessage?.text || 
              msg.message?.imageMessage?.caption || '';

    const textToStyle = q.replace(/^[^\s]+\s+/, '').trim();

    if (!textToStyle || textToStyle === '') {
        return await socket.sendMessage(sender, { 
            text: '*❓ Text Is Missing.* \n📋 Ex: .styletext Hello World' 
        });
    }

    try {
        await socket.sendMessage(sender, { react: { text: '✨', key: msg.key } });

        const response = await axios.get(`https://www.movanest.xyz/v2/fancytext?word=${encodeURIComponent(textToStyle)}`);

        if (!response.data.status) {
            throw new Error('API processing failed');
        }

        const results = response.data.results;

        let styledMsg = `*✨ FANCY TEXT STYLES *\n\n`;
        styledMsg += `*Original:* ${textToStyle}\n\n`;
        styledMsg += `*┏━━━━━°⌜ \`赤い糸\` ⌟°━━━━━┓*\n`;

        results.slice(0, 25).forEach((styledText, index) => {
            styledMsg += `*┃ ${index + 1}.* ${styledText}\n`;
        });

        styledMsg += `*┗━━━━━°⌜ \`赤い糸\` ⌟°━━━━━┛*\n\n`;
        styledMsg += `> *🔮 ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ 🔮� 𝜗𝜚⋆*`;

        await socket.sendMessage(sender, { 
            image: { url: akira }, 
            text: styledMsg
        }, { quoted: msg });

        await socket.sendMessage(sender, { react: { text: '✅', key: msg.key } });

    } catch (err) {
        console.error('StyleText API Error:', err);
        await socket.sendMessage(sender, { 
            text: `*❌ Known Error Try Again*` 
        });
    }
    break;
}


// ════════════ OWNER ════════════

case 'owner': {
    const ownerNum = '+94754879431';
    const ownerName = 'お🔮 ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ 🔮࣪𖤐.ᐟ';

    try { await socket.sendMessage(sender, { react: { text: '🥷', key: msg.key } }); } catch (_) {}

    await socket.sendMessage(sender, {
        image: { url: akira }, 
        contacts: {
            displayName: ownerName,
            contacts: [{
                vcard: `BEGIN:VCARD\nVERSION:3.0\nFN:${ownerName}\nORG: ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ � 𝐎𝐰𝐧𝐞𝐫;\nTEL;type=CELL;type=VOICE;waid=${ownerNum.slice(1)}:${ownerNum}\nEND:VCARD`
            }]
        }
    });

    await socket.sendMessage(sender, {
        text: `𝜗𝜚 ₊˚ ✨ *[  ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ � 𝕆𝕨𝕟𝕖𝕣 ]*✨ ˚₊ 𝜗𝜚

╭─── ₊˚ ✦ ₊˚ ───╮
  🌸 *Name:* ${ownerName}
  💌 *Contact:* ${ownerNum}
╰─── ₊˚ ✦ ₊˚ ───╯

✦ *Developer Support:*
> _Feel free to reach out for bot support, custom setups, or bug reports._

> 𝜗𝜚⋆  ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡  Official Bot ✨`,
        contextInfo: {
            mentionedJid: [`${ownerNum.slice(1)}@s.whatsapp.net`]
        }
    }, {
        quoted: msg
    });

    break;
}

// ════════════ LVCAL ════════════
case 'lvcal': {
    const q = msg.message?.conversation || 
              msg.message?.extendedTextMessage?.text || '';

    const parts = q.trim().split('&');
    if (parts.length !== 2) {
        return await socket.sendMessage(sender, { 
            text: '*❗ Please provide two names!* \n📋 Example: .lvcal John & Jane' 
        });
    }

    try {
        await socket.sendMessage(sender, { react: { text: '💕', key: msg.key } });

        const name1 = parts[0].trim();
        const name2 = parts[1].trim();

        const combined = name1.toLowerCase() + name2.toLowerCase();
        let hash = 0;
        for (let i = 0; i < combined.length; i++) {
            hash = combined.charCodeAt(i) + ((hash << 5) - hash);
        }
        const percentage = Math.abs(hash % 101);

        let hearts = '';
        if (percentage >= 90) hearts = '💖💖💖💖💖';
        else if (percentage >= 70) hearts = '💖💖💖💖';
        else if (percentage >= 50) hearts = '💖💖💖';
        else if (percentage >= 30) hearts = '💖💖';
        else hearts = '💖';

        let shipText = `*↳ ❝ [🎀  ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ � 𝗟𝘃𝗖𝗮𝗹 🎀] ¡! ❞*\n\n`;
        shipText += `*${name1}* 💑 *${name2}*\n\n`;
        shipText += `${hearts}\n`;
        shipText += `*Love Percentage:* ${percentage}%\n\n`;

        if (percentage >= 80) shipText += `*Perfect Match! 🔥💕*`;
        else if (percentage >= 60) shipText += `*Great Chemistry! ✨💝*`;
        else if (percentage >= 40) shipText += `*Good Potential! 💫💓*`;
        else if (percentage >= 20) shipText += `*Needs Work! 🤔💔*`;
        else shipText += `*Not Meant To Be! 😢💔*`;

        shipText += `\n\n> *🔮 ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ 🔮� 𝜗𝜚⋆*`;

        await socket.sendMessage(sender, { text: shipText }, { quoted: msg });
        await socket.sendMessage(sender, { react: { text: '✅', key: msg.key } });

    } catch (err) {
        console.error('Ship Error:', err);
        await socket.sendMessage(sender, { text: '*❌ Love calculator failed!*' });
    }
    break;
}

// ════════════ HACK ════════════

case 'hack': {
    try {
        const from = msg.key.remoteJid; 
        const steps = [
            '🎀 * ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡ � 𝐇𝐚𝐜𝐤 𝐒𝐭𝐚𝐫𝐢𝐧𝐠...* 🎀',
            '`ɪɴɪᴛɪᴀʟɪᴢɪɴɢ ʜᴀᴄᴋɪɴɢ ᴛᴏᴏʟꜱ...` 🛠️',
            '`ᴄᴏɴɴᴇᴄᴛɪɴɢ ᴛᴏ ʀᴇᴍᴏᴛᴇ ꜱᴇʀᴠᴇʀ...` 🌐',
            '```[##] 20%``` ⏳',
            '```[####] 40%``` ⏳',
            '```[######] 60%``` ⏳',
            '```[########] 80%``` ⏳',
            '```[##########] 100%``` ✅',
            '🔒 *𝐒ystem 𝐁reach: 𝐒uccessful!* 🔓',
            '*🎀  ⟡ ꜱ ᴀ ᴅ ᴇ ᴡ - ᴍ ɪ ɴ ɪ ⟡  𝐇acking 𝐒uccessful 🎭*',
        ];

        await socket.sendMessage(from, { react: { text: '💀', key: msg.key } });

        let initialMsg = await socket.sendMessage(from, { text: steps[0] }, { quoted: msg });

        for (let i = 1; i < steps.length; i++) {
            await new Promise(resolve => setTimeout(resolve, 1000)); 

            await socket.sendMessage(from, {
                text: steps[i],
                edit: initialMsg.key,
                contextInfo: typeof arabianCtx === 'function' ? arabianCtx() : {} 
            });
        }

    } catch (e) {
        console.log(e);
        reply(`❌ *Error!* ${e.message}`);
    }
    break;
}

// 🔴🔴🔴 මෙන්න මෙතන තමයි switch එක වැහෙන්නේ! 🔴🔴🔴
} 

// 🔥🔥🔥 PLUGIN EXECUTION කෑල්ල දැන් තියෙන්නේ switch එකෙන් එලියේ 🔥🔥🔥
const plugin = findPluginForCommand(command);
if (plugin) {
    // 🔥 Non-blocking background dispatch: ensures other users never freeze during downloads!
    (async () => {
        try {
            await plugin.handler({ socket, msg, sender, command, args, reply, m, quoted, isOwner, isGroup, botNumber, senderNumber, metaQuote: msg, sessionConfig, activeSockets });
        } catch (pluginErr) {
            console.error(`Plugin ${plugin.name} error:`, pluginErr.message);
        }
    })();
}

// ---------------------------------------------------------
        } catch (error) {
            console.error('Command handler error:', error);
            await socket.sendMessage(sender, {
                text: `❌ ERROR\nAn error occurred: ${error.message}`,
            });
        }
    });
}

router.get('/', async (req, res) => {
    const { number } = req.query;

    if (!number) {
        return res.status(400).send({
            error: 'Number parameter is required'
        });
    }

    if (activeSockets.size >= 77) {
        return res.status(429).send({ 
            status: 'limit_reached',
            message: 'Active connections limit reached. Please try again in 1 hour.'
        });
    }

    const sanitizedNumber = number.replace(/[^0-9]/g, '');
    if (activeSockets.has(sanitizedNumber)) {
        return res.status(200).send({
            status: 'already_connected',
            message: 'This number is already connected'
        });
    }

    global._pairingInFlight = global._pairingInFlight || new Set();
    if (global._pairingInFlight.has(sanitizedNumber)) {
        return res.status(200).send({
            status: 'pairing_in_progress',
            message: 'Pairing or reconnect is already in progress for this number'
        });
    }

    try {
        const existingCreds = await Auth.findOne({ sessionId: sanitizedNumber, key: 'creds' }).lean();
        if (existingCreds?.value) {
            const parsed = JSON.parse(existingCreds.value, BufferJSON.reviver);
            if (parsed && (parsed.registered || parsed.me?.id)) {
                return res.status(200).send({
                    status: 'already_connected',
                    message: 'This number is already registered and reconnecting automatically'
                });
            }
        }
    } catch (_) {}

    global._pairingInFlight.add(sanitizedNumber);
    try {
        await EmpirePair(number, res);
    } finally {
        global._pairingInFlight.delete(sanitizedNumber);
    }
});


router.get('/active', (req, res) => {
    console.log('Active sockets:', Array.from(activeSockets.keys()));
    res.status(200).send({
        count: activeSockets.size,
        numbers: Array.from(activeSockets.keys())
    });
});
// ════════════ 📊 SERVER LIVE STATS API ENDPOINT ════════════
router.get('/livestats', (req, res) => {
    try {
        const uptime = process.uptime();

        // 🔥 FIX: heapUsed වෙනුවට rss දැම්මා (Heroku එකෙන් මනින ඇත්තම සම්පූර්ණ බර)
        const ramUsed = (process.memoryUsage().rss / 1024 / 1024).toFixed(2);

        const sessionsCount = typeof activeSockets !== 'undefined' ? activeSockets.size : 0;

        res.json({
            uptime: uptime,
            ramUsed: ramUsed,
            sessionsCount: sessionsCount
        });
    } catch (error) {
        console.error("Stats API Error:", error);
        res.status(500).json({ error: "Failed to fetch stats" });
    }
});

let isShuttingDown = false;
async function gracefulShutdown(signal) {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`\n🛑 [${signal}] Received! Saving all active sessions to MongoDB before exiting...`);

    // 🔥 FIX: සර්වර් එක Off වෙන්න කලින් පෙන්ඩින් තියෙන ඔක්කොම Keys DB එකට Force Save කරනවා!
    for (const [id, sessionData] of activeSockets.entries()) {
        try {
            // අන්තිම මොහොතේ හරි Keys ටික Database එකට ලියනවා
            if (sessionData.saveCreds) {
                await sessionData.saveCreds(); 
            }
            sessionData.socket?.ws?.close?.();
        } catch (e) {
            console.error(`Failed to save closing keys for ${id}:`, e.message);
        }
    }

    console.log('✅ Graceful shutdown complete. All keys safely saved to MongoDB. Exiting.');
    process.exit(0);
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

process.on('exit', () => {

});

// 🔥 Anti-Crash Shield 🔥 (Restart වෙන එක සදහටම නැවැත්තුවා!)
process.on('unhandledRejection', (reason, promise) => {
    // 🚨 වද දෙන කුණු එරර්ස් ටික Terminal එකෙන් හංගනවා
    const reasonStr = String(reason);
    if (!reasonStr.includes('Bad MAC') && !reasonStr.includes('decrypt') && !reasonStr.includes('status@broadcast')) {
        // අනිත් ලෙඩ ආවොත් සර්වර් එක රීස්ටාර්ට් නොකර ලොග් එකක් විතරක් දානවා
        // console.log('🚨 [ANTI-CRASH] Unhandled Rejection at:', promise, 'reason:', reasonStr.slice(0, 100)); 
    }
});

// අර pm2 restart ගහන භයානක කෑල්ල සම්පූර්ණයෙන්ම අයින් කළා! 🚀
// 🔥 මෙය Add කරන්න - Server Start එකේදීම පවතින Sessions Auto-Connect වෙනවා

module.exports = router;
async function sendCategoryWebview(socket, msg, sender, categoryName, commandsArray, prefix = '.') {
    try {
        const crypto = require('crypto');
        const randomResId = crypto.randomUUID(); 
        const randomBotResId = crypto.randomUUID();

        const nameLower = categoryName.toLowerCase();

        // 💙 Default Theme (Others) -> තද නිල් පාට (Deep Blue)
        let pC = "#2962ff"; let sC = "rgba(41,98,255,0.3)"; let pS = "✨"; 
        let svg = `<svg width="60" height="60" viewBox="0 0 100 100"><polygon points="50,15 61,38 85,38 65,53 73,76 50,61 27,76 35,53 15,38 39,38" fill="none" stroke="${pC}" stroke-width="2"><animateTransform attributeName="transform" type="rotate" from="0 50 50" to="360 50 50" dur="8s" repeatCount="indefinite"/></polygon></svg>`;

        // 🔥 Themes
        if (nameLower.includes("ai") || nameLower.includes("gpt")) {
            pC = "#ff0844"; sC = "rgba(255,8,68,0.3)"; pS = "💮"; 
            svg = `<svg width="60" height="60" viewBox="0 0 100 100"><circle cx="50" cy="50" r="45" fill="none" stroke="${pC}" stroke-width="2"/><rect x="25" y="35" width="50" height="30" rx="10" fill="#111" stroke="${pC}" stroke-width="2"/><circle cx="35" cy="50" r="5" fill="${pC}"/><circle cx="65" cy="50" r="5" fill="${pC}"/></svg>`;
        } else if (nameLower.includes("down")) {
            pC = "#00f2fe"; sC = "rgba(0,242,254,0.3)"; pS = "🌸"; 
            svg = `<svg width="60" height="60" viewBox="0 0 100 100"><rect x="20" y="20" width="60" height="60" rx="15" fill="#001a1a" stroke="${pC}" stroke-width="2"/><path d="M50,35 L50,65 M35,50 L50,65 L65,50" stroke="${pC}" stroke-width="4" stroke-linecap="round"/><line x1="30" y1="75" x2="70" y2="75" stroke="${pC}" stroke-width="4"/></svg>`;
        } else if (nameLower.includes("movie") || nameLower.includes("series")) {
            pC = "#f6d365"; sC = "rgba(246,211,101,0.3)"; pS = "🍿"; 
            svg = `<svg width="60" height="60" viewBox="0 0 100 100"><rect x="25" y="20" width="30" height="25" rx="5" fill="none" stroke="${pC}" stroke-width="2"/><circle cx="33" cy="30" r="3" fill="${pC}"/><circle cx="47" cy="30" r="3" fill="${pC}"/><line x1="40" y1="20" x2="40" y2="10" stroke="${pC}" stroke-width="2"/><circle cx="40" cy="8" r="2" fill="${pC}"/><rect x="30" y="45" width="20" height="30" rx="3" fill="none" stroke="${pC}" stroke-width="2"/><path d="M40,55 L55,55 L55,60" fill="none" stroke="${pC}" stroke-width="2" stroke-linecap="round"/><rect x="55" y="50" width="25" height="15" fill="#111" stroke="${pC}" stroke-width="2"/><circle cx="62" cy="42" r="6" fill="none" stroke="${pC}" stroke-width="2"><animateTransform attributeName="transform" type="rotate" from="0 62 42" to="360 62 42" dur="2s" repeatCount="indefinite"/></circle><circle cx="75" cy="42" r="6" fill="none" stroke="${pC}" stroke-width="2"><animateTransform attributeName="transform" type="rotate" from="0 75 42" to="360 75 42" dur="2s" repeatCount="indefinite"/></circle><polygon points="80,52 90,48 90,67 80,63" fill="none" stroke="${pC}" stroke-width="2"/></svg>`;
        } else if (nameLower.includes("song") || nameLower.includes("music")) {
            pC = "#ffeb3b"; sC = "rgba(255,235,59,0.3)"; pS = "🎵"; // 💛 කහ පාට දැම්මා!
            svg = `<svg width="60" height="60" viewBox="0 0 100 100"><circle cx="50" cy="50" r="45" fill="none" stroke="${pC}" stroke-width="2"/><path d="M40,70 A10,10 0 1,1 40,50 L40,30 L70,30 L70,55 A10,10 0 1,1 70,35 L45,35 L45,70 Z" fill="${pC}"/></svg>`;
        } else if (nameLower.includes("admin") || nameLower.includes("group")) {
            pC = "#0ba360"; sC = "rgba(11,163,96,0.3)"; pS = "🛡"; 
            svg = `<svg width="60" height="60" viewBox="0 0 100 100"><circle cx="50" cy="40" r="15" fill="none" stroke="${pC}" stroke-width="2"/><path d="M25,80 Q50,50 75,80" fill="none" stroke="${pC}" stroke-width="2"/><circle cx="25" cy="50" r="10" fill="none" stroke="${pC}" stroke-width="2"/><path d="M5,80 Q25,60 40,80" fill="none" stroke="${pC}" stroke-width="2"/><circle cx="75" cy="50" r="10" fill="none" stroke="${pC}" stroke-width="2"/><path d="M60,80 Q75,60 95,80" fill="none" stroke="${pC}" stroke-width="2"/></svg>`;
        } else if (nameLower.includes("tool") || nameLower.includes("edit")) {
            pC = "#b185fa"; sC = "rgba(177,133,250,0.3)"; pS = "🍃"; 
            svg = `<svg width="60" height="60" viewBox="0 0 100 100"><circle cx="50" cy="50" r="20" fill="none" stroke="${pC}" stroke-width="4" stroke-dasharray="10 5"><animateTransform attributeName="transform" type="rotate" from="0 50 50" to="360 50 50" dur="5s" repeatCount="indefinite"/></circle><circle cx="50" cy="50" r="10" fill="${pC}"/></svg>`;
              // අනිත් Themes වලට පල්ලෙහායින් මේක දාන්න
        } else if (nameLower.includes("premium") || nameLower.includes("vip")) {
            pC = "#ffbc00"; // 👑 Gold Colo
            sC = "rgba(255,188,0,0.3)";
            pS = "💎"; 
            // දියමන්ති හැඩයේ ලස්සන SVG Animation එකක්
            svg = `<svg width="60" height="60" viewBox="0 0 100 100"><path d="M50 15 L85 40 L50 90 L15 40 Z" fill="none" stroke="${pC}" stroke-width="3"><animateTransform attributeName="transform" type="translate" values="0,0; 0,-5; 0,0" dur="2s" repeatCount="indefinite"/></path><line x1="15" y1="40" x2="85" y2="40" stroke="${pC}" stroke-width="2"/><line x1="50" y1="15" x2="50" y2="90" stroke="${pC}" stroke-width="2"/></svg>`;

        } else if (nameLower.includes("18") || nameLower.includes("nsfw") || nameLower.includes("hentai")) {
            pC = "#ff1493"; // 💋 Deep Pink Color (ඔයා ඉල්ලපු රෝස පාට)
            sC = "rgba(255,20,147,0.3)";
            pS = "💋"; 
            // 18+ Menu එකට ගැළපෙන Beating Heart SVG Animation එකක්
            svg = `<svg width="60" height="60" viewBox="0 0 100 100"><path d="M50 85 C 20 55, 10 30, 25 15 C 35 5, 50 20, 50 20 C 50 20, 65 5, 75 15 C 90 30, 80 55, 50 85 Z" fill="none" stroke="${pC}" stroke-width="3"><animateTransform attributeName="transform" type="scale" values="1; 1.05; 1" dur="1.5s" repeatCount="indefinite" additive="sum"/></path></svg>`;
        }

        // 🔥 පාවී පාවී වැටෙන Animation එක (Swaying System) 
        // දැන් තැලෙන්නේ නෑ (Squash වෙන්නේ නෑ), ගොඩක් හිමීට පාවෙන්නේ!
        let particlesHtml = `<svg class="psvg">`;
        for (let i = 0; i < 8; i++) { // ගාන 8කට අඩු කරා
            let x = Math.random() * 90 + 5; 
            let delay = Math.random() * 10; // එකින් එක එන්න වෙලාව වෙනස් කරා
            let dur = Math.random() * 10 + 12; // තත්පර 12ත් 22ත් අතර (ගොඩාක් හිමීට වැටෙන්නේ)
            let sway = Math.random() * 8 + 4; // වමට දකුණට පාවෙන දුර
            let swayDur = dur / 3; 

            particlesHtml += `
            <text x="${x.toFixed(1)}%" y="-10%" font-size="22" text-anchor="middle">
                ${pS}
                <animate attributeName="y" values="-10%;110%" dur="${dur.toFixed(1)}s" begin="${delay.toFixed(1)}s" repeatCount="indefinite"/>
                <animate attributeName="x" values="${x.toFixed(1)}%;${(x+sway).toFixed(1)}%;${(x-sway).toFixed(1)}%;${x.toFixed(1)}%" dur="${swayDur.toFixed(1)}s" begin="${delay.toFixed(1)}s" repeatCount="indefinite"/>
            </text>`;
        }
        particlesHtml += `</svg>`;

        if (nameLower.includes("down")) {
            const hasTtp = commandsArray.some(c => (typeof c === 'string' ? c : c.cmd).toLowerCase().includes('ttp'));
            if (!hasTtp) commandsArray.splice(3, 0, { cmd: 'ttp', desc: 'TT photo to video' });

            const hasXxx = commandsArray.some(c => (typeof c === 'string' ? c : c.cmd).toLowerCase().includes('xxx'));
            if (!hasXxx) commandsArray.splice(Math.floor(commandsArray.length / 2), 0, { cmd: 'xxx', desc: 'Download XNXX Video' });
        }

        if (nameLower.includes("movie") || nameLower.includes("series")) {
            const addMovies = [
                { cmd: 'cinesubz', desc: 'Sinhala Subbed movies from Cinesubz' },
                { cmd: 'cinesubz2', desc: 'Sinhala Subbed movies/tv shows (Backup API)' },
                { cmd: 'tv', desc: 'Sinhala Subbed TV Series from Cinesubz' },
                { cmd: 'movielk', desc: 'Sinhala dubbed/subbed movies' },
                { cmd: 'moviepro', desc: 'English movies from Moviebox Pro' },
                { cmd: 'sinhalasub', desc: 'Sinhalasub.lk movies' },
                { cmd: 'kdrama', desc: 'Korean drama, movie & tv series' },
                { cmd: 'sublk', desc: 'Sub.lk movies' },
                { cmd: 'hanime', desc: 'animetv serious group or inbox chat' },
                { cmd: 'cinesend', desc: 'Send movie group or inbox chat' },
                { cmd: '1tamil', desc: 'tamilmv group or inbox chat' },
                { name: 'baiscropes', cmd: 'bais', desc: 'group send and inbox' }

            ];
            for (let m of addMovies) {
                if (!commandsArray.some(c => (typeof c === 'string' ? c : c.cmd).toLowerCase().includes(m.cmd))) {
                    commandsArray.unshift(m);
                }
            }
        }

        let buttonsHtml = "";
        for (const cmdObj of commandsArray) {
            let rawCmd = typeof cmdObj === 'string' ? cmdObj : cmdObj.cmd;
            let rawDesc = typeof cmdObj === 'string' ? 'CMD' : (cmdObj.desc || '');
            let checkCmd = rawCmd.toLowerCase().replace(/^[.\/#!]/, '').trim();

            if (isInternalButtonCommand(checkCmd)) continue;

            // Handle grouped comma-separated commands
            const subCmds = rawCmd.split(',').map(s => s.replace(/^[.\/#!]/, '').trim()).filter(Boolean);
            const firstCmd = subCmds[0] || rawCmd;
            const finalCmd = prefix + firstCmd;
            const displayTitle = subCmds.join(', ').toUpperCase();
            let shortDesc = rawDesc.length > 25 ? rawDesc.substring(0, 22) + '..' : rawDesc;

            buttonsHtml += `<div class=cr c="${finalCmd}"><b>${displayTitle}</b><i>${shortDesc}</i><span>${finalCmd}</span></div>`;
        }

        // 🔥 CSS/HTML 
        let finalHtml = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0,maximum-scale=1.0,user-scalable=no"><style>*{margin:0;padding:0;box-sizing:border-box;font-family:sans-serif;-webkit-tap-highlight-color:transparent}body{background:#0d001a;color:#fff;overflow-x:hidden}.bg{position:fixed;inset:0;z-index:-1;background:radial-gradient(circle at 20% 30%,${sC} 0,transparent 50%),radial-gradient(circle at 80% 70%,${sC} 0,transparent 50%)}.psvg{position:fixed;top:0;left:0;width:100%;height:100%;pointer-events:none;z-index:999;opacity:0.6}.c{padding:10px;z-index:1}.h{text-align:center;margin-bottom:12px}.hi{display:flex;justify-content:center}.hi svg{animation:d 2s ease-in-out infinite alternate}@keyframes d{0%{transform:translateY(0) scale(1)}100%{transform:translateY(-8px) scale(1.05)}}h1{font-size:20px;color:${pC};text-shadow:0 0 10px ${sC}}p{color:#8c9eff;font-size:11px}.cl{display:grid;grid-template-columns:1fr 1fr;gap:8px}.cr{display:flex;flex-direction:column;align-items:center;text-align:center;background:#fff1;border-bottom:2px solid ${pC};padding:10px 4px;border-radius:10px;gap:4px;z-index:1;position:relative}.cr:active{background:${sC}}b{font-size:13px}i{font-size:9px;color:#aaa;font-style:normal;line-height:1.2}span{background:#0009;padding:3px 8px;border-radius:4px;font-family:monospace;font-size:10px;color:${pC};border:1px solid #fff2;margin-top:2px}.f{text-align:center;color:#555;font-size:9px;padding:10px 0}.pop{position:fixed;background:${pC};color:#fff;padding:4px 8px;border-radius:10px;font-size:11px;font-weight:700;pointer-events:none;transition:.4s;z-index:9999}.pa{opacity:0;transform:translateY(-30px)}</style></head><body><div class=bg></div>${particlesHtml}<div class=c><div class=h><div class=hi>${svg}</div><h1>${categoryName.toUpperCase()} MENU</h1><p>Tap to copy!</p></div><div class=cl id=cl>${buttonsHtml}</div></div><div class=f>SADEW X MINI</div><script>function cp(v,c){let e=document.createElement('textarea');e.value=c;document.body.appendChild(e);e.select();try{document.execCommand('copy')}catch(e){}e.remove();let p=document.createElement('div');p.innerText='Copied!';p.className='pop';p.style.left=(v.clientX-20)+'px';p.style.top=(v.clientY-20)+'px';document.body.appendChild(p);setTimeout(()=>p.classList.add('pa'),10);setTimeout(()=>p.remove(),400)}document.getElementById('cl').onclick=e=>{let t=e.target.closest('.cr');if(t)cp(e,t.getAttribute('c'))};</script></body></html>`;

        const unifiedDataJson = JSON.stringify({
            "response_id": "4db57b2c-8393-484d-8b9a-8e6d1a14b349",
            "sections": [{
                "view_model": {
                    "primitive": {
                        "__typename": "GenAIaeacdsnwHtmlPrimitive",
                        "payload": finalHtml,
                        "trusted_sources": ["thenuxofc.store", "nixel.dev"]
                    },
                    "__typename": "GenAISingleLayoutViewModel"
                }
            }]
        });

        const unifiedData = Buffer.from(unifiedDataJson).toString('base64');

        let buttonMessage = generateWAMessageFromContent(sender, {
            botForwardedMessage: {
                message: {
                    richResponseMessage: {
                        messageType: 1,
                        submessages: [{ messageType: 2, messageText: `✨ *${categoryName.toUpperCase()} MENU* ✨` }],
                        unifiedResponse: { data: unifiedData },
                        contextInfo: {
                            forwardingScore: 1,
                            isForwarded: true,
                            forwardedAiBotMessageInfo: {
                                botJid: "867051314767696@bot"
                            },
                            forwardOrigin: 4
                        }
                    }
                }
            }
        }, { quoted: msg });

        buttonMessage.message.messageContextInfo = {
            deviceListMetadata: {}, deviceListMetadataVersion: 2,
            botMetadata: {
                messageDisclaimerText: "", botResponseId: "b2e40280-433c-45d8-9c1a-270bec558860",
                verificationMetadata: {
                    proofs: [{
                        version: 1, useCase: 1,
                        signature: "TklYRUwuTWVzc2FnZUJ1aWxkZXJWNC43LVZlcmlmaWNhdGlvblNpZ25hdHVyZS5NZXRhZGF0YeN55YRyad2+ZA==",
                        certificateChain: [
                            "TklYRUwuTWVzc2FnZUJ1aWxkZXJWNC43LUNlcnRpZmljYXRlQ2hhaW4uTWV0YWRhdGEOvtJr968bbpKdZreOTwkk9aPN++XPE60RfuzNLkXXc7LE8BOkJOWRpo2oNXaRJ3uCNJ43HY3A+oetnvHSfcxWqmvvTSrBOI5V1NOD6RMsZ/st1XVPUx83AGps1l5jYBOYzqMNy6un2tToJ2Bt9bXRo29tWLZTu8m7TNY/hISwVpVc5tjSet5U7btPN+dMIx2UvykB1jcbWGsdklheeuz8RXSStNXzeaGvsf1lpZ/ugLE4b2BdmlRNKrY6zLE4qFtRYQoS7axOyQX+4QUyN2m9bfm7urQmn+QRSXJwMO7X5kAJJLbkVGJFt9Pm9VXPwQVrK2aaqiXlpusj+7DfDw00OULmYMmZDTqXM0nUVLxj13z0LhMQoQhhNG8utdUn4uKOFceliTZ/xiP+A54GnX9620641bqw3ctfh9NNXPsTEK8hAUD7FDqUhVntHmoEYYEHq8X1tHHZYP49/f2iezTiE8AUaoZo42/jIWQIKohOGNUib2hEqMkW8NsR8vPihvNuqPc0zKZcl6359YFQdjiiW8kCRD/rsDOr9v1eYLFZKYloFyzFqEgj+jcG/V47elOjShJ5CCPwatXwP6HIloVwtgygFsnOFmCg6Ojoivfoz8Nw1qxFwg5OU2cq/1WbWNELKnaFg4eUWCAIJ/3ZIJsEPkgemZxGhE+hdiNn9dkQYBJs1kx2BxdIkJmQ9vJSKkrMz6lTxZM3IJ9mhmKS6zYdU1ppeAao0/ayte997DQParb/AHLN79g0iW1ad0z8ir5jAl0q3a+UZPTSa4YiSqC2PZ/gfxG5wvL2mKmeKowG0RXjmEp5iNxrni+T/HRLZOoH7y0DQ24nMCPg",
                            "TklYRUwuTWVzc2FnZUJ1aWxkZXJWNC43LUNlcnRpZmljYXRlQ2hhaW4uTWV0YWRhdGHsL0Ccm0ELINFZ2IaBhKaeWnVuh0o6nZLCioCn9xpSADzwIS5VCWO+1eVXT2atJOyf7FYlpB0/JA3Us+aQtekuIkHu/zBXijORZ4ClF4+sF3cSTNg6gY/+6iwLK/zs3bMg+GeJrcI65vXfs95Shxlb2Rd5GRT2/2yBmR6Zkf5QwMJuptUHWtM26WY7/xlkEKGFYDZVqOSylusiOzSALa815zC6dCiHoJNLBEKMlaZZQOk57/+OYoU5zzTaEgLhyvNFHSyAlyLQ3SGFtVHAaJZHSmmSPyJowCOB+92Gkk6SWVMsk6FbU8QJWFtlhzV/W/gZ7WzUlS/AKgN0th9/cq20ToFkW7X9c+rtYavufmuieqFhXgaMD8AGsoN9QC/HzNC9D1nydPfFYEUr9BHVy2nF5gM58Y59r2rT8p5LPARIkUp8g+5DLhyW0tdZFZ1305o4AHCayZnp5rjcU2Xi/c1Qf/djBGakmijlMs4aMzKJYD0c4Q8jdI7sNyd876K2wRD+L6KeD2QB3PtCS4P7BWAl5gh5CJ6ZBrwcaKXZqcSjEwm52MqVCgYZdapAaNYUy/QndttjLOG0wxxwuX1hIhMjPnIKZR1kwnqD5EqlHpilrnojRZvjVGN4zEKmilS8rNstt4HHs/D849W+Q6LRVWiWMs0cT2IugrX+Skxd8En7Gq52UEmuVBrSTpN+UpIu20NsVb9lsvuYh3XO441606tOEY2eKcZJdTtqrOTNqbbTk0zVn1yhbOCvmfctBNDhTwaC5QMi0P9wjU5XI9SBtkdQLizc5oqpoiHeqgb8+aJHVLcbgIJ/KLZKtRWFDfzRNM02Csx4etUUapVd2NA/L0oMs/O5T9sVj9FBJ7q99GWr3PVmxJb36mHZLXC4k1gGN9swE0LtzYsUdT5tUo9ri/hS3W/SM+F1p4Kh4QIgRcG3ciIHGN44bnDh3HDCz0fDnzKYw0bclMxZPctEyJ5gEOPF6OAkjD9dEaRGq/tEPf1k9Aub+v2dEjnfrYWAm4E5Zfhs2Xh0CT0k+SzhgKd0K/46ChJ20G5+blwpIvahvTVS68+aVIX6CwXs4tcVx6FnmVsMOOkIasfaqQLZYbNBkuLoZnQAq4j8yRekrQ=="
                        ]
                    }]
                }
            }
        };

        await socket.relayMessage(sender, buttonMessage.message, { messageId: buttonMessage.key.id });

    } catch (error) { console.error("Webview Menu Error:", error); }
}