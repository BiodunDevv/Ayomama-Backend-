import express from "express";
import { requireAuth, requireRoles } from "../../middleware/authV1.js";
import { validateRequest as v } from "../../middleware/validateRequest.js";
import * as B from "../controllers/blogController.js";
import * as S from "../validation/blogSchemas.js";

const router = express.Router();
const admin = [requireAuth, requireRoles("admin", "super_admin")];

router.get("/", v(S.listPublicSchema), B.listPublishedBlogs);

// admin routes are declared before "/:slug" so "admin" is never read as a slug
router.get("/admin", ...admin, v(S.listAdminSchema), B.listAdminBlogs);
router.post("/admin", ...admin, v(S.createBlogSchema), B.createAdminBlog);
router.get("/admin/:id", ...admin, v(S.blogIdSchema), B.getAdminBlog);
router.patch("/admin/:id", ...admin, v(S.patchBlogSchema), B.updateAdminBlog);
router.delete("/admin/:id", ...admin, v(S.blogIdSchema), B.deleteAdminBlog);
router.post("/admin/:id/restore", ...admin, v(S.blogIdSchema), B.restoreAdminBlog);
router.get("/admin/:id/versions", ...admin, v(S.blogIdSchema), B.listBlogVersions);
router.get("/admin/:id/versions/:version", ...admin, v(S.versionSchema), B.getBlogVersion);
router.post("/admin/:id/versions/:version/restore", ...admin, v(S.versionSchema), B.restoreBlogVersion);

router.get("/:slug", v(S.slugSchema), B.getPublishedBlog);

export default router;
