/**
 * Doctor Portal Routes
 * Supports both IN_MEMORY_AUTH=1 and MongoDB mode
 *
 * POST   /api/doctor-portal/login               — authenticate with Doctor.account credentials
 * GET    /api/doctor-portal/me                  — current doctor profile
 * GET    /api/doctor-portal/appointments         — appointments assigned to this doctor
 * PATCH  /api/doctor-portal/appointments/:id/status — confirm / complete / cancel
 */
import { Router } from "express";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { Doctor } from "../models/Doctor.js";
import { Appointment } from "../models/Appointment.js";
import { MedicalRecord } from "../models/MedicalRecord.js";
import { Notification } from "../models/Notification.js";
import { signToken } from "../utils/jwt.js";
import { authRequired } from "../middlewares/auth.js";
import {
  appointments as memoryAppointments,
  findDoctorByCredential,
  findDoctorById as findMemoryDoctorById,
  listDoctorAppointments,
  doctorUpdateAppointmentStatus,
} from "../services/memoryClinic.js";
import { addRecordFiles, listRecords, upsertRecordForAppointment } from "../services/memoryRecords.js";
import { sendNotificationToUser } from "../services/socket.service.js";
import {
  getDrugsByDisease,
  getMedicationBySymptoms,
  getMedicationSuggestions,
} from "../services/ai.service.js";

const router = Router();
const useMemoryAuth = process.env.IN_MEMORY_AUTH === "1";

const toDayRange = (value) => {
  const start = new Date(value);
  start.setHours(0, 0, 0, 0);
  const end = new Date(value);
  end.setHours(23, 59, 59, 999);
  return { start, end };
};

const buildDelayMessage = ({ doctorName, delayMinutes, reason }) => {
  const suffix = reason ? ` Ly do: ${reason}` : "";
  return `Lich kham voi ${doctorName || "bac si"} du kien tre khoang ${delayMinutes} phut.${suffix}`;
};

const normalizeMedicationItem = (item = {}, source, disease = "") => {
  const medicine = item.medicine || item.name || "";
  const dosage = item.dosage || item.dose || "";
  const usage = [item.usage || item.frequency || "", item.note || ""].filter(Boolean).join(". ");

  if (!medicine) return null;

  return {
    medicine,
    dosage: dosage || "Theo danh gia cua bac si",
    usage: usage || "Theo chi dinh cua bac si",
    source,
    disease,
  };
};

const appendUniqueSuggestion = (items, next) => {
  if (!next) return;
  const key = `${next.medicine}|${next.dosage}|${next.usage}`.toLowerCase();
  if (!items.some((item) => `${item.medicine}|${item.dosage}|${item.usage}`.toLowerCase() === key)) {
    items.push(next);
  }
};

const buildMedicationSuggestions = ({ diagnosis = "", symptoms = "" }) => {
  const suggestions = [];

  if (diagnosis.trim()) {
    const diseaseResult = getDrugsByDisease(diagnosis.trim());
    (diseaseResult?.medicines || []).forEach((medicine) => {
      appendUniqueSuggestion(
        suggestions,
        normalizeMedicationItem(medicine, "disease", diagnosis.trim())
      );
    });
  }

  const symptomText = [symptoms, diagnosis].filter(Boolean).join(" ");
  if (symptomText.trim()) {
    getMedicationBySymptoms(symptomText).forEach((result) => {
      (result.medicines || []).forEach((medicine) => {
        appendUniqueSuggestion(
          suggestions,
          normalizeMedicationItem(medicine, "symptom", result.disease || "")
        );
      });
    });

    const fallback = getMedicationSuggestions(symptoms, diagnosis);
    (fallback?.suggestions || []).forEach((medicine) => {
      appendUniqueSuggestion(
        suggestions,
        normalizeMedicationItem(medicine, "profile", fallback.matchedProfile || "")
      );
    });

    return {
      suggestions,
      matchedProfile: fallback?.matchedProfile || "",
      message: suggestions.length
        ? "Da tim thay goi y thuoc phu hop voi chan doan/trieu chung."
        : "Chua co goi y thuoc phu hop trong du lieu hien tai.",
    };
  }

  return {
    suggestions,
    matchedProfile: "",
    message: "Can cung cap chan doan hoac trieu chung de goi y thuoc.",
  };
};

const prescriptionSchema = z.object({
  medicine: z.string().min(1).max(120),
  dosage: z.string().min(1).max(120),
  usage: z.string().min(1).max(120),
});

const appointmentRecordSchema = z.object({
  diagnosis: z.string().min(2).max(240),
  summary: z.string().max(600).optional().default(""),
  symptoms: z.array(z.string().min(1).max(160)).optional().default([]),
  recommendations: z.array(z.string().min(1).max(160)).optional().default([]),
  prescriptions: z.array(prescriptionSchema).optional().default([]),
});

const recordFileSchema = z.object({
  name: z.string().min(1).max(120),
  size: z.string().min(1).max(30),
  contentType: z.string().max(120).optional().default(""),
  dataUrl: z.string().max(8_000_000).optional().default(""),
  uploadedAtLabel: z.string().max(20).optional().default(""),
});

const uploadRecordFilesSchema = z.object({
  files: z.array(recordFileSchema).min(1).max(5),
});

/* ---------- helper ---------- */
const requireDoctor = (req, res, next) => {
  if (!req.user || req.user.role !== "doctor") {
    return res.status(403).json({ message: "Forbidden: doctor access only" });
  }
  return next();
};

/* ================================================================
   POST /login
   ================================================================ */
router.post("/login", async (req, res, next) => {
  try {
    const { identifier, password } = req.body || {};
    if (!identifier || !password) {
      return res.status(400).json({ message: "identifier và password là bắt buộc." });
    }

    let doctor;

    if (useMemoryAuth) {
      doctor = findDoctorByCredential(identifier);
    } else {
      const id = identifier.trim().toLowerCase();
      const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      doctor = await Doctor.findOne({
        $or: [
          { "account.email": id },
          { "account.username": { $regex: new RegExp(`^${escaped}$`, "i") } },
          { "account.phone": id },
        ],
      });
    }

    if (!doctor) {
      return res.status(401).json({ message: "Thông tin đăng nhập không đúng." });
    }

    if (doctor.account?.isActive === false) {
      return res.status(403).json({ message: "Tài khoản của bạn đã bị khóa. Vui lòng liên hệ admin." });
    }

    // Verify password. Legacy plaintext values are accepted once and upgraded on login.
    const stored = doctor.account?.tempPassword || "";
    let valid = false;

    if (!stored) {
      return res.status(401).json({ message: "Tài khoản chưa được cấp mật khẩu. Liên hệ admin." });
    }

    valid = stored.startsWith("$2") ? await bcrypt.compare(password, stored) : password === stored;

    if (!valid) {
      return res.status(401).json({ message: "Thông tin đăng nhập không đúng." });
    }

    if (!stored.startsWith("$2") && !useMemoryAuth) {
      doctor.account.tempPassword = password;
      await doctor.save();
    }

    const doctorId = doctor._id?.toString() || doctor._id;
    const token = signToken({ userId: doctorId, role: "doctor", doctorId });

    return res.json({
      token,
      doctor: {
        _id: doctor._id,
        fullName: doctor.fullName,
        title: doctor.title,
        specialty: doctor.specialty,
        hospital: doctor.hospital,
        avatarUrl: doctor.avatarUrl,
        avatarColor: doctor.avatarColor,
      },
    });
  } catch (err) {
    return next(err);
  }
});

/* ================================================================
   Protected routes
   ================================================================ */
router.use(authRequired, requireDoctor);

/* GET /me */
router.get("/me", async (req, res, next) => {
  try {
    let doctor;
    if (useMemoryAuth) {
      doctor = findMemoryDoctorById(req.user.doctorId);
    } else {
      doctor = await Doctor.findById(req.user.doctorId).select("-account.tempPassword");
    }
    if (!doctor) return res.status(404).json({ message: "Doctor not found" });
    return res.json({ doctor });
  } catch (err) {
    return next(err);
  }
});

/* GET /appointments */
router.get("/appointments", async (req, res, next) => {
  try {
    const { status } = req.query;
    const doctorId = req.user.doctorId;

    if (useMemoryAuth) {
      const appts = listDoctorAppointments({ doctorId, status: status || "" });
      return res.json({ appointments: appts, total: appts.length });
    }

    const query = { doctor: doctorId };
    if (status) query.status = status;

    const appointments = await Appointment.find(query)
      .populate("user", "fullName phone email")
      .populate("service", "name")
      .sort({ appointmentAt: -1 });

    return res.json({ appointments, total: appointments.length });
  } catch (err) {
    return next(err);
  }
});

/* GET /records */
router.get("/records", async (req, res, next) => {
  try {
    const doctorId = req.user.doctorId;

    if (useMemoryAuth) {
      const appointments = listDoctorAppointments({ doctorId, status: "" });
      const appointmentById = new Map(appointments.map((item) => [String(item._id), item]));
      const records = appointments
        .flatMap((appointment) =>
          listRecords(appointment.user).filter(
            (record) => String(record.appointment || "") === String(appointment._id)
          )
        )
        .map((record) => {
          const appointment = appointmentById.get(String(record.appointment));
          return {
            ...record,
            patient: appointment?.user || null,
            appointment: appointment
              ? {
                  _id: appointment._id,
                  appointmentAt: appointment.appointmentAt,
                  bookingCode: appointment.bookingCode,
                  status: appointment.status,
                }
              : record.appointment,
          };
        })
        .sort((a, b) => new Date(b.visitDate) - new Date(a.visitDate));

      return res.json({ records });
    }

    const appointments = await Appointment.find({ doctor: doctorId })
      .select("_id user appointmentAt bookingCode status")
      .populate("user", "fullName phone email")
      .lean();
    const appointmentById = new Map(appointments.map((item) => [String(item._id), item]));

    const records = await MedicalRecord.find({
      appointment: { $in: appointments.map((item) => item._id) },
    }).sort({ visitDate: -1 });

    return res.json({
      records: records.map((recordDoc) => {
        const record = recordDoc.toObject();
        const appointment = appointmentById.get(String(record.appointment));
        return {
          ...record,
          patient: appointment?.user || null,
          appointment: appointment
            ? {
                _id: appointment._id,
                appointmentAt: appointment.appointmentAt,
                bookingCode: appointment.bookingCode,
                status: appointment.status,
              }
            : record.appointment,
        };
      }),
    });
  } catch (err) {
    return next(err);
  }
});

/* GET /medication-suggestions */
router.get("/medication-suggestions", async (req, res, next) => {
  try {
    const diagnosis = String(req.query.diagnosis || "").trim();
    const symptoms = String(req.query.symptoms || "").trim();

    if (!diagnosis && !symptoms) {
      return res.status(400).json({
        message: "Can cung cap chan doan hoac trieu chung de goi y thuoc.",
      });
    }

    return res.json(buildMedicationSuggestions({ diagnosis, symptoms }));
  } catch (err) {
    return next(err);
  }
});

/* POST /records/:id/files */
router.post("/records/:id/files", async (req, res, next) => {
  try {
    const parsed = uploadRecordFilesSchema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({ message: "Du lieu tep dinh kem khong hop le." });
    }

    const doctorId = req.user.doctorId;
    const files = parsed.data.files.map((file) => ({
      ...file,
      uploadedAt: new Date(),
      uploadedAtLabel: file.uploadedAtLabel || new Date().toLocaleDateString("vi-VN"),
    }));

    if (useMemoryAuth) {
      const appointments = listDoctorAppointments({ doctorId, status: "" });
      for (const appointment of appointments) {
        const record = addRecordFiles(appointment.user, req.params.id, files);
        if (record && String(record.appointment || "") === String(appointment._id)) {
          return res.json({
            record: {
              ...record,
              patient: appointment.user || null,
              appointment: {
                _id: appointment._id,
                appointmentAt: appointment.appointmentAt,
                bookingCode: appointment.bookingCode,
                status: appointment.status,
              },
            },
          });
        }
      }
      return res.status(404).json({ message: "Không tìm thấy hồ sơ thuộc bác sĩ hiện tại." });
    }

    const record = await MedicalRecord.findById(req.params.id);
    if (!record) return res.status(404).json({ message: "Không tìm thấy hồ sơ." });

    const appointment = await Appointment.findOne({ _id: record.appointment, doctor: doctorId })
      .select("_id user appointmentAt bookingCode status")
      .populate("user", "fullName phone email");
    if (!appointment) {
      return res.status(403).json({ message: "Không có quyền cập nhật hồ sơ này." });
    }

    record.files.push(...files);
    await record.save();

    return res.json({
      record: {
        ...record.toObject(),
        patient: appointment.user || null,
        appointment: {
          _id: appointment._id,
          appointmentAt: appointment.appointmentAt,
          bookingCode: appointment.bookingCode,
          status: appointment.status,
        },
      },
    });
  } catch (err) {
    return next(err);
  }
});

/* PATCH /appointments/:id/status */
router.patch("/appointments/:id/status", async (req, res, next) => {
  try {
    const { status } = req.body || {};
    if (!["confirmed", "completed", "cancelled"].includes(status)) {
      return res.status(400).json({ message: "status phải là confirmed, completed, hoặc cancelled." });
    }

    const doctorId = req.user.doctorId;

    if (useMemoryAuth) {
      const result = doctorUpdateAppointmentStatus({
        appointmentId: req.params.id,
        doctorId,
        status,
      });
      if (result.error) {
        return res.status(result.status || 400).json({ message: result.error });
      }
      return res.json({ appointment: result.appointment });
    }

    const appointment = await Appointment.findOne({ _id: req.params.id, doctor: doctorId });
    if (!appointment) {
      return res.status(404).json({ message: "Appointment not found" });
    }
    if (appointment.status === "completed" || appointment.status === "cancelled") {
      return res.status(400).json({ message: "Không thể cập nhật lịch hẹn đã hoàn thành hoặc đã hủy." });
    }

    appointment.status = status;
    await appointment.save();
    const populated = await appointment.populate("user", "fullName phone email");
    return res.json({ appointment: populated });
  } catch (err) {
    return next(err);
  }
});

/* POST /appointments/:id/record */
router.post("/appointments/:id/record", async (req, res, next) => {
  try {
    const parsed = appointmentRecordSchema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({ message: "Du lieu ho so benh an khong hop le." });
    }

    const doctorId = req.user.doctorId;
    const payload = parsed.data;

    if (useMemoryAuth) {
      const appointment = memoryAppointments.find((item) => {
        const itemDoctorId = typeof item.doctor === "string" ? item.doctor : item.doctor?._id || "";
        return item._id === req.params.id && itemDoctorId === doctorId;
      });

      if (!appointment) return res.status(404).json({ message: "Appointment not found" });
      if (appointment.status !== "completed") {
        return res.status(400).json({ message: "Chi tao ho so sau khi lich kham da hoan thanh." });
      }

      const record = upsertRecordForAppointment(appointment.user, appointment._id, {
        visitDate: appointment.appointmentAt,
        hospital: appointment.hospital || "",
        doctorName: appointment.doctorName || "",
        specialty: appointment.doctor?.specialty || "",
        diagnosis: payload.diagnosis,
        summary: payload.summary || payload.diagnosis,
        symptoms: payload.symptoms,
        recommendations: payload.recommendations,
        prescriptions: payload.prescriptions,
        files: [],
      });

      sendNotificationToUser(appointment.user, {
        type: "record",
        title: "Ho so benh an da duoc cap nhat",
        message: `Bac si ${appointment.doctorName || ""} da cap nhat ho so benh an cho lich kham ${appointment.bookingCode || ""}.`,
        referenceId: record._id,
        referenceType: "MedicalRecord",
      });

      return res.status(201).json({ record });
    }

    const appointment = await Appointment.findOne({ _id: req.params.id, doctor: doctorId })
      .populate("doctor", "fullName specialty hospital")
      .populate("service", "title name");
    if (!appointment) return res.status(404).json({ message: "Appointment not found" });
    if (appointment.status !== "completed") {
      return res.status(400).json({ message: "Chi tao ho so sau khi lich kham da hoan thanh." });
    }

    const baseRecord = {
      user: appointment.user,
      appointment: appointment._id,
      visitDate: appointment.appointmentAt,
      hospital: appointment.hospital || appointment.doctor?.hospital || "",
      doctorName: appointment.doctorName || appointment.doctor?.fullName || "",
      specialty: appointment.doctor?.specialty || "",
      diagnosis: payload.diagnosis,
      summary: payload.summary || payload.diagnosis,
      symptoms: payload.symptoms,
      recommendations: payload.recommendations,
      prescriptions: payload.prescriptions,
    };

    let record = await MedicalRecord.findOne({ appointment: appointment._id, user: appointment.user });
    if (record) {
      Object.assign(record, baseRecord);
      await record.save();
    } else {
      record = await MedicalRecord.create({
        ...baseRecord,
        files: [],
      });
    }

    await Notification.send(appointment.user, {
      type: "record",
      title: "Ho so benh an da duoc cap nhat",
      message: `Bac si ${baseRecord.doctorName} da cap nhat ho so benh an cho lich kham ${appointment.bookingCode || ""}.`,
      referenceId: record._id,
      referenceType: "MedicalRecord",
    });

    return res.status(201).json({ record });
  } catch (err) {
    return next(err);
  }
});

/* PATCH /appointments/:id/delay */
router.patch("/appointments/:id/delay", async (req, res, next) => {
  try {
    const delayMinutes = Math.max(0, Math.min(Number(req.body?.delayMinutes) || 0, 240));
    const reason = String(req.body?.reason || "").trim().slice(0, 300);

    if (!delayMinutes) {
      return res.status(400).json({ message: "delayMinutes phai lon hon 0." });
    }

    const doctorId = req.user.doctorId;

    if (useMemoryAuth) {
      const current = memoryAppointments.find((item) => {
        const itemDoctorId = typeof item.doctor === "string" ? item.doctor : item.doctor?._id || "";
        return item._id === req.params.id && itemDoctorId === doctorId;
      });

      if (!current) {
        return res.status(404).json({ message: "Appointment not found" });
      }
      if (!["pending", "confirmed"].includes(current.status)) {
        return res.status(400).json({ message: "Chi co the bao tre lich dang cho hoac da xac nhan." });
      }

      const currentTime = new Date(current.appointmentAt);
      const { start, end } = toDayRange(currentTime);
      const affected = memoryAppointments
        .filter((item) => {
          const itemDoctorId = typeof item.doctor === "string" ? item.doctor : item.doctor?._id || "";
          const itemTime = new Date(item.appointmentAt);
          return (
            itemDoctorId === doctorId &&
            item._id !== current._id &&
            itemTime > currentTime &&
            itemTime >= start &&
            itemTime <= end &&
            ["pending", "confirmed"].includes(item.status)
          );
        })
        .sort((a, b) => new Date(a.appointmentAt) - new Date(b.appointmentAt));

      current.delayMinutes = delayMinutes;
      current.delayReason = reason;
      current.delayNotifiedAt = new Date().toISOString();

      const message = buildDelayMessage({
        doctorName: current.doctorName,
        delayMinutes,
        reason,
      });

      affected.forEach((item) => {
        item.delayMinutes = delayMinutes;
        item.delayReason = reason;
        item.delayNotifiedAt = new Date().toISOString();
        sendNotificationToUser(item.user, {
          type: "appointment",
          title: "Cap nhat lich kham",
          message,
          referenceId: item._id,
          referenceType: "Appointment",
          data: {
            kind: "appointment_delay",
            appointmentId: item._id,
            delayMinutes,
            reason,
          },
        });
      });

      return res.json({
        appointment: { ...current },
        affectedCount: affected.length,
        affectedAppointments: affected.map((item) => ({ ...item })),
      });
    }

    const current = await Appointment.findOne({ _id: req.params.id, doctor: doctorId });
    if (!current) {
      return res.status(404).json({ message: "Appointment not found" });
    }
    if (!["pending", "confirmed"].includes(current.status)) {
      return res.status(400).json({ message: "Chi co the bao tre lich dang cho hoac da xac nhan." });
    }

    const currentTime = new Date(current.appointmentAt);
    const { start, end } = toDayRange(currentTime);
    const affected = await Appointment.find({
      doctor: doctorId,
      _id: { $ne: current._id },
      appointmentAt: { $gt: currentTime, $gte: start, $lte: end },
      status: { $in: ["pending", "confirmed"] },
    }).sort({ appointmentAt: 1 });

    current.delayMinutes = delayMinutes;
    current.delayReason = reason;
    current.delayNotifiedAt = new Date();
    await current.save();

    const message = buildDelayMessage({
      doctorName: current.doctorName,
      delayMinutes,
      reason,
    });

    await Promise.all(
      affected.map(async (item) => {
        item.delayMinutes = delayMinutes;
        item.delayReason = reason;
        item.delayNotifiedAt = new Date();
        await item.save();

        return Notification.send(item.user, {
          type: "appointment",
          title: "Cap nhat lich kham",
          message,
          referenceId: item._id,
          referenceType: "Appointment",
          data: {
            kind: "appointment_delay",
            appointmentId: item._id,
            delayMinutes,
            reason,
          },
        });
      })
    );

    const populated = await current.populate("user", "fullName phone email");
    return res.json({
      appointment: populated,
      affectedCount: affected.length,
      affectedAppointments: affected,
    });
  } catch (err) {
    return next(err);
  }
});

export default router;
