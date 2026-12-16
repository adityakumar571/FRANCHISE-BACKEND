import express from 'express'
import { body } from 'express-validator'
import SupplierAuthController from '../controllers/SupplierAuthController.js'
import SupplierMedicineController from '../controllers/SupplierMedicineController.js'
import SupplierController from '../controllers/SupplierController.js'
import * as SupplierOrderController from '../controllers/SupplierOrderController.js'
import { verifySupplierJWT, checkSupplierStatus } from '../middleware/supplierAuth.middleware.js'
import { verifyMainJWT, authorizeMainUserType } from '../middleware/authTypeMiddlewareMain.js'
import { getMasters, getAllMasters, createMaster, updateMaster, deleteMaster } from '../controllers/SupplierMasterController.js'
import multer from 'multer'

// Excel upload (memory) — same template as Super Admin / Franchise
const excelUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (/\.(xlsx|xls|csv)$/i.test(file.originalname)) cb(null, true)
    else cb(new Error('Only .xlsx, .xls or .csv files are allowed'), false)
  },
})

const router = express.Router()

// Validation rules for supplier creation (Super Admin)
const supplierValidationRules = [
  body('companyName')
    .trim()
    .notEmpty()
    .withMessage('Company name is required'),
  
  body('contactPerson')
    .trim()
    .notEmpty()
    .withMessage('Contact person name is required'),
  
  body('email')
    .isEmail()
    .normalizeEmail()
    .withMessage('Please provide a valid email address'),
  
  body('password')
    .isLength({ min: 6 })
    .withMessage('Password must be at least 6 characters long'),
  
  body('phone')
    .trim()
    .matches(/^[0-9]{10}$/)
    .withMessage('Please provide a valid 10-digit phone number'),
  
  body('address.street')
    .trim()
    .notEmpty()
    .withMessage('Street address is required'),
  
  body('address.city')
    .trim()
    .notEmpty()
    .withMessage('City is required'),
  
  body('address.state')
    .trim()
    .notEmpty()
    .withMessage('State is required'),
  
  body('address.pincode')
    .trim()
    .matches(/^[0-9]{6}$/)
    .withMessage('Please provide a valid 6-digit pincode'),
  
  body('businessType')
    .isIn(['Manufacturer', 'Distributor', 'Retailer', 'Wholesaler', 'Service Provider'])
    .withMessage('Please select a valid business type')
]

// Validation rules for registration
const registrationValidationRules = [
  body('companyName')
    .trim()
    .isLength({ min: 2, max: 100 })
    .withMessage('Company name must be between 2 and 100 characters'),
  
  body('contactPerson')
    .trim()
    .isLength({ min: 2, max: 50 })
    .withMessage('Contact person name must be between 2 and 50 characters'),
  
  body('email')
    .isEmail()
    .normalizeEmail()
    .withMessage('Please provide a valid email address'),
  
  body('password')
    .isLength({ min: 6 })
    .withMessage('Password must be at least 6 characters long'),
  
  body('phone')
    .trim()
    .matches(/^[0-9]{10}$/)
    .withMessage('Please provide a valid 10-digit phone number'),
  
  body('address.street')
    .trim()
    .isLength({ min: 5, max: 200 })
    .withMessage('Street address must be between 5 and 200 characters'),
  
  body('address.city')
    .trim()
    .isLength({ min: 2, max: 50 })
    .withMessage('City must be between 2 and 50 characters'),
  
  body('address.state')
    .trim()
    .isLength({ min: 2, max: 50 })
    .withMessage('State must be between 2 and 50 characters'),
  
  body('address.pincode')
    .isPostalCode('IN')
    .withMessage('Please provide a valid Indian pincode'),
  
  body('businessType')
    .isIn(['Manufacturer', 'Distributor', 'Retailer', 'Wholesaler', 'Service Provider'])
    .withMessage('Please select a valid business type')
]

// Login validation
const loginValidationRules = [
  body('email')
    .isEmail()
    .normalizeEmail()
    .withMessage('Please provide a valid email address'),
  
  body('password')
    .notEmpty()
    .withMessage('Password is required')
]

// Medicine validation - Extended to support full supplier inventory
const medicineValidationRules = [
  // Required fields
  body('name')
    .trim()
    .isLength({ min: 2, max: 100 })
    .withMessage('Medicine name must be between 2 and 100 characters'),
  
  body('generic_name')
    .trim()
    .isLength({ min: 2, max: 100 })
    .withMessage('Generic name must be between 2 and 100 characters'),
  
  body('manufacturer')
    .trim()
    .isLength({ min: 2, max: 100 })
    .withMessage('Manufacturer must be between 2 and 100 characters'),
  
  body('strength')
    .trim()
    .isLength({ min: 1, max: 50 })
    .withMessage('Strength is required'),
  
  body('packSize')
    .trim()
    .isLength({ min: 1, max: 50 })
    .withMessage('Pack size is required'),
  
  body('mrp')
    .isNumeric()
    .withMessage('MRP must be a number')
    .isFloat({ min: 0 })
    .withMessage('MRP must be positive'),
  
  body('supplierPrice')
    .isNumeric()
    .withMessage('Supplier price must be a number')
    .isFloat({ min: 0 })
    .withMessage('Supplier price must be positive'),
  
  body('stock')
    .isInt({ min: 0 })
    .withMessage('Stock must be a positive integer'),
  
  // Optional fields (still accept them if provided)
  body('medicine_id').optional(),
  body('category').optional(),
  body('medical_system').optional(),
  body('minOrderQuantity').optional().isInt({ min: 1 }),
  body('scheme').optional(),
  body('description').optional(),
  body('isAvailable').optional().isBoolean(),
  body('expiryDate').optional(),
  body('brand_names').optional().isArray(),
  body('formulation').optional(),
  body('primary_specialty').optional(),
]

// ===== PUBLIC ROUTES (No Authentication) =====
// Supplier self-registration and login

// Supplier Registration (Public)
router.post('/auth/register', registrationValidationRules, SupplierAuthController.register)

// Supplier Login (Public)
router.post('/auth/login', loginValidationRules, SupplierAuthController.login)

// Forgot Password (Public)
router.post('/auth/forgot-password', [
  body('email').isEmail().normalizeEmail().withMessage('Valid email is required')
], SupplierAuthController.forgotPassword)

// Reset Password (Public)
router.post('/auth/reset-password/:token', [
  body('password').isLength({ min: 6 }).withMessage('Password must be at least 6 characters')
], SupplierAuthController.resetPassword)

// ===== PROTECTED ROUTES (Supplier Authentication Required) =====
router.use('/auth', verifySupplierJWT)
router.use('/medicines', verifySupplierJWT, checkSupplierStatus('Active'))
router.use('/masters', verifySupplierJWT, checkSupplierStatus('Active'))
router.use('/dashboard', verifySupplierJWT, checkSupplierStatus('Active'))
router.use('/orders', verifySupplierJWT, checkSupplierStatus('Active'))

// ── Medicine Masters (Category / Unit / Company) ──
router.get('/masters/all',  getAllMasters)           // GET all 3 types in one shot
router.get('/masters',      getMasters)              // GET ?type=category|unit|company
router.post('/masters',     createMaster)            // POST { type, name, description? }
router.put('/masters/:id',  updateMaster)            // PUT { name?, description?, isActive? }
router.delete('/masters/:id', deleteMaster)          // DELETE (soft)

// Auth routes (protected)
router.get('/auth/profile', SupplierAuthController.getProfile)
router.put('/auth/profile', SupplierAuthController.updateProfile)
router.post('/auth/change-password', [
  body('currentPassword').notEmpty().withMessage('Current password is required'),
  body('newPassword').isLength({ min: 6 }).withMessage('New password must be at least 6 characters')
], SupplierAuthController.changePassword)
router.post('/auth/logout', SupplierAuthController.logout)

// Dashboard routes
router.get('/dashboard/stats', SupplierOrderController.getSupplierDashboardStats)

// Order management routes
router.get('/orders', SupplierOrderController.getSupplierOrders)
router.get('/orders/:id', SupplierOrderController.getOrderById)
router.put('/orders/:id/status', SupplierOrderController.updateOrderStatus)
router.post('/orders/:id/dispatch', SupplierOrderController.dispatchOrder)

// Medicine management routes
router.get('/medicines', SupplierMedicineController.getMedicines)
router.get('/medicines/categories', SupplierMedicineController.getCategories)
router.get('/medicines/export', SupplierMedicineController.exportMedicines)
// ✅ Static paths BEFORE '/medicines/:medicineId' so they are not shadowed
router.post('/medicines/bulk-upload', excelUpload.single('file'), SupplierMedicineController.bulkUploadMedicines)
router.put('/medicines/bulk-update', SupplierMedicineController.bulkUpdate)
router.get('/medicines/:medicineId', SupplierMedicineController.getMedicineById)
router.post('/medicines', medicineValidationRules, SupplierMedicineController.addMedicine)
router.put('/medicines/:medicineId', medicineValidationRules, SupplierMedicineController.updateMedicine)
router.patch('/medicines/:medicineId/stock', [
  body('stock').isInt({ min: 0 }).withMessage('Stock must be a positive integer')
], SupplierMedicineController.updateStock)
router.patch('/medicines/:medicineId/toggle', SupplierMedicineController.toggleAvailability)
router.delete('/medicines/:medicineId', SupplierMedicineController.deleteMedicine)

// ===== SUPER ADMIN ROUTES ONLY (Supplier Management) =====
router.use('/admin', verifyMainJWT, authorizeMainUserType('Super Admin'))

// Get all suppliers for super admin ONLY
router.get('/admin/list', SupplierController.getAllSuppliers)
router.get('/admin/stats', SupplierController.getSupplierStats)
router.get('/admin/:id', SupplierController.getSupplierById)

// Quick login as supplier (Super Admin only)
router.post('/admin/:supplierId/quick-login', SupplierAuthController.quickLogin)

// Create new supplier (Super Admin only)
router.post('/admin/create', supplierValidationRules, SupplierController.createSupplier)

// Medicine management for suppliers (Super Admin only)
// ✅ SECURITY: these were previously reachable WITHOUT any auth
const superAdminOnly = [verifyMainJWT, authorizeMainUserType('Super Admin')]
router.get('/:supplierId', ...superAdminOnly, SupplierController.getSupplierById)
router.get('/:supplierId/medicines', ...superAdminOnly, SupplierController.getSupplierMedicines)
router.post('/:supplierId/medicines', ...superAdminOnly, SupplierController.addMedicineToSupplier)
router.put('/:supplierId/medicines/:medicineId', ...superAdminOnly, SupplierController.updateMedicine)
router.delete('/:supplierId/medicines/:medicineId', ...superAdminOnly, SupplierController.deleteMedicine)

// Update supplier status
router.patch('/admin/:id/status', SupplierController.updateSupplierStatus)
router.delete('/admin/:id', SupplierController.deleteSupplier)

export default router