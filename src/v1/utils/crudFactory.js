import { sendProblem, sendSuccess } from "../../utils/problem.js";
import { notFound, resolveMotherScope } from "./access.js";
import { ensureMotherData } from "../services/motherData.js";
import { paginationMeta } from "../validation/common.js";

/**
 * Owner-scoped CRUD with soft delete and pagination for a "mother-owned" collection.
 * - reads: the mother, plus an accepted partner unless `privateData`
 * - writes: the mother only
 * Every query is filtered by the resolved mother id, so another user's id is just a 404.
 */
export function makeCrud({ Model, label, privateData = false, sort = { createdAt: -1 }, serialize, toCreate, toUpdate, listFilter = () => ({}) }) {
  const readScope = (req, res) => resolveMotherScope(req, res, { privateData });
  const writeScope = (req, res) => resolveMotherScope(req, res, { write: true });

  return {
    async list(req, res) {
      const motherId = await readScope(req, res);
      if (!motherId) return;
      await ensureMotherData(motherId);
      const { page = 1, limit = 20 } = req.validated.query || {};
      const filter = { mother: motherId, deletedAt: null, ...listFilter(req.validated.query || {}) };
      const [docs, total] = await Promise.all([
        Model.find(filter).sort(sort).skip((page - 1) * limit).limit(limit).lean(),
        Model.countDocuments(filter),
      ]);
      return sendSuccess(res, { message: `${label}s loaded.`, data: docs.map(serialize), meta: paginationMeta({ page, limit, total }) });
    },

    async get(req, res) {
      const motherId = await readScope(req, res);
      if (!motherId) return;
      await ensureMotherData(motherId);
      const doc = await Model.findOne({ _id: req.validated.params.id, mother: motherId, deletedAt: null }).lean();
      if (!doc) return notFound(res, req, `${label} not found`);
      return sendSuccess(res, { message: `${label} loaded.`, data: serialize(doc) });
    },

    async create(req, res) {
      const motherId = await writeScope(req, res);
      if (!motherId) return;
      await ensureMotherData(motherId);
      const doc = await Model.create({ mother: motherId, ...(await toCreate(req.validated.body, { motherId, req })) });
      return sendSuccess(res, { status: 201, message: `${label} created.`, data: serialize(doc.toObject()) });
    },

    async update(req, res) {
      const motherId = await writeScope(req, res);
      if (!motherId) return;
      await ensureMotherData(motherId);
      const current = await Model.findOne({ _id: req.validated.params.id, mother: motherId, deletedAt: null });
      if (!current) return notFound(res, req, `${label} not found`);
      const changes = await toUpdate(req.validated.body, current, { motherId, req });
      if (changes instanceof Error) {
        return sendProblem(res, req, { type: "/problems/validation-error", title: "Validation failed", status: 422, detail: changes.message, errors: [] });
      }
      current.set(changes);
      await current.save();
      return sendSuccess(res, { message: `${label} updated.`, data: serialize(current.toObject()) });
    },

    async remove(req, res) {
      const motherId = await writeScope(req, res);
      if (!motherId) return;
      const doc = await Model.findOneAndUpdate(
        { _id: req.validated.params.id, mother: motherId, deletedAt: null },
        { $set: { deletedAt: new Date(), ...(Model.schema.path("deletedBy") ? { deletedBy: req.account._id } : {}) } },
      );
      if (!doc) return notFound(res, req, `${label} not found`);
      return sendSuccess(res, { message: `${label} deleted.`, data: { id: doc._id } });
    },
  };
}
