export const DEFAULT_DOCTOR_PASSWORD = "Doctor@123";

const titleTokens = new Set(["bs", "cki", "ckii", "ths", "ts", "dr", "bac", "si"]);

export const normalizeDoctorNameKey = (value = "") =>
  String(value)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase();

export const isExcludedDoctorAccountName = (fullName = "") =>
  normalizeDoctorNameKey(fullName).includes("le duc vinh");

export const buildDoctorAccount = (doctor, fallbackIndex = 0) => {
  const normalized = normalizeDoctorNameKey(doctor?.fullName || "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

  const nameParts = normalized
    .split(/\s+/)
    .filter((part) => part && !titleTokens.has(part));

  const usernameBase = nameParts.length ? nameParts.join(".") : `doctor${fallbackIndex + 1}`;
  const username = usernameBase.slice(0, 40);

  return {
    username,
    email: `${username}@healthyai.vn`,
    phone: doctor?.account?.phone || "",
    tempPassword: DEFAULT_DOCTOR_PASSWORD,
    isActive: true,
    updatedAt: new Date(),
  };
};

export const mergeMissingDoctorAccount = (doctor, fallbackIndex = 0) => {
  if (isExcludedDoctorAccountName(doctor?.fullName)) {
    return doctor?.account || {};
  }

  const generated = buildDoctorAccount(doctor, fallbackIndex);
  const current = doctor?.account || {};

  return {
    username: current.username || generated.username,
    email: current.email || generated.email,
    phone: current.phone || generated.phone,
    tempPassword: current.tempPassword || generated.tempPassword,
    isActive: current.isActive ?? generated.isActive,
    updatedAt:
      current.username && current.email && current.tempPassword
        ? current.updatedAt || null
        : new Date(),
  };
};
