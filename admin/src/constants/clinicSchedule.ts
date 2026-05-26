export const STANDARD_CLINIC_TIME_SLOTS = Object.freeze([
  '08:00',
  '08:30',
  '09:00',
  '09:30',
  '10:00',
  '10:30',
  '11:00',
  '13:30',
  '14:00',
  '14:30',
  '15:00',
  '15:30',
  '16:00',
  '16:30',
]);

const slotOrder = new Map(STANDARD_CLINIC_TIME_SLOTS.map((slot, index) => [slot, index]));

export const STANDARD_CLINIC_TIME_SLOTS_TEXT = STANDARD_CLINIC_TIME_SLOTS.join(', ');

export const normalizeClinicTimeSlots = (timeSlots: string[] = []) => {
  const normalized = Array.from(
    new Set(timeSlots.map((slot) => slot.trim()).filter((slot) => slotOrder.has(slot)))
  ).sort((a, b) => Number(slotOrder.get(a)) - Number(slotOrder.get(b)));

  return normalized.length ? normalized : [...STANDARD_CLINIC_TIME_SLOTS];
};
