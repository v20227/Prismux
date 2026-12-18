// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

const MAX_AUDIT_FILE_BYTES = 4 * 1024 * 1024;
const KEEP_TAIL_BYTES = 1 * 1024 * 1024;

export interface DeviceAuditEntry {
  readonly timestamp: string;
  readonly threadId: string;
  readonly hostId: string;
  readonly deviceId: string;
  readonly tool: string;
  readonly action: string;
  readonly root: boolean;
  readonly ok: boolean;
  readonly exitCode?: number | undefined;
  readonly blockedReason?: string | undefined;
  readonly durationMs: number;
  readonly summary: string;
}

export function deviceAuditLogPath(stateDir: string): string {
  return NodePath.join(stateDir, "device", "audit.jsonl");
}

/** Appends a structured JSONL audit event for device control calls with automatic size rotation. */
export async function appendDeviceAuditLog(
  stateDir: string,
  entry: DeviceAuditEntry,
): Promise<void> {
  const filePath = deviceAuditLogPath(stateDir);
  try {
    await NodeFSP.mkdir(NodePath.dirname(filePath), { recursive: true });
    try {
      const stat = await NodeFSP.stat(filePath);
      if (stat.size > MAX_AUDIT_FILE_BYTES) {
        const content = await NodeFSP.readFile(filePath, "utf8");
        const tail = content.slice(-KEEP_TAIL_BYTES);
        const firstNewline = tail.indexOf("\n");
        const trimmed = firstNewline >= 0 ? tail.slice(firstNewline + 1) : tail;
        await NodeFSP.writeFile(filePath, trimmed, "utf8");
      }
    } catch {
      // File does not exist yet.
    }
    await NodeFSP.appendFile(filePath, `${JSON.stringify(entry)}\n`, "utf8");
  } catch {
    // Audit logging must never crash live device tool execution.
  }
}
