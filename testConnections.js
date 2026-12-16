const mongoose = require('mongoose');

const connections = [
  {
    name: 'Cluster quxrn (adityakumar)',
    uri: 'mongodb+srv://adityakumar33114:UCxu6G2uZG_83SM@cluster0.quxrn.mongodb.net/cloudFranchaize'
  },
  {
    name: 'Cluster y2zlwwm (saas)',
    uri: 'mongodb+srv://saas:I4ypPLLW65PHxJwx@cluster0.y2zlwwm.mongodb.net/cloudFranchaize'
  }
];

async function testConnection(name, uri) {
  try {
    console.log(`\n🔄 Testing: ${name}...`);
    const conn = await mongoose.createConnection(uri, {
      serverSelectionTimeoutMS: 5000
    }).asPromise();
    
    // Try to list collections
    const collections = await conn.db.listCollections().toArray();
    console.log(`✅ ${name} - Connected successfully!`);
    console.log(`   Collections found: ${collections.length}`);
    
    // Check for mainusers (Super Admin)
    const mainUsers = await conn.db.collection('mainusers').countDocuments();
    console.log(`   Main users: ${mainUsers}`);
    
    // Check for tenants
    const tenants = await conn.db.collection('tenants').countDocuments();
    console.log(`   Tenants: ${tenants}`);
    
    await conn.close();
    return true;
  } catch (error) {
    console.log(`❌ ${name} - Failed: ${error.message}`);
    return false;
  }
}

async function main() {
  console.log('Testing MongoDB Connections...\n');
  
  for (const conn of connections) {
    await testConnection(conn.name, conn.uri);
  }
  
  console.log('\n✅ Connection test completed');
  process.exit(0);
}

main();
