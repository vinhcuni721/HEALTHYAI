import mongoose from "mongoose";

const serviceSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true },
    description: { type: String, required: true, trim: true },
    durationMinutes: { type: Number, required: true, min: 15 },
    price: { type: Number, required: true, min: 0 },
    icon: { type: String, default: "HeartPulse" },
    category: { type: String, default: "Tư vấn", trim: true },
    sampleType: { type: String, default: "", trim: true },
    turnaround: { type: String, default: "", trim: true },
    preparation: { type: String, default: "", trim: true },
    availableAtHome: { type: Boolean, default: false },
    requiresFasting: { type: Boolean, default: false },
    tags: [{ type: String, trim: true }],
  },
  { timestamps: true }
);

export const Service = mongoose.model("Service", serviceSchema);
