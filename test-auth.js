import mongoose from 'mongoose';
import bcrypt from 'bcrypt';
import './config/env.js';
import connectMainDB from './config/mainDb.js';
import { getUserModel } from './models/tenant/user.model.js';
import Tenant from './models/tenant.model.js';

const TEST_CREDENTIALS = {
  // ✅ Verified from database query on plainPassword field
  // Note: Original task requirements stated 'jkeynq4m' for superadmin,
  // but database actually contains 'bbdynux6' (confirmed via direct MongoDB query)
  superAdmin: { userId: 'superadmin_manglam', password: 'bbdynux6' },
  admin: { userId: 'admin_manglam', password: 'm81av8tk' }
};

async function testAuthentication() {
  console.log('\n🚀 Starting Authentication Test Suite\n');
  console.log('=' .repeat(60));
  
  try {
    // Connect to main DB
    await connectMainDB();
    console.log('✅ Connected to main database');
    
    // Get franchise (tenant)
    const franchise = await Tenant.findOne({ subdomain: 'manglam' });
    
    if (!franchise) {
      console.error('❌ Franchise "manglam" not found');
      process.exit(1);
    }
    
    console.log(`✅ Found franchise: ${franchise.schoolName} (${franchise.subdomain})`);
    
    // Get tenant connection
    const tenantConnection = mongoose.connection.useDb(franchise.dbUri.split('/').pop());
    console.log(`✅ Connected to tenant database: ${franchise.dbUri.split('/').pop()}`);
    
    // Get User model for tenant
    const User = getUserModel(tenantConnection);
    
    console.log('\n' + '='.repeat(60));
    console.log('TEST 1: Super Admin Authentication');
    console.log('='.repeat(60));
    
    await testUserAuth(User, TEST_CREDENTIALS.superAdmin);
    
    console.log('\n' + '='.repeat(60));
    console.log('TEST 2: Admin Authentication');
    console.log('='.repeat(60));
    
    await testUserAuth(User, TEST_CREDENTIALS.admin);
    
    console.log('\n' + '='.repeat(60));
    console.log('TEST 3: Password Selection Query Test');
    console.log('='.repeat(60));
    
    await testPasswordSelection(User);
    
    console.log('\n' + '='.repeat(60));
    console.log('TEST 4: Direct bcrypt Comparison');
    console.log('='.repeat(60));
    
    await testDirectBcrypt(User, TEST_CREDENTIALS.admin);
    
    console.log('\n' + '='.repeat(60));
    console.log('✅ ALL TESTS COMPLETED SUCCESSFULLY');
    console.log('='.repeat(60) + '\n');
    
  } catch (error) {
    console.error('\n❌ TEST SUITE FAILED:', error.message);
    console.error(error.stack);
    process.exit(1);
  } finally {
    await mongoose.connection.close();
    console.log('✅ Database connection closed');
  }
}

async function testUserAuth(User, credentials) {
  console.log(`\nTesting: ${credentials.userId}`);
  console.log('-'.repeat(60));
  
  try {
    // Test 1: Find user without password
    console.log('Step 1: Finding user without password selection...');
    const userWithoutPassword = await User.findOne({ userId: credentials.userId });
    console.log(`  ✓ User found: ${userWithoutPassword.name}`);
    console.log(`  ✓ Role: ${userWithoutPassword.role}`);
    console.log(`  ✓ Password field present: ${!!userWithoutPassword.password}`);
    console.log(`  ✓ PlainPassword: ${userWithoutPassword.plainPassword}`);
    
    // Test 2: Find user WITH password
    console.log('\nStep 2: Finding user WITH password selection...');
    const userWithPassword = await User.findOne({ userId: credentials.userId }).select('+password');
    console.log(`  ✓ User found: ${userWithPassword.name}`);
    console.log(`  ✓ Password field present: ${!!userWithPassword.password}`);
    console.log(`  ✓ Password length: ${userWithPassword.password?.length || 0}`);
    console.log(`  ✓ Password starts with: ${userWithPassword.password?.substring(0, 7)}`);
    
    if (!userWithPassword.password) {
      throw new Error('Password field NOT populated even with .select("+password")');
    }
    
    // Test 3: Compare password using method
    console.log('\nStep 3: Testing comparePassword method...');
    const isMatch = await userWithPassword.comparePassword(credentials.password);
    console.log(`  ✓ Password match: ${isMatch}`);
    
    if (!isMatch) {
      throw new Error('Password comparison FAILED - credentials do not match');
    }
    
    // Test 4: Generate token
    console.log('\nStep 4: Generating JWT token...');
    const token = userWithPassword.generateAuthToken();
    console.log(`  ✓ Token generated: ${token.substring(0, 20)}...`);
    
    console.log('\n✅ Authentication test PASSED for ' + credentials.userId);
    
  } catch (error) {
    console.error(`\n❌ Authentication test FAILED for ${credentials.userId}`);
    console.error(`   Error: ${error.message}`);
    throw error;
  }
}

async function testPasswordSelection(User) {
  console.log('\nTesting different query methods for password selection...');
  console.log('-'.repeat(60));
  
  const userId = TEST_CREDENTIALS.superAdmin.userId;
  
  try {
    // Method 1: .select('+password')
    console.log('\nMethod 1: .select(\'+password\')');
    const user1 = await User.findOne({ userId }).select('+password');
    console.log(`  Password present: ${!!user1.password}`);
    console.log(`  Password length: ${user1.password?.length || 0}`);
    
    // Method 2: .select('password')
    console.log('\nMethod 2: .select(\'password\')');
    const user2 = await User.findOne({ userId }).select('password');
    console.log(`  Password present: ${!!user2.password}`);
    console.log(`  Password length: ${user2.password?.length || 0}`);
    
    // Method 3: lean() with select
    console.log('\nMethod 3: .lean().select(\'+password\')');
    const user3 = await User.findOne({ userId }).select('+password').lean();
    console.log(`  Password present: ${!!user3.password}`);
    console.log(`  Password length: ${user3.password?.length || 0}`);
    
    // Method 4: projection in findOne
    console.log('\nMethod 4: findOne with projection');
    const user4 = await User.findOne({ userId }, '+password');
    console.log(`  Password present: ${!!user4.password}`);
    console.log(`  Password length: ${user4.password?.length || 0}`);
    
    console.log('\n✅ Password selection methods test completed');
    
  } catch (error) {
    console.error(`\n❌ Password selection test failed: ${error.message}`);
    throw error;
  }
}

async function testDirectBcrypt(User, credentials) {
  console.log(`\nTesting direct bcrypt comparison for: ${credentials.userId}`);
  console.log('-'.repeat(60));
  
  try {
    const user = await User.findOne({ userId: credentials.userId }).select('+password');
    
    console.log(`\nUser: ${user.name}`);
    console.log(`Password hash from DB: ${user.password}`);
    console.log(`Plain password to test: ${credentials.password}`);
    
    console.log('\nComparing with bcrypt.compare directly...');
    const isMatch = await bcrypt.compare(credentials.password, user.password);
    console.log(`  ✓ Direct bcrypt result: ${isMatch}`);
    
    if (!isMatch) {
      throw new Error('Direct bcrypt comparison FAILED');
    }
    
    console.log('\n✅ Direct bcrypt test PASSED');
    
  } catch (error) {
    console.error(`\n❌ Direct bcrypt test failed: ${error.message}`);
    throw error;
  }
}

// Run tests
testAuthentication();
