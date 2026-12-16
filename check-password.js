// Quick script to check password in database
import mongoose from 'mongoose';
import dotenv from 'dotenv';
import { getUserModel } from './models/tenant/user.model.js';

dotenv.config();

async function checkPassword() {
  try {
    // Connect to tenant database
    const tenantDbUri = process.env.BASE_DB_URI.replace(/\/[^/]*$/, `/tenant_manglam`);
    console.log('Connecting to:', tenantDbUri);
    
    const connection = await mongoose.createConnection(tenantDbUri).asPromise();
    console.log('✅ Connected to tenant database');
    
    const User = getUserModel(connection);
    
    // Find admin user with password field
    const user = await User.findOne({ userId: 'admin_manglam' }).select('+password');
    
    if (!user) {
      console.log('❌ User not found');
      process.exit(1);
    }
    
    console.log('\n═══════════════════════════════════');
    console.log('User Details:');
    console.log('═══════════════════════════════════');
    console.log('UserId:', user.userId);
    console.log('Role:', user.role);
    console.log('Name:', user.name);
    console.log('\nPassword Status:');
    console.log('  - Hashed password exists?', !!user.password);
    console.log('  - Hashed password type:', typeof user.password);
    console.log('  - Hashed password length:', user.password?.length);
    console.log('  - Starts with $2b$?', user.password?.startsWith('$2b$'));
    console.log('  - First 20 chars:', user.password?.substring(0, 20));
    console.log('\nPlain Password:');
    console.log('  - Plain password exists?', !!user.plainPassword);
    console.log('  - Plain password value:', user.plainPassword);
    console.log('═══════════════════════════════════');
    
    // Try to compare password
    const bcrypt = await import('bcryptjs');
    const testPassword = 'm81av8tk'; // The password from migration
    
    if (user.password) {
      console.log('\n🔐 Testing password comparison...');
      console.log('Input password:', testPassword);
      
      try {
        const isMatch = await bcrypt.compare(testPassword, user.password);
        console.log('✅ Comparison result:', isMatch);
        
        if (!isMatch) {
          console.log('\n⚠️ PASSWORD MISMATCH!');
          console.log('The password in DB does not match the test password.');
          console.log('Try using plainPassword:', user.plainPassword);
        }
      } catch (err) {
        console.log('❌ Comparison error:', err.message);
      }
    } else {
      console.log('\n❌ No hashed password in database!');
    }
    
    await connection.close();
    process.exit(0);
    
  } catch (error) {
    console.error('❌ Error:', error.message);
    console.error(error.stack);
    process.exit(1);
  }
}

checkPassword();
