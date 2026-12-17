/* eslint-disable */
import { asyncHandler } from '../../../utils/asyncHandler.js';
import { apiResponse } from '../../../utils/apiResponse.js';
import { getMedicineModel } from '../../../models/tenant/franchise/Medicine.model.js';
import { getMedicineBatchModel } from '../../../models/tenant/franchise/MedicineBatch.model.js';
import { getSaleInvoiceModel } from '../../../models/tenant/franchise/SaleInvoice.model.js';
import { getStockAdjustmentModel } from '../../../models/tenant/franchise/StockAdjustment.model.js';
import { getRackModel } from '../../../models/tenant/franchise/Rack.model.js';
import { getInventoryAuditModel } from '../../../models/tenant/franchise/InventoryAudit.model.js';
import { escapeRegex } from '../../../utils/wholesalePricing.js';
import { getPagination, paginationMeta } from '../../../utils/pagination.js';

// ────────────────────────────────────────────────────────────────────────────
// GET /api/franchise/inventory/dashboard
// ────────────────────────────────────────────────────────────────────────────
export const getInventoryDashboard = asyncHandler(async (req, res) => {
  const Medicine = getMedicineModel(req.db);
  const MedicineBatch = getMedicineBatchModel(req.db);

  const now = new Date();
  const in30  = new Date(now.getTime() + 30  * 86400000);
  const in60  = new Date(now.getTime() + 60  * 86400000);
  const in90  = new Date(now.getTime() + 90  * 86400000);

  const [allMeds, nearExpiryBatches, expiredBatches, topValueMeds, categoryAgg] = await Promise.all([
    Medicine.find({ isActive: true }).lean(),
    MedicineBatch.find({ expiryDate: { $gte: now, $lte: in90 }, qty: { $gt: 0 }, isActive: true })
      .populate('medicineId', 'name').sort({ expiryDate: 1 }).limit(5).lean(),
    MedicineBatch.find({ expiryDate: { $lt: now }, qty: { $gt: 0 }, isActive: true }).countDocuments(),
    Medicine.find({ isActive: true }).sort({ currentStock: -1 }).limit(5).lean(),
    Medicine.aggregate([
      { $match: { isActive: true } },
      { $group: { _id: '$formulation', count: { $sum: 1 }, totalValue: { $sum: { $multiply: ['$currentStock', '$purchasePrice'] } } } },
      { $sort: { totalValue: -1 } }, { $limit: 5 },
    ]),
  ]);

  const totalItems    = allMeds.length;
  const lowStock      = allMeds.filter(m => m.currentStock > 0 && m.currentStock <= m.reorderLevel).length;
  const outOfStock    = allMeds.filter(m => m.currentStock <= 0).length;
  const nearExpiry    = nearExpiryBatches.length;
  const totalValue    = allMeds.reduce((s, m) => s + (m.currentStock * m.purchasePrice), 0);
  const inStock       = allMeds.filter(m => m.currentStock > m.reorderLevel).length;

  const nearExpiryResult = nearExpiryBatches.map(b => {
    const daysLeft = Math.ceil((new Date(b.expiryDate) - now) / 86400000);
    return {
      name:    b.medicineId?.name || 'Unknown',
      expiry:  new Date(b.expiryDate).toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric' }),
      days:    daysLeft,
      qty:     b.qty,
      urgent:  daysLeft <= 30,
    };
  });

  const lowStockResult = allMeds
    .filter(m => m.currentStock > 0 && m.currentStock <= m.reorderLevel)
    .slice(0, 5)
    .map(m => ({ 
      name: m.name, 
      stock: m.currentStock, 
      rackLabel: m.rackLocation?.position || m.rackLocation?.rackId || '—'
    }));

  const topItemsResult = topValueMeds.map((m, i) => ({
    rank: i + 1,
    name: m.name,
    value: `₹${(m.currentStock * m.purchasePrice).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`,
    loc: m.rackLocation?.position || m.rackLocation?.rackId || '—',
  }));

  const catTotal = categoryAgg.reduce((s, c) => s + c.totalValue, 0) || 1;
  const categoryData = categoryAgg.map(c => ({
    name:  c._id || 'Other',
    value: `₹${c.totalValue.toLocaleString('en-IN')}`,
    pct:   +((c.totalValue / catTotal) * 100).toFixed(1),
    color: ['#0c3b73', '#7c3aed', '#d97706', '#16a34a', '#9ca3af'][categoryAgg.indexOf(c) % 5],
  }));

  return res.status(200).json(new apiResponse(200, {
    kpi: { totalItems, lowStock, outOfStock, nearExpiry, totalValue, inStock, expiredBatches },
    donut: {
      inStock:    { count: inStock,    pct: +((inStock    / totalItems) * 100).toFixed(1) },
      lowStock:   { count: lowStock,   pct: +((lowStock   / totalItems) * 100).toFixed(1) },
      outOfStock: { count: outOfStock, pct: +((outOfStock / totalItems) * 100).toFixed(1) },
      nearExpiry: { count: nearExpiry, pct: +((nearExpiry / totalItems) * 100).toFixed(1) },
      expired:    { count: expiredBatches, pct: +((expiredBatches / totalItems) * 100).toFixed(1) },
    },
    nearExpiry:  nearExpiryResult,
    lowStockList: lowStockResult,
    topItems:    topItemsResult,
    categoryData,
  }, 'Inventory dashboard fetched'));
});

// ────────────────────────────────────────────────────────────────────────────
// GET /api/franchise/inventory/stock?search=&status=&page=&limit=
// ────────────────────────────────────────────────────────────────────────────
export const getStockList = asyncHandler(async (req, res) => {
  const { search = '', status = '', page = 1, limit = 20 } = req.query;
  const Medicine = getMedicineModel(req.db);
  const MedicineBatch = getMedicineBatchModel(req.db);

  const filter = { isActive: true };
  if (search) filter.$or = [{ name: new RegExp(escapeRegex(search), 'i') }, { barcode: new RegExp(escapeRegex(search), 'i') }];

  // Status filter
  if (status === 'In Stock')     filter.$expr = { $gt: ['$currentStock', '$reorderLevel'] };
  if (status === 'Low Stock')    filter.$and = [{ $expr: { $lte: ['$currentStock', '$reorderLevel'] } }, { currentStock: { $gt: 0 } }];
  if (status === 'Out of Stock') filter.currentStock = { $lte: 0 };

  const now = new Date();
  const in90 = new Date(now.getTime() + 90 * 86400000);

  // Near Expiry must be resolved in the query, otherwise filtering after skip/limit
  // leaves pages short and makes `total` wrong.
  if (status === 'Near Expiry') {
    const nearIds = await MedicineBatch.distinct('medicineId', { qty: { $gt: 0 }, isActive: true, expiryDate: { $lte: in90 } });
    filter._id = { $in: nearIds };
    filter.$expr = { $gt: ['$currentStock', '$reorderLevel'] };
  }

  const skip = (Number(page) - 1) * Number(limit);
  const [medicines, total] = await Promise.all([
    Medicine.find(filter).sort({ name: 1 }).skip(skip).limit(Number(limit)).lean(),
    Medicine.countDocuments(filter),
  ]);

  const result = await Promise.all(medicines.map(async (m) => {
    const batch = await MedicineBatch.findOne({ medicineId: m._id, qty: { $gt: 0 }, isActive: true }).sort({ expiryDate: 1 }).lean();
    let itemStatus = 'In Stock';
    if (m.currentStock <= 0) itemStatus = 'Out of Stock';
    else if (m.currentStock <= m.reorderLevel) itemStatus = 'Low Stock';
    else if (batch && new Date(batch.expiryDate) <= in90) itemStatus = 'Near Expiry';

    return {
      id:             m._id,
      code:           `MED${String(m._id).slice(-3).toUpperCase()}`,
      name:           m.name,
      batch:          batch?.batchNo || '—',
      expiry:         batch?.expiryDate ? new Date(batch.expiryDate).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—',
      qty:            m.currentStock,
      mrp:            `₹${Number(m.mrp).toFixed(2)}`,
      purchasePrice:  `₹${Number(m.purchasePrice).toFixed(2)}`,
      stockValue:     `₹${(m.currentStock * m.purchasePrice).toLocaleString('en-IN')}`,
      location:       m.rackLocation?.position || m.rackLocation?.rackId || '—',
      status:         itemStatus,
    };
  }));

  const filtered = result.filter(Boolean);

  return res.status(200).json(new apiResponse(200, {
    stock: filtered, total,
    totalPages: Math.ceil(total / Number(limit)),
    currentPage: Number(page),
  }, 'Stock list fetched'));
});

// ────────────────────────────────────────────────────────────────────────────
// GET /api/franchise/inventory/near-expiry?days=90&page=
// ────────────────────────────────────────────────────────────────────────────
export const getNearExpiry = asyncHandler(async (req, res) => {
  const { days = 90, status = 'All', page = 1, limit = 20, search = '' } = req.query;
  const MedicineBatch = getMedicineBatchModel(req.db);

  const now    = new Date();
  const cutoff = new Date(now.getTime() + Number(days) * 86400000);

  const in30   = new Date(now.getTime() + 30 * 86400000);
  const filter = { expiryDate: { $gte: now, $lte: cutoff }, qty: { $gt: 0 }, isActive: true };
  if (status === 'Critical') filter.expiryDate = { $gte: now, $lte: cutoff < in30 ? cutoff : in30 };
  if (status === 'Warning')  filter.expiryDate = { $gt: in30, $lte: cutoff };
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    const medIds = await getMedicineModel(req.db).distinct('_id', { name: rx });
    filter.$or = [{ medicineId: { $in: medIds } }, { batchNo: rx }];
  }
  const skip = (Number(page) - 1) * Number(limit);

  const [batches, total] = await Promise.all([
    MedicineBatch.find(filter).populate('medicineId', 'name mrp rackLocation').sort({ expiryDate: 1 }).skip(skip).limit(Number(limit)).lean(),
    MedicineBatch.countDocuments(filter),
  ]);

  const result = batches.map(b => {
    const daysLeft  = Math.ceil((new Date(b.expiryDate) - now) / 86400000);
    const itemStatus = daysLeft <= 30 ? 'Critical' : 'Warning';
    const value      = b.qty * (b.mrp || b.purchasePrice || 0);

    return {
      _id:    b._id,
      name:   b.medicineId?.name || 'Unknown',
      batch:  b.batchNo,
      expiry: new Date(b.expiryDate).toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric' }),
      daysLeft,
      qty:    b.qty,
      mrp:    b.mrp || 0,
      value,
      status: itemStatus,
    };
  });

  const [agg] = await MedicineBatch.aggregate([
    { $match: filter },
    { $group: {
      _id: null,
      qty: { $sum: '$qty' },
      value: { $sum: { $multiply: ['$qty', { $ifNull: ['$mrp', { $ifNull: ['$purchasePrice', 0] }] }] } },
      critical: { $sum: { $cond: [{ $lte: ['$expiryDate', in30] }, 1, 0] } },
    } },
  ]);

  return res.status(200).json(new apiResponse(200, {
    items: result,
    total, totalPages: Math.ceil(total / Number(limit)), currentPage: Number(page),
    summary: {
      total:     total,
      qty:       agg?.qty || 0,
      value:     agg?.value || 0,
      critical:  agg?.critical || 0,
    },
  }, 'Near expiry items fetched'));
});

// ────────────────────────────────────────────────────────────────────────────
// GET /api/franchise/inventory/expired
// ────────────────────────────────────────────────────────────────────────────
export const getExpiredStock = asyncHandler(async (req, res) => {
  const { page = 1, limit = 20, search = '' } = req.query;
  const MedicineBatch = getMedicineBatchModel(req.db);

  const now  = new Date();
  const skip = (Number(page) - 1) * Number(limit);

  const baseFilter = { expiryDate: { $lt: now }, qty: { $gt: 0 }, isActive: true };
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    const medIds = await getMedicineModel(req.db).distinct('_id', { name: rx });
    baseFilter.$or = [{ medicineId: { $in: medIds } }, { batchNo: rx }];
  }

  const [batches, total, allExpiredBatches] = await Promise.all([
    MedicineBatch.find(baseFilter)
      .populate('medicineId', 'name mrp').sort({ expiryDate: 1 }).skip(skip).limit(Number(limit)).lean(),
    MedicineBatch.countDocuments(baseFilter),
    MedicineBatch.find(baseFilter).populate('medicineId', 'mrp').lean(), // For KPI calculation
  ]);

  const result = batches.map(b => ({
    _id:       b._id,
    name:      b.medicineId?.name || 'Unknown',
    batch:     b.batchNo,
    expiry:    new Date(b.expiryDate).toLocaleDateString('en-IN'),
    daysExpired: Math.ceil((now - new Date(b.expiryDate)) / 86400000),
    qty:       b.qty,
    value:     b.qty * (b.mrp || 0),
  }));

  // Calculate KPIs
  const totalQty = allExpiredBatches.reduce((sum, b) => sum + (b.qty || 0), 0);
  const totalValue = allExpiredBatches.reduce((sum, b) => sum + (b.qty * (b.medicineId?.mrp || 0)), 0);
  const sixMonthsAgo = new Date(now.getTime() - 180 * 86400000);
  const critical = allExpiredBatches.filter(b => new Date(b.expiryDate) >= sixMonthsAgo).length;

  return res.status(200).json(new apiResponse(200, {
    items: result,
    total,
    totalPages: Math.ceil(total / Number(limit)),
    kpis: {
      total,
      totalQty,
      totalValue,
      critical,
    },
  }, 'Expired stock fetched'));
});

// ────────────────────────────────────────────────────────────────────────────
// DELETE /api/franchise/inventory/discard-expired/:batchId
// ────────────────────────────────────────────────────────────────────────────
export const discardExpiredStock = asyncHandler(async (req, res) => {
  const { batchId } = req.params;
  const MedicineBatch = getMedicineBatchModel(req.db);
  const StockAdjustment = getStockAdjustmentModel(req.db);
  const Medicine = getMedicineModel(req.db);

  // Find the batch with medicine details
  const batch = await MedicineBatch.findById(batchId).populate('medicineId');
  if (!batch) {
    return res.status(404).json(new apiResponse(404, null, 'Batch not found'));
  }

  // Check if already expired
  if (new Date(batch.expiryDate) >= new Date()) {
    return res.status(400).json(new apiResponse(400, null, 'Batch is not expired yet'));
  }

  const qtyToDiscard = batch.qty;
  if (qtyToDiscard <= 0) {
    return res.status(400).json(new apiResponse(400, null, 'No stock to discard'));
  }

  const medicineId = batch.medicineId?._id || batch.medicineId;
  if (!medicineId) {
    return res.status(400).json(new apiResponse(400, null, 'Medicine ID not found in batch'));
  }

  // Create stock adjustment record for audit trail
  const adjNo = `ADJ-${Date.now()}`;
  await StockAdjustment.create({
    adjNo,
    medicine: batch.medicineId?.name || 'Unknown',
    batch: batch.batchNo,
    type: 'damaged', // or create new type 'expired'
    qty: -qtyToDiscard,
    reason: `Expired on ${new Date(batch.expiryDate).toLocaleDateString('en-IN')}`,
    status: 'completed',
    by: req.user?.name || 'System',
  });

  // Update batch quantity to 0
  batch.qty = 0;
  await batch.save();

  // Update medicine current stock
  const medicine = await Medicine.findById(medicineId);
  if (medicine) {
    const oldStock = medicine.currentStock;
    medicine.currentStock = Math.max(0, medicine.currentStock - qtyToDiscard);
    await medicine.save();
    
    console.log(`✅ Medicine stock updated: ${oldStock} → ${medicine.currentStock} (discarded: ${qtyToDiscard})`);
    
    return res.status(200).json(new apiResponse(200, {
      batchId,
      discardedQty: qtyToDiscard,
      medicineId: medicine._id,
      oldStock,
      newStock: medicine.currentStock,
    }, 'Expired stock discarded successfully'));
  } else {
    return res.status(404).json(new apiResponse(404, null, 'Medicine not found'));
  }
});

// ────────────────────────────────────────────────────────────────────────────
// GET /api/franchise/inventory/damaged  (from stock adjustments)
// ────────────────────────────────────────────────────────────────────────────
export const getDamagedStock = asyncHandler(async (req, res) => {
  const SA = getStockAdjustmentModel(req.db);
  const { page = 1, limit = 20, search = '' } = req.query;
  const skip = (Number(page) - 1) * Number(limit);

  const baseFilter = { type: { $in: ['damaged'] }, status: 'completed' };
  if (search) baseFilter.$or = [
    { medicine: new RegExp(escapeRegex(search), 'i') },
    { batch:    new RegExp(escapeRegex(search), 'i') },
    { adjNo:    new RegExp(escapeRegex(search), 'i') },
  ];

  const [items, total] = await Promise.all([
    SA.find(baseFilter).sort({ createdAt: -1 }).skip(skip).limit(Number(limit)).lean(),
    SA.countDocuments(baseFilter),
  ]);

  const result = items.map(i => ({
    _id:     i._id,
    adjNo:   i.adjNo,
    medicine: i.medicine,
    batch:   i.batch,
    qty:     Math.abs(i.qty),
    reason:  i.reason,
    date:    new Date(i.createdAt).toLocaleDateString('en-IN'),
    by:      i.by,
  }));

  return res.status(200).json(new apiResponse(200, { items: result, total, totalPages: Math.max(1, Math.ceil(total / Number(limit))), currentPage: Number(page) }, 'Damaged stock fetched'));
});

// ────────────────────────────────────────────────────────────────────────────
// GET /api/franchise/inventory/dead-stock
// ────────────────────────────────────────────────────────────────────────────
export const getDeadStock = asyncHandler(async (req, res) => {
  const Medicine = getMedicineModel(req.db);
  const { page = 1, limit = 20, search = '' } = req.query;
  const skip = (Number(page) - 1) * Number(limit);

  const baseFilter = { currentStock: { $lte: 0 }, isActive: true };
  if (search) baseFilter.$or = [
    { name:     new RegExp(escapeRegex(search), 'i') },
    { category: new RegExp(escapeRegex(search), 'i') },
  ];

  const [items, total] = await Promise.all([
    Medicine.find(baseFilter).sort({ name: 1 }).skip(skip).limit(Number(limit)).lean(),
    Medicine.countDocuments(baseFilter),
  ]);

  const result = items.map(m => ({
    _id:     m._id,
    name:    m.name,
    category: m.category,
    currentStock: m.currentStock,
    mrp:     m.mrp,
    value:   0,
    status:  'Dead Stock',
  }));

  return res.status(200).json(new apiResponse(200, { items: result, total, totalPages: Math.max(1, Math.ceil(total / Number(limit))), currentPage: Number(page) }, 'Dead stock fetched'));
});

// ────────────────────────────────────────────────────────────────────────────
// GET /api/franchise/inventory/fast-moving?period=month
// ────────────────────────────────────────────────────────────────────────────
export const getFastMoving = asyncHandler(async (req, res) => {
  const { period = 'month', page = 1, limit = 20, search = '' } = req.query;
  const SaleInvoice = getSaleInvoiceModel(req.db);

  const now = new Date();
  const periodStart = new Date(now);
  if (period === 'week')  periodStart.setDate(now.getDate() - 7);
  if (period === 'month') periodStart.setMonth(now.getMonth() - 1);
  if (period === 'year')  periodStart.setFullYear(now.getFullYear() - 1);

  const matchStage = { $match: { invoiceDate: { $gte: periodStart }, status: { $ne: 'Cancelled' } } };
  if (search) matchStage.$match['items.medicineName'] = new RegExp(escapeRegex(search), 'i');

  const top = await SaleInvoice.aggregate([
    { $match: { invoiceDate: { $gte: periodStart }, status: { $ne: 'Cancelled' } } },
    { $unwind: '$items' },
    ...(search ? [{ $match: { 'items.medicineName': new RegExp(escapeRegex(search), 'i') } }] : []),
    { $group: { _id: '$items.medicineId', name: { $first: '$items.medicineName' }, totalQty: { $sum: '$items.qty' }, totalSales: { $sum: '$items.amount' } } },
    { $sort: { totalQty: -1 } },
    { $facet: {
      rows:  [{ $skip: (Number(page) - 1) * Number(limit) }, { $limit: Number(limit) }],
      count: [{ $count: 'n' }],
    } },
  ]);
  const rows  = top[0]?.rows || [];
  const total = top[0]?.count?.[0]?.n || 0;

  return res.status(200).json(new apiResponse(200, {
    items: rows.map((t, i) => ({ rank: (Number(page) - 1) * Number(limit) + i + 1, medicineId: t._id, name: t.name, qty: t.totalQty, sales: `₹${(t.totalSales || 0).toLocaleString('en-IN')}`, status: 'Fast Moving' })),
    total,
    totalPages: Math.max(1, Math.ceil(total / Number(limit))),
    currentPage: Number(page),
  }, 'Fast moving items fetched'));
});

// ────────────────────────────────────────────────────────────────────────────
// GET /api/franchise/inventory/slow-moving?period=month
// ────────────────────────────────────────────────────────────────────────────
export const getSlowMoving = asyncHandler(async (req, res) => {
  const { period = 'month', page = 1, limit = 20, search = '' } = req.query;
  const Medicine    = getMedicineModel(req.db);
  const SaleInvoice = getSaleInvoiceModel(req.db);

  const now = new Date();
  const periodStart = new Date(now);
  if (period === 'month') periodStart.setMonth(now.getMonth() - 1);
  if (period === 'week')  periodStart.setDate(now.getDate() - 7);
  if (period === 'year')  periodStart.setFullYear(now.getFullYear() - 1);

  const soldIds = await SaleInvoice.aggregate([
    { $match: { invoiceDate: { $gte: periodStart } } },
    { $unwind: '$items' },
    { $group: { _id: '$items.medicineId' } },
  ]);
  const soldSet = new Set(soldIds.map(s => s._id?.toString()));

  const medFilter = { isActive: true, currentStock: { $gt: 0 } };
  if (search) medFilter.$or = [{ name: new RegExp(escapeRegex(search), 'i') }];

  const allMeds  = await Medicine.find(medFilter).lean();
  const slowMeds = allMeds.filter(m => !soldSet.has(m._id.toString()));

  const skip   = (Number(page) - 1) * Number(limit);
  const result = slowMeds.slice(skip, skip + Number(limit)).map((m, i) => ({
    rank:        skip + i + 1,
    medicineId:  m._id,
    name:        m.name,
    currentStock: m.currentStock,
    stockValue:  `₹${(m.currentStock * m.purchasePrice).toLocaleString('en-IN')}`,
    status:      'Slow Moving',
  }));

  return res.status(200).json(new apiResponse(200, {
    items: result, total: slowMeds.length,
    totalPages: Math.ceil(slowMeds.length / Number(limit)),
  }, 'Slow moving items fetched'));
});

// ────────────────────────────────────────────────────────────────────────────
// GET /api/franchise/inventory/ledger?medicineId=&page=
// ────────────────────────────────────────────────────────────────────────────
export const getStockLedger = asyncHandler(async (req, res) => {
  const { medicineId, medicine, page = 1, limit = 20 } = req.query;
  const SaleInvoice    = getSaleInvoiceModel(req.db);
  const Medicine       = getMedicineModel(req.db);
  const MedicineBatch  = getMedicineBatchModel(req.db);

  // Accept a Mongo id or a medicine name (the UI sends what the user typed)
  const term = String(medicineId || medicine || '').trim();
  let medFilter = {};
  if (term) {
    medFilter = /^[a-f\d]{24}$/i.test(term)
      ? { _id: term }
      : { $or: [{ name: new RegExp(escapeRegex(term), 'i') }, { barcode: term }] };
  }

  const medicines = await Medicine.find(medFilter).limit(5).lean();
  const result = [];

  for (const med of medicines) {
    // Sales entries
    const sales = await SaleInvoice.find({ 'items.medicineId': med._id, status: { $ne: 'Cancelled' } })
      .sort({ invoiceDate: -1 }).limit(10).lean();

    for (const s of sales) {
      const item = s.items.find(i => i.medicineId?.toString() === med._id.toString());
      if (item) {
        result.push({
          date:    new Date(s.invoiceDate).toLocaleDateString('en-IN'),
          type:    'Sale',
          voucher: s.invoiceNo,
          qty:     -item.qty,
          balance: med.currentStock,
          remark:  s.customerName,
        });
      }
    }

    // GRN entries
    const batches = await MedicineBatch.find({ medicineId: med._id }).sort({ createdAt: -1 }).limit(5).lean();
    for (const b of batches) {
      result.push({
        date:    new Date(b.createdAt).toLocaleDateString('en-IN'),
        type:    'GRN',
        voucher: `Batch-${b.batchNo}`,
        qty:     +b.qty,
        balance: med.currentStock,
        remark:  `Batch ${b.batchNo}`,
      });
    }
  }

  result.sort((a, b) => new Date(b.date) - new Date(a.date));
  const skip   = (Number(page) - 1) * Number(limit);
  const paged  = result.slice(skip, skip + Number(limit));

  return res.status(200).json(new apiResponse(200, {
    entries: paged,
    total:   result.length,
    totalPages: Math.ceil(result.length / Number(limit)),
    medicine: medicines[0]?.name || 'All Medicines',
  }, 'Stock ledger fetched'));
});

// ────────────────────────────────────────────────────────────────────────────
// GET /api/franchise/inventory/batch-expiry?page=
// ────────────────────────────────────────────────────────────────────────────
export const getBatchExpiry = asyncHandler(async (req, res) => {
  const { page = 1, limit = 20, search = '', status: statusFilter = '' } = req.query;
  const MedicineBatch = getMedicineBatchModel(req.db);

  const filter = { isActive: true };
  const skip = (Number(page) - 1) * Number(limit);
  const now = new Date();
  const in30 = new Date(now.getTime() + 30 * 86400000);
  const in90 = new Date(now.getTime() + 90 * 86400000);

  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    const medIds = await getMedicineModel(req.db).distinct('_id', { name: rx });
    filter.$or = [{ medicineId: { $in: medIds } }, { batchNo: rx }];
  }
  if (statusFilter === 'Expired')  filter.expiryDate = { $lt: now };
  if (statusFilter === 'Critical') filter.expiryDate = { $gte: now, $lte: in30 };
  if (statusFilter === 'Warning')  filter.expiryDate = { $gt: in30, $lte: in90 };
  if (statusFilter === 'Safe')     filter.expiryDate = { $gt: in90 };

  const [batches, total] = await Promise.all([
    MedicineBatch.find(filter).populate('medicineId', 'name mrp rackLocation').sort({ expiryDate: 1 }).skip(skip).limit(Number(limit)).lean(),
    MedicineBatch.countDocuments(filter),
  ]);

  const result = batches.map(b => {
    const daysLeft = Math.ceil((new Date(b.expiryDate) - now) / 86400000);
    return {
      _id:      b._id,
      medicine: b.medicineId?.name || 'Unknown',
      batch:    b.batchNo,
      mfgDate:  b.mfgDate ? new Date(b.mfgDate).toLocaleDateString('en-IN') : '—',
      expiry:   new Date(b.expiryDate).toLocaleDateString('en-IN'),
      daysLeft,
      qty:      b.qty,
      mrp:      b.mrp,
      rackLabel: b.medicineId?.rackLocation?.position || b.medicineId?.rackLocation?.rackId || '—',
      status:   daysLeft < 0 ? 'Expired' : daysLeft <= 30 ? 'Critical' : daysLeft <= 90 ? 'Warning' : 'Safe',
    };
  });


  return res.status(200).json(new apiResponse(200, {
    batches: result, total,
    totalPages: Math.ceil(total / Number(limit)),
  }, 'Batch expiry data fetched'));
});

// ────────────────────────────────────────────────────────────────────────────
// GET /api/franchise/inventory/rack  + POST /api/franchise/inventory/rack
// ────────────────────────────────────────────────────────────────────────────
export const getRacks = asyncHandler(async (req, res) => {
  const Rack        = getRackModel(req.db);
  const Medicine    = getMedicineModel(req.db);
  const MedicineBatch = getMedicineBatchModel(req.db);

  const { search = '' } = req.query;
  const filter = { isActive: true };
  if (search) filter.$or = [{ code: new RegExp(escapeRegex(search), 'i') }, { area: new RegExp(escapeRegex(search), 'i') }, { description: new RegExp(escapeRegex(search), 'i') }];

  const racks = await Rack.find(filter).lean();

  const result = await Promise.all(racks.map(async (rack) => {
    const items = await Medicine.countDocuments({ 
      'rackLocation.rackId': rack.code, 
      isActive: true 
    });
    const pct   = rack.capacity > 0 ? Math.round((items / rack.capacity) * 100) : 0;
    return { ...rack, items, pct };
  }));

  return res.status(200).json(new apiResponse(200, result, 'Racks fetched'));
});

export const createRack = asyncHandler(async (req, res) => {
  console.log('🎯 createRack called');
  console.log('📥 Request body:', req.body);
  
  const { code, name, area, warehouse, shelf, section, description, capacity, status } = req.body;
  
  if (!code && !name) {
    console.log('❌ Validation failed: No code or name');
    return res.status(400).json(new apiResponse(400, null, 'Rack code or name is required'));
  }

  const Rack = getRackModel(req.db);
  
  // Generate code from name if not provided
  const rackCode = code || name.toUpperCase().replace(/[^A-Z0-9]/g, '').substring(0, 10);
  console.log('🔤 Generated rack code:', rackCode);
  
  // Check if code already exists
  const existing = await Rack.findOne({ code: rackCode });
  if (existing) {
    console.log('❌ Rack code already exists:', rackCode);
    return res.status(400).json(new apiResponse(400, null, 'Rack code already exists'));
  }
  
  const rackData = { 
    code: rackCode,
    name: name || code,
    area: area || 'Main Store',
    warehouse: warehouse || 'Main Pharmacy',
    shelf,
    section,
    description,
    capacity: Number(capacity) || 20,
    currentItems: 0,
    status: status || 'Active',
    isActive: true
  };
  
  console.log('📦 Creating rack with data:', rackData);
  const rack = await Rack.create(rackData);
  console.log('✅ Rack created successfully:', rack._id);
  
  return res.status(201).json(new apiResponse(201, rack, 'Rack created successfully'));
});

// ────────────────────────────────────────────────────────────────────────────
// PUT /api/franchise/inventory/rack/:id — Update rack
// ────────────────────────────────────────────────────────────────────────────
export const updateRack = asyncHandler(async (req, res) => {
  const { name, area, warehouse, shelf, section, description, capacity, status } = req.body;
  const Rack = getRackModel(req.db);
  
  const rack = await Rack.findById(req.params.id);
  if (!rack) {
    return res.status(404).json(new apiResponse(404, null, 'Rack not found'));
  }
  
  // Update fields
  if (name) rack.name = name;
  if (area) rack.area = area;
  if (warehouse) rack.warehouse = warehouse;
  if (shelf) rack.shelf = shelf;
  if (section) rack.section = section;
  if (description) rack.description = description;
  if (capacity) rack.capacity = Number(capacity);
  if (status) rack.status = status;
  
  await rack.save();
  return res.status(200).json(new apiResponse(200, rack, 'Rack updated successfully'));
});

// ────────────────────────────────────────────────────────────────────────────
// DELETE /api/franchise/inventory/rack/:id — Delete rack (soft delete)
// ────────────────────────────────────────────────────────────────────────────
export const deleteRack = asyncHandler(async (req, res) => {
  const Rack = getRackModel(req.db);
  const Medicine = getMedicineModel(req.db);
  
  const rack = await Rack.findById(req.params.id);
  if (!rack) {
    return res.status(404).json(new apiResponse(404, null, 'Rack not found'));
  }
  
  // Check if any medicines are assigned to this rack
  const medicinesCount = await Medicine.countDocuments({ 
    'rackLocation.rackId': rack.code,
    isActive: true 
  });
  
  if (medicinesCount > 0) {
    return res.status(400).json(new apiResponse(400, null, `Cannot delete rack. ${medicinesCount} medicines are assigned to this rack.`));
  }
  
  // Soft delete
  rack.isActive = false;
  rack.status = 'Inactive';
  await rack.save();
  
  return res.status(200).json(new apiResponse(200, rack, 'Rack deleted successfully'));
});

// ────────────────────────────────────────────────────────────────────────────
// GET + POST /api/franchise/inventory/adjustments
// ────────────────────────────────────────────────────────────────────────────
export const getStockAdjustments = asyncHandler(async (req, res) => {
  const { page = 1, limit = 20 } = req.query;
  const SA   = getStockAdjustmentModel(req.db);
  const skip = (Number(page) - 1) * Number(limit);

  const [items, total] = await Promise.all([
    SA.find().sort({ createdAt: -1 }).skip(skip).limit(Number(limit)).lean(),
    SA.countDocuments(),
  ]);

  const result = items.map(i => ({
    _id:     i._id,
    adjNo:   i.adjNo,
    date:    new Date(i.createdAt).toISOString().split('T')[0],
    medicine: i.medicine,
    type:    i.type,
    qty:     i.qty,
    reason:  i.reason,
    status:  i.status,
    by:      i.by,
  }));

  return res.status(200).json(new apiResponse(200, {
    adjustments: result, total,
    totalPages: Math.ceil(total / Number(limit)),
  }, 'Adjustments fetched'));
});

export const createStockAdjustment = asyncHandler(async (req, res) => {
  // Support both old format (medicine, batch, type, qty) and new format (medicineId, batchDetails, adjustmentType)
  const {
    medicine, medicineName, medicineId,
    batch, batchDetails,
    type, adjustmentType,
    qty,
    reason,
    supplier, invoiceNo, invoiceDate, totalAmount, notes
  } = req.body;

  // Extract values from either format
  const medName = medicineName || medicine;
  const medId = medicineId;
  const batchNo = batchDetails?.batchNo || batch;
  const quantity = batchDetails?.quantity || qty;
  const adjType = adjustmentType || type || 'stock_in';

  if (!medName || !quantity || !reason) {
    return res.status(400).json(new apiResponse(400, null, 'Medicine, quantity and reason required'));
  }

  const SA = getStockAdjustmentModel(req.db);
  const Medicine = getMedicineModel(req.db);
  const MedicineBatch = getMedicineBatchModel(req.db);

  const count = await SA.countDocuments();
  const adjNo = `ADJ-${String(count + 302).padStart(3, '0')}`;

  // Find medicine to get ID if not provided
  let med = null;
  if (medId) {
    med = await Medicine.findById(medId);
  } else {
    med = await Medicine.findOne({ name: new RegExp(medName, 'i'), isActive: true });
  }

  if (!med) {
    return res.status(404).json(new apiResponse(404, null, `Medicine '${medName}' not found`));
  }

  // Create stock adjustment record
  const adj = await SA.create({
    adjNo,
    medicine: med.name,
    medicineId: med._id,
    batch: batchNo,
    batchDetails: batchDetails || null,
    type: adjType,
    qty: Number(quantity),
    reason,
    status: 'pending',
    by: 'Admin',
    supplier,
    invoiceNo,
    invoiceDate,
    totalAmount,
    notes
  });

  return res.status(201).json(new apiResponse(201, {
    _id: adj._id,
    adjNo: adj.adjNo,
    status: 'pending',
    message: 'Stock adjustment submitted for approval'
  }, 'Adjustment submitted for approval'));
});

export const approveStockAdjustment = asyncHandler(async (req, res) => {
  const SA = getStockAdjustmentModel(req.db);
  const Medicine = getMedicineModel(req.db);
  const MedicineBatch = getMedicineBatchModel(req.db);

  const adj = await SA.findById(req.params.id);
  if (!adj) return res.status(404).json(new apiResponse(404, null, 'Adjustment not found'));

  if (adj.status === 'completed') {
    return res.status(400).json(new apiResponse(400, null, 'Adjustment already approved'));
  }

  // Update adjustment status
  adj.status = 'completed';
  adj.approvedBy = 'Admin';
  adj.approvedAt = new Date();
  await adj.save();

  // Find medicine
  let med = null;
  if (adj.medicineId) {
    med = await Medicine.findById(adj.medicineId);
  } else if (adj.medicine) {
    med = await Medicine.findOne({ name: new RegExp(adj.medicine, 'i'), isActive: true });
  }

  if (!med) {
    return res.status(404).json(new apiResponse(404, null, `Medicine '${adj.medicine}' not found`));
  }

  // Calculate stock change based on adjustment type
  let stockChange = Number(adj.qty);
  const adjType = (adj.type || '').toLowerCase();
  
  // For stock_out, expired, damaged, etc., quantity should be negative
  if (adjType.includes('out') || adjType === 'expired' || adjType === 'damaged' || adjType === 'loss') {
    stockChange = -Math.abs(stockChange);
  } else if (adjType.includes('in') || adjType === 'stock_in' || adjType === 'correction') {
    stockChange = Math.abs(stockChange);
  }

  // Update medicine stock
  med.currentStock = (med.currentStock || 0) + stockChange;
  await med.save();

  // Create batch entry if batch details provided and it's stock addition
  if (adj.batchDetails && stockChange > 0) {
    const batch = adj.batchDetails;
    const batchRecord = await MedicineBatch.create({
      medicineId: med._id,
      batchNo: batch.batchNo || adj.batch,
      expiryDate: batch.expiryDate ? new Date(batch.expiryDate) : new Date(Date.now() + 365 * 86400000),
      qty: Math.abs(stockChange),
      purchasePrice: batch.purchasePrice || batch.ptr || 0,
      mrp: batch.mrp || 0,
      ptr: batch.ptr || 0,
      gst: batch.gst || 0,
      discount: batch.discount || 0,
      supplierId: adj.supplier || null,
      adjustmentId: adj._id,
      rackLabel: med.rackLocation?.position || med.rackLocation?.rackId || '',
      rackLocation: med.rackLocation,
      isActive: true,
    });

    console.log('✅ Batch created and linked:', batchRecord.batchNo, 'Medicine:', med.name);
  }

  return res.status(200).json(new apiResponse(200, {
    _id: adj._id,
    adjNo: adj.adjNo,
    status: adj.status,
    stockChange,
    newStock: med.currentStock,
    medicine: {
      _id: med._id,
      name: med.name,
      previousStock: med.currentStock - stockChange,
      newStock: med.currentStock
    }
  }, `✅ Adjustment approved! ${med.name}: ${med.currentStock - stockChange} + ${stockChange} = ${med.currentStock}`));
});

// ────────────────────────────────────────────────────────────────────────────
// GET + POST /api/franchise/inventory/audit
// ────────────────────────────────────────────────────────────────────────────
export const getInventoryAudits = asyncHandler(async (req, res) => {
  const { page = 1, limit = 20 } = req.query;
  const Audit = getInventoryAuditModel(req.db);
  const skip  = (Number(page) - 1) * Number(limit);

  // Seed dummy audit - DISABLED FOR PRODUCTION
  const count = await Audit.countDocuments();
  if (count === 0 && false) { // Condition disabled - no dummy audits
    await Audit.insertMany([
      { auditNo: 'AUD-001', startedAt: new Date(Date.now() - 7 * 86400000), completedAt: new Date(Date.now() - 6 * 86400000), items: [], status: 'completed', notes: 'Monthly audit', by: 'Admin' },
      { auditNo: 'AUD-002', startedAt: new Date(Date.now() - 1 * 86400000), items: [], status: 'in_progress', notes: 'Weekly audit', by: 'Pharmacist' },
    ]);
  }

  const [audits, total] = await Promise.all([
    Audit.find().sort({ createdAt: -1 }).skip(skip).limit(Number(limit)).lean(),
    Audit.countDocuments(),
  ]);

  const result = audits.map(a => ({
    _id:         a._id,
    auditNo:     a.auditNo,
    startedAt:   new Date(a.startedAt).toLocaleDateString('en-IN'),
    completedAt: a.completedAt ? new Date(a.completedAt).toLocaleDateString('en-IN') : '—',
    items:       a.items?.length || 0,
    status:      a.status,
    notes:       a.notes,
    by:          a.by,
  }));

  return res.status(200).json(new apiResponse(200, {
    audits: result, total,
    totalPages: Math.ceil(total / Number(limit)),
  }, 'Audits fetched'));
});

export const createInventoryAudit = asyncHandler(async (req, res) => {
  const { notes } = req.body;
  const Audit   = getInventoryAuditModel(req.db);
  const count   = await Audit.countDocuments();
  const auditNo = `AUD-${String(count + 1).padStart(3, '0')}`;

  const audit = await Audit.create({ auditNo, notes, status: 'in_progress', by: 'Admin' });
  return res.status(201).json(new apiResponse(201, { _id: audit._id, auditNo: audit.auditNo }, 'Audit started'));
});

// ────────────────────────────────────────────────────────────────────────────
// GET + POST /api/franchise/inventory/physical-verification
// ────────────────────────────────────────────────────────────────────────────
export const getPhysicalVerification = asyncHandler(async (req, res) => {
  const Audit = getInventoryAuditModel(req.db);
  const pg = getPagination(req.query, { force: true });
  const filter = { status: 'completed' };
  const [items, total] = await Promise.all([
    Audit.find(filter).sort({ completedAt: -1 }).skip(pg.skip).limit(pg.limit).lean(),
    Audit.countDocuments(filter),
  ]);

  // `data` stays an array for existing callers; pagination info rides alongside it.
  return res.status(200).json({ ...new apiResponse(200, items.map(a => ({
    _id:     a._id,
    auditNo: a.auditNo,
    date:    new Date(a.startedAt).toLocaleDateString('en-IN'),
    items:   a.items?.length || 0,
    status:  a.status,
    by:      a.by,
  })), 'Physical verifications fetched'), pagination: paginationMeta(pg, total) });
});

export const submitPhysicalVerification = asyncHandler(async (req, res) => {
  const { items, notes } = req.body;
  const Audit = getInventoryAuditModel(req.db);
  const count = await Audit.countDocuments();
  const auditNo = `PV-${String(count + 1).padStart(3, '0')}`;

  const audit = await Audit.create({
    auditNo, items, notes, status: 'completed', completedAt: new Date(), by: 'Admin',
  });

  return res.status(201).json(new apiResponse(201, { _id: audit._id, auditNo }, 'Physical verification submitted'));
});
