const NAVY = "#102D46";
const ORANGE = "#F47A20";

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character]));
}

function money(value) {
  return `K ${Number(value || 0).toFixed(2)}`;
}

function layout({ title, preheader = "", content }) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:0;background:#e9eef3;font-family:Inter,Arial,Helvetica,sans-serif;color:${NAVY};">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(preheader || title)}</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#e9eef3;"><tr><td align="center" style="padding:28px 12px;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #dbe3eb;">
      <tr><td style="background:${NAVY};padding:24px 28px;">
        <div style="font-size:28px;line-height:1;font-weight:800;letter-spacing:2px;color:#ffffff;">CMT<span style="color:${ORANGE};">.</span></div>
        <div style="margin-top:8px;font-size:12px;line-height:1.4;color:#d5e3ed;">Chama Mobility Transport · Every Ride. One Platform.</div>
      </td></tr>
      <tr><td style="padding:30px 28px;">
        <h1 style="margin:0 0 18px;font-size:24px;line-height:1.25;color:${NAVY};">${escapeHtml(title)}</h1>
        ${content}
      </td></tr>
      <tr><td style="padding:18px 28px;background:#f5f7fa;border-top:1px solid #e3e8ef;">
        <p style="margin:0;font-size:12px;line-height:1.6;color:#647386;">CMT · Chama, Zambia<br>Please do not share verification or password-reset codes with anyone.</p>
      </td></tr>
    </table>
  </td></tr></table>
</body></html>`;
}

function detailsHtml(details = []) {
  if (!details.length) return "";
  const rows = details.map(([label, value]) => `<tr>
    <td style="padding:9px 0;border-bottom:1px solid #edf1f5;color:#647386;font-size:14px;vertical-align:top;">${escapeHtml(label)}</td>
    <td align="right" style="padding:9px 0;border-bottom:1px solid #edf1f5;color:${NAVY};font-size:14px;font-weight:700;vertical-align:top;">${escapeHtml(value)}</td>
  </tr>`).join("");
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:20px 0;">${rows}</table>`;
}

function otpEmail({ code, purpose = "email_verification", name = "" }) {
  const isReset = purpose === "password_reset";
  const isLogin = purpose === "email_login";
  const title = isReset ? "Reset your CMT password" : isLogin ? "Sign in to CMT" : "Verify your CMT email";
  const instruction = isReset
    ? "Use this six-digit code to choose a new password."
    : isLogin ? "Use this six-digit code to finish signing in."
    : "Use this six-digit code to verify your email address.";
  const greeting = name ? `Hello ${name},` : "Hello,";
  const content = `<p style="margin:0 0 16px;font-size:16px;line-height:1.6;">${escapeHtml(greeting)}</p>
    <p style="margin:0 0 22px;font-size:16px;line-height:1.6;">${escapeHtml(instruction)}</p>
    <div style="margin:24px 0;padding:20px;text-align:center;background:#fff4e9;border:1px solid #f7c79f;border-radius:12px;">
      <div style="font-size:12px;font-weight:700;letter-spacing:1px;color:#647386;text-transform:uppercase;">Your CMT code</div>
      <div style="margin-top:8px;font-size:38px;line-height:1.2;font-weight:800;letter-spacing:8px;color:${NAVY};">${escapeHtml(code)}</div>
    </div>
    <p style="margin:0;font-size:14px;line-height:1.6;color:#647386;">This code expires in <strong style="color:${NAVY};">10 minutes</strong>. For your security, CMT will never ask you to share it.</p>`;
  const text = `${greeting}\n\n${instruction}\n\nYour CMT code: ${code}\n\nThis code expires in 10 minutes. Do not share it with anyone.`;
  return { subject: `${title} — CMT security code`, html: layout({ title, preheader: instruction, content }), text };
}

function transactionalEmail({ title, message, greeting = "Hello,", details = [] }) {
  const content = `<p style="margin:0 0 16px;font-size:16px;line-height:1.6;">${escapeHtml(greeting)}</p>
    <p style="margin:0;font-size:16px;line-height:1.6;">${escapeHtml(message)}</p>
    ${detailsHtml(details)}`;
  const textDetails = details.map(([label, value]) => `${label}: ${value}`).join("\n");
  return { subject: title, html: layout({ title, preheader: message, content }), text: `${greeting}\n\n${message}${textDetails ? `\n\n${textDetails}` : ""}\n\nCMT — Every Ride. One Platform.` };
}

function receiptEmail({ reference, amount, status = "approved", method = "", kind = "Trip", date = "" }) {
  const title = `CMT ${kind} receipt`;
  const details = [
    ["Reference", reference || "—"],
    ["Receipt type", kind],
    ["Amount", money(amount)],
    ["Payment status", String(status || "approved").replaceAll("_", " ")],
    ...(method ? [["Payment method", String(method).replaceAll("_", " ")]] : []),
    ...(date ? [["Date", date]] : []),
  ];
  return transactionalEmail({
    title,
    greeting: "Hello,",
    message: `Your CMT ${String(kind).toLowerCase()} receipt is ready. Keep this email for your records.`,
    details,
  });
}

module.exports = { escapeHtml, money, layout, otpEmail, transactionalEmail, receiptEmail };
