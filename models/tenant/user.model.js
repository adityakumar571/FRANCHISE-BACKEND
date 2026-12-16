import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import bcrypt from "bcrypt";

const UserSchema = new mongoose.Schema(
    {
        phone: { type: String },

        userId: {
            type: String,
            required: true,
            unique: true,
            index: true,
        },

        otp: String,
        otpExpiration: Date,

        isNew: {
            type: Boolean,
            default: true,
            required: true,
        },

        name: String,

        gender: {
            type: String,
            enum: ["Male", "Female", "Other"],
        },

        // ── Role is now a free-form string — managed via Role master ──
        role: {
            type: String,
            default: "Staff",
            required: true,
        },

        dob: Date,
        age: Number,

        email: {
            type: String,
            trim: true,
            lowercase: true,
            match: [/^\S+@\S+\.\S+$/, "Invalid email format"],
        },

        profilePic: String,
        address:    { type: String, trim: true },
        password:   { type: String, select: false }, // ✅ Don't select by default
        plainPassword: { type: String }, // ✅ Store plain password for admin display
        fcmToken:   { type: String },

        isActive: {
            type: Boolean,
            default: true,
        },

        lastLogin: Date,
    },
    { timestamps: true }
);

// 🔐 HASH PASSWORD BEFORE SAVING
UserSchema.pre("save", async function (next) {
    // Only hash if password is modified or new
    if (!this.isModified("password")) return next();
    
    try {
        const salt = await bcrypt.genSalt(10);
        this.password = await bcrypt.hash(this.password, salt);
        next();
    } catch (error) {
        next(error);
    }
});

// 🔐 COMPARE PASSWORD METHOD
UserSchema.methods.comparePassword = async function (candidatePassword) {
    // Safety check
    if (!this.password) {
        throw new Error('Password field not populated. Use .select("+password") in query.');
    }
    if (!candidatePassword) {
        throw new Error('Candidate password is required for comparison.');
    }
    return await bcrypt.compare(candidatePassword, this.password);
};

UserSchema.methods.generateAuthToken = function () {
    return jwt.sign(
        { userId: this._id, role: this.role },
        process.env.JWT_SECRET,
        { expiresIn: process.env.JWT_EXPIRE || "30d" }
    );
};

export const getUserModel = (connection) => {
    try {
        return connection.model("User");
    } catch {
        return connection.model("User", UserSchema);
    }
};
