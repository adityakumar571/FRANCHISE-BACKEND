import Tenant from "../models/tenant.model.js";
import TenantSubscription from "../models/TenantSubscription.modal.js";
import FreeTrialPackage from "../models/FreeTrialPackage.model.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { apiResponse } from "../utils/apiResponse.js";
import { getTenantDB } from "../utils/dbManager.js";
import { getUserModel } from "../models/tenant/user.model.js";
import mongoose from "mongoose";
import { sendMail } from "../utils/mailer.js";

/* ─────────────────────────────────────────────────────────────
   POST /api/schools  — Register a new franchise tenant
───────────────────────────────────────────────────────────── */
export const registerTenant = asyncHandler(async (req, res) => {
    const {
        schoolName,       // franchiseName stored as schoolName for compatibility
        subdomain,
        schoolEmail,
        schoolContact,
        logo,
        dbUri,
        description,
        // Franchise-specific fields
        franchiseCode,
        businessType,
        gstNo,
        franchiseAdminName,
        franchiseAdminEmail,
        franchiseAdminPhone,
        addressLine1,
        city,
        state,
        country,
        pincode,
    } = req.body;

    if (!schoolName || !subdomain) {
        return res.status(400).json(new apiResponse(400, null, "Franchise name & subdomain are required"));
    }

    const cleanSubdomain = subdomain.toLowerCase().trim();

    const exists = await Tenant.findOne({ subdomain: cleanSubdomain });
    if (exists) {
        return res.status(400).json(new apiResponse(400, null, "Subdomain already exists"));
    }

    const finalDbUri = dbUri
        ? dbUri
        : process.env.BASE_DB_URI.replace(/\/[^/]*$/, `/tenant_${cleanSubdomain}`);

    // Create tenant record
    const tenant = await Tenant.create({
        schoolName,
        schoolEmail,
        schoolContact,
        subdomain: cleanSubdomain,
        dbUri: finalDbUri,
        logo,
        description,
        isActive: true,
        ...(franchiseCode       && { franchiseCode }),
        ...(businessType        && { businessType }),
        ...(gstNo               && { gstNo }),
        ...(franchiseAdminName  && { franchiseAdminName }),
        ...(franchiseAdminEmail && { franchiseAdminEmail }),
        ...(franchiseAdminPhone && { franchiseAdminPhone }),
        ...(addressLine1        && { addressLine1 }),
        ...(city                && { city }),
        ...(state               && { state }),
        ...(country             && { country }),
        ...(pincode             && { pincode }),
    });

    // Connect to tenant DB and create default admin users
    const tenantDB = await getTenantDB(finalDbUri);
    const User = getUserModel(tenantDB);

    const superAdminUserId = `superadmin_${cleanSubdomain}`;
    const superAdminPassword = Math.random().toString(36).slice(-8);
    const adminUserId = `admin_${cleanSubdomain}`;
    const adminPassword = Math.random().toString(36).slice(-8);

    await User.create({
        userId: superAdminUserId,
        password: superAdminPassword,
        plainPassword: superAdminPassword, // ✅ Store plain password for display
        role: "SuperAdmin",
        name: "Super Admin",
        isNew: false,
        isActive: true,
    });

    await User.create({
        userId: adminUserId,
        password: adminPassword,
        plainPassword: adminPassword, // ✅ Store plain password for display
        role: "Admin",
        name: "Franchise Admin",
        isNew: false,
        isActive: true,
    });

    // Send credentials email
    const emailTo = franchiseAdminEmail || schoolEmail;
    if (emailTo) {
        try {
            const franchisePortalUrl = process.env.FRANCHISE_PORTAL_BASE_URL
                ? `${process.env.FRANCHISE_PORTAL_BASE_URL.replace('{subdomain}', cleanSubdomain)}`
                : `http://${cleanSubdomain}.localhost:5173`;

            await sendMail({
                to: emailTo,
                subject: `🎉 Welcome to RackRx — Your Franchise ${schoolName} is Live!`,
                html: `
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{background:#f5f5f5;font-family:Arial,Helvetica,sans-serif;color:#1a1a1a;padding:40px 16px}
.wrapper{max-width:560px;margin:auto;background:#fff;border:1px solid #e0e0e0;border-radius:4px}
.header{background:#0E5F57;padding:28px 36px}
.logo{font-size:22px;color:#fff;font-weight:800;letter-spacing:.5px}
.header-sub{font-size:13px;color:rgba(255,255,255,.75);margin-top:4px}
.content{padding:36px}
.title{font-size:20px;font-weight:700;color:#1a1a1a;margin-bottom:8px}
.subtitle{font-size:14px;color:#555;margin-bottom:28px;line-height:1.6}
.section-label{font-size:11px;font-weight:700;color:#888;text-transform:uppercase;letter-spacing:1.5px;margin-bottom:10px;margin-top:24px}
.section-label:first-of-type{margin-top:0}
.info-block{border:1px solid #e0e0e0;border-radius:4px;overflow:hidden;margin-bottom:4px}
.info-row{display:flex;align-items:center;padding:10px 16px;border-bottom:1px solid #f0f0f0}
.info-row:last-child{border-bottom:none}
.lbl{width:140px;font-size:13px;color:#888;flex-shrink:0}
.val{font-size:13px;color:#1a1a1a;font-weight:600}
.val a{color:#0E5F57;text-decoration:none}
.cred-block{background:#eff8f4;border:1px solid #a7dfc5;border-radius:4px;padding:20px 24px;margin:20px 0}
.cred-title{font-size:14px;font-weight:700;color:#0E5F57;margin-bottom:14px;display:flex;align-items:center;gap:8px}
.cred-row{display:flex;margin-bottom:10px;align-items:center}
.cred-lbl{width:130px;font-size:13px;color:#0E5F57;flex-shrink:0}
.cred-val{font-size:14px;font-weight:700;color:#06372f;font-family:'Courier New',monospace;background:#d4f0e2;padding:3px 10px;border-radius:3px}
.btn{display:inline-block;padding:12px 28px;border-radius:4px;font-size:14px;font-weight:700;text-decoration:none;background:#0E5F57;color:#fff;margin-top:20px}
.note{margin-top:24px;border-top:1px solid #eee;padding-top:20px;font-size:13px;color:#666;line-height:1.7}
.footer{border-top:1px solid #e0e0e0;padding:20px 36px}
.footer p{font-size:12px;color:#aaa;line-height:1.7}
.footer a{color:#0E5F57;text-decoration:none}
</style>
</head>
<body>
<div class="wrapper">
  <div class="header">
    <div class="logo">RackRx</div>
    <div class="header-sub">Pharmacy Franchise Software</div>
  </div>
  <div class="content">
    <div class="title">Your franchise is ready, ${franchiseAdminName || 'there'}! 🎉</div>
    <div class="subtitle">
      <strong>${schoolName}</strong> has been successfully registered on RackRx.
      Your portal is live and ready to use. Below are your login credentials —
      please save them securely.
    </div>

    <div class="section-label">Franchise Details</div>
    <div class="info-block">
      <div class="info-row"><span class="lbl">Franchise Name</span><span class="val">${schoolName}</span></div>
      <div class="info-row"><span class="lbl">Portal URL</span><span class="val"><a href="${franchisePortalUrl}">${franchisePortalUrl}</a></span></div>
      <div class="info-row"><span class="lbl">Subdomain</span><span class="val">${cleanSubdomain}</span></div>
      ${city ? `<div class="info-row"><span class="lbl">City / State</span><span class="val">${city}${state ? ', ' + state : ''}</span></div>` : ''}
    </div>

    <div class="cred-block">
      <div class="cred-title">🔐 Super Admin Login</div>
      <div class="cred-row"><span class="cred-lbl">User ID</span><span class="cred-val">${superAdminUserId}</span></div>
      <div class="cred-row"><span class="cred-lbl">Password</span><span class="cred-val">${superAdminPassword}</span></div>
    </div>

    <div class="cred-block" style="background:#eff5ff;border-color:#a9c4f5">
      <div class="cred-title" style="color:#1e40af">👤 Admin Login</div>
      <div class="cred-row"><span class="cred-lbl" style="color:#1e40af">User ID</span><span class="cred-val" style="background:#dbeafe;color:#1e3a8a">${adminUserId}</span></div>
      <div class="cred-row"><span class="cred-lbl" style="color:#1e40af">Password</span><span class="cred-val" style="background:#dbeafe;color:#1e3a8a">${adminPassword}</span></div>
    </div>

    <a href="${franchisePortalUrl}" class="btn">Open My Franchise Portal →</a>

    <div class="note">
      <strong>Important:</strong> Please change your password after your first login.
      The Super Admin account has full control — keep it secure.<br/><br/>
      Need help getting started? Reply to this email or visit our support portal.
    </div>
  </div>
  <div class="footer">
    <p>
      © 2026 RackRx. Pharmacy franchise management software.<br/>
      <a href="https://rackrx.com">rackrx.com</a>
    </p>
  </div>
</div>
</body>
</html>`,
            });
        } catch (emailErr) {
            console.warn('[registerTenant] Email send failed:', emailErr.message);
        }
    }

    // Auto-assign free trial subscription
    let trialPkg = null;
    try {
        trialPkg = await FreeTrialPackage.findOne({ isDefault: true, isActive: true }).lean();
        if (!trialPkg) {
            trialPkg = await FreeTrialPackage.findOne({ isActive: true }).sort({ createdAt: -1 }).lean();
        }
    } catch (_) { /* no trial available */ }

    if (trialPkg) {
        const trialStart = new Date();
        const trialEnd = new Date();
        trialEnd.setDate(trialEnd.getDate() + (trialPkg.durationDays || 0));

        await TenantSubscription.create({
            tenantId:       tenant._id,
            isTrial:        true,
            trialEndDate:   trialEnd,
            status:         "TRIAL",
            paidStatus:     "PAID",
            totalAmount:    0,
            usedTrialPackageIds: [trialPkg._id],
            currentPlan: {
                name:         trialPkg.name,
                price:        0,
                billingCycle: "Monthly",
                startDate:    trialStart,
                endDate:      trialEnd,
            },
            history: [{
                type:      "TRIAL_START",
                name:      trialPkg.name,
                price:     0,
                startDate: trialStart,
                endDate:   trialEnd,
            }],
        });
    } else {
        await TenantSubscription.create({
            tenantId:    tenant._id,
            isTrial:     false,
            totalAmount: 0,
            status:      "PENDING",
            history:     [],
        });
    }

    return res.status(201).json(
        new apiResponse(201, {
            tenant,
            adminCredentials: { userId: adminUserId, password: adminPassword },
            superAdminCredentials: { userId: superAdminUserId, password: superAdminPassword },
        }, "Franchise registered successfully 🚀")
    );
});

/* ─────────────────────────────────────────────────────────────
   GET /api/schools  — List all franchise tenants
───────────────────────────────────────────────────────────── */
export const getAllTenants = asyncHandler(async (req, res) => {
    const {
        page = 1,
        limit = 10,
        search,
        subdomain,
        isActive,
        isPagination = "true",
    } = req.query;

    const match = {};
    if (isActive !== undefined) match.isActive = isActive === "true";
    if (subdomain) match.subdomain = subdomain;

    let pipeline = [{ $match: match }];

    if (search) {
        const words = search.trim().split(/\s+/).map(w => new RegExp(w, "i"));
        pipeline.push({
            $match: {
                $or: words.flatMap(regex => [
                    { schoolName: { $regex: regex } },
                    { subdomain:  { $regex: regex } },
                ]),
            },
        });
    }

    const totalArr = await Tenant.aggregate([...pipeline, { $count: "count" }]);
    const total = totalArr[0]?.count || 0;

    pipeline.push({ $sort: { createdAt: -1 } });

    if (isPagination === "true") {
        pipeline.push(
            { $skip: (Number(page) - 1) * Number(limit) },
            { $limit: Number(limit) }
        );
    }

    pipeline.push(
        { $lookup: { from: "tenantsubscriptions", localField: "_id", foreignField: "tenantId", as: "subscription" } },
        { $addFields: { subscription: { $arrayElemAt: ["$subscription", 0] } } },
        {
            $addFields: {
                planName:    "$subscription.currentPlan.name",
                planStatus:  "$subscription.status",
                planEndDate: "$subscription.currentPlan.endDate",
                isTrial:     "$subscription.isTrial",
            },
        }
    );

    const tenants = await Tenant.aggregate(pipeline);

    return res.status(200).json(
        new apiResponse(200, {
            tenants,
            total,
            totalPages:  isPagination === "true" ? Math.ceil(total / Number(limit)) : 1,
            currentPage: isPagination === "true" ? Number(page) : null,
        }, "Tenants fetched successfully 🚀")
    );
});

/* ─────────────────────────────────────────────────────────────
   GET /api/schools/:id  — Get franchise by ID with credentials
───────────────────────────────────────────────────────────── */
export const getTenantById = asyncHandler(async (req, res) => {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
        return res.status(400).json(new apiResponse(400, null, "Invalid tenant id"));
    }

    const tenant = await Tenant.findById(id);
    if (!tenant) return res.status(404).json(new apiResponse(404, null, "Tenant not found"));

    // Get admin credentials from tenant DB
    let superAdminCreds = null;
    let adminCreds = null;
    try {
        const tenantDB = await getTenantDB(tenant.dbUri);
        const User = getUserModel(tenantDB);
        
        // Select only required fields (plainPassword will be included, hashed password will be excluded)
        [superAdminCreds, adminCreds] = await Promise.all([
            User.findOne({ role: "SuperAdmin" })
                .select('userId plainPassword role name isActive')
                .lean(),
            User.findOne({ role: "Admin" })
                .select('userId plainPassword role name isActive')
                .lean(),
        ]);

        // Debug logging
        console.log('[getTenantById] SuperAdmin plainPassword:', superAdminCreds?.plainPassword);
        console.log('[getTenantById] Admin plainPassword:', adminCreds?.plainPassword);
        
    } catch (dbErr) {
        console.error(`[getTenantById] DB error for ${tenant.subdomain}:`, dbErr.message);
    }

    const subscription = await TenantSubscription.findOne({ tenantId: tenant._id }).lean();

    return res.status(200).json(
        new apiResponse(200, {
            tenant,
            credentials: superAdminCreds,
            superAdminCredentials: superAdminCreds,
            adminCredentials: adminCreds,
            subscription: {
                status:            subscription?.status || null,
                isTrial:           subscription?.isTrial || false,
                trialEndDate: subscription?.trialEndDate || null,
                currentPlan:  subscription?.currentPlan || null,
            },
        }, "Tenant fetched successfully 🚀")
    );
});

/* ─────────────────────────────────────────────────────────────
   GET /api/schools/:id/users  — Get franchise admin users
───────────────────────────────────────────────────────────── */
export const getTenantUsers = asyncHandler(async (req, res) => {
    const { id } = req.params;

    console.log(`[getTenantUsers] Called with ID: ${id}`); // Debug log

    if (!mongoose.Types.ObjectId.isValid(id)) {
        return res.status(400).json(new apiResponse(400, null, "Invalid tenant id"));
    }

    const tenant = await Tenant.findById(id);
    if (!tenant) return res.status(404).json(new apiResponse(404, null, "Tenant not found"));

    console.log(`[getTenantUsers] Found tenant: ${tenant.schoolName}`); // Debug log

    // Get users from tenant DB
    let users = [];
    try {
        const tenantDB = await getTenantDB(tenant.dbUri);
        const User = getUserModel(tenantDB);
        users = await User.find({ role: { $in: ["SuperAdmin", "Admin"] } })
            .select("userId plainPassword role name isActive createdAt")
            .lean();
        
        console.log(`[getTenantUsers] Found ${users.length} users`); // Debug log
        users.forEach(u => console.log(`  - ${u.role}: ${u.userId} / plainPassword: ${u.plainPassword || 'MISSING'}`)); // Debug log
    } catch (dbErr) {
        console.error(`[getTenantUsers] DB error for ${tenant.subdomain}:`, dbErr.message);
        return res.status(500).json(new apiResponse(500, null, "Failed to fetch users"));
    }

    return res.status(200).json(
        new apiResponse(200, users, "Users fetched successfully 🚀")
    );
});

/* ─────────────────────────────────────────────────────────────
   PATCH /api/schools/:id/change-password  — Change user password
───────────────────────────────────────────────────────────── */
export const changeUserPassword = asyncHandler(async (req, res) => {
    const { id } = req.params;
    const { userId, newPassword } = req.body;

    console.log('🔐 [changeUserPassword] Request:', { tenantId: id, userId, hasNewPassword: !!newPassword });

    if (!mongoose.Types.ObjectId.isValid(id)) {
        return res.status(400).json(new apiResponse(400, null, "Invalid tenant id"));
    }

    if (!userId || !newPassword) {
        return res.status(400).json(new apiResponse(400, null, "userId and newPassword are required"));
    }

    if (newPassword.length < 6) {
        return res.status(400).json(new apiResponse(400, null, "Password must be at least 6 characters"));
    }

    const tenant = await Tenant.findById(id);
    if (!tenant) return res.status(404).json(new apiResponse(404, null, "Tenant not found"));

    // Update user password in tenant DB
    try {
        const tenantDB = await getTenantDB(tenant.dbUri);
        const User = getUserModel(tenantDB);
        
        // ✅ CRITICAL FIX: Explicitly select password field (override select: false)
        // This was the missing fix causing "Password field not populated" error
        const user = await User.findOne({ userId: userId }).select('+password');
        
        console.log('🔍 [changeUserPassword] User lookup:', {
            userFound: !!user,
            hasPassword: !!user?.password,
            passwordLength: user?.password?.length || 0
        });
        
        if (!user) {
            return res.status(404).json(new apiResponse(404, null, `User ${userId} not found`));
        }

        if (!user.password) {
            return res.status(400).json(new apiResponse(400, null, "Password is not set for this user"));
        }

        // Update both password and plainPassword
        user.password = newPassword; // This will be hashed by the pre-save hook
        user.plainPassword = newPassword;
        await user.save();

        console.log(`✅ [changeUserPassword] Password changed for ${user.role} (${userId}) in ${tenant.schoolName}`);

        return res.status(200).json(
            new apiResponse(200, { 
                userId: user.userId, 
                role: user.role,
                newPassword: newPassword // Return plain password for display
            }, "Password changed successfully ✅")
        );
    } catch (dbErr) {
        console.error(`❌ [changeUserPassword] DB error for ${tenant.subdomain}:`, dbErr.message);
        console.error(dbErr.stack);
        return res.status(500).json(new apiResponse(500, null, `Failed to change password: ${dbErr.message}`));
    }
});

/* ─────────────────────────────────────────────────────────────
   PUT /api/schools/:id  — Update franchise
───────────────────────────────────────────────────────────── */
export const updateTenant = asyncHandler(async (req, res) => {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
        return res.status(400).json(new apiResponse(400, null, "Invalid tenant id"));
    }
    const updated = await Tenant.findByIdAndUpdate(id, req.body, { new: true, runValidators: true });
    if (!updated) return res.status(404).json(new apiResponse(404, null, "Tenant not found"));
    return res.status(200).json(new apiResponse(200, updated, "Tenant updated successfully"));
});

/* ─────────────────────────────────────────────────────────────
   DELETE /api/schools/:id  — Delete franchise
───────────────────────────────────────────────────────────── */
export const deleteTenant = asyncHandler(async (req, res) => {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
        return res.status(400).json(new apiResponse(400, null, "Invalid tenant id"));
    }
    const tenant = await Tenant.findById(id);
    if (!tenant) return res.status(404).json(new apiResponse(404, null, "Tenant not found"));
    await tenant.deleteOne();
    return res.status(200).json(new apiResponse(200, null, "Tenant deleted successfully"));
});

/* ─────────────────────────────────────────────────────────────
   PATCH /api/schools/toggle-status/:id  — Toggle active status
───────────────────────────────────────────────────────────── */
export const toggleTenantStatus = asyncHandler(async (req, res) => {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
        return res.status(400).json(new apiResponse(400, null, "Invalid tenant id"));
    }
    const tenant = await Tenant.findById(id);
    if (!tenant) return res.status(404).json(new apiResponse(404, null, "Tenant not found"));
    tenant.isActive = !tenant.isActive;
    await tenant.save();
    return res.status(200).json(
        new apiResponse(200, { tenantId: tenant._id, isActive: tenant.isActive },
            `Franchise is now ${tenant.isActive ? "ACTIVE ✅" : "INACTIVE ❌"}`)
    );
});

/* ─────────────────────────────────────────────────────────────
   POST /api/schools/:id/login-as  — Quick login as tenant user
───────────────────────────────────────────────────────────── */
export const loginAsTenantUser = asyncHandler(async (req, res) => {
    const { id } = req.params;
    const { role = "Admin" } = req.body;

    if (!mongoose.Types.ObjectId.isValid(id)) {
        return res.status(400).json(new apiResponse(400, null, "Invalid tenant id"));
    }
    const tenant = await Tenant.findById(id);
    if (!tenant) return res.status(404).json(new apiResponse(404, null, "Tenant not found"));
    if (!tenant.isActive) return res.status(403).json(new apiResponse(403, null, "Tenant is inactive"));

    const tenantDB = await getTenantDB(tenant.dbUri);
    const User = getUserModel(tenantDB);
    const targetRole = ["Admin", "SuperAdmin"].includes(role) ? role : "Admin";
    const user = await User.findOne({ role: targetRole });

    if (!user) return res.status(404).json(new apiResponse(404, null, `No ${targetRole} found for this franchise`));

    const token = user.generateAuthToken();
    return res.status(200).json(
        new apiResponse(200, {
            token,
            user: { _id: user._id, userId: user.userId, name: user.name, role: user.role },
            subdomain:  tenant.subdomain,
            tenantName: tenant.schoolName,
        }, `Logged in as ${targetRole} of ${tenant.schoolName} ✅`)
    );
});

/* ─────────────────────────────────────────────────────────────
   POST /api/franchise/login  — Franchise portal login
───────────────────────────────────────────────────────────── */
export const franchiseLogin = asyncHandler(async (req, res) => {
    const { userId, password } = req.body;

    console.log('🔐 [franchiseLogin] Request:', { userId, hasPassword: !!password });

    if (!userId || !password) {
        return res.status(400).json(new apiResponse(400, null, "userId and password are required"));
    }
    if (!req.tenant) {
        return res.status(400).json(new apiResponse(400, null, "Franchise not identified. Send x-tenant-id header."));
    }

    const tenant = req.tenant;
    if (!tenant.isActive) return res.status(403).json(new apiResponse(403, null, "This franchise account is inactive."));
    if (!req.db) return res.status(500).json(new apiResponse(500, null, "Franchise database unavailable."));

    const User = getUserModel(req.db);
    
    // ✅ Explicitly select password field for authentication
    const user = await User.findOne({ userId }).select('+password');
    
    console.log('🔍 [franchiseLogin] User lookup:', {
        userFound: !!user,
        hasPassword: !!user?.password,
        passwordLength: user?.password?.length || 0
    });
    
    if (!user) return res.status(401).json(new apiResponse(401, null, "Invalid credentials."));
    
    if (!user.password) {
        return res.status(400).json(new apiResponse(400, null, "Password is not set for this user"));
    }
    
    // 🔐 Use bcrypt password comparison
    const isMatch = await user.comparePassword(password);
    if (!isMatch) return res.status(401).json(new apiResponse(401, null, "Invalid credentials."));
    
    if (!user.isActive) return res.status(403).json(new apiResponse(403, null, "Your account is inactive."));

    const token = user.generateAuthToken();
    user.lastLogin = new Date();
    await user.save();

    console.log(`✅ [franchiseLogin] Login successful for ${user.role} (${userId})`);

    return res.status(200).json(
        new apiResponse(200, {
            token,
            user:      { _id: user._id, userId: user.userId, name: user.name, role: user.role },
            franchise: {
                _id:           tenant._id,
                franchiseName: tenant.schoolName,
                franchiseCode: tenant.franchiseCode || tenant.schoolCode,
                subdomain:     tenant.subdomain,
                logo:          tenant.logo,
            },
        }, "Franchise login successful ✅")
    );
});
