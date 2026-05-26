import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import axios from "axios";
import { io } from "socket.io-client";
import jsPDF from "jspdf";
import html2canvas from "html2canvas";
import { Document, Packer, Paragraph, Table, TableRow, TableCell, TextRun, AlignmentType, BorderStyle, WidthType, HeadingLevel } from "docx";

const TOKEN_KEY = "doctor_token";
const API_URL = import.meta.env.VITE_API_URL || "http://localhost:5001/api";
const SOCKET_URL = API_URL.replace(/\/api\/?$/, "");
const BASE = `${API_URL}/doctor-portal`;
const CHAT_BASE = `${API_URL}/doctor-chat/doctor`;
const ICE_SERVERS = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
];

const api = axios.create({ baseURL: API_URL });

let isRefreshing = false;
let failedQueue = [];

const processQueue = (error, token = null) => {
  failedQueue.forEach((promise) => {
    if (error) {
      promise.reject(error);
    } else {
      promise.resolve(token);
    }
  });
  failedQueue = [];
};

api.interceptors.request.use((config) => {
  const token = localStorage.getItem(TOKEN_KEY);
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;

    if (error.response?.status === 401 && !originalRequest?._retry) {
      if (originalRequest.url?.includes("/auth/refresh")) {
        localStorage.removeItem(TOKEN_KEY);
        window.location.href = "/";
        return Promise.reject(error);
      }

      originalRequest._retry = true;

      if (isRefreshing) {
        return new Promise((resolve, reject) => {
          failedQueue.push({ resolve, reject });
        })
          .then((token) => {
            originalRequest.headers.Authorization = `Bearer ${token}`;
            return api(originalRequest);
          })
          .catch((refreshError) => Promise.reject(refreshError));
      }

      isRefreshing = true;

      try {
        const currentToken = localStorage.getItem(TOKEN_KEY);
        if (!currentToken) throw new Error("No token available");

        const { data } = await axios.post(
          `${API_URL}/auth/refresh`,
          {},
          {
            headers: {
              Authorization: `Bearer ${currentToken}`,
            },
          }
        );

        localStorage.setItem(TOKEN_KEY, data.token);
        originalRequest.headers.Authorization = `Bearer ${data.token}`;
        processQueue(null, data.token);
        return api(originalRequest);
      } catch (refreshError) {
        processQueue(refreshError, null);
        localStorage.removeItem(TOKEN_KEY);
        window.location.href = "/";
        return Promise.reject(refreshError);
      } finally {
        isRefreshing = false;
      }
    }

    return Promise.reject(error);
  }
);

const IconCalendar = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <rect x="3" y="4" width="18" height="18" rx="2" />
    <line x1="16" y1="2" x2="16" y2="6" />
    <line x1="8" y1="2" x2="8" y2="6" />
    <line x1="3" y1="10" x2="21" y2="10" />
  </svg>
);

const IconMessage = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
  </svg>
);

const IconFile = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
    <polyline points="14 2 14 8 20 8" />
    <line x1="16" y1="13" x2="8" y2="13" />
    <line x1="16" y1="17" x2="8" y2="17" />
    <line x1="10" y1="9" x2="8" y2="9" />
  </svg>
);

const IconRefresh = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="23 4 23 10 17 10" />
    <polyline points="1 20 1 14 7 14" />
    <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
  </svg>
);

const IconLogout = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
    <polyline points="16 17 21 12 16 7" />
    <line x1="21" y1="12" x2="9" y2="12" />
  </svg>
);

const IconSend = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <line x1="22" y1="2" x2="11" y2="13" />
    <polygon points="22 2 15 22 11 13 2 9 22 2" />
  </svg>
);

const Toast = ({ message, type, onClose }) => {
  useEffect(() => {
    const timeoutId = setTimeout(onClose, 3500);
    return () => clearTimeout(timeoutId);
  }, [onClose]);

  return (
    <div className={`toast toast-${type}`}>
      <span>{message}</span>
      <button type="button" onClick={onClose} className="toast-close">
        x
      </button>
    </div>
  );
};

const DoctorVideoCall = ({ call, socket, onClose }) => {
  const [localStream, setLocalStream] = useState(null);
  const [remoteStream, setRemoteStream] = useState(null);
  const [status, setStatus] = useState("Đang chuẩn bị camera...");
  const [error, setError] = useState("");
  const localVideoRef = useRef(null);
  const remoteVideoRef = useRef(null);
  const peerConnectionRef = useRef(null);
  const peerSocketIdRef = useRef(null);
  const localStreamRef = useRef(null);

  const cleanup = useCallback(() => {
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((track) => track.stop());
      localStreamRef.current = null;
    }
    if (peerConnectionRef.current) {
      peerConnectionRef.current.close();
      peerConnectionRef.current = null;
    }
    if (socket && call?.roomId) {
      socket.emit("leave-room", call.roomId);
    }
  }, [call?.roomId, socket]);

  const endCall = useCallback(() => {
    cleanup();
    onClose();
  }, [cleanup, onClose]);

  useEffect(() => {
    if (!socket || !call?.roomId) return undefined;

    let mounted = true;

    const start = async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: "user" },
          audio: { echoCancellation: true, noiseSuppression: true },
        });

        if (!mounted) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }

        setLocalStream(stream);
        localStreamRef.current = stream;
        if (localVideoRef.current) {
          localVideoRef.current.srcObject = stream;
        }

        const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
        stream.getTracks().forEach((track) => pc.addTrack(track, stream));

        pc.ontrack = (event) => {
          const [incomingStream] = event.streams;
          setRemoteStream(incomingStream);
          if (remoteVideoRef.current) {
            remoteVideoRef.current.srcObject = incomingStream;
          }
        };

        pc.onicecandidate = (event) => {
          if (event.candidate && peerSocketIdRef.current) {
            socket.emit("ice-candidate", {
              roomId: call.roomId,
              candidate: event.candidate,
              targetSocketId: peerSocketIdRef.current,
            });
          }
        };

        pc.onconnectionstatechange = () => {
          if (pc.connectionState === "connected") {
            setStatus("Đã kết nối");
          }
          if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
            setStatus("Kết nối bị gián đoạn");
          }
        };

        peerConnectionRef.current = pc;
        socket.emit("join-room", call.roomId);
        setStatus("Đang chờ tín hiệu từ bệnh nhân...");
      } catch (err) {
        setError("Không thể truy cập camera/microphone. Vui lòng kiểm tra quyền trình duyệt.");
      }
    };

    start();

    return () => {
      mounted = false;
      cleanup();
    };
  }, [call?.roomId, cleanup, socket]);

  useEffect(() => {
    if (!socket || !call?.roomId) return undefined;

    const handleOffer = async ({ roomId, offer, senderSocketId }) => {
      if (roomId !== call.roomId || !peerConnectionRef.current) return;
      peerSocketIdRef.current = senderSocketId;
      await peerConnectionRef.current.setRemoteDescription(new RTCSessionDescription(offer));
      const answer = await peerConnectionRef.current.createAnswer();
      await peerConnectionRef.current.setLocalDescription(answer);
      socket.emit("answer", {
        roomId: call.roomId,
        answer,
        targetSocketId: senderSocketId,
      });
    };

    const handleIceCandidate = async ({ roomId, candidate, senderSocketId }) => {
      if (roomId !== call.roomId || !peerConnectionRef.current) return;
      peerSocketIdRef.current = senderSocketId;
      await peerConnectionRef.current.addIceCandidate(new RTCIceCandidate(candidate));
    };

    const handleUserLeft = ({ roomId }) => {
      if (roomId && roomId !== call.roomId) return;
      setRemoteStream(null);
      setStatus("Bệnh nhân đã rời cuộc gọi");
    };

    socket.on("offer", handleOffer);
    socket.on("ice-candidate", handleIceCandidate);
    socket.on("user-left", handleUserLeft);

    return () => {
      socket.off("offer", handleOffer);
      socket.off("ice-candidate", handleIceCandidate);
      socket.off("user-left", handleUserLeft);
    };
  }, [call?.roomId, socket]);

  return (
    <div className="video-call-backdrop">
      <div className="video-call-modal">
        <div className="video-call-header">
          <div>
            <h3>Tư vấn video</h3>
            <p>{call.patientName || "Bệnh nhân"} đang trong phòng chờ</p>
          </div>
          <button type="button" className="btn btn-danger btn-sm" onClick={endCall}>
            Ket thuc
          </button>
        </div>

        <div className="video-call-stage">
          <div className="video-call-remote">
            {remoteStream ? (
              <video ref={remoteVideoRef} autoPlay playsInline />
            ) : (
              <div className="video-call-empty">{error || status}</div>
            )}
          </div>
          <div className="video-call-local">
            {localStream ? (
              <video ref={localVideoRef} autoPlay playsInline muted />
            ) : (
              <div>Camera</div>
            )}
          </div>
        </div>

        <div className="video-call-footer">
          <span>{status}</span>
          <button type="button" className="btn btn-danger" onClick={endCall}>
            Roi phong
          </button>
        </div>
      </div>
    </div>
  );
};

const LoginPage = ({ onLogin }) => {
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const submit = async (event) => {
    event.preventDefault();
    setLoading(true);
    setError("");

    try {
      const { data } = await axios.post(`${BASE}/login`, { identifier, password });
      localStorage.setItem(TOKEN_KEY, data.token);
      onLogin(data.token, data.doctor);
    } catch (err) {
      setError(err?.response?.data?.message || "Đăng nhập thất bại.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="login-shell">
      <div className="login-wrap">
        <div className="login-brand">
          <div className="login-logo">
            <svg width="36" height="36" viewBox="0 0 40 40" fill="none">
              <rect width="40" height="40" rx="12" fill="var(--primary)" />
              <path d="M20 10v20M10 20h20" stroke="#fff" strokeWidth="4" strokeLinecap="round" />
            </svg>
            <div>
              <div className="brand-name">HealthyAI</div>
              <div className="brand-sub">Cổng bác sĩ</div>
            </div>
          </div>
        </div>

        <form className="login-card" onSubmit={submit}>
          <h2>Đăng nhập</h2>
          <p className="login-hint">Dành cho bác sĩ trong hệ thống HealthyAI</p>

          <div className="field-group">
            <label className="field-label">Email / Username / Số điện thoại</label>
            <input
              className="field-input"
              required
              value={identifier}
              onChange={(event) => setIdentifier(event.target.value)}
              placeholder="doctor@healthyai.vn"
              autoFocus
            />
          </div>

          <div className="field-group">
            <label className="field-label">Mật khẩu</label>
            <input
              className="field-input"
              type="password"
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="••••••••"
            />
          </div>

          {error ? <div className="alert alert-error">{error}</div> : null}

          <button type="submit" className="btn btn-primary btn-full" disabled={loading}>
            {loading ? "Đang đăng nhập..." : "Đăng nhập"}
          </button>
        </form>
      </div>
    </main>
  );
};

const STATUS_CONFIG = {
  pending: { label: "Cho xac nhan", cls: "s-pending" },
  confirmed: { label: "Da xac nhan", cls: "s-confirmed" },
  completed: { label: "Hoan thanh", cls: "s-completed" },
  cancelled: { label: "Da huy", cls: "s-cancelled" },
};

const emptyRecordForm = {
  diagnosis: "",
  summary: "",
  symptomsText: "",
  recommendationsText: "",
  prescriptionsText: "",
};

const normalizeLines = (text) =>
  String(text || "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

const parsePrescriptions = (text) =>
  normalizeLines(text).map((line) => {
    const [medicine = "", dosage = "", usage = ""] = line.split("|").map((item) => item.trim());
    return { medicine, dosage, usage };
  });

const prescriptionToLine = (item) =>
  [item.medicine, item.dosage, item.usage].map((value) => String(value || "").trim()).join(" | ");

const formatFileSize = (bytes) => {
  if (!bytes) return "0 KB";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

const fileToDataUrl = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });

const DelayModal = ({ appointment, onClose, onSubmit, loading }) => {
  const [minutes, setMinutes] = useState(15);
  const [reason, setReason] = useState("");

  const submit = (event) => {
    event.preventDefault();
    onSubmit({
      delayMinutes: Number(minutes),
      reason: reason.trim(),
    });
  };

  if (!appointment) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form className="delay-modal" onSubmit={submit} onClick={(event) => event.stopPropagation()}>
        <h3>Bao tre lich kham</h3>
        <p className="muted">
          Benh nhan phia sau lich nay trong cung ngay se nhan thong bao realtime.
        </p>
        <div className="field-group">
          <label className="field-label">Tre du kien (phut)</label>
          <input
            className="field-input"
            type="number"
            min="5"
            max="240"
            step="5"
            value={minutes}
            onChange={(event) => setMinutes(event.target.value)}
            required
          />
        </div>
        <div className="field-group">
          <label className="field-label">Ly do</label>
          <textarea
            className="field-input delay-reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            maxLength={300}
            placeholder="Vi du: ca kham truoc keo dai hon du kien"
          />
        </div>
        <div className="delay-modal-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={loading}>
            Huy
          </button>
          <button type="submit" className="btn btn-primary" disabled={loading}>
            {loading ? "Dang gui..." : "Gui thong bao"}
          </button>
        </div>
      </form>
    </div>
  );
};

const RecordModal = ({ appointment, onClose, onSubmit, loading }) => {
  const [form, setForm] = useState(emptyRecordForm);
  const [medicationSuggestions, setMedicationSuggestions] = useState([]);
  const [suggestionMessage, setSuggestionMessage] = useState("");
  const [suggestingMedications, setSuggestingMedications] = useState(false);

  useEffect(() => {
    setForm({
      ...emptyRecordForm,
      symptomsText: appointment?.notes || "",
    });
    setMedicationSuggestions([]);
    setSuggestionMessage("");
  }, [appointment]);

  const handleSuggestMedications = async () => {
    const diagnosis = form.diagnosis.trim();
    const symptoms = form.symptomsText.trim();

    if (!diagnosis && !symptoms) {
      setMedicationSuggestions([]);
      setSuggestionMessage("Nhap chan doan hoac trieu chung de AI goi y thuoc.");
      return;
    }

    setSuggestingMedications(true);
    setSuggestionMessage("");
    try {
      const { data } = await api.get(`${BASE}/medication-suggestions`, {
        params: { diagnosis, symptoms },
      });
      setMedicationSuggestions(data.suggestions || []);
      setSuggestionMessage(data.message || "");
    } catch (err) {
      setMedicationSuggestions([]);
      setSuggestionMessage(err?.response?.data?.message || "Khong lay duoc goi y thuoc luc nay.");
    } finally {
      setSuggestingMedications(false);
    }
  };

  const appendMedicationSuggestion = (suggestion) => {
    const nextLine = prescriptionToLine(suggestion);
    setForm((prev) => {
      const lines = normalizeLines(prev.prescriptionsText);
      if (lines.some((line) => line.toLowerCase() === nextLine.toLowerCase())) {
        return prev;
      }
      return {
        ...prev,
        prescriptionsText: [...lines, nextLine].join("\n"),
      };
    });
  };

  const submit = (event) => {
    event.preventDefault();
    onSubmit({
      diagnosis: form.diagnosis.trim(),
      summary: form.summary.trim(),
      symptoms: normalizeLines(form.symptomsText),
      recommendations: normalizeLines(form.recommendationsText),
      prescriptions: parsePrescriptions(form.prescriptionsText).filter(
        (item) => item.medicine && item.dosage && item.usage
      ),
    });
  };

  if (!appointment) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form className="record-doctor-modal" onSubmit={submit} onClick={(event) => event.stopPropagation()}>
        <div>
          <h3>Tao ho so benh an</h3>
          <p className="muted">{appointment.user?.fullName || "Benh nhan"} - {new Date(appointment.appointmentAt).toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" })}</p>
        </div>
        <div className="field-group">
          <label className="field-label">Chan doan</label>
          <input
            className="field-input"
            value={form.diagnosis}
            onChange={(event) => setForm((prev) => ({ ...prev, diagnosis: event.target.value }))}
            required
            minLength={2}
          />
        </div>
        <div className="field-group">
          <label className="field-label">Tom tat</label>
          <textarea
            className="field-input record-doctor-textarea"
            value={form.summary}
            onChange={(event) => setForm((prev) => ({ ...prev, summary: event.target.value }))}
            placeholder="Tom tat ket qua kham"
          />
        </div>
        <div className="record-doctor-grid">
          <div className="field-group">
            <label className="field-label">Trieu chung / ghi nhan</label>
            <textarea
              className="field-input record-doctor-textarea"
              value={form.symptomsText}
              onChange={(event) => setForm((prev) => ({ ...prev, symptomsText: event.target.value }))}
              placeholder="Moi dong mot muc"
            />
          </div>
          <div className="field-group">
            <label className="field-label">Loi dan</label>
            <textarea
              className="field-input record-doctor-textarea"
              value={form.recommendationsText}
              onChange={(event) => setForm((prev) => ({ ...prev, recommendationsText: event.target.value }))}
              placeholder="Moi dong mot loi dan"
            />
          </div>
        </div>
        <div className="field-group">
          <div className="record-prescription-header">
            <label className="field-label">Don thuoc</label>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={handleSuggestMedications}
              disabled={suggestingMedications}
            >
              {suggestingMedications ? "Dang goi y..." : "AI goi y thuoc"}
            </button>
          </div>
          <textarea
            className="field-input record-doctor-textarea"
            value={form.prescriptionsText}
            onChange={(event) => setForm((prev) => ({ ...prev, prescriptionsText: event.target.value }))}
            placeholder="Moi dong: Ten thuoc | Lieu dung | Cach dung"
          />
          <p className="record-ai-note">
            Goi y chi la thong tin tham khao cho bac si, can doi chieu chan doan, di ung, tuoi, thai ky va chong chi dinh truoc khi ke don.
          </p>
          {suggestionMessage ? <div className="record-ai-message">{suggestionMessage}</div> : null}
          {medicationSuggestions.length ? (
            <div className="record-ai-suggestions">
              {medicationSuggestions.map((suggestion, index) => (
                <div key={`${suggestion.medicine}_${suggestion.dosage}_${index}`} className="record-ai-suggestion">
                  <div>
                    <strong>{suggestion.medicine}</strong>
                    <span>
                      {suggestion.dosage} - {suggestion.usage}
                      {suggestion.disease ? ` (${suggestion.disease})` : ""}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn btn-success btn-xs"
                    onClick={() => appendMedicationSuggestion(suggestion)}
                  >
                    Them vao don
                  </button>
                </div>
              ))}
            </div>
          ) : null}
        </div>
        <div className="delay-modal-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={loading}>
            Huy
          </button>
          <button type="submit" className="btn btn-primary" disabled={loading}>
            {loading ? "Dang luu..." : "Luu ho so"}
          </button>
        </div>
      </form>
    </div>
  );
};

const ApptRow = ({ appt, onStatusChange, onDelayRequest, onRecordRequest }) => {
  const [busy, setBusy] = useState(false);
  const status = STATUS_CONFIG[appt.status] || { label: appt.status, cls: "" };
  const canConfirm = appt.status === "pending";
  const canComplete = appt.status === "confirmed";
  const canCancel = appt.status === "pending" || appt.status === "confirmed";
  const canDelay = appt.status === "pending" || appt.status === "confirmed";
  const canCreateRecord = appt.status === "completed";

  const update = async (nextStatus) => {
    setBusy(true);
    try {
      await onStatusChange(appt._id, nextStatus);
    } finally {
      setBusy(false);
    }
  };

  return (
    <tr>
      <td>
        <div className="patient-cell">
          <div className="patient-avatar">{(appt.user?.fullName || "B")[0].toUpperCase()}</div>
          <div>
            <div className="patient-name">{appt.user?.fullName || "Benh nhan"}</div>
            <div className="patient-contact">{appt.user?.phone || appt.user?.email || ""}</div>
          </div>
        </div>
      </td>
      <td>
        <div>{new Date(appt.appointmentAt).toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" })}</div>
        {appt.delayMinutes ? <span className="delay-pill">Tre {appt.delayMinutes} phut</span> : null}
      </td>
      <td>{appt.service?.name || "—"}</td>
      <td>{appt.notes || "—"}</td>
      <td><span className={`status-badge ${status.cls}`}>{status.label}</span></td>
      <td>
        <div className="action-btns">
          {canDelay ? <button type="button" className="btn btn-warning btn-xs" disabled={busy} onClick={() => onDelayRequest(appt)}>Bao tre</button> : null}
          {canConfirm ? <button type="button" className="btn btn-success btn-xs" disabled={busy} onClick={() => update("confirmed")}>Chap nhan</button> : null}
          {canComplete ? <button type="button" className="btn btn-primary btn-xs" disabled={busy} onClick={() => update("completed")}>Hoan thanh</button> : null}
          {canCreateRecord ? <button type="button" className="btn btn-success btn-xs" disabled={busy} onClick={() => onRecordRequest(appt)}>Ho so</button> : null}
          {canCancel ? <button type="button" className="btn btn-danger btn-xs" disabled={busy} onClick={() => update("cancelled")}>Tu choi</button> : null}
        </div>
      </td>
    </tr>
  );
};

const ConversationItem = ({ item, active, onClick }) => (
  <button type="button" className={`chat-conversation-item${active ? " active" : ""}`} onClick={() => onClick(item)}>
    <div className="chat-conversation-avatar">{(item.patientName || "B").charAt(0).toUpperCase()}</div>
    <div className="chat-conversation-body">
      <div className="chat-conversation-top">
        <strong>{item.patientName || "Benh nhan"}</strong>
        <span>{item.lastMessageAt ? new Date(item.lastMessageAt).toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" }) : ""}</span>
      </div>
      <div className="chat-conversation-meta">
        <span>{item.patientPhone || item.patientEmail || "Khong co lien he"}</span>
        {item.unreadCount ? <span className="chat-unread-badge">{item.unreadCount}</span> : null}
      </div>
      <p>{item.lastMessage || "Chua co noi dung trao doi."}</p>
    </div>
  </button>
);

const RecordsPage = ({
  records,
  loading,
  query,
  onQueryChange,
  activeRecordId,
  onSelectRecord,
  onUploadFiles,
  uploading,
}) => {
  const filteredRecords = useMemo(() => {
    const text = query.trim().toLowerCase();
    if (!text) return records;
    return records.filter((record) => {
      const patientName = record.patient?.fullName || "";
      return (
        patientName.toLowerCase().includes(text) ||
        record.diagnosis?.toLowerCase().includes(text) ||
        record.specialty?.toLowerCase().includes(text) ||
        record.hospital?.toLowerCase().includes(text) ||
        record.appointment?.bookingCode?.toLowerCase().includes(text)
      );
    });
  }, [query, records]);

  const activeRecord =
    filteredRecords.find((record) => record._id === activeRecordId) || filteredRecords[0] || null;

  const detailRef = useRef(null);

  const exportToPDF = async (record) => {
    if (!record || !detailRef.current) return;

    const canvas = await html2canvas(detailRef.current, {
      scale: 2,
      backgroundColor: "#ffffff",
      logging: false,
    });

    const imgData = canvas.toDataURL("image/png");
    const pdf = new jsPDF({
      orientation: "portrait",
      unit: "mm",
      format: "a4",
    });

    const pdfWidth = pdf.internal.pageSize.getWidth();
    const pdfHeight = pdf.internal.pageSize.getHeight();

    // Add nice header (ASCII only to avoid font issues; full Vietnamese is in the captured image)
    pdf.setFontSize(16);
    pdf.text("HO SO BENH AN", pdfWidth / 2, 12, { align: "center" });
    pdf.setDrawColor(200);
    pdf.line(10, 21, pdfWidth - 10, 21);

    const imgWidth = pdfWidth - 20;
    const imgHeight = (canvas.height * imgWidth) / canvas.width;

    let heightLeft = imgHeight;
    let position = 24; // start below header

    pdf.addImage(imgData, "PNG", 10, position, imgWidth, imgHeight);
    heightLeft -= pdfHeight - 30;

    while (heightLeft > 0) {
      pdf.addPage();
      position = 10;
      pdf.addImage(imgData, "PNG", 10, position, imgWidth, imgHeight);
      heightLeft -= pdfHeight - 20;
    }

    const fileName = `HoSoBenhAn_${record.patient?.fullName?.replace(/\s+/g, "_") || "BN"}_${new Date(record.visitDate).toISOString().slice(0, 10)}.pdf`;
    pdf.save(fileName);
  };

  const exportToWord = async (record) => {
    if (!record) return;

    const formatDate = (d) => new Date(d).toLocaleDateString("vi-VN");
    const safeText = (str) => str || "";

    const border = { style: BorderStyle.SINGLE, size: 1, color: "CCCCCC" };

    const prescriptionRows = (record.prescriptions || []).length > 0
      ? (record.prescriptions || []).map((p) =>
          new TableRow({
            children: [
              new TableCell({ borders: { top: border, bottom: border, left: border, right: border }, children: [new Paragraph({ children: [new TextRun(safeText(p.medicine))] })] }),
              new TableCell({ borders: { top: border, bottom: border, left: border, right: border }, children: [new Paragraph({ children: [new TextRun(safeText(p.dosage))] })] }),
              new TableCell({ borders: { top: border, bottom: border, left: border, right: border }, children: [new Paragraph({ children: [new TextRun(safeText(p.usage))] })] }),
            ],
          })
        )
      : [
          new TableRow({
            children: [
              new TableCell({
                borders: { top: border, bottom: border, left: border, right: border },
                columnSpan: 3,
                children: [new Paragraph({ children: [new TextRun({ text: "Không có đơn thuốc", italics: true })] })],
              }),
            ],
          }),
        ];

    const doc = new Document({
      sections: [{
        properties: {
          page: { margin: { top: 720, right: 720, bottom: 720, left: 720 } },
        },
        children: [
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { after: 200 },
            children: [new TextRun({ text: "HỒ SƠ BỆNH ÁN", bold: true, size: 32 })],
          }),
          new Paragraph({ children: [new TextRun({ text: `Bệnh nhân: ${safeText(record.patient?.fullName)}`, bold: true })] }),
          new Paragraph({ children: [new TextRun(`Ngày khám: ${formatDate(record.visitDate)}`)] }),
          new Paragraph({ children: [new TextRun(`Bệnh viện: ${safeText(record.hospital)}`)] }),
          new Paragraph({ children: [new TextRun(`Chuyên khoa: ${safeText(record.specialty)}`)] }),
          new Paragraph({ children: [new TextRun(`Bác sĩ: ${safeText(record.doctorName)}`)] }),
          new Paragraph({ spacing: { before: 200, after: 200 }, children: [] }),

          new Paragraph({ children: [new TextRun({ text: "Chẩn đoán", bold: true, size: 24 })] }),
          new Paragraph({ spacing: { after: 120 }, children: [new TextRun(safeText(record.diagnosis))] }),

          new Paragraph({ children: [new TextRun({ text: "Tóm tắt", bold: true, size: 24 })] }),
          new Paragraph({ spacing: { after: 120 }, children: [new TextRun(safeText(record.summary))] }),

          new Paragraph({ children: [new TextRun({ text: "Triệu chứng / Ghi nhận", bold: true, size: 24 })] }),
          ...(record.symptoms || []).length > 0
            ? (record.symptoms || []).map((s) => new Paragraph({ children: [new TextRun(`• ${safeText(s)}`)] }))
            : [new Paragraph({ children: [new TextRun({ text: "Chưa có triệu chứng được ghi nhận", italics: true })] })],

          new Paragraph({ spacing: { before: 200 }, children: [new TextRun({ text: "Lời dặn / Hướng dẫn", bold: true, size: 24 })] }),
          ...(record.recommendations || []).length > 0
            ? (record.recommendations || []).map((r) => new Paragraph({ children: [new TextRun(`• ${safeText(r)}`)] }))
            : [new Paragraph({ children: [new TextRun({ text: "Chưa có lời dặn", italics: true })] })],

          new Paragraph({ spacing: { before: 200 }, children: [new TextRun({ text: "Đơn thuốc", bold: true, size: 24 })] }),
          new Table({
            columnWidths: [2500, 2500, 3500],
            rows: [
              new TableRow({
                children: [
                  new TableCell({ borders: { top: border, bottom: border, left: border, right: border }, children: [new Paragraph({ children: [new TextRun({ text: "Tên thuốc", bold: true })] })] }),
                  new TableCell({ borders: { top: border, bottom: border, left: border, right: border }, children: [new Paragraph({ children: [new TextRun({ text: "Liều dùng", bold: true })] })] }),
                  new TableCell({ borders: { top: border, bottom: border, left: border, right: border }, children: [new Paragraph({ children: [new TextRun({ text: "Cách dùng", bold: true })] })] }),
                ],
              }),
              ...prescriptionRows,
            ],
          }),

          new Paragraph({ spacing: { before: 300 }, children: [new TextRun({ text: `Xuất ngày ${formatDate(new Date())} - HealthyAI`, size: 18, color: "666666" })] }),
        ],
      }],
    });

    const blob = await Packer.toBlob(doc);
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    const fileName = `HoSoBenhAn_${safeText(record.patient?.fullName).replace(/\s+/g, "_") || "BN"}_${new Date(record.visitDate).toISOString().slice(0, 10)}.docx`;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="records-page">
      <div className="records-toolbar">
        <div>
          <h3>Ho so benh an</h3>
          <p className="muted">Quan ly ho so da tao cho benh nhan cua ban</p>
        </div>
        <div className="record-search">
          <input
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder="Tim benh nhan, chan doan, ma lich..."
          />
        </div>
      </div>

      {loading ? (
        <div className="loading-state">
          <div className="spinner-lg" />
          <p>Dang tai ho so...</p>
        </div>
      ) : (
        <div className="records-grid">
          <aside className="records-list panel">
            <div className="panel-header">
              <h3>Danh sach ho so</h3>
              <span className="badge-count">{filteredRecords.length}</span>
            </div>
            <div className="record-list-scroll">
              {filteredRecords.map((record) => (
                <button
                  key={record._id}
                  type="button"
                  className={`record-list-item${activeRecord?._id === record._id ? " active" : ""}`}
                  onClick={() => onSelectRecord(record._id)}
                >
                  <div className="record-list-top">
                    <strong>{record.patient?.fullName || "Benh nhan"}</strong>
                    <span>{new Date(record.visitDate).toLocaleDateString("vi-VN")}</span>
                  </div>
                  <p>{record.diagnosis || "Chua co chan doan"}</p>
                  <small>{record.appointment?.bookingCode || record.specialty || ""}</small>
                </button>
              ))}
              {!filteredRecords.length ? (
                <div className="empty-row">Chua co ho so nao. Tao ho so tu lich hen da hoan thanh.</div>
              ) : null}
            </div>
          </aside>

          <section className="record-detail-panel panel">
            {!activeRecord ? (
              <div className="chat-empty">Chon mot ho so de xem chi tiet.</div>
            ) : (
              <>
                <div className="panel-header">
                  <div>
                    <h3>{activeRecord.patient?.fullName || "Benh nhan"}</h3>
                    <div className="muted">
                      {new Date(activeRecord.visitDate).toLocaleString("vi-VN", {
                        dateStyle: "short",
                        timeStyle: "short",
                      })}
                      {activeRecord.appointment?.bookingCode ? ` - ${activeRecord.appointment.bookingCode}` : ""}
                    </div>
                  </div>
                   <label className={`btn btn-ghost btn-sm record-upload-inline${uploading ? " disabled" : ""}`}>
                     {uploading ? "Dang tai..." : "Tai tep xet nghiem"}
                     <input
                       type="file"
                       multiple
                       accept="image/*,.pdf,.doc,.docx"
                       onChange={(event) => onUploadFiles(activeRecord, event)}
                       disabled={uploading}
                     />
                   </label>

                   <button
                     type="button"
                     className="btn btn-primary btn-sm"
                     onClick={() => exportToPDF(activeRecord)}
                     style={{ marginLeft: 8 }}
                   >
                     Xuất PDF
                   </button>
                   <button
                     type="button"
                     className="btn btn-ghost btn-sm"
                     onClick={() => exportToWord(activeRecord)}
                     style={{ marginLeft: 4 }}
                   >
                     Xuất Word (.docx)
                   </button>
                 </div>

                  <div className="record-detail-body" ref={detailRef}>
                   <div style={{ marginBottom: 12, paddingBottom: 8, borderBottom: '1px solid #e5e7eb' }}>
                     <div style={{ fontWeight: 700, fontSize: 15 }}>HỒ SƠ BỆNH ÁN</div>
                     <div style={{ fontSize: 12, color: '#555' }}>
                       {activeRecord.patient?.fullName || "Bệnh nhân"} — {new Date(activeRecord.visitDate).toLocaleDateString("vi-VN")}
                     </div>
                   </div>
                   <div className="record-info-grid">
                    <div>
                      <span>Benh vien</span>
                      <strong>{activeRecord.hospital || "--"}</strong>
                    </div>
                    <div>
                      <span>Chuyen khoa</span>
                      <strong>{activeRecord.specialty || "--"}</strong>
                    </div>
                    <div>
                      <span>Chan doan</span>
                      <strong>{activeRecord.diagnosis || "--"}</strong>
                    </div>
                  </div>

                  <div className="record-section">
                    <h4>Tom tat va loi dan</h4>
                    <p>{activeRecord.summary || activeRecord.diagnosis || "Chua co tom tat."}</p>
                    <ul>
                      {(activeRecord.recommendations || []).map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  </div>

                  <div className="record-section">
                    <h4>Trieu chung / ghi nhan</h4>
                    {(activeRecord.symptoms || []).length ? (
                      <ul>
                        {activeRecord.symptoms.map((item) => (
                          <li key={item}>{item}</li>
                        ))}
                      </ul>
                    ) : (
                      <p className="muted">Chua co trieu chung duoc ghi nhan.</p>
                    )}
                  </div>

                  <div className="record-section">
                    <h4>Don thuoc</h4>
                    <div className="table-wrap">
                      <table className="data-table compact-table">
                        <thead>
                          <tr>
                            <th>Ten thuoc</th>
                            <th>Lieu dung</th>
                            <th>Cach dung</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(activeRecord.prescriptions || []).length ? (
                            activeRecord.prescriptions.map((item, index) => (
                              <tr key={`${item.medicine}_${index}`}>
                                <td>{item.medicine}</td>
                                <td>{item.dosage}</td>
                                <td>{item.usage}</td>
                              </tr>
                            ))
                          ) : (
                            <tr>
                              <td colSpan="3" className="empty-row">Khong co don thuoc.</td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <div className="record-section">
                    <h4>Tep dinh kem</h4>
                    <div className="record-file-grid">
                      {(activeRecord.files || []).map((file) => (
                        <div key={`${file.name}_${file.uploadedAt || file.uploadedAtLabel}`} className="record-file-card">
                          <strong>{file.name}</strong>
                          <span>{file.size} - {file.uploadedAtLabel || "--"}</span>
                          {file.dataUrl ? <a href={file.dataUrl} download={file.name}>Tai xuong</a> : null}
                        </div>
                      ))}
                      {!(activeRecord.files || []).length ? (
                        <p className="muted">Chua co tep dinh kem.</p>
                      ) : null}
                    </div>
                  </div>
                </div>
              </>
            )}
          </section>
        </div>
      )}
    </div>
  );
};

const hasSameContent = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const getConversationKey = (conversation) =>
  conversation?.patientId ? `${conversation.patientId}_${conversation.appointmentId || "none"}` : "";

export default function App() {
  const [token, setToken] = useState(localStorage.getItem(TOKEN_KEY) || "");
  const [doctor, setDoctor] = useState(null);
  const [view, setView] = useState("appointments");
  const [appointments, setAppointments] = useState([]);
  const [total, setTotal] = useState(0);
  const [filter, setFilter] = useState("all");
  const [loading, setLoading] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [toast, setToast] = useState(null);
  const [conversations, setConversations] = useState([]);
  const [chatLoading, setChatLoading] = useState(false);
  const [selectedConversation, setSelectedConversation] = useState(null);
  const [chatMessages, setChatMessages] = useState([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [chatDraft, setChatDraft] = useState("");
  const [chatSending, setChatSending] = useState(false);
  const [chatError, setChatError] = useState("");
  const [doctorSocket, setDoctorSocket] = useState(null);
  const [incomingCall, setIncomingCall] = useState(null);
  const [activeCall, setActiveCall] = useState(null);
  const [delayTarget, setDelayTarget] = useState(null);
  const [delaySaving, setDelaySaving] = useState(false);
  const [recordTarget, setRecordTarget] = useState(null);
  const [recordSaving, setRecordSaving] = useState(false);
  const [records, setRecords] = useState([]);
  const [recordsLoading, setRecordsLoading] = useState(false);
  const [recordQuery, setRecordQuery] = useState("");
  const [activeRecordId, setActiveRecordId] = useState("");
  const [recordUploading, setRecordUploading] = useState(false);
  const selectedConversationKey = useMemo(() => getConversationKey(selectedConversation), [selectedConversation]);
  const activeConversation = useMemo(
    () =>
      conversations.find((item) => getConversationKey(item) === selectedConversationKey) ||
      selectedConversation ||
      null,
    [conversations, selectedConversation, selectedConversationKey]
  );

  const showToast = useCallback((message, type = "success") => setToast({ message, type }), []);

  const logout = useCallback(() => {
    localStorage.removeItem(TOKEN_KEY);
    doctorSocket?.disconnect();
    setToken("");
    setDoctor(null);
    setAppointments([]);
    setConversations([]);
    setSelectedConversation(null);
    setChatMessages([]);
    setRecords([]);
    setActiveRecordId("");
    setIncomingCall(null);
    setActiveCall(null);
  }, [doctorSocket]);

  const onLogin = (nextToken, nextDoctor) => {
    setToken(nextToken);
    setDoctor(nextDoctor);
  };

  useEffect(() => {
    if (!token) {
      setDoctorSocket(null);
      return undefined;
    }

    const socket = io(SOCKET_URL || undefined, {
      auth: { token },
      transports: ["websocket", "polling"],
    });

    const handleVideoCallRequest = (payload) => {
      if (!payload?.roomId) return;
      setIncomingCall(payload);
      showToast(`${payload.patientName || "Benh nhan"} muon goi video.`, "success");
    };

    const handleNotification = (payload) => {
      if (payload?.type === "video_call_request") {
        handleVideoCallRequest(payload);
      }
    };

    socket.on("video-call-request", handleVideoCallRequest);
    socket.on("notification", handleNotification);
    setDoctorSocket(socket);

    return () => {
      socket.off("video-call-request", handleVideoCallRequest);
      socket.off("notification", handleNotification);
      socket.disconnect();
      setDoctorSocket(null);
    };
  }, [showToast, token]);

  const loadProfile = useCallback(async () => {
    try {
      const { data } = await api.get(`${BASE}/me`);
      setDoctor(data.doctor);
    } catch {
      return null;
    }
    return null;
  }, []);

  const loadAppointments = useCallback(async (statusFilter) => {
    setLoading(true);
    try {
      const params = statusFilter && statusFilter !== "all" ? { status: statusFilter } : {};
      const { data } = await api.get(`${BASE}/appointments`, { params });
      setAppointments(data.appointments || []);
      setTotal(data.total || 0);
    } catch (err) {
      if (err?.response?.status === 401 || err?.response?.status === 403) {
        logout();
      } else {
        showToast(err?.response?.data?.message || "Khong tai duoc du lieu lich hen.", "error");
      }
    } finally {
      setLoading(false);
    }
  }, [logout, showToast]);

  const loadRecords = useCallback(async () => {
    setRecordsLoading(true);
    try {
      const { data } = await api.get(`${BASE}/records`);
      const nextRecords = data.records || [];
      setRecords(nextRecords);
      setActiveRecordId((current) => {
        if (current && nextRecords.some((record) => record._id === current)) return current;
        return nextRecords[0]?._id || "";
      });
    } catch (err) {
      if (err?.response?.status === 401 || err?.response?.status === 403) {
        logout();
      } else {
        showToast(err?.response?.data?.message || "Khong tai duoc ho so benh an.", "error");
      }
    } finally {
      setRecordsLoading(false);
    }
  }, [logout, showToast]);

  const loadConversations = useCallback(async (keepSelection = true, { silent = false } = {}) => {
    if (!silent) {
      setChatLoading(true);
    }
    try {
      const { data } = await api.get(CHAT_BASE + "/conversations");
      const nextConversations = data.conversations || [];
      setConversations((prev) => (hasSameContent(prev, nextConversations) ? prev : nextConversations));
      setSelectedConversation((current) => {
        const fallbackConversation = nextConversations[0] || null;
        if (keepSelection && current) {
          const matched = nextConversations.find(
            (item) => getConversationKey(item) === getConversationKey(current)
          );
          return matched ? current : fallbackConversation;
        }
        return fallbackConversation;
      });
    } catch (err) {
      showToast(err?.response?.data?.message || "Khong tai duoc danh sach tin nhan.", "error");
    } finally {
      if (!silent) {
        setChatLoading(false);
      }
    }
  }, [showToast]);

  const loadChatMessages = useCallback(async (conversation, { silent = false } = {}) => {
    if (!conversation?.patientId) {
      setChatMessages([]);
      return;
    }

    if (!silent) {
      setMessagesLoading(true);
      setChatError("");
    }
    try {
      const { data } = await api.get(CHAT_BASE + "/history", {
        params: {
          patientId: conversation.patientId,
          appointmentId: conversation.appointmentId || undefined,
        },
      });
      const nextMessages = data.messages || [];
      setChatMessages((prev) => (hasSameContent(prev, nextMessages) ? prev : nextMessages));
      await api.post(CHAT_BASE + "/read", {
        patientId: conversation.patientId,
        appointmentId: conversation.appointmentId || undefined,
      });
      setConversations((prev) =>
        prev.map((item) =>
          String(item.patientId) === String(conversation.patientId) &&
          String(item.appointmentId || "") === String(conversation.appointmentId || "")
            ? { ...item, unreadCount: 0 }
            : item
        )
      );
    } catch (err) {
      if (!silent) {
        setChatMessages([]);
        setChatError(err?.response?.data?.message || "Khong tai duoc lich su tin nhan.");
      }
    } finally {
      if (!silent) {
        setMessagesLoading(false);
      }
    }
  }, []);

  const handleSendChatMessage = async (event) => {
    event.preventDefault();
    const message = chatDraft.trim();

    if (!message || !activeConversation?.patientId) return;

    setChatSending(true);
    setChatError("");
    try {
      const { data } = await api.post(CHAT_BASE + "/message", {
        patientId: activeConversation.patientId,
        appointmentId: activeConversation.appointmentId || undefined,
        message,
      });
      setChatMessages((prev) => [...prev, data.message]);
      setChatDraft("");
      setConversations((prev) => {
        const updated = prev.map((item) =>
          String(item.patientId) === String(activeConversation.patientId) &&
          String(item.appointmentId || "") === String(activeConversation.appointmentId || "")
            ? {
                ...item,
                lastMessage: data.message.message,
                lastMessageAt: data.message.createdAt,
                lastSender: "doctor",
              }
            : item
        );
        return updated.sort(
          (a, b) => new Date(b.lastMessageAt || 0) - new Date(a.lastMessageAt || 0)
        );
      });
    } catch (err) {
      setChatError(err?.response?.data?.message || "Khong gui duoc tin nhan.");
    } finally {
      setChatSending(false);
    }
  };

  const handleStatusChange = async (appointmentId, status) => {
    try {
      const { data } = await api.patch(`${BASE}/appointments/${appointmentId}/status`, { status });
      setAppointments((prev) =>
        prev.map((item) => (item._id === appointmentId ? { ...item, status: data.appointment.status } : item))
      );
      showToast("Da cap nhat lich hen.");
    } catch (err) {
      showToast(err?.response?.data?.message || "Khong cap nhat duoc lich hen.", "error");
    }
  };

  const handleDelaySubmit = async ({ delayMinutes, reason }) => {
    if (!delayTarget?._id) return;
    setDelaySaving(true);
    try {
      const { data } = await api.patch(`${BASE}/appointments/${delayTarget._id}/delay`, {
        delayMinutes,
        reason,
      });
      const updates = [data.appointment, ...(data.affectedAppointments || [])].filter(Boolean);
      setAppointments((prev) =>
        prev.map((item) => {
          const matched = updates.find((update) => update._id === item._id);
          return matched ? { ...item, ...matched, user: item.user || matched.user } : item;
        })
      );
      setDelayTarget(null);
      showToast(`Da thong bao ${data.affectedCount || 0} benh nhan phia sau.`);
    } catch (err) {
      showToast(err?.response?.data?.message || "Khong gui duoc thong bao tre lich.", "error");
    } finally {
      setDelaySaving(false);
    }
  };

  const handleRecordSubmit = async (payload) => {
    if (!recordTarget?._id) return;
    setRecordSaving(true);
    try {
      const { data } = await api.post(`${BASE}/appointments/${recordTarget._id}/record`, payload);
      if (data.record) {
        setRecords((prev) => {
          const exists = prev.some((item) => item._id === data.record._id);
          return exists
            ? prev.map((item) => (item._id === data.record._id ? { ...item, ...data.record } : item))
            : [data.record, ...prev];
        });
        setActiveRecordId(data.record._id);
      }
      loadRecords();
      setRecordTarget(null);
      showToast("Da luu ho so benh an cho benh nhan.");
    } catch (err) {
      showToast(err?.response?.data?.message || "Khong luu duoc ho so benh an.", "error");
    } finally {
      setRecordSaving(false);
    }
  };

  const handleRecordFileUpload = async (record, event) => {
    const selectedFiles = Array.from(event.target.files || []);
    event.target.value = "";
    if (!record?._id || !selectedFiles.length) return;

    setRecordUploading(true);
    try {
      const files = await Promise.all(
        selectedFiles.slice(0, 5).map(async (file) => ({
          name: file.name,
          size: formatFileSize(file.size),
          contentType: file.type || "application/octet-stream",
          dataUrl: await fileToDataUrl(file),
          uploadedAtLabel: new Date().toLocaleDateString("vi-VN", { day: "2-digit", month: "2-digit" }),
        }))
      );
      const { data } = await api.post(`${BASE}/records/${record._id}/files`, { files });
      setRecords((prev) => prev.map((item) => (item._id === data.record._id ? data.record : item)));
      setActiveRecordId(data.record._id);
      showToast("Da tai tep vao ho so benh an.");
    } catch (err) {
      showToast(err?.response?.data?.message || "Khong tai duoc tep dinh kem.", "error");
    } finally {
      setRecordUploading(false);
    }
  };

  useEffect(() => {
    if (!token) return;
    loadProfile();
    loadAppointments(filter);
    loadConversations(false);
  }, [token, filter, loadProfile, loadAppointments, loadConversations]);

  useEffect(() => {
    if (view !== "chat") return;
    loadChatMessages(selectedConversation);
  }, [view, selectedConversationKey, loadChatMessages]);

  useEffect(() => {
    if (!token || view !== "records") return;
    loadRecords();
  }, [token, view, loadRecords]);

  useEffect(() => {
    if (!token || view !== "chat") return undefined;

    const intervalId = setInterval(() => {
      loadConversations(true, { silent: true });
      if (selectedConversation?.patientId) {
        loadChatMessages(selectedConversation, { silent: true });
      }
    }, 5000);

    return () => clearInterval(intervalId);
  }, [token, view, selectedConversationKey, loadConversations, loadChatMessages]);

  const counts = useMemo(
    () => ({
      all: appointments.length,
      pending: appointments.filter((item) => item.status === "pending").length,
      confirmed: appointments.filter((item) => item.status === "confirmed").length,
      completed: appointments.filter((item) => item.status === "completed").length,
      cancelled: appointments.filter((item) => item.status === "cancelled").length,
    }),
    [appointments]
  );

  const unreadTotal = useMemo(
    () => conversations.reduce((sum, item) => sum + (item.unreadCount || 0), 0),
    [conversations]
  );

  const filteredAppointments = useMemo(
    () => (filter === "all" ? appointments : appointments.filter((item) => item.status === filter)),
    [appointments, filter]
  );

  const initials =
    doctor?.fullName
      ?.split(" ")
      .slice(-2)
      .map((item) => item[0])
      .join("")
      .toUpperCase() || "BS";

  if (!token) {
    return <LoginPage onLogin={onLogin} />;
  }

  return (
    <div className={`app-layout${sidebarOpen ? " sidebar-open" : ""}`}>
      <aside className="sidebar">
        <div className="sidebar-header">
          <div className="sidebar-logo">
            <svg width="26" height="26" viewBox="0 0 40 40" fill="none">
              <rect width="40" height="40" rx="10" fill="var(--primary)" />
              <path d="M20 10v20M10 20h20" stroke="#fff" strokeWidth="4" strokeLinecap="round" />
            </svg>
            <div>
              <div className="sidebar-brand">HealthyAI</div>
              <div className="sidebar-role">Cong bac si</div>
            </div>
          </div>
        </div>

        {doctor ? (
          <div className="doctor-profile-card">
            {doctor.avatarUrl ? (
              <img className="doc-avatar-lg" src={doctor.avatarUrl} alt={doctor.fullName} />
            ) : (
              <div className="doc-avatar-lg doc-avatar-initials" style={{ background: doctor.avatarColor || "var(--primary)" }}>
                {initials}
              </div>
            )}
            <div className="doc-info">
              <div className="doc-name">{doctor.fullName}</div>
              <div className="doc-title">{doctor.title} • {doctor.specialty}</div>
              <div className="doc-hospital">{doctor.hospital}</div>
            </div>
          </div>
        ) : null}

        <nav className="sidebar-nav">
          <div className="nav-section-label">Dieu huong</div>
          <button type="button" className={`nav-item${view === "appointments" ? " active" : ""}`} onClick={() => setView("appointments")}>
            <IconCalendar />
            <span>Lich hen ({total})</span>
          </button>
          <button
            type="button"
            className={`nav-item${view === "chat" ? " active" : ""}`}
            onClick={() => {
              setView("chat");
              loadConversations(false);
            }}
          >
            <IconMessage />
            <span>{`Tin nhan${unreadTotal ? ` (${unreadTotal})` : ""}`}</span>
          </button>
          <button
            type="button"
            className={`nav-item${view === "records" ? " active" : ""}`}
            onClick={() => {
              setView("records");
              loadRecords();
            }}
          >
            <IconFile />
            <span>Ho so benh an ({records.length})</span>
          </button>
        </nav>

        <div className="sidebar-footer">
          <div className="user-info">
            <div className="user-avatar" style={{ background: doctor?.avatarColor || "var(--primary)" }}>{initials}</div>
            <div className="user-meta">
              <div className="user-name">{doctor?.fullName || "Bac si"}</div>
              <div className="user-role">Doctor</div>
            </div>
          </div>
          <button type="button" className="btn-icon-ghost" onClick={logout} title="Dang xuat">
            <IconLogout />
          </button>
        </div>
      </aside>

      {sidebarOpen ? <div className="sidebar-overlay" onClick={() => setSidebarOpen(false)} /> : null}

      <div className="main-content">
        <header className="topbar">
          <button type="button" className="hamburger" onClick={() => setSidebarOpen((prev) => !prev)}>
            <span /><span /><span />
          </button>
          <div className="topbar-title">
            {view === "appointments" ? <IconCalendar /> : view === "chat" ? <IconMessage /> : <IconFile />}
            {view === "appointments"
              ? "Lich hen cua toi"
              : view === "chat"
                ? "Tin nhan benh nhan"
                : "Ho so benh an"}
          </div>
          <div className="topbar-actions">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                if (view === "appointments") {
                  loadAppointments(filter);
                } else if (view === "chat") {
                  loadConversations();
                  loadChatMessages(activeConversation);
                } else {
                  loadRecords();
                }
              }}
            >
              <IconRefresh /> Lam moi
            </button>
          </div>
        </header>

        <div className="page-body">
          {view === "appointments" ? (
            <>
              <div className="summary-cards">
                {[
                  { key: "all", label: "Tat ca", cls: "" },
                  { key: "pending", label: "Cho xac nhan", cls: "card-pending" },
                  { key: "confirmed", label: "Da xac nhan", cls: "card-confirmed" },
                  { key: "completed", label: "Hoan thanh", cls: "card-completed" },
                  { key: "cancelled", label: "Da huy", cls: "card-cancelled" },
                ].map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    className={`summary-card ${item.cls}${filter === item.key ? " active" : ""}`}
                    onClick={() => setFilter(item.key)}
                  >
                    <div className="sum-val">{counts[item.key]}</div>
                    <div className="sum-label">{item.label}</div>
                  </button>
                ))}
              </div>

              {loading ? (
                <div className="loading-state">
                  <div className="spinner-lg" />
                  <p>Dang tai du lieu...</p>
                </div>
              ) : (
                <div className="panel">
                  <div className="panel-header">
                    <h3>Danh sach lich hen</h3>
                    <span className="badge-count">{filteredAppointments.length} lich hen</span>
                  </div>
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Benh nhan</th>
                          <th>Thoi gian</th>
                          <th>Dich vu</th>
                          <th>Ghi chu</th>
                          <th>Trang thai</th>
                          <th>Hanh dong</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredAppointments.map((appointment) => (
                          <ApptRow
                            key={appointment._id}
                            appt={appointment}
                            onStatusChange={handleStatusChange}
                            onDelayRequest={setDelayTarget}
                            onRecordRequest={setRecordTarget}
                          />
                        ))}
                        {!filteredAppointments.length ? (
                          <tr>
                            <td colSpan="6" className="empty-row">Khong co lich hen nao.</td>
                          </tr>
                        ) : null}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          ) : view === "chat" ? (
            <div className="chat-layout">
              <div className="chat-sidebar">
                <div className="panel-header">
                  <h3>Hoi thoai</h3>
                  <span className="badge-count">{conversations.length}</span>
                </div>
                <div className="chat-conversation-list">
                  {chatLoading ? (
                    <div className="chat-empty">Dang tai danh sach tin nhan...</div>
                  ) : conversations.length ? (
                    conversations.map((item) => (
                      <ConversationItem
                        key={`${item.patientId}_${item.appointmentId || "none"}`}
                        item={item}
                        active={getConversationKey(item) === selectedConversationKey}
                        onClick={setSelectedConversation}
                      />
                    ))
                  ) : (
                    <div className="chat-empty">Chua co benh nhan nao nhan tin.</div>
                  )}
                </div>
              </div>

              <div className="chat-thread">
                {activeConversation ? (
                  <>
                    <div className="panel-header">
                      <div>
                        <h3>{activeConversation.patientName || "Benh nhan"}</h3>
                        <div className="muted">
                          {activeConversation.patientPhone || activeConversation.patientEmail || "Khong co lien he"}
                        </div>
                      </div>
                      <div className="chat-thread-summary">
                        {activeConversation.appointmentAt
                          ? new Date(activeConversation.appointmentAt).toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" })
                          : "Khong gan lich cu the"}
                      </div>
                    </div>

                    <div className="chat-messages">
                      {messagesLoading ? (
                        <div className="chat-empty">Dang tai lich su tin nhan...</div>
                      ) : chatMessages.length ? (
                        chatMessages.map((message) => (
                          <div key={message._id || `${message.createdAt}_${message.message}`} className={`chat-message ${message.sender === "doctor" ? "is-self" : ""}`}>
                            <div className="chat-bubble">
                              <p>{message.message}</p>
                              <time>{new Date(message.createdAt).toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" })}</time>
                            </div>
                          </div>
                        ))
                      ) : (
                        <div className="chat-empty">Chua co tin nhan nao trong hoi thoai nay.</div>
                      )}
                    </div>

                    <form className="chat-composer" onSubmit={handleSendChatMessage}>
                      <textarea
                        value={chatDraft}
                        onChange={(event) => setChatDraft(event.target.value)}
                        placeholder="Nhap noi dung tra loi benh nhan..."
                        rows={3}
                        disabled={chatSending}
                      />
                      <div className="chat-composer-footer">
                        <span className="muted">Tin nhan se duoc gui den dung benh nhan cua lich hen nay.</span>
                        <button type="submit" className="btn btn-primary" disabled={chatSending || !chatDraft.trim()}>
                          <IconSend /> Gui
                        </button>
                      </div>
                    </form>
                    {chatError ? <div className="alert alert-error">{chatError}</div> : null}
                  </>
                ) : (
                  <div className="chat-empty">Chon mot hoi thoai de xem va tra loi tin nhan.</div>
                )}
              </div>
            </div>
          ) : (
            <RecordsPage
              records={records}
              loading={recordsLoading}
              query={recordQuery}
              onQueryChange={setRecordQuery}
              activeRecordId={activeRecordId}
              onSelectRecord={setActiveRecordId}
              onUploadFiles={handleRecordFileUpload}
              uploading={recordUploading}
            />
          )}
        </div>
      </div>

      {incomingCall && !activeCall ? (
        <div className="call-toast">
          <div>
            <strong>{incomingCall.patientName || "Benh nhan"}</strong>
            <span>Dang yeu cau tu van video</span>
          </div>
          <div className="call-toast-actions">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setIncomingCall(null)}
            >
              Tu choi
            </button>
            <button
              type="button"
              className="btn btn-success btn-sm"
              onClick={() => {
                setActiveCall(incomingCall);
                setIncomingCall(null);
              }}
            >
              Chap nhan
            </button>
          </div>
        </div>
      ) : null}

      {activeCall && doctorSocket ? (
        <DoctorVideoCall
          call={activeCall}
          socket={doctorSocket}
          onClose={() => setActiveCall(null)}
        />
      ) : null}

      <DelayModal
        appointment={delayTarget}
        onClose={() => setDelayTarget(null)}
        onSubmit={handleDelaySubmit}
        loading={delaySaving}
      />

      <RecordModal
        appointment={recordTarget}
        onClose={() => setRecordTarget(null)}
        onSubmit={handleRecordSubmit}
        loading={recordSaving}
      />

      {toast ? <Toast message={toast.message} type={toast.type} onClose={() => setToast(null)} /> : null}
    </div>
  );
}
