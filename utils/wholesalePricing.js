/**
 * Wholesale pricing — single source of truth for Live Rates.
 *
 *   supplierPrice  = supplier's base rate (PTR, excl. GST)
 *   discount       = extra trade discount % on supplierPrice (default 0)
 *   netRate        = supplierPrice × (1 − discount/100)
 *   gstPercent     = medicine GST % (default 12)
 *   effectiveRate  = netRate × (1 + gst/100)          ← landed cost per unit
 *   schemeRate     = effectiveRate × buy/(buy+free)   ← if scheme like "10+1"
 *   mrpDiscountPct = (mrp − netRate) / mrp × 100      ← margin vs MRP
 */

export const DEFAULT_GST = 12;

export const escapeRegex = (s = '') => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const safeRegex = (s = '') => new RegExp(escapeRegex(String(s).trim()), 'i');

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** Parse "10+1", "Buy 10 Get 1", "10 + 2 Free" → { buy, free } or null */
export const parseScheme = (scheme) => {
  if (!scheme || typeof scheme !== 'string') return null;
  const s = scheme.toLowerCase();
  let m = s.match(/(\d+)\s*\+\s*(\d+)/);
  if (!m) m = s.match(/buy\s*(\d+)\D+?(?:get\s*)?(\d+)/);
  if (!m) return null;
  const buy = parseInt(m[1], 10);
  const free = parseInt(m[2], 10);
  if (!buy || !free) return null;
  return { buy, free };
};

/** Pure JS pricing for a single supplier-medicine sub-document */
export const computePricing = (med = {}) => {
  const supplierPrice = Number(med.supplierPrice) || 0;
  const mrp = Number(med.mrp) || 0;
  const gstPct = med.gstPercent === undefined || med.gstPercent === null || med.gstPercent === ''
    ? DEFAULT_GST
    : Number(med.gstPercent);
  const tradeDiscountPct = Math.min(100, Math.max(0, Number(med.discount) || 0));
  const netRate = supplierPrice * (1 - tradeDiscountPct / 100);
  const gstAmt = netRate * (gstPct / 100);
  const effectiveRate = netRate + gstAmt;
  const sch = parseScheme(med.scheme);
  const schemeRate = sch ? (effectiveRate * sch.buy) / (sch.buy + sch.free) : effectiveRate;
  const mrpDiscountPct = mrp > 0 ? ((mrp - netRate) / mrp) * 100 : 0;

  return {
    supplierPrice: round2(supplierPrice),
    mrp: round2(mrp),
    tradeDiscountPct: round2(tradeDiscountPct),
    netRate: round2(netRate),
    gstPct: round2(gstPct),
    gstAmt: round2(gstAmt),
    effectiveRate: round2(effectiveRate),
    schemeRate: round2(schemeRate),
    hasScheme: !!sch,
    mrpDiscountPct: round2(mrpDiscountPct),
  };
};

/**
 * Aggregation stages that add pricing fields onto the unwound `medicines` doc.
 * Adds: pr.gstPct, pr.tradeDisc, pr.netRate, pr.effectiveRate, pr.mrpDiscountPct
 */
export const pricingStages = (p = '$medicines') => [
  {
    $addFields: {
      'pr.gstPct': { $ifNull: [`${p}.gstPercent`, DEFAULT_GST] },
      'pr.tradeDisc': { $min: [100, { $max: [0, { $ifNull: [`${p}.discount`, 0] }] }] },
    },
  },
  {
    $addFields: {
      'pr.netRate': {
        $multiply: [{ $ifNull: [`${p}.supplierPrice`, 0] }, { $subtract: [1, { $divide: ['$pr.tradeDisc', 100] }] }],
      },
    },
  },
  {
    $addFields: {
      'pr.effectiveRate': {
        $round: [{ $multiply: ['$pr.netRate', { $add: [1, { $divide: ['$pr.gstPct', 100] }] }] }, 2],
      },
      'pr.mrpDiscountPct': {
        $cond: [
          { $gt: [{ $ifNull: [`${p}.mrp`, 0] }, 0] },
          { $round: [{ $multiply: [{ $divide: [{ $subtract: [`${p}.mrp`, '$pr.netRate'] }, `${p}.mrp`] }, 100] }, 2] },
          0,
        ],
      },
    },
  },
];

/** Normalise supplier delivery text → days number for display/sorting */
export const deliveryToDays = (deliveryTime) => {
  const map = { 'Same Day': 0, 'Next Day': 1, '2-3 Days': 3, '3-5 Days': 5, '5-7 Days': 7 };
  return map[deliveryTime] ?? 1;
};
