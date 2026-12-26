import mongoose from 'mongoose';

const SaleItemSchema = new mongoose.Schema({
  medicineId:   { type: mongoose.Schema.Types.ObjectId, ref: 'Medicine' },  // optional — not available for manual entries
  medicineName: { type: String },
  batchId:      { type: mongoose.Schema.Types.ObjectId, ref: 'MedicineBatch' },
  batchNo:      { type: String },
  // batches the stock really came from (a line can use more than one)
  batchParts:   { type: [{ _id: false, batchId: { type: mongoose.Schema.Types.ObjectId, ref: 'MedicineBatch' }, batchNo: String, qty: Number }], default: undefined },
  expiryDate:   { type: Date },
  qty:          { type: Number, required: true },
  mrp:          { type: Number, required: true },
  ptr:          { type: Number },
  discountPct:  { type: Number, default: 0 },
  gstPct:       { type: Number, default: 0 },
  hsnCode:      { type: String },
  amount:       { type: Number, required: true },
}, { _id: false });

const SaleInvoiceSchema = new mongoose.Schema({
  invoiceNo:    { type: String, required: true, unique: true, trim: true },
  invoiceDate:  { type: Date, default: Date.now },
  customerId:   { type: mongoose.Schema.Types.ObjectId, ref: 'Customer' },
  customerName: { type: String, default: 'Walk-in Customer' },
  customerPhone: { type: String },
  items:        [SaleItemSchema],
  subtotal:     { type: Number, default: 0 },
  discountAmt:  { type: Number, default: 0 },
  gstAmt:       { type: Number, default: 0 },
  roundOff:     { type: Number, default: 0 },
  totalAmt:     { type: Number, required: true },
  paymentMode:  { type: String, enum: ['Cash', 'UPI', 'Card', 'Credit', 'Wallet', 'Split'], default: 'Cash' },
  paidAmt:      { type: Number, default: 0 },
  dueAmt:       { type: Number, default: 0 },
  cashierId:    { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  cashierName:  { type: String },
  isReturn:     { type: Boolean, default: false },
  originalInvoiceNo: { type: String, trim: true, index: true },   // for returns / exchanges
  returnReason: { type: String, trim: true },
  status:       { type: String, enum: ['Completed', 'Held', 'Cancelled', 'Returned'], default: 'Completed' },
  notes:        { type: String, trim: true },
}, { timestamps: true });

export const getSaleInvoiceModel = (connection) => {
  try { return connection.model('SaleInvoice'); }
  catch { return connection.model('SaleInvoice', SaleInvoiceSchema); }
};
