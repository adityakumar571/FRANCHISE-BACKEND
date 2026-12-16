import mongoose from "mongoose";

/**
 * FreeTrialPackage
 *
 * Admins manage dynamic free trial packages here.
 * Whenever a school is created, the system uses the active package marked
 * "isDefault: true" (instead of a hardcoded 30-day trial).
 *
 * Rules:
 *  - Only ONE package can be isDefault: true — enforced by the pre-save hook.
 *  - Packages with isActive: false are never assigned.
 *  - If an admin sets "eligibleOnce: true", a user can get that package only once.
 */
const FreeTrialPackageSchema = new mongoose.Schema(
    {
        name: {
            type:     String,
            required: true,
            trim:     true,
            unique:   true,
        },

        description: {
            type: String,
            trim: true,
        },

        // Trial duration in days
        durationDays: {
            type:     Number,
            required: true,
            min:      1,
        },

        // Feature list (display only)
        features: [String],

        // Only one package should be default at a time
        isDefault: {
            type:    Boolean,
            default: false,
        },

        // If true: a user/school who already received this package won't get it again
        eligibleOnce: {
            type:    Boolean,
            default: true,
        },

        isActive: {
            type:    Boolean,
            default: true,
        },

        // Audit
        createdBy: {
            type: String,
            default: "admin",
        },

        updatedBy: {
            type: String,
            default: "admin",
        },
    },
    { timestamps: true }
);

/* ── Ensure only one default package at a time ────────────────── */
FreeTrialPackageSchema.pre("save", async function (next) {
    if (this.isModified("isDefault") && this.isDefault) {
        // Clear isDefault on all OTHER packages
        await this.constructor.updateMany(
            { _id: { $ne: this._id }, isDefault: true },
            { $set: { isDefault: false } }
        );
    }
    next();
});

export default mongoose.model("FreeTrialPackage", FreeTrialPackageSchema);
