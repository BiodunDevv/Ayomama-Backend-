// Human-readable pages for RFC 7807 "type" links (/problems/:slug).

const PROBLEM_PAGE_CONTENT = {
  "account-not-found": { title: "Account Not Found", status: 404, detail: "We could not find an AYOMAMA account with the email address you entered. Please check the email and try again, or create a new account if you are new here." },
  "invalid-credentials": { title: "Invalid Credentials", status: 401, detail: "The login details provided were not accepted. Please confirm your email and password, then try again." },
  "incorrect-password": { title: "Incorrect Password", status: 401, detail: "The password entered for this account is incorrect. Please try again or reset your password if you have forgotten it." },
  unauthorized: { title: "Unauthorized", status: 401, detail: "You must be signed in with a valid account to access this resource." },
  "validation-error": { title: "Validation Failed", status: 422, detail: "The request could not be processed because one or more fields were invalid." },
  conflict: { title: "Conflict", status: 409, detail: "The request could not be completed because the resource already exists or conflicts with the current state." },
  forbidden: { title: "Forbidden", status: 403, detail: "You do not have permission to perform this action." },
  "not-found": { title: "Not Found", status: 404, detail: "The requested resource does not exist or you do not have access to it." },
  "invite-invalid": { title: "Invite Invalid", status: 400, detail: "This invite is invalid, expired, or has already been used." },
  "otp-invalid": { title: "Invalid OTP", status: 400, detail: "The one-time code entered is incorrect." },
  "otp-expired": { title: "OTP Expired", status: 400, detail: "This one-time code has expired. Please request a new code and try again." },
  "too-many-requests": { title: "Too Many Requests", status: 429, detail: "Too many requests were made in a short period. Please wait a moment and try again." },
  "server-error": { title: "Server Error", status: 500, detail: "The request could not be completed due to an unexpected server issue." },
};

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

function titleizeProblemSlug(slug) {
  return String(slug)
    .split("-")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

export function renderProblemPage(req, res) {
  const slug = String(req.params.problemType || "");
  const known = Object.prototype.hasOwnProperty.call(PROBLEM_PAGE_CONTENT, slug);
  const content = known
    ? PROBLEM_PAGE_CONTENT[slug]
    : {
        title: titleizeProblemSlug(slug) || "Request Problem",
        status: 400,
        detail: "This link describes a problem response returned by the AYOMAMA backend.",
      };

  const link = `${req.protocol}://${req.get("host")}${req.originalUrl}`;

  res.status(content.status).type("html").send(`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(content.title)} | AYOMAMA API</title>
<style>
body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:linear-gradient(180deg,#b5fffc 0%,#ffdee9 100%);color:#042f40}
.shell{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px}
.card{width:100%;max-width:720px;background:rgba(255,255,255,.92);border:1px solid rgba(4,47,64,.08);border-radius:28px;box-shadow:0 20px 60px rgba(4,47,64,.12);padding:32px}
.brand{font-size:13px;font-weight:700;letter-spacing:.14em;color:#0b7285;text-transform:uppercase;margin-bottom:16px}
h1{margin:0 0 10px;font-size:34px;line-height:1.1}
.status{display:inline-flex;border-radius:999px;background:#e6f8f7;color:#0b7285;font-weight:700;font-size:14px;padding:8px 12px;margin-bottom:20px}
p{font-size:16px;line-height:1.7;margin:0 0 18px}
.meta{margin-top:24px;padding:16px;border-radius:18px;background:#f8fafc;border:1px solid rgba(4,47,64,.08)}
code{word-break:break-word;color:#0f766e;font-size:14px}
</style></head><body><main class="shell"><section class="card">
<div class="brand">AYOMAMA Backend</div>
<div class="status">HTTP ${content.status}</div>
<h1>${escapeHtml(content.title)}</h1>
<p>${escapeHtml(content.detail)}</p>
<div class="meta"><strong>Problem Link</strong><br /><code>${escapeHtml(link)}</code></div>
</section></main></body></html>`);
}
