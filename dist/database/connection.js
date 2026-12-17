"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.connectDatabase = void 0;
const mongoose_1 = __importDefault(require("mongoose"));
const env_1 = require("../config/env");
const connectDatabase = async () => {
    if (mongoose_1.default.connection.readyState === 1) {
        return true;
    }
    if (env_1.config.nodeEnv === 'production' && !process.env.MONGODB_URI?.trim()) {
        throw new Error('MONGODB_URI must be configured in production.');
    }
    if (!/^mongodb(?:\+srv)?:\/\//.test(env_1.config.mongodbUri)) {
        if (env_1.config.nodeEnv === 'production') {
            throw new Error('A valid MongoDB URI must be configured in production.');
        }
        console.warn('MongoDB URI not configured; continuing with in-memory app data layer.');
        return false;
    }
    try {
        await mongoose_1.default.connect(env_1.config.mongodbUri, {
            dbName: env_1.config.mongodbDbName,
        });
        console.log(`MongoDB connected: ${env_1.config.mongodbDbName}`);
        console.log('MongoDB state:', mongoose_1.default.connection.readyState);
        console.log('MongoDB host:', mongoose_1.default.connection.host);
        return true;
    }
    catch (error) {
        if (env_1.config.nodeEnv === 'production') {
            console.error('MongoDB connection failed; production server cannot start.', error);
            throw error;
        }
        console.error('MongoDB connection failed. Continuing in demo-memory mode.', error);
        return false;
    }
};
exports.connectDatabase = connectDatabase;
