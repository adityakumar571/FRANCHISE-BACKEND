/* eslint-disable */
import mongoose from 'mongoose';
import { getPagination, paginationMeta } from '../../../utils/pagination.js';
import { asyncHandler } from '../../../utils/asyncHandler.js';
import { apiResponse } from '../../../utils/apiResponse.js';
import { getMedicineModel } from '../../../models/tenant/franchise/Medicine.model.js';
import { getMedicineBatchModel } from '../../../models/tenant/franchise/MedicineBatch.model.js';

// ────────────────────────────────────────────────────────────────────────────
// GET /api/franchise/pos/medicines/categories
// Get distinct categories from tenant medicine inventory
// ────────────────────────────────────────────────────────────────────────────
export const getMedicineCategories = asyncHandler(async (req, res) => {
  const Medicine = getMedicineModel(req.db);
  const categories = await Medicine.distinct('category', { isActive: true, category: { $ne: null, $ne: '' } });
  return res.status(200).json(new apiResponse(200, categories.sort(), 'Categories fetched'));
});
import { getCustomerModel } from '../../../models/tenant/franchise/Customer.model.js';
import { getSaleInvoiceModel } from '../../../models/tenant/franchise/SaleInvoice.model.js';
import { getHoldBillModel } from '../../../models/tenant/franchise/HoldBill.model.js';
import { getDayClosingModel } from '../../../models/tenant/franchise/DayClosing.model.js';
import { getFranchiseSettingsModel } from '../../../models/tenant/franchise/FranchiseSettings.model.js';
import Tenant from '../../../models/tenant.model.js';
import { escapeRegex } from '../../../utils/wholesalePricing.js';

// Per-medicine GST% — the Medicine master is the source of truth (Excel GST% / Add Medicine).
// If legacy docs have no gstPercent, read the gst string ("12%"), then fall back to 12.
const medicineGstPct = (m) => {
  if (m?.gstPercent !== null && m?.gstPercent !== undefined && m?.gstPercent !== '') {
    const n = Number(m.gstPercent);
    if (Number.isFinite(n)) return n;
  }
  const s = parseFloat(String(m?.gst || '').replace('%', ''));
  return Number.isFinite(s) ? s : 12;
};

// ────────────────────────────────────────────────────────────────────────────
// GET /api/franchise/pos/medicines/search?q=&category=&company=&page=
// Search medicines for POS billing (name/salt/barcode)
// ────────────────────────────────────────────────────────────────────────────
export const searchMedicines = asyncHandler(async (req, res) => {
  const { q = '', category = '', company = '', page = 1, limit = 20 } = req.query;
  const Medicine = getMedicineModel(req.db);
  const MedicineBatch = getMedicineBatchModel(req.db);

  const filter = { isActive: true };
  if (q) filter.$or = [
    { name: new RegExp(escapeRegex(q), 'i') },
    { salt: new RegExp(escapeRegex(q), 'i') },
    { genericName: new RegExp(escapeRegex(q), 'i') },
    { barcode: new RegExp(escapeRegex(q), 'i') },
  ];
  if (category) filter.category = new RegExp(category, 'i');
  if (company)  filter.company  = new RegExp(company, 'i');

  const skip = (Number(page) - 1) * Number(limit);
  const [medicines, total] = await Promise.all([
    Medicine.find(filter).skip(skip).limit(Number(limit)).lean(),
    Medicine.countDocuments(filter),
  ]);

  // Attach all active batches for each medicine
  const result = await Promise.all(medicines.map(async (m) => {
    // Get first batch for display (only with stock > 0)
    const firstBatch = await MedicineBatch.findOne({ medicineId: m._id, qty: { $gt: 0 }, isActive: true })
      .sort({ expiryDate: 1 }).lean();
    
    // Get ALL batches for batch selection (only with stock > 0)
    const allBatches = await MedicineBatch.find({ medicineId: m._id, qty: { $gt: 0 }, isActive: true })
      .sort({ expiryDate: 1 }).lean();
    
    return {
      id:      m._id,
      name:    m.name,
      salt:    m.salt,
      company: m.company,
      formulation: m.formulation,
      category: m.category,
      packSize: m.packSize,
      mrp:     firstBatch?.mrp   ?? m.mrp,
      stock:   m.currentStock,
      batch:   firstBatch?.batchNo ?? '—',
      exp:     firstBatch?.expiryDate ? new Date(firstBatch.expiryDate).toLocaleDateString('en-IN', { month: '2-digit', year: 'numeric' }) : '—',
      gst:     medicineGstPct(m),
      gstPct:  medicineGstPct(m),
      hsnCode: m.hsnCode || '',
      barcode: m.barcode,
      rackLabel: m.rackLabel,
      // ← ALL BATCHES: only with qty > 0
      batches: allBatches.map(b => ({
        _id: b._id,
        batchId: b._id,
        batchNo: b.batchNo,
        qty: b.qty,
        availableQty: b.availableQty,
        mrp: b.mrp,
        ptr: b.mrp,
        gstPct: Number(b.gst) || 0,
        expiry: b.expiryDate ? new Date(b.expiryDate).toLocaleDateString('en-IN', { month: '2-digit', year: 'numeric' }) : '—',
        expiryDate: b.expiryDate,
        purchasePrice: b.purchasePrice,
        supplierId: b.supplierId,
        supplierName: b.supplierName,
      })),
    };
  }));

  return res.status(200).json(new apiResponse(200, {
    medicines: result, total,
    totalPages: Math.ceil(total / Number(limit)),
    currentPage: Number(page),
  }, 'Medicines fetched'));
});

// ────────────────────────────────────────────────────────────────────────────
// GET /api/franchise/pos/medicines/barcode/:barcode
// Get medicine by barcode/batch number
// ────────────────────────────────────────────────────────────────────────────
export const getMedicineByBarcode = asyncHandler(async (req, res) => {
  const { barcode } = req.params;
  const Medicine = getMedicineModel(req.db);
  const MedicineBatch = getMedicineBatchModel(req.db);

  const medicine = await Medicine.findOne({ barcode, isActive: true }).lean();
  if (!medicine) {
    // Try batch number search
    const batch = await MedicineBatch.findOne({ batchNo: barcode }).populate('medicineId').lean();
    if (!batch || !batch.medicineId) {
      return res.status(404).json(new apiResponse(404, null, 'Medicine not found for this barcode'));
    }
    // Get all batches for this medicine (only with stock > 0)
    const allBatches = await MedicineBatch.find({ medicineId: batch.medicineId._id, qty: { $gt: 0 }, isActive: true })
      .sort({ expiryDate: 1 }).lean();
    
    return res.status(200).json(new apiResponse(200, {
      id:      batch.medicineId._id,
      name:    batch.medicineId.name,
      salt:    batch.medicineId.salt,
      mrp:     batch.mrp,
      stock:   batch.medicineId.currentStock,
      batch:   batch.batchNo,
      exp:     new Date(batch.expiryDate).toLocaleDateString('en-IN', { month: '2-digit', year: 'numeric' }),
      gst:     medicineGstPct(batch.medicineId),
      gstPct:  medicineGstPct(batch.medicineId),
      hsnCode: batch.medicineId.hsnCode || '',
      batches: allBatches.map(b => ({
        _id: b._id,
        batchId: b._id,
        batchNo: b.batchNo,
        qty: b.qty,
        availableQty: b.availableQty,
        mrp: b.mrp,
        ptr: b.mrp,
        gstPct: Number(b.gst) || 0,
        expiry: b.expiryDate ? new Date(b.expiryDate).toLocaleDateString('en-IN', { month: '2-digit', year: 'numeric' }) : '—',
        expiryDate: b.expiryDate,
      })),
    }, 'Medicine found'));
  }

  // Get first batch for display
  const firstBatch = await MedicineBatch.findOne({ medicineId: medicine._id, qty: { $gt: 0 }, isActive: true })
    .sort({ expiryDate: 1 }).lean();
  
  // Get ALL batches for batch selection (only with stock > 0)
  const allBatches = await MedicineBatch.find({ medicineId: medicine._id, qty: { $gt: 0 }, isActive: true })
    .sort({ expiryDate: 1 }).lean();

  return res.status(200).json(new apiResponse(200, {
    id:      medicine._id,
    name:    medicine.name,
    salt:    medicine.salt,
    mrp:     firstBatch?.mrp ?? medicine.mrp,
    stock:   medicine.currentStock,
    batch:   firstBatch?.batchNo ?? '—',
    exp:     firstBatch?.expiryDate ? new Date(firstBatch.expiryDate).toLocaleDateString('en-IN', { month: '2-digit', year: 'numeric' }) : '—',
    gst:     medicineGstPct(medicine),
    gstPct:  medicineGstPct(medicine),
    hsnCode: medicine.hsnCode || '',
    batches: allBatches.map(b => ({
      _id: b._id,
      batchId: b._id,
      batchNo: b.batchNo,
      qty: b.qty,
      availableQty: b.availableQty,
      mrp: b.mrp,
      ptr: b.mrp,
      gstPct: Number(b.gst) || 0,
      expiry: b.expiryDate ? new Date(b.expiryDate).toLocaleDateString('en-IN', { month: '2-digit', year: 'numeric' }) : '—',
      expiryDate: b.expiryDate,
    })),
  }, 'Medicine found'));
});



// ────────────────────────────────────────────────────────────────────────────
// GET /api/franchise/pos/customers/search?q=&page=
// Search customers for POS
// ────────────────────────────────────────────────────────────────────────────
export const searchCustomers = asyncHandler(async (req, res) => {
  const { q = '', page = 1, limit = 20 } = req.query;
  const Customer = getCustomerModel(req.db);

  const filter = { isActive: true };
  if (q) filter.$or = [
    { name: new RegExp(escapeRegex(q), 'i') },
    { phone: new RegExp(escapeRegex(q), 'i') },
    { customerId: new RegExp(escapeRegex(q), 'i') },
  ];

  const skip = (Number(page) - 1) * Number(limit);
  const [customers, total] = await Promise.all([
    Customer.find(filter).sort({ totalPurchase: -1 }).skip(skip).limit(Number(limit)).lean(),
    Customer.countDocuments(filter),
  ]);

  const result = customers.map(c => ({
    id:            c._id,
    customerId:    c.customerId,
    name:          c.name,
    phone:         c.phone,
    email:         c.email,
    orders:        0,
    totalPurchase: `₹${(c.totalPurchase || 0).toLocaleString('en-IN')}`,
    due:           c.dueAmount > 0 ? `₹${c.dueAmount.toLocaleString('en-IN')}` : '₹0',
    credit:        c.walletBalance || 0,
    tier:          c.tier,
  }));

  return res.status(200).json(new apiResponse(200, {
    customers: result, total,
    totalPages: Math.ceil(total / Number(limit)),
    currentPage: Number(page),
  }, 'Customers fetched'));
});

// ────────────────────────────────────────────────────────────────────────────
// POST /api/franchise/pos/customers
// Add new customer from POS
// ────────────────────────────────────────────────────────────────────────────
export const addCustomer = asyncHandler(async (req, res) => {
  const { name, phone, email, address, dob, gender } = req.body;
  if (!name || !phone) return res.status(400).json(new apiResponse(400, null, 'Name and phone are required'));

  const Customer = getCustomerModel(req.db);

  // Auto-generate customer ID
  const count = await Customer.countDocuments();
  const customerId = `CUS${String(count + 1).padStart(3, '0')}`;

  const customer = await Customer.create({ name, phone, email, address, dob, gender, customerId });

  return res.status(201).json(new apiResponse(201, {
    id:         customer._id,
    customerId: customer.customerId,
    name:       customer.name,
    phone:      customer.phone,
  }, 'Customer added successfully'));
});

// ── Batch picking shared by hold-bill resume and invoice creation ──
const hasChosenBatch = (item) =>
  (!!item.batchId && String(item.batchId) !== String(item.medicineId)) ||
  (!!item.batchNo && item.batchNo !== '—');

/** The batch chosen on a bill line: by batchId, else by batch number */
const findChosenBatch = (batches, item) =>
  batches.find((b) => String(b._id) === String(item.batchId)) ||
  batches.find((b) => item.batchNo && String(b.batchNo).trim() === String(item.batchNo).trim());

/** In-stock, unexpired batches of a medicine, earliest expiry first */
const getUsableBatches = async (MedicineBatch, medicineId) => {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const batches = await MedicineBatch.find({ medicineId, qty: { $gt: 0 }, isActive: true })
    .sort({ expiryDate: 1 }).lean();
  return batches.filter((b) => !b.expiryDate || new Date(b.expiryDate) >= today);
};

/**
 * Splits qty over batches: the chosen batch first, then FIFO.
 * `used` (batchId → qty) carries what earlier lines of the same bill already took.
 */
const allocateBatches = (usable, item, used) => {
  const chosen = findChosenBatch(usable, item);
  const ordered = chosen ? [chosen, ...usable.filter((b) => b !== chosen)] : usable;
  const parts = [];
  let remaining = Number(item.qty) || 0;
  for (const batch of ordered) {
    if (remaining <= 0) break;
    const id = String(batch._id);
    const take = Math.min(remaining, (Number(batch.qty) || 0) - (used.get(id) || 0));
    if (take <= 0) continue;
    used.set(id, (used.get(id) || 0) + take);
    parts.push({ batch, qty: take });
    remaining -= take;
  }
  return { chosen, parts, missing: remaining };
};

/**
 * Matches held items to current stock, so the cart shows the right MRP per batch.
 * Every line first gets its own held batch. If that no longer covers the quantity,
 * the rest becomes separate lines from other batches (FIFO), each at its own MRP.
 */
const resolveHoldItems = async (MedicineBatch, items = []) => {
  const used = new Map();
  const notices = [];
  const lines = [];

  // 1. Reserve each line's own batch before anyone's shortfall is filled
  for (const item of items) {
    const usable = item.medicineId ? await getUsableBatches(MedicineBatch, item.medicineId) : [];
    const chosen = findChosenBatch(usable, item);
    // An expired pick is kept as it is: the cashier must choose another batch, not us
    let expired = false;
    if (item.medicineId && !chosen && hasChosenBatch(item)) {
      const inStock = await MedicineBatch.find({ medicineId: item.medicineId, qty: { $gt: 0 }, isActive: true }).lean();
      expired = !!findChosenBatch(inStock, item);
      if (expired) notices.push(`${item.medicineName || 'Medicine'}: batch ${item.batchNo} has expired — remove it and choose another batch`);
    }
    const own = chosen ? allocateBatches([chosen], item, used).parts : [];
    lines.push({ item, usable, chosen, own, keep: expired || !usable.length });
  }

  // 2. Fill shortfalls and build one cart line per batch
  const resolved = [];
  for (const { item, usable, chosen, own, keep } of lines) {
    if (keep) { resolved.push({ ...item }); continue; }
    const name = item.medicineName || 'Medicine';
    const wanted = Number(item.qty) || 0;
    const short = wanted - own.reduce((s, p) => s + p.qty, 0);
    const { parts: fill, missing } = allocateBatches(usable, { qty: short }, used);

    for (const { batch, qty } of [...own, ...fill]) {
      const heldMrp = Number(item.mrp) || 0;
      const mrp = Number(batch.mrp) || heldMrp;
      if (batch !== chosen && hasChosenBatch(item)) {
        notices.push(`${name}: ${qty} taken from batch ${batch.batchNo} at ₹${mrp} (batch ${item.batchNo || '—'} is short)`);
      } else if (mrp !== heldMrp) {
        notices.push(`${name}: MRP of batch ${batch.batchNo} is now ₹${mrp} (was ₹${heldMrp})`);
      }
      const same = resolved.find((x) => x.batchId === String(batch._id));
      const line = same || {
        ...item,
        batchId: String(batch._id),
        batchNo: batch.batchNo,
        exp: batch.expiryDate
          ? new Date(batch.expiryDate).toLocaleDateString('en-IN', { month: '2-digit', year: 'numeric' }) : '',
        stock: batch.qty,
        mrp,
        gstPct: batch !== chosen && batch.gst > 0 ? batch.gst : item.gstPct,
        qty: 0,
      };
      line.qty += qty;
      line.amount = +(line.mrp * line.qty * (1 - (Number(line.discountPct) || 0) / 100)).toFixed(2);
      if (!same) resolved.push(line);
    }
    if (missing > 0) notices.push(`${name}: only ${wanted - missing} of ${wanted} in stock`);
  }
  return { items: resolved, notices };
};

/**
 * One bill line has one MRP. Returns a message when a line's chosen batch is short
 * and the rest would come from a batch with a different MRP, else null.
 */
const findPriceMismatch = async (MedicineBatch, items = []) => {
  const used = new Map();
  for (const item of items) {
    if (!mongoose.isValidObjectId(item.medicineId)) continue;
    const usable = await getUsableBatches(MedicineBatch, item.medicineId);
    const { chosen, parts } = allocateBatches(usable, item, used);
    if (!hasChosenBatch(item)) continue;
    const mrp = chosen ? chosen.mrp : Number(item.mrp) || 0;
    const other = parts.find((p) => p.batch !== chosen && p.batch.mrp !== mrp);
    if (!other) continue;
    const available = parts.filter((p) => p.batch === chosen).reduce((s, p) => s + p.qty, 0);
    return `${item.medicineName || 'Medicine'}: batch ${item.batchNo || ''} has only ${available} left. Reduce its quantity and add batch ${other.batch.batchNo} (₹${other.batch.mrp}) separately`;
  }
  return null;
};

// ────────────────────────────────────────────────────────────────────────────
// GET /api/franchise/pos/hold-bills
// List all active hold bills for today
// ────────────────────────────────────────────────────────────────────────────
export const getHoldBills = asyncHandler(async (req, res) => {
  const HoldBill = getHoldBillModel(req.db);

  // Paginates only when ?page= is sent; the POS screens' hold-bill pickers still get every bill
  const pg = getPagination(req.query);
  const filter = { isActive: true };
  let q = HoldBill.find(filter).sort({ createdAt: -1 });
  if (pg.enabled) q = q.skip(pg.skip).limit(pg.limit);
  const [bills, total] = await Promise.all([
    q.lean(),
    pg.enabled ? HoldBill.countDocuments(filter) : null,
  ]);

  const result = bills.map(b => ({
    id:           b._id.toString(),
    holdId:       b.holdId || b._id.toString().slice(-6).toUpperCase(),
    name:         b.customerName,
    items:        b.items?.length || 0,
    amount:       b.totalAmt,
    time:         new Date(b.createdAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true }),
    note:         b.note,
  }));

  return res.status(200).json({
    ...new apiResponse(200, result, 'Hold bills fetched'),
    pagination: paginationMeta(pg, total ?? result.length),
  });
});

// ────────────────────────────────────────────────────────────────────────────
// POST /api/franchise/pos/hold-bills
// Save a new hold bill
// ────────────────────────────────────────────────────────────────────────────
export const createHoldBill = asyncHandler(async (req, res) => {
  const { customerName, customerId, items, subtotal, discountAmt, totalAmt, note } = req.body;
  const HoldBill = getHoldBillModel(req.db);

  const count = await HoldBill.countDocuments();
  const holdId = `HB${String(count + 1).padStart(3, '0')}`;

  const bill = await HoldBill.create({
    holdId, customerName: customerName || 'Walk-In Customer',
    customerId, items, subtotal, discountAmt, totalAmt, note, isActive: true,
  });

  return res.status(201).json(new apiResponse(201, {
    id:     bill._id,
    holdId: bill.holdId,
  }, 'Bill held successfully'));
});

// ────────────────────────────────────────────────────────────────────────────
// GET /api/franchise/pos/hold-bills/:id
// Get a single hold bill by ID (full items array for resume)
// ────────────────────────────────────────────────────────────────────────────
export const getHoldBillById = asyncHandler(async (req, res) => {
  const HoldBill = getHoldBillModel(req.db);
  const bill = await HoldBill.findById(req.params.id).lean();
  console.log('[getHoldBillById] id:', req.params.id, '| found:', !!bill, '| items count:', bill?.items?.length, '| items:', JSON.stringify(bill?.items?.slice(0,2)));
  if (!bill || !bill.isActive) {
    return res.status(404).json(new apiResponse(404, null, 'Hold bill not found'));
  }
  const { items, notices } = await resolveHoldItems(getMedicineBatchModel(req.db), bill.items);
  return res.status(200).json(new apiResponse(200, {
    id:           bill._id,
    _id:          bill._id,
    holdId:       bill.holdId,
    customerName: bill.customerName,
    customerId:   bill.customerId || null,
    items,
    notices, // batch changes the cashier should know about
    subtotal:     bill.subtotal,
    totalAmt:     bill.totalAmt,
    note:         bill.note,
    createdAt:    bill.createdAt,
  }, 'Hold bill fetched'));
});

// ────────────────────────────────────────────────────────────────────────────
// DELETE /api/franchise/pos/hold-bills/:id
// Delete/dismiss a held bill
// ────────────────────────────────────────────────────────────────────────────
export const deleteHoldBill = asyncHandler(async (req, res) => {
  const HoldBill = getHoldBillModel(req.db);
  await HoldBill.findByIdAndUpdate(req.params.id, { isActive: false });
  return res.status(200).json(new apiResponse(200, null, 'Hold bill deleted'));
});

// ────────────────────────────────────────────────────────────────────────────
// POST /api/franchise/pos/sales/invoice
// Create a new sale invoice (main POS checkout)
// ────────────────────────────────────────────────────────────────────────────
// Expired stock must never be billed. Returns a message for the first item whose
// chosen batch (or, if none was chosen, every batch in stock) has expired, else null.
// A batch that expires today can still be sold.
const findExpiredItem = async (MedicineBatch, items = []) => {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const isExpired = (b) => b.expiryDate && new Date(b.expiryDate) < today;
  for (const item of items) {
    if (!mongoose.isValidObjectId(item.medicineId)) continue;
    const base = { medicineId: item.medicineId };
    let candidates = [];
    if (item.batchId && String(item.batchId) !== String(item.medicineId) && mongoose.isValidObjectId(item.batchId)) {
      candidates = await MedicineBatch.find({ ...base, _id: item.batchId }).lean();
    }
    if (!candidates.length && item.batchNo && item.batchNo !== '—') {
      candidates = await MedicineBatch.find({ ...base, batchNo: String(item.batchNo), qty: { $gt: 0 }, isActive: true }).lean();
    }
    if (!candidates.length) {
      candidates = await MedicineBatch.find({ ...base, qty: { $gt: 0 }, isActive: true }).lean();
    }
    if (candidates.length && candidates.every(isExpired)) {
      const b = candidates[0];
      return `${item.medicineName || item.name || 'Medicine'}: batch ${b.batchNo} expired on ${new Date(b.expiryDate).toLocaleDateString('en-IN')} — remove it or choose another batch`;
    }
  }
  return null;
};

/** Applies batch qty changes [{ batchNo, qty: ± }] to the embedded Medicine.batches[] too,
 *  because every medicine save rebuilds currentStock from them. */
const syncEmbeddedBatches = async (Medicine, medicineId, changes) => {
  if (!changes.length) return;
  try {
    const norm = (v) => String(v || '').trim().toLowerCase();
    const med = await Medicine.findById(medicineId);
    let touched = false;
    for (const c of changes) {
      const eb = med?.batches?.find((x) => norm(x.batchNo) === norm(c.batchNo));
      if (!eb) continue;
      eb.availableQty = Math.max(0, (eb.availableQty ?? eb.quantity ?? 0) + c.qty);
      touched = true;
    }
    if (touched) await med.save();
  } catch (e) {
    console.error('[POS] embedded batch sync failed:', e.message);
  }
};

/**
 * Takes the stock of every line of a saved sale: chosen batch first, then FIFO over
 * unexpired batches. Updates currentStock, MedicineBatch and the embedded batches, and
 * records on the invoice line which batches were used (needed for print and returns).
 */
const deductSaleStock = async (db, invoice) => {
  const Medicine      = getMedicineModel(db);
  const MedicineBatch = getMedicineBatchModel(db);
  const SaleInvoice   = getSaleInvoiceModel(db);
  for (let idx = 0; idx < invoice.items.length; idx++) {
    const item = invoice.items[idx];
    const qty = Number(item.qty) || 0;
    if (!item.medicineId || qty <= 0) continue;

    await Medicine.findByIdAndUpdate(item.medicineId, { $inc: { currentStock: -qty } });
    const usable = await getUsableBatches(MedicineBatch, item.medicineId);
    const taken = allocateBatches(usable, item, new Map()).parts
      .map((p) => ({ batchId: p.batch._id, batchNo: p.batch.batchNo, qty: p.qty }));
    if (!taken.length) continue;

    for (const t of taken) await MedicineBatch.findByIdAndUpdate(t.batchId, { $inc: { qty: -t.qty } });
    await syncEmbeddedBatches(Medicine, item.medicineId, taken.map((t) => ({ batchNo: t.batchNo, qty: -t.qty })));
    try {
      await SaleInvoice.updateOne({ _id: invoice._id }, { $set: {
        [`items.${idx}.batchId`]: taken[0].batchId,
        [`items.${idx}.batchNo`]: taken.map((t) => t.batchNo).join('+'),
        [`items.${idx}.batchParts`]: taken,
      } });
    } catch (e) {
      console.error('[POS] invoice batch update failed:', e.message);
    }
  }
};

/** Puts returned stock back into the batches it was sold from (mirror of deductSaleStock) */
const restoreReturnStock = async (db, lines) => {
  const Medicine      = getMedicineModel(db);
  const MedicineBatch = getMedicineBatchModel(db);
  for (const l of lines) {
    if (!l.medicineId) continue;
    await Medicine.findByIdAndUpdate(l.medicineId, { $inc: { currentStock: l._retQty } });

    const back = []; // { batchId, batchNo, qty }
    let left = l._retQty;
    // a line sold from several batches: refill the last one first, skipping earlier returns
    let skip = l._returnedBefore || 0;
    const parts = l._batchParts || [];
    for (const p of [...parts].reverse()) {
      const skipped = Math.min(skip, p.qty);
      skip -= skipped;
      const qty = Math.min(left, p.qty - skipped);
      if (qty <= 0) continue;
      back.push({ batchId: p.batchId, batchNo: p.batchNo, qty });
      left -= qty;
    }
    if (left > 0) {
      // older bills have only the batch number ("A" or "A+B"); manual returns may have none
      let batch = parts[0] && { _id: parts[0].batchId, batchNo: parts[0].batchNo };
      const find = (f) => MedicineBatch.findOne({ medicineId: l.medicineId, isActive: true, ...f })
        .sort({ expiryDate: 1 }).select('_id batchNo').lean();
      if (!batch && l.batchNo) {
        batch = await find({ batchNo: l.batchNo }) || await find({ batchNo: { $in: String(l.batchNo).split('+') } });
      }
      if (!batch) batch = await find({});
      if (batch) back.push({ batchId: batch._id, batchNo: batch.batchNo, qty: left });
    }

    for (const b of back) await MedicineBatch.findByIdAndUpdate(b.batchId, { $inc: { qty: b.qty } });
    await syncEmbeddedBatches(Medicine, l.medicineId, back);
  }
};

/** Fills missing GST% / HSN on bill lines from the Medicine master. True if a GST% was filled. */
const fillItemGst = async (Medicine, items) => {
  let filled = false;
  for (const item of items) {
    if (!item.medicineId) continue;
    const med = await Medicine.findById(item.medicineId).select('gstPercent gst hsnCode').lean().catch(() => null);
    if (!med) continue;
    if (!item.hsnCode) item.hsnCode = med.hsnCode || '';
    const masterGst = medicineGstPct(med);
    if (!(Number(item.gstPct) > 0) && masterGst > 0) {
      item.gstPct = masterGst;
      filled = true;
    }
  }
  return filled;
};

const sumAmount = (items) => (items || []).reduce((s, i) => s + (Number(i.amount) || 0), 0);

/** GST inside a bill (MRP includes GST); a bill-level discount is spread over the lines */
const gstInBill = (items, payable) => {
  const lineSum = sumAmount(items);
  const share = lineSum > 0 ? payable / lineSum : 1;
  return +items.reduce((s, i) => {
    const pct = Number(i.gstPct) || 0;
    return s + (Number(i.amount) || 0) * share * pct / (100 + pct);
  }, 0).toFixed(2);
};

export const createSaleInvoice = asyncHandler(async (req, res) => {
  const {
    customerId, customerName, customerPhone,
    items, subtotal, discountAmt, gstAmt, roundOff, totalAmt,
    paymentMode, paidAmt, dueAmt, notes,
  } = req.body;

  if (!items?.length) return res.status(400).json(new apiResponse(400, null, 'Cart is empty'));

  const expiredMsg = await findExpiredItem(getMedicineBatchModel(req.db), items);
  if (expiredMsg) return res.status(400).json(new apiResponse(400, null, expiredMsg));
  const priceMsg = await findPriceMismatch(getMedicineBatchModel(req.db), items);
  if (priceMsg) return res.status(409).json(new apiResponse(409, null, priceMsg));

  const SaleInvoice = getSaleInvoiceModel(req.db);
  const Medicine    = getMedicineModel(req.db);
  const Customer    = getCustomerModel(req.db);

  // GST% / HSN source of truth = Medicine master. If an item's gstPct is missing/zero
  // (and the medicine's rate is > 0), fill it from the master — the invoice is always
  // built on that medicine's own GST%, never a fixed rate.
  let finalGstAmt = Number(gstAmt) || 0;
  const finalTotalAmt = Number(totalAmt) || 0;
  if (await fillItemGst(Medicine, items)) {
    // MRP includes GST: a filled-in rate changes the GST share, never the total.
    const payable = (Number(subtotal) || sumAmount(items)) - (Number(discountAmt) || 0);
    finalGstAmt = gstInBill(items, payable);
  }

  // Generate invoice number
  const today     = new Date();
  const year      = today.getFullYear();
  const invoiceNo = await nextDocNo(SaleInvoice, `INV-${year}-`);

  const invoice = await SaleInvoice.create({
    invoiceNo, invoiceDate: today,
    customerId, customerName: customerName || 'Walk-in Customer', customerPhone,
    items, subtotal, discountAmt, gstAmt: finalGstAmt, roundOff,
    totalAmt: finalTotalAmt, paymentMode, paidAmt, dueAmt,
    cashierName: 'Admin', status: 'Completed', notes,
  });

  await deductSaleStock(req.db, invoice);

  // Update customer totals
  if (customerId) {
    await Customer.findByIdAndUpdate(customerId, {
      $inc: { totalPurchase: totalAmt, dueAmount: dueAmt || 0 },
    });
  }

  return res.status(201).json(new apiResponse(201, {
    invoiceId: invoice._id,
    invoiceNo: invoice.invoiceNo,
  }, 'Invoice created successfully'));
});

// ────────────────────────────────────────────────────────────────────────────
// GET /api/franchise/pos/sales/invoice/:id
// Get invoice by ID (for reprint / return)
// ────────────────────────────────────────────────────────────────────────────
export const getSaleInvoice = asyncHandler(async (req, res) => {
  const SaleInvoice = getSaleInvoiceModel(req.db);
  const MedicineBatch = getMedicineBatchModel(req.db);
  const FranchiseSettings = getFranchiseSettingsModel(req.db);
  
  let invoice = await SaleInvoice.findById(req.params.id).lean();
  if (!invoice) return res.status(404).json(new apiResponse(404, null, 'Invoice not found'));
  
  // Populate batch details for each item
  if (invoice.items && invoice.items.length > 0) {
    // bills do not store the pack size, so read it from the medicine (works for old bills too)
    const meds = await getMedicineModel(req.db)
      .find({ _id: { $in: invoice.items.map((i) => i.medicineId).filter(Boolean) } })
      .select('packSize linkedGlobalMedicineId').lean();
    // medicines imported from the global master earlier did not copy the pack size
    const globalIds = meds.filter((m) => !m.packSize && m.linkedGlobalMedicineId).map((m) => m.linkedGlobalMedicineId);
    const globals = globalIds.length
      ? await getMedicineModel(mongoose.connection).find({ _id: { $in: globalIds } }).select('packSize').lean().catch(() => [])
      : [];
    const globalPack = new Map(globals.map((g) => [String(g._id), g.packSize]));
    const packOf = new Map(meds.map((m) => [String(m._id), m.packSize || globalPack.get(String(m.linkedGlobalMedicineId)) || '']));
    invoice.items = invoice.items.map((i) => ({ ...i, pack: packOf.get(String(i.medicineId)) || '' }));

    const populatedItems = await Promise.all(
      invoice.items.map(async (item) => {
        let batchData = null;
        
        // If batchId is different from medicineId, it's a real batch reference
        if (item.batchId && item.batchId !== item.medicineId) {
          try {
            batchData = await MedicineBatch.findById(item.batchId).lean();
          } catch (err) {
            // Batch not found, will try fallback below
          }
        } 
        
        // If no batch found yet, try to find the oldest/first batch for this medicine
        if (!batchData && item.medicineId) {
          try {
            batchData = await MedicineBatch.findOne({ 
              medicineId: item.medicineId, 
              isActive: true 
            })
            .sort({ expiryDate: 1 })
            .lean();
          } catch (err) {
            // No batch found in DB
          }
        }
        
        // Return item with populated batch data if available
        if (batchData) {
          return {
            ...item,
            batchId: batchData._id,
            // a line sold from two batches keeps both numbers ("A+B")
            batchNo: (item.batchParts?.length > 1 && item.batchNo) || batchData.batchNo || item.batchNo || 'MANUAL',
            expiryDate: batchData.expiryDate || item.expiryDate,
            ptr: batchData.ptr || item.ptr,
          };
        }
        
        return item;
      })
    );
    invoice.items = populatedItems;
  }
  
  // Get franchise details from Tenant model (main DB)
  let franchiseName = 'Pharmacy Store';
  let address = '';
  let phone = '';
  let email = '';
  let gstNo = '';
  let drugLicenseNo = '';
  
  try {
    // Get subdomain from headers to find tenant
    const subdomain = req.headers['x-tenant-id'];
    if (subdomain) {
      const tenant = await Tenant.findOne({ subdomain }).lean();
      if (tenant) {
        franchiseName = tenant.schoolName || 'Pharmacy Store';
        address = tenant.schoolAddress || tenant.addressLine1 || '';
        phone = tenant.schoolContact || tenant.franchiseAdminPhone || '';
        email = tenant.schoolEmail || tenant.franchiseAdminEmail || '';
        gstNo = tenant.gstNo || '';
        drugLicenseNo = tenant.estNo || '';
      }
    }
  } catch (err) {
    console.log('DEBUG: Error fetching tenant:', err.message);
  }
  
  // ✅ Settings (Business Profile + Printing) override tenant defaults — GSTIN is dynamic
  let printing = {};
  let stateName = '';
  let fssaiNo = '';
  let logo = '';
  try {
    if (req.db) {
      const Settings = getFranchiseSettingsModel(req.db);
      // one settings doc per tenant DB — fall back to any doc if tenantId doesn't match exactly
      const st = (await Settings.findOne({ tenantId: req.tenant._id }).lean())
              || (await Settings.findOne({}).sort({ updatedAt: -1 }).lean());
      const bp = st?.businessProfile || {};
      franchiseName = bp.storeName || franchiseName;
      address       = bp.address   || address;
      phone         = bp.phone     || phone;
      email         = bp.email     || email;
      gstNo         = bp.gstin     || gstNo;
      drugLicenseNo = bp.drugLicense || drugLicenseNo;
      stateName     = bp.stateName || '';
      fssaiNo       = bp.fssaiNo   || '';
      logo          = bp.logo      || '';
      printing      = st?.printing || {};
    }
  } catch (err) {
    console.log('DEBUG: Error fetching settings:', err.message);
  }

  // Enhance invoice with franchise details
  const enhancedInvoice = {
    ...invoice,
    franchiseName,
    address,
    phone,
    email,
    gstNo: printing.showGSTIN === false ? '' : gstNo,
    drugLicenseNo: printing.showDrugLicense === false ? '' : drugLicenseNo,
    stateName,
    fssaiNo,
    logo: printing.showLogo === false ? '' : logo,
    printSettings: {
      invoiceTemplate: printing.invoiceTemplate || 'classic',
      paperSize: printing.paperSize || 'A4',
      invoiceHeader: printing.invoiceHeader || '',
      invoiceFooter: printing.invoiceFooter || '',
      signature: printing.showSignature === false ? '' : (printing.signature || ''),
      signatoryName: printing.signatoryName || '',
      accentColor: printing.accentColor || '#0c3b73',
      autoPrint: !!printing.autoPrint,
    },
    termsAndConditions: invoice.termsAndConditions?.length
      ? invoice.termsAndConditions
      : (printing.termsAndConditions?.length ? printing.termsAndConditions : undefined),
  };
  
  return res.status(200).json(new apiResponse(200, enhancedInvoice, 'Invoice fetched'));
});

// ────────────────────────────────────────────────────────────────────────────
// GET /api/franchise/pos/sales/invoice-by-no/:invoiceNo
// Get invoice by invoice number (used by ReturnBill + ExchangeBill)
// ────────────────────────────────────────────────────────────────────────────
export const getSaleInvoiceByNo = asyncHandler(async (req, res) => {
  const SaleInvoice = getSaleInvoiceModel(req.db);
  const invoice = await SaleInvoice.findOne({
    invoiceNo: req.params.invoiceNo,
    isReturn:  false,
    status:    { $nin: ['Returned', 'Cancelled'] },
  }).lean();
  if (!invoice) return res.status(404).json(new apiResponse(404, null, 'Invoice not found'));
  // what the return / exchange screens may refund — same numbers the server will use
  const { returned, rateOf } = await getReturnState(SaleInvoice, invoice);
  invoice.items = (invoice.items || []).map((it) => ({
    ...it,
    refundRate:    rateOf(it),
    returnableQty: Math.max(0, (Number(it.qty) || 0) - (returned[lineKey(it)] || 0)),
  }));
  return res.status(200).json(new apiResponse(200, invoice, 'Invoice fetched'));
});

// ────────────────────────────────────────────────────────────────────────────
// POST /api/franchise/pos/sales/returns
// Process a return bill
// ────────────────────────────────────────────────────────────────────────────
/** Next free document number with a prefix, e.g. RTN-2026-0007 (safe vs unique index) */
const nextDocNo = async (Model, prefix) => {
  const last = await Model.findOne({ invoiceNo: new RegExp(`^${prefix}`) }).sort({ createdAt: -1 }).select('invoiceNo').lean();
  let n = last ? parseInt(String(last.invoiceNo).slice(prefix.length), 10) || 0 : 0;
  for (let i = 0; i < 25; i++) {
    n += 1;
    const candidate = `${prefix}${String(n).padStart(4, '0')}`;
    if (!(await Model.exists({ invoiceNo: candidate }))) return candidate;
  }
  return `${prefix}${Date.now()}`;
};

const round2 = (n) => Math.round(n * 100) / 100;
const nameKey = (i) => String(i.medicineName || '').trim().toLowerCase();
const lineKey = (i) => `${nameKey(i)}|${String(i.batchNo || '').trim().toLowerCase()}`;

/** Earlier returns of an invoice, and the price per unit the customer really paid */
const getReturnState = async (SaleInvoice, original) => {
  const prev = await SaleInvoice.find({ isReturn: true, originalInvoiceNo: original.invoiceNo, status: { $ne: 'Cancelled' } }).lean();
  const returned = {}; // lineKey → qty
  prev.forEach((r) => (r.items || []).forEach((it) => {
    returned[lineKey(it)] = (returned[lineKey(it)] || 0) + Math.abs(Number(it.qty) || 0);
  }));
  // bill-level discount and round-off are spread over the lines
  const lineSum = sumAmount(original.items);
  const share = lineSum > 0 ? (Number(original.totalAmt) || 0) / lineSum : 0;
  const sumTotal = (list) => list.reduce((s, r) => s + Math.abs(Number(r.totalAmt) || 0), 0);
  return {
    returned,
    rateOf: (it) => (Number(it.qty) ? Math.abs((Number(it.amount) || 0) / Number(it.qty)) * share : 0),
    refundLeft: Math.max(0, round2((Number(original.totalAmt) || 0) - sumTotal(prev))),
    // exchanges are settled in cash, only plain returns were set off against the due
    dueLeft: Math.max(0, (Number(original.dueAmt) || 0) - sumTotal(prev.filter((r) => String(r.invoiceNo).startsWith('RTN-')))),
  };
};

/** Validates return items (against the original bill when given) and prices them */
const prepareReturn = async (db, original, items) => {
  const Medicine = getMedicineModel(db);
  const state = original ? await getReturnState(getSaleInvoiceModel(db), original) : null;
  const lines = [];
  const errors = [];
  let refundLeft = state ? state.refundLeft : Infinity;

  for (const raw of items) {
    const retQty = Math.abs(parseInt(raw.retQty ?? raw.qty, 10) || 0);
    if (retQty <= 0) continue;

    let medicineId = raw.medicineId || null;
    let rate = Number(raw.mrp) || 0;
    let gstPct = Number(raw.gstPct) || 0;
    let sold = null;
    let returnedBefore = 0;

    if (original) {
      // match original line by medicineId → name+batch → name
      sold = (original.items || []).find(it => raw.medicineId && String(it.medicineId) === String(raw.medicineId) && (!raw.batchNo || String(it.batchNo || '') === String(raw.batchNo)))
          || (original.items || []).find(it => nameKey(it) === nameKey(raw) && String(it.batchNo || '') === String(raw.batchNo || ''))
          || (original.items || []).find(it => nameKey(it) === nameKey(raw));
      if (!sold) { errors.push(`${raw.medicineName || 'Item'} was not sold on ${original.invoiceNo}`); continue; }

      const k = lineKey(sold);
      returnedBefore = state.returned[k] || 0;
      const remaining = Math.abs(Number(sold.qty) || 0) - returnedBefore;
      if (retQty > remaining) {
        errors.push(`${sold.medicineName}: only ${Math.max(0, remaining)} can be returned (sold ${sold.qty}, already returned ${returnedBefore})`);
        continue;
      }
      state.returned[k] = returnedBefore + retQty;
      medicineId = sold.medicineId || medicineId;
      rate = state.rateOf(sold);
      gstPct = Number(sold.gstPct) || 0;
    } else if (!medicineId && raw.medicineName) {
      // Manual return without invoice → resolve medicine by name so stock is restored
      const med = await Medicine.findOne({ name: new RegExp(`^${escapeRegex(String(raw.medicineName).trim())}$`, 'i') }).select('_id').lean();
      medicineId = med?._id || null;
    }

    // never refund more than what was paid on the bill
    const amount = Math.min(round2(rate * retQty), refundLeft);
    refundLeft = round2(refundLeft - amount);
    lines.push({
      medicineId: medicineId || undefined,
      medicineName: sold?.medicineName || raw.medicineName,
      batchId: sold?.batchId,
      batchNo: sold?.batchNo || raw.batchNo || undefined,
      expiryDate: sold?.expiryDate,
      hsnCode: sold?.hsnCode,
      qty: -retQty,
      mrp: Number(sold?.mrp ?? raw.mrp) || rate,
      gstPct,
      amount: -amount,
      _retQty: retQty,
      _amount: amount,
      _returnedBefore: returnedBefore,
      _batchParts: sold?.batchParts,
    });
  }

  const total = round2(lines.reduce((s, l) => s + l._amount, 0));
  return {
    lines, errors, total,
    gstAmt: gstInBill(lines, -total),
    dueLeft: state?.dueLeft || 0,
    docItems: lines.map(({ _retQty, _amount, _returnedBefore, _batchParts, ...l }) => l),
  };
};

export const createReturnBill = asyncHandler(async (req, res) => {
  const { originalInvoiceNo, items, reason, customerName } = req.body;
  if (!items?.length) return res.status(400).json(new apiResponse(400, null, 'Return items are required'));

  const SaleInvoice   = getSaleInvoiceModel(req.db);
  const Customer      = getCustomerModel(req.db);

  // ── Validate against the ORIGINAL invoice (when given) ──
  let original = null;
  if (originalInvoiceNo && String(originalInvoiceNo).trim()) {
    original = await SaleInvoice.findOne({ invoiceNo: String(originalInvoiceNo).trim(), isReturn: { $ne: true } }).lean();
    if (!original) return res.status(404).json(new apiResponse(404, null, `Invoice ${originalInvoiceNo} not found`));
  }

  const { lines, errors, total: totalReturnAmt, gstAmt, dueLeft, docItems } = await prepareReturn(req.db, original, items);
  if (errors.length) return res.status(400).json(new apiResponse(400, { errors }, errors.join('; ')));
  if (!lines.length) return res.status(400).json(new apiResponse(400, null, 'Enter a return quantity for at least one item'));

  const year = new Date().getFullYear();
  const invoiceNo = await nextDocNo(SaleInvoice, `RTN-${year}-`);

  const returnInvoice = await SaleInvoice.create({
    invoiceNo, invoiceDate: new Date(),
    customerId: original?.customerId,
    customerName: original?.customerName || customerName || 'Walk-in Customer',
    customerPhone: original?.customerPhone,
    items: docItems,
    subtotal: -totalReturnAmt,
    gstAmt,
    totalAmt: -totalReturnAmt,
    paymentMode: original?.paymentMode && original.paymentMode !== 'Split' ? original.paymentMode : 'Cash',
    isReturn: true, status: 'Returned',
    originalInvoiceNo: original?.invoiceNo || originalInvoiceNo || undefined,
    returnReason: reason || 'Customer return',
    notes: `Return for ${original?.invoiceNo || originalInvoiceNo || '—'} — ${reason || ''}`,
  });

  await restoreReturnStock(req.db, lines);

  // ── Customer: reduce outstanding first, then lifetime purchase ──
  if (original?.customerId) {
    const dueReduce = Math.min(dueLeft, totalReturnAmt);
    await Customer.findByIdAndUpdate(original.customerId, {
      $inc: { totalPurchase: -totalReturnAmt, dueAmount: -dueReduce },
    });
  }

  return res.status(201).json(new apiResponse(201, {
    returnId:   returnInvoice._id,
    returnNo:   returnInvoice.invoiceNo,
    returnAmt:  totalReturnAmt,
  }, 'Return processed successfully'));
});

// ────────────────────────────────────────────────────────────────────────────
// POST /api/franchise/pos/sales/exchange
// Exchange bill — return old + create new sale
// ────────────────────────────────────────────────────────────────────────────
export const createExchangeBill = asyncHandler(async (req, res) => {
  const { returnItems, newItems, paymentMode = 'Cash', originalInvoiceNo } = req.body;
  if (!returnItems?.length || !newItems?.length) {
    return res.status(400).json(new apiResponse(400, null, 'Add both return and new items'));
  }

  const SaleInvoice   = getSaleInvoiceModel(req.db);
  const Medicine      = getMedicineModel(req.db);
  const MedicineBatch = getMedicineBatchModel(req.db);
  const Customer      = getCustomerModel(req.db);

  // ── Check everything first, so a refused exchange changes nothing ──
  let original = null;
  if (originalInvoiceNo && String(originalInvoiceNo).trim()) {
    original = await SaleInvoice.findOne({ invoiceNo: String(originalInvoiceNo).trim(), isReturn: { $ne: true } }).lean();
    if (!original) return res.status(404).json(new apiResponse(404, null, `Invoice ${originalInvoiceNo} not found`));
  }
  const expiredMsg = await findExpiredItem(MedicineBatch, newItems);
  if (expiredMsg) return res.status(400).json(new apiResponse(400, null, expiredMsg));
  const priceMsg = await findPriceMismatch(MedicineBatch, newItems);
  if (priceMsg) return res.status(409).json(new apiResponse(409, null, priceMsg));

  const ret = await prepareReturn(req.db, original, returnItems);
  if (ret.errors.length) return res.status(400).json(new apiResponse(400, { errors: ret.errors }, ret.errors.join('; ')));
  if (!ret.lines.length) return res.status(400).json(new apiResponse(400, null, 'Enter a return quantity for at least one item'));

  await fillItemGst(Medicine, newItems);
  const totalNewAmt = round2(sumAmount(newItems));

  // ── Return part ──
  const year = new Date().getFullYear();
  const returnInvoice = await SaleInvoice.create({
    invoiceNo: await nextDocNo(SaleInvoice, `EXC-RTN-${year}-`), invoiceDate: new Date(),
    customerId: original?.customerId,
    customerName: original?.customerName || 'Exchange Return',
    customerPhone: original?.customerPhone,
    items: ret.docItems,
    subtotal: -ret.total, gstAmt: ret.gstAmt, totalAmt: -ret.total,
    paymentMode, isReturn: true, status: 'Returned',
    originalInvoiceNo: original?.invoiceNo,
    returnReason: 'Exchange',
    notes: `Exchange return for ${originalInvoiceNo || '—'}`,
  });
  await restoreReturnStock(req.db, ret.lines);

  // ── New sale part ──
  const newSale = await SaleInvoice.create({
    invoiceNo: await nextDocNo(SaleInvoice, `INV-${year}-`), invoiceDate: new Date(),
    customerId: original?.customerId,
    customerName: original?.customerName || 'Walk-in Customer',
    customerPhone: original?.customerPhone,
    items: newItems,
    subtotal: totalNewAmt, gstAmt: gstInBill(newItems, totalNewAmt), totalAmt: totalNewAmt,
    paymentMode, paidAmt: totalNewAmt, cashierName: 'Admin', status: 'Completed',
    notes: `Exchange for ${originalInvoiceNo || '—'}`,
  });
  await deductSaleStock(req.db, newSale);

  const netPayable = round2(totalNewAmt - ret.total);
  if (original?.customerId) {
    await Customer.findByIdAndUpdate(original.customerId, { $inc: { totalPurchase: netPayable } });
  }

  return res.status(201).json(new apiResponse(201, {
    newInvoiceId:  newSale._id,
    newInvoiceNo:  newSale.invoiceNo,
    returnNo:      returnInvoice.invoiceNo,
    returnAmt:     ret.total,
    netPayable,
  }, 'Exchange processed successfully'));
});

// ────────────────────────────────────────────────────────────────────────────
// POST /api/franchise/pos/sales/credit-sale
// Credit sale — create invoice with due amount
// ────────────────────────────────────────────────────────────────────────────
export const createCreditSale = asyncHandler(async (req, res) => {
  const { customerId, customerName, items, totalAmt, creditAmt, notes } = req.body;
  if (!customerId) return res.status(400).json(new apiResponse(400, null, 'Customer is required for credit sale'));
  if (!items?.length) return res.status(400).json(new apiResponse(400, null, 'Cart is empty'));

  const expiredMsg = await findExpiredItem(getMedicineBatchModel(req.db), items);
  if (expiredMsg) return res.status(400).json(new apiResponse(400, null, expiredMsg));
  const priceMsg = await findPriceMismatch(getMedicineBatchModel(req.db), items);
  if (priceMsg) return res.status(409).json(new apiResponse(409, null, priceMsg));

  const SaleInvoice = getSaleInvoiceModel(req.db);
  const Customer    = getCustomerModel(req.db);
  const Medicine    = getMedicineModel(req.db);

  const year  = new Date().getFullYear();
  const invoiceNo = await nextDocNo(SaleInvoice, `INV-${year}-`);
  await fillItemGst(Medicine, items);
  const subtotal = round2(sumAmount(items));

  const invoice = await SaleInvoice.create({
    invoiceNo, invoiceDate: new Date(),
    customerId, customerName,
    items, subtotal,
    discountAmt: Math.max(0, round2(subtotal - totalAmt)),
    gstAmt: gstInBill(items, totalAmt),
    totalAmt, paymentMode: 'Credit',
    paidAmt: totalAmt - creditAmt,
    dueAmt: creditAmt,
    status: 'Completed', notes,
  });

  // Update customer due
  await Customer.findByIdAndUpdate(customerId, { $inc: { dueAmount: creditAmt, totalPurchase: totalAmt } });

  await deductSaleStock(req.db, invoice);

  return res.status(201).json(new apiResponse(201, {
    invoiceId: invoice._id,
    invoiceNo: invoice.invoiceNo,
    dueAmt:    creditAmt,
  }, 'Credit sale created'));
});

// ────────────────────────────────────────────────────────────────────────────
// GET /api/franchise/pos/day-closing/summary
// Today's day closing summary for cashier
// ────────────────────────────────────────────────────────────────────────────
export const getDayClosingSummary = asyncHandler(async (req, res) => {
  const SaleInvoice = getSaleInvoiceModel(req.db);

  const todayStart = new Date(); todayStart.setHours(0, 0, 0, 0);
  const todayEnd   = new Date(); todayEnd.setHours(23, 59, 59, 999);

  const [salesAgg, returnAgg] = await Promise.all([
    SaleInvoice.aggregate([
      { $match: { invoiceDate: { $gte: todayStart, $lte: todayEnd }, status: 'Completed', isReturn: false } },
      { $group: {
        _id: null,
        total: { $sum: '$totalAmt' },
        count: { $sum: 1 },
        cash:  { $sum: { $cond: [{ $eq: ['$paymentMode', 'Cash'] }, '$totalAmt', 0] } },
        upi:   { $sum: { $cond: [{ $eq: ['$paymentMode', 'UPI'] },  '$totalAmt', 0] } },
        card:  { $sum: { $cond: [{ $eq: ['$paymentMode', 'Card'] }, '$totalAmt', 0] } },
        credit:{ $sum: { $cond: [{ $eq: ['$paymentMode', 'Credit'] },'$totalAmt', 0] } },
      }},
    ]),
    SaleInvoice.aggregate([
      { $match: { invoiceDate: { $gte: todayStart, $lte: todayEnd }, isReturn: true } },
      { $group: { _id: null, total: { $sum: { $abs: '$totalAmt' } }, count: { $sum: 1 }, cash: { $sum: { $cond: [{ $eq: ['$paymentMode', 'Cash'] }, { $abs: '$totalAmt' }, 0] } } } },
    ]),
  ]);

  const sales   = salesAgg[0]  || { total: 0, count: 0, cash: 0, upi: 0, card: 0, credit: 0 };
  const returns = returnAgg[0] || { total: 0, count: 0, cash: 0 };

  const openingCash = 5000; // Could come from previous day closing
  const expenses    = 0;
  const netSales    = sales.total - returns.total;
  const expectedCash = openingCash + sales.cash - returns.cash - expenses;

  const today = new Date();
  return res.status(200).json(new apiResponse(200, {
    date:           today.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }),
    openingCash,
    transactions:   sales.count,
    totalSales:     sales.total,
    salesReturns:   returns.total,
    netSales,
    payments: {
      cash:   sales.cash,
      upi:    sales.upi,
      card:   sales.card,
      credit: sales.credit,
    },
    expenses,
    closingCash: expectedCash,
    previousClose: today.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) + ', 9:05 PM',
  }, 'Day closing summary fetched'));
});

// ────────────────────────────────────────────────────────────────────────────
// POST /api/franchise/pos/day-closing
// Submit day closing
// ────────────────────────────────────────────────────────────────────────────
export const submitDayClosing = asyncHandler(async (req, res) => {
  const { physicalCash, closingNote } = req.body;
  const DayClosing  = getDayClosingModel(req.db);
  const SaleInvoice = getSaleInvoiceModel(req.db);

  const todayStart = new Date(); todayStart.setHours(0, 0, 0, 0);
  const todayEnd   = new Date(); todayEnd.setHours(23, 59, 59, 999);
  const dateStr    = todayStart.toISOString().split('T')[0];

  // Check if already closed
  const existing = await DayClosing.findOne({ date: dateStr });
  if (existing) return res.status(400).json(new apiResponse(400, null, 'Day already closed'));

  const [salesAgg, returnAgg] = await Promise.all([
    SaleInvoice.aggregate([
      { $match: { invoiceDate: { $gte: todayStart, $lte: todayEnd }, status: 'Completed', isReturn: false } },
      { $group: { _id: null, total: { $sum: '$totalAmt' }, count: { $sum: 1 },
        cash:  { $sum: { $cond: [{ $eq: ['$paymentMode', 'Cash'] }, '$totalAmt', 0] } },
        upi:   { $sum: { $cond: [{ $eq: ['$paymentMode', 'UPI'] },  '$totalAmt', 0] } },
        card:  { $sum: { $cond: [{ $eq: ['$paymentMode', 'Card'] }, '$totalAmt', 0] } },
      }},
    ]),
    SaleInvoice.aggregate([
      { $match: { invoiceDate: { $gte: todayStart, $lte: todayEnd }, isReturn: true } },
      { $group: { _id: null, total: { $sum: { $abs: '$totalAmt' } }, cash: { $sum: { $cond: [{ $eq: ['$paymentMode', 'Cash'] }, { $abs: '$totalAmt' }, 0] } } } },
    ]),
  ]);

  const sales   = salesAgg[0]  || { total: 0, count: 0, cash: 0, upi: 0, card: 0 };
  const returns = returnAgg[0] || { total: 0, cash: 0 };
  const openingCash   = 5000;
  const expenses      = 0;
  const expectedCash  = openingCash + sales.cash - returns.cash - expenses;
  const cashDiff      = (parseFloat(physicalCash) || 0) - expectedCash;

  const closing = await DayClosing.create({
    date: dateStr,
    openingCash,
    totalSales:   sales.total,
    salesReturns: returns.total,
    netSales:     sales.total - returns.total,
    transactions: sales.count,
    payments:     { cash: sales.cash, upi: sales.upi, card: sales.card },
    expenses,
    expectedCash,
    physicalCash: parseFloat(physicalCash) || 0,
    cashDifference: cashDiff,
    closingNote,
    closedAt: new Date(),
    closedByName: 'Admin',
    status: 'Closed',
  });

  return res.status(201).json(new apiResponse(201, {
    closingId:     closing._id,
    date:          dateStr,
    netSales:      closing.netSales,
    transactions:  closing.transactions,
    cashDifference: cashDiff,
  }, 'Day closed successfully'));
});

// ─────────────────────────────────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────────────────────
// Shared filter for invoice/order lists: period (today|week|month), from/to, search
// ─────────────────────────────────────────────────────────────────────────────
const buildInvoiceListFilter = ({ period, from, to, search }) => {
  const filter = {};
  if (search) filter.$or = [
    { invoiceNo:    new RegExp(escapeRegex(search), 'i') },
    { customerName: new RegExp(escapeRegex(search), 'i') },
    { customerPhone: new RegExp(escapeRegex(search), 'i') },
  ];
  if (from || to) {
    filter.invoiceDate = {};
    if (from) { const d = new Date(from); d.setHours(0,0,0,0);  filter.invoiceDate.$gte = d; }
    if (to)   { const d = new Date(to);   d.setHours(23,59,59,999); filter.invoiceDate.$lte = d; }
  } else if (period && period !== 'all') {
    const start = new Date(); start.setHours(0,0,0,0);
    if (period === 'week')  start.setDate(start.getDate() - 6);
    if (period === 'month') start.setDate(1);
    filter.invoiceDate = { $gte: start };
  }
  return filter;
};

// GET /api/franchise/pos/invoices?page=&limit=&from=&to=&status=
// List all sale invoices with pagination (for Billing history page)
// ─────────────────────────────────────────────────────────────────────────────
export const getPosInvoices = asyncHandler(async (req, res) => {
  const { page = 1, limit = 20, from, to, status, search = '', period } = req.query;
  const SaleInvoice = getSaleInvoiceModel(req.db);

  const baseFilter = buildInvoiceListFilter({ period, from, to, search });
  const filter = { ...baseFilter };
  // Paid / Due / Partial are derived from amounts; the rest are stored statuses
  if (status === 'Paid')         Object.assign(filter, { status: 'Completed', dueAmt: { $lte: 0 } });
  else if (status === 'Due')     Object.assign(filter, { status: 'Completed', dueAmt: { $gt: 0 }, paidAmt: { $lte: 0 } });
  else if (status === 'Partial') Object.assign(filter, { status: 'Completed', dueAmt: { $gt: 0 }, paidAmt: { $gt: 0 } });
  else if (status && status !== 'All') filter.status = status;

  const skip = (Number(page) - 1) * Number(limit);
  const [invoices, total] = await Promise.all([
    SaleInvoice.find(filter).sort({ invoiceDate: -1 }).skip(skip).limit(Number(limit)).lean(),
    SaleInvoice.countDocuments(filter),
  ]);

  const todayStart = new Date(); todayStart.setHours(0,0,0,0);
  const [todaySales, periodAgg] = await Promise.all([
    SaleInvoice.aggregate([
      { $match: { invoiceDate: { $gte: todayStart }, status: { $ne: 'Cancelled' } } },
      { $group: { _id: null, total: { $sum: '$totalAmt' }, count: { $sum: 1 } } },
    ]),
    // KPI cards cover the whole period/search, not just the current page
    SaleInvoice.aggregate([
      { $match: { ...baseFilter, status: { $ne: 'Cancelled' } } },
      { $group: {
        _id: null,
        count: { $sum: 1 },
        sales: { $sum: '$totalAmt' },
        collected: { $sum: { $cond: [{ $lte: [{ $ifNull: ['$dueAmt', 0] }, 0] }, '$totalAmt', 0] } },
        due: { $sum: { $ifNull: ['$dueAmt', 0] } },
      } },
    ]),
  ]);

  return res.status(200).json(new apiResponse(200, {
    invoices: invoices.map(inv => ({
      _id:          inv._id,
      invoiceNo:    inv.invoiceNo,
      customerName: inv.customerName || 'Walk-in Customer',
      customerPhone:inv.customerPhone || '',
      invoiceDate:  inv.invoiceDate,
      totalAmt:     inv.totalAmt,
      discount:     inv.discount || 0,
      netAmt:       inv.netAmt   || inv.totalAmt,
      paymentMode:  inv.paymentMode || 'Cash',
      status:       inv.status || 'Completed',
      paidAmt:      inv.paidAmt || 0,
      dueAmt:       inv.dueAmt  || 0,
      items:        inv.items?.length || 0,
    })),
    total,
    totalPages:  Math.max(1, Math.ceil(total / Number(limit))),
    currentPage: Number(page),
    summary: {
      total:     periodAgg[0]?.count     || 0,
      sales:     periodAgg[0]?.sales     || 0,
      collected: periodAgg[0]?.collected || 0,
      due:       periodAgg[0]?.due       || 0,
    },
    todaySales:  todaySales[0]?.total || 0,
    todayCount:  todaySales[0]?.count || 0,
  }, 'Invoices fetched'));
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/franchise/pos/orders?page=&limit=&status=
// List all orders (alias for invoices — used by Orders.jsx)
// ─────────────────────────────────────────────────────────────────────────────
export const getPosOrders = asyncHandler(async (req, res) => {
  const { page = 1, limit = 20, status, search = '', period, from, to } = req.query;
  const SaleInvoice = getSaleInvoiceModel(req.db);

  const baseFilter = buildInvoiceListFilter({ period, from, to, search });
  const filter = { ...baseFilter };
  if (status && status !== 'All') filter.status = status;

  const skip = (Number(page) - 1) * Number(limit);
  const [orders, total, byStatus] = await Promise.all([
    SaleInvoice.find(filter).sort({ invoiceDate: -1 }).skip(skip).limit(Number(limit)).lean(),
    SaleInvoice.countDocuments(filter),
    SaleInvoice.aggregate([
      { $match: baseFilter },
      { $group: { _id: '$status', count: { $sum: 1 }, sales: { $sum: { $ifNull: ['$netAmt', '$totalAmt'] } } } },
    ]),
  ]);
  const countOf = (st) => byStatus.find(b => b._id === st)?.count || 0;

  return res.status(200).json(new apiResponse(200, {
    orders: orders.map(o => ({
      _id:          o._id,
      orderId:      o.invoiceNo,
      customerName: o.customerName || 'Walk-in Customer',
      date:         o.invoiceDate,
      amount:       o.netAmt || o.totalAmt,
      paymentMode:  o.paymentMode || 'Cash',
      status:       o.status || 'Completed',
      items:        o.items?.length || 0,
    })),
    total,
    totalPages: Math.max(1, Math.ceil(total / Number(limit))),
    currentPage: Number(page),
    summary: {
      total:      byStatus.reduce((s, b) => s + b.count, 0),
      completed:  countOf('Completed'),
      held:       countOf('Held'),
      cancelled:  countOf('Cancelled'),
      returned:   countOf('Returned'),
      totalSales: byStatus.filter(b => b._id !== 'Cancelled').reduce((s, b) => s + (b.sales || 0), 0),
    },
  }, 'Orders fetched'));
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/franchise/pos/sales/invoice-by-no/:invoiceNo
// Look up invoice by invoice number string (for Return/Exchange)
// ─────────────────────────────────────────────────────────────────────────────
export const getSaleInvoiceByNumber = asyncHandler(async (req, res) => {
  const { invoiceNo } = req.params;
  const SaleInvoice = getSaleInvoiceModel(req.db);

  const invoice = await SaleInvoice.findOne({
    invoiceNo: { $regex: new RegExp(`^${invoiceNo}$`, 'i') },
  }).lean();

  if (!invoice) {
    return res.status(404).json(new apiResponse(404, null, `Invoice ${invoiceNo} not found`));
  }

  return res.status(200).json(new apiResponse(200, invoice, 'Invoice fetched'));
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/franchise/pos/sales/returns?page=&limit=&from=&to=
// List all return bills
// ─────────────────────────────────────────────────────────────────────────────
export const getSalesReturnsList = asyncHandler(async (req, res) => {
  const { page = 1, limit = 20, from, to, search = '' } = req.query;
  const SaleInvoice = getSaleInvoiceModel(req.db);

  const filter = { status: 'Returned' };
  if (search) filter.$or = [
    { invoiceNo:    new RegExp(escapeRegex(search), 'i') },
    { customerName: new RegExp(escapeRegex(search), 'i') },
  ];
  if (from || to) {
    filter.invoiceDate = {};
    if (from) { const d = new Date(from); d.setHours(0,0,0,0);  filter.invoiceDate.$gte = d; }
    if (to)   { const d = new Date(to);   d.setHours(23,59,59,999); filter.invoiceDate.$lte = d; }
  }

  const skip = (Number(page) - 1) * Number(limit);
  const [returns, total] = await Promise.all([
    SaleInvoice.find(filter).sort({ invoiceDate: -1 }).skip(skip).limit(Number(limit)).lean(),
    SaleInvoice.countDocuments(filter),
  ]);

  return res.status(200).json(new apiResponse(200, {
    returns: returns.map(r => ({
      _id:         r._id,
      invoiceNo:   r.invoiceNo,
      returnDate:  r.updatedAt || r.invoiceDate,
      customerName:r.customerName || 'Walk-in',
      amount:      Math.abs(r.netAmt || r.totalAmt || 0),
      items:       r.items?.length || 0,
      reason:      r.returnReason || (r.notes ? String(r.notes).split('—').pop().trim() : '') || '—',
      originalInvoiceNo: r.originalInvoiceNo || '',
    })),
    total,
    totalPages: Math.ceil(total / Number(limit)),
  }, 'Sales returns fetched'));
});
