/* eslint-disable */
import { asyncHandler } from '../../../utils/asyncHandler.js';
import { apiResponse } from '../../../utils/apiResponse.js';
import { getSaleInvoiceModel } from '../../../models/tenant/franchise/SaleInvoice.model.js';
import { getPurchaseInvoiceModel } from '../../../models/tenant/franchise/PurchaseInvoice.model.js';
import { getMedicineModel } from '../../../models/tenant/franchise/Medicine.model.js';
import { getMedicineBatchModel } from '../../../models/tenant/franchise/MedicineBatch.model.js';
import { getCustomerModel } from '../../../models/tenant/franchise/Customer.model.js';
import { escapeRegex } from '../../../utils/wholesalePricing.js';

const dateRange = (from, to) => {
  // If no dates given, return last 90 days by default
  const e = to   ? new Date(to)   : new Date();
  const s = from ? new Date(from) : new Date(e.getTime() - 90 * 24 * 60 * 60 * 1000);
  s.setHours(0,0,0,0); e.setHours(23,59,59,999);
  return { $gte: s, $lte: e };
};

// ── GET /api/franchise/reports/sales?from=&to=&page=
export const getSalesReport = asyncHandler(async (req, res) => {
  const SaleInvoice = getSaleInvoiceModel(req.db);
  const { from, to, page = 1, limit = 20 } = req.query;
  const range = dateRange(from, to);

  const [invoices, total, kpiAgg] = await Promise.all([
    SaleInvoice.find({ invoiceDate: range, status: { $ne: 'Cancelled' } })
      .sort({ invoiceDate: -1 }).skip((Number(page)-1)*Number(limit)).limit(Number(limit)).lean(),
    SaleInvoice.countDocuments({ invoiceDate: range, status: { $ne: 'Cancelled' } }),
    SaleInvoice.aggregate([
      { $match: { invoiceDate: range, status: { $ne: 'Cancelled' } } },
      { $group: {
        _id: null,
        // returns are stored as negative totals, so keep them out of the sales total
        totalSales:   { $sum: { $cond: ['$isReturn', 0, '$totalAmt'] } },
        totalReturns: { $sum: { $cond: ['$isReturn', { $abs: '$totalAmt' }, 0] } },
        totalDiscount:{ $sum: '$discountAmt' },
        totalGST:     { $sum: '$gstAmt' },
        invoiceCount: { $sum: { $cond: ['$isReturn', 0, 1] } },
        paymentModes: { $push: { $cond: ['$isReturn', '$$REMOVE', '$paymentMode'] } },
      }},
    ]),
  ]);

  const kpi = kpiAgg[0] || {};
  const netSales = +((kpi.totalSales || 0) - (kpi.totalReturns || 0)).toFixed(2);

  const paymentBreakdown = {};
  (kpi.paymentModes || []).forEach(m => { paymentBreakdown[m] = (paymentBreakdown[m] || 0) + 1; });

  return res.status(200).json(new apiResponse(200, {
    kpi: {
      totalSales:   kpi.totalSales || 0,
      totalReturns: kpi.totalReturns || 0,
      netSales,
      avgInvoice:   kpi.invoiceCount ? +(kpi.totalSales / kpi.invoiceCount).toFixed(2) : 0,
      invoiceCount: kpi.invoiceCount || 0,
    },
    paymentBreakdown,
    invoices: invoices.map(i => ({
      _id:       i._id,
      invoiceNo: i.invoiceNo,
      date:      new Date(i.invoiceDate).toLocaleDateString('en-IN'),
      time:      new Date(i.invoiceDate).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }),
      customer:  i.customerName,
      items:     i.items?.length || 0,
      gross:     i.subtotal || 0,
      discount:  i.discountAmt || 0,
      net:       i.totalAmt,
      payment:   i.paymentMode,
      cashier:   i.cashierName || 'Admin',
    })),
    total, totalPages: Math.ceil(total / Number(limit)),
  }, 'Sales report fetched'));
});

// ── GET /api/franchise/reports/purchase?from=&to=&page=
export const getPurchaseReport = asyncHandler(async (req, res) => {
  const { from, to, page = 1, limit = 20 } = req.query;
  const range = dateRange(from, to);

  // Try GRN first (actual stock receiving), fallback to PurchaseInvoice
  const { getGRNModel } = await import('../../../models/tenant/franchise/GRN.model.js');
  const GRN = getGRNModel(req.db);
  const PurchaseInvoice = getPurchaseInvoiceModel(req.db);

  const skip = (Number(page) - 1) * Number(limit);

  // Check which collection has data
  const grnCount = await GRN.countDocuments({});
  const piCount  = await PurchaseInvoice.countDocuments({});

  let invoices = [], total = 0, kpi = {};

  if (grnCount > 0) {
    // Use GRN data
    const dateFilter = { createdAt: range };
    const [grns, grnTotal, kpiAgg] = await Promise.all([
      GRN.find(dateFilter).sort({ createdAt: -1 }).skip(skip).limit(Number(limit)).lean(),
      GRN.countDocuments(dateFilter),
      GRN.aggregate([
        { $match: dateFilter },
        { $group: {
          _id: null,
          totalPurchase: { $sum: '$totalAmount' },
          count: { $sum: 1 },
        }},
      ]),
    ]);

    total = grnTotal;
    kpi = {
      totalPurchase: kpiAgg[0]?.totalPurchase || 0,
      totalDiscount: 0,
      totalGST: 0,
      invoiceCount: kpiAgg[0]?.count || 0,
    };
    invoices = grns.map(g => ({
      billNo:   g.grnNo,
      poRef:    g.poRef || '—',
      date:     new Date(g.createdAt).toLocaleDateString('en-IN'),
      supplier: g.supplier || '—',
      items:    g.items?.length || 0,
      qty:      g.items?.reduce((s, it) => s + (it.grnReceivedQty || it.qty || 0), 0) || 0,
      gross:    g.totalAmount || 0,
      discount: 0,
      tax:      0,
      net:      g.totalAmount || 0,
      status:   g.status || 'completed',
    }));
  } else if (piCount > 0) {
    // Fallback to PurchaseInvoice
    const dateFilter = { billDate: range, status: { $ne: 'Cancelled' } };
    const [pis, piTotal, kpiAgg] = await Promise.all([
      PurchaseInvoice.find(dateFilter).sort({ billDate: -1 }).skip(skip).limit(Number(limit)).lean(),
      PurchaseInvoice.countDocuments({ billDate: range }),
      PurchaseInvoice.aggregate([
        { $match: { billDate: range } },
        { $group: { _id: null, totalPurchase: { $sum: '$totalAmt' }, totalDiscount: { $sum: '$discountAmt' }, totalGST: { $sum: '$gstAmt' }, count: { $sum: 1 } } },
      ]),
    ]);

    total = piTotal;
    kpi = { totalPurchase: kpiAgg[0]?.totalPurchase || 0, totalDiscount: kpiAgg[0]?.totalDiscount || 0, totalGST: kpiAgg[0]?.totalGST || 0, invoiceCount: kpiAgg[0]?.count || 0 };
    invoices = pis.map(i => ({
      billNo:   i.billNo,
      poRef:    i.poRef || '—',
      date:     new Date(i.billDate).toLocaleDateString('en-IN'),
      supplier: i.supplierName,
      items:    i.items?.length || 0,
      qty:      i.items?.reduce((s, it) => s + it.qty, 0) || 0,
      gross:    i.subtotal || 0,
      discount: i.discountAmt || 0,
      tax:      i.gstAmt || 0,
      net:      i.totalAmt,
      status:   i.status,
    }));
  }

  return res.status(200).json(new apiResponse(200, {
    kpi,
    invoices,
    total,
    totalPages: Math.ceil(total / Number(limit)),
  }, 'Purchase report fetched'));
});

// ── GET /api/franchise/reports/stock?status=&search=&page=
export const getStockReport = asyncHandler(async (req, res) => {
  const { status = '', search = '', page = 1, limit = 20 } = req.query;
  const Medicine = getMedicineModel(req.db);

  const filter = { isActive: true };
  if (search) filter.$or = [{ name: new RegExp(escapeRegex(search), 'i') }];
  if (status === 'In Stock')     filter.$expr = { $gt: ['$currentStock', '$reorderLevel'] };
  if (status === 'Low Stock')    { filter.$and = [{ $expr: { $lte: ['$currentStock', '$reorderLevel'] } }, { currentStock: { $gt: 0 } }]; }
  if (status === 'Out of Stock') filter.currentStock = 0;

  const skip = (Number(page) - 1) * Number(limit);
  const [meds, total] = await Promise.all([
    Medicine.find(filter).skip(skip).limit(Number(limit)).lean(),
    Medicine.countDocuments(filter),
  ]);

  return res.status(200).json(new apiResponse(200, {
    stock: meds.map(m => ({
      code:       m.barcode || `MED${String(m._id).slice(-4).toUpperCase()}`,
      medicine:   m.name,
      category:   m.category,
      rack:       m.rackLabel || '—',
      qty:        m.currentStock,
      mrp:        m.mrp,
      stockValue: m.currentStock * m.purchasePrice,
      reorderLevel: m.reorderLevel,
      status:     m.currentStock <= 0 ? 'Out of Stock' : m.currentStock <= m.reorderLevel ? 'Low Stock' : 'In Stock',
    })),
    total, totalPages: Math.ceil(total / Number(limit)),
  }, 'Stock report fetched'));
});

// ── GET /api/franchise/reports/expiry?status=&page=
export const getExpiryReport = asyncHandler(async (req, res) => {
  const { status = '', page = 1, limit = 20 } = req.query;
  const MedicineBatch = getMedicineBatchModel(req.db);
  const now = new Date();
  const in90 = new Date(now.getTime() + 90 * 86400000);

  const filter = { expiryDate: { $lte: in90 }, qty: { $gt: 0 }, isActive: true };
  if (status === 'Expired') filter.expiryDate = { $lt: now };
  if (status === 'Near Expiry') filter.expiryDate = { $gte: now, $lte: in90 };
  if (status === 'Critical') filter.expiryDate = { $gte: now, $lte: new Date(now.getTime() + 30 * 86400000) };

  const skip = (Number(page) - 1) * Number(limit);
  const [batches, total] = await Promise.all([
    MedicineBatch.find(filter).populate('medicineId', 'name mrp').sort({ expiryDate: 1 }).skip(skip).limit(Number(limit)).lean(),
    MedicineBatch.countDocuments(filter),
  ]);

  const result = batches.map(b => {
    const daysLeft = Math.ceil((new Date(b.expiryDate) - now) / 86400000);
    return {
      batchNo:   b.batchNo,
      medicine:  b.medicineId?.name || 'Unknown',
      rack:      b.rackLabel || '—',
      qty:       b.qty,
      expiry:    new Date(b.expiryDate).toLocaleDateString('en-IN'),
      daysLeft,
      status:    daysLeft < 0 ? 'Expired' : daysLeft <= 30 ? 'Critical' : 'Near Expiry',
    };
  });

  return res.status(200).json(new apiResponse(200, { items: result, total, totalPages: Math.ceil(total / Number(limit)) }, 'Expiry report fetched'));
});

// ── GET /api/franchise/reports/financial?from=&to=
export const getFinancialReport = asyncHandler(async (req, res) => {
  const { from, to } = req.query;
  const range = dateRange(from, to);
  const SaleInvoice    = getSaleInvoiceModel(req.db);
  const PurchaseInvoice = getPurchaseInvoiceModel(req.db);

  const [salesAgg, purchAgg] = await Promise.all([
    SaleInvoice.aggregate([{ $match: { invoiceDate: range, status: { $ne: 'Cancelled' } } }, { $group: { _id: null, t: { $sum: '$totalAmt' } } }]),
    PurchaseInvoice.aggregate([{ $match: { billDate: range, status: { $ne: 'Cancelled' } } }, { $group: { _id: null, t: { $sum: '$totalAmt' } } }]),
  ]);

  const sales    = salesAgg[0]?.t    || 0;
  const purchase = purchAgg[0]?.t    || 0;
  const expenses = 0;
  const netProfit = sales - purchase - expenses;

  return res.status(200).json(new apiResponse(200, {
    income:    sales,
    expenses:  purchase + expenses,
    netProfit,
    grossProfit: sales - purchase,
    expenseBreakdown: [],
    monthlyData: [],
  }, 'Financial report fetched'));
});
