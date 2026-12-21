import { sendProblem } from "../../utils/problem.js";
import { getLinkedMotherAccountId } from "./motherContext.js";

/**
 * Resolves whose data a request may touch, or sends the problem response and returns null.
 *  - mother: her own data
 *  - partner (accepted link): read-only, and only for data the mother shares (never `privateData`)
 *  - everyone else: forbidden
 */
export async function resolveMotherScope(req, res, { write = false, privateData = false } = {}) {
  const { account } = req;
  if (account.role === "mother") return account._id;

  if (account.role === "partner" && !write && !privateData) {
    const motherId = await getLinkedMotherAccountId(account);
    if (motherId) return motherId;
  }

  sendProblem(res, req, {
    type: "/problems/forbidden",
    title: "Forbidden",
    status: 403,
    detail: write || privateData ? "Only the mother can use this resource." : "This account cannot access this data.",
    errors: [{ field: "role", code: write || privateData ? "mother_only" : "no_access" }],
  });
  return null;
}

export function notFound(res, req, title, field = "id") {
  return sendProblem(res, req, {
    type: "/problems/not-found",
    title,
    status: 404,
    detail: `${title}.`,
    errors: [{ field, code: "not_found" }],
  });
}
