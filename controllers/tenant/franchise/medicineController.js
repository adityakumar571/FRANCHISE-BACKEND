/* eslint-disable */
import { getPagination, paginationMeta, paginateArray } from "../../../utils/pagination.js";
import fs from "fs";
import mongoose from "mongoose";
import { asyncHandler } from "../../../utils/asyncHandler.js";
import { apiResponse } from "../../../utils/apiResponse.js";
import { getMedicineModel } from "../../../models/tenant/franchise/Medicine.model.js";
import { getMedicineBatchModel } from "../../../models/tenant/franchise/MedicineBatch.model.js";
import { getRackModel } from "../../../models/tenant/franchise/Rack.model.js";
import { getCounterModel } from "../../../models/tenant/franchise/Counter.model.js";
import { getStockAdjustmentModel } from "../../../models/tenant/franchise/StockAdjustment.model.js";
import SupplierMaster from "../../../models/SupplierMaster.model.js";
import { escapeRegex } from '../../../utils/wholesalePricing.js';

// ── Counter + Rack auto-assign ────────────────────────────────────────────────
// Rule: if the user selected a counter/rack, use EXACTLY that. If nothing was
// selected, use the first existing Active counter + its rack.
// For a first-time franchise with no counter/rack at all, auto-create:
//   Counter → code MAIN (MAIN-1, MAIN-2... if MAIN is taken), name "Main Counter"
//   Rack    → code RACK-A (RACK-A-1... if taken), under that counter
// If rackId is an ObjectId it is looked up by _id, otherwise treated as a rack CODE
// and found/created (this is why the free-text rack in the bulk-upload form works).
const badReq = (msg) => { const e = new Error(msg); e.statusCode = 400; return e; };

const createRackWithCode = async (Rack, counterId, baseCode) => {
  for (let attempt = 0; attempt < 50; attempt++) {
    const code = attempt === 0 ? baseCode : `${baseCode}-${attempt}`;
    try {
      const rack = await Rack.create({
        counterId: new mongoose.Types.ObjectId(counterId),
        code, name: code,
        shelves: 5, rowsPerShelf: 3, columnsPerRow: 4, capacity: 200,
        status: 'Active', isActive: true,
      });
      return { rack: rack.toObject ? rack.toObject() : rack, created: true };
    } catch (err) {
      if (err.code !== 11000) throw err; // duplicate code → next try
    }
  }
  return { rack: await Rack.findOne({ code: baseCode }).lean(), created: false };
};

export const ensureCounterAndRack = async (db, { counterId = null, rackId = null } = {}) => {
  const Counter = getCounterModel(db);
  const Rack = getRackModel(db);
  let createdCounter = false;
  let createdRack = false;
  let counter = null;

  const activeQ = { isActive: { $ne: false }, status: { $ne: 'Inactive' } };

  // ── Counter resolve ──
  if (counterId) {
    if (!mongoose.Types.ObjectId.isValid(counterId)) throw badReq('Invalid counterId');
    counter = await Counter.findById(counterId).lean();
    if (!counter) throw badReq('Counter not found');
  } else {
    counter = await Counter.findOne(activeQ).sort({ createdAt: 1, code: 1 }).lean();
    if (!counter) {
      for (let attempt = 0; attempt < 50 && !counter; attempt++) {
        const code = attempt === 0 ? 'MAIN' : `MAIN-${attempt}`;
        try {
          const c = await Counter.create({
            code, name: 'Main Counter', location: 'Main Store',
            description: 'Auto-created on first medicine upload',
            status: 'Active', isActive: true,
          });
          counter = c.toObject ? c.toObject() : c;
          createdCounter = true;
        } catch (err) {
          if (err.code !== 11000) throw err; // duplicate code → next try
        }
      }
      if (!counter) counter = await Counter.findOne({ code: 'MAIN' }).lean();
    }
  }
  if (!counter) throw badReq('Could not resolve a counter for this franchise');

  // ── Rack resolve ──
  let rack = null;
  const rackInput = rackId ? String(rackId).trim() : '';
  if (rackInput) {
    if (/^[0-9a-fA-F]{24}$/.test(rackInput)) {
      rack = await Rack.findById(rackInput).lean();
      if (!rack) throw badReq('Rack not found');
    } else {
      const code = rackInput.toUpperCase();
      rack = await Rack.findOne({ code }).lean();
      if (!rack) {
        const made = await createRackWithCode(Rack, counter._id, code);
        rack = made.rack; createdRack = made.created;
      }
    }
  } else {
    rack = await Rack.findOne({ ...activeQ, counterId: counter._id })
      .sort({ createdAt: 1, code: 1 }).lean();
    if (!rack) {
      const made = await createRackWithCode(Rack, counter._id, 'RACK-A');
      rack = made.rack; createdRack = made.created;
    }
  }
  if (!rack) throw badReq('Could not resolve a rack for this franchise');

  const rackLocation = {
    rackId: rack.code, shelf: 1, row: 'A', column: 1,
    position: `${rack.code}-1-A-1`,
  };
  return {
    counter, rack,
    counterId: counter._id,
    createdCounter, createdRack,
    rackLocation,
    assignment: {
      counterId: counter._id, counterCode: counter.code, counterName: counter.name,
      rackId: rack._id, rackCode: rack.code, rackName: rack.name,
      createdCounter, createdRack,
    },
  };
};

// ── Medicine slot (rack position) allocation ────────────────────────────────
// Rule: 1 medicine = 1 slot (position, e.g. RACK-A-2-B-3).
//   - Same medicine (name + strength + packSize match) → keeps its OLD slot
//   - New / different medicine → gets the next EMPTY slot (no duplicate positions)
//   - When all slots of a rack are full → the next rack under the same counter
//     (RACK-B, RACK-C...) is auto-created and its slots are used
const clampInt = (v, min, max, dflt) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : dflt;
};

const positionOfLocation = (loc) =>
  loc?.position ||
  (loc?.rackId && loc.shelf && loc.row && loc.column
    ? `${loc.rackId}-${loc.shelf}-${loc.row}-${loc.column}`
    : null);

const rackSlotPositions = (rack = {}) => {
  const shelves = clampInt(rack.shelves, 1, 20, 5);
  const rows = clampInt(rack.rowsPerShelf, 1, 26, 3);
  const cols = clampInt(rack.columnsPerRow, 1, 50, 4);
  const out = [];
  for (let s = 1; s <= shelves; s++)
    for (let r = 0; r < rows; r++)
      for (let c = 1; c <= cols; c++) {
        const row = String.fromCharCode(65 + r);
        out.push({ shelf: s, row, column: c, position: `${rack.code}-${s}-${row}-${c}` });
      }
  return out;
};

export const createNextRackForCounter = async (db, counterId, template = null) => {
  const Rack = getRackModel(db);
  const used = new Set(
    (await Rack.find().select('code').lean()).map((r) => String(r.code || '').toUpperCase())
  );
  const candidates = [];
  for (let i = 0; i < 26; i++) candidates.push(`RACK-${String.fromCharCode(65 + i)}`);
  for (let n = 1; n <= 99; n++) candidates.push(`RACK-A${n}`, `RACK-${n}`);

  for (const code of candidates) {
    if (used.has(code)) continue;
    try {
      const rack = await Rack.create({
        counterId: new mongoose.Types.ObjectId(counterId),
        code, name: code,
        shelves: template?.shelves || 5,
        rowsPerShelf: template?.rowsPerShelf || 3,
        columnsPerRow: template?.columnsPerRow || 4,
        capacity: template?.capacity || 200,
        status: 'Active', isActive: true,
      });
      return rack.toObject ? rack.toObject() : rack;
    } catch (err) {
      if (err.code !== 11000) throw err; // code clash → try the next candidate
    }
  }
  throw new Error('Could not create a new rack (all rack codes in use)');
};

// Standalone allocator (for creating a single medicine). Bulk upload uses its own
// in-memory version so it does not hit the DB for every row.
export const allocateMedicineSlot = async (db, { counterId, preferredRackId = null } = {}) => {
  const Rack = getRackModel(db);
  const Medicine = getMedicineModel(db);
  const activeQ = { isActive: { $ne: false }, status: { $ne: 'Inactive' } };

  let racks = await Rack.find({ ...activeQ, counterId: new mongoose.Types.ObjectId(counterId) })
    .sort({ createdAt: 1, code: 1 }).lean();

  if (preferredRackId) {
    const pref = racks.find(
      (r) => String(r._id) === String(preferredRackId) ||
        String(r.code).toUpperCase() === String(preferredRackId).toUpperCase()
    );
    if (pref) racks = [pref, ...racks.filter((r) => r !== pref)];
  }

  const occupied = new Map(); // rackCode -> Set(position)
  const existing = await Medicine.find({ 'rackLocation.rackId': { $exists: true, $ne: null } })
    .select('rackLocation').lean();
  for (const m of existing) {
    const pos = positionOfLocation(m.rackLocation);
    if (!pos) continue;
    const code = m.rackLocation.rackId;
    if (!occupied.has(code)) occupied.set(code, new Set());
    occupied.get(code).add(pos);
  }

  let createdRack = false;
  for (let idx = 0; ; idx++) {
    if (idx >= racks.length) {
      racks.push(await createNextRackForCounter(db, counterId, racks[racks.length - 1] || null));
      createdRack = true;
    }
    const rack = racks[idx];
    const taken = occupied.get(rack.code) || new Set();
    const slot = rackSlotPositions(rack).find((s) => !taken.has(s.position));
    if (slot) {
      return {
        rack, createdRack,
        rackLocation: { rackId: rack.code, ...slot },
      };
    }
  }
};

// ── GET /api/franchise/medicines?search=&category=&formulation=&company=&status=&page=&limit=&withLocation=
export const getMedicines = asyncHandler(async (req, res) => {
  // Defensive check for req.db
  if (!req.db) {
    console.error("❌ req.db is undefined in getMedicines");
    return res
      .status(500)
      .json(new apiResponse(500, null, "Database connection not initialized"));
  }

  const {
    search = "",
    category = "",
    formulation = "",
    company = "",
    status = "",
    page = 1,
    limit = 20,
    withLocation = false,
    rackId = "",
    stockStatus = "",
    expiry = "",
    sort = "",
  } = req.query;

  console.log("📋 [GET /api/franchise/medicines] Called with params:", {
    search,
    category,
    formulation,
    company,
    status,
    page,
    limit,
  });
  const Medicine = getMedicineModel(req.db);

  const filter = {
    isActive:
      status !== "Inactive" ? (status === "Active" ? true : undefined) : false,
  };
  if (filter.isActive === undefined) delete filter.isActive;
  if (search)
    filter.$or = [
      { name: new RegExp(escapeRegex(search), "i") },
      { salt: new RegExp(escapeRegex(search), "i") },
      { genericName: new RegExp(escapeRegex(search), "i") },
    ];
  if (category) filter.category = new RegExp(category, "i");
  if (formulation) filter.formulation = new RegExp(formulation, "i");
  if (company) filter.company = new RegExp(company, "i");
  if (rackId) filter["rackLocation.rackId"] = rackId;
  if (status === "Low Stock") {
    delete filter.isActive;
    filter.isActive = true;
    filter.$expr = { $lte: ["$currentStock", "$reorderLevel"] };
    filter.currentStock = { $gt: 0 };
  }
  // stock-level filter used by the Products page
  if (stockStatus === "Out of Stock") filter.currentStock = { $lte: 0 };
  if (stockStatus === "Low Stock") {
    filter.currentStock = { $gt: 0 };
    filter.$expr = { $lte: ["$currentStock", "$reorderLevel"] };
  }
  if (stockStatus === "In Stock") filter.$expr = { $gt: ["$currentStock", "$reorderLevel"] };
  // everything at/below its reorder level (incl. out of stock); missing reorderLevel counts as 10
  const reorderExpr = { $lte: [{ $ifNull: ["$currentStock", 0] }, { $ifNull: ["$reorderLevel", 10] }] };
  if (stockStatus === "Reorder") {
    filter.isActive = true;
    filter.$expr = reorderExpr;
  }
  // batch-expiry filter used by the unified inventory page (60-day window)
  const nowTs = new Date();
  const in60 = new Date(nowTs.getTime() + 60 * 86400000);
  if (expiry === "near") filter.batches = { $elemMatch: { expiryDate: { $gt: nowTs, $lte: in60 } } };
  if (expiry === "expired") filter.batches = { $elemMatch: { expiryDate: { $lte: nowTs } } };

  const skip = (Number(page) - 1) * Number(limit);
  const Counter = getCounterModel(req.db);

  console.log("🔍 [getMedicines] Filter object:", filter);

  const [meds, total] = await Promise.all([
    Medicine.find(filter)
      .sort(sort === "stockAsc" ? { currentStock: 1, _id: 1 } : { createdAt: -1 })
      .skip(skip)
      .limit(Number(limit))
      .lean(),
    Medicine.countDocuments(filter),
  ]);

  console.log("✅ [getMedicines] Query result:", {
    returned: meds.length,
    total: total,
    skip: skip,
    limit: Number(limit),
  });

  // Get unique category, formulation, company values from medicines (they will be names now)
  const allMeds = await Medicine.find({ isActive: true })
    .select("category formulation company")
    .lean();
  // (keeping these for backward compatibility, but will be overridden in response)

  const totalMeds = await Medicine.countDocuments({});
  const activeMeds = await Medicine.countDocuments({ isActive: true });
  const inactiveMeds = await Medicine.countDocuments({ isActive: false });
  const lowStock = await Medicine.countDocuments({
    $expr: { $lte: ["$currentStock", "$reorderLevel"] },
    currentStock: { $gt: 0 },
    isActive: true,
  });

  // Get category and company names from SupplierMaster for mapping IDs to names
  const categoryLookup = {};
  const companyLookup = {};
  const formulationLookup = {}; 
  const counterLookup = {}; // ← Fetch full counter objects

  try {
    const masters = await SupplierMaster.find({ isActive: true }).lean();
    masters.forEach((m) => {
      if (m.type === "category") categoryLookup[m._id.toString()] = m.name;
      if (m.type === "company") companyLookup[m._id.toString()] = m.name;
      if (m.type === "formulation") {
        // Store full object for formulation - lookup by BOTH ID and name
        const formulationObj = {
          _id: m._id.toString(),
          name: m.name,
          type: m.type,
        };
        formulationLookup[m._id.toString()] = formulationObj;
        formulationLookup[m.name] = formulationObj;
      }
    });
  } catch (e) {
    console.log("Master lookup failed:", e.message);
  }

  // Lookup counter objects
  try {
    const counters = await Counter.find({ isActive: true }).lean();
    counters.forEach((c) => {
      counterLookup[c._id.toString()] = {
        _id: c._id,
        name: c.name,
        code: c.code,
        isActive: c.isActive,
      };
    });
  } catch (e) {
    console.log("Counter lookup failed:", e.message);
  }

  const result = meds.map((m) => {
    // Map IDs to names if available, otherwise use as-is
    let categoryName = categoryLookup[String(m.category)] || m.category;
    let companyName = companyLookup[String(m.company)] || m.company;

    // Get full formulation object - try by ID first, then by name
    let formulationObj = formulationLookup[String(m.formulation)] ||
      formulationLookup[m.formulation] || {
        _id: m.formulation,
        name: m.formulation,
        type: "formulation",
      };

    // Get full counter object
    let counterObj = counterLookup[String(m.counterId)] || {
      _id: m.counterId,
      name: m.counterId,
      code: m.counterId,
      isActive: true,
    };

    const enriched = {
      _id: m._id,
      name: m.name,
      salt: m.salt,
      genericName: m.genericName,
      strength: m.strength,
      formulation: formulationObj,
      category: categoryName,
      company: companyName,
      packSize: m.packSize,
      mrp: m.mrp,
      purchasePrice: m.purchasePrice,
      gstPercent: m.gstPercent,
      currentStock: m.currentStock,
      reorderLevel: m.reorderLevel,
      sku: m.sku,
      barcode: m.barcode,
      imageUrl: m.imageUrl,
      batches: m.batches || [],
      counterId: counterObj,
      counterName: counterObj?.name || counterObj?.code || "—",
      rackLabel: m.rackLocation?.position || "—",
      rackLocation: m.rackLocation,
      isActive: m.isActive,
      stock: m.currentStock,
      status:
        m.currentStock <= 0
          ? "Out of Stock"
          : m.currentStock <= m.reorderLevel
            ? "Low Stock"
            : "In Stock",
    };

    return enriched;
  });

  console.log("📦 [getMedicines] Result array built:", {
    count: result.length,
    firstRecord: result[0]?.name,
  });

  // ← Only include categories/formulations/companies + KPI if specifically requested (e.g., for AddMedicine)
  const response = {
    medicines: result,
    total,
    ...(stockStatus === "Reorder" ? { reorderKpi: await (async () => {
      const [k] = await Medicine.aggregate([
        { $match: { isActive: true, $expr: reorderExpr } },
        { $project: { s: { $ifNull: ["$currentStock", 0] }, r: { $ifNull: ["$reorderLevel", 10] } } },
        { $group: {
          _id: null,
          total: { $sum: 1 },
          outOfStock: { $sum: { $cond: [{ $lte: ["$s", 0] }, 1, 0] } },
          critical: { $sum: { $cond: [{ $and: [{ $gt: ["$s", 0] }, { $lte: ["$s", { $ceil: { $divide: ["$r", 2] } }] }] }, 1, 0] } },
        } },
      ]);
      return { total: k?.total || 0, outOfStock: k?.outOfStock || 0, critical: k?.critical || 0, low: (k?.total || 0) - (k?.outOfStock || 0) - (k?.critical || 0) };
    })() } : {}),
    totalPages: Math.max(1, Math.ceil(total / Number(limit))),
    currentPage: Number(page),
  };

  // Only add categories/formulations/companies if not layout request
  if (!req.query.layout) {
    const [nearExpiryCount, expiredCount, valueAgg] = await Promise.all([
      Medicine.countDocuments({ isActive: true, batches: { $elemMatch: { expiryDate: { $gt: nowTs, $lte: in60 } } } }),
      Medicine.countDocuments({ isActive: true, batches: { $elemMatch: { expiryDate: { $lte: nowTs } } } }),
      Medicine.aggregate([
        { $match: { isActive: true } },
        { $group: { _id: null, v: { $sum: { $multiply: [{ $ifNull: ["$currentStock", 0] }, { $ifNull: ["$mrp", 0] }] } } } },
      ]),
    ]);
    response.kpi = {
      totalMeds, activeMeds, inactiveMeds, lowStock,
      nearExpiry: nearExpiryCount,
      expired: expiredCount,
      stockValue: valueAgg[0]?.v || 0,
    };

    // Build unique dropdowns from masters (not from medicines)
    const uniqueCategories = new Set();
    const uniqueFormulations = new Set();
    const uniqueCompanies = new Set();

    try {
      const allMasters = await SupplierMaster.find({ isActive: true }).lean();
      allMasters.forEach((m) => {
        if (m.type === "category") uniqueCategories.add(m.name);
        if (m.type === "formulation") uniqueFormulations.add(m.name);
        if (m.type === "company") uniqueCompanies.add(m.name);
      });
    } catch (e) {
      console.log("Dropdown fetch failed:", e.message);
    }

    // Also add formulations from actual medicine records (in case they're stored as names/IDs not in masters)
    try {
      const allMeds = await Medicine.find({ isActive: true })
        .select("formulation")
        .lean();
      allMeds.forEach((m) => {
        if (m.formulation) {
          uniqueFormulations.add(m.formulation);
        }
      });
    } catch (e) {
      console.log("Medicine formulation fetch failed:", e.message);
    }

    response.categories = [
      "All Categories",
      ...Array.from(uniqueCategories).sort(),
    ];
    response.formulations = [
      "All Formulations",
      ...Array.from(uniqueFormulations).sort(),
    ];
    response.companies = [
      "All Companies",
      ...Array.from(uniqueCompanies).sort(),
    ];
  }

  console.log("📤 [getMedicines] Sending response:", {
    medicinesCount: result.length,
    total: total,
    totalPages: Math.ceil(total / Number(limit)),
    kpi: response.kpi,
  });

  return res
    .status(200)
    .json(new apiResponse(200, response, "Medicines fetched"));
});

// ── POST /api/franchise/medicines
export const createMedicine = asyncHandler(async (req, res) => {
  const Medicine = getMedicineModel(req.db);
  const Rack = getRackModel(req.db);

  // Validate required fields
  if (!req.body.name || !req.body.salt || !req.body.mrp) {
    return res
      .status(400)
      .json(new apiResponse(400, null, "Name, Salt, and MRP are required"));
  }

  // NOTE: Batches are now optional - they can be added via GRN / Quick Stock Entry
  // If batches provided, they will be created; otherwise medicine will be created with empty batches
  const batches = req.body.batches || [];

  // Validate counter & rack - simplified approach
  // Frontend sends: { counterId, rackId } OR { rackLocation: { rackId, shelf, row, column } }
  // If no counter/rack is sent, ensureCounterAndRack() uses the existing ones,
  // and for a first-time franchise auto-creates a MAIN counter + RACK-A.
  let rackLocation = req.body.rackLocation;
  let ensuredAssignment = null;

  if (!rackLocation) {
    let ensured;
    try {
      ensured = await ensureCounterAndRack(req.db, {
        counterId: req.body.counterId || null,
        rackId: req.body.rackId || null,
      });
    } catch (err) {
      return res
        .status(err.statusCode || 400)
        .json(new apiResponse(err.statusCode || 400, null, err.message));
    }
    req.body.counterId = ensured.counterId;
    ensuredAssignment = ensured.assignment;
    // not a fixed "1-A-1" — take the rack's next empty slot (a new rack if it is full)
    const allocated = await allocateMedicineSlot(req.db, {
      counterId: ensured.counterId,
      preferredRackId: ensured.rack._id,
    });
    rackLocation = allocated.rackLocation;
    ensuredAssignment.rackCode = allocated.rack.code;
    ensuredAssignment.racksUsed = [allocated.rack.code];
    if (allocated.createdRack) ensuredAssignment.createdRack = true;

    console.log(
      "🔧 [createMedicine] Counter/Rack assigned:",
      ensuredAssignment,
      "rackLocation:",
      rackLocation,
    );
  } else if (rackLocation && !rackLocation.position) {
    // If rackLocation provided but position missing, generate it
    const { rackId, shelf, row, column } = rackLocation;
    if (rackId && shelf && row && column) {
      rackLocation.position = `${rackId}-${shelf}-${row}-${column}`;
    }
  }

  // ── Duplicate check: same name + strength + pack size already exists → don't create again
  {
    const { medicineKey } = await import("../../../utils/bulkUploadJobs.js");
    const key = medicineKey(req.body);
    const sameName = await Medicine.find({ name: new RegExp(`^\\s*${escapeRegex(String(req.body.name).trim())}\\s*$`, "i") })
      .select("_id name strength packSize").lean();
    const dup = sameName.find((m) => medicineKey(m) === key);
    if (dup) {
      return res.status(409).json(new apiResponse(409, { existingId: dup._id },
        `"${dup.name}"${dup.strength ? ` ${dup.strength}` : ""}${dup.packSize ? ` (${dup.packSize})` : ""} already exists — add stock to it instead of creating again`));
    }
  }

  // Check if barcode already exists (if provided)
  if (req.body.barcode) {
    const existing = await Medicine.findOne({ barcode: req.body.barcode });
    if (existing) {
      return res
        .status(400)
        .json(new apiResponse(400, null, "Barcode already exists"));
    }
  }

  // Create medicine with batches
  // NOTE: category and medicalSystem now come as hardcoded string values, not IDs
  const med = await Medicine.create({
    name: req.body.name,
    salt: req.body.salt,
    brand: req.body.brand || "",
    genericName: req.body.genericName || "",
    category: req.body.category || "", // Hardcoded string value
    medical_system: req.body.medicalSystem || "", // Hardcoded string value
    formulation: req.body.formulation || "", // Not used in form, but kept for compatibility
    company: req.body.company || "",
    strength: req.body.strength || "",
    packSize: req.body.packSize || "",
    mrp: req.body.mrp,
    purchasePrice: req.body.purchasePrice || 0,
    gstPercent: req.body.gstPercent ?? 12, // 0% is valid
    reorderLevel: req.body.reorderLevel || 20,
    barcode: req.body.barcode || "",
    imageUrl: req.body.imageUrl || "",
    sku: req.body.sku || "",
    counterId: req.body.counterId,
    rackLocation,
    batches: batches,
    isBatchTracked: true,
    createdBy: req.user?._id,
  });

  console.log(
    "✅ Medicine created:",
    med.name,
    "Counter:",
    req.body.counterId,
    "Rack:",
    req.body.rackId,
    "Location:",
    rackLocation.position,
    "Image:",
    med.imageUrl,
  );

  return res.status(201).json(
    new apiResponse(
      201,
      {
        _id: med._id,
        name: med.name,
        barcode: med.barcode,
        imageUrl: med.imageUrl, // ← ADD THIS
        counterId: med.counterId,
        rackLocation: med.rackLocation,
        assignment: ensuredAssignment,
        currentStock: med.currentStock,
        batches: med.batches,
      },
      "Medicine created successfully",
    ),
  );
});

// Billing reads the MRP from the batches, so an MRP edit has to reach them too.
// Batches that carried the old medicine MRP follow it automatically. Batches with a
// different MRP (e.g. from another GRN) change only when `all` is true.
// Updates both stores: the MedicineBatch collection and the embedded Medicine.batches[].
const syncBatchMrp = async (db, medicineId, { oldMrp, newMrp, all }) => {
  if (!all && oldMrp === newMrp) return 0;
  const Medicine = getMedicineModel(db);
  const MedicineBatch = getMedicineBatchModel(db);
  const match = all ? { $ne: newMrp } : oldMrp;

  const result = await MedicineBatch.updateMany(
    { medicineId, mrp: match },
    { $set: { mrp: newMrp } },
  );
  await Medicine.updateOne(
    { _id: medicineId, "batches.0": { $exists: true } },
    { $set: { "batches.$[b].mrp": newMrp } },
    { arrayFilters: [{ "b.mrp": match }] },
  );
  return result.modifiedCount;
};

// ── PUT /api/franchise/medicines/:id
// Pass syncBatchMrp: true to set the medicine MRP on every batch.
export const updateMedicine = asyncHandler(async (req, res) => {
  const Medicine = getMedicineModel(req.db);
  const { syncBatchMrp: syncAll, ...updates } = req.body;
  const before = await Medicine.findById(req.params.id).select("mrp gstPercent").lean();
  let med = before && await Medicine.findByIdAndUpdate(req.params.id, updates, {
    new: true,
    runValidators: true,
  });
  if (!med)
    return res
      .status(404)
      .json(new apiResponse(404, null, "Medicine not found"));

  if (updates.mrp !== undefined && med.mrp > 0) {
    await syncBatchMrp(req.db, med._id, {
      oldMrp: before.mrp,
      newMrp: med.mrp,
      all: syncAll === true,
    });
    med = await Medicine.findById(med._id);
  }

  // Batches from Excel hold a copy of the medicine GST%, which billing prefers when
  // a batch is picked. Batches with a different GST% are left alone; 0 already means
  // "use the medicine's GST%".
  if (updates.gstPercent !== undefined && before.gstPercent > 0 && med.gstPercent !== before.gstPercent) {
    await getMedicineBatchModel(req.db).updateMany(
      { medicineId: med._id, gst: before.gstPercent },
      { $set: { gst: med.gstPercent } },
    );
  }
  return res.status(200).json(new apiResponse(200, med, "Medicine updated"));
});

// ── GET /api/franchise/medicines/:id
export const getMedicineById = asyncHandler(async (req, res) => {
  const Medicine = getMedicineModel(req.db);
  const Counter = getCounterModel(req.db);

  const med = await Medicine.findById(req.params.id).lean();
  if (!med)
    return res
      .status(404)
      .json(new apiResponse(404, null, "Medicine not found"));

  // Lookup counter objects
  const counterLookup = {};
  try {
    const counters = await Counter.find({ isActive: true }).lean();
    counters.forEach((c) => {
      counterLookup[c._id.toString()] = {
        _id: c._id,
        name: c.name,
        code: c.code,
        isActive: c.isActive,
      };
    });
  } catch (e) {
    console.log("Counter lookup failed:", e.message);
  }

  // Return medicine with counter lookup only (category and medicalSystem are now strings)
  const enrichedMed = {
    ...med,
    counterId: counterLookup[String(med.counterId)] || {
      _id: med.counterId,
      name: med.counterId,
      code: med.counterId,
    },
  };

  return res
    .status(200)
    .json(new apiResponse(200, enrichedMed, "Medicine fetched"));
});

// ── PATCH /api/franchise/medicines/:id/status
export const toggleMedicineStatus = asyncHandler(async (req, res) => {
  const Medicine = getMedicineModel(req.db);
  const med = await Medicine.findById(req.params.id);
  if (!med)
    return res.status(404).json(new apiResponse(404, null, "Not found"));
  med.isActive = !med.isActive;
  await med.save();
  return res
    .status(200)
    .json(
      new apiResponse(
        200,
        { isActive: med.isActive },
        `Medicine ${med.isActive ? "activated" : "deactivated"}`,
      ),
    );
});

// ── GET /api/franchise/medicines/:id/batches
export const getMedicineBatches = asyncHandler(async (req, res) => {
  const MedicineBatch = getMedicineBatchModel(req.db);
  const batches = await MedicineBatch.find({
    medicineId: req.params.id,
    isActive: true,
  })
    .sort({ expiryDate: 1 })
    .lean();
  const now = new Date();
  const result = batches.map((b) => ({
    _id: b._id,
    batchNo: b.batchNo,
    expiryDate: new Date(b.expiryDate).toLocaleDateString("en-IN"),
    qty: b.qty,
    purchasePrice: b.purchasePrice,
    mrp: b.mrp,
    rackLabel: b.rackLabel,
    daysLeft: Math.ceil((new Date(b.expiryDate) - now) / 86400000),
  }));
  return res.status(200).json(new apiResponse(200, result, "Batches fetched"));
});

// ── GET /api/franchise/medicines/:id/alternatives
export const getAlternatives = asyncHandler(async (req, res) => {
  const Medicine = getMedicineModel(req.db);
  const med = await Medicine.findById(req.params.id).lean();
  if (!med)
    return res.status(404).json(new apiResponse(404, null, "Not found"));
  const alts = await Medicine.find({
    salt: med.salt,
    _id: { $ne: med._id },
    isActive: true,
  })
    .limit(10)
    .lean();
  return res
    .status(200)
    .json(new apiResponse(200, alts, "Alternatives fetched"));
});

// ── GET /api/franchise/medicines/:id/barcode
export const getMedicineBarcode = asyncHandler(async (req, res) => {
  const Medicine = getMedicineModel(req.db);
  const med = await Medicine.findById(req.params.id).lean();
  if (!med)
    return res.status(404).json(new apiResponse(404, null, "Not found"));
  return res.status(200).json(
    new apiResponse(
      200,
      {
        barcode: med.barcode || `MED${String(med._id).slice(-8).toUpperCase()}`,
        name: med.name,
        mrp: med.mrp,
        packSize: med.packSize,
      },
      "Barcode data fetched",
    ),
  );
});

// ── GET /api/franchise/generic-mapping?salt=
export const getGenericMapping = asyncHandler(async (req, res) => {
  const { salt = "" } = req.query;
  const Medicine = getMedicineModel(req.db);
  const meds = await Medicine.find({
    salt: new RegExp(salt, "i"),
    isActive: true,
  }).lean();
  const salts = [...new Set(meds.map((m) => m.salt).filter(Boolean))];
  return res.status(200).json(
    new apiResponse(
      200,
      {
        salt: salt || "All",
        medicines: meds.map((m) => ({
          _id: m._id,
          name: m.name,
          salt: m.salt,
          company: m.company,
          mrp: m.mrp,
        })),
        uniqueSalts: salts,
      },
      "Generic mapping fetched",
    ),
  );
});

// ── GET /api/franchise/rack-management
export const getRackManagement = asyncHandler(async (req, res) => {
  const Medicine = getMedicineModel(req.db);
  const Rack = getRackModel(req.db);
  const { search = "" } = req.query;
  const filter = { isActive: true };
  if (search) {
    const rx = new RegExp(escapeRegex(search), "i");
    filter.$or = [{ name: rx }, { code: rx }, { warehouse: rx }];
  }

  // Paginates only when ?page= is sent
  const pg = getPagination(req.query);
  let q = Rack.find(filter).sort({ code: 1 });
  if (pg.enabled) q = q.skip(pg.skip).limit(pg.limit);
  const [racks, total] = await Promise.all([
    q.lean(),
    pg.enabled ? Rack.countDocuments(filter) : null,
  ]);

  // One query for all medicines on these racks instead of one per rack
  const meds = await Medicine.find({
    "rackLocation.rackId": { $in: racks.map((r) => r.code) },
    isActive: true,
  })
    .select("name currentStock rackLocation.rackId")
    .lean();
  const byRack = {};
  meds.forEach((m) => {
    const key = m.rackLocation?.rackId;
    (byRack[key] = byRack[key] || []).push({ _id: m._id, name: m.name, stock: m.currentStock });
  });

  const result = racks.map((rack) => ({ ...rack, medicines: byRack[rack.code] || [] }));
  return res.status(200).json({
    ...new apiResponse(200, result, "Rack management fetched"),
    pagination: paginationMeta(pg, total ?? result.length),
  });
});

// ── PUT /api/franchise/rack-management/:rackId — assign medicine to rack
export const assignMedicineRack = asyncHandler(async (req, res) => {
  const { medicineId, rackLocation } = req.body;
  const Medicine = getMedicineModel(req.db);

  // Validate rackLocation structure
  if (!rackLocation || !rackLocation.rackId) {
    return res
      .status(400)
      .json(new apiResponse(400, null, "Valid rackLocation object required"));
  }

  // Update medicine with rackLocation object (not rackLabel string)
  await Medicine.findByIdAndUpdate(medicineId, { rackLocation });
  return res
    .status(200)
    .json(new apiResponse(200, { medicineId, rackLocation }, "Rack assigned"));
});

// ── GET /api/franchise/medicines/meta
// Return distinct categories, formulations, companies for dropdowns
export const getMedicineMeta = asyncHandler(async (req, res) => {
  const Medicine = getMedicineModel(req.db);
  const [categories, formulations, companies] = await Promise.all([
    Medicine.distinct("category"),
    Medicine.distinct("formulation"),
    Medicine.distinct("company"),
  ]);
  return res.status(200).json(
    new apiResponse(
      200,
      {
        categories: categories.filter(Boolean).sort(),
        formulations: formulations.filter(Boolean).sort(),
        companies: companies.filter(Boolean).sort(),
      },
      "Meta fetched",
    ),
  );
});

// ── GET /api/franchise/medicines/:id/generic
export const getMedicineGenericMapping = asyncHandler(async (req, res) => {
  const Medicine = getMedicineModel(req.db);
  const med = await Medicine.findById(req.params.id).lean();
  if (!med)
    return res.status(404).json(new apiResponse(404, null, "Not found"));
  // Find all medicines with same salt/genericName
  const generics = await Medicine.find({
    $or: [
      { salt: med.salt, salt: { $exists: true, $ne: "" } },
      { genericName: med.genericName, genericName: { $exists: true, $ne: "" } },
    ],
    _id: { $ne: med._id },
    isActive: true,
  })
    .select("name company mrp formulation salt genericName currentStock")
    .lean();
  return res
    .status(200)
    .json(
      new apiResponse(
        200,
        { medicine: med, generics },
        "Generic mapping fetched",
      ),
    );
});

// ── DELETE /api/franchise/medicines/:id/generic/:brandId
// Not applicable as generics are computed — return success
export const deleteGenericMapping = asyncHandler(async (req, res) => {
  return res
    .status(200)
    .json(new apiResponse(200, null, "Generic mapping removed"));
});

// ── DELETE /api/franchise/medicines/:id/alternatives/:altId
export const deleteAlternative = asyncHandler(async (req, res) => {
  const Medicine = getMedicineModel(req.db);
  const med = await Medicine.findById(req.params.id);
  if (!med)
    return res.status(404).json(new apiResponse(404, null, "Not found"));
  // Remove altId from alternatives array if it exists
  if (Array.isArray(med.alternatives)) {
    med.alternatives = med.alternatives.filter(
      (a) => String(a) !== req.params.altId,
    );
    await med.save();
  }
  return res
    .status(200)
    .json(new apiResponse(200, null, "Alternative removed"));
});

// ── GET /api/franchise/medicines/:id/images
export const getMedicineImages = asyncHandler(async (req, res) => {
  const Medicine = getMedicineModel(req.db);
  const med = await Medicine.findById(req.params.id).select("images").lean();
  if (!med)
    return res.status(404).json(new apiResponse(404, null, "Not found"));
  return res
    .status(200)
    .json(new apiResponse(200, { images: med.images || [] }, "Images fetched"));
});

// ── POST /api/franchise/medicines/:id/images  (multipart)
export const uploadMedicineImage = asyncHandler(async (req, res) => {
  const Medicine = getMedicineModel(req.db);
  const med = await Medicine.findById(req.params.id);
  if (!med)
    return res
      .status(404)
      .json(new apiResponse(404, null, "Medicine not found"));

  // If URL is provided directly (already uploaded)
  if (req.body.url) {
    if (!Array.isArray(med.images)) med.images = [];
    const img = {
      url: req.body.url,
      role: req.body.role || "primary",
      isPrimary: med.images.length === 0,
      createdAt: new Date(),
    };
    med.images.push(img);
    await med.save();
    return res.status(201).json(new apiResponse(201, img, "Image added"));
  }

  // Expect multer file upload
  if (!req.file) {
    return res
      .status(400)
      .json(new apiResponse(400, null, "Image file required"));
  }

  // Store file path - will integrate Cloudinary next
  const imageUrl = `/uploads/medicines/${req.file.filename}`;

  if (!Array.isArray(med.images)) med.images = [];

  // Push only URL string (schema expects [String])
  med.images.push(imageUrl);

  // Set as primary image if it's the first one
  if (!med.imageUrl) {
    med.imageUrl = imageUrl;
  }

  await med.save();

  // Return metadata for frontend
  const responseData = {
    url: imageUrl,
    isPrimary: med.imageUrl === imageUrl,
    filename: req.file.filename,
    originalName: req.file.originalname,
    mimetype: req.file.mimetype,
    size: req.file.size,
    createdAt: new Date(),
  };

  return res
    .status(201)
    .json(new apiResponse(201, responseData, "Image uploaded successfully"));
});

// ── DELETE /api/franchise/medicines/:id/images/:imageId
export const deleteMedicineImage = asyncHandler(async (req, res) => {
  const Medicine = getMedicineModel(req.db);
  const med = await Medicine.findById(req.params.id);
  if (!med)
    return res.status(404).json(new apiResponse(404, null, "Not found"));

  if (Array.isArray(med.images)) {
    // imageId is the URL or index
    const imageUrl = decodeURIComponent(req.params.imageId);
    const initialLength = med.images.length;
    med.images = med.images.filter((img) => img !== imageUrl);

    // If primary image was deleted, set new primary
    if (med.imageUrl === imageUrl && med.images.length > 0) {
      med.imageUrl = med.images[0];
    }

    await med.save();

    if (med.images.length < initialLength) {
      return res.status(200).json(new apiResponse(200, null, "Image deleted"));
    }
  }
  return res.status(404).json(new apiResponse(404, null, "Image not found"));
});

// ── POST /api/franchise/medicines/:id/images/:imageId/set-primary
export const setPrimaryMedicineImage = asyncHandler(async (req, res) => {
  const Medicine = getMedicineModel(req.db);
  const med = await Medicine.findById(req.params.id);
  if (!med)
    return res.status(404).json(new apiResponse(404, null, "Not found"));

  const imageUrl = decodeURIComponent(req.params.imageId);

  // Check if image exists in array
  if (Array.isArray(med.images) && med.images.includes(imageUrl)) {
    med.imageUrl = imageUrl; // Set as primary
    await med.save();
    return res
      .status(200)
      .json(
        new apiResponse(200, { primaryImage: imageUrl }, "Primary image set"),
      );
  }

  return res.status(404).json(new apiResponse(404, null, "Image not found"));
});

// ══════════════════════════════════════════════════════════════════════════════
// NEW ENDPOINTS - Rack Location & Batch Management
// ══════════════════════════════════════════════════════════════════════════════

// ── GET /api/franchise/medicines/racks/:rackId
// Get all medicines in a specific rack
export const getMedicinesByRack = asyncHandler(async (req, res) => {
  const { rackId } = req.params;
  const { shelf, row, column } = req.query;
  const Medicine = getMedicineModel(req.db);

  const filter = {
    "rackLocation.rackId": rackId,
    isActive: true,
  };

  if (shelf) filter["rackLocation.shelf"] = parseInt(shelf);
  if (row) filter["rackLocation.row"] = row;
  if (column) filter["rackLocation.column"] = parseInt(column);

  const medicines = await Medicine.find(filter)
    .sort({
      "rackLocation.shelf": 1,
      "rackLocation.row": 1,
      "rackLocation.column": 1,
    })
    .lean();

  return res.status(200).json(
    new apiResponse(
      200,
      {
        rackId,
        count: medicines.length,
        medicines: medicines.map((m) => ({
          _id: m._id,
          name: m.name,
          salt: m.salt,
          stock: m.currentStock,
          position: m.rackLocation?.position,
          shelf: m.rackLocation?.shelf,
          row: m.rackLocation?.row,
          column: m.rackLocation?.column,
          mrp: m.mrp,
          category: m.category,
        })),
      },
      "Medicines in rack fetched",
    ),
  );
});

// ── GET /api/franchise/medicines/search-by-location?position=
// Search medicine by exact position
export const searchByLocation = asyncHandler(async (req, res) => {
  const { position } = req.query;
  const Medicine = getMedicineModel(req.db);

  if (!position) {
    return res
      .status(400)
      .json(new apiResponse(400, null, "Position query parameter is required"));
  }

  const medicines = await Medicine.find({
    "rackLocation.position": position,
    isActive: true,
  }).lean();

  return res.status(200).json(
    new apiResponse(
      200,
      {
        position,
        count: medicines.length,
        medicines,
      },
      medicines.length > 0
        ? "Medicines found at position"
        : "No medicines at this position",
    ),
  );
});

// ── GET /api/franchise/medicines/occupied-slots?rackId=
// Returns all occupied positions in a given rack (for the slot grid in AddMedicine / EditMedicine)
export const getOccupiedSlots = asyncHandler(async (req, res) => {
  const { rackId } = req.query;
  const Medicine = getMedicineModel(req.db);

  if (!rackId) {
    return res
      .status(400)
      .json(new apiResponse(400, null, "rackId query param required"));
  }

  const medicines = await Medicine.find({
    "rackLocation.rackId": rackId,
    isActive: true,
  })
    .select("_id name rackLocation")
    .lean();

  const slots = medicines
    .map((m) => ({
      medicineId: m._id,
      name: m.name,
      position: m.rackLocation?.position,
      shelf: m.rackLocation?.shelf,
      row: m.rackLocation?.row,
      column: m.rackLocation?.column,
    }))
    .filter((s) => s.position); // only include medicines that have a position set

  return res
    .status(200)
    .json(new apiResponse(200, slots, "Occupied slots fetched"));
});

// ── PUT /api/franchise/medicines/:id/location
// Update medicine rack location
export const updateMedicineLocation = asyncHandler(async (req, res) => {
  const Medicine = getMedicineModel(req.db);
  const { rackId, shelf, row, column } = req.body;

  if (!rackId || !shelf || !row || !column) {
    return res
      .status(400)
      .json(
        new apiResponse(
          400,
          null,
          "Complete location required: rackId, shelf, row, column",
        ),
      );
  }

  const position = `${rackId}-${shelf}-${row}-${column}`;

  const med = await Medicine.findByIdAndUpdate(
    req.params.id,
    {
      rackLocation: {
        rackId,
        shelf: parseInt(shelf),
        row,
        column: parseInt(column),
        position,
      },
      updatedBy: req.user?._id,
    },
    { new: true, runValidators: true },
  );

  if (!med)
    return res
      .status(404)
      .json(new apiResponse(404, null, "Medicine not found"));

  console.log("📍 Medicine location updated:", med.name, "to", position);

  return res.status(200).json(
    new apiResponse(
      200,
      {
        _id: med._id,
        name: med.name,
        rackLocation: med.rackLocation,
      },
      "Medicine location updated",
    ),
  );
});

// ── POST /api/franchise/medicines/:id/batch
// Add a new batch to existing medicine
export const addBatchToMedicine = asyncHandler(async (req, res) => {
  const Medicine = getMedicineModel(req.db);
  const MedicineBatch = getMedicineBatchModel(req.db);
  const {
    mfgDate,
    expiryDate,
    quantity,
    mrp,
    purchasePrice,
    supplierName,
  } = req.body;
  const batchNo = String(req.body.batchNo || "").trim();

  if (!batchNo || !expiryDate || !(parseInt(quantity) > 0)) {
    return res
      .status(400)
      .json(
        new apiResponse(
          400,
          null,
          "Batch number, expiry date, and quantity are required",
        ),
      );
  }

  const med = await Medicine.findById(req.params.id);
  if (!med)
    return res
      .status(404)
      .json(new apiResponse(404, null, "Medicine not found"));

  // Billing and Batch Details read the MedicineBatch collection, so every batch
  // must be stored there as well as in the embedded Medicine.batches[].
  const createLedgerBatch = (b) =>
    MedicineBatch.create({
      medicineId: med._id,
      batchNo: b.batchNo,
      mfgDate: b.mfgDate,
      expiryDate: b.expiryDate,
      qty: b.availableQty ?? b.quantity,
      mrp: b.mrp,
      purchasePrice: b.purchasePrice,
      ptr: b.purchasePrice,
      rackLocation: med.rackLocation,
      isActive: true,
      // gst stays 0 → billing uses the medicine's GST%
    });

  // Check if batch already exists
  const sameNo = new RegExp(`^\\s*${escapeRegex(batchNo)}\\s*$`, "i");
  const embedded = med.batches.find((b) => sameNo.test(b.batchNo));
  const inLedger = await MedicineBatch.exists({ medicineId: med._id, batchNo: sameNo });

  // Batch added earlier but never written to MedicineBatch: link the saved one,
  // without adding its stock a second time.
  if (embedded && !inLedger) {
    const ledger = await createLedgerBatch(embedded);
    return res.status(200).json(
      new apiResponse(
        200,
        { _id: med._id, name: med.name, currentStock: med.currentStock, batches: med.batches },
        `Batch ${embedded.batchNo} was already saved — now available in billing with its saved qty ${ledger.qty} and MRP ₹${ledger.mrp}`,
      ),
    );
  }
  if (embedded || inLedger) {
    return res
      .status(400)
      .json(
        new apiResponse(
          400,
          null,
          "Batch number already exists for this medicine",
        ),
      );
  }

  // Add new batch
  med.batches.push({
    batchNo,
    mfgDate: mfgDate || undefined,
    expiryDate,
    quantity: parseInt(quantity),
    availableQty: parseInt(quantity),
    mrp: parseFloat(mrp) || med.mrp,
    purchasePrice: parseFloat(purchasePrice) || med.purchasePrice,
    supplierName: supplierName || "",
    isActive: true,
  });

  await med.save();
  await createLedgerBatch(med.batches[med.batches.length - 1]);

  console.log(
    "📦 Batch added to",
    med.name,
    "- Batch:",
    batchNo,
    "Qty:",
    quantity,
  );

  return res.status(200).json(
    new apiResponse(
      200,
      {
        _id: med._id,
        name: med.name,
        currentStock: med.currentStock,
        batches: med.batches,
      },
      "Batch added successfully",
    ),
  );
});

// ── GET /api/franchise/medicines/expiring-soon?days=60
// Get medicines with batches expiring within specified days
export const getExpiringSoon = asyncHandler(async (req, res) => {
  const { days = 60 } = req.query;
  const Medicine = getMedicineModel(req.db);

  const expiryThreshold = new Date();
  expiryThreshold.setDate(expiryThreshold.getDate() + parseInt(days));
  const today = new Date();

  const medicines = await Medicine.find({
    isActive: true,
    "batches.isActive": true,
    "batches.availableQty": { $gt: 0 },
    "batches.expiryDate": {
      $gte: today,
      $lte: expiryThreshold,
    },
  }).lean();

  const result = [];
  medicines.forEach((med) => {
    med.batches.forEach((batch) => {
      if (batch.isActive && batch.availableQty > 0) {
        const expDate = new Date(batch.expiryDate);
        if (expDate >= today && expDate <= expiryThreshold) {
          const daysLeft = Math.ceil((expDate - today) / (1000 * 60 * 60 * 24));
          result.push({
            medicineId: med._id,
            medicineName: med.name,
            salt: med.salt,
            batchNo: batch.batchNo,
            expiryDate: batch.expiryDate,
            daysLeft,
            quantity: batch.availableQty,
            rackLocation: med.rackLocation?.position,
            category: med.category,
            value: (batch.availableQty || 0) * (batch.purchasePrice || med.purchasePrice || 0),
          });
        }
      }
    });
  });

  // Sort by days left (ascending)
  result.sort((a, b) => a.daysLeft - b.daysLeft);
  const { rows, pagination } = paginateArray(result, req.query);

  return res.status(200).json(
    new apiResponse(
      200,
      {
        count: result.length,
        totalQty: result.reduce((sum, item) => sum + (item.quantity || 0), 0),
        totalValue: result.reduce((sum, item) => sum + (item.value || 0), 0),
        expiringMedicines: rows,
        ...pagination,
      },
      `Found ${result.length} batches expiring within ${days} days`,
    ),
  );
});

// ── GET /api/franchise/medicines/expired
// Get medicines with expired batches
export const getExpiredMedicines = asyncHandler(async (req, res) => {
  const Medicine = getMedicineModel(req.db);
  const today = new Date();

  const medicines = await Medicine.find({
    isActive: true,
    "batches.isActive": true,
    "batches.expiryDate": { $lt: today },
  }).lean();

  const result = [];
  medicines.forEach((med) => {
    med.batches.forEach((batch) => {
      if (batch.isActive && new Date(batch.expiryDate) < today) {
        const daysExpired = Math.ceil(
          (today - new Date(batch.expiryDate)) / (1000 * 60 * 60 * 24),
        );
        result.push({
          medicineId: med._id,
          medicineName: med.name,
          salt: med.salt,
          batchNo: batch.batchNo,
          expiryDate: batch.expiryDate,
          daysExpired,
          quantity: batch.availableQty,
          rackLocation: med.rackLocation?.position,
          value: batch.availableQty * batch.purchasePrice,
        });
      }
    });
  });

  const totalValue = result.reduce((sum, item) => sum + (item.value || 0), 0);
  result.sort((a, b) => b.daysExpired - a.daysExpired);
  const { rows, pagination } = paginateArray(result, req.query);

  return res.status(200).json(
    new apiResponse(
      200,
      {
        count: result.length,
        totalQty: result.reduce((sum, item) => sum + (item.quantity || 0), 0),
        totalValue,
        expiredMedicines: rows,
        ...pagination,
      },
      `Found ${result.length} expired batches`,
    ),
  );
});

// ── POST /api/franchise/medicines/barcode/generate
// Generate unique barcode
export const generateBarcode = asyncHandler(async (req, res) => {
  const Medicine = getMedicineModel(req.db);

  let barcode;
  let exists = true;
  let attempts = 0;

  while (exists && attempts < 10) {
    const timestamp = Date.now().toString().slice(-8);
    const random = Math.floor(Math.random() * 1000)
      .toString()
      .padStart(3, "0");
    barcode = `MED${timestamp}${random}`;

    exists = await Medicine.findOne({ barcode });
    attempts++;
  }

  if (exists) {
    return res
      .status(500)
      .json(new apiResponse(500, null, "Could not generate unique barcode"));
  }

  return res
    .status(200)
    .json(new apiResponse(200, { barcode }, "Barcode generated"));
});

// ── GET /api/franchise/medicines/rack-summary
// Get summary of all racks with medicine count
export const getRackSummary = asyncHandler(async (req, res) => {
  const Medicine = getMedicineModel(req.db);

  const summary = await Medicine.aggregate([
    {
      $match: {
        isActive: true,
        "rackLocation.rackId": { $exists: true, $ne: null },
      },
    },
    {
      $group: {
        _id: "$rackLocation.rackId",
        medicineCount: { $sum: 1 },
        totalStock: { $sum: "$currentStock" },
        totalValue: { $sum: { $multiply: ["$currentStock", "$mrp"] } },
      },
    },
    {
      $sort: { _id: 1 },
    },
  ]);

  return res.status(200).json(
    new apiResponse(
      200,
      {
        racks: summary.map((s) => ({
          rackId: s._id,
          medicineCount: s.medicineCount,
          totalStock: s.totalStock,
          totalValue: Math.round(s.totalValue),
        })),
      },
      "Rack summary fetched",
    ),
  );
});

// ══════════════════════════════════════════════════════════════════════════════
// BULK UPLOAD - Excel-based medicine import
// ══════════════════════════════════════════════════════════════════════════════

// ── POST /api/franchise/medicines/bulk-upload
// Upload medicines in bulk from Excel
export const bulkUploadMedicines = asyncHandler(async (req, res) => {
  const Medicine = getMedicineModel(req.db);
  const MedicineBatch = getMedicineBatchModel(req.db);
  const Rack = getRackModel(req.db);
  const { parseAndValidateExcel } = await import("../../../utils/excelParser.js");
  const { validateMedicineData, prepareMedicineData, prepareBatchData } = await import("../../../utils/medicineMatcher.js");
  const J = await import("../../../utils/bulkUploadJobs.js");

  if (!req.file) return res.status(400).json(new apiResponse(400, null, "Excel file is required"));
  const cleanup = () => { try { if (req.file?.path) fs.unlinkSync(req.file.path); } catch {} };

  const { counterId, defaultRackId } = req.body;
  const force = String(req.body.force) === "true";
  const runAsync = String(req.body.async) === "true" || String(req.query.async) === "true";
  const owner = String(req.tenant?._id || "tenant");

  // ── 1. Same file uploaded before? (prevents double stock) ──
  let buffer;
  try { buffer = fs.readFileSync(req.file.path); } catch { cleanup(); return res.status(400).json(new apiResponse(400, null, "Could not read uploaded file")); }
  const hash = J.fileHash(buffer);
  if (!force) {
    const prev = await J.findPreviousUpload(req.db, owner, hash);
    if (prev) {
      // If all medicines were deleted for testing (empty DB), the same file can run
      // again — there is no double-stock risk when there is no data.
      const medCount = await Medicine.countDocuments({}).catch(() => 1);
      if (medCount > 0) {
        cleanup();
        return res.status(409).json(new apiResponse(409, { duplicateFile: true, uploadedAt: prev.createdAt, summary: prev.summary },
          `This exact file was already uploaded on ${new Date(prev.createdAt).toLocaleString("en-IN")}. Upload again only if you really want to.`));
      }
      console.log("[bulkUpload] Database is empty — duplicate-file guard bypassed (test re-upload)");
    }
  }

  // ── 2. Parse ──
  const parseResult = parseAndValidateExcel(buffer, { maxRows: 5000 });
  if (!parseResult.success) { cleanup(); return res.status(400).json(new apiResponse(400, null, parseResult.error)); }
  const rows = parseResult.medicines;

  // ── 2b. Counter + Rack auto-assign ──
  // Use the selected one, else the franchise's first active counter/rack,
  // else (first time) auto-create a MAIN counter + RACK-A. Every new medicine
  // is created at this location; an existing medicine is filled only if its location is empty.
  let resolvedCounterId = counterId || null;
  let rackLocation;
  let assignmentInfo = null;
  try {
    const ensured = await ensureCounterAndRack(req.db, {
      counterId: counterId || null,
      rackId: defaultRackId || null,
    });
    resolvedCounterId = ensured.counterId;
    rackLocation = ensured.rackLocation; // fallback (first slot) — the real allocation happens in the slot allocator below
    assignmentInfo = { ...ensured.assignment, racksUsed: [] };
    console.log("[bulkUpload] Counter/Rack assigned:", assignmentInfo);
  } catch (err) {
    cleanup();
    return res.status(err.statusCode || 400).json(new apiResponse(err.statusCode || 400, null, err.message));
  }

  // ── 3. Process rows (duplicates skipped, never double-added) ──
  const process = async (onProgress) => {
    const results = { created: [], updated: [], skipped: [], failed: [], assignment: assignmentInfo,
      summary: { total: rows.length, created: 0, updated: 0, skipped: 0, failed: 0 } };

    // load existing medicines once → fast + consistent matching (name + strength + pack)
    const existing = new Map();
    const byNameStrength = new Map();
    const allExisting = await Medicine.find({}).select("_id name strength packSize batches rackLocation counterId").lean();
    allExisting.forEach((m) => {
      existing.set(J.medicineKey(m), m);
      byNameStrength.set(`${J.norm(m.name)}|${J.norm(m.strength)}`, m);
    });
    const seenInFile = new Map();

    // ── Slot allocator: every new medicine gets the next EMPTY slot, a new rack when one fills up ──
    let allocRacks = await Rack.find({
      counterId: new mongoose.Types.ObjectId(resolvedCounterId),
      isActive: { $ne: false }, status: { $ne: 'Inactive' },
    }).sort({ createdAt: 1, code: 1 }).lean();
    if (assignmentInfo?.rackId) {
      const pref = allocRacks.find((r) => String(r._id) === String(assignmentInfo.rackId));
      if (pref) allocRacks = [pref, ...allocRacks.filter((r) => r !== pref)];
    }
    const occupiedSlots = new Map(); // rackCode -> Set(position)
    const positionCounts = new Map(); // position -> how many medicines sit there (for duplicate repair)
    for (const m of allExisting) {
      const pos = positionOfLocation(m.rackLocation);
      if (!pos) continue;
      const code = m.rackLocation.rackId;
      if (!occupiedSlots.has(code)) occupiedSlots.set(code, new Set());
      occupiedSlots.get(code).add(pos);
      positionCounts.set(pos, (positionCounts.get(pos) || 0) + 1);
    }
    const claimedPositions = new Set(); // in this upload, the first medicine found on a duplicate slot keeps it
    const markRackUsed = (code) => {
      if (code && assignmentInfo && !assignmentInfo.racksUsed.includes(code)) {
        assignmentInfo.racksUsed.push(code);
      }
    };
    let allocRackIdx = 0;
    const allocateSlot = async () => {
      for (;;) {
        if (allocRackIdx >= allocRacks.length) {
          const made = await createNextRackForCounter(
            req.db, resolvedCounterId, allocRacks[allocRacks.length - 1] || null
          );
          allocRacks.push(made);
          if (assignmentInfo) assignmentInfo.createdRack = true;
        }
        const rack = allocRacks[allocRackIdx];
        const taken = occupiedSlots.get(rack.code) || new Set();
        const slot = rackSlotPositions(rack).find((s) => !taken.has(s.position));
        if (slot) {
          taken.add(slot.position);
          occupiedSlots.set(rack.code, taken);
          markRackUsed(rack.code);
          return { rackId: rack.code, ...slot };
        }
        allocRackIdx++; // this rack is full → next rack
      }
    };

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const rowNo = i + 2;
      const label = row.name || "—";
      try {
        const v = validateMedicineData(row, rowNo);
        if (!v.valid) { results.failed.push({ row: rowNo, name: label, reason: v.errors.join("; ") }); results.summary.failed++; continue; }

        const batch = prepareBatchData(row);
        const key = J.medicineKey(row);
        const fileKey = `${key}|${batch?.batchNo || ""}`;
        if (seenInFile.has(fileKey)) {
          results.skipped.push({ row: rowNo, name: label, reason: `Duplicate row in file (same as row ${seenInFile.get(fileKey)})` });
          results.summary.skipped++; continue;
        }
        seenInFile.set(fileKey, rowNo);

        const match = existing.get(key) || (!J.norm(row.packSize) ? byNameStrength.get(`${J.norm(row.name)}|${J.norm(row.strength)}`) : null);

        if (match) {
          // Same medicine → keeps its old slot (no new slot).
          // But if the old slot is a DUPLICATE (more than one medicine on the same
          // position — from an old wrong auto-assign), the first medicine found on
          // that slot in this upload keeps it, and the others get the next
          // empty slot (SLOT REPAIR).
          const matchPos = positionOfLocation(match.rackLocation);
          let needsRelocation = false;
          if (matchPos && (positionCounts.get(matchPos) || 0) > 1) {
            if (claimedPositions.has(matchPos)) needsRelocation = true;
            else claimedPositions.add(matchPos);
          }
          const relocateDoc = async (doc) => {
            doc.rackLocation = await allocateSlot();
            if (!doc.counterId) doc.counterId = resolvedCounterId;
            doc.updatedBy = req.user?._id;
            await doc.save();
            match.rackLocation = doc.rackLocation;
          };
          if (match.rackLocation?.rackId && !needsRelocation) markRackUsed(match.rackLocation.rackId);

          // Same batch already exists → update only its price (MRP / purchase price).
          // Stock is NOT added again, so re-uploading never doubles the quantity.
          const rowBatchNo = String(row.batchNo ?? "").trim();
          const newMrp = parseFloat(row.mrp);
          const rawPP = row.purchasePrice;
          const newPP = rawPP !== undefined && rawPP !== null && String(rawPP).trim() !== "" ? parseFloat(rawPP) : NaN;
          if (rowBatchNo && (Number.isFinite(newMrp) || Number.isFinite(newPP))) {
            const bnLower = rowBatchNo.toLowerCase();
            const doc = await Medicine.findById(match._id);
            const sub = doc?.batches?.find((b) => String(b.batchNo).trim().toLowerCase() === bnLower);
            const sep = await MedicineBatch.findOne({ medicineId: match._id, batchNo: new RegExp(`^${escapeRegex(rowBatchNo)}$`, "i") });
            if (sub || sep) {
              const oldMrp = Number(sub?.mrp ?? sep?.mrp);
              const oldPP = Number(sub?.purchasePrice ?? sep?.purchasePrice);
              const mrpChanged = Number.isFinite(newMrp) && newMrp > 0 && newMrp !== oldMrp;
              const ppChanged = Number.isFinite(newPP) && newPP > 0 && newPP !== oldPP;
              if (needsRelocation && doc) doc.rackLocation = await allocateSlot();
              if (mrpChanged || ppChanged) {
                if (sub) {
                  if (mrpChanged) sub.mrp = newMrp;
                  if (ppChanged) sub.purchasePrice = newPP;
                }
                if (sep) {
                  if (mrpChanged) sep.mrp = newMrp;
                  if (ppChanged) { sep.purchasePrice = newPP; sep.ptr = newPP; }
                  await sep.save();
                }
              }
              if (doc && (mrpChanged || ppChanged || needsRelocation)) {
                if (!doc.counterId) doc.counterId = resolvedCounterId;
                doc.updatedBy = req.user?._id;
                await doc.save();
                match.rackLocation = doc.rackLocation;
              }
              if (mrpChanged || ppChanged) {
                const parts = [];
                if (mrpChanged) parts.push(`MRP ₹${oldMrp} → ₹${newMrp}`);
                if (ppChanged) parts.push(`Purchase ₹${oldPP} → ₹${newPP}`);
                results.updated.push({ row: rowNo, name: doc?.name || label, action: "price_updated", medicineId: match._id, batchNo: rowBatchNo, change: parts.join(", ") });
                results.summary.updated++;
              } else {
                results.skipped.push({ row: rowNo, name: label, reason: `Batch ${rowBatchNo} already exists with the same price` });
                results.summary.skipped++;
              }
              continue;
            }
          }

          if (!batch) {
            if (needsRelocation) {
              const doc0 = await Medicine.findById(match._id);
              if (doc0) await relocateDoc(doc0);
            }
            results.skipped.push({ row: rowNo, name: label, reason: "Medicine already exists" });
            results.summary.skipped++; continue;
          }
          const exists = (match.batches || []).some((b) => String(b.batchNo).trim().toLowerCase() === batch.batchNo.toLowerCase())
            || await MedicineBatch.exists({ medicineId: match._id, batchNo: batch.batchNo });
          if (exists) {
            if (needsRelocation) {
              const doc0 = await Medicine.findById(match._id);
              if (doc0) await relocateDoc(doc0);
            }
            results.skipped.push({ row: rowNo, name: label, reason: `Batch ${batch.batchNo} already exists — not added again` });
            results.summary.skipped++; continue;
          }
          const doc = await Medicine.findById(match._id);
          doc.batches.push(batch);
          // keep the existing location; if empty/duplicate, give the next empty slot
          if (!doc.counterId) doc.counterId = resolvedCounterId;
          if (!doc.rackLocation?.rackId || needsRelocation) doc.rackLocation = await allocateSlot();
          doc.updatedBy = req.user?._id;
          await doc.save(); // pre-save recalculates currentStock
          await MedicineBatch.create({
            medicineId: doc._id, batchNo: batch.batchNo, expiryDate: batch.expiryDate, qty: batch.quantity,
            mrp: batch.mrp, purchasePrice: batch.purchasePrice, ptr: batch.purchasePrice, gst: doc.gstPercent || 0,
            rackLocation: doc.rackLocation, isActive: true,
          });
          match.batches = [...(match.batches || []), batch];
          results.updated.push({ row: rowNo, name: doc.name, action: "batch_added", medicineId: doc._id, batchNo: batch.batchNo, quantity: batch.quantity });
          results.summary.updated++;
        } else {
          const data = prepareMedicineData(row, resolvedCounterId, null);
          // every new medicine gets its OWN empty slot (a new rack if the rack is full)
          data.rackLocation = await allocateSlot();
          if (batch) data.batches = [batch];
          data.createdBy = req.user?._id;
          const med = await Medicine.create(data);
          if (batch) {
            await MedicineBatch.create({
              medicineId: med._id, batchNo: batch.batchNo, expiryDate: batch.expiryDate, qty: batch.quantity,
              mrp: batch.mrp, purchasePrice: batch.purchasePrice, ptr: batch.purchasePrice, gst: med.gstPercent || 0,
              rackLocation: med.rackLocation, isActive: true,
            });
          }
          const lean = { _id: med._id, name: med.name, strength: med.strength, packSize: med.packSize, batches: med.batches, rackLocation: med.rackLocation, counterId: med.counterId };
          existing.set(J.medicineKey(lean), lean);
          byNameStrength.set(`${J.norm(lean.name)}|${J.norm(lean.strength)}`, lean);
          results.created.push({ row: rowNo, name: med.name, action: "created", medicineId: med._id, batchCount: batch ? 1 : 0 });
          results.summary.created++;
        }
      } catch (err) {
        const reason = err?.code === 11000 ? "Duplicate (barcode already used)" : (err.message || "Unknown error");
        results.failed.push({ row: rowNo, name: label, reason });
        results.summary.failed++;
      } finally {
        onProgress?.(i + 1, results.summary);
      }
    }
    await J.logUpload(req.db, { owner, hash, fileName: req.file.originalname, rows: rows.length, summary: results.summary });
    return results;
  };

  // async mode → respond immediately with a jobId; frontend polls progress
  if (runAsync) {
    const jobId = J.createJob(owner, rows.length, req.file.originalname);
    J.updateJob(jobId, { assignment: assignmentInfo });
    res.status(202).json(new apiResponse(202, { jobId, total: rows.length, assignment: assignmentInfo }, "Upload started"));
    process((done, sum) => J.updateJob(jobId, { processed: done, ...sum }))
      .then((r) => J.finishJob(jobId, r))
      .catch((e) => J.finishJob(jobId, null, e.message))
      .finally(cleanup);
    return;
  }

  try {
    const r = await process();
    return res.status(200).json(new apiResponse(200, r, "Bulk upload completed"));
  } catch (e) {
    return res.status(500).json(new apiResponse(500, null, "Bulk upload failed: " + e.message));
  } finally { cleanup(); }
});

// ── GET /api/franchise/medicines/bulk-upload/status/:jobId  → live progress
export const getBulkUploadStatus = asyncHandler(async (req, res) => {
  const { getJob } = await import("../../../utils/bulkUploadJobs.js");
  const job = getJob(req.params.jobId, String(req.tenant?._id || "tenant"));
  if (!job) return res.status(404).json(new apiResponse(404, null, "Upload job not found or expired"));
  return res.status(200).json(new apiResponse(200, job, job.status));
});

// ── POST /api/franchise/medicines/bulk-upload/preview
// Parse Excel and return preview without saving to DB
export const previewBulkUpload = asyncHandler(async (req, res) => {
  if (!req.file) {
    return res
      .status(400)
      .json(new apiResponse(400, null, "Excel file is required"));
  }

  try {
    const { parseAndValidateExcel } =
      await import("../../../utils/excelParser.js");

    // Parse Excel
    const parseResult = parseAndValidateExcel(req.file.path);

    if (!parseResult.success) {
      return res
        .status(400)
        .json(new apiResponse(400, null, parseResult.error));
    }

    const medicines = parseResult.medicines.slice(0, 10); // Show first 10 rows

    // Clean up temp file
    try {
      fs.unlinkSync(req.file.path);
    } catch (e) {
      console.warn("⚠️ Failed to delete temp file:", e.message);
    }

    return res.status(200).json(
      new apiResponse(
        200,
        {
          total: parseResult.count,
          preview: medicines,
          columns: Object.keys(parseResult.columns).map((field) => ({
            field,
            excelColumn: parseResult.columns[field],
          })),
        },
        "Excel preview generated",
      ),
    );
  } catch (error) {
    console.error("❌ [previewBulkUpload] Error:", error);

    // Clean up temp file
    try {
      if (req.file?.path) fs.unlinkSync(req.file.path);
    } catch (e) {
      // ignore
    }

    return res
      .status(500)
      .json(new apiResponse(500, null, "Preview failed: " + error.message));
  }
});


// ────────────────────────────────────────────────────────────────────────────
// DELETE /api/franchise/medicines/:id
// Delete a medicine and all its associated batches (HARD DELETE)
// Automatically discards all batches if currentStock > 0
// ────────────────────────────────────────────────────────────────────────────
export const deleteMedicine = asyncHandler(async (req, res) => {
  const Medicine = getMedicineModel(req.db);
  const MedicineBatch = getMedicineBatchModel(req.db);
  const StockAdjustment = getStockAdjustmentModel(req.db);

  const { id } = req.params;

  // Check if medicine exists
  const medicine = await Medicine.findById(id);
  if (!medicine) {
    return res.status(404).json(new apiResponse(404, null, 'Medicine not found'));
  }

  const medicineName = medicine.name;
  let totalDiscarded = 0;

  // If medicine has active stock, auto-discard all batches
  if (medicine.currentStock > 0) {
    console.log(`⚠️ Medicine has stock: ${medicine.currentStock}. Auto-discarding batches...`);
    
    // Find all active batches with quantity
    const activeBatches = await MedicineBatch.find({ 
      medicineId: id, 
      qty: { $gt: 0 },
      isActive: true 
    });

    // Create stock adjustment records for each batch
    for (const batch of activeBatches) {
      const qtyToDiscard = batch.qty;
      totalDiscarded += qtyToDiscard;

      // Create audit record
      await StockAdjustment.create({
        adjNo: `ADJ-DEL-${Date.now()}-${batch._id.toString().slice(-6)}`,
        medicine: medicineName,
        batch: batch.batchNo,
        type: 'damaged',
        qty: -qtyToDiscard,
        reason: `Auto-discarded during medicine deletion`,
        status: 'completed',
        by: req.user?.name || 'System',
      });

      // Set batch qty to 0
      batch.qty = 0;
      await batch.save();
    }

    // Update medicine current stock to 0
    medicine.currentStock = 0;
    await medicine.save();

    console.log(`✅ Auto-discarded ${totalDiscarded} units from ${activeBatches.length} batches`);
  }

  // Delete all associated batches (including discarded ones)
  const batchesDeleted = await MedicineBatch.deleteMany({ medicineId: id });
  
  // HARD DELETE: Permanently remove medicine from database
  await Medicine.findByIdAndDelete(id);

  console.log(`✅ Medicine HARD DELETED: ${medicineName} (ID: ${id}) | Batches deleted: ${batchesDeleted.deletedCount} | Stock discarded: ${totalDiscarded}`);

  // Dispatch event for real-time sync
  res.status(200).json(new apiResponse(200, {
    medicineId: id,
    medicineName: medicineName,
    batchesDeleted: batchesDeleted.deletedCount,
    stockDiscarded: totalDiscarded,
  }, totalDiscarded > 0 
    ? `Medicine deleted successfully. Auto-discarded ${totalDiscarded} units.`
    : 'Medicine deleted successfully'
  ));
});
