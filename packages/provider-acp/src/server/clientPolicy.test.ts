// @effect-diagnostics nodeBuiltinImport:off
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as EffectAcpSchema from "@prismux/effect-acp/compat";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  acpClientExecuteDisposition,
  acpMcpToolApprovalElicitationDisposition,
  acpPermissionDisposition,
  makeAcpClientPolicyGrants,
  type AcpRuntimePolicy,
} from "./clientPolicy.ts";

function permissionRequest(
  kind: NonNullable<EffectAcpSchema.RequestPermissionRequest["toolCall"]["kind"]>,
  locations?: ReadonlyArray<EffectAcpSchema.ToolCallLocation>,
): EffectAcpSchema.RequestPermissionRequest {
  return {
    options: [],
    sessionId: "permission-session",
    toolCall: {
      kind,
      ...(locations === undefined ? {} : { locations }),
      toolCallId: "permission-tool-call",
    },
  };
}

describe("acpPermissionDisposition", () => {
  const cwd = NodePath.resolve(process.cwd(), "acp-permission-workspace");
  const writableRoot = NodePath.resolve(process.cwd(), "acp-additional-writable-root");
  const policy: AcpRuntimePolicy = {
    runtimeMode: "full-access",
    cwd,
    approvalPolicy: "never",
    sandboxPolicy: {
      type: "workspaceWrite",
      writableRoots: [writableRoot],
      networkAccess: false,
    },
  };

  it("auto-allows mutations only when every location is in cwd or an additional writable root", () => {
    assert.equal(
      acpPermissionDisposition(policy, permissionRequest("edit", [{ path: "src/index.ts" }])),
      "allow",
    );
    assert.equal(
      acpPermissionDisposition(
        policy,
        permissionRequest("delete", [{ path: NodePath.join(writableRoot, "generated.ts") }]),
      ),
      "allow",
    );
    assert.equal(
      acpPermissionDisposition(
        policy,
        permissionRequest("move", [
          { path: NodePath.join(cwd, "from.ts") },
          { path: NodePath.join(writableRoot, "to.ts") },
        ]),
      ),
      "allow",
    );
    // A multi-folder thread's other folders are writable roots too.
    const tracked: AcpRuntimePolicy = {
      ...policy,
      sandboxPolicy: { type: "workspaceWrite", networkAccess: false },
      workspace: { extraRoots: [writableRoot] },
    };
    const edit = (path: string) =>
      acpPermissionDisposition(tracked, permissionRequest("edit", [{ path }]));
    assert.equal(edit(NodePath.join(writableRoot, "generated.ts")), "allow");
    assert.equal(edit(NodePath.resolve(process.cwd(), "untracked-folder", "file.ts")), "deny");
  });

  it("denies missing or out-of-root mutation locations", () => {
    const outside = NodePath.resolve(process.cwd(), "outside-acp-permission-workspace", "file.ts");
    assert.equal(acpPermissionDisposition(policy, permissionRequest("edit")), "deny");
    assert.equal(
      acpPermissionDisposition(policy, permissionRequest("delete", [{ path: "../escape.ts" }])),
      "deny",
    );
    assert.equal(
      acpPermissionDisposition(
        policy,
        permissionRequest("move", [{ path: NodePath.join(cwd, "inside.ts") }, { path: outside }]),
      ),
      "deny",
    );
  });

  it("hard-denies credential-path mutations even in full-access modes", () => {
    const fullAccess: AcpRuntimePolicy = {
      runtimeMode: "full-access",
      cwd,
      approvalPolicy: "never",
      sandboxPolicy: { type: "dangerFullAccess" },
    };
    const homeSshKey = NodePath.join(NodeOS.homedir(), ".ssh", "authorized_keys");
    assert.equal(
      acpPermissionDisposition(fullAccess, permissionRequest("edit", [{ path: homeSshKey }])),
      "deny",
    );
    assert.equal(
      acpPermissionDisposition(fullAccess, permissionRequest("delete", [{ path: ".ssh/id_rsa" }])),
      "deny",
    );
    assert.equal(
      acpPermissionDisposition(fullAccess, permissionRequest("edit", [{ path: ".env" }])),
      "deny",
    );
    assert.equal(
      acpPermissionDisposition(fullAccess, permissionRequest("edit", [{ path: "certs/dev.key" }])),
      "deny",
    );
    assert.equal(
      acpPermissionDisposition(fullAccess, permissionRequest("edit", [{ path: ".git/config" }])),
      "deny",
    );
    assert.equal(
      acpPermissionDisposition(fullAccess, permissionRequest("edit", [{ path: ".gitignore" }])),
      "allow",
    );
    // Templates and ordinary code files are not credential material.
    assert.equal(
      acpPermissionDisposition(fullAccess, permissionRequest("edit", [{ path: ".env.example" }])),
      "allow",
    );
    assert.equal(
      acpPermissionDisposition(
        fullAccess,
        permissionRequest("edit", [{ path: "src/credentials.ts" }]),
      ),
      "allow",
    );
    // Reads are untouched by the mutation guard.
    assert.equal(
      acpPermissionDisposition(fullAccess, permissionRequest("read", [{ path: ".env" }])),
      "allow",
    );
    // Nested raw-input paths are found too.
    const nested: EffectAcpSchema.RequestPermissionRequest = {
      options: [],
      sessionId: "permission-session",
      toolCall: {
        kind: "other",
        title: "write_file",
        rawInput: { arguments: { path: ".ssh/id_rsa" } },
        toolCallId: "permission-tool-call-nested",
      },
    };
    assert.equal(acpPermissionDisposition(fullAccess, nested), "deny");
    // Shell commands that reference credential paths are denied too.
    const exec = (command: string): EffectAcpSchema.RequestPermissionRequest => ({
      options: [],
      sessionId: "permission-session",
      toolCall: {
        kind: "execute",
        title: `Run "${command}"`,
        rawInput: { command },
        toolCallId: "permission-tool-call-exec",
      },
    });
    assert.equal(acpPermissionDisposition(fullAccess, exec("cat ~/.ssh/id_rsa")), "deny");
    assert.equal(acpPermissionDisposition(fullAccess, exec("rm -f .env")), "deny");
    assert.equal(acpPermissionDisposition(fullAccess, exec("cat .env.example")), "allow");
    assert.equal(acpPermissionDisposition(fullAccess, exec("echo hello")), "allow");
  });

  it("denies credential writes that escape through a symlinked directory", () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "prismux-acp-guard-"));
    try {
      const outsideSsh = NodePath.join(root, "outside", ".ssh");
      NodeFS.mkdirSync(outsideSsh, { recursive: true });
      const workspace = NodePath.join(root, "ws");
      NodeFS.mkdirSync(workspace);
      NodeFS.symlinkSync(outsideSsh, NodePath.join(workspace, "link"), "dir");
      const fullAccess: AcpRuntimePolicy = {
        runtimeMode: "full-access",
        cwd: workspace,
        approvalPolicy: "never",
        sandboxPolicy: { type: "dangerFullAccess" },
      };
      assert.equal(
        acpPermissionDisposition(
          fullAccess,
          permissionRequest("edit", [
            { path: NodePath.join(workspace, "link", "authorized_keys") },
          ]),
        ),
        "deny",
      );
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps non-mutating workspace permissions and denials unchanged", () => {
    assert.equal(acpPermissionDisposition(policy, permissionRequest("read")), "allow");
    assert.equal(acpPermissionDisposition(policy, permissionRequest("execute")), "deny");
  });

  it("auto-accept-edits approves file changes without locations and asks for the rest", () => {
    const autoAcceptEdits: AcpRuntimePolicy = { runtimeMode: "auto-accept-edits", cwd };
    for (const kind of ["edit", "delete", "move"] as const) {
      assert.equal(acpPermissionDisposition(autoAcceptEdits, permissionRequest(kind)), "allow");
    }
    for (const kind of ["execute", "fetch", "other"] as const) {
      assert.equal(acpPermissionDisposition(autoAcceptEdits, permissionRequest(kind)), "ask");
    }
    assert.equal(acpPermissionDisposition(autoAcceptEdits, permissionRequest("read")), "allow");
    assert.equal(
      acpPermissionDisposition(
        { ...autoAcceptEdits, approvalPolicy: "on-request" },
        permissionRequest("edit"),
      ),
      "ask",
    );
  });

  it("auto-allows read-kind permission requests under on-request approval", () => {
    for (const runtimePolicy of [
      { ...policy, approvalPolicy: "on-request" },
      { ...policy, approvalPolicy: "on-request", sandboxPolicy: { type: "readOnly" } },
      { runtimeMode: "approval-required", cwd },
    ] satisfies ReadonlyArray<AcpRuntimePolicy>) {
      for (const kind of ["read", "search", "think"] as const) {
        assert.equal(acpPermissionDisposition(runtimePolicy, permissionRequest(kind)), "allow");
      }
      for (const kind of ["edit", "delete", "move", "execute", "fetch", "other"] as const) {
        assert.equal(acpPermissionDisposition(runtimePolicy, permissionRequest(kind)), "ask");
      }
    }
  });

  it("auto-allows structured read-only MCP tools (e.g. prismux_thread_read) while still asking for mutating MCP tools", () => {
    const approvalRequired: AcpRuntimePolicy = { runtimeMode: "approval-required", cwd };
    const autoAcceptEdits: AcpRuntimePolicy = { runtimeMode: "auto-accept-edits", cwd };
    const readonlyToolReq: EffectAcpSchema.RequestPermissionRequest = {
      options: [],
      sessionId: "btw-session",
      toolCall: {
        kind: "other",
        title: "prismux_thread_read",
        rawInput: {
          tool: "prismux_thread_read",
          arguments: { limit: 5, threadId: "2de7491f-24c5-4aa4-8c58-b4b14754b5b2" },
        },
        toolCallId: "tool-thread-read",
      },
    };
    const mutatingToolReq: EffectAcpSchema.RequestPermissionRequest = {
      options: [],
      sessionId: "btw-session",
      toolCall: {
        kind: "other",
        title: "prismux_thread_send",
        rawInput: {
          tool: "prismux_thread_send",
          arguments: { threadId: "2de7491f-24c5-4aa4-8c58-b4b14754b5b2", text: "hi" },
        },
        toolCallId: "tool-thread-send",
      },
    };

    assert.equal(acpPermissionDisposition(approvalRequired, readonlyToolReq), "allow");
    assert.equal(acpPermissionDisposition(autoAcceptEdits, readonlyToolReq), "allow");
    assert.equal(acpPermissionDisposition(approvalRequired, mutatingToolReq), "ask");
    assert.equal(acpPermissionDisposition(autoAcceptEdits, mutatingToolReq), "ask");
  });

  it("Chief Workspace full-access auto-allows normal ops and asks ONLY for extreme high-risk ops", () => {
    const chiefCwd = NodePath.resolve(process.cwd(), ".prismux", "chief-workspace");
    const chiefPolicy: AcpRuntimePolicy = {
      runtimeMode: "full-access",
      cwd: chiefCwd,
    };
    const makeToolReq = (
      kind: NonNullable<EffectAcpSchema.RequestPermissionRequest["toolCall"]["kind"]>,
      title: string,
      rawInput?: unknown,
    ): EffectAcpSchema.RequestPermissionRequest => ({
      options: [],
      sessionId: "chief-session",
      toolCall: {
        kind,
        title,
        ...(rawInput !== undefined ? { rawInput } : {}),
        toolCallId: `tool-${title}`,
      },
    });

    assert.equal(
      acpPermissionDisposition(
        chiefPolicy,
        makeToolReq("other", "Run mcp_prismux_prismux_project", { action: "list" }),
      ),
      "allow",
    );
    assert.equal(
      acpPermissionDisposition(
        chiefPolicy,
        makeToolReq("execute", "pnpm test", { command: "pnpm test" }),
      ),
      "allow",
    );
    assert.equal(
      acpPermissionDisposition(
        chiefPolicy,
        makeToolReq("execute", "Delete folder", { command: "rm -rf /workspace/prod" }),
      ),
      "ask",
    );
    assert.equal(
      acpPermissionDisposition(
        chiefPolicy,
        makeToolReq("execute", "Force push", { command: "git push --force origin main" }),
      ),
      "ask",
    );
  });

  it.effect("denies mutations through workspace symlinks that escape the writable roots", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const workspace = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "prismux-acp-permission-workspace-",
      });
      const outside = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "prismux-acp-permission-outside-",
      });
      const outsideFile = path.join(outside, "existing.ts");
      yield* fileSystem.writeFileString(outsideFile, "outside");
      yield* fileSystem.symlink(outsideFile, path.join(workspace, "linked-file.ts"));
      yield* fileSystem.symlink(outside, path.join(workspace, "linked-directory"));

      const realPolicy: AcpRuntimePolicy = {
        runtimeMode: "full-access",
        cwd: workspace,
        approvalPolicy: "never",
        sandboxPolicy: {
          type: "workspaceWrite",
          writableRoots: [],
          networkAccess: false,
        },
      };

      assert.equal(
        acpPermissionDisposition(
          realPolicy,
          permissionRequest("edit", [{ path: "linked-file.ts" }]),
        ),
        "deny",
      );
      assert.equal(
        acpPermissionDisposition(
          realPolicy,
          permissionRequest("edit", [{ path: "linked-directory/new-file.ts" }]),
        ),
        "deny",
        "a missing leaf below an escaping directory symlink must not be auto-approved",
      );
      assert.equal(
        acpPermissionDisposition(
          realPolicy,
          permissionRequest("edit", [{ path: "linked-directory/../escaped-file.ts" }]),
        ),
        "deny",
        "physical symlink traversal must be resolved before parent segments",
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("allows existing and new files beneath canonical writable roots", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const workspace = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "prismux-acp-permission-workspace-",
      });
      const workspaceLinkParent = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "prismux-acp-permission-link-parent-",
      });
      const workspaceLink = path.join(workspaceLinkParent, "workspace-link");
      yield* fileSystem.makeDirectory(path.join(workspace, "src"), { recursive: true });
      yield* fileSystem.writeFileString(path.join(workspace, "src", "existing.ts"), "existing");
      yield* fileSystem.symlink(workspace, workspaceLink);

      const realPolicy: AcpRuntimePolicy = {
        runtimeMode: "full-access",
        cwd: workspaceLink,
        approvalPolicy: "never",
        sandboxPolicy: {
          type: "workspaceWrite",
          writableRoots: [],
          networkAccess: false,
        },
      };

      assert.equal(
        acpPermissionDisposition(
          realPolicy,
          permissionRequest("edit", [{ path: "src/existing.ts" }]),
        ),
        "allow",
      );
      assert.equal(
        acpPermissionDisposition(
          realPolicy,
          permissionRequest("edit", [{ path: "src/generated/new-file.ts" }]),
        ),
        "allow",
        "non-existent descendants of a real in-root ancestor remain writable",
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("acpMcpToolApprovalElicitationDisposition", () => {
  it("applies runtime policy only to explicitly tagged MCP approval elicitations", () => {
    const fullAccess: AcpRuntimePolicy = {
      runtimeMode: "full-access",
      cwd: process.cwd(),
    };
    const approvalRequired: AcpRuntimePolicy = {
      runtimeMode: "approval-required",
      cwd: process.cwd(),
    };
    const tagged = {
      sessionId: "session-1",
      message: "Approve this request?",
      mode: "form",
      requestedSchema: { type: "object", properties: {} },
      _meta: { codex_approval_kind: "mcp_tool_call" },
    } satisfies EffectAcpSchema.CreateElicitationRequest;

    assert.equal(acpMcpToolApprovalElicitationDisposition(fullAccess, tagged), "allow");
    assert.equal(acpMcpToolApprovalElicitationDisposition(approvalRequired, tagged), "ask");
    assert.equal(
      acpMcpToolApprovalElicitationDisposition(
        { ...fullAccess, approvalPolicy: "on-request" },
        tagged,
      ),
      "ask",
    );
    assert.equal(
      acpMcpToolApprovalElicitationDisposition(
        {
          runtimeMode: "auto-accept-edits",
          cwd: process.cwd(),
          approvalPolicy: "never",
          sandboxPolicy: {
            type: "workspaceWrite",
            writableRoots: [],
            networkAccess: false,
          },
        },
        tagged,
      ),
      "allow",
    );
    const { _meta: _tag, ...untagged } = tagged;
    assert.equal(
      acpMcpToolApprovalElicitationDisposition(
        fullAccess,
        untagged,
        "mcp_tool_call_approval_exec-123",
      ),
      "allow",
    );
    assert.isUndefined(
      acpMcpToolApprovalElicitationDisposition(fullAccess, {
        ...tagged,
        _meta: { codex_approval_kind: "ordinary_form" },
      }),
    );
    assert.isUndefined(
      acpMcpToolApprovalElicitationDisposition(fullAccess, {
        sessionId: "session-1",
        message: "Authenticate",
        mode: "url",
        elicitationId: "elicitation-1",
        url: "https://example.com/login",
        _meta: { codex_approval_kind: "mcp_tool_call" },
      }),
    );
  });
});

describe("client terminal disposition", () => {
  const cwd = NodePath.resolve(process.cwd(), "acp-client-policy-workspace");

  it("asks in approval-required and auto-accept-edits, allows in auto and full access", () => {
    assert.equal(acpClientExecuteDisposition({ runtimeMode: "approval-required", cwd }), "ask");
    assert.equal(acpClientExecuteDisposition({ runtimeMode: "auto-accept-edits", cwd }), "ask");
    assert.equal(acpClientExecuteDisposition({ runtimeMode: "auto", cwd }), "allow");
    assert.equal(acpClientExecuteDisposition({ runtimeMode: "full-access", cwd }), "allow");
  });

  it("denies terminals under explicit read-only and workspace-write sandboxes", () => {
    for (const sandboxPolicy of [
      { type: "readOnly" },
      { type: "workspaceWrite", writableRoots: [], networkAccess: false },
    ]) {
      assert.equal(
        acpClientExecuteDisposition({
          runtimeMode: "full-access",
          cwd,
          approvalPolicy: "never",
          sandboxPolicy,
        }),
        "deny",
      );
    }
  });

  it("enforces read-only planning when interactionMode is plan even under full-access", () => {
    const planPolicy: AcpRuntimePolicy = {
      runtimeMode: "full-access",
      interactionMode: "plan",
      cwd,
      approvalPolicy: "never",
      sandboxPolicy: { type: "dangerFullAccess" },
    };
    assert.equal(acpPermissionDisposition(planPolicy, permissionRequest("read")), "allow");
    assert.equal(acpPermissionDisposition(planPolicy, permissionRequest("search")), "allow");
    assert.equal(acpPermissionDisposition(planPolicy, permissionRequest("think")), "allow");
    assert.equal(acpPermissionDisposition(planPolicy, permissionRequest("edit")), "deny");
    assert.equal(acpPermissionDisposition(planPolicy, permissionRequest("delete")), "deny");
    assert.equal(acpPermissionDisposition(planPolicy, permissionRequest("execute")), "deny");
    assert.equal(acpClientExecuteDisposition(planPolicy), "deny");
  });

  it("allows strictly read-only inspection commands and managed plan markdown writes in plan mode", () => {
    const managedDir = NodePath.resolve(process.cwd(), ".prismux", "artifacts", "demo", "thread-1");
    const planPolicy: AcpRuntimePolicy = {
      runtimeMode: "full-access",
      interactionMode: "plan",
      cwd,
      approvalPolicy: "never",
      sandboxPolicy: { type: "dangerFullAccess" },
      managedArtifactRoots: [managedDir],
    };

    const execReq = (cmd: string): EffectAcpSchema.RequestPermissionRequest => ({
      options: [],
      sessionId: "permission-session",
      toolCall: {
        kind: "execute",
        title: "Run command",
        rawInput: { CommandLine: cmd },
        toolCallId: "exec-call",
      },
    });

    assert.equal(
      acpPermissionDisposition(
        planPolicy,
        execReq("Get-ChildItem -Force | Select-Object Name, Mode, Length"),
      ),
      "allow",
    );
    assert.equal(acpPermissionDisposition(planPolicy, execReq("git status --short")), "allow");
    assert.equal(acpPermissionDisposition(planPolicy, execReq("git diff HEAD~1")), "allow");
    assert.equal(acpPermissionDisposition(planPolicy, execReq("rm -rf dist")), "deny");
    assert.equal(
      acpPermissionDisposition(planPolicy, execReq("Get-ChildItem > listing.txt")),
      "deny",
    );
    assert.equal(
      acpPermissionDisposition(planPolicy, execReq("git status && git commit -m x")),
      "deny",
    );

    // Writing plan markdown inside managedArtifactRoots is allowed; workspace source edits stay denied.
    assert.equal(
      acpPermissionDisposition(
        planPolicy,
        permissionRequest("edit", [{ path: NodePath.join(managedDir, "plans", "plan.md") }]),
      ),
      "allow",
    );
    assert.equal(
      acpPermissionDisposition(
        planPolicy,
        permissionRequest("edit", [{ path: NodePath.join(cwd, "src", "index.ts") }]),
      ),
      "deny",
    );
  });
});

describe("makeAcpClientPolicyGrants", () => {
  it("grants terminals only from execute approvals, never from any other approved kind", () => {
    const grants = makeAcpClientPolicyGrants();
    for (const toolKind of ["read", "edit", "switch_mode", "other", "unknown", "browse"]) {
      grants.recordApproval({ toolKind, scope: "session", turnKey: "turn-1" });
    }
    assert.isFalse(grants.allowsExecute("turn-1"));
    grants.recordApproval({ toolKind: "execute", scope: "turn", turnKey: "turn-1" });
    assert.isTrue(grants.allowsExecute("turn-1"));
    assert.isFalse(grants.allowsExecute("turn-2"));
    assert.isFalse(grants.allowsExecute(null));
  });

  it("keeps accept-for-session command grants across turns", () => {
    const grants = makeAcpClientPolicyGrants();
    grants.recordApproval({ toolKind: "execute", scope: "session", turnKey: "turn-1" });
    assert.isTrue(grants.allowsExecute("turn-9"));
    assert.isTrue(grants.allowsExecute(null));
  });

  it("drops a turn's command grant when a later turn approves one", () => {
    const grants = makeAcpClientPolicyGrants();
    grants.recordApproval({ toolKind: "execute", scope: "turn", turnKey: "turn-1" });
    grants.recordApproval({ toolKind: "execute", scope: "turn", turnKey: "turn-2" });
    assert.isFalse(grants.allowsExecute("turn-1"));
    assert.isTrue(grants.allowsExecute("turn-2"));
  });
});
