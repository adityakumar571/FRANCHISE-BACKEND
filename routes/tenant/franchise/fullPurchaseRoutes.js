import express from 'express';
import {
  getPurchaseDashboard,
  getPurchaseInvoices,
  getPurchaseTopItems,
  getPurchaseOrders,
  createPurchaseOrder,
  getPurchaseOrderById,
  updatePurchaseOrderStatus,
  getGRNList,
  createGRN,
  createSimpleGRN,
  completeGRNAssignment,
  quickCreateGRN,
  assignMedicinesToRacks,
  getGRNById,
  getPurchaseReturns,
  createPurchaseReturn,
  getSupplierLedgerSummary,
  getPurchaseSupplierLedger,
  getPurchaseLiveRate,
  debugSuppliers,
  getSupplierMedicines,
} from '../../../controllers/tenant/franchise/purchaseController.js';

const router = express.Router();

// ── Purchase Dashboard (all-in-one)
// GET /api/franchise/purchase/dashboard?date=&view=today|week|month&search=&supplier=&payment_mode=&status=&page=&limit=
router.get('/dashboard',               getPurchaseDashboard);

// ── Invoice list (standalone, for dedicated invoice pages)
// GET /api/franchise/purchase/invoices?date=&supplier=&payment_mode=&status=&search=&page=&limit=
router.get('/invoices',                getPurchaseInvoices);

// ── Top purchased items (standalone widget refresh)
// GET /api/franchise/purchase/top-items?date=&view=today|week|month
router.get('/top-items',               getPurchaseTopItems);

// Purchase Orders
router.get('/orders',                  getPurchaseOrders);
router.post('/orders',                 createPurchaseOrder);
router.get('/orders/:id',              getPurchaseOrderById);
router.put('/orders/:id/status',       updatePurchaseOrderStatus);

// GRN
router.get('/grn',                     getGRNList);
router.post('/grn',                    createGRN);
router.post('/grn/simple',             createSimpleGRN);          // Simple GRN (qty only)
router.post('/grn/:grnId/complete',    completeGRNAssignment);    // Complete with batch/expiry/racks
router.post('/grn/quick-create',       quickCreateGRN);           // Auto create GRN from PO
router.put('/grn/:id/assign-all',      assignMedicinesToRacks);   // Bulk assign to racks
router.get('/grn/:id',                 getGRNById);

// Supplier Medicines (for bulk PO creation)
router.get('/supplier/:supplierId/medicines', getSupplierMedicines);

// Purchase Returns
router.get('/returns',                 getPurchaseReturns);
router.post('/returns',                createPurchaseReturn);

// Supplier Ledger
// GET /api/franchise/purchase/supplier-ledger?supplier=&from=&to=&page=&limit=
router.get('/supplier-ledger',         getPurchaseSupplierLedger);
// GET /api/franchise/purchase/supplier-ledger-summary?supplier=
router.get('/supplier-ledger-summary', getSupplierLedgerSummary);

// Live Rate Compare
// GET /api/franchise/purchase/live-rate?medicine=
router.get('/live-rate',               getPurchaseLiveRate);

// Debug endpoint (dev only)
router.get('/debug-suppliers',         debugSuppliers);

export default router;
