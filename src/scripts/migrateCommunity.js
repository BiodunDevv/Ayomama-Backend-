// Usage: node src/scripts/migrateCommunity.js   (uses MONGO_URI; idempotent; deletes nothing)
import mongoose from "mongoose";
import connectDB from "../utils/db.js";
import { migrateLegacyCommunity } from "../v1/services/communityMigration.js";

await connectDB();
console.log("[migrate:community]", await migrateLegacyCommunity());
await mongoose.disconnect();
