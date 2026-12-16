# 🔍 Debug Login Issue

## Add This Debug Code

Open `controllers/tenant/auth/authController.js` and temporarily add logs:

```javascript
export const tenantLogin = asyncHandler(async (req, res) => {
  const { userId, password } = req.body;
  
  console.log('═══════════════════════════════════');
  console.log('🔐 LOGIN ATTEMPT');
  console.log('UserId:', userId);
  console.log('Password received:', password ? 'YES' : 'NO');
  console.log('Password length:', password?.length);
  console.log('═══════════════════════════════════');
  
  if (!userId || !password) {
    return res.status(400).json(new apiResponse(400, null, "userId and password required"));
  }
  
  const User = getUserModel(req.db);
  console.log('✅ User model obtained');
  
  const user = await User.findOne({ userId }).select('+password');
  console.log('User found?', !!user);
  
  if (!user) {
    console.log('❌ USER NOT FOUND');
    return res.status(404).json(new apiResponse(404, null, "User not found"));
  }
  
  console.log('User details:');
  console.log('  - _id:', user._id);
  console.log('  - userId:', user.userId);
  console.log('  - role:', user.role);
  console.log('  - password exists?', !!user.password);
  console.log('  - password type:', typeof user.password);
  console.log('  - password starts with $2b$?', user.password?.startsWith('$2b$'));
  
  try {
    console.log('🔐 Attempting password comparison...');
    const isMatch = await user.comparePassword(password);
    console.log('✅ Password match result:', isMatch);
    
    if (!isMatch) {
      console.log('❌ PASSWORD MISMATCH');
      return res.status(401).json(new apiResponse(401, null, "Invalid credentials"));
    }
    
    console.log('✅ LOGIN SUCCESSFUL');
    const token = user.generateAuthToken();
    user.lastLogin = new Date();
    await user.save();
    
    const userResponse = user.toObject();
    delete userResponse.password;
    
    return res.status(200).json(new apiResponse(200, { 
      user: userResponse, 
      token, 
      tenant: req.tenant.subdomain 
    }, "Login successful 🚀"));
    
  } catch (error) {
    console.log('❌ ERROR IN PASSWORD COMPARISON:');
    console.log('Error message:', error.message);
    console.log('Error stack:', error.stack);
    throw error;
  }
});
```

## Run Backend with Logs

```bash
cd D:\FranchiseAllproject\FRANCHISE-BACKEND
npm start
```

## Try Login and Check Console

Backend console should show detailed logs. Send me the output.

## Common Issues & Solutions

### Issue 1: "password exists? false"
**Problem:** `.select('+password')` not working
**Solution:** Check if file was saved and server restarted

### Issue 2: "password type: undefined"
**Problem:** Password field truly not selected
**Solution:** Try alternative query:
```javascript
const user = await User.findOne({ userId }).select('userId role password plainPassword');
```

### Issue 3: "password starts with $2b$? false"
**Problem:** Password not hashed properly
**Solution:** Check database directly:
```bash
# Connect to MongoDB
use tenant_manglam
db.users.findOne({userId: "admin_manglam"})
```

### Issue 4: Error before comparison
**Problem:** Some other error in flow
**Solution:** Check the exact error message in logs

## Alternative Login Test (Direct MongoDB Check)

```javascript
// Add this test endpoint temporarily
export const testLogin = asyncHandler(async (req, res) => {
  const { userId, password } = req.body;
  const User = getUserModel(req.db);
  
  // Try different selection methods
  const user1 = await User.findOne({ userId });
  const user2 = await User.findOne({ userId }).select('+password');
  const user3 = await User.findOne({ userId }).select('userId password plainPassword role');
  
  res.json({
    method1_has_password: !!user1?.password,
    method2_has_password: !!user2?.password,
    method3_has_password: !!user3?.password,
    plainPassword: user3?.plainPassword,
    passwordPreview: user3?.password?.substring(0, 10) + '...'
  });
});
```

Add route:
```javascript
router.post('/test-login', testLogin);
```

Call:
```bash
POST http://localhost:9001/api/tenant/manglam/auth/test-login
{
  "userId": "admin_manglam",
  "password": "m81av8tk"
}
```

This will tell us which select method works.
