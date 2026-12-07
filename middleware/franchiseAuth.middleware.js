import jwt from "jsonwebtoken";
import { getUserModel } from "../models/tenant/user.model.js";
import MainUser from "../models/user.modal.js";

/**
 * Protects every /api/franchise/* route.
 * - Accepts the franchise (LMS), tenant-admin (multitenant) or super-admin (accessToken) JWT,
 *   from cookie or `Authorization: Bearer`.
 * - Tenant users must exist in the tenant DB and be active.
 * - Main-DB Admin / SuperAdmin tokens (tenant-admin app) are verified against the main User collection.
 */
const PUBLIC_PATHS = [/^\/login\/?$/, /^\/suppliers(\/|$)/]; // supplier routes have their own auth

export const franchiseAuth = async (req, res, next) => {
  if (req.method === "OPTIONS") return next();
  if (PUBLIC_PATHS.some((rx) => rx.test(req.path))) return next();

  const token =
    req.header("Authorization")?.replace(/^Bearer\s+/i, "") ||
    req.cookies?.LMS ||
    req.cookies?.multitenant ||
    req.cookies?.accessToken;

  if (!token) return res.status(401).json({ success: false, message: "Unauthorized: please login" });

  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET);
  } catch {
    return res.status(401).json({ success: false, message: "Session expired — please login again" });
  }

  if (!req.db) return res.status(400).json({ success: false, message: "No tenant context" });

  try {
    const User = getUserModel(req.db);
    const user = await User.findById(decoded.userId).select("-password -otp -otpExpiration");
    if (!user) {
      // Not a tenant user → maybe a main-DB Admin/SuperAdmin from the tenant-admin app
      const admin = await MainUser.findById(decoded.userId).select("_id role name email").lean();
      if (admin && ["Admin", "SuperAdmin"].includes(admin.role)) { req.user = admin; return next(); }
      return res.status(401).json({ success: false, message: "Invalid session: user not found" });
    }
    if (user.isActive === false) return res.status(403).json({ success: false, message: "Your account is disabled" });
    req.user = user;
    return next();
  } catch (err) {
    return res.status(401).json({ success: false, message: "Invalid session" });
  }
};
