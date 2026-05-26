export const STANDARD_CLINIC_TIME_SLOTS = Object.freeze([
  "08:00",
  "08:30",
  "09:00",
  "09:30",
  "10:00",
  "10:30",
  "11:00",
  "13:30",
  "14:00",
  "14:30",
  "15:00",
  "15:30",
  "16:00",
  "16:30",
]);

export const BOOKING_LEAD_MINUTES = 60;
export const BOOKING_LEAD_TIME_MESSAGE =
  "Khung giờ này đã quá sát giờ thật. Vui lòng chọn giờ khám cách hiện tại ít nhất 60 phút.";

const slotOrder = new Map(STANDARD_CLINIC_TIME_SLOTS.map((slot, index) => [slot, index]));

export const getStandardClinicTimeSlots = () => [...STANDARD_CLINIC_TIME_SLOTS];

export const normalizeClinicTimeSlots = (timeSlots = []) => {
  const normalized = [...new Set(
    (Array.isArray(timeSlots) ? timeSlots : [])
      .map((slot) => String(slot || "").trim())
      .filter((slot) => slotOrder.has(slot))
  )].sort((a, b) => slotOrder.get(a) - slotOrder.get(b));

  return normalized.length ? normalized : getStandardClinicTimeSlots();
};

export const hasClinicBookingLeadTime = (appointmentAt, now = new Date()) => {
  const appointmentTime = new Date(appointmentAt).getTime();
  const currentTime = new Date(now).getTime();

  if (Number.isNaN(appointmentTime) || Number.isNaN(currentTime)) {
    return false;
  }

  return appointmentTime > currentTime + BOOKING_LEAD_MINUTES * 60 * 1000;
};
