/* 
  MedicineMasterController.js
  
  Superadmin only - Create global medicines that all franchises can use
  Uses same Medicine model, but with isGlobal: true flag
  Stored in MAIN DB (uses mongoose.connection)
*/

import { asyncHandler } from "../utils/asyncHandler.js";
import { apiResponse } from "../utils/apiResponse.js";
import { getMedicineModel } from "../models/tenant/franchise/Medicine.model.js";
import xlsx from "xlsx";
import mongoose from "mongoose";
import { escapeRegex } from '../utils/wholesalePricing.js';
import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";
import { once } from "events";
import { Worker } from "worker_threads";
import { norm, createJob, updateJob, finishJob, getJob } from "../utils/bulkUploadJobs.js";

// ── Duplicate check for the global master ──
// The same salt from another company, brand, strength or pack is a different medicine,
// so all of these must match. Case, spaces and punctuation are ignored ("500 mg" = "500MG").
const squash = (v) => norm(v).replace(/ /g, "");
const brandList = (b) => (Array.isArray(b) ? b : String(b ?? "").split(","));
const globalMedicineKey = (m) =>
  [
    m.strength,
    m.packSize,
    m.formulation,
    m.manufacturer,
    brandList(m.brand_names).map(squash).filter(Boolean).sort().join(","),
  ]
    .map(squash)
    .join("|");

/**
 * Same rule for Excel uploads: loads the master once, then checks rows in memory.
 * check(med, rowNo) returns the skip reason, or null and remembers the row, so
 * repeats inside the file are caught too.
 */
const createDuplicateChecker = async (Medicine) => {
  const ids = new Map(); // medicine_id → where it is used
  const keys = new Map(); // name + details → where it exists
  const keysWithoutPack = new Set(); // older uploads did not save the pack size
  const keyOf = (m) => {
    const raw = String(m.generic_name ?? "").trim().toLowerCase();
    // norm() drops non-Latin letters, so keep the raw name when nothing else is left
    return `${squash(raw) || raw}|${globalMedicineKey(m)}`;
  };

  const cursor = Medicine.find({ isGlobal: true })
    .select("medicine_id generic_name strength packSize formulation manufacturer brand_names")
    .lean().cursor();
  for await (const m of cursor) {
    const id = String(m.medicine_id ?? "").trim();
    if (id) ids.set(id, `"${m.generic_name}" in the master`);
    const key = keyOf(m);
    keys.set(key, "the master");
    if (!squash(m.packSize)) keysWithoutPack.add(key);
  }

  return (med, rowNo) => {
    const id = String(med.medicine_id ?? "").trim();
    const key = keyOf(med);
    if (keys.has(key)) return `Duplicate: already in ${keys.get(key)}`;
    if (keysWithoutPack.has(keyOf({ ...med, packSize: "" })))
      return "Duplicate: already in the master (saved there without a pack size)";
    if (id && ids.has(id)) return `Duplicate: Medicine ID ${id} is already used by ${ids.get(id)}`;
    keys.set(key, `row ${rowNo} of this file`);
    if (id) ids.set(id, `row ${rowNo} of this file`);
    return null;
  };
};

/** Returns a message when `med` already exists in the master, else null */
const findGlobalDuplicate = async (Medicine, med, excludeId = null) => {
  const others = { isGlobal: true, ...(excludeId && { _id: { $ne: excludeId } }) };

  const medicineId = String(med.medicine_id ?? "").trim();
  if (medicineId) {
    const sameId = await Medicine.findOne({ ...others, medicine_id: medicineId })
      .select("generic_name").lean();
    if (sameId) return `Medicine ID ${medicineId} is already used by "${sameId.generic_name}"`;
  }

  const name = String(med.generic_name ?? "").trim();
  if (!name) return null;
  const pattern = name.split(/[\s\-_/,+()]+/).filter(Boolean).map(escapeRegex).join("[\\s\\-_/,+()]*");
  if (!pattern) return null;
  const sameName = await Medicine.find({
    ...others,
    generic_name: new RegExp(`^[\\s\\-_/,+()]*${pattern}[\\s\\-_/,+()]*$`, "i"),
  }).select("generic_name strength packSize formulation manufacturer brand_names").lean();
  const key = globalMedicineKey(med);
  const dup = sameName.find((m) => globalMedicineKey(m) === key);
  if (!dup) return null;
  const details = [dup.strength, dup.packSize, dup.manufacturer].filter(Boolean).join(", ");
  return `"${dup.generic_name}"${details ? ` (${details})` : ""} already exists in the master — edit it instead of adding it again`;
};

// ── GET /api/superadmin/medicines?search=&page=&limit=&sortBy=&sortOrder=
export const getGlobalMedicines = asyncHandler(async (req, res) => {
  const {
    search = "",
    page = 1,
    limit = 20,
    sortBy = "createdAt",
    sortOrder = "desc",
  } = req.query;

  // Validate pagination params
  const pageNum = Math.max(1, Number(page) || 1);
  const limitNum = Math.min(100, Math.max(1, Number(limit) || 20)); // Max 100 per page
  const sortDir = sortOrder === "asc" ? 1 : -1;

  // Use main DB connection
  const connection = mongoose.connection;

  if (!connection || connection.readyState !== 1) {
    return res
      .status(500)
      .json(new apiResponse(500, null, "Database connection not available"));
  }

  const Medicine = getMedicineModel(connection);

  const filter = {
    isGlobal: true,
    isActive: true,
  };

  if (search) {
    filter.$or = [
      { name: new RegExp(escapeRegex(search), "i") },
      { genericName: new RegExp(escapeRegex(search), "i") },
      { company: new RegExp(escapeRegex(search), "i") },
      { brand_names: new RegExp(escapeRegex(search), "i") },
    ];
  }

  const skip = (pageNum - 1) * limitNum;
  // _id breaks ties: bulk rows share one createdAt, so pages would repeat or miss rows
  const sortObj = { [sortBy]: sortDir, _id: sortDir };

  const [medicines, total] = await Promise.all([
    Medicine.find(filter).sort(sortObj).skip(skip).limit(limitNum).lean(),
    Medicine.countDocuments(filter),
  ]);

  const totalPages = Math.ceil(total / limitNum);
  const hasNextPage = pageNum < totalPages;
  const hasPrevPage = pageNum > 1;

  return res.status(200).json(
    new apiResponse(
      200,
      {
        medicines,
        pagination: {
          total,
          totalPages,
          currentPage: pageNum,
          pageSize: limitNum,
          hasNextPage,
          hasPrevPage,
          skip,
        },
      },
      "Global medicines fetched successfully",
    ),
  );
});

// ── POST /api/superadmin/medicines
export const createGlobalMedicine = asyncHandler(async (req, res) => {
  const {
    medicine_id,
    generic_name,
    brand_names,
    manufacturer,
    medical_system,
    primary_specialty,
    secondary_specialties,
    patient_conditions,
    sub_category,
    formulation,
    strength,
    pack_size,
    mrp,
    gstPercent,
    prescription_required,
    indications_symptoms,
    benefits_summary,
    common_side_effects,
    contraindications,
    drug_interactions,
    dosage_adult,
    dosage_pediatric,
    pregnancy_category,
    storage_conditions,
    expiry_months,
    vet_safe,
    keywords_synonyms,
    regulatory_status,
    notes,
  } = req.body;

  if (!generic_name || !mrp) {
    return res
      .status(400)
      .json(new apiResponse(400, null, "generic_name and mrp are required"));
  }

  const connection = mongoose.connection;
  if (!connection || connection.readyState !== 1) {
    return res
      .status(500)
      .json(new apiResponse(500, null, "Database connection not available"));
  }

  const Medicine = getMedicineModel(connection);

  const duplicate = await findGlobalDuplicate(Medicine, {
    medicine_id, generic_name, strength, packSize: pack_size, formulation, manufacturer, brand_names,
  });
  if (duplicate) return res.status(409).json(new apiResponse(409, null, duplicate));

  const medicine = await Medicine.create({
    // Excel fields
    medicine_id,
    generic_name,
    brand_names: Array.isArray(brand_names)
      ? brand_names
      : brand_names?.split(",").map((b) => b.trim()),
    manufacturer,
    medical_system,
    primary_specialty,
    secondary_specialties: Array.isArray(secondary_specialties)
      ? secondary_specialties
      : secondary_specialties?.split(",").map((s) => s.trim()),
    patient_conditions: Array.isArray(patient_conditions)
      ? patient_conditions
      : patient_conditions?.split(",").map((p) => p.trim()),
    sub_category,
    formulation,
    strength,
    indications_symptoms,
    benefits_summary,
    common_side_effects: Array.isArray(common_side_effects)
      ? common_side_effects
      : common_side_effects?.split(",").map((s) => s.trim()),
    contraindications: Array.isArray(contraindications)
      ? contraindications
      : contraindications?.split(",").map((c) => c.trim()),
    drug_interactions: Array.isArray(drug_interactions)
      ? drug_interactions
      : drug_interactions?.split(",").map((d) => d.trim()),
    dosage_adult,
    dosage_pediatric,
    pregnancy_category,
    storage_conditions,
    expiry_months,
    vet_safe,
    keywords_synonyms: Array.isArray(keywords_synonyms)
      ? keywords_synonyms
      : keywords_synonyms?.split(",").map((k) => k.trim()),
    regulatory_status,
    notes,

    // Core fields
    name: generic_name,
    genericName: generic_name,
    brand: brand_names
      ? Array.isArray(brand_names)
        ? brand_names[0]
        : brand_names.split(",")[0]
      : undefined,
    packSize: pack_size,
    category: sub_category,
    company: manufacturer,
    mrp,
    gstPercent: gstPercent === '' ? undefined : gstPercent,
    requiresPrescription: prescription_required,
    prescription_required,

    isGlobal: true,
    isActive: true,
    createdBy: req.user?._id,
  });

  console.log("✅ Global medicine created:", medicine.generic_name);

  return res.status(201).json(
    new apiResponse(
      201,
      {
        _id: medicine._id,
        medicine_id: medicine.medicine_id,
        generic_name: medicine.generic_name,
      },
      "Medicine created successfully",
    ),
  );
});

// ── Chunked bulk upload ──
// Chunks go to a temp folder. Finalize only starts a background job and answers at once:
// Cloudflare drops any request that takes over 100 seconds (error 524).
const UPLOAD_ROOT = path.join(os.tmpdir(), "medicine-master-uploads");
const MAX_CHUNKS = 40; // 5MB each; the screen allows 100MB
const uploadDir = (req) =>
  path.join(
    UPLOAD_ROOT,
    crypto.createHash("sha256").update(`${req.user._id}|${req.body.uploadId || req.body.fileName}`).digest("hex"),
  );
const removeDir = (dir) => fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});

/** Uploads that were never finished */
const removeStaleUploads = async () => {
  for (const name of await fs.promises.readdir(UPLOAD_ROOT).catch(() => [])) {
    const dir = path.join(UPLOAD_ROOT, name);
    const stat = await fs.promises.stat(dir).catch(() => null);
    if (stat && Date.now() - stat.mtimeMs > 24 * 60 * 60 * 1000) await removeDir(dir);
  }
};

// ── POST /api/superadmin/medicines/bulk-upload-chunk (Store chunk)
export const bulkUploadChunk = asyncHandler(async (req, res) => {
  if (!req.file) {
    return res.status(400).json(new apiResponse(400, null, "Chunk file required"));
  }
  const { chunkIndex, totalChunks, fileName } = req.body;
  const index = Number(chunkIndex);
  const total = Number(totalChunks);
  if (!fileName || !Number.isInteger(index) || !Number.isInteger(total) || index < 0 || index >= total) {
    return res.status(400).json(new apiResponse(400, null, "Missing metadata"));
  }
  if (total > MAX_CHUNKS) {
    return res.status(413).json(new apiResponse(413, null, "File is too large"));
  }

  const dir = uploadDir(req);
  if (index === 0) {
    await removeDir(dir);
    await removeStaleUploads();
  }
  await fs.promises.mkdir(dir, { recursive: true });
  await fs.promises.writeFile(path.join(dir, `${index}.part`), req.file.buffer);

  return res.status(200).json(new apiResponse(200, { chunkIndex: index, totalChunks: total }, "Chunk uploaded"));
});

const MEDICAL_SYSTEMS = ["Allopathy", "Ayurveda", "Homeopathy", "Unani", "Siddha"];
const REGULATORY_STATUSES = ["Approved", "Under Review", "Banned"];
// Excel cells can be numbers or booleans, so always go through String()
const text = (v) => (v === undefined || v === null ? undefined : String(v).trim() || undefined);
const list = (v) => (text(v) || "").split(",").map((x) => x.trim()).filter(Boolean);
const yes = (v) => ["yes", "true"].includes((text(v) || "").toLowerCase());

/** One Excel row → medicine, or { error } when it cannot be used */
const rowToMedicine = (row, createdBy) => {
  const genericName = text(row.generic_name);
  if (!genericName) return { error: "Missing generic_name" };
  if (!text(row.mrp)) return { error: "Missing mrp" };
  const mrp = parseFloat(row.mrp);
  if (isNaN(mrp) || mrp <= 0) return { error: `Invalid mrp: "${row.mrp}"` };
  const prescription = yes(row.prescription_required);
  const brands = list(row.brand_names);
  return {
    med: {
      medicine_id: text(row.medicine_id),
      generic_name: genericName,
      brand_names: brands,
      manufacturer: text(row.manufacturer),
      medical_system: MEDICAL_SYSTEMS.includes(text(row.medical_system)) ? text(row.medical_system) : "Allopathy",
      primary_specialty: text(row.primary_specialty),
      secondary_specialties: list(row.secondary_specialties),
      patient_conditions: list(row.patient_conditions),
      sub_category: text(row.sub_category),
      indications_symptoms: text(row.indications_symptoms),
      benefits_summary: text(row.benefits_summary),
      common_side_effects: list(row.common_side_effects),
      contraindications: list(row.contraindications),
      drug_interactions: list(row.drug_interactions),
      dosage_adult: text(row.dosage_adult),
      dosage_pediatric: text(row.dosage_pediatric),
      pregnancy_category: text(row.pregnancy_category),
      storage_conditions: text(row.storage_conditions),
      expiry_months: parseInt(row.expiry_months) || undefined,
      vet_safe: yes(row.vet_safe),
      keywords_synonyms: list(row.keywords_synonyms),
      regulatory_status: REGULATORY_STATUSES.includes(text(row.regulatory_status)) ? text(row.regulatory_status) : "Approved",
      source: text(row.source),
      notes: text(row.notes),
      name: genericName,
      genericName,
      brand: brands[0],
      strength: text(row.strength),
      formulation: text(row.formulation),
      category: text(row.sub_category),
      company: text(row.manufacturer),
      mrp,
      gstPercent: row.gstPercent,
      packSize: text(row.pack_size),
      requiresPrescription: prescription,
      prescription_required: prescription,
      isGlobal: true,
      isActive: true,
      createdBy,
    },
  };
};

/** Inserts one batch; returns how many were saved and why the others were not */
const insertBatch = async (Medicine, batch) => {
  const errors = [];
  let saved = 0;
  try {
    const result = await Medicine.insertMany(batch, { ordered: false, rawResult: true });
    saved = result.insertedCount || 0;
    (result.mongoose?.validationErrors || []).forEach((e) => errors.push(e.message));
  } catch (e) {
    saved = e.result?.insertedCount ?? e.insertedCount ?? 0;
    const writeErrors = [].concat(e.writeErrors || []);
    if (writeErrors.length) writeErrors.forEach((w) => errors.push(w.errmsg || w.err?.errmsg || e.message));
    else errors.push(e.message);
  }
  return { saved, errors };
};

const processMasterFile = async (jobId, parts, createdBy) => {
  const Medicine = getMedicineModel(mongoose.connection);
  const worker = new Worker(new URL("../utils/medicineExcelWorker.js", import.meta.url), { workerData: { parts } });
  worker.on("error", () => {}); // reported through once() below; this only avoids an uncaught error
  try {
    const [{ total }] = await once(worker, "message"); // rejects when the file cannot be read
    if (!total) throw new Error("The file has no rows");
    updateJob(jobId, { total });

    const findDuplicate = await createDuplicateChecker(Medicine);
    const sum = { uploaded_count: 0, duplicate_count: 0, validation_skipped_count: 0, failed_count: 0 };
    const skipped = [];
    const insertErrors = new Set();
    const skip = (row, reason) => skipped.length < 100 && skipped.push({ row, reason });
    let emptyBatches = 0;

    for (;;) {
      const next = once(worker, "message");
      worker.postMessage("next");
      const [{ start, rows }] = await next;
      if (!rows.length) break;

      const batch = [];
      rows.forEach((row, i) => {
        const rowNo = start + i + 2; // row 1 is the header
        const { med, error } = rowToMedicine(row, createdBy);
        const duplicate = med && findDuplicate(med, rowNo);
        if (med && !duplicate) return batch.push(med);
        sum[duplicate ? "duplicate_count" : "validation_skipped_count"]++;
        skip(rowNo, duplicate || error);
      });

      if (batch.length) {
        const { saved, errors } = await insertBatch(Medicine, batch);
        sum.uploaded_count += saved;
        sum.failed_count += batch.length - saved;
        errors.slice(0, 5).forEach((e) => insertErrors.size < 10 && insertErrors.add(e));
        // e.g. database full or not reachable: stop instead of failing every batch
        emptyBatches = saved ? 0 : emptyBatches + 1;
        if (emptyBatches >= 3) {
          throw new Error(`Database did not save the medicines (${sum.uploaded_count} saved before this): ${[...insertErrors].pop()}`);
        }
      }
      updateJob(jobId, {
        processed: start + rows.length,
        created: sum.uploaded_count,
        skipped: sum.duplicate_count + sum.validation_skipped_count,
        failed: sum.failed_count,
      });
    }

    console.log(`✅ Master upload ${jobId}: ${sum.uploaded_count}/${total} saved, ${sum.failed_count} failed`);
    finishJob(jobId, {
      ...sum,
      total_count: total,
      skipped_count: sum.duplicate_count + sum.validation_skipped_count,
      skipped_details: skipped,
      insert_errors: [...insertErrors],
      message: `${sum.uploaded_count}/${total} uploaded${sum.duplicate_count ? `, ${sum.duplicate_count} duplicates skipped` : ""}${sum.failed_count ? `, ${sum.failed_count} failed` : ""}`,
    });
  } finally {
    await worker.terminate();
  }
};

let runningUpload = null; // one at a time: duplicates are checked in memory

// ── POST /api/superadmin/medicines/bulk-upload-finalize (Start processing)
export const bulkUploadFinalize = asyncHandler(async (req, res) => {
  const { fileName, uploadId, totalChunks } = req.body;
  const total = Number(totalChunks);
  if (!fileName || !uploadId || !Number.isInteger(total) || total < 1 || total > MAX_CHUNKS) {
    return res.status(400).json(new apiResponse(400, null, "Upload details missing. Refresh the page and try again"));
  }
  if (mongoose.connection.readyState !== 1) {
    return res.status(500).json(new apiResponse(500, null, "Database connection not available"));
  }

  const dir = uploadDir(req);
  const parts = Array.from({ length: total }, (_, i) => path.join(dir, `${i}.part`));
  const missing = parts.filter((p) => !fs.existsSync(p)).length;
  if (missing) {
    return res.status(400).json(new apiResponse(400, null, `Incomplete upload: ${missing} of ${total} parts are missing`));
  }
  if (runningUpload) {
    await removeDir(dir);
    return res.status(409).json(new apiResponse(409, null, `Another file (${runningUpload}) is still being processed. Try again when it is done`));
  }

  runningUpload = fileName;
  const jobId = createJob(req.user._id, 0, fileName);
  processMasterFile(jobId, parts, req.user._id)
    .catch((error) => {
      console.error("❌ Master upload failed:", error.message);
      finishJob(jobId, null, error.code === "ERR_WORKER_OUT_OF_MEMORY"
        ? "The file is too big for the server's memory. Split it into smaller files"
        : error.message);
    })
    .finally(() => {
      runningUpload = null;
      removeDir(dir);
    });

  return res.status(202).json(new apiResponse(202, { jobId }, "Processing started"));
});

// ── GET /api/superadmin/medicines/bulk-upload-status/:jobId
export const bulkUploadStatus = asyncHandler(async (req, res) => {
  const job = getJob(req.params.jobId, req.user._id);
  if (!job) {
    return res.status(404).json(new apiResponse(404, null, "Upload not found. The server may have restarted: upload the file again, medicines already saved will be skipped"));
  }
  return res.status(200).json(new apiResponse(200, job, "Upload status"));
});

export const bulkUploadMedicines = asyncHandler(async (req, res) => {
  if (!req.file) {
    return res
      .status(400)
      .json(new apiResponse(400, null, "Excel file is required"));
  }

  // Check file size upfront
  const MAX_FILE_SIZE = 100 * 1024 * 1024; // 100MB for safety
  if (req.file.size > MAX_FILE_SIZE) {
    return res
      .status(413)
      .json(
        new apiResponse(
          413,
          null,
          `File size exceeds ${MAX_FILE_SIZE / 1024 / 1024}MB limit`,
        ),
      );
  }

  try {
    console.log(
      `📥 Processing file: ${req.file.originalname} (${(req.file.size / 1024 / 1024).toFixed(2)}MB)`,
    );

    // Read from memory buffer (memoryStorage)
    const buffer = req.file.buffer;
    const workbook = xlsx.read(buffer, { type: "buffer" });
    const sheetName = workbook.SheetNames[0];
    const worksheet = workbook.Sheets[sheetName];

    // Use stream-like reading for large files
    const { toSuperadminRow } = await import("../utils/excelParser.js");
    const data = xlsx.utils.sheet_to_json(worksheet).map(toSuperadminRow);

    if (data.length === 0) {
      return res
        .status(400)
        .json(new apiResponse(400, null, "Excel file is empty"));
    }

    console.log(`📊 Total rows to process: ${data.length}`);

    const connection = mongoose.connection;
    if (!connection || connection.readyState !== 1) {
      return res
        .status(500)
        .json(new apiResponse(500, null, "Database connection not available"));
    }

    const Medicine = getMedicineModel(connection);

    // ── Enum values ──
    const MEDICAL_SYSTEM_ENUM = [
      "Allopathy",
      "Ayurveda",
      "Homeopathy",
      "Unani",
      "Siddha",
    ];
    const REGULATORY_STATUS_ENUM = ["Approved", "Under Review", "Banned"];
    const DEFAULT_MEDICAL_SYSTEM = "Allopathy";
    const DEFAULT_REGULATORY_STATUS = "Approved";

    // ── Parse and validate with skipping logic ──
    // Process in chunks to avoid memory overload
    const PARSE_CHUNK_SIZE = 1000; // Parse 1000 rows at a time
    const medicines = [];
    const skippedRows = [];
    let duplicateCount = 0;
    const findDuplicate = await createDuplicateChecker(Medicine);
    const addMedicine = (rowNo, med) => {
      const reason = findDuplicate(med, rowNo);
      if (!reason) return medicines.push(med);
      duplicateCount++;
      skippedRows.push({ row: rowNo, reason, data: { generic_name: med.generic_name } });
    };
    let parsedCount = 0;

    for (let rowIndex = 0; rowIndex < data.length; rowIndex++) {
      const row = data[rowIndex];
      const excelRowNumber = rowIndex + 2;

      // Required fields validation
      const genericName = row.generic_name?.trim();
      const mrpRaw = row.mrp;

      if (!genericName) {
        skippedRows.push({
          row: excelRowNumber,
          reason: "Missing generic_name",
          data: { generic_name: row.generic_name, mrp: row.mrp },
        });
        continue;
      }

      if (!mrpRaw) {
        skippedRows.push({
          row: excelRowNumber,
          reason: "Missing mrp",
          data: { generic_name: genericName },
        });
        continue;
      }

      // Parse MRP safely
      const mrp = parseFloat(mrpRaw);
      if (isNaN(mrp) || mrp <= 0) {
        skippedRows.push({
          row: excelRowNumber,
          reason: `Invalid mrp: "${mrpRaw}" (must be positive number)`,
          data: { generic_name: genericName, mrp: mrpRaw },
        });
        continue;
      }

      // Parse expiry_months safely
      let expiryMonths = undefined;
      if (row.expiry_months) {
        expiryMonths = parseInt(row.expiry_months, 10);
        if (isNaN(expiryMonths)) {
          expiryMonths = undefined;
        }
      }

      // Validate and default medical_system
      let medicalSystem = row.medical_system?.trim() || DEFAULT_MEDICAL_SYSTEM;
      if (!MEDICAL_SYSTEM_ENUM.includes(medicalSystem)) {
        medicalSystem = DEFAULT_MEDICAL_SYSTEM;
      }

      // Validate and default regulatory_status
      let regulatoryStatus =
        row.regulatory_status?.trim() || DEFAULT_REGULATORY_STATUS;
      if (!REGULATORY_STATUS_ENUM.includes(regulatoryStatus)) {
        regulatoryStatus = DEFAULT_REGULATORY_STATUS;
      }

      // Build medicine object
      addMedicine(rowIndex + 2, {
        medicine_id: row.medicine_id?.trim(),
        generic_name: genericName,
        brand_names: row.brand_names
          ? row.brand_names
              .split(",")
              .map((b) => b.trim())
              .filter((b) => b)
          : [],
        manufacturer: row.manufacturer?.trim(),
        medical_system: medicalSystem,
        primary_specialty: row.primary_specialty?.trim(),
        secondary_specialties: row.secondary_specialties
          ? row.secondary_specialties
              .split(",")
              .map((s) => s.trim())
              .filter((s) => s)
          : [],
        patient_conditions: row.patient_conditions
          ? row.patient_conditions
              .split(",")
              .map((p) => p.trim())
              .filter((p) => p)
          : [],
        sub_category: row.sub_category?.trim(),
        indications_symptoms: row.indications_symptoms?.trim(),
        benefits_summary: row.benefits_summary?.trim(),
        common_side_effects: row.common_side_effects
          ? row.common_side_effects
              .split(",")
              .map((s) => s.trim())
              .filter((s) => s)
          : [],
        contraindications: row.contraindications
          ? row.contraindications
              .split(",")
              .map((c) => c.trim())
              .filter((c) => c)
          : [],
        drug_interactions: row.drug_interactions
          ? row.drug_interactions
              .split(",")
              .map((d) => d.trim())
              .filter((d) => d)
          : [],
        dosage_adult: row.dosage_adult?.trim(),
        dosage_pediatric: row.dosage_pediatric?.trim(),
        pregnancy_category: row.pregnancy_category?.trim(),
        storage_conditions: row.storage_conditions?.trim(),
        expiry_months: expiryMonths,
        vet_safe: row.vet_safe?.toLowerCase() === "yes",
        keywords_synonyms: row.keywords_synonyms
          ? row.keywords_synonyms
              .split(",")
              .map((k) => k.trim())
              .filter((k) => k)
          : [],
        regulatory_status: regulatoryStatus,
        source: row.source?.trim(),
        last_updated: new Date(),
        notes: row.notes?.trim(),
        name: genericName,
        genericName,
        brand: row.brand_names
          ? row.brand_names.split(",")[0].trim()
          : undefined,
        strength: row.strength?.trim(),
        formulation: row.formulation?.trim(),
        category: row.sub_category?.trim(),
        company: row.manufacturer?.trim(),
        mrp,
        gstPercent: row.gstPercent,
        packSize: row.pack_size,
        requiresPrescription:
          row.prescription_required?.toLowerCase() === "yes",
        prescription_required:
          row.prescription_required?.toLowerCase() === "yes",
        isGlobal: true,
        isActive: true,
        createdBy: req.user?._id,
      });

      parsedCount++;
      if (parsedCount % PARSE_CHUNK_SIZE === 0) {
        console.log(
          `✅ Parsed ${parsedCount}/${data.length} rows (${((parsedCount / data.length) * 100).toFixed(1)}%)`,
        );
      }
    }

    if (medicines.length === 0) {
      return res.status(400).json(
        new apiResponse(
          400,
          {
            uploaded_count: 0,
            skipped_count: data.length,
            total_count: data.length,
            skipped_details: skippedRows.slice(0, 100),
            has_more_skipped: skippedRows.length > 100,
            total_skipped: skippedRows.length,
            duplicate_count: duplicateCount,
          },
          duplicateCount
            ? `Nothing new to upload: ${duplicateCount} duplicate rows skipped`
            : "No valid medicines found in file - all rows were skipped",
        ),
      );
    }

    // ── Batch insert (100 records per batch, skip duplicates silently) ──
    const BATCH_SIZE = 100;
    let insertedCount = 0;
    const insertErrors = [];
    const duplicateSkipped = [];
    const totalBatches = Math.ceil(medicines.length / BATCH_SIZE);

    console.log(
      `🔄 Starting batch processing: ${totalBatches} batches of ${BATCH_SIZE} records`,
    );

    for (let i = 0; i < medicines.length; i += BATCH_SIZE) {
      const batch = medicines.slice(i, i + BATCH_SIZE);
      const batchNum = Math.floor(i / BATCH_SIZE) + 1;

      try {
        // Insert with ordered: false to continue on duplicate
        const result = await Medicine.insertMany(batch, { ordered: false });
        insertedCount += result.length;

        const progress = ((batchNum / totalBatches) * 100).toFixed(1);
        console.log(
          `✅ Batch ${batchNum}/${totalBatches} (${progress}%): Inserted ${result.length}/${batch.length}`,
        );
      } catch (batchError) {
        if (batchError.code === 11000) {
          // Duplicate key error - handled gracefully
          if (batchError.result?.insertedIds) {
            const inserted = batchError.result.insertedIds.length;
            insertedCount += inserted;
            const skipped = batch.length - inserted;
            duplicateSkipped.push({
              batch: batchNum,
              skipped_due_to_duplicate: skipped,
              message: `${inserted} inserted, ${skipped} duplicates skipped`,
            });
            console.log(
              `⚠️  Batch ${batchNum}: ${inserted} inserted, ${skipped} duplicates`,
            );
          } else {
            duplicateSkipped.push({
              batch: batchNum,
              skipped_due_to_duplicate: batch.length,
              message: `All ${batch.length} records were duplicates`,
            });
            console.log(`⚠️  Batch ${batchNum}: All records were duplicates`);
          }
        } else {
          // Other errors
          if (batchError.writeErrors) {
            batchError.writeErrors.forEach((err) => {
              insertErrors.push({
                batch: batchNum,
                generic_name: batch[err.index]?.generic_name,
                error: err.errmsg || err.message,
              });
            });
          } else {
            insertErrors.push({
              batch: batchNum,
              error: batchError.message,
            });
          }
          console.error(`❌ Batch ${batchNum} error:`, batchError.message);
        }
      }

      // Pause every 5 batches for stability
      if (batchNum % 5 === 0 && batchNum < totalBatches) {
        await new Promise((resolve) => setTimeout(resolve, 150));
        console.log(
          `⏸️  Batch ${batchNum}: System pause (database stabilization)`,
        );
      }
    }

    const summary = {
      uploaded_count: insertedCount,
      validation_skipped_count: skippedRows.length - duplicateCount,
      duplicate_count: duplicateCount,
      duplicate_batch_summary: duplicateSkipped,
      total_count: data.length,
      skipped_details: skippedRows.slice(0, 100),
      insert_errors: insertErrors.slice(0, 10),
      has_more_skipped: skippedRows.length > 100,
      has_more_errors: insertErrors.length > 10,
      total_validation_skipped: skippedRows.length - duplicateCount,
      total_other_errors: insertErrors.length,
      processing_stats: {
        total_batches: totalBatches,
        batch_size: BATCH_SIZE,
        file_size_mb: (req.file.size / 1024 / 1024).toFixed(2),
        total_rows_parsed: parsedCount,
      },
    };

    console.log(`✅ Upload Complete:
      ✓ Total: ${data.length}
      ✓ Inserted: ${insertedCount}
      ✓ Validation Skipped: ${skippedRows.length - duplicateCount}
      ✓ Duplicate Skipped: ${duplicateSkipped.reduce((sum, b) => sum + b.skipped_due_to_duplicate, duplicateCount)}
      ✓ Other Errors: ${insertErrors.length}`);

    return res
      .status(201)
      .json(
        new apiResponse(
          201,
          summary,
          `✅ ${insertedCount}/${data.length} medicines uploaded successfully`,
        ),
      );
  } catch (error) {
    console.error("❌ Bulk upload error:", error);
    return res
      .status(500)
      .json(new apiResponse(500, null, `Upload failed: ${error.message}`));
  }
});

// ── GET /api/superadmin/medicines/:id
export const getGlobalMedicineById = asyncHandler(async (req, res) => {
  const connection = mongoose.connection;
  if (!connection || connection.readyState !== 1) {
    return res
      .status(500)
      .json(new apiResponse(500, null, "Database connection not available"));
  }
  const Medicine = getMedicineModel(connection);

  const medicine = await Medicine.findById(req.params.id);
  if (!medicine || !medicine.isGlobal) {
    return res
      .status(404)
      .json(new apiResponse(404, null, "Medicine not found"));
  }

  return res
    .status(200)
    .json(new apiResponse(200, medicine, "Medicine fetched"));
});

// ── PUT /api/superadmin/medicines/:id
export const updateGlobalMedicine = asyncHandler(async (req, res) => {
  const connection = mongoose.connection;
  if (!connection || connection.readyState !== 1) {
    return res
      .status(500)
      .json(new apiResponse(500, null, "Database connection not available"));
  }
  const Medicine = getMedicineModel(connection);

  // Check only what this edit changes, so older duplicates can still be edited (price, GST…)
  const current = await Medicine.findOne({ _id: req.params.id, isGlobal: true }).lean();
  if (current) {
    const next = { ...current, ...req.body };
    const idChanged = String(next.medicine_id ?? "").trim() !== String(current.medicine_id ?? "").trim();
    const detailsChanged =
      squash(next.generic_name) !== squash(current.generic_name) ||
      globalMedicineKey(next) !== globalMedicineKey(current);
    const duplicate = (idChanged || detailsChanged) && await findGlobalDuplicate(
      Medicine,
      {
        ...next,
        medicine_id: idChanged ? next.medicine_id : "",
        generic_name: detailsChanged ? next.generic_name : "",
      },
      current._id,
    );
    if (duplicate) return res.status(409).json(new apiResponse(409, null, duplicate));
  }

  const medicine = await Medicine.findByIdAndUpdate(
    req.params.id,
    {
      ...req.body,
      updatedBy: req.user?._id,
    },
    { new: true, runValidators: true },
  );

  if (!medicine || !medicine.isGlobal) {
    return res
      .status(404)
      .json(new apiResponse(404, null, "Medicine not found"));
  }

  console.log("✅ Global medicine updated:", medicine.name);

  return res
    .status(200)
    .json(new apiResponse(200, medicine, "Medicine updated successfully"));
});

// ── DELETE /api/superadmin/medicines/:id
export const deleteGlobalMedicine = asyncHandler(async (req, res) => {
  const connection = mongoose.connection;
  if (!connection || connection.readyState !== 1) {
    return res
      .status(500)
      .json(new apiResponse(500, null, "Database connection not available"));
  }
  const Medicine = getMedicineModel(connection);

  const medicine = await Medicine.findByIdAndDelete(req.params.id);
  if (!medicine || !medicine.isGlobal) {
    return res
      .status(404)
      .json(new apiResponse(404, null, "Medicine not found"));
  }

  return res
    .status(200)
    .json(new apiResponse(200, null, "Medicine deleted successfully"));
});

// ── GET /api/superadmin/medicines/export/excel
export const exportMedicinesToExcel = asyncHandler(async (req, res) => {
  const connection = mongoose.connection;
  if (!connection || connection.readyState !== 1) {
    return res
      .status(500)
      .json(new apiResponse(500, null, "Database connection not available"));
  }
  const Medicine = getMedicineModel(connection);

  const medicines = await Medicine.find({
    isGlobal: true,
    isActive: true,
  }).lean();

  if (medicines.length === 0) {
    return res
      .status(404)
      .json(new apiResponse(404, null, "No medicines to export"));
  }

  const data = medicines.map((m) => ({
    medicine_id: m.medicine_id,
    generic_name: m.generic_name,
    brand_names: Array.isArray(m.brand_names)
      ? m.brand_names.join(", ")
      : m.brand_names,
    manufacturer: m.manufacturer,
    strength: m.strength,
    formulation: m.formulation,
    category: m.sub_category,
    company: m.company,
    packSize: m.packSize,
    mrp: m.mrp,
    gst: m.gstPercent,
    requiresPrescription: m.requiresPrescription ? "Yes" : "No",
    medical_system: m.medical_system,
    primary_specialty: m.primary_specialty,
    dosage_adult: m.dosage_adult,
    storage_conditions: m.storage_conditions,
  }));

  const worksheet = xlsx.utils.json_to_sheet(data);
  const workbook = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(workbook, worksheet, "Medicines");

  // Generate Excel buffer
  const buffer = xlsx.write(workbook, { bookType: "xlsx", type: "buffer" });

  // Set response headers
  res.setHeader(
    "Content-Type",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  );
  res.setHeader(
    "Content-Disposition",
    `attachment; filename=MedicineMaster_${Date.now()}.xlsx`,
  );

  return res.status(200).send(buffer);
});
