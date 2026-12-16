import fetch from 'node-fetch';

const BASE_URL = 'http://localhost:9001';
const TENANT = 'manglam';

const TEST_CREDENTIALS = {
  superAdmin: { userId: 'superadmin_manglam', password: 'bbdynux6' },
  admin: { userId: 'admin_manglam', password: 'm81av8tk' }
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

async function runTests() {
  console.log('\n🚀 Starting API Authentication Tests');
  console.log('='.repeat(60));
  
  // Test 1: Super Admin Login
  const superAdminToken = await testLogin(TEST_CREDENTIALS.superAdmin, 'Super Admin Login');
  
  // Test 2: Admin Login
  const adminToken = await testLogin(TEST_CREDENTIALS.admin, 'Admin Login');
  
  // Test 3: Change Password (and change it back)
  if (adminToken) {
    console.log(`\n${'='.repeat(60)}`);
    console.log('Testing: Change Password Flow');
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
  console.log('='.repeat(60) + '\n');
}

runTests().catch(console.error);
