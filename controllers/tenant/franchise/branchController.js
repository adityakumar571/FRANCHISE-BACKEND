/* eslint-disable */
import { asyncHandler } from "../../../utils/asyncHandler.js";
import { apiResponse } from "../../../utils/apiResponse.js";
import mongoose from "mongoose";
import { escapeRegex } from '../../../utils/wholesalePricing.js';

// ── Inline Branch Schema (no separate model file needed)
const BranchSchema = new mongoose.Schema(
  {
    branchCode: { type: String, required: true, unique: true },
    name: { type: String, required: true, trim: true },
    address: { type: String, trim: true },
    city: { type: String, trim: true },
    state: { type: String, trim: true },
    pincode: { type: String, trim: true },
    phone: { type: String, trim: true },
    email: { type: String, trim: true, lowercase: true },
    manager: { type: String, trim: true },
    openingDate: { type: Date },
    isActive: { type: Boolean, default: true },
    type: {
      type: String,
      enum: ["Main", "Branch", "Franchise"],
      default: "Branch",
    },
    description: { type: String, trim: true },
  },
  { timestamps: true },
);

const getBranchModel = (db) =>
  db.models.FranchiseBranch || db.model("FranchiseBranch", BranchSchema);

// ── GET /api/franchise/branches
export const getBranches = asyncHandler(async (req, res) => {
  const {
    search = "",
    status = "",
    type = "",
    page = 1,
    limit = 20,
  } = req.query;
  const Branch = getBranchModel(req.db);

  const filter = {};
  if (search)
    filter.$or = [
      { name: new RegExp(escapeRegex(search), "i") },
      { branchCode: new RegExp(escapeRegex(search), "i") },
      { city: new RegExp(escapeRegex(search), "i") },
      { manager: new RegExp(escapeRegex(search), "i") },
    ];
  if (status === "Active") filter.isActive = true;
  if (status === "Inactive") filter.isActive = false;
  if (type && type !== "All") filter.type = type;

  const skip = (Number(page) - 1) * Number(limit);
  const [branches, total] = await Promise.all([
    Branch.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(Number(limit))
      .lean(),
    Branch.countDocuments(filter),
  ]);

  const kpi = {
    total: await Branch.countDocuments(),
    active: await Branch.countDocuments({ isActive: true }),
    inactive: await Branch.countDocuments({ isActive: false }),
    main: await Branch.countDocuments({ type: "Main" }),
    franchise: await Branch.countDocuments({ type: "Franchise" }),
  };

  return res.status(200).json(
    new apiResponse(
      200,
      {
        branches: branches.map((b) => ({
          _id: b._id,
          branchCode: b.branchCode,
          name: b.name,
          address: b.address,
          city: b.city,
          state: b.state,
          pincode: b.pincode,
          phone: b.phone,
          email: b.email,
          manager: b.manager,
          type: b.type,
          status: b.isActive ? "Active" : "Inactive",
          openingDate: b.openingDate,
          description: b.description,
        })),
        total,
        totalPages: Math.ceil(total / Number(limit)),
        kpi,
      },
      "Branches fetched",
    ),
  );
});

// ── GET /api/franchise/branches/:id
export const getBranchById = asyncHandler(async (req, res) => {
  const Branch = getBranchModel(req.db);
  const branch = await Branch.findById(req.params.id).lean();
  if (!branch)
    return res.status(404).json(new apiResponse(404, null, "Branch not found"));
  return res.status(200).json(new apiResponse(200, branch, "Branch fetched"));
});

// ── POST /api/franchise/branches
export const createBranch = asyncHandler(async (req, res) => {
  const Branch = getBranchModel(req.db);
  const count = await Branch.countDocuments();
  const branchCode =
    req.body.branchCode || `BR${String(count + 1).padStart(3, "0")}`;
  const exists = await Branch.findOne({ branchCode });
  if (exists)
    return res
      .status(409)
      .json(new apiResponse(409, null, "Branch code already exists"));
  const branch = await Branch.create({ ...req.body, branchCode });
  return res.status(201).json(new apiResponse(201, branch, "Branch created"));
});

// ── PUT /api/franchise/branches/:id
export const updateBranch = asyncHandler(async (req, res) => {
  const Branch = getBranchModel(req.db);
  delete req.body.branchCode; // immutable
  const branch = await Branch.findByIdAndUpdate(req.params.id, req.body, {
    new: true,
    runValidators: true,
  });
  if (!branch)
    return res.status(404).json(new apiResponse(404, null, "Branch not found"));
  return res.status(200).json(new apiResponse(200, branch, "Branch updated"));
});

// ── PATCH /api/franchise/branches/:id/toggle
export const toggleBranchStatus = asyncHandler(async (req, res) => {
  const Branch = getBranchModel(req.db);
  const branch = await Branch.findById(req.params.id);
  if (!branch)
    return res.status(404).json(new apiResponse(404, null, "Branch not found"));
  branch.isActive = !branch.isActive;
  await branch.save();
  return res
    .status(200)
    .json(
      new apiResponse(
        200,
        { isActive: branch.isActive },
        `Branch ${branch.isActive ? "activated" : "deactivated"}`,
      ),
    );
});
