import { Router } from "express";
import { Service } from "../models/Service.js";
import { serviceCatalog, serviceCategories } from "../data/serviceCatalog.js";

const router = Router();
const useMemoryAuth = process.env.IN_MEMORY_AUTH === "1";

const normalize = (value) => String(value || "").trim().toLowerCase();

const filterServices = (services, { q = "", category = "" } = {}) => {
  const keyword = normalize(q);
  const categoryFilter = normalize(category);

  return services.filter((service) => {
    if (categoryFilter && normalize(service.category) !== categoryFilter) return false;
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
  });
};

router.get("/", async (req, res, next) => {
  try {
    if (useMemoryAuth) {
      return res.json({
        services: filterServices(serviceCatalog, req.query || {}),
        categories: serviceCategories,
      });
    }

    const services = await Service.find().sort({ category: 1, price: 1, createdAt: 1 }).lean();
    return res.json({
      services: filterServices(services, req.query || {}),
      categories: [...new Set(services.map((service) => service.category).filter(Boolean))],
    });
  } catch (error) {
    return next(error);
  }
});

export default router;
