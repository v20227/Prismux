import { describe, expect, it } from "vite-plus/test";
import {
  RUNTIME_MODE_BOUNDARIES,
  boundaryDispositionForCapability,
  classifyToolOperationCapability,
  isRuntimeModeWithinCeiling,
  isStructuredToolReadOnly,
  parseStructuredToolApprovalPayload,
  permissionModeRank,
  resolveChildPermissionMode,
} from "./permissionPolicy.ts";

describe("permissionPolicy — unified declarative permission model", () => {
  it("defines monotonic ranks and explicit non-hardcoded capability boundaries for all 4 runtime modes", () => {
    expect(permissionModeRank("approval-required")).toBeLessThan(
      permissionModeRank("auto-accept-edits"),
    );
    expect(permissionModeRank("auto-accept-edits")).toBeLessThan(permissionModeRank("auto"));
    expect(permissionModeRank("auto")).toBeLessThan(permissionModeRank("full-access"));

    expect(RUNTIME_MODE_BOUNDARIES["approval-required"]).toEqual({
      mode: "approval-required",
      rank: 0,
      readObserve: "allow",
      workspaceEdit: "ask",
      shellExecute: "ask",
      externalMutation: "ask",
      claudeEquivalent: "default",
      codexEquivalent: "untrusted + readOnly",
    });
    expect(RUNTIME_MODE_BOUNDARIES["auto-accept-edits"]).toMatchObject({
      readObserve: "allow",
      workspaceEdit: "allow",
      shellExecute: "ask",
      externalMutation: "ask",
      claudeEquivalent: "acceptEdits",
    });
    expect(RUNTIME_MODE_BOUNDARIES.auto).toMatchObject({
      readObserve: "allow",
      workspaceEdit: "allow",
      shellExecute: "review",
      externalMutation: "review",
      claudeEquivalent: "auto",
    });
    expect(RUNTIME_MODE_BOUNDARIES["full-access"]).toMatchObject({
      readObserve: "allow",
      workspaceEdit: "allow",
      shellExecute: "allow",
      externalMutation: "allow",
      claudeEquivalent: "bypassPermissions",
    });
  });

  it("inherits parent runtimeMode for BTW and subagents while strictly clamping to parent & org ceilings", () => {
    // Inherit full-access when parent is full-access
    expect(
      resolveChildPermissionMode({
        parentRuntimeMode: "full-access",
      }),
    ).toBe("full-access");

    // Inherit auto-accept-edits when parent is auto-accept-edits
    expect(
      resolveChildPermissionMode({
        parentRuntimeMode: "auto-accept-edits",
      }),
    ).toBe("auto-accept-edits");

    // Fallback safely to approval-required when parent mode is omitted
    expect(resolveChildPermissionMode({})).toBe("approval-required");

    // Child can narrow down below parent ceiling, NEVER escalate above parent ceiling
    expect(
      resolveChildPermissionMode({
        parentRuntimeMode: "full-access",
        requestedRuntimeMode: "auto-accept-edits",
      }),
    ).toBe("auto-accept-edits");
    expect(
      resolveChildPermissionMode({
        parentRuntimeMode: "approval-required",
        requestedRuntimeMode: "full-access",
      }),
    ).toBe("approval-required");
    expect(
      resolveChildPermissionMode({
        parentRuntimeMode: "auto-accept-edits",
        requestedRuntimeMode: "full-access",
      }),
    ).toBe("auto-accept-edits");

    // Organization ceiling overrides parent mode
    expect(
      resolveChildPermissionMode({
        parentRuntimeMode: "full-access",
        orgCeiling: "auto-accept-edits",
      }),
    ).toBe("auto-accept-edits");

    // Steps down cleanly when the child provider does not support the inherited mode
    expect(
      resolveChildPermissionMode({
        parentRuntimeMode: "auto",
        supportedRuntimeModes: ["approval-required", "auto-accept-edits", "full-access"],
      }),
    ).toBe("auto-accept-edits");

    expect(isRuntimeModeWithinCeiling("approval-required", "full-access")).toBe(true);
    expect(isRuntimeModeWithinCeiling("full-access", "full-access")).toBe(true);
    expect(isRuntimeModeWithinCeiling("full-access", "auto-accept-edits")).toBe(false);
  });

  it("parses structured JSON tool payloads and classifies read-only vs mutating tools semantically", () => {
    const readPayload = parseStructuredToolApprovalPayload(
      JSON.stringify({
        arguments: { limit: 5, threadId: "2de7491f-24c5-4aa4-8c58-b4b14754b5b2" },
        tool: "prismux_thread_read",
      }),
    );
    expect(readPayload).toEqual({
      toolName: "prismux_thread_read",
      argumentsObject: { limit: 5, threadId: "2de7491f-24c5-4aa4-8c58-b4b14754b5b2" },
      action: null,
    });
    expect(isStructuredToolReadOnly({ toolName: readPayload!.toolName })).toBe(true);
    expect(
      classifyToolOperationCapability({
        kind: "other",
        rawInput: {
          tool: "prismux_thread_read",
          arguments: { limit: 5, threadId: "2de7491f-24c5-4aa4-8c58-b4b14754b5b2" },
        },
      }),
    ).toMatchObject({
      capability: "read_observe",
      isStructuredMcpTool: true,
    });
    expect(boundaryDispositionForCapability("approval-required", "read_observe")).toBe("allow");

    // Other read-only verbs across MCP / ACP tools
    for (const toolName of [
      "mcp_prismux_project_list",
      "get_file_outline",
      "search_code",
      "inspect_thread_status",
      "query_docs",
    ]) {
      expect(isStructuredToolReadOnly({ toolName }), toolName).toBe(true);
      expect(classifyToolOperationCapability({ toolName }).capability, toolName).toBe(
        "read_observe",
      );
    }

    // Read-only action argument inside generic dispatch tool
    expect(
      isStructuredToolReadOnly({
        toolName: "mcp_prismux_prismux_project",
        action: "list",
      }),
    ).toBe(true);
    expect(
      isStructuredToolReadOnly({
        toolName: "mcp_prismux_prismux_project",
        action: "delete",
      }),
    ).toBe(false);

    // Mutating MCP tools never auto-classify as read_observe
    expect(isStructuredToolReadOnly({ toolName: "prismux_thread_send" })).toBe(false);
    expect(
      classifyToolOperationCapability({
        kind: "other",
        rawInput: {
          tool: "prismux_thread_send",
          arguments: { text: "hello" },
        },
      }).capability,
    ).toBe("external_mutation");
    expect(boundaryDispositionForCapability("approval-required", "external_mutation")).toBe("ask");
    expect(boundaryDispositionForCapability("auto", "external_mutation")).toBe("review");
    expect(boundaryDispositionForCapability("full-access", "external_mutation")).toBe("allow");

    // Shell commands classify as shell_execute
    expect(
      classifyToolOperationCapability({
        kind: "execute",
        detail: "pnpm test",
      }).capability,
    ).toBe("shell_execute");
    expect(boundaryDispositionForCapability("auto-accept-edits", "workspace_edit")).toBe("allow");
    expect(boundaryDispositionForCapability("auto-accept-edits", "shell_execute")).toBe("ask");
  });
});
