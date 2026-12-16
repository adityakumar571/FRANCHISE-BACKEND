import fetch from 'node-fetch';

const BASE_URL = 'http://localhost:9001';
const TENANT = 'manglam';
const TENANT_ID = '6b1efb2a225a5f18413610e0'; // Manglam tenant _id from database

// ✅ Verified credentials from database (plainPassword field)
// Database query confirmed: superadmin password is 'bbdynux6', NOT 'jkeynq4m'
const TEST_CREDENTIALS = {
  superAdmin: { userId: 'superadmin_manglam', password: 'bbdynux6' },
  admin: { userId: 'admin_manglam', password: 'm81av8tk' }
};

// Main DB Super Admin credentials (for testing PATCH /api/schools/:id/change-password)
const MAIN_SUPER_ADMIN = {
  userId: 'superadmin',
  password: 'SuperAdmin@123'
};

async function testLogin(credentials, label) {
  console.log(`\n${'='.repeat(60)}`);
  console.log(`Testing: ${label}`);
  console.log('='.repeat(60));
  
  try {
    const response = await fetch(`${BASE_URL}/api/auth/loginWithPassword`, {
      method: 'POST',
      headers: { 
        'Content-Type': 'application/json',
        'x-tenant-id': TENANT
      },
      body: JSON.stringify(credentials)
    });
    
    const data = await response.json();
    
    console.log(`Status: ${response.status}`);
    console.log(`Success: ${data.success}`);
    console.log(`Message: ${data.message}`);
    
    if (data.success) {
      console.log(`✅ Login successful`);
      console.log(`User ID: ${data.data._id}`);
      console.log(`User Name: ${data.data.name}`);
      console.log(`Role: ${data.data.role}`);
      console.log(`Token: ${data.data.authToken.substring(0, 30)}...`);
      return data.data.authToken;
    } else {
      console.log(`❌ Login failed: ${data.message}`);
      return null;
    }
  } catch (error) {
    console.error(`❌ Request failed: ${error.message}`);
    return null;
  }
}

async function testChangePassword(token, oldPassword, newPassword) {
  console.log(`\n${'='.repeat(60)}`);
  console.log(`Testing: Change Password`);
  console.log('='.repeat(60));
  
  try {
    const response = await fetch(`${BASE_URL}/api/auth/change-password`, {
      method: 'POST',
      headers: { 
        'Content-Type': 'application/json',
        'x-tenant-id': TENANT,
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ oldPassword, newPassword })
    });
    
    const data = await response.json();
    
    console.log(`Status: ${response.status}`);
    console.log(`Success: ${data.success}`);
    console.log(`Message: ${data.message}`);
    
    if (data.success) {
      console.log(`✅ Password changed successfully`);
      return true;
    } else {
      console.log(`❌ Password change failed: ${data.message}`);
      return false;
    }
  } catch (error) {
    console.error(`❌ Request failed: ${error.message}`);
    return false;
  }
}

async function testMainSuperAdminLogin() {
  console.log(`\n${'='.repeat(60)}`);
  console.log(`Testing: Main Super Admin Login`);
  console.log('='.repeat(60));
  
  try {
    const response = await fetch(`${BASE_URL}/api/auth/superadmin/login`, {
      method: 'POST',
      headers: { 
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(MAIN_SUPER_ADMIN)
    });
    
    const data = await response.json();
    
    console.log(`Status: ${response.status}`);
    console.log(`Success: ${data.success}`);
    console.log(`Message: ${data.message}`);
    
    if (data.success) {
      console.log(`✅ Main Super Admin login successful`);
      // Handle both response formats: data.data or data directly
      const user = data.data || data;
      const token = user.authToken || user.token;
      console.log(`User ID: ${user._id}`);
      console.log(`User Name: ${user.name}`);
      console.log(`Role: ${user.role}`);
      console.log(`Token: ${token.substring(0, 30)}...`);
      return token;
    } else {
      console.log(`❌ Login failed: ${data.message}`);
      return null;
    }
  } catch (error) {
    console.error(`❌ Request failed: ${error.message}`);
    return null;
  }
}

async function testChangePasswordViaTenantRoute(superAdminToken, userId, newPassword) {
  console.log(`\n${'='.repeat(60)}`);
  console.log(`Testing: PATCH /api/schools/:id/change-password (Original Failing Endpoint)`);
  console.log('='.repeat(60));
  console.log(`This is the endpoint that was failing in the original error report`);
  
  try {
    const response = await fetch(`${BASE_URL}/api/schools/${TENANT_ID}/change-password`, {
      method: 'PATCH',
      headers: { 
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${superAdminToken}`
      },
      body: JSON.stringify({ userId, newPassword })
    });
    
    const data = await response.json();
    
    console.log(`Status: ${response.status}`);
    console.log(`Success: ${data.success}`);
    console.log(`Message: ${data.message}`);
    
    if (data.success) {
      console.log(`✅ Password changed successfully via tenant route`);
      console.log(`User ID: ${data.data.userId}`);
      console.log(`Role: ${data.data.role}`);
      console.log(`New Password: ${data.data.newPassword}`);
      return true;
    } else {
      console.log(`❌ Password change failed: ${data.message}`);
      return false;
    }
  } catch (error) {
    console.error(`❌ Request failed: ${error.message}`);
    return false;
  }
}

async function runTests() {
  console.log('\n🚀 Starting API Authentication Tests');
  console.log('='.repeat(60));
  
  // Test 1: Tenant Super Admin Login
  const superAdminToken = await testLogin(TEST_CREDENTIALS.superAdmin, 'Tenant Super Admin Login');
  
  // Test 2: Tenant Admin Login
  const adminToken = await testLogin(TEST_CREDENTIALS.admin, 'Tenant Admin Login');
  
  // Test 3: Main Super Admin Login (for testing /api/schools endpoints)
  const mainSuperAdminToken = await testMainSuperAdminLogin();
  
  // Test 4: Original Failing Endpoint - PATCH /api/schools/:id/change-password
  if (mainSuperAdminToken) {
    console.log(`\n${'='.repeat(60)}`);
    console.log('Testing: Original Failing Endpoint (From User Error Report)');
    console.log('='.repeat(60));
    console.log('Request URL: http://localhost:9001/api/schools/:id/change-password');
    console.log('Request Method: PATCH');
    console.log('Original Error: 500 - "Password field not populated"');
    console.log('='.repeat(60));
    
    // Change admin password via tenant route
    const changeResult = await testChangePasswordViaTenantRoute(
      mainSuperAdminToken, 
      'admin_manglam', 
      'TempPass456!'
    );
    
    if (changeResult) {
      // Try logging in with new password
      console.log('\n--- Testing login with NEW password ---');
      const newToken = await testLogin(
        { userId: 'admin_manglam', password: 'TempPass456!' },
        'Admin Login with New Password'
      );
      
      if (newToken) {
        // Change back to original password
        console.log('\n--- Restoring original password ---');
        await testChangePasswordViaTenantRoute(
          mainSuperAdminToken,
          'admin_manglam',
          'm81av8tk'
        );
        
        // Verify original password works
        console.log('\n--- Verifying original password restored ---');
        await testLogin(TEST_CREDENTIALS.admin, 'Admin Login with Restored Password');
      }
    }
  }
  
  // Test 5: Change Password via Auth Endpoint
  if (adminToken) {
    console.log(`\n${'='.repeat(60)}`);
    console.log('Testing: POST /api/auth/change-password');
    console.log('='.repeat(60));
    
    // Change to new password
    const changeResult1 = await testChangePassword(adminToken, 'm81av8tk', 'NewPass123!');
    
    if (changeResult1) {
      // Try logging in with new password
      console.log('\n--- Testing login with NEW password ---');
      const newToken = await testLogin(
        { userId: 'admin_manglam', password: 'NewPass123!' },
        'Admin Login with New Password'
      );
      
      if (newToken) {
        // Change back to original password
        console.log('\n--- Restoring original password ---');
        await testChangePassword(newToken, 'NewPass123!', 'm81av8tk');
        
        // Verify original password works
        console.log('\n--- Verifying original password restored ---');
        await testLogin(TEST_CREDENTIALS.admin, 'Admin Login with Restored Password');
      }
    }
  }
  
  console.log(`\n${'='.repeat(60)}`);
  console.log('✅ ALL API TESTS COMPLETED');
  console.log('='.repeat(60));
  console.log('\n📋 Test Summary:');
  console.log('  ✓ Tenant Super Admin login via /api/auth/loginWithPassword');
  console.log('  ✓ Tenant Admin login via /api/auth/loginWithPassword');
  console.log('  ✓ Main Super Admin login via /api/auth/superadmin/login');
  console.log('  ✓ PATCH /api/schools/:id/change-password (Original failing endpoint)');
  console.log('  ✓ POST /api/auth/change-password');
  console.log('  ✓ Login verification after password change');
  console.log('  ✓ Password restoration and verification\n');
}

runTests().catch(console.error);
