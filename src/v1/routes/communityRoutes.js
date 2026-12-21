import express from "express";
import { requireAuth } from "../../middleware/authV1.js";
import { validateRequest as v } from "../../middleware/validateRequest.js";
import * as C from "../controllers/communityController.js";
import * as S from "../validation/communitySchemas.js";

const router = express.Router();
router.use(requireAuth);

router.get("/posts", v(S.listPostsSchema), C.listCommunityPosts);
router.post("/posts", v(S.createPostSchema), C.createCommunityPost);
router.get("/posts/:postId", v(S.postIdSchema), C.getCommunityPost);
router.patch("/posts/:postId", v(S.editPostSchema), C.editCommunityPost);
router.delete("/posts/:postId", v(S.postIdSchema), C.deleteCommunityPost);
router.post("/posts/:postId/likes", v(S.postIdSchema), C.toggleCommunityPostLike);
router.post("/posts/:postId/report", v(S.reportPostSchema), C.reportPost);
router.get("/posts/:postId/comments", v(S.listCommentsSchema), C.listComments);
router.post("/posts/:postId/comments", v(S.createCommentSchema), C.addCommunityComment);
router.patch("/comments/:commentId", v(S.editCommentSchema), C.editComment);
router.delete("/comments/:commentId", v(S.commentIdSchema), C.deleteComment);
router.post("/comments/:commentId/report", v(S.reportCommentSchema), C.reportComment);

router.get("/blocks", C.listBlocks);
router.post("/blocks", v(S.blockSchema), C.blockAccount);
router.delete("/blocks/:accountId", v(S.unblockSchema), C.unblockAccount);

router.get("/threads", v(S.listThreadsSchema), C.listCommunityThreads);
router.post("/threads", v(S.createThreadSchema), C.createCommunityThread);
router.get("/threads/:threadId/messages", v(S.listMessagesSchema), C.listThreadMessages);
router.post("/threads/:threadId/messages", v(S.createMessageSchema), C.createThreadMessage);
router.post("/threads/:threadId/read", v(S.threadIdSchema), C.markThreadRead);
router.patch("/messages/:messageId", v(S.editMessageSchema), C.editMessage);
router.delete("/messages/:messageId", v(S.messageIdSchema), C.deleteMessage);
router.post("/messages/:messageId/report", v(S.reportMessageSchema), C.reportMessage);

router.get("/health-workers", v(S.listWorkersSchema), C.listCommunityHealthWorkers);
router.post("/health-workers/:workerId/follow", v(S.workerIdSchema), C.toggleHealthWorkerFollow);

export default router;
