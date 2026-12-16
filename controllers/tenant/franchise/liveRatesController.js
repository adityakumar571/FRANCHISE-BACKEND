/* eslint-disable */
/**
 * Live Wholesale Rates — Franchise portal
 *
 * Data source: GLOBAL suppliers (main DB, Supplier.medicines[]) managed by
 * suppliers themselves / Super Admin. Orders are saved in the franchise's
 * tenant DB as PurchaseOrders (source: live_rates_module) WITH supplierId,
 * so the supplier sees them in their portal.
 *
 * Pricing formula lives in utils/wholesalePricing.js (shared everywhere).
 */
import mongoose from "mongoose";
import { asyncHandler } from "../../../utils/asyncHandler.js";
import { apiResponse } from "../../../utils/apiResponse.js";
import { paginateArray } from "../../../utils/pagination.js";
import { getPurchaseOrderModel } from "../../../models/tenant/franchise/PurchaseOrder.model.js";
import { getPurchaseReturnModel } from "../../../models/tenant/franchise/PurchaseReturn.model.js";
import Supplier from "../../../models/Supplier.model.js";
import {
  safeRegex,
  escapeRegex,
  pricingStages,
  computePricing,
  parseScheme,
  deliveryToDays,
} from "../../../utils/wholesalePricing.js";

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const fmtDate = (d) =>
  d ? new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—";

/** $match for available medicines, optionally filtered by search text */
const medicineMatch = (q = "", extra = {}) => {
  const m = { "medicines.isAvailable": true, ...extra };
  if (q && String(q).trim()) {
    const rx = safeRegex(q);
    m.$or = [
      { "medicines.name": rx },
      { "medicines.genericName": rx },
      { "medicines.brand": rx },
      { "medicines.manufacturer": rx },
    ];
  }
  return m;
};

/** Flat rows: one per (supplier × medicine) with pricing */
const fetchSupplierRows = async ({ q = "", supplierId = "", extraMatch = {}, limit = 0 } = {}) => {
  const supplierMatch = { status: "Active" };
  if (supplierId && mongoose.isValidObjectId(supplierId)) supplierMatch._id = new mongoose.Types.ObjectId(supplierId);

  const pipeline = [
    { $match: supplierMatch },
    { $unwind: "$medicines" },
    { $match: medicineMatch(q, extraMatch) },
    ...pricingStages("$medicines"),
    {
      $project: {
        supplierId: "$_id",
        supplierName: "$companyName",
        rating: { $ifNull: ["$rating", 3] },
        deliveryTime: { $ifNull: ["$deliveryTime", "Next Day"] },
        minimumOrderValue: { $ifNull: ["$minimumOrderValue", 0] },
        medicineId: "$medicines._id",
        name: "$medicines.name",
        genericName: "$medicines.genericName",
        manufacturer: "$medicines.manufacturer",
        category: "$medicines.category",
        strength: "$medicines.strength",
        packSize: "$medicines.packSize",
        mrp: "$medicines.mrp",
        supplierPrice: "$medicines.supplierPrice",
        discount: "$medicines.discount",
        gstPercent: "$medicines.gstPercent",
        scheme: "$medicines.scheme",
        stock: { $ifNull: ["$medicines.stock", 0] },
        minOrderQuantity: { $ifNull: ["$medicines.minOrderQuantity", 1] },
        expiryDate: "$medicines.expiryDate",
        updatedAt: "$medicines.updatedAt",
        effectiveRate: "$pr.effectiveRate",
      },
    },
    { $sort: { effectiveRate: 1 } },
  ];
  if (limit) pipeline.push({ $limit: Number(limit) });

  const rows = await Supplier.aggregate(pipeline);
  return rows.map((r) => ({ ...r, ...computePricing(r) }));
};

/** Public shape of one supplier offer */
const offerShape = (r) => ({
  supplierId: r.supplierId,
  supplierName: r.supplierName,
  rating: r.rating,
  delivery: r.deliveryTime,
  deliveryDays: deliveryToDays(r.deliveryTime),
  medicineId: r.medicineId,
  medicine: r.name,
  genericName: r.genericName,
  manufacturer: r.manufacturer,
  strength: r.strength || "",
  packSize: r.packSize || "",
  mrp: r.mrp,
  basicRate: r.supplierPrice,
  tradeDiscountPct: r.tradeDiscountPct,
  netRate: r.netRate,
  gstPct: r.gstPct,
  effectiveRate: r.effectiveRate,
  schemeRate: r.schemeRate,
  scheme: r.scheme || "",
  hasScheme: r.hasScheme,
  mrpDiscountPct: r.mrpDiscountPct,
  stock: r.stock,
  inStock: r.stock > 0,
  minOrderQuantity: r.minOrderQuantity || 1,
});

/**
 * Narrow a fuzzy search to ONE product so we never compare
 * "Dolo 650" with "Dolo 500". Exact (case-insensitive) name wins,
 * otherwise the name of the cheapest partial match.
 */
const narrowToSingleMedicine = (rows, query) => {
  if (!rows.length) return rows;
  const qn = String(query).trim().toLowerCase();
  const exact = rows.filter((r) => String(r.name).trim().toLowerCase() === qn);
  const pickName = exact.length ? exact[0].name : rows[0].name;
  const pickStrength = (exact[0] || rows[0]).strength || "";
  return rows.filter(
    (r) =>
      String(r.name).trim().toLowerCase() === String(pickName).trim().toLowerCase() &&
      String(r.strength || "").toLowerCase() === String(pickStrength).toLowerCase(),
  );
};

/** Ranking: in-stock first, then landed cost after scheme, then delivery */
const rankOffers = (a, b) =>
  (b.stock > 0) - (a.stock > 0) || a.schemeRate - b.schemeRate || deliveryToDays(a.deliveryTime) - deliveryToDays(b.deliveryTime);

// ── GET /api/franchise/live-rates ───────────────────────────────────────────
export const getLiveRates = asyncHandler(async (req, res) => {
  const { q = "", strength = "", pack_size = "", category = "", page = 1, limit = 20 } = req.query;
  const pg = Math.max(1, Number(page) || 1);
  const lim = Math.min(100, Math.max(1, Number(limit) || 20));

  const extra = {};
  if (strength) extra["medicines.strength"] = safeRegex(strength);
  if (pack_size) extra["medicines.packSize"] = safeRegex(pack_size);
  if (category) extra["medicines.category"] = category;
  const match = medicineMatch(q, extra);

  const base = [{ $match: { status: "Active" } }, { $unwind: "$medicines" }, { $match: match }];

  const grouped = [
    ...base,
    ...pricingStages("$medicines"),
    { $sort: { "pr.effectiveRate": 1 } },
    {
      $group: {
        _id: { name: { $toLower: { $trim: { input: "$medicines.name" } } }, strength: { $ifNull: ["$medicines.strength", ""] } },
        name: { $first: "$medicines.name" },
        genericName: { $first: "$medicines.genericName" },
        strength: { $first: "$medicines.strength" },
        packSize: { $first: "$medicines.packSize" },
        category: { $first: "$medicines.category" },
        mrp: { $max: "$medicines.mrp" },
        lowestPrice: { $min: "$pr.effectiveRate" },
        highestPrice: { $max: "$pr.effectiveRate" },
        avgPrice: { $avg: "$pr.effectiveRate" },
        bestSupplier: { $first: "$companyName" },
        bestSupplierId: { $first: "$_id" },
        suppliersCount: { $sum: 1 },
        inStockSuppliers: { $sum: { $cond: [{ $gt: ["$medicines.stock", 0] }, 1, 0] } },
        totalStock: { $sum: { $ifNull: ["$medicines.stock", 0] } },
        lastUpdated: { $max: "$medicines.updatedAt" },
      },
    },
    { $sort: { name: 1 } },
  ];

  const dayAgo = new Date(Date.now() - 86400000);
  const [rows, countAgg, activeSuppliers, cats, updated24h, strengths, packs] = await Promise.all([
    Supplier.aggregate([...grouped, { $skip: (pg - 1) * lim }, { $limit: lim }]),
    Supplier.aggregate([...grouped, { $count: "total" }]),
    Supplier.countDocuments({ status: "Active" }),
    Supplier.aggregate([...base, { $group: { _id: "$medicines.category" } }]),
    Supplier.aggregate([...base, { $match: { "medicines.updatedAt": { $gte: dayAgo } } }, { $count: "n" }]),
    Supplier.aggregate([...base, { $group: { _id: "$medicines.strength" } }, { $match: { _id: { $nin: [null, ""] } } }, { $sort: { _id: 1 } }, { $limit: 60 }]),
    Supplier.aggregate([...base, { $group: { _id: "$medicines.packSize" } }, { $match: { _id: { $nin: [null, ""] } } }, { $sort: { _id: 1 } }, { $limit: 60 }]),
  ]);

  const total = countAgg[0]?.total || 0;
  const medicines = rows.map((g) => {
    const spreadPct = g.highestPrice > 0 ? ((g.highestPrice - g.lowestPrice) / g.highestPrice) * 100 : 0;
    return {
      name: g.name,
      genericName: g.genericName || "",
      strength: g.strength || "—",
      pack: g.packSize || "—",
      category: g.category || "",
      mrp: round2(g.mrp),
      lowestPrice: round2(g.lowestPrice),
      highestPrice: round2(g.highestPrice),
      avgPrice: round2(g.avgPrice),
      // "trend" = how much you save by choosing the cheapest supplier
      spreadPct: round2(spreadPct),
      trend: g.suppliersCount > 1 ? `Save ${round2(spreadPct)}%` : "Single supplier",
      up: spreadPct > 0,
      bestSupplier: g.bestSupplier,
      bestSupplierId: g.bestSupplierId,
      suppliersCount: g.suppliersCount,
      inStockSuppliers: g.inStockSuppliers,
      totalStock: g.totalStock,
      lastUpdated: g.lastUpdated,
    };
  });

  return res.status(200).json(
    new apiResponse(200, {
      medicines,
      total,
      totalPages: Math.max(1, Math.ceil(total / lim)),
      currentPage: pg,
      kpi: {
        totalMedicines: total,
        ratesUpdated: updated24h[0]?.n || 0, // supplier rates changed in last 24h
        activeSuppliers,
        categories: cats.filter((c) => c._id).length,
      },
      filters: {
        strengths: strengths.map((s) => s._id),
        packSizes: packs.map((p) => p._id),
        categories: cats.map((c) => c._id).filter(Boolean).sort(),
      },
    }, "Live rates fetched"),
  );
});

// ── GET /api/franchise/live-rates/compare-suppliers?medicine= ───────────────
export const compareSuppliers = asyncHandler(async (req, res) => {
  const { medicine = "" } = req.query;
  if (!medicine) return res.status(400).json(new apiResponse(400, null, "Medicine name is required"));

  const rows = narrowToSingleMedicine(await fetchSupplierRows({ q: medicine }), medicine).sort(rankOffers);
  const offers = rows.map((r, i) => ({ ...offerShape(r), best: i === 0 }));
  const prices = offers.map((o) => o.schemeRate);
  const savings = prices.length > 1 ? round2(Math.max(...prices) - Math.min(...prices)) : 0;

  return res.status(200).json(
    new apiResponse(200, { medicine: offers[0]?.medicine || medicine, suppliers: offers, savings }, "Supplier comparison fetched"),
  );
});

// ── GET /api/franchise/live-rates/price-history?medicine=&days=30 ───────────
// Real data: this franchise's own purchase-order rates + today's live rates.
export const getPriceHistory = asyncHandler(async (req, res) => {
  const { medicine = "", days = 30 } = req.query;
  const nDays = Math.min(365, Math.max(1, Number(days) || 30));
  if (!medicine) return res.status(400).json(new apiResponse(400, null, "Medicine name is required"));

  const PO = getPurchaseOrderModel(req.db);
  const since = new Date(Date.now() - nDays * 86400000);
  const rx = new RegExp(`^${escapeRegex(String(medicine).trim())}`, "i");

  const purchases = await PO.aggregate([
    { $match: { createdAt: { $gte: since }, status: { $nin: ["cancelled", "Cancelled", "draft"] } } },
    { $unwind: "$items" },
    { $match: { "items.medicineName": rx, "items.ptr": { $gt: 0 } } },
    {
      $group: {
        _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt", timezone: "Asia/Kolkata" } },
        price: { $avg: "$items.ptr" },
        qty: { $sum: { $ifNull: ["$items.orderedQty", 0] } },
        suppliers: { $addToSet: "$supplier" },
      },
    },
    { $sort: { _id: 1 } },
  ]);

  const history = purchases.map((p) => ({
    date: p._id,
    month: new Date(p._id).toLocaleDateString("en-IN", { day: "2-digit", month: "short" }),
    price: round2(p.price),
    qty: p.qty,
    suppliers: p.suppliers,
    source: "purchase",
  }));

  // Today's live market
  const live = narrowToSingleMedicine(await fetchSupplierRows({ q: medicine }), medicine);
  const liveBest = live.length ? Math.min(...live.map((r) => r.effectiveRate)) : null;
  if (liveBest !== null) {
    history.push({
      date: new Date().toISOString().split("T")[0],
      month: "Today (Live)",
      price: round2(liveBest),
      source: "live",
    });
  }

  const prices = history.map((h) => h.price);
  return res.status(200).json(
    new apiResponse(200, {
      medicine: live[0]?.name || medicine,
      history,
      minPrice: prices.length ? round2(Math.min(...prices)) : 0,
      maxPrice: prices.length ? round2(Math.max(...prices)) : 0,
      avgPrice: prices.length ? round2(prices.reduce((s, p) => s + p, 0) / prices.length) : 0,
      liveBest: liveBest !== null ? round2(liveBest) : null,
      liveSuppliers: live.length,
      note: purchases.length ? null : "No purchase history in this period — showing current live rate only",
    }, "Price history fetched"),
  );
});

// ── GET /api/franchise/live-rates/best-deal?medicine= ───────────────────────
export const getBestDeal = asyncHandler(async (req, res) => {
  const { medicine = "" } = req.query;
  if (!medicine) return res.status(400).json(new apiResponse(400, null, "Medicine name required"));

  const rows = narrowToSingleMedicine(await fetchSupplierRows({ q: medicine }), medicine).sort(rankOffers);
  if (!rows.length) return res.status(404).json(new apiResponse(404, null, "No supplier found for this medicine"));

  const best = rows[0];
  const worst = Math.max(...rows.map((r) => r.schemeRate));
  return res.status(200).json(
    new apiResponse(200, {
      ...offerShape(best),
      discount: `${best.tradeDiscountPct}%`,
      savings: round2(worst - best.schemeRate), // vs most expensive supplier
      savingsVsMrp: round2(best.mrp - best.schemeRate),
      alternatives: rows.slice(1, 5).map(offerShape),
      totalSuppliers: rows.length,
    }, "Best deal fetched"),
  );
});

// ── GET /api/franchise/live-rates/supplier-stock?supplierId=&medicine= ──────
export const getSupplierStock = asyncHandler(async (req, res) => {
  const { supplierId = "", medicine = "", search = "", stockFilter = "all" } = req.query;
  // with ?page= the `limit` query is the page size, so the source cap is fixed here
  const cap = req.query.page !== undefined ? 500 : Math.min(500, Number(req.query.limit) || 200);
  const rows = await fetchSupplierRows({ q: medicine, supplierId, limit: cap });
  const all = rows
    .map((r) => ({
      ...offerShape(r),
      supplier: r.supplierName,
      rate: r.effectiveRate,
      isAvailable: true,
    }))
    .sort((a, b) => String(a.medicine).localeCompare(String(b.medicine)));

  const stockOf = (x) => Number(x.stock) || 0;
  const statusOf = (x) => (stockOf(x) === 0 ? "outOfStock" : stockOf(x) <= 20 ? "lowStock" : "inStock");
  const q = String(search).toLowerCase();
  const filtered = all.filter((x) =>
    (!q || [x.medicine, x.supplier, x.strength].some((v) => String(v || "").toLowerCase().includes(q))) &&
    (stockFilter === "all" || statusOf(x) === stockFilter));

  // Paginates only when ?page= is sent; `data` stays an array either way
  const { rows: pageRows, pagination } = paginateArray(filtered, req.query);
  return res.status(200).json({
    ...new apiResponse(200, pageRows, "Supplier stock fetched"),
    pagination,
    stats: {
      total: all.length,
      inStock: all.filter((x) => statusOf(x) === "inStock").length,
      lowStock: all.filter((x) => statusOf(x) === "lowStock").length,
      outOfStock: all.filter((x) => statusOf(x) === "outOfStock").length,
    },
  });
});

// ── GET /api/franchise/live-rates/schemes?medicine= ─────────────────────────
export const getSchemes = asyncHandler(async (req, res) => {
  const { medicine = "", search = "", sortBy = "" } = req.query;
  const rows = await fetchSupplierRows({
    q: medicine,
    extraMatch: { "medicines.scheme": { $exists: true, $nin: [null, "", "No Scheme", "none", "None"] } },
    limit: 300,
  });

  const result = rows
    .map((r) => {
      const sch = parseScheme(r.scheme);
      return {
        ...offerShape(r),
        supplier: r.supplierName,
        medicine: r.name,
        discount: `${r.tradeDiscountPct}%`,
        scheme: r.scheme,
        freeItems: sch ? `${sch.free} free on ${sch.buy}` : "—",
        target: r.minimumOrderValue ? `₹${r.minimumOrderValue}` : null,
        validity: r.expiryDate ? `Stock exp. ${fmtDate(r.expiryDate)}` : "Till stock lasts",
        netPrice: r.schemeRate, // landed cost per unit after scheme
      };
    })
    .sort((a, b) => a.netPrice - b.netPrice);

  const q = String(search).toLowerCase();
  const filtered = result.filter((x) =>
    !q || [x.supplier, x.medicine].some((v) => String(v || "").toLowerCase().includes(q)));
  if (sortBy === "discount") filtered.sort((a, b) => (parseFloat(b.discount) || 0) - (parseFloat(a.discount) || 0));
  if (sortBy === "netPrice") filtered.sort((a, b) => (a.netPrice || 0) - (b.netPrice || 0));
  const bestValue = filtered.reduce((best, x) =>
    (!best || (parseFloat(x.discount) || 0) > (parseFloat(best.discount) || 0) ? x : best), null);

  // Paginates only when ?page= is sent; `data` stays an array either way
  const { rows: pageRows, pagination } = paginateArray(filtered, req.query);
  return res.status(200).json({
    ...new apiResponse(200, pageRows, "Schemes fetched"),
    pagination,
    bestValue,
  });
});

// ── GET /api/franchise/live-rates/supplier-ratings ──────────────────────────
// Real metrics from THIS franchise's orders + returns with each supplier.
export const getSupplierRatings = asyncHandler(async (req, res) => {
  const PO = getPurchaseOrderModel(req.db);
  const PR = getPurchaseReturnModel(req.db);

  const [suppliers, poStats, prStats] = await Promise.all([
    Supplier.find({ status: "Active" }).select("companyName rating deliveryTime medicines.isAvailable medicines.mrp medicines.supplierPrice medicines.discount").lean(),
    PO.aggregate([
      { $match: { supplierId: { $ne: null } } },
      {
        $group: {
          _id: "$supplierId",
          orders: { $sum: 1 },
          delivered: { $sum: { $cond: [{ $in: ["$status", ["received", "completed", "Delivered"]] }, 1, 0] } },
          cancelled: { $sum: { $cond: [{ $in: ["$status", ["cancelled", "Cancelled"]] }, 1, 0] } },
          value: { $sum: { $ifNull: ["$grandTotal", "$totalAmount"] } },
        },
      },
    ]),
    PR.aggregate([{ $group: { _id: { $toLower: "$supplier" }, returns: { $sum: 1 } } }]),
  ]);

  const poMap = Object.fromEntries(poStats.map((p) => [String(p._id), p]));
  const prMap = Object.fromEntries(prStats.map((p) => [p._id, p.returns]));

  const result = suppliers.map((s) => {
    const avail = (s.medicines || []).filter((m) => m.isAvailable);
    const margins = avail.filter((m) => m.mrp > 0).map((m) => computePricing(m).mrpDiscountPct);
    const avgMargin = margins.length ? round2(margins.reduce((a, b) => a + b, 0) / margins.length) : null;
    const po = poMap[String(s._id)] || { orders: 0, delivered: 0, cancelled: 0, value: 0 };
    const closed = po.delivered + po.cancelled;
    const fulfilment = closed > 0 ? Math.round((po.delivered / closed) * 100) : null;
    const returns = prMap[String(s.companyName || "").toLowerCase()] || 0;
    return {
      _id: s._id,
      supplier: s.companyName,
      name: s.companyName,
      rating: Number(s.rating || 3),
      delivery: s.deliveryTime || "Next Day",
      orders: po.orders,
      orderValue: round2(po.value),
      onTime: fulfilment !== null ? `${fulfilment}%` : null, // fulfilment rate of closed orders
      quality: avgMargin !== null ? `${avgMargin}% avg margin` : null,
      service: returns ? `${returns} return(s)` : null,
      returns: String(returns),
      medicines: avail.length,
    };
  });

  return res.status(200).json(new apiResponse(200, result, "Supplier ratings fetched"));
});

// ── Order creation helpers ──────────────────────────────────────────────────
const nextLiveOrderNo = async (PO) => {
  const year = new Date().getFullYear();
  const prefix = `LR-${year}-`;
  const last = await PO.findOne({ poNo: new RegExp(`^${prefix}`) }).sort({ createdAt: -1 }).select("poNo").lean();
  let n = last ? parseInt(String(last.poNo).replace(prefix, ""), 10) || 1000 : 1000;
  // guard against duplicates (unique index on poNo)
  for (let i = 0; i < 20; i++) {
    n += 1;
    const candidate = `${prefix}${String(n).padStart(4, "0")}`;
    if (!(await PO.exists({ poNo: candidate }))) return candidate;
  }
  return `${prefix}${Date.now()}`;
};

/**
 * Re-price cart lines from LIVE supplier data (never trust client prices)
 * and create ONE PurchaseOrder for ONE supplier.
 */
const createLiveOrderForSupplier = async (req, { supplierId, supplierName, items, notes }) => {
  const PO = getPurchaseOrderModel(req.db);

  let supplier = null;
  if (supplierId && mongoose.isValidObjectId(supplierId)) {
    supplier = await Supplier.findOne({ _id: supplierId, status: "Active" }).lean();
  }
  if (!supplier) throw Object.assign(new Error(`Supplier not found or inactive: ${supplierName || supplierId || "—"}`), { status: 400 });

  const lines = [];
  const warnings = [];
  for (const it of items) {
    const qty = Math.max(1, parseInt(it.qty, 10) || 1);
    const med =
      (it.medicineId && supplier.medicines.find((m) => String(m._id) === String(it.medicineId))) ||
      supplier.medicines.find((m) => String(m.name).trim().toLowerCase() === String(it.medicineName || it.name || "").trim().toLowerCase());

    if (!med || !med.isAvailable) {
      warnings.push(`${it.medicineName || it.name}: not available with ${supplier.companyName}`);
      continue;
    }
    if (med.minOrderQuantity && qty < med.minOrderQuantity) {
      warnings.push(`${med.name}: minimum order quantity is ${med.minOrderQuantity}`);
    }
    if ((med.stock || 0) < qty) warnings.push(`${med.name}: supplier stock ${med.stock || 0}, ordered ${qty}`);

    const p = computePricing(med);
    const sch = parseScheme(med.scheme);
    const freeQty = sch ? Math.floor(qty / sch.buy) * sch.free : 0;
    const taxable = p.netRate * qty;
    lines.push({
      medicineName: med.name,
      genericName: med.genericName,
      category: med.category,
      strength: med.strength,
      orderedQty: qty + freeQty,
      pendingQty: qty + freeQty,
      ptr: p.netRate,
      mrp: p.mrp,
      scheme: med.scheme || "",
      amount: round2(taxable),
      _gst: round2(taxable * (p.gstPct / 100)),
      _gross: round2(p.supplierPrice * qty),
      _paidQty: qty,
      _freeQty: freeQty,
    });
  }

  if (!lines.length) throw Object.assign(new Error(warnings.join("; ") || "No valid items"), { status: 400 });

  const totalMRP = round2(lines.reduce((s, l) => s + l.mrp * l._paidQty, 0));
  const grossAmt = round2(lines.reduce((s, l) => s + l._gross, 0));
  const taxable = round2(lines.reduce((s, l) => s + l.amount, 0));
  const gstAmt = round2(lines.reduce((s, l) => s + l._gst, 0));
  const grandTotal = round2(taxable + gstAmt);

  if (supplier.minimumOrderValue && grandTotal < supplier.minimumOrderValue) {
    warnings.push(`${supplier.companyName}: minimum order value is ₹${supplier.minimumOrderValue}`);
  }

  const poNo = await nextLiveOrderNo(PO);
  const order = await PO.create({
    poNo,
    supplierId: supplier._id,
    supplier: supplier.companyName,
    items: lines.map(({ _gst, _gross, _paidQty, _freeQty, ...l }) => l),
    totalAmount: taxable,
    totalMRP,
    discountAmt: round2(grossAmt - taxable),
    gstAmt,
    grandTotal,
    totalOrderedQty: lines.reduce((s, l) => s + l.orderedQty, 0),
    status: "Pending",
    source: "live_rates_module",
    notes,
    createdBy: req.user?._id,
  });

  return { orderId: order.poNo, _id: order._id, supplier: supplier.companyName, grandTotal, warnings };
};

// ── POST /api/franchise/live-rates/place-order ──────────────────────────────
// Body: { supplierId, supplierName, items[], notes }
//   OR  { orders: [{ supplierId, supplierName, items[] }], notes }  (multi-supplier cart)
export const placeOrder = asyncHandler(async (req, res) => {
  const { orders, notes } = req.body;
  const groups = Array.isArray(orders) && orders.length ? orders : [req.body];

  if (!groups.some((g) => g?.items?.length)) {
    return res.status(400).json(new apiResponse(400, null, "Items required"));
  }
  const missing = groups.filter((g) => !g.supplierId);
  if (missing.length) {
    return res.status(400).json(new apiResponse(400, null, "Every cart item must have a supplier. Please choose a supplier for all items."));
  }

  const placed = [];
  const failed = [];
  for (const g of groups) {
    try {
      placed.push(await createLiveOrderForSupplier(req, { ...g, notes: g.notes || notes }));
    } catch (e) {
      failed.push({ supplier: g.supplierName || g.supplierId, reason: e.message });
    }
  }

  if (!placed.length) {
    return res.status(400).json(new apiResponse(400, { failed }, failed.map((f) => f.reason).join("; ")));
  }

  return res.status(201).json(
    new apiResponse(201, {
      orders: placed,
      failed,
      // backward compatibility with single-order callers
      orderId: placed[0].orderId,
      _id: placed[0]._id,
      grandTotal: round2(placed.reduce((s, o) => s + o.grandTotal, 0)),
    }, placed.length > 1 ? `${placed.length} orders placed (one per supplier)` : "Order placed successfully"),
  );
});

// ── POST /api/franchise/live-rates/purchase-cart (legacy alias) ─────────────
export const placeCartOrder = placeOrder;

// ── GET /api/franchise/live-rates/order-tracking/:orderId ───────────────────
const STATUS_STEPS = ["Pending", "Confirmed", "Packed", "In Transit", "Out for Delivery", "Delivered"];
const STATUS_ALIAS = {
  pending: "Pending", accepted: "Confirmed", Confirmed: "Confirmed", Packed: "Packed",
  dispatched: "In Transit", "In Transit": "In Transit", "Out for Delivery": "Out for Delivery",
  partially_received: "Delivered", received: "Delivered", completed: "Delivered", Delivered: "Delivered",
  Pending: "Pending", cancelled: "Cancelled", Cancelled: "Cancelled",
};

const formatOrder = (o) => {
  const status = STATUS_ALIAS[o.status] || o.status;
  const stepIdx = STATUS_STEPS.indexOf(status);
  return {
    _id: o._id,
    id: o.poNo,
    supplier: o.supplier,
    supplierId: o.supplierId,
    date: fmtDate(o.createdAt),
    items: o.items?.length || 0,
    itemList: (o.items || []).map((i) => ({ name: i.medicineName, qty: i.orderedQty, ptr: i.ptr, scheme: i.scheme, amount: i.amount })),
    total: o.totalMRP || o.totalAmount,
    discount: o.discountAmt || 0,
    gst: o.gstAmt || 0,
    amount: o.grandTotal || o.totalAmount,
    status,
    rawStatus: o.status,
    lastUpdate: fmtDate(o.updatedAt),
    trackingSteps:
      status === "Cancelled"
        ? [{ label: "Cancelled", done: true, active: true, date: fmtDate(o.updatedAt) }]
        : STATUS_STEPS.map((step, i) => ({
            label: step,
            done: i <= stepIdx,
            active: i === stepIdx,
            // Only real timestamps: created for step 0, last update for current step
            date: i === 0 ? fmtDate(o.createdAt) : i === stepIdx ? fmtDate(o.updatedAt) : i < stepIdx ? "Done" : "Awaiting",
          })),
  };
};

export const getOrderTracking = asyncHandler(async (req, res) => {
  const { orderId = "all" } = req.params;
  const { status = "", page = 1, limit = 50 } = req.query;
  const PO = getPurchaseOrderModel(req.db);

  if (orderId !== "all") {
    const or = [{ poNo: orderId }];
    if (mongoose.isValidObjectId(orderId)) or.push({ _id: orderId });
    const order = await PO.findOne({ source: "live_rates_module", $or: or }).lean();
    if (!order) return res.status(404).json(new apiResponse(404, null, "Order not found"));
    return res.status(200).json(new apiResponse(200, formatOrder(order), "Order tracking fetched"));
  }

  const filter = { source: "live_rates_module" };
  if (status) {
    const raw = Object.entries(STATUS_ALIAS).filter(([, v]) => v === status).map(([k]) => k);
    filter.status = { $in: raw.length ? raw : [status] };
  }
  const lim = Math.min(200, Number(limit) || 50);
  const [orders, total] = await Promise.all([
    PO.find(filter).sort({ createdAt: -1 }).skip((Number(page) - 1) * lim).limit(lim).lean(),
    PO.countDocuments(filter),
  ]);

  return res.status(200).json(new apiResponse(200, { orders: orders.map(formatOrder), total }, "All orders fetched"));
});

// ── GET /api/franchise/live-rates/purchase-cart ─────────────────────────────
// Cart lives in the browser (localStorage). Endpoint kept for compatibility.
export const getPurchaseCart = asyncHandler(async (req, res) => {
  return res.status(200).json(new apiResponse(200, { items: [], total: 0 }, "Cart fetched"));
});
