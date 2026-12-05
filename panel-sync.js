// Stub/fallback panel-sync module for settings panel integration
async function ensurePanelPassword(sanitizedNumber, freshConfig = {}, deps = {}) {
    try {
        if (freshConfig && freshConfig.PANEL_PASSWORD) {
            return freshConfig.PANEL_PASSWORD;
        }
        const suffix = String(sanitizedNumber || '0000').slice(-4);
        return `sadew${suffix}`;
    } catch (_) {
        return 'sadew1234';
    }
}

async function pushBotSettingsToPanel(num, cfg) {
    return true;
}

async function bulkSyncToPanel(deps) {
    return true;
}

function startPanelWebSocket(deps) {
    // No-op when standalone panel-sync server is not configured
}

module.exports = {
    ensurePanelPassword,
    pushBotSettingsToPanel,
    bulkSyncToPanel,
    startPanelWebSocket
};
