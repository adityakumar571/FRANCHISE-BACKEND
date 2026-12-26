/**
 * Excel Parser — ONE parser for medicine Excel uploads across
 * Super Admin, Franchise and Supplier portals.
 *
 * Accepts all column styles:
 *   - Franchise style : "Medicine Name", "Generic Name", "Batch No", "Expiry Date"
 *   - Superadmin style: "generic_name", "brand_names", "pack_size", "formulation"
 *   - Supplier style  : "Supplier Price" / "PTR", "Scheme", "Discount", "Stock"
 *
 * Header matching is case / space / underscore / symbol insensitive.
 */

import XLSX from "xlsx";
import fs from "fs";

/** "Medicine Name" / "medicine_name" / "GST%" → "medicinename" / "gst" */
export const normalizeHeader = (h) => String(h || "").toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Field → accepted (normalized) header aliases, in PRIORITY order.
 * First alias that exists in the sheet wins.
 */
export const FIELD_ALIASES = {
  name:          ["medicinename", "productname", "name", "medicine", "itemname"],
  brand:         ["brand", "brandname", "brandnames"],
  salt:          ["genericname", "salt", "composition", "generic", "activeingredient", "ingredient"],
  category:      ["category", "subcategory", "dosageform", "type"],
  formulation:   ["formulation", "form", "dosageform"],
  medicalSystem: ["medicalsystem", "system", "pathy"],
  strength:      ["strength", "dose", "dosage", "potency"],
  company:       ["manufacturer", "company", "mfg", "maker", "pharma"],
  packSize:      ["packsize", "pack", "packing"],
  unit:          ["unit", "uom"],
  mrp:           ["mrp", "mrpprice", "retailprice", "price"],
  purchasePrice: ["purchaseprice", "ptr", "costprice", "pp", "rate"],
  supplierPrice: ["supplierprice", "myprice", "sellingprice", "ptr", "rate", "purchaseprice", "costprice"],
  gst:           ["gst", "gstpercent", "gstrate", "tax", "taxpercent"],
  hsn:           ["hsn", "hsncode"],
  reorderLevel:  ["reorderlevel", "minstock", "minimumstock", "reorderqty"],
  quantity:      ["quantity", "qty", "stock", "openingstock"],
  batchNo:       ["batchno", "batchnumber", "batch", "lotno"],
  expiryDate:    ["expirydate", "expdate", "expiry", "validity"],
  purchaseDate:  ["purchasedate", "receiveddate"],
  barcode:       ["barcode", "ean", "upc", "sku"],
  discount:      ["discount", "discountpercent", "tradediscount", "disc"],
  scheme:        ["scheme", "offer"],
  minOrderQty:   ["minorderquantity", "minorderqty", "moq"],
  description:   ["description", "notes", "indicationssymptoms"],
  medicineId:    ["medicineid"],
};

const NUMERIC_FIELDS = ["mrp", "purchasePrice", "supplierPrice", "gst", "quantity", "reorderLevel", "discount", "minOrderQty"];
const DATE_FIELDS = ["expiryDate", "purchaseDate"];

/** Column template shared by all three portals (frontend downloads the same headers) */
export const UNIFIED_TEMPLATE_HEADERS = [
  "Medicine Name", "Generic Name", "Brand", "Manufacturer", "Category", "Medical System",
  "Strength", "Pack Size", "MRP", "PTR", "GST%", "HSN", "Discount", "Scheme",
  "Quantity", "Batch No", "Expiry Date", "Min Stock",
];

/** Read workbook from a file path OR a Buffer (multer memoryStorage) */
export const parseExcelFile = (fileOrBuffer) => {
  try {
    const buffer = Buffer.isBuffer(fileOrBuffer) ? fileOrBuffer : fs.readFileSync(fileOrBuffer);
    const workbook = XLSX.read(buffer, { type: "buffer", cellDates: true });
    const sheetName = workbook.SheetNames[0];
    if (!sheetName) throw new Error("No sheets found in Excel file");

    const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { defval: "", raw: true });
    // Drop fully-empty rows
    const cleaned = rows.filter((r) => Object.values(r).some((v) => String(v ?? "").trim() !== ""));
    if (!cleaned.length) throw new Error("No data found in Excel file");
    return cleaned;
  } catch (error) {
    console.error("Excel parsing error:", error);
    throw new Error(`Failed to parse Excel file: ${error.message}`);
  }
};

/** Map sheet headers → our field names */
export const mapColumnsToFields = (headers) => {
  const normToHeader = {};
  headers.forEach((h) => {
    const n = normalizeHeader(h);
    if (n && !(n in normToHeader)) normToHeader[n] = h;
  });

  const columnMap = {};
  Object.entries(FIELD_ALIASES).forEach(([field, aliases]) => {
    const hit = aliases.find((a) => a in normToHeader);
    if (hit) columnMap[field] = normToHeader[hit];
  });
  return columnMap;
};

/** Accepts Date, Excel serial, YYYY-MM-DD, DD-MM-YYYY, DD/MM/YYYY, MM/YY, MM/YYYY */
export const parseFlexibleDate = (value) => {
  if (value === undefined || value === null || value === "") return "";
  if (value instanceof Date && !isNaN(value)) return value.toISOString().split("T")[0];

  const v = String(value).trim();
  if (/^\d+(\.\d+)?$/.test(v)) {
    const serial = Number(v);
    if (serial > 20000 && serial < 80000) {
      return new Date(Math.round((serial - 25569) * 86400 * 1000)).toISOString().split("T")[0];
    }
  }
  let m = v.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  m = v.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/); // DD-MM-YYYY (Indian)
  if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  m = v.match(/^(\d{1,2})[-/.](\d{2}|\d{4})$/); // MM/YY → last day of month
  if (m) {
    const month = parseInt(m[1], 10);
    const year = m[2].length === 2 ? 2000 + parseInt(m[2], 10) : parseInt(m[2], 10);
    if (month >= 1 && month <= 12) {
      const last = new Date(Date.UTC(year, month, 0));
      return last.toISOString().split("T")[0];
    }
  }
  const d = new Date(v);
  return isNaN(d) ? v : d.toISOString().split("T")[0];
};

const toNumberString = (v) => {
  const s = String(v).replace(/[₹,%\s]/g, "");
  return s === "" ? "" : s;
};

/** Normalize one row and apply cross-portal fallbacks */
export const normalizeRowData = (row, columnMap) => {
  const out = {};
  Object.entries(columnMap).forEach(([field, col]) => {
    const raw = row[col];
    if (raw === undefined || raw === null || String(raw).trim() === "") {
      out[field] = "";
    } else if (NUMERIC_FIELDS.includes(field)) {
      out[field] = toNumberString(raw);
    } else if (DATE_FIELDS.includes(field)) {
      out[field] = parseFlexibleDate(raw);
    } else {
      out[field] = String(raw).trim();
    }
  });

  // brand_names "A,B,C" → first brand
  if (out.brand && out.brand.includes(",")) out.brand = out.brand.split(",")[0].trim();

  // Cross-portal fallbacks so the SAME sheet works everywhere
  out.name = out.name || out.brand || out.salt || "";
  out.salt = out.salt || out.name || "";
  out.genericName = out.salt;
  out.category = out.category || out.formulation || "Other";
  out.formulation = out.formulation || "";
  out.medicalSystem = out.medicalSystem || "Allopathy";
  out.purchasePrice = out.purchasePrice || "";
  out.supplierPrice = out.supplierPrice || out.purchasePrice || "";
  return out;
};

/** Basic upload validation for multer file objects */
export const validateExcelFile = (file) => {
  const errors = [];
  if (!file) return { valid: false, errors: ["No file provided"] };
  if (file.size > 5 * 1024 * 1024) errors.push("File size exceeds 5MB limit");
  const okExt = /\.(xlsx|xls|csv)$/i.test(file.originalname || "");
  if (!okExt) errors.push("Only .xlsx, .xls, .csv allowed");
  return { valid: errors.length === 0, errors };
};

/**
 * Parse + validate.
 * @param {string|Buffer} fileOrBuffer
 * @param {{ maxRows?: number, requirePrice?: 'mrp'|'supplierPrice'|'both' }} options
 */
export const parseAndValidateExcel = (fileOrBuffer, options = {}) => {
  const { maxRows = 1000, requirePrice = "mrp" } = options;
  try {
    const rows = parseExcelFile(fileOrBuffer);
    if (rows.length > maxRows) {
      throw new Error(`Maximum ${maxRows} medicines per upload. Current count: ${rows.length}`);
    }

    const headers = Object.keys(rows[0]);
    const columnMap = mapColumnsToFields(headers);

    const missing = [];
    if (!columnMap.name && !columnMap.salt && !columnMap.brand) missing.push("Medicine Name / Generic Name");
    if ((requirePrice === "mrp" || requirePrice === "both") && !columnMap.mrp) missing.push("MRP");
    if ((requirePrice === "supplierPrice" || requirePrice === "both") && !columnMap.supplierPrice) {
      missing.push("PTR / Supplier Price");
    }
    if (missing.length) {
      throw new Error(`Missing required columns: ${missing.join(", ")}. Found columns: ${headers.join(", ")}`);
    }

    const medicines = rows.map((r) => normalizeRowData(r, columnMap));
    return { success: true, medicines, count: medicines.length, columns: columnMap };
  } catch (error) {
    console.error("Excel parse and validate error:", error);
    return { success: false, error: error.message, medicines: [], count: 0 };
  }
};

/**
 * Super Admin importer expects snake_case keys (generic_name, brand_names, pack_size…).
 * This converts ANY supported header style to that shape so the same Excel
 * (franchise / supplier template) can be uploaded in Super Admin too.
 * Existing snake_case values are kept as-is.
 */
export const toSuperadminRow = (row) => {
  const byNorm = {};
  Object.keys(row).forEach((k) => { byNorm[normalizeHeader(k)] = row[k]; });
  const pick = (field) => {
    for (const a of FIELD_ALIASES[field] || []) {
      const v = byNorm[a];
      if (v !== undefined && String(v).trim() !== "") return String(v).trim();
    }
    return undefined;
  };
  const str = (v) => (v === undefined || v === null ? undefined : String(v).trim());

  const out = { ...row };
  const name = pick("name");
  const salt = pick("salt");
  const brand = pick("brand");
  out.generic_name  = str(row.generic_name)  || salt || name;
  out.brand_names   = str(row.brand_names)   || brand || (name && name !== out.generic_name ? name : undefined);
  out.manufacturer  = str(row.manufacturer)  || pick("company");
  out.medical_system = str(row.medical_system) || pick("medicalSystem");
  out.formulation   = str(row.formulation)   || pick("formulation");
  out.sub_category  = str(row.sub_category)  || pick("category");
  out.strength      = str(row.strength)      || pick("strength");
  out.pack_size     = str(row.pack_size)     || pick("packSize");
  out.medicine_id   = str(row.medicine_id)   || pick("medicineId");
  const mrp = row.mrp ?? pick("mrp");
  out.mrp = mrp === undefined ? undefined : String(mrp).replace(/[₹,\s]/g, "");
  // 0% is a valid rate; blank or invalid → undefined, so the model default applies
  const gst = parseFloat(String(row.gst ?? pick("gst") ?? "").replace("%", ""));
  out.gstPercent = gst >= 0 && gst <= 28 ? gst : undefined;
  return out;
};
