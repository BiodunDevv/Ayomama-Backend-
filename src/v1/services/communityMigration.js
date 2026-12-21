import CommunityComment from "../../models/CommunityComment.js";
import CommunityLike from "../../models/CommunityLike.js";
import CommunityMessage from "../../models/CommunityMessage.js";
import CommunityPost from "../../models/CommunityPost.js";
import CommunityThread from "../../models/CommunityThread.js";

const ignoreDuplicates = (e) => { if (e?.code !== 11000 && !e?.writeErrors?.every?.((w) => w.code === 11000)) throw e; };

/**
 * One-off, idempotent copy of the old embedded likes/comments/messages into their own collections.
 * Legacy arrays are left in place (nothing is deleted). Safe to run repeatedly.
 */
export async function migrateLegacyCommunity() {
  const out = { posts: 0, comments: 0, likes: 0, threads: 0, messages: 0 };

  // old documents lack the new fields; `status: "visible"` would not match them without this
  await CommunityPost.updateMany({ status: { $exists: false } }, { $set: { status: "visible", likeCount: 0, commentCount: 0, reportCount: 0 } });

  const posts = await CommunityPost.find({ migratedAt: null, $or: [{ "likes.0": { $exists: true } }, { "comments.0": { $exists: true } }] }).select("+likes +comments");
  for (const post of posts) {
    const likes = [...new Set((post.likes || []).map(String))];
    if (likes.length) await CommunityLike.insertMany(likes.map((a) => ({ post: post._id, account: a })), { ordered: false }).catch(ignoreDuplicates);
    const docs = [];
    for (const c of post.comments || []) {
      docs.push({ _id: c._id, post: post._id, parent: null, author: c.authorAccount, content: c.content, createdAt: c.createdAt, updatedAt: c.createdAt });
      for (const r of c.replies || []) docs.push({ _id: r._id, post: post._id, parent: c._id, author: r.authorAccount, content: r.content, createdAt: r.createdAt, updatedAt: r.createdAt });
    }
    if (docs.length) await CommunityComment.insertMany(docs, { ordered: false, timestamps: false }).catch(ignoreDuplicates);
    await CommunityPost.updateOne({ _id: post._id }, { $set: { likeCount: likes.length, commentCount: docs.length, migratedAt: new Date() } });
    out.posts += 1; out.likes += likes.length; out.comments += docs.length;
  }

  const threads = await CommunityThread.find({ migratedAt: null }).select("+messages");
  for (const t of threads) {
    const msgs = (t.messages || []).map((m) => ({ thread: t._id, sender: m.senderAccount, content: m.content, migratedFrom: m._id, createdAt: m.createdAt, updatedAt: m.createdAt }));
    if (msgs.length) await CommunityMessage.insertMany(msgs, { ordered: false, timestamps: false }).catch(ignoreDuplicates);
    const last = msgs[msgs.length - 1];
    const set = { migratedAt: new Date(), ...(last ? { lastMessagePreview: last.content.slice(0, 120), lastMessageSender: last.sender } : {}) };
    if (t.participantAccounts.length === 2) {
      const key = t.participantAccounts.map(String).sort().join(":");
      if (!(await CommunityThread.exists({ pairKey: key, _id: { $ne: t._id } }))) set.pairKey = key; // a duplicate legacy pair keeps no key rather than failing
    }
    await CommunityThread.updateOne({ _id: t._id }, { $set: set });
    out.threads += 1; out.messages += msgs.length;
  }
  return out;
}
