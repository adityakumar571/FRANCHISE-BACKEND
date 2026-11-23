import nodemailer from 'nodemailer';

/**
 * Send confirmation email to the lead who filled the form.
 * Also includes their login credentials if a franchise account was auto-created.
 */
export const sendLeadConfirmation = async ({
  contactName,
  email,
  mobileNo,
  plan = 'Demo',
  loginUrl  = null,
  loginId   = null,
  password  = null,
}) => {
  try {
    if (!email) return; // Email is optional on the form

    const port        = parseInt(process.env.EMAIL_PORT) || 587;
    const transporter = nodemailer.createTransport({
      host:       process.env.EMAIL_HOST || 'smtp.gmail.com',
      port,
      secure:     port === 465,
      requireTLS: port === 587,
      auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASS,
      },
      tls: { rejectUnauthorized: false },
    });

    const hasCredentials = loginUrl && loginId && password;

    const html = `
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1.0"/>
<title>Demo Request Received</title>
<style>
  *{margin:0;padding:0;box-sizing:border-box}
  body{background:#f5f5f5;font-family:Arial,Helvetica,sans-serif;color:#1a1a1a;padding:40px 16px}
  .wrapper{max-width:560px;margin:auto;background:#fff;border:1px solid #e0e0e0;border-radius:4px}
  .header{background:#0E5F57;padding:28px 36px}
  .logo{font-size:20px;color:#fff;font-weight:700;letter-spacing:.5px}
  .header-sub{font-size:13px;color:rgba(255,255,255,.7);margin-top:4px}
  .content{padding:36px}
  .title{font-size:20px;font-weight:700;color:#1a1a1a;margin-bottom:8px}
  .subtitle{font-size:14px;color:#555;margin-bottom:28px;line-height:1.6}
  .info-block{background:#f9fafa;border:1px solid #e0e0e0;border-radius:4px;overflow:hidden;margin:20px 0}
  .info-row{display:flex;padding:10px 16px;border-bottom:1px solid #f0f0f0}
  .info-row:last-child{border-bottom:none}
  .lbl{width:130px;font-size:13px;color:#888;flex-shrink:0}
  .val{font-size:13px;color:#1a1a1a;font-weight:500}
  .cred-block{background:#eff6ff;border:1px solid #bfdbfe;border-radius:4px;padding:20px 24px;margin:20px 0}
  .cred-title{font-size:14px;font-weight:700;color:#1e40af;margin-bottom:12px}
  .cred-row{display:flex;margin-bottom:8px}
  .cred-lbl{width:110px;font-size:13px;color:#3b82f6;flex-shrink:0}
  .cred-val{font-size:13px;font-weight:700;color:#1e3a8a;font-family:'Courier New',monospace;background:#dbeafe;padding:2px 8px;border-radius:3px}
  .btn{display:inline-block;padding:12px 24px;border-radius:4px;font-size:14px;font-weight:600;text-decoration:none;background:#0E5F57;color:#fff;margin-top:20px}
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
    <div class="title">Hi ${contactName}, your request is confirmed! 🎉</div>
    <div class="subtitle">
      Thank you for your interest in RackRx — ${plan} plan. Our team will contact
      you on <strong>${mobileNo}</strong> within a few hours to walk you through
      the platform.
    </div>

    <div class="info-block">
      <div class="info-row">
        <span class="lbl">Name</span>
        <span class="val">${contactName}</span>
      </div>
      <div class="info-row">
        <span class="lbl">Mobile</span>
        <span class="val">${mobileNo}</span>
      </div>
      <div class="info-row">
        <span class="lbl">Plan</span>
        <span class="val">${plan}</span>
      </div>
    </div>

    ${hasCredentials ? `
    <div class="cred-block">
      <div class="cred-title">🔐 Your Login Credentials</div>
      <div class="cred-row">
        <span class="cred-lbl">Login URL</span>
        <span class="cred-val">${loginUrl}</span>
      </div>
      <div class="cred-row">
        <span class="cred-lbl">User ID</span>
        <span class="cred-val">${loginId}</span>
      </div>
      <div class="cred-row">
        <span class="cred-lbl">Password</span>
        <span class="cred-val">${password}</span>
      </div>
      <a href="${loginUrl}" class="btn">Open RackRx →</a>
    </div>
    <div class="note">
      Please change your password after your first login. Keep these credentials safe.
    </div>
    ` : `
    <div class="note">
      <strong>What happens next?</strong><br/>
      Our sales team will call you to understand your requirements, give you a live
      demo, and help you get started with RackRx.
    </div>
    `}
  </div>

  <div class="footer">
    <p>
      © 2026 RackRx. Pharmacy franchise management software.<br/>
      You received this because you requested a demo at <a href="https://rackrx.com">rackrx.com</a>.
    </p>
  </div>

</div>
</body>
</html>`;

    await transporter.sendMail({
      from:    `"RackRx" <${process.env.EMAIL_USER}>`,
      to:      email,
      subject: `Your RackRx demo request is confirmed — ${plan} plan`,
      html,
    });

    console.log(`Lead confirmation sent to: ${email}`);
  } catch (err) {
    console.error('Lead confirmation email failed (non-fatal):', err.message);
  }
};
