import mongoose from 'mongoose';

/*
 * Registration / Lead model
 * Created when a visitor submits the demo request form on the landing page.
 * Displayed in FRANCHISE-TENANT-ADMIN → Leads & Registrations section.
 *
 * Status flow:
 *   PENDING_VERIFICATION  → form submitted, OTP not yet verified (future)
 *   LEAD                  → demo request received (default for website leads)
 *   VERIFIED              → email/phone verified
 *   PAYMENT_PENDING       → awaiting payment
 *   COMPLETED             → franchise onboarded
 *   REJECTED              → rejected by sales team
 */

const RegistrationSchema = new mongoose.Schema(
  {
    contactName:     { type: String, required: true, trim: true },
    mobileNo:        { type: String, required: true, trim: true },
    whatsappNo:      { type: String, trim: true },
    schoolEmail:     { type: String, trim: true, lowercase: true },
    city:            { type: String, trim: true },
    state:           { type: String, trim: true },
    subdomain:       { type: String, trim: true, lowercase: true },

    // Filled when status reaches COMPLETED
    schoolName:      { type: String, trim: true },
    schoolAddress:   { type: String, trim: true },
    pincode:         { type: String, trim: true },
    affiliationLine: { type: String, trim: true },
    affiliationNo:   { type: String, trim: true },
    schoolMedium:    { type: String, trim: true },

    plan:            { type: String, default: 'Demo' },
    source:          { type: String, default: 'website' },

    status: {
      type: String,
      enum: ['PENDING_VERIFICATION', 'LEAD', 'VERIFIED', 'PAYMENT_PENDING', 'COMPLETED', 'REJECTED'],
      default: 'LEAD',
    },

    isEmailVerified:  { type: Boolean, default: false },
    rejectionReason:  { type: String, trim: true },

    notes:            { type: String, trim: true },
  },
  { timestamps: true }
);

// Index for fast search
RegistrationSchema.index({ contactName: 'text', mobileNo: 'text', schoolEmail: 'text', subdomain: 'text' });

const Registration = mongoose.model('Registration', RegistrationSchema);
export default Registration;
