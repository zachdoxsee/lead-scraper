/**
 * Who hosts a business's email, from its MX records: a free DNS lookup.
 * A domain with no mail server at all would bounce, so its addresses are
 * dropped. A lookup that fails for another reason (a timeout) answers
 * "other", so a flaky resolver never drops a lead.
 */
import { resolveMx } from "node:dns/promises";

export type MailHost = "google" | "microsoft" | "other" | "none";

export function classifyMx(hosts: string[]): MailHost {
  const h = hosts.map((x) => x.toLowerCase().replace(/\.$/, ""));
  if (!h.length) return "none";
  if (h.some((x) => /(^|\.)(google|googlemail)\.com$/.test(x))) return "google";
  if (h.some((x) => /protection\.outlook\.com$|(^|\.)outlook\.com$|(^|\.)hotmail\.com$/.test(x))) return "microsoft";
  return "other";
}

type Resolve = (domain: string) => Promise<{ exchange: string; priority: number }[]>;

export async function lookupMx(email: string, opts: { resolve?: Resolve; timeoutMs?: number } = {}): Promise<MailHost> {
  const domain = email.split("@")[1]?.trim().toLowerCase();
  if (!domain) return "none";
  const resolve = opts.resolve ?? resolveMx;
  let timer: NodeJS.Timeout | undefined;
  try {
    const records = await Promise.race([
      resolve(domain),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error("timeout"), { code: "ETIMEOUT" })), opts.timeoutMs ?? 4000);
      }),
    ]);
    return classifyMx([...records].sort((a, b) => a.priority - b.priority).map((r) => r.exchange));
  } catch (err) {
    const code = (err as { code?: string }).code;
    return code === "ENOTFOUND" || code === "ENODATA" ? "none" : "other";
  } finally {
    clearTimeout(timer);
  }
}
