/**
 * Bulk-upload helpers shared by franchise + supplier medicine uploads.
 *  - In-memory job tracker → frontend polls progress (processed / total)
 *  - File fingerprint log  → same Excel file can't be uploaded twice by mistake
 *  - medicineKey()         → one rule for "same medicine" (name + strength + pack)
 */
import crypto from 'crypto';
import mongoose from 'mongoose';

/* ───────────── job tracker ───────────── */
const jobs = new Map();
const JOB_TTL = 60 * 60 * 1000; // keep finished jobs 1 hour

export const createJob = (owner, total, fileName = '') => {
  const id = crypto.randomUUID();
  jobs.set(id, {
    id, owner: String(owner), fileName, total,
    processed: 0, created: 0, updated: 0, skipped: 0, failed: 0,
    status: 'processing', result: null, error: null, startedAt: Date.now(),
  });
  return id;
};

export const updateJob = (id, patch) => {
  const j = jobs.get(id);
  if (j) Object.assign(j, patch);
};

export const finishJob = (id, result, error = null) => {
  const j = jobs.get(id);
  if (!j) return;
  Object.assign(j, { status: error ? 'failed' : 'done', result, error, finishedAt: Date.now() });
  setTimeout(() => jobs.delete(id), JOB_TTL).unref?.();
};

/** Only the user who started the job can read it */
export const getJob = (id, owner) => {
  const j = jobs.get(id);
  if (!j || j.owner !== String(owner)) return null;
  const { owner: _o, ...pub } = j;
  return { ...pub, percent: j.total ? Math.round((j.processed / j.total) * 100) : 100 };
};

/* ───────────── duplicate-file guard ───────────── */
export const fileHash = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

const UploadLogSchema = new mongoose.Schema({
  owner:    { type: String, required: true, index: true },   // tenantId or supplierId
  kind:     { type: String, default: 'medicines' },
  hash:     { type: String, required: true },
  fileName: { type: String },
  rows:     { type: Number },
  summary:  { type: Object },
}, { timestamps: true });
UploadLogSchema.index({ owner: 1, kind: 1, hash: 1 });

/** conn = tenant connection (franchise) or mongoose default connection (supplier / main DB) */
export const getUploadLogModel = (conn = mongoose) => {
  try { return conn.model('BulkUploadLog'); }
  catch { return conn.model('BulkUploadLog', UploadLogSchema); }
};

export const findPreviousUpload = (conn, owner, hash, kind = 'medicines') =>
  getUploadLogModel(conn).findOne({ owner: String(owner), kind, hash }).sort({ createdAt: -1 }).lean();

export const logUpload = (conn, data) => getUploadLogModel(conn).create({ kind: 'medicines', ...data }).catch(() => {});

/* ───────────── same-medicine rule ───────────── */
export const norm = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9.]+/g, ' ').replace(/\s+/g, ' ').trim();
export const medicineKey = (m) => `${norm(m.name)}|${norm(m.strength)}|${norm(m.packSize)}`;
