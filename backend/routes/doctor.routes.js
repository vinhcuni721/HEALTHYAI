import { Router } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { Doctor } from "../models/Doctor.js";
import { Appointment } from "../models/Appointment.js";
import { Service } from "../models/Service.js";
import { User } from "../models/User.js";
import { authRequired } from "../middlewares/auth.js";
import { validateBody } from "../middlewares/validate.js";
import { cacheMiddleware } from "../middlewares/cache.js";
import {
  createDoctorBooking,
  getDoctors as getMemoryDoctors,
  listBookedSlots as listMemoryBookedSlots,
  listHospitals as listMemoryHospitals,
  markBookingPaid,
} from "../services/memoryClinic.js";
import { findById as findMemoryUserById } from "../services/memoryAuth.js";
import { buildPaymentInfo, getClientIp } from "../services/payment.service.js";
import { sendAppointmentConfirmationEmail } from "../services/email.service.js";
import {
  BOOKING_LEAD_TIME_MESSAGE,
  getStandardClinicTimeSlots,
  hasClinicBookingLeadTime,
  normalizeClinicTimeSlots,
} from "../data/clinicSchedule.js";

const router = Router();
const useMemoryAuth = process.env.IN_MEMORY_AUTH === "1";
const activeBookingStatuses = ["pending", "confirmed", "completed"];

const bookSchema = z.object({
  slotLabel: z.string().min(1).max(20),
  appointmentAt: z.string().datetime(),
  notes: z.string().max(500).optional().default(""),
});

const toSearchRegex = (value) => new RegExp(value.trim(), "i");
const normalizeNameKey = (value = "") =>
  String(value)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase();
const usesStandardSchedule = (doctor) => normalizeNameKey(doctor?.fullName).includes("le duc vinh");
const getDoctorTimeSlots = (doctor) =>
  usesStandardSchedule(doctor) ? getStandardClinicTimeSlots() : normalizeClinicTimeSlots(doctor.timeSlots);
const normalizeDoctorForBooking = (doctor) => ({
  ...doctor,
  timeSlots: getDoctorTimeSlots(doctor),
});
const parseSlotTime = (slotLabel) => {
  const match = String(slotLabel || "").trim().match(/^(\d{1,2}):(\d{2})/);
  if (!match) return null;
  return { hour: Number(match[1]), minute: Number(match[2]) };
};
const getDayRange = (value) => {
  const date = new Date(value);
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);
  const end = new Date(date);
  end.setHours(23, 59, 59, 999);
  return { start, end };
};

router.get("/hospitals", cacheMiddleware(600), async (req, res, next) => { // Cache for 10 minutes
  try {
    if (useMemoryAuth) {
      return res.json({ hospitals: listMemoryHospitals() });
    }

    const hospitals = await Doctor.distinct("hospital");
    return res.json({
      hospitals: hospitals.sort((a, b) => a.localeCompare(b, "vi", { sensitivity: "base" })),
    });
  } catch (error) {
    return next(error);
  }
});

router.get("/", cacheMiddleware(300), async (req, res, next) => { // Cache for 5 minutes
  try {
    if (useMemoryAuth) {
      return res.json({
        doctors: getMemoryDoctors(req.query || {}).map(normalizeDoctorForBooking),
      });
    }

    const { q = "", specialty = "", hospital = "", minRating = "" } = req.query;
    const filter = {};

    if (q) {
      filter.$or = [
        { fullName: toSearchRegex(q) },
        { specialty: toSearchRegex(q) },
        { hospital: toSearchRegex(q) },
      ];
    }
    if (specialty) filter.specialty = toSearchRegex(specialty);
    if (hospital) filter.hospital = toSearchRegex(hospital);
    if (minRating) filter.rating = { $gte: Number(minRating) || 0 };

    const doctors = await Doctor.find(filter).sort({ rating: -1, fullName: 1 }).lean();
    return res.json({ doctors: doctors.map(normalizeDoctorForBooking) });
  } catch (error) {
    return next(error);
  }
});

router.get("/:doctorId/booked-slots", async (req, res, next) => {
  try {
    const { doctorId } = req.params;
    const dateValue = req.query.date || new Date().toISOString();
    const date = new Date(String(dateValue));

    if (Number.isNaN(date.getTime())) {
      return res.status(400).json({ message: "date is invalid" });
    }

    if (useMemoryAuth) {
      return res.json({
        bookedSlots: [...new Set(listMemoryBookedSlots({ doctorId, date }))],
      });
    }

    if (!mongoose.Types.ObjectId.isValid(doctorId)) {
      return res.status(400).json({ message: "Invalid doctorId" });
    }

    const { start, end } = getDayRange(date);
    const appointments = await Appointment.find({
      doctor: doctorId,
      appointmentAt: { $gte: start, $lte: end },
      status: { $in: activeBookingStatuses },
    }).select("slotLabel appointmentAt");

    return res.json({
      bookedSlots: [...new Set(appointments.map((item) => item.slotLabel).filter(Boolean))],
    });
  } catch (error) {
    return next(error);
  }
});

router.post(
  "/:doctorId/book",
  authRequired,
  validateBody(bookSchema),
  async (req, res, next) => {
    try {
      const { doctorId } = req.params;
      const { slotLabel, appointmentAt, notes } = req.body;

      if (useMemoryAuth) {
        const result = createDoctorBooking({
          userId: req.user.userId,
          doctorId,
          slotLabel,
          appointmentAt,
          notes,
        });

        if (result.error) {
          return res.status(result.status || 400).json({ message: result.error });
        }

        const payment = buildPaymentInfo({
          amount: result.appointment.amount,
          bookingCode: result.appointment.bookingCode,
          orderInfo: `Thanh toán lịch khám ${result.appointment.doctorName}`,
          ipAddr: getClientIp(req),
        });

        // Send confirmation email
        const user = findMemoryUserById(req.user.userId);
        if (user && user.email) {
          sendAppointmentConfirmationEmail(
            user.email,
            user.fullName,
            result.appointment.doctorName,
            result.appointment.appointmentAt,
            result.appointment.hospital,
            result.appointment.bookingCode
          ).catch((err) => console.error("Failed to send confirmation email:", err));
        }

        return res.status(201).json({
          appointment: result.appointment,
          payment,
        });
      }

      if (!mongoose.Types.ObjectId.isValid(doctorId)) {
        return res.status(400).json({ message: "Invalid doctorId" });
      }

      const doctor = await Doctor.findById(doctorId);
      if (!doctor) return res.status(404).json({ message: "Doctor not found" });

      const slotAllowed = getDoctorTimeSlots(doctor).includes(slotLabel);
      if (!slotAllowed) {
        return res.status(400).json({ message: "Selected timeslot is not available" });
      }

      const date = new Date(appointmentAt);
      if (Number.isNaN(date.getTime())) {
        return res.status(400).json({ message: "appointmentAt is invalid" });
      }

      const slotTime = parseSlotTime(slotLabel);
      if (!slotTime) {
        return res.status(400).json({ message: "slotLabel is invalid" });
      }

      if (date.getHours() !== slotTime.hour || date.getMinutes() !== slotTime.minute) {
        return res.status(400).json({ message: "appointmentAt must match selected timeslot" });
      }

      if (!hasClinicBookingLeadTime(date)) {
        return res.status(400).json({
          message: BOOKING_LEAD_TIME_MESSAGE,
        });
      }

      const existingAppointment = await Appointment.findOne({
        doctor: doctor._id,
        appointmentAt: date,
        slotLabel,
        status: { $in: activeBookingStatuses },
      }).select("_id");

      if (existingAppointment) {
        return res.status(409).json({
          message: "Khung giờ này vừa có bệnh nhân khác đặt. Vui lòng chọn khung giờ khác.",
        });
      }

      const service =
        (await Service.findOne({ title: "General Consultation" })) ||
        (await Service.findOne());

      if (!service) {
        return res.status(400).json({ message: "No service available for booking" });
      }

      const bookingCode = `HC-${Date.now().toString().slice(-6)}`;

      const appointment = await Appointment.create({
        user: req.user.userId,
        service: service._id,
        doctor: doctor._id,
        doctorName: doctor.fullName,
        hospital: doctor.hospital,
        slotLabel,
        appointmentAt: date,
        notes,
        amount: service.price,
        bookingCode,
        paymentStatus: "pending",
        status: "pending",
      });

      const populated = await appointment.populate(["doctor", "service"]);
      
      // Get user email for confirmation
      const user = await User.findById(req.user.userId).select("email fullName");
      if (user && user.email) {
        sendAppointmentConfirmationEmail(
          user.email,
          user.fullName,
          doctor.fullName,
          appointment.appointmentAt,
          doctor.hospital,
          bookingCode
        ).catch((err) => console.error("Failed to send confirmation email:", err));
      }

      const payment = buildPaymentInfo({
        amount: appointment.amount,
        bookingCode,
        orderInfo: `Thanh toán lịch khám ${doctor.fullName}`,
        ipAddr: getClientIp(req),
      });

      return res.status(201).json({
        appointment: populated,
        payment,
      });
    } catch (error) {
      if (error?.code === 11000) {
        return res.status(409).json({
          message: "Khung giờ này vừa có bệnh nhân khác đặt. Vui lòng chọn khung giờ khác.",
        });
      }
      return next(error);
    }
  }
);

router.patch("/bookings/:id/pay", authRequired, async (req, res, next) => {
  try {
    const paymentMethod = String(req.body?.paymentMethod || "").trim();

    if (useMemoryAuth) {
      const result = markBookingPaid({
        userId: req.user.userId,
        bookingId: req.params.id,
        paymentMethod,
      });

      if (result.error) {
        return res.status(result.status || 400).json({ message: result.error });
      }

      return res.json(result);
    }

    const appointment = await Appointment.findOne({
      _id: req.params.id,
      user: req.user.userId,
    });

    if (!appointment) {
      return res.status(404).json({ message: "Appointment not found" });
    }

    appointment.paymentStatus = "paid";
    appointment.paymentMethod = paymentMethod || appointment.paymentMethod || "vnpay_qr";
    appointment.status = "confirmed";
    await appointment.save();

    const populated = await appointment.populate(["doctor", "service"]);
    return res.json({ appointment: populated });
  } catch (error) {
    return next(error);
  }
});

export default router;
