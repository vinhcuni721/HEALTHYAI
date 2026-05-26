import crypto from "crypto";

const encode = (value) => encodeURIComponent(String(value)).replace(/%20/g, "+");

const buildEncodedQuery = (params) =>
  Object.keys(params)
    .sort()
    .map((key) => `${encode(key)}=${encode(params[key])}`)
    .join("&");

const formatVnpDate = (date = new Date()) => {
  const pad = (value) => String(value).padStart(2, "0");
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join("");
};

const getCleanIp = (rawIp) => {
  const fallback = "127.0.0.1";
  if (!rawIp) return fallback;
  const ip = String(rawIp).split(",")[0].trim();
  if (ip === "::1") return fallback;
  if (ip.startsWith("::ffff:")) return ip.replace("::ffff:", "");
  return ip || fallback;
};

export const getClientIp = (req) =>
  getCleanIp(req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "127.0.0.1");

const buildHealthyAIQR = (amount, bookingCode) => {
  const amountStr = Math.round(amount).toLocaleString("vi-VN");
  const payload = `Thanh toán qua hệ thống Healthy AI\nMã đặt lịch: ${bookingCode}\nSố tiền: ${amountStr} VND\nVui lòng thanh toán tại quầy hoặc qua ứng dụng.`;
  return payload;
};

export const buildPaymentInfo = ({ amount, bookingCode, orderInfo, ipAddr }) => {
  const paymentAmount = Number(amount) || 0;
  const amountStr = paymentAmount.toLocaleString("vi-VN");
  const accountNo = "010253534444";
  const accountName = "LE NGOC TRUNG";
  const bankCode = "MB";
  const addInfo = bookingCode ? `HealthyAI ${bookingCode}` : "HealthyAI";
  const qrParams = new URLSearchParams({
    amount: String(Math.round(paymentAmount)),
    addInfo,
    accountName,
  });
  const qrImageUrl = `https://img.vietqr.io/image/${bankCode}-${accountNo}-compact2.png?${qrParams.toString()}`;

  return {
    provider: "vietqr",
    bookingCode,
    amount: paymentAmount,
    paymentUrl: "",
    qrImageUrl,
    bankCode,
    accountNo,
    accountName,
    note: `Chuyen khoan MB Bank ${accountNo} - ${accountName}. So tien ${amountStr} VND. Ghi ma dat lich ${bookingCode} vao noi dung.`,
  };
};
