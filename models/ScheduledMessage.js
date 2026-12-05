const mongoose = require('mongoose');

const ScheduledMessageSchema = new mongoose.Schema({
    admin_id: { type: String, required: true, index: true },
    bot_number: { type: String, required: true },
    group_jid: { type: String, required: true },
    msg_type: { type: String, enum: ['text', 'photo'], default: 'text' },
    image_url: { type: String, default: '' },
    text: { type: String, required: true },
    schedule_mode: { type: String, enum: ['once', 'daily'], default: 'once' },
    scheduled_at: { type: Date, default: null },
    daily_times: { type: [String], default: [] }, // ['08:00', '14:30', ...] in Asia/Colombo
    days_of_week: { type: [Number], default: [0, 1, 2, 3, 4, 5, 6] }, // 0=Sun .. 6=Sat
    enabled: { type: Boolean, default: true },
    sent: { type: Boolean, default: false },
    last_sent_slots: { type: [String], default: [] }, // ['2026-12-06_08:00']
    created_at: { type: Date, default: Date.now }
});

module.exports = mongoose.models.ScheduledMessage || mongoose.model('ScheduledMessage', ScheduledMessageSchema);
