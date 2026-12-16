/**
 * Shared server-side pagination helpers.
 *
 * Pagination is opt-in: an endpoint paginates only when the client sends `page`
 * (or `limit` together with `page`). Callers that omit `page` keep getting the full
 * list, so dropdowns and selectors that need every record keep working.
 *
 * Usage (Mongo query):
 *   const pg = getPagination(req.query)
 *   let q = Model.find(filter).sort({ createdAt: -1 })
 *   if (pg.enabled) q = q.skip(pg.skip).limit(pg.limit)
 *   const [rows, total] = await Promise.all([q.lean(), pg.enabled ? Model.countDocuments(filter) : null])
 *   res.json({ ...new apiResponse(200, rows), pagination: paginationMeta(pg, total ?? rows.length) })
 *
 * Usage (array already in memory):
 *   const { rows, pagination } = paginateArray(list, req.query)
 */

const DEFAULT_LIMIT = 20
const MAX_LIMIT = 500

export const getPagination = (query = {}, { defaultLimit = DEFAULT_LIMIT, maxLimit = MAX_LIMIT, force = false } = {}) => {
  const disabled = String(query.isPagination) === 'false'
  const enabled = !disabled && (force || query.page !== undefined)
  const page = Math.max(1, parseInt(query.page, 10) || 1)
  const limit = Math.min(Math.max(1, parseInt(query.limit, 10) || defaultLimit), maxLimit)
  return { enabled, page, limit, skip: (page - 1) * limit }
}

export const paginationMeta = (pg, total) => {
  const limit = pg.enabled ? pg.limit : Math.max(total, 1)
  const page = pg.enabled ? pg.page : 1
  return {
    total,
    page,
    currentPage: page,
    limit,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  }
}

export const paginateArray = (list = [], query = {}, opts = {}) => {
  const pg = getPagination(query, opts)
  const total = list.length
  const rows = pg.enabled ? list.slice(pg.skip, pg.skip + pg.limit) : list
  return { rows, pagination: paginationMeta(pg, total), pg }
}
