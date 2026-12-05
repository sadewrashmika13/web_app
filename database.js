const mongoose = require('mongoose');

const AuthSchema = new mongoose.Schema(
    {
        sessionId: { type: String, required: true, index: true },
        key: { type: String, required: true },
        value: { type: String, required: true },
        updatedAt: { type: Date, default: Date.now }
    },
    { collection: "baileys_auth_state" }
);
AuthSchema.index({ sessionId: 1, key: 1 }, { unique: true });

const Auth = mongoose.models.BaileysAuthState || mongoose.model("BaileysAuthState", AuthSchema);

const SessionSchema = new mongoose.Schema({
    number: {
        type: String,
        unique: true,
        required: true
    },
    creds: {
        type: Object,
        required: true
    },
    config: {
        type: Object
    },
    sessionFiles: {
        type: Buffer
    },
    sessionFilesUpdatedAt: {
        type: Date
    },
    updatedAt: {
        type: Date,
        default: Date.now
    }
});

const Session = mongoose.models.SessionNew || mongoose.model('SessionNew', SessionSchema);

const UserSettingsSchema = new mongoose.Schema({
    number: {
        type: String,
        unique: true,
        required: true
    },
    config: {
        type: Object,
        default: {}
    },
    updatedAt: {
        type: Date,
        default: Date.now
    }
});

const UserSettings = mongoose.models.UserSettings || mongoose.model('UserSettings', UserSettingsSchema);

let connectPromise = null;

async function connectMongoDB() {
    try {
        if (mongoose.connection.readyState === 1) {
            return mongoose.connection;
        }
        if (mongoose.connection.readyState === 2 && connectPromise) {
            return await connectPromise;
        }

        const mongoUri = process.env.MONGODB_URI;
        if (!mongoUri) {
            console.error('❌ MONGODB_URI is not set in environment variables/secrets!');
            return null;
        }

        connectPromise = mongoose.connect(mongoUri, {
            bufferCommands: true,
            serverSelectionTimeoutMS: 5000,
            maxPoolSize: 50,
            minPoolSize: 5,
            maxIdleTimeMS: 60000,
            waitQueueTimeoutMS: 10000,
            socketTimeoutMS: 45000,
            family: 4
        });

        await connectPromise;
        console.log('✅ Connected to MongoDB with Max Pool Size 50');
        return mongoose.connection;
    } catch (error) {
        console.error('❌ MongoDB connection failed:', error.message);
        return null;
    }
}

module.exports = {
    mongoose,
    connectMongoDB,
    Session,
    Auth,
    UserSettings
};
