/**
 * Seed Script: Create sample PurchaseInvoices that match actual app flow
 *
 * ACTUAL FLOW:
 *   Frontend → POST /purchase/orders (PurchaseOrder)
 *            → POST /purchase/grn    (GRN + stock update)
 *            → [auto] PurchaseInvoice created inside createGRN()
 *
 * This seeder creates PurchaseInvoices DIRECTLY (same schema + fields that
 * createGRN() auto-creates) — so dashboard data is identical to real flow.
 *
 * Usage:
 *   node scripts/seed-purchase-invoices.js
 */

import "../config/env.js";
import mongoose from "mongoose";
import dns from "dns";

dns.setDefaultResultOrder("ipv4first");

const MAIN_URI = process.env.MAIN_DB_URI;

/* ── Main DB: Tenant list ── */
const TenantSchema = new mongoose.Schema({ subdomain: String, dbUri: String, schoolName: String });
const TenantModel  = mongoose.model("Tenant", TenantSchema);

/* ── PurchaseInvoice schema — exact copy from PurchaseInvoice.model.js ── */
const PurchaseItemSchema = new mongoose.Schema({
  medicineId:   { type: mongoose.Schema.Types.ObjectId },
  medicineName: String,
  batchNo:      String,
  expiryDate:   Date,
  qty:          Number,          // ← grnReceivedQty maps here (actual received qty)
  freeQty:      { type: Number, default: 0 },
  ptr:          Number,          // purchase price to retailer
  mrp:          { type: Number, default: 0 },
  discountPct:  { type: Number, default: 0 },
  gstPct:       { type: Number, default: 0 },
  amount:       Number,          // qty * ptr (after discount)
  rackLabel:    String,
}, { _id: false });

const PurchaseInvoiceSchema = new mongoose.Schema({
  billNo:       { type: String, required: true, unique: true },
  billDate:     { type: Date, default: Date.now },
  supplierId:   { type: mongoose.Schema.Types.ObjectId },
  supplierName: String,
  poRef:        String,
  items:        [PurchaseItemSchema],
  subtotal:     { type: Number, default: 0 },
  discountAmt:  { type: Number, default: 0 },
  gstAmt:       { type: Number, default: 0 },
  totalAmt:     { type: Number, required: true },
  paymentMode:  { type: String, enum: ['Cash', 'Credit', 'UPI', 'Bank Transfer', 'Cheque'], default: 'Credit' },
  paidAmt:      { type: Number, default: 0 },
  dueAmt:       { type: Number, default: 0 },
  status:       { type: String, enum: ['Paid', 'Due', 'Partial', 'Cancelled'], default: 'Due' },
  notes:        String,
}, { timestamps: true });

/* ── Sample reference data (matches what createGRN receives) ── */
const SUPPLIERS = [
  { name: 'Cipla Pharma Ltd',        id: new mongoose.Types.ObjectId() },
  { name: 'Sun Pharma Distributors', id: new mongoose.Types.ObjectId() },
  { name: "Dr. Reddy's Wholesale",   id: new mongoose.Types.ObjectId() },
  { name: 'Mankind Pharma',          id: new mongoose.Types.ObjectId() },
];

// medicines — same structure createGRN passes to PurchaseInvoice
const MEDICINES = [
  { name: 'Paracetamol 500mg',  id: new mongoose.Types.ObjectId(), ptr: 32,  mrp: 42,  gstPct: 5  },
  { name: 'Amoxicillin 500mg',  id: new mongoose.Types.ObjectId(), ptr: 85,  mrp: 110, gstPct: 12 },
  { name: 'Metformin 500mg',    id: new mongoose.Types.ObjectId(), ptr: 55,  mrp: 72,  gstPct: 12 },
  { name: 'Atorvastatin 10mg',  id: new mongoose.Types.ObjectId(), ptr: 120, mrp: 155, gstPct: 12 },
  { name: 'Omeprazole 20mg',    id: new mongoose.Types.ObjectId(), ptr: 48,  mrp: 65,  gstPct: 5  },
  { name: 'Cetirizine 10mg',    id: new mongoose.Types.ObjectId(), ptr: 25,  mrp: 35,  gstPct: 5  },
  { name: 'Azithromycin 500mg', id: new mongoose.Types.ObjectId(), ptr: 95,  mrp: 125, gstPct: 12 },
  { name: 'Pantoprazole 40mg',  id: new mongoose.Types.ObjectId(), ptr: 60,  mrp: 80,  gstPct: 12 },
];

// Payment modes + derived status (same logic as createGRN auto-create)
const PAYMENT_MODES = ['Cash', 'Credit', 'UPI', 'Bank Transfer', 'Cash', 'Credit', 'UPI', 'Credit'];
const paymentStatus = (mode) => mode === 'Cash' ? 'Paid' : 'Due';

const rand = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const pick  = (arr)      => arr[rand(0, arr.length - 1)];

/**
 * buildInvoice() mirrors exactly what createGRN()'s auto-create block does:
 *  - items have: medicineId, medicineName, batchNo, expiryDate,
 *                qty (= grnReceivedQty), ptr, mrp, discountPct, gstPct, amount
 *  - subtotal = sum(item.amount)
 *  - discountAmt derived from item discountPcts
 *  - gstAmt = sum(item.amount * item.gstPct / 100)
 *  - totalAmt = subtotal - discountAmt + gstAmt
 *  - paidAmt = totalAmt if Cash, else 0
 *  - status  = 'Paid' if Cash, else 'Due'
 */
function buildInvoice(index, daysAgo, billNoCounter) {
  const billDate = new Date();
  billDate.setDate(billDate.getDate() - daysAgo);
  billDate.setHours(rand(8, 20), rand(0, 59), rand(0, 59), 0);

  const supplier    = pick(SUPPLIERS);
  const payMode     = PAYMENT_MODES[index % PAYMENT_MODES.length];
  const itemCount   = rand(2, 5);
  const selectedMeds = [...MEDICINES].sort(() => Math.random() - 0.5).slice(0, itemCount);

  const items = selectedMeds.map(med => {
    const qty        = rand(10, 100);            // = grnReceivedQty
    const discountPct = rand(0, 15);
    const baseAmount = qty * med.ptr;
    const afterDisc  = +(baseAmount * (1 - discountPct / 100)).toFixed(2);

    return {
      medicineId:   med.id,
      medicineName: med.name,
      batchNo:      `B${rand(1000, 9999)}`,
      expiryDate:   new Date(Date.now() + rand(180, 730) * 86400000),
      qty,                                       // ← grnReceivedQty
      freeQty:      0,
      ptr:          med.ptr,
      mrp:          med.mrp,
      discountPct,
      gstPct:       med.gstPct,
      amount:       afterDisc,                   // qty * ptr * (1 - disc%)
      rackLabel:    '',
    };
  });

  // Same calculation as createGRN auto-create block
  const subtotal    = +items.reduce((s, i) => s + i.amount, 0).toFixed(2);
  const avgDiscPct  = items.reduce((s, i) => s + i.discountPct, 0) / items.length;
  const discountAmt = +(subtotal * avgDiscPct / 100).toFixed(2);
  const gstAmt      = +items.reduce((s, i) => s + (i.amount * i.gstPct / 100), 0).toFixed(2);
  const totalAmt    = +(subtotal - discountAmt + gstAmt).toFixed(2);
  const paidAmt     = payMode === 'Cash' ? totalAmt : payMode === 'UPI' ? totalAmt : 0;
  const status      = paidAmt >= totalAmt ? 'Paid' : paidAmt > 0 ? 'Partial' : 'Due';

  return {
    billNo:       `PI-${String(billNoCounter).padStart(5, '0')}`,
    billDate,
    supplierId:   supplier.id,
    supplierName: supplier.name,
    poRef:        `PO-${String(rand(2400, 2500)).padStart(4, '0')}`,
    items,
    subtotal,
    discountAmt,
    gstAmt,
    totalAmt,
    paymentMode:  payMode,
    paidAmt,
    dueAmt:       +(totalAmt - paidAmt).toFixed(2),
    status,
  };
}

async function main() {
  console.log('\n🌱 Purchase Invoice Seed Script (flow-matched)');
  console.log('================================================\n');

  console.log('📡 Connecting to main DB...');
  await mongoose.connect(MAIN_URI, { family: 4, serverSelectionTimeoutMS: 15000 });
  console.log('✅ Main DB connected\n');

  const tenants = await TenantModel.find({ dbUri: { $exists: true, $ne: '' } }).lean();
  if (!tenants.length) { console.error('❌ No tenants found'); process.exit(1); }

  console.log('📋 Tenants:');
  tenants.forEach((t, i) => console.log(`  [${i}] ${t.subdomain || t.schoolName}`));

  const tenant = tenants.find(t => t.subdomain === 'sharmapharmacy') || tenants[0];
  console.log(`\n✅ Using: "${tenant.subdomain || tenant.schoolName}"\n`);

  console.log('📡 Connecting to tenant DB...');
  const conn = await mongoose.createConnection(tenant.dbUri, { family: 4, serverSelectionTimeoutMS: 15000 }).asPromise();
  console.log('✅ Tenant DB connected\n');

  let PurchaseInvoice;
  try { PurchaseInvoice = conn.model('PurchaseInvoice'); }
  catch { PurchaseInvoice = conn.model('PurchaseInvoice', PurchaseInvoiceSchema); }

  const existing = await PurchaseInvoice.countDocuments();
  console.log(`📊 Existing invoices: ${existing}`);

  if (existing >= 10) {
    console.log('ℹ️  Already seeded. To re-seed, delete existing:');
    console.log('   db.purchaseinvoices.deleteMany({})  in MongoDB shell\n');
    await conn.close();
    await mongoose.disconnect();
    return;
  }

  console.log('📝 Creating invoices...\n');

  let counter = existing + 1;
  const toCreate = [];

  // Today: 3 invoices (spread across hours)
  for (let i = 0; i < 3; i++) toCreate.push(buildInvoice(i, 0, counter++));

  // This week (days 1–6): 2 per day = 12 invoices
  for (let d = 1; d <= 6; d++) {
    toCreate.push(buildInvoice(d * 2,     d, counter++));
    toCreate.push(buildInvoice(d * 2 + 1, d, counter++));
  }

  // This month (days 7–29): 1 per day = 23 invoices
  for (let d = 7; d <= 29; d++) toCreate.push(buildInvoice(d, d, counter++));

  const result = await PurchaseInvoice.insertMany(toCreate, { ordered: false });
  console.log(`✅ Created ${result.length} invoices\n`);

  // Summary
  const todayStart = new Date(); todayStart.setHours(0,0,0,0);
  const todayEnd   = new Date(); todayEnd.setHours(23,59,59,999);
  const weekStart  = new Date(); weekStart.setDate(weekStart.getDate() - 6); weekStart.setHours(0,0,0,0);
  const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0,0,0,0);

  const [todayCount, weekCount, monthCount, totalCount] = await Promise.all([
    PurchaseInvoice.countDocuments({ billDate: { $gte: todayStart, $lte: todayEnd } }),
    PurchaseInvoice.countDocuments({ billDate: { $gte: weekStart } }),
    PurchaseInvoice.countDocuments({ billDate: { $gte: monthStart } }),
    PurchaseInvoice.countDocuments(),
  ]);

  console.log('📊 Summary:');
  console.log(`   Today   : ${todayCount} invoices`);
  console.log(`   This week  : ${weekCount} invoices`);
  console.log(`   This month : ${monthCount} invoices`);
  console.log(`   Total      : ${totalCount} invoices`);
  console.log('\n🎉 Done! Dashboard will now show real data.\n');
  console.log('NOTE: Going forward, real data comes automatically when');
  console.log('      a GRN is created via POST /api/franchise/purchase/grn\n');

  await conn.close();
  await mongoose.disconnect();
  process.exit(0);
}

main().catch(err => {
  console.error('❌ Failed:', err.message);
  process.exit(1);
});
