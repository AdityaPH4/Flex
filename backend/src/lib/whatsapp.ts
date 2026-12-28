// WhatsApp Cloud API: sends a phone sign-in code with the approved template in WHATSAPP_TEMPLATE_NAME ({{1}} = code).
import { env } from "../env";

export async function sendWhatsAppCode(phone: string, code: string) {
  const { apiUrl, phoneNumberId, token, templateName, templateLanguage } = env.whatsapp;
  const res = await fetch(`${apiUrl}/${phoneNumberId}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to: `91${phone}`, // shortcut: Indian numbers only (phone10), add a country code if staff abroad need phone sign-in
      type: "template",
      template: {
        name: templateName,
        language: { code: templateLanguage },
        components: [{ type: "body", parameters: [{ type: "text", text: code }] }],
      },
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`WhatsApp answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
}
