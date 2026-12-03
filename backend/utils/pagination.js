// utils/pagination.js
// Opt-in backward-compatible pagination helper for list endpoints.
// When neither `page` nor `limit` is passed in the query string, endpoints keep
// returning the full result set so existing callers and tests stay untouched.

function parsePagination(query = {}, { defaultLimit = 50, maxLimit = 200 } = {}) {
  const hasPage = query.page !== undefined && String(query.page).trim() !== '';
  const hasLimit = query.limit !== undefined && String(query.limit).trim() !== '';
  if (!hasPage && !hasLimit) {
    return { enabled: false, page: 1, limit: 0, skip: 0 };
  }
  const rawPage = Number.parseInt(query.page, 10);
  const rawLimit = Number.parseInt(query.limit, 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
  const limit = Number.isFinite(rawLimit) && rawLimit > 0
    ? Math.min(maxLimit, rawLimit)
    : defaultLimit;
  return {
    enabled: true,
    page,
    limit,
    skip: (page - 1) * limit,
  };
}

function pageMeta(total, pag) {
  if (!pag?.enabled) return {};
  return {
    page: pag.page,
    limit: pag.limit,
    pages: Math.max(1, Math.ceil(total / pag.limit)),
  };
}

module.exports = { parsePagination, pageMeta };
