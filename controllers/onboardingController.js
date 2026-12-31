/* eslint-disable */
import { randomBytes } from 'node:crypto';
import { buildFranchisePortalUrl } from '../utils/franchisePortalUrl.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { apiResponse }  from '../utils/apiResponse.js';
import Registration     from '../models/Registration.model.js';
import Tenant           from '../models/tenant.model.js';
import TenantSubscription from '../models/TenantSubscription.modal.js';
import FreeTrialPackage from '../models/FreeTrialPackage.model.js';
import { getTenantDB }  from '../utils/dbManager.js';
import { getUserModel } from '../models/tenant/user.model.js';
import { sendMail }     from '../utils/mailer.js';
import { sendLeadNotification }  from '../utils/sendLeadNotification.js';

// ─────────────────────────────────────────────────────────────
// POST /api/onboarding/register-franchise  (PUBLIC — website form)
// Creates tenant + users + sends credentials email — no auth needed
// ─────────────────────────────────────────────────────────────
export const registerFranchise = asyncHandler(async (req, res) => {
  // The new account's generated password is returned once; never cache it.
  res.set('Cache-Control', 'no-store');
  const {
    schoolName, subdomain, schoolEmail, schoolContact,
    franchiseAdminName, franchiseAdminEmail, franchiseAdminPhone,
    gstNo, addressLine1, city, state, pincode, plan, source,
  } = req.body;

  // ── Validation ──
  if (!schoolName?.trim()) {
    return res.status(400).json(new apiResponse(400, null, 'Franchise name is required'));
  }
  if (!subdomain?.trim() || !/^[a-z0-9](?:[a-z0-9-]{1,28})[a-z0-9]$/.test(subdomain.trim())) {
    return res.status(400).json(new apiResponse(400, null, 'Invalid subdomain'));
  }
  if (!schoolContact?.trim() || !/^\d{10}$/.test(schoolContact.trim())) {
    return res.status(400).json(new apiResponse(400, null, 'Valid 10-digit phone number required'));
  }

  const cleanSubdomain = subdomain.toLowerCase().trim();
  if (['api', 'www', 'pharmacy', 'franchise', 'app', 'admin', 'portal', 'dashboard', 'mail'].includes(cleanSubdomain)) {
    return res.status(400).json(new apiResponse(400, null, 'This subdomain is reserved. Please choose a different one.'));
  }

  // ── Check duplicate subdomain ──
  const exists = await Tenant.findOne({ subdomain: cleanSubdomain });
  if (exists) {
    return res.status(400).json(new apiResponse(400, null, 'This subdomain is already taken. Please choose a different one.'));
  }

  // ── Create tenant DB URI ──
  const finalDbUri = process.env.BASE_DB_URI
    ? process.env.BASE_DB_URI.replace(/\/[^/]*$/, `/tenant_${cleanSubdomain}`)
    : `mongodb://localhost:27017/tenant_${cleanSubdomain}`;

  // ── Create Tenant ──
  const tenant = await Tenant.create({
    schoolName:          schoolName.trim(),
    schoolEmail:         schoolEmail?.trim() || '',
    schoolContact:       schoolContact.trim(),
    subdomain:           cleanSubdomain,
    dbUri:               finalDbUri,
    isActive:            true,
    ...(franchiseAdminName  && { franchiseAdminName:  franchiseAdminName.trim() }),
    ...(franchiseAdminEmail && { franchiseAdminEmail: franchiseAdminEmail.trim() }),
    ...(franchiseAdminPhone && { franchiseAdminPhone: franchiseAdminPhone.trim() }),
    ...(gstNo               && { gstNo: gstNo.trim() }),
    ...(addressLine1        && { addressLine1: addressLine1.trim() }),
    ...(city                && { city: city.trim() }),
    ...(state               && { state: state.trim() }),
    ...(pincode             && { pincode: pincode.trim() }),
  });

  // ── Create tenant-level users ──
  const tenantDB          = await getTenantDB(finalDbUri);
  const User              = getUserModel(tenantDB);
  const superAdminUserId  = `superadmin_${cleanSubdomain}`;
  const adminUserId       = `admin_${cleanSubdomain}`;
  const superAdminPassword = `Rx!${randomBytes(12).toString('base64url')}7`;
  const adminPassword      = `Rx!${randomBytes(12).toString('base64url')}7`;

  await Promise.all([
    User.create({ userId: superAdminUserId, password: superAdminPassword, role: 'SuperAdmin', name: franchiseAdminName || 'Super Admin', isActive: true }),
    User.create({ userId: adminUserId,      password: adminPassword,      role: 'Admin',      name: 'Franchise Admin',                   isActive: true }),
  ]);

  // ── Auto-assign free trial ──
  try {
    let trialPkg = await FreeTrialPackage.findOne({ isDefault: true, isActive: true }).lean()
      || await FreeTrialPackage.findOne({ isActive: true }).sort({ createdAt: -1 }).lean();

    if (trialPkg) {
      const trialEnd = new Date();
      trialEnd.setDate(trialEnd.getDate() + (trialPkg.durationDays || 30));
      await TenantSubscription.create({
        tenantId:  tenant._id,
        isTrial:   true,
        planName:  trialPkg.name || 'Trial',
        startDate: new Date(),
        endDate:   trialEnd,
        status:    'ACTIVE',
      });
    }
  } catch (_) { /* trial assign optional */ }

  // ── Build portal URL ──
  const franchisePortalUrl = buildFranchisePortalUrl(cleanSubdomain, {
    template: process.env.FRANCHISE_PORTAL_BASE_URL,
    nodeEnv: process.env.NODE_ENV,
    hostname: req.hostname,
    origin: req.get('origin'),
  });

  // ── Send credentials email ──
  const emailTo = franchiseAdminEmail || schoolEmail;
  if (emailTo) {
    sendMail({
      to:      emailTo,
      subject: `🎉 Welcome to RackRx — Your Franchise ${schoolName.trim()} is Live!`,
      html: `
<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"/>
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{background:#f5f5f5;font-family:Arial,sans-serif;color:#1a1a1a;padding:40px 16px}
.wrapper{max-width:560px;margin:auto;background:#fff;border:1px solid #e0e0e0;border-radius:4px}
.header{background:#0E5F57;padding:28px 36px}
.logo{font-size:22px;color:#fff;font-weight:800}
.header-sub{font-size:13px;color:rgba(255,255,255,.75);margin-top:4px}
.content{padding:36px}
.title{font-size:20px;font-weight:700;margin-bottom:8px}
.sub{font-size:14px;color:#555;margin-bottom:28px;line-height:1.6}
.lbl{width:140px;font-size:13px;color:#888;flex-shrink:0}
.val{font-size:13px;color:#1a1a1a;font-weight:600}
.info-block{border:1px solid #e0e0e0;border-radius:4px;overflow:hidden;margin-bottom:16px}
.info-row{display:flex;padding:10px 16px;border-bottom:1px solid #f0f0f0}
.info-row:last-child{border-bottom:none}
.cred{background:#eff8f4;border:1px solid #a7dfc5;border-radius:4px;padding:18px 22px;margin:16px 0}
.cred-t{font-size:14px;font-weight:700;color:#0E5F57;margin-bottom:12px}
.crow{display:flex;margin-bottom:8px}
.clbl{width:130px;font-size:13px;color:#0E5F57}
.cval{font-size:14px;font-weight:700;color:#06372f;font-family:monospace;background:#d4f0e2;padding:2px 10px;border-radius:3px}
.cred2{background:#eff5ff;border:1px solid #a9c4f5;border-radius:4px;padding:18px 22px;margin:16px 0}
.cred2-t{font-size:14px;font-weight:700;color:#1e40af;margin-bottom:12px}
.crow2{display:flex;margin-bottom:8px}
.clbl2{width:130px;font-size:13px;color:#1e40af}
.cval2{font-size:14px;font-weight:700;color:#1e3a8a;font-family:monospace;background:#dbeafe;padding:2px 10px;border-radius:3px}
.btn{display:inline-block;padding:12px 28px;border-radius:4px;font-size:14px;font-weight:700;text-decoration:none;background:#0E5F57;color:#fff;margin-top:16px}
.note{margin-top:20px;border-top:1px solid #eee;padding-top:18px;font-size:13px;color:#666;line-height:1.7}
.footer{border-top:1px solid #e0e0e0;padding:16px 36px}
.footer p{font-size:12px;color:#aaa}
.footer a{color:#0E5F57;text-decoration:none}
</style></head><body>
<div class="wrapper">
  <div class="header"><div class="logo">RackRx</div><div class="header-sub">Pharmacy Franchise Software</div></div>
  <div class="content">
    <div class="title">Your franchise is live, ${franchiseAdminName || 'there'}! 🎉</div>
    <div class="sub"><strong>${schoolName.trim()}</strong> has been successfully registered. Your portal is ready to use.</div>
    <div class="info-block">
      <div class="info-row"><span class="lbl">Franchise</span><span class="val">${schoolName.trim()}</span></div>
      <div class="info-row"><span class="lbl">Portal URL</span><span class="val"><a href="${franchisePortalUrl}" style="color:#0E5F57">${franchisePortalUrl}</a></span></div>
      ${city ? `<div class="info-row"><span class="lbl">Location</span><span class="val">${city}${state ? ', ' + state : ''}</span></div>` : ''}
    </div>
    <div class="cred">
      <div class="cred-t">🔐 Super Admin Login</div>
      <div class="crow"><span class="clbl">User ID</span><span class="cval">${superAdminUserId}</span></div>
      <div class="crow"><span class="clbl">Password</span><span class="cval">${superAdminPassword}</span></div>
    </div>
    <div class="cred2">
      <div class="cred2-t">👤 Admin Login</div>
      <div class="crow2"><span class="clbl2">User ID</span><span class="cval2">${adminUserId}</span></div>
      <div class="crow2"><span class="clbl2">Password</span><span class="cval2">${adminPassword}</span></div>
    </div>
    <a href="${franchisePortalUrl}" class="btn">Open My Franchise Portal →</a>
    <div class="note"><strong>Important:</strong> Please change your password after first login. Keep these credentials secure.</div>
  </div>
  <div class="footer"><p>© 2026 RackRx &nbsp;|&nbsp; <a href="https://rackrx.com">rackrx.com</a></p></div>
</div></body></html>`,
    }).catch((err) => console.warn('Credentials email failed:', err.message));
  }

  // ── Also notify sales team + save as lead ──
  sendLeadNotification({
    contactName:    franchiseAdminName || schoolName,
    email:          emailTo || 'not provided',
    mobileNo:       schoolContact,
    whatsappNo:     franchiseAdminPhone || schoolContact,
    subdomain:      cleanSubdomain,
    source:         source || 'website-registration',
    registrationId: tenant._id.toString(),
  }).catch(() => {});

  // ── Save as Registration/Lead for FRANCHISE-TENANT-ADMIN leads panel ──
  try {
    await Registration.create({
      contactName:  franchiseAdminName || schoolName,
      mobileNo:     schoolContact,
      whatsappNo:   franchiseAdminPhone || schoolContact,
      schoolEmail:  emailTo || '',
      city:         city || '',
      state:        state || '',
      subdomain:    cleanSubdomain,
      schoolName:   schoolName,
      plan:         plan || 'Growth',
      source:       source || 'website',
      status:       'COMPLETED',   // already created → COMPLETED
    });
  } catch (leadErr) {
    console.warn('Lead save skipped:', leadErr.message);
  }

  return res.status(201).json(new apiResponse(201, {
    tenantId:        tenant._id,
    subdomain:       cleanSubdomain,
    franchiseName:   schoolName.trim(),
    portalUrl:       franchisePortalUrl,
    superAdminId:    superAdminUserId,
    superAdminPassword, // One-time credentials for the newly registered tenant only
    adminId:         adminUserId,
  }, 'Franchise registered successfully! Credentials sent to your email.'));
});

// ── POST /api/onboarding/registrations  (public — landing page form)
export const createRegistration = asyncHandler(async (req, res) => {
  const { contactName, mobileNo, whatsappNo, schoolEmail, city, state, plan, source } = req.body;

  if (!contactName?.trim()) {
    return res.status(400).json(new apiResponse(400, null, 'Name is required'));
  }
  if (!mobileNo?.trim() || !/^\d{10}$/.test(mobileNo.trim())) {
    return res.status(400).json(new apiResponse(400, null, 'Valid 10-digit mobile number is required'));
  }

  // Dedup: same mobile within 10 minutes
  const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000);
  const existing = await Registration.findOne({
    mobileNo: mobileNo.trim(),
    createdAt: { $gte: tenMinutesAgo },
  });

  if (existing) {
    return res.status(200).json(new apiResponse(200, { _id: existing._id }, 'Request already received'));
  }

  const registration = await Registration.create({
    contactName: contactName.trim(),
    mobileNo:    mobileNo.trim(),
    whatsappNo:  whatsappNo?.trim() || mobileNo.trim(),
    schoolEmail: schoolEmail?.trim() || '',
    city:        city?.trim()        || '',
    state:       state?.trim()       || '',
    plan:        plan                || 'Demo',
    source:      source              || 'website',
    status:      'LEAD',
  });

  // 1) Fire-and-forget: notify sales/marketing team
  sendLeadNotification({
    contactName:    registration.contactName,
    email:          registration.schoolEmail || 'not provided',
    mobileNo:       registration.mobileNo,
    whatsappNo:     registration.whatsappNo,
    subdomain:      registration.subdomain || 'pending',
    source:         registration.source,
    registrationId: registration._id.toString(),
  }).catch((err) => console.warn('Lead notification skipped:', err.message));

  // 2) Fire-and-forget: send confirmation email to the lead (only if email provided)
  if (registration.schoolEmail) {
    sendLeadConfirmation({
      contactName: registration.contactName,
      email:       registration.schoolEmail,
      mobileNo:    registration.mobileNo,
      plan:        registration.plan,
    }).catch((err) => console.warn('Lead confirmation email skipped:', err.message));
  }

  return res.status(201).json(new apiResponse(201, {
    _id:  registration._id,
    name: registration.contactName,
  }, 'Request received successfully'));
});

// ── GET /api/onboarding/registrations  (admin — FRANCHISE-TENANT-ADMIN leads page)
export const getRegistrations = asyncHandler(async (req, res) => {
  const {
    page         = 1,
    limit        = 10,
    search       = '',
    status       = '',
    isPagination = 'true',
  } = req.query;

  const filter = {};

  if (status) {
    filter.status = status;
  }

  if (search) {
    const regex = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [
      { contactName: regex },
      { mobileNo:    regex },
      { schoolEmail: regex },
      { subdomain:   regex },
      { schoolName:  regex },
    ];
  }

  if (isPagination === 'false') {
    // Return all (for exports)
    const registrations = await Registration.find(filter).sort({ createdAt: -1 }).lean();
    return res.status(200).json(new apiResponse(200, { registrations, total: registrations.length }, 'Registrations fetched'));
  }

  const skip  = (Number(page) - 1) * Number(limit);
  const [registrations, total] = await Promise.all([
    Registration.find(filter).sort({ createdAt: -1 }).skip(skip).limit(Number(limit)).lean(),
    Registration.countDocuments(filter),
  ]);

  return res.status(200).json(new apiResponse(200, {
    registrations,
    total,
    page:       Number(page),
    totalPages: Math.ceil(total / Number(limit)),
  }, 'Registrations fetched'));
});

// ── GET /api/onboarding/registrations/:id
export const getRegistrationById = asyncHandler(async (req, res) => {
  const reg = await Registration.findById(req.params.id).lean();
  if (!reg) return res.status(404).json(new apiResponse(404, null, 'Registration not found'));
  return res.status(200).json(new apiResponse(200, reg, 'Registration fetched'));
});

// ── PATCH /api/onboarding/registrations/:id  (update status / notes)
export const updateRegistration = asyncHandler(async (req, res) => {
  const allowed = ['status', 'notes', 'rejectionReason', 'schoolName', 'plan'];
  const update  = {};
  allowed.forEach((k) => { if (req.body[k] !== undefined) update[k] = req.body[k]; });

  const reg = await Registration.findByIdAndUpdate(req.params.id, update, { new: true });
  if (!reg) return res.status(404).json(new apiResponse(404, null, 'Registration not found'));
  return res.status(200).json(new apiResponse(200, reg, 'Registration updated'));
});

// ── DELETE /api/onboarding/registrations/:id
export const deleteRegistration = asyncHandler(async (req, res) => {
  const reg = await Registration.findByIdAndDelete(req.params.id);
  if (!reg) return res.status(404).json(new apiResponse(404, null, 'Registration not found'));
  return res.status(200).json(new apiResponse(200, null, 'Registration deleted'));
});
