// Mail preset metadata and Agent-Mail CLI output parsing, extracted from
// OvernightRoutes.ts. Pure functions and constants only; no Effect/runtime services.

export type OvernightEmailProvider = "imap_smtp" | "gmail_oauth2" | "agent_mail";

export type OvernightNeteaseDomain = "163.com" | "126.com" | "yeah.net";

export type OvernightCanonicalMailPresetId =
  | "gmail"
  | "qq"
  | "agent_mail"
  | "outlook"
  | "netease"
  | "custom";
/** Includes legacy `"163"` and `"126"` aliases for backwards-compatible persistence. */

export type OvernightMailPresetId = OvernightCanonicalMailPresetId | "163" | "126";

export type OvernightAgentMailAction = "status" | "install" | "login";

export interface OvernightMailPresetSpec {
  readonly id: OvernightCanonicalMailPresetId;
  readonly label: string;
  readonly imapHost: string;
  readonly imapPort: number;
  readonly imapSecure: boolean;
  readonly smtpHost: string;
  readonly smtpPort: number;
  readonly smtpSecure: boolean;
}

export const OVERNIGHT_MAIL_PRESET_ORDER: readonly OvernightCanonicalMailPresetId[] = [
  "gmail",
  "qq",
  "agent_mail",
  "outlook",
  "netease",
  "custom",
] as const;

export const NETEASE_MAIL_DOMAIN_HOSTS: Readonly<
  Record<
    OvernightNeteaseDomain,
    {
      readonly imapHost: string;
      readonly imapPort: number;
      readonly imapSecure: boolean;
      readonly smtpHost: string;
      readonly smtpPort: number;
      readonly smtpSecure: boolean;
    }
  >
> = {
  "163.com": {
    imapHost: "imap.163.com",
    imapPort: 993,
    imapSecure: true,
    smtpHost: "smtp.163.com",
    smtpPort: 465,
    smtpSecure: true,
  },
  "126.com": {
    imapHost: "imap.126.com",
    imapPort: 993,
    imapSecure: true,
    smtpHost: "smtp.126.com",
    smtpPort: 465,
    smtpSecure: true,
  },
  "yeah.net": {
    imapHost: "imap.yeah.net",
    imapPort: 993,
    imapSecure: true,
    smtpHost: "smtp.yeah.net",
    smtpPort: 465,
    smtpSecure: true,
  },
};

export const OVERNIGHT_MAIL_PRESETS: Readonly<
  Record<OvernightCanonicalMailPresetId, OvernightMailPresetSpec>
> = {
  gmail: {
    id: "gmail",
    label: "谷歌邮箱 (Gmail)",
    imapHost: "imap.gmail.com",
    imapPort: 993,
    imapSecure: true,
    smtpHost: "smtp.gmail.com",
    smtpPort: 465,
    smtpSecure: true,
  },
  qq: {
    id: "qq",
    label: "QQ 邮箱",
    imapHost: "imap.qq.com",
    imapPort: 993,
    imapSecure: true,
    smtpHost: "smtp.qq.com",
    smtpPort: 465,
    smtpSecure: true,
  },
  agent_mail: {
    id: "agent_mail",
    label: "Agent 邮箱",
    imapHost: "",
    imapPort: 993,
    imapSecure: true,
    smtpHost: "",
    smtpPort: 465,
    smtpSecure: true,
  },
  outlook: {
    id: "outlook",
    label: "Outlook / Exchange",
    imapHost: "outlook.office365.com",
    imapPort: 993,
    imapSecure: true,
    smtpHost: "smtp.office365.com",
    smtpPort: 587,
    smtpSecure: false,
  },
  netease: {
    id: "netease",
    label: "网易邮箱（163 / 126）",
    imapHost: "imap.163.com",
    imapPort: 993,
    imapSecure: true,
    smtpHost: "smtp.163.com",
    smtpPort: 465,
    smtpSecure: true,
  },
  custom: {
    id: "custom",
    label: "自定义",
    imapHost: "",
    imapPort: 993,
    imapSecure: true,
    smtpHost: "",
    smtpPort: 465,
    smtpSecure: true,
  },
};

export function isOvernightEmailProvider(value: unknown): value is OvernightEmailProvider {
  return value === "imap_smtp" || value === "gmail_oauth2" || value === "agent_mail";
}

export function isOvernightAgentMailAction(value: unknown): value is OvernightAgentMailAction {
  return value === "status" || value === "install" || value === "login";
}

export function isOvernightMailPresetId(value: unknown): value is OvernightMailPresetId {
  return (
    value === "gmail" ||
    value === "qq" ||
    value === "agent_mail" ||
    value === "outlook" ||
    value === "netease" ||
    value === "163" ||
    value === "126" ||
    value === "custom"
  );
}

export function detectNeteaseDomainFromEmail(email: string): OvernightNeteaseDomain | null {
  const normalized = extractEmailAddress(email);
  if (normalized.endsWith("@126.com")) return "126.com";
  if (normalized.endsWith("@163.com")) return "163.com";
  if (normalized.endsWith("@yeah.net")) return "yeah.net";
  return null;
}

export function normalizeOvernightMailPresetId(
  value: unknown,
  fallback: OvernightCanonicalMailPresetId,
): OvernightCanonicalMailPresetId {
  if (value === "163" || value === "126" || value === "netease") {
    return "netease";
  }
  if (
    value === "gmail" ||
    value === "qq" ||
    value === "agent_mail" ||
    value === "outlook" ||
    value === "custom"
  ) {
    return value;
  }
  return fallback;
}

export function resolveOvernightMailPresetSpec(
  rawPreset: OvernightMailPresetId,
  email?: string,
): OvernightMailPresetSpec {
  const canonical = normalizeOvernightMailPresetId(rawPreset, "qq");
  if (canonical === "netease") {
    const emailDomain = email ? detectNeteaseDomainFromEmail(email) : null;
    const domain: OvernightNeteaseDomain =
      rawPreset === "126" ? "126.com" : (emailDomain ?? "163.com");
    const hosts = NETEASE_MAIL_DOMAIN_HOSTS[domain];
    return {
      ...OVERNIGHT_MAIL_PRESETS.netease,
      ...hosts,
    };
  }
  return OVERNIGHT_MAIL_PRESETS[canonical];
}

export const ANSI_ESCAPE_RE =
  /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;

export function stripAnsiEscapes(raw: string): string {
  return raw.replace(ANSI_ESCAPE_RE, "");
}

export function sanitizeAgentMailOutput(raw: string, maxLength = 1200): string {
  const cleaned = stripAnsiEscapes(raw)
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .replace(/(token|secret|password|authorization)(\s*[=:]\s*)([^\s"'&,;]+)/gi, "$1$2[REDACTED]")
    .trim();
  if (cleaned.length <= maxLength) {
    return cleaned;
  }
  return `${cleaned.slice(0, maxLength)}...`;
}

export function extractOpaqueOAuthUrl(rawOutput: string): string | null {
  const cleaned = stripAnsiEscapes(rawOutput);
  const match = /https:\/\/[^\s"'<>`\r\n\u0000-\u001f\u3000-\u303f\uff00-\uffef]+/.exec(cleaned);
  return match?.[0] ?? null;
}

export function findEmailInJsonValue(value: unknown, depth = 0): string | null {
  if (depth > 4 || value === null || value === undefined) return null;
  if (typeof value === "string") {
    const agentMatch = /([a-zA-Z0-9._%+-]+@agent\.qq\.com)/i.exec(value);
    if (agentMatch?.[1]) return agentMatch[1].toLowerCase();
    const genericMatch = /^([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})$/.exec(value.trim());
    return genericMatch?.[1]?.toLowerCase() ?? null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findEmailInJsonValue(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const priorityKeys = ["email", "address", "mail", "account", "user", "data", "aliases"];
    for (const key of priorityKeys) {
      if (key in record) {
        const found = findEmailInJsonValue(record[key], depth + 1);
        if (found) return found;
      }
    }
    for (const val of Object.values(record)) {
      const found = findEmailInJsonValue(val, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

export function extractJsonFromCliOutput(rawOutput: string): unknown | null {
  const cleaned = stripAnsiEscapes(rawOutput).trim();
  if (!cleaned) return null;
  try {
    return JSON.parse(cleaned) as unknown;
  } catch {
    // Strip trailing `tip: ...` or surrounding log lines and scan balanced JSON payload.
  }

  const firstObj = cleaned.indexOf("{");
  const firstArr = cleaned.indexOf("[");
  let start = -1;
  if (firstObj >= 0 && firstArr >= 0) {
    start = Math.min(firstObj, firstArr);
  } else {
    start = Math.max(firstObj, firstArr);
  }
  if (start < 0) return null;

  const openChar = cleaned[start];
  const closeChar = openChar === "{" ? "}" : "]";
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < cleaned.length; i += 1) {
    const ch = cleaned[i]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === openChar) {
      depth += 1;
    } else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) {
        const candidate = cleaned.slice(start, i + 1);
        try {
          return JSON.parse(candidate) as unknown;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

export function extractAgentMailVersion(rawOutput: string): string | null {
  const cleaned = stripAnsiEscapes(rawOutput).trim();
  if (!cleaned) return null;
  const match = /\bv?(\d+\.\d+\.\d+(?:[-+][A-Za-z0-9._-]+)?)\b/.exec(cleaned);
  return match?.[1] ?? null;
}

export interface AgentMailMeMetadata {
  email: string | null;
  scopes: string[];
  dailySendQuota: number | null;
}

export function parseAgentMailMeOutput(rawOutput: string): AgentMailMeMetadata {
  const parsed = extractJsonFromCliOutput(rawOutput);
  let email: string | null = null;
  let scopes: string[] = [];
  let dailySendQuota: number | null = null;

  if (isPlainRecord(parsed)) {
    const data = isPlainRecord(parsed["data"]) ? parsed["data"] : parsed;
    if (Array.isArray(data["aliases"])) {
      const aliases = data["aliases"].filter((entry): entry is Record<string, unknown> =>
        isPlainRecord(entry),
      );
      const primary = aliases.find((a) => a["is_primary"] === true) ?? aliases[0];
      if (primary && typeof primary["email"] === "string" && primary["email"].trim().length > 0) {
        email = primary["email"].trim().toLowerCase();
      }
    }
    if (!email) {
      email = findEmailInJsonValue(data);
    }
    if (Array.isArray(data["scopes"])) {
      scopes = data["scopes"]
        .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
        .map((s) => s.trim());
    }
    if (isPlainRecord(data["rate_limits"])) {
      const rawQuota = data["rate_limits"]["daily_send_quota"];
      if (typeof rawQuota === "number" && Number.isFinite(rawQuota)) {
        dailySendQuota = rawQuota;
      }
    } else if (
      typeof data["daily_send_quota"] === "number" &&
      Number.isFinite(data["daily_send_quota"])
    ) {
      dailySendQuota = data["daily_send_quota"];
    }
  }

  if (!email) {
    email = extractAgentMailAddress(rawOutput);
  }
  return { email, scopes, dailySendQuota };
}

export function extractAgentMailAddress(rawOutput: string): string | null {
  const cleaned = stripAnsiEscapes(rawOutput).trim();
  if (!cleaned) return null;

  const directAgent = /([a-zA-Z0-9._%+-]+@agent\.qq\.com)/i.exec(cleaned);
  if (directAgent?.[1]) {
    return directAgent[1].toLowerCase();
  }

  const parsed = extractJsonFromCliOutput(cleaned);
  if (parsed !== null) {
    const fromJson = findEmailInJsonValue(parsed);
    if (fromJson) return fromJson;
  }

  const fallbackEmail = /([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/.exec(cleaned);
  return fallbackEmail?.[1]?.toLowerCase() ?? null;
}

export function extractEmailAddress(raw: string): string {
  const angleMatch = /<([^<>]+)>/.exec(raw);
  return (angleMatch?.[1] ?? raw).trim().toLowerCase();
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
