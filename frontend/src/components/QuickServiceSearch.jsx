import { useEffect, useMemo, useRef, useState } from "react";
import {
  Building2,
  CheckCircle2,
  Clock3,
  Home,
  Search,
  Stethoscope,
  TestTube2,
  X,
} from "lucide-react";
import { useNavigate } from "react-router-dom";
import { api } from "../lib/api";

const formatCurrency = (value) => `${Number(value || 0).toLocaleString("vi-VN")} đ`;
const normalize = (value) => String(value || "").trim().toLowerCase();

const QuickServiceSearch = () => {
  const navigate = useNavigate();
  const wrapperRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [services, setServices] = useState([]);
  const [categories, setCategories] = useState([]);
  const [activeCategory, setActiveCategory] = useState("Tất cả");
  const [selectedIds, setSelectedIds] = useState([]);
  const [loading, setLoading] = useState(false);

  const selectedServices = useMemo(
    () => services.filter((service) => selectedIds.includes(service._id || service.title)),
    [selectedIds, services]
  );

  const filteredServices = useMemo(() => {
    const keyword = normalize(query);
    return services
      .filter((service) => {
        if (activeCategory !== "Tất cả" && service.category !== activeCategory) return false;
        if (!keyword) return true;

        const text = [
          service.title,
          service.description,
          service.category,
          service.sampleType,
          service.turnaround,
          service.preparation,
          ...(service.tags || []),
        ].join(" ");

        return normalize(text).includes(keyword);
      })
      .slice(0, 8);
  }, [activeCategory, query, services]);

  const loadServices = async () => {
    setLoading(true);
    try {
      const { data } = await api.get("/services");
      const nextServices = data.services || [];
      setServices(nextServices);
      setCategories(
        data.categories?.length
          ? data.categories
          : [...new Set(nextServices.map((service) => service.category).filter(Boolean))]
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open && services.length === 0) {
      loadServices();
    }
  }, [open, services.length]);

  useEffect(() => {
    const handleClickOutside = (event) => {
      if (!wrapperRef.current?.contains(event.target)) {
        setOpen(false);
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const toggleService = (service) => {
    const id = service._id || service.title;
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const openDoctorBooking = (service) => {
    const params = new URLSearchParams();
    params.set("q", service.title);
    navigate(`/doctors?${params.toString()}`);
    setOpen(false);
  };

  return (
    <div className="quick-service-search" ref={wrapperRef}>
      <button
        type="button"
        className={`quick-search-trigger${open ? " active" : ""}`}
        onClick={() => setOpen((value) => !value)}
      >
        <Search size={16} />
        <span>{query || "Tìm dịch vụ, xét nghiệm..."}</span>
        {selectedIds.length > 0 ? <strong>{selectedIds.length}</strong> : null}
      </button>

      {open ? (
        <div className="quick-service-panel">
          <div className="quick-service-head">
            <div>
              <span className="quick-service-eyebrow">Tra cứu nhanh</span>
              <h3>Dịch vụ y tế phụ</h3>
            </div>
            <button type="button" className="quick-service-close" onClick={() => setOpen(false)}>
              <X size={16} />
            </button>
          </div>

          <label className="quick-service-input">
            <Search size={16} />
            <input
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Xét nghiệm máu, đo điện tim, siêu âm..."
            />
          </label>

          <div className="quick-service-categories">
            {["Tất cả", ...categories].map((category) => (
              <button
                key={category}
                type="button"
                className={activeCategory === category ? "active" : ""}
                onClick={() => setActiveCategory(category)}
              >
                {category}
              </button>
            ))}
          </div>

          <div className="quick-service-body">
            {loading ? <p className="muted">Đang tải dịch vụ...</p> : null}
            {!loading && filteredServices.length === 0 ? (
              <div className="quick-service-empty">
                <Stethoscope size={22} />
                <p>Chưa tìm thấy dịch vụ phù hợp.</p>
              </div>
            ) : null}

            {filteredServices.map((service) => {
              const id = service._id || service.title;
              const selected = selectedIds.includes(id);
              return (
                <article className="quick-service-card" key={id}>
                  <div className="quick-service-card-top">
                    <div className="quick-service-icon">
                      <TestTube2 size={18} />
                    </div>
                    <div>
                      <span>{service.category || "Dịch vụ"}</span>
                      <h4>{service.title}</h4>
                    </div>
                    <strong>{formatCurrency(service.price)}</strong>
                  </div>

                  <p>{service.description}</p>

                  <div className="quick-service-meta">
                    <span>
                      <Clock3 size={13} />
                      {service.durationMinutes} phút
                    </span>
                    <span>
                      {service.availableAtHome ? <Home size={13} /> : <Building2 size={13} />}
                      {service.availableAtHome ? "Có tại nhà" : "Tại cơ sở"}
                    </span>
                    <span>{service.turnaround || "Theo lịch hẹn"}</span>
                  </div>

                  <div className="quick-service-note">
                    <strong>Chuẩn bị:</strong> {service.preparation || "Không có lưu ý đặc biệt."}
                  </div>

                  <div className="quick-service-actions">
                    <button
                      type="button"
                      className={selected ? "quick-service-selected" : "btn-secondary"}
                      onClick={() => toggleService(service)}
                    >
                      {selected ? (
                        <>
                          <CheckCircle2 size={15} /> Đã chọn
                        </>
                      ) : (
                        "Cân nhắc sử dụng"
                      )}
                    </button>
                    <button type="button" className="btn-primary" onClick={() => openDoctorBooking(service)}>
                      Tư vấn đặt lịch
                    </button>
                  </div>
                </article>
              );
            })}
          </div>

          {selectedServices.length > 0 ? (
            <div className="quick-service-summary">
              <span>Đang cân nhắc {selectedServices.length} dịch vụ</span>
              <strong>
                {formatCurrency(selectedServices.reduce((sum, service) => sum + Number(service.price || 0), 0))}
              </strong>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
};

export default QuickServiceSearch;
