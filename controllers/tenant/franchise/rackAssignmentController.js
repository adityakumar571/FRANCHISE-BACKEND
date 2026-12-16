/* eslint-disable */
import { asyncHandler } from '../../../utils/asyncHandler.js';
import { apiResponse } from '../../../utils/apiResponse.js';
import { getRackConfigModel } from '../../../models/tenant/franchise/RackConfig.model.js';
import { getRackAssignmentModel } from '../../../models/tenant/franchise/RackAssignment.model.js';
import { getRackModel } from '../../../models/tenant/franchise/Rack.model.js';
import { getMedicineModel } from '../../../models/tenant/franchise/Medicine.model.js';
import {
  getNextAvailablePosition,
  validatePosition,
  parsePosition,
  generatePositionString,
  getMedicinesInCounter,
  getMedicinesInRack,
  getOccupancyStats,
  updateAssignment as updateAssignmentUtil,
} from '../../../utils/rackAutoAssignment.js';

// ────────────────────────────────────────────────────────────────────────────
// GET /api/franchise/rack-config
// Get current rack configuration for franchise
// ────────────────────────────────────────────────────────────────────────────
export const getRackConfig = asyncHandler(async (req, res) => {
  const RackConfig = getRackConfigModel(req.db);
  const franchiseId = req.user?._id;

  let config = await RackConfig.findOne({ franchiseId }).lean();

  if (!config) {
    // Return default config if not exists
    config = {
      franchiseId,
      enableAutoAssign: true,
      autoAssignStrategy: 'round-robin',
      defaultCounterId: 'Counter-1',
      defaultRackId: 'RACK-A',
      totalCounters: 1,
      racksPerCounter: 5,
      shelvesPerRack: 10,
      rowsPerShelf: 5,
      columnsPerRow: 20,
      totalSlots: 2500,
      counters: [
        {
          counterId: 'Counter-1',
          counterName: 'Main Counter',
          defaultRackId: 'RACK-A',
          shelfCount: 10,
          rowCount: 5,
          colCount: 20,
          autoAssignStrategy: 'round-robin',
          isActive: true,
        },
      ],
      // Add default racks for frontend
      racks: {
        'Counter-1': ['RACK-A', 'RACK-B', 'RACK-C', 'RACK-D', 'RACK-E'],
      },
    };
  } else {
    // Add racks mapping for each counter
    if (!config.racks) {
      config.racks = {};
      config.counters?.forEach(counter => {
        config.racks[counter.counterId] = ['RACK-A', 'RACK-B', 'RACK-C', 'RACK-D', 'RACK-E'];
      });
    }
  }

  return res.status(200).json(new apiResponse(200, config, 'Rack configuration fetched'));
});

// ────────────────────────────────────────────────────────────────────────────
// GET /api/franchise/racks/by-counter/:counterId
// Get all racks for a specific counter
// ────────────────────────────────────────────────────────────────────────────
export const getRacksByCounter = asyncHandler(async (req, res) => {
  const { counterId } = req.params;

  if (!counterId) {
    return res.status(400).json(new apiResponse(400, null, 'Counter ID required'));
  }

  // Return standard racks for now (RACK-A to RACK-E)
  // In future, this can be expanded to fetch from Rack model if needed
  const racks = ['RACK-A', 'RACK-B', 'RACK-C', 'RACK-D', 'RACK-E'];

  return res.status(200).json(new apiResponse(200, {
    counterId,
    racks,
  }, 'Racks fetched'));
});

// ────────────────────────────────────────────────────────────────────────────
// PUT /api/franchise/rack-config
// Update rack configuration
// ────────────────────────────────────────────────────────────────────────────
export const updateRackConfig = asyncHandler(async (req, res) => {
  const RackConfig = getRackConfigModel(req.db);
  const franchiseId = req.user?._id;
  const { enableAutoAssign, autoAssignStrategy, counters, totalCounters, racksPerCounter } = req.body;

  if (!franchiseId) {
    return res.status(400).json(new apiResponse(400, null, 'User ID required'));
  }

  const updateData = {
    enableAutoAssign: enableAutoAssign !== undefined ? enableAutoAssign : true,
    autoAssignStrategy: autoAssignStrategy || 'round-robin',
    lastUpdatedBy: franchiseId,
  };

  if (counters) updateData.counters = counters;
  if (totalCounters) updateData.totalCounters = totalCounters;
  if (racksPerCounter) updateData.racksPerCounter = racksPerCounter;

  // Calculate total slots if dimensions changed
  if (counters || totalCounters || racksPerCounter) {
    const tc = totalCounters || counters?.length || 1;
    const rc = racksPerCounter || 5;
    const sp = (counters?.[0]?.shelfCount) || 10;
    const rs = (counters?.[0]?.rowCount) || 5;
    const cp = (counters?.[0]?.colCount) || 20;
    updateData.totalSlots = tc * rc * sp * rs * cp;
  }

  const config = await RackConfig.findOneAndUpdate({ franchiseId }, updateData, { new: true, upsert: true });

  return res.status(200).json(new apiResponse(200, config, 'Rack configuration updated'));
});

// ────────────────────────────────────────────────────────────────────────────
// GET /api/franchise/rack-assignments?counterId=&rackId=&page=
// Get rack assignments with filtering
// ────────────────────────────────────────────────────────────────────────────
// ────────────────────────────────────────────────────────────────────────────
// GET /api/franchise/rack-assignments/layout
// One light call for the 3D layout: every active assignment + only the medicine
// fields the layout needs (no batches), plus stock stats and unassigned count.
// ────────────────────────────────────────────────────────────────────────────
export const getRackLayoutData = asyncHandler(async (req, res) => {
  const RackAssignment = getRackAssignmentModel(req.db);
  const Medicine = getMedicineModel(req.db);
  const Rack = getRackModel(req.db);
  const franchiseId = req.user?._id;

  const [assignments, rackDocs] = await Promise.all([
    RackAssignment.find({ franchiseId, isActive: true })
      .select('medicineId counterId rackId shelf row column position batchNo')
      .sort({ position: 1 })
      .lean(),
    Rack.find({}).select('_id code').lean(),
  ]);
  // rackLocation.rackId is normally the rack code, but older data may hold the rack _id
  const codeOf = new Map();
  rackDocs.forEach((r) => { codeOf.set(String(r.code), r.code); codeOf.set(String(r._id), r.code); });

  // RackAssignment: one location per medicine (first by position)
  const locByMed = new Map();
  for (const a of assignments) {
    const k = String(a.medicineId);
    if (!locByMed.has(k)) locByMed.set(k, a);
  }
  const rackSet = new Set(codeOf.keys());
  const validLoc = (l) => l && l.rackId && codeOf.has(String(l.rackId)) && l.shelf && l.row && l.column;

  const LIGHT = 'name salt company category formulation packSize mrp gstPercent currentStock reorderLevel isActive rackLocation';
  const stockSplit = {
    $group: {
      _id: null,
      total: { $sum: 1 },
      out: { $sum: { $cond: [{ $lte: [{ $ifNull: ['$currentStock', 0] }, 0] }, 1, 0] } },
      low: { $sum: { $cond: [{ $and: [
        { $gt: [{ $ifNull: ['$currentStock', 0] }, 0] },
        { $lte: [{ $ifNull: ['$currentStock', 0] }, { $ifNull: ['$reorderLevel', 10] }] },
      ] }, 1, 0] } },
    },
  };

  // medicine.rackLocation is the primary source (what the layout always used);
  // RackAssignment fills in medicines that only have an assignment record
  const [candidates, agg] = await Promise.all([
    Medicine.find({
      isActive: true,
      $or: [
        { 'rackLocation.rackId': { $in: [...rackSet] } },
        { _id: { $in: [...locByMed.keys()] } },
      ],
    }).select(LIGHT).lean(),
    Medicine.aggregate([{ $match: { isActive: true } }, stockSplit]),
  ]);

  const status = (m) => {
    const st = Number(m.currentStock || 0);
    if (st <= 0) return 'Out of Stock';
    if (st <= Number(m.reorderLevel ?? 10)) return 'Low Stock';
    return 'In Stock';
  };

  const locations = {};
  const medicines = [];
  for (const m of candidates) {
    const a = locByMed.get(String(m._id));
    const own = m.rackLocation;
    const l = validLoc(own) ? own : validLoc(a) ? a : null;
    if (!l) continue;
    const rackLocation = {
      rackId: codeOf.get(String(l.rackId)), counterId: a?.counterId, shelf: Number(l.shelf),
      row: String(l.row).toUpperCase(), column: Number(l.column),
      position: l.position || `${codeOf.get(String(l.rackId))}>${l.shelf}-${String(l.row).toUpperCase()}-${l.column}`,
    };
    locations[String(m._id)] = rackLocation;
    medicines.push({ ...m, status: status(m), rackLocation });
  }

  const unassignedList = await Medicine.find({ isActive: true, _id: { $nin: medicines.map(m => m._id) } })
    .select('name currentStock').sort({ name: 1 }).limit(50).lean();

  const total = agg[0]?.total || 0;
  return res.status(200).json(new apiResponse(200, {
    medicines,
    // medicineId → location, used to pin server search results on the rack
    locations,
    stats: {
      total,
      assigned: medicines.length,
      unassigned: Math.max(0, total - medicines.length),
      low: agg[0]?.low || 0,
      out: agg[0]?.out || 0,
    },
    unassigned: unassignedList.map((m) => ({ _id: m._id, name: m.name, currentStock: m.currentStock })),
  }, 'Layout data fetched'));
});

export const getRackAssignments = asyncHandler(async (req, res) => {
  const { counterId = '', rackId = '', medicineId = '', page = 1, limit = 50 } = req.query;
  const RackAssignment = getRackAssignmentModel(req.db);
  const franchiseId = req.user?._id;

  const filter = { franchiseId, isActive: true };
  if (counterId) filter.counterId = counterId;
  if (rackId) filter.rackId = rackId;
  if (medicineId) filter.medicineId = medicineId;

  const skip = (Number(page) - 1) * Number(limit);
  const [assignments, total] = await Promise.all([
    RackAssignment.find(filter)
      .populate('medicineId', 'name category mrp')
      .sort({ position: 1 })
      .skip(skip)
      .limit(Number(limit))
      .lean(),
    RackAssignment.countDocuments(filter),
  ]);

  const result = assignments.map((a) => ({
    _id: a._id,
    medicineId: a.medicineId?._id || a.medicineId,  // Handle both populated and raw ID
    medicineName: a.medicineName,
    medicineBrand: a.medicineId?.name,
    category: a.medicineId?.category,
    batchNo: a.batchNo,
    counterId: a.counterId,
    rackId: a.rackId,
    shelf: a.shelf,                   // ← ADD: Shelf number
    row: a.row,                       // ← ADD: Row letter
    column: a.column,                 // ← ADD: Column number
    position: a.position,
    assignedVia: a.assignedVia,
    grnId: a.grnId,
    createdAt: a.createdAt,
  }));

  return res.status(200).json(new apiResponse(200, {
    assignments: result,
    total,
    totalPages: Math.ceil(total / Number(limit)),
    currentPage: Number(page),
  }, 'Rack assignments fetched'));
});

// ────────────────────────────────────────────────────────────────────────────
// POST /api/franchise/rack-assignments/auto-assign
// Auto-assign a medicine to next available position
// ────────────────────────────────────────────────────────────────────────────
export const autoAssignMedicine = asyncHandler(async (req, res) => {
  const { medicineId, medicineName, batchNo, category, grnId } = req.body;
  const RackConfig = getRackConfigModel(req.db);
  const RackAssignment = getRackAssignmentModel(req.db);
  const franchiseId = req.user?._id;

  if (!medicineId || !medicineName) {
    return res.status(400).json(new apiResponse(400, null, 'Medicine ID and name required'));
  }

  // Get franchise rack config
  let config = await RackConfig.findOne({ franchiseId }).lean();
  if (!config) {
    config = {
      enableAutoAssign: true,
      autoAssignStrategy: 'round-robin',
      counters: [
        {
          counterId: 'Counter-1',
          defaultRackId: 'RACK-A',
          shelfCount: 10,
          rowCount: 5,
          colCount: 20,
        },
      ],
    };
  }

  // Get next position
  const position = getNextAvailablePosition(config, config.autoAssignStrategy, category);

  // Validate position
  const validation = validatePosition(position, config);
  if (!validation.valid) {
    return res.status(400).json(new apiResponse(400, null, `Position validation failed: ${validation.errors.join(', ')}`));
  }

  // Create assignment
  const assignment = await RackAssignment.create({
    franchiseId,
    medicineId,
    medicineName,
    batchNo: batchNo || null,
    counterId: position.counterId,
    rackId: position.rackId,
    shelf: position.shelf,
    row: position.row,
    column: position.column,
    position: position.position,
    assignedVia: 'auto',
    assignedBy: franchiseId,
    grnId: grnId || null,
    isActive: true,
  });

  console.log(`✅ Auto-assigned medicine: ${medicineName} → ${position.position}`);

  return res.status(201).json(new apiResponse(201, {
    _id: assignment._id,
    position: assignment.position,
    counterId: assignment.counterId,
    rackId: assignment.rackId,
    shelf: assignment.shelf,
    row: assignment.row,
    column: assignment.column,
  }, 'Medicine auto-assigned'));
});

// ────────────────────────────────────────────────────────────────────────────
// PUT /api/franchise/rack-assignments/:id
// Manual override assignment (move to different position)
// ────────────────────────────────────────────────────────────────────────────
export const updateRackAssignment = asyncHandler(async (req, res) => {
  const { counterId, rackId, shelf, row, column } = req.body;
  const RackAssignment = getRackAssignmentModel(req.db);
  const franchiseId = req.user?._id;

  if (!counterId || !rackId || !shelf || !row || !column) {
    return res.status(400).json(new apiResponse(400, null, 'All position fields required'));
  }

  const newPosition = {
    counterId,
    rackId,
    shelf: Number(shelf),
    row,
    column: Number(column),
  };

  const updated = await updateAssignmentUtil(RackAssignment, req.params.id, newPosition, franchiseId);

  if (!updated) {
    return res.status(404).json(new apiResponse(404, null, 'Assignment not found'));
  }

  return res.status(200).json(new apiResponse(200, {
    _id: updated._id,
    position: updated.position,
  }, 'Assignment updated'));
});

// ────────────────────────────────────────────────────────────────────────────
// DELETE /api/franchise/rack-assignments/:id
// Deactivate assignment
// ────────────────────────────────────────────────────────────────────────────
export const deleteRackAssignment = asyncHandler(async (req, res) => {
  const RackAssignment = getRackAssignmentModel(req.db);

  const deleted = await RackAssignment.findByIdAndUpdate(
    req.params.id,
    { isActive: false, updatedAt: new Date() },
    { new: true }
  );

  if (!deleted) {
    return res.status(404).json(new apiResponse(404, null, 'Assignment not found'));
  }

  return res.status(200).json(new apiResponse(200, { _id: deleted._id }, 'Assignment deactivated'));
});

// ────────────────────────────────────────────────────────────────────────────
// GET /api/franchise/counter/:counterId/medicines
// Get all medicines in a specific counter
// ────────────────────────────────────────────────────────────────────────────
export const getCounterMedicines = asyncHandler(async (req, res) => {
  const { counterId } = req.params;
  const RackAssignment = getRackAssignmentModel(req.db);
  const franchiseId = req.user?._id;

  const medicines = await getMedicinesInCounter(RackAssignment, franchiseId, counterId);

  return res.status(200).json(new apiResponse(200, medicines, `Medicines in ${counterId} fetched`));
});

// ────────────────────────────────────────────────────────────────────────────
// GET /api/franchise/rack/:rackId/medicines
// Get all medicines in a specific rack
// ────────────────────────────────────────────────────────────────────────────
export const getRackMedicines = asyncHandler(async (req, res) => {
  const { rackId } = req.params;
  const RackAssignment = getRackAssignmentModel(req.db);
  const franchiseId = req.user?._id;

  const medicines = await getMedicinesInRack(RackAssignment, franchiseId, rackId);

  return res.status(200).json(new apiResponse(200, medicines, `Medicines in ${rackId} fetched`));
});

// ────────────────────────────────────────────────────────────────────────────
// GET /api/franchise/rack-occupancy
// Get occupancy statistics
// ────────────────────────────────────────────────────────────────────────────
export const getOccupancy = asyncHandler(async (req, res) => {
  const RackConfig = getRackConfigModel(req.db);
  const RackAssignment = getRackAssignmentModel(req.db);
  const franchiseId = req.user?._id;

  const config = await RackConfig.findOne({ franchiseId }).lean();
  if (!config) {
    return res.status(404).json(new apiResponse(404, null, 'Rack configuration not found'));
  }

  const stats = await getOccupancyStats(RackAssignment, config);

  return res.status(200).json(new apiResponse(200, stats, 'Occupancy statistics fetched'));
});
