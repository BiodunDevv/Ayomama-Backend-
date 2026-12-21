import mongoose from "mongoose";

export const NOTIFICATION_CATEGORIES = [
  "emergency",
  "care_team",
  "partner_update",
  "visit",
  "medication",
  "community",
  "account_security",
  "education",
];

const channelsSchema = new mongoose.Schema(
  { push: Boolean, email: Boolean, sms: Boolean },
  { _id: false },
);

const notificationPreferenceSchema = new mongoose.Schema(
  {
    account: { type: mongoose.Schema.Types.ObjectId, ref: "Account", required: true, unique: true },
    // Only categories the user changed are stored; the rest use defaults in resolveChannels.
    categories: { type: Map, of: channelsSchema, default: {} },
    timeZone: { type: String, default: "Africa/Lagos" },
    quietHours: {
      enabled: { type: Boolean, default: false },
      start: { type: String, default: "22:00" },
      end: { type: String, default: "07:00" },
    },
  },
  { timestamps: true, versionKey: false },
);

export default mongoose.models.NotificationPreference ||
  mongoose.model("NotificationPreference", notificationPreferenceSchema);
