import { asyncHandler } from "../../../utils/asyncHandler.js";
import { apiResponse } from "../../../utils/apiResponse.js";
import { getUserModel } from "../../../models/tenant/user.model.js";

export const tenantLogin = asyncHandler(async (req, res) => {
  const { userId, password } = req.body;
  if (!userId || !password) {
    return res.status(400).json(new apiResponse(400, null, "userId and password required"));
  }
  const User = getUserModel(req.db);
  
  // ✅ Explicitly select password field for authentication
  const user = await User.findOne({ userId }).select('+password');
  if (!user) return res.status(404).json(new apiResponse(404, null, "User not found"));
  
  // 🔐 Use bcrypt password comparison
  const isMatch = await user.comparePassword(password);
  if (!isMatch) return res.status(401).json(new apiResponse(401, null, "Invalid credentials"));
  
  const token = user.generateAuthToken();
  user.lastLogin = new Date();
  await user.save();
  
  // Don't send password back in response
  const userResponse = user.toObject();
  delete userResponse.password;
  
  return res.status(200).json(new apiResponse(200, { user: userResponse, token, tenant: req.tenant.subdomain }, "Login successful 🚀"));
});

export const loginWithPassword = asyncHandler(async (req, res) => {
  const { userId, phoneNumber, password } = req.body;

  // Accept either userId or phoneNumber
  if ((!userId && !phoneNumber) || !password) {
    return res
      .status(400)
      .json(new apiResponse(400, null, "UserId/Phone and password are required"));
  }

  const User = getUserModel(req.db);

  try {
    // ✅ Support login by userId OR phone number
    const query = phoneNumber ? { phone: phoneNumber } : { userId };
    
    // ✅ Explicitly fetch password field (override select: false)
    const existingUser = await User.findOne(query).select('+password +userId +role +activeStatus +name +email +phone +gender +isNew +createdAt +updatedAt');
    
    console.log('🔍 Login Debug:', {
      identifier: userId || phoneNumber,
      loginMethod: phoneNumber ? 'phone' : 'userId',
      userFound: !!existingUser,
      hasPassword: !!existingUser?.password,
      passwordLength: existingUser?.password?.length || 0
    });

    if (!existingUser) {
      return res.status(400).json(new apiResponse(400, null, "User not found"));
    }

    if (existingUser.activeStatus === false) {
      return res
        .status(403)
        .json(new apiResponse(403, null, "User is blocked and cannot login"));
    }

    if (!existingUser.password) {
      return res
        .status(400)
        .json(new apiResponse(400, null, "Password is not set for this user"));
    }

    // 🔐 Use bcrypt password comparison
    const isMatch = await existingUser.comparePassword(password);
    if (!isMatch) {
      return res
        .status(400)
        .json(new apiResponse(400, null, "Invalid password"));
    }

    const token = existingUser.generateAuthToken();

    const userData = {
      _id: existingUser._id,
      userId: existingUser.userId,
      phone: existingUser.phone,
      role: existingUser.role,
      name: existingUser.name,
      email: existingUser.email,
      gender: existingUser.gender,
      isNew: existingUser.isNew,
      createdAt: existingUser.createdAt,
      updatedAt: existingUser.updatedAt,
      authToken: token,
    };

    return res
      .status(200)
      .json(new apiResponse(200, userData, "Login successful"));
  } catch (error) {
    return res
      .status(500)
      .json(new apiResponse(500, null, `Error: ${error.message}`));
  }
});

export const updateFcmToken = asyncHandler(async (req, res) => {
  const userId = req.user?._id;
  const { fcmToken } = req.body;
  if (!fcmToken) return res.status(400).json(new apiResponse(400, null, "fcmToken required"));
  const User = getUserModel(req.db);
  const user = await User.findByIdAndUpdate(userId, { fcmToken }, { new: true }).select("-password");
  if (!user) return res.status(404).json(new apiResponse(404, null, "User not found"));
  return res.status(200).json(new apiResponse(200, { fcmToken: user.fcmToken }, "FCM token updated"));
});

export const getTenentProfile = asyncHandler(async (req, res) => {
  const userId = req.user?._id;
  const User = getUserModel(req.db);
  const user = await User.findById(userId).select("-password -otp -otpExpiration");
  if (!user) return res.status(404).json(new apiResponse(404, null, "User not found"));
  return res.status(200).json(new apiResponse(200, { user }, "Profile fetched"));
});

export const changePassword = asyncHandler(async (req, res) => {
  const userId = req.user?._id;
  const { oldPassword, newPassword } = req.body;
  
  console.log('🔐 Change Password Request:', { userId, hasOldPassword: !!oldPassword, hasNewPassword: !!newPassword });
  
  if (!oldPassword || !newPassword) return res.status(400).json(new apiResponse(400, null, "Both passwords required"));
  if (newPassword.length < 6) return res.status(400).json(new apiResponse(400, null, "Min 6 characters"));
  
  const User = getUserModel(req.db);
  
  // ✅ Explicitly select password field for authentication
  const user = await User.findById(userId).select('+password');
  
  console.log('🔍 Change Password Debug:', {
    userFound: !!user,
    hasPassword: !!user?.password,
    passwordLength: user?.password?.length || 0
  });
  
  if (!user) return res.status(404).json(new apiResponse(404, null, "User not found"));
  
  if (!user.password) {
    return res.status(400).json(new apiResponse(400, null, "Password is not set for this user"));
  }
  
  // 🔐 Use bcrypt password comparison
  const isMatch = await user.comparePassword(oldPassword);
  if (!isMatch) return res.status(400).json(new apiResponse(400, null, "Old password incorrect"));
  
  user.password = newPassword; // Will be hashed by pre-save hook
  user.plainPassword = newPassword; // Update plain password too
  await user.save();
  
  return res.status(200).json(new apiResponse(200, null, "Password changed successfully"));
});
