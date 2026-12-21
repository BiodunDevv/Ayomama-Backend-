// Versioned email templates. Bump TEMPLATE_VERSION when the markup changes, so any email can be traced to the template that produced it.
export const TEMPLATE_VERSION = "2026-12-1";

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

const BASE = { accent: "#006D5B", tint: "#f8fffd", border: "#d7eeea", label: "", footer: "You received this because of your AYOMAMA notification settings. You can change them in the app under Settings > Notifications." };
const BY_CATEGORY = {
  emergency: { accent: "#B42318", tint: "#fff5f4", border: "#f4c7c3", label: "URGENT", footer: "This message was sent because someone asked AYOMAMA to alert you in an emergency. Please try to reach them now." },
  care_team: { label: "Care team" },
  partner_update: { label: "From your partner" },
  visit: { label: "Clinic visit" },
  medication: { label: "Medication reminder" },
  community: { label: "Community" },
  account_security: { accent: "#9A3412", tint: "#fffaf5", border: "#f6d7bd", label: "Account security", footer: "If this wasn't you, change your password in the app and contact support." },
  education: { label: "Learn" },
};

/** Subject + HTML + plain text for a notification of `category`. Every dynamic value is escaped. */
export function renderEmail({ title, body, category }) {
  const t = { ...BASE, ...(BY_CATEGORY[category] || {}) };
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#1f2937" data-template="${TEMPLATE_VERSION}">
<div style="border:1px solid ${t.border};border-radius:24px;padding:32px;background:${t.tint}">
<p style="margin:0 0 4px;font-size:14px;color:${t.accent};font-weight:700">AYOMAMA</p>
${t.label ? `<p style="margin:0 0 12px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:${t.accent}">${esc(t.label)}</p>` : ""}
<h1 style="margin:0 0 16px;font-size:22px;color:#0f172a">${esc(title)}</h1>
<p style="margin:0;font-size:15px;line-height:1.6">${esc(body)}</p></div>
<p style="font-size:12px;color:#6b7280;text-align:center;line-height:1.5">${esc(t.footer)}</p></div>`;
  const text = `${t.label ? `[${t.label}] ` : ""}${title}\n\n${body}\n\n-- AYOMAMA\n${t.footer}`;
  return { subject: category === "emergency" ? `URGENT: ${title}` : title, html, text };
}

export const renderNotificationEmail = (args) => renderEmail(args).html; // kept for existing callers
