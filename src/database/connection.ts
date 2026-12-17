import mongoose from 'mongoose';
import { config } from '../config/env';

export const connectDatabase = async () => {
  if (mongoose.connection.readyState === 1) {
    return true;
  }

  if (config.nodeEnv === 'production' && !process.env.MONGODB_URI?.trim()) {
    throw new Error('MONGODB_URI must be configured in production.');
  }

  if (!/^mongodb(?:\+srv)?:\/\//.test(config.mongodbUri)) {
    if (config.nodeEnv === 'production') {
      throw new Error('A valid MongoDB URI must be configured in production.');
    }
    console.warn('MongoDB URI not configured; continuing with in-memory app data layer.');
    return false;
  }

  try {
    await mongoose.connect(config.mongodbUri, {
      dbName: config.mongodbDbName,
    });
    console.log(`MongoDB connected: ${config.mongodbDbName}`);
    console.log('MongoDB state:', mongoose.connection.readyState);
    console.log('MongoDB host:', mongoose.connection.host);
    return true;
  } catch (error) {
    if (config.nodeEnv === 'production') {
      console.error('MongoDB connection failed; production server cannot start.', error);
      throw error;
    }
    console.error('MongoDB connection failed. Continuing in demo-memory mode.', error);
    return false;
  }
};
