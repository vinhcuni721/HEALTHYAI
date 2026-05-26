import mongoose from "mongoose";

const appointmentSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    service: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Service",
      required: true,
    },
    doctor: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Doctor",
      default: null,
    },
    doctorName: {
      type: String,
      default: "",
      trim: true,
    },
    hospital: {
      type: String,
      default: "",
      trim: true,
    },
    slotLabel: {
      type: String,
      default: "",
      trim: true,
    },
    appointmentAt: {
      type: Date,
      required: true,
    },
    notes: {
      type: String,
      default: "",
      trim: true,
      maxlength: 500,
    },
    status: {
      type: String,
      enum: ["pending", "confirmed", "completed", "cancelled"],
      default: "pending",
    },
    delayMinutes: {
      type: Number,
      default: 0,
      min: 0,
    },
    delayReason: {
      type: String,
      default: "",
      trim: true,
      maxlength: 300,
    },
    delayNotifiedAt: {
      type: Date,
      default: null,
    },
    paymentStatus: {
      type: String,
      enum: ["pending", "paid", "refunded"],
      default: "pending",
    },
    paymentMethod: {
      type: String,
      enum: ["vnpay_qr", "bank_transfer", "atm_card", "cash", ""],
      default: "",
    },
    amount: {
      type: Number,
      default: 0,
      min: 0,
    },
    bookingCode: {
      type: String,
      default: "",
      trim: true,
    },
  },
  { timestamps: true }
);

appointmentSchema.index(
  { doctor: 1, appointmentAt: 1, slotLabel: 1 },
  {
    unique: true,
    partialFilterExpression: {
      doctor: { $type: "objectId" },
      status: { $in: ["pending", "confirmed", "completed"] },
    },
  }
);

export const Appointment = mongoose.model("Appointment", appointmentSchema);
