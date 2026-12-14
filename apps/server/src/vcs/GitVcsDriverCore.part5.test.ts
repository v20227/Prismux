// @effect-diagnostics nodeBuiltinImport:off - realpathSync.native resolves Windows 8.3 short names, which the Effect realPath does not.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@prismux/core-shared/HostProcess";
import { assert, it, describe } from "@effect/vitest";
import { afterAll, vi } from "vite-plus/test";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as PlatformError from "effect/PlatformError";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as Tracer from "effect/Tracer";
import { ChildProcess, ChildProcessSpawner, CommandLine } from "effect/process";

import {
  DEFAULT_SERVER_SETTINGS,
  GitCommandError,
  ProjectId,
  ReviewDiffPreviewInput,
  VcsRef,
  VcsListRefsResult,
  type ReviewDiffFileContentsInput,
  type ReviewDiffPreviewResult,
  type WorktreeSubmodules,
} from "@prismux/core-contracts";
import { symlinksSupported } from "@prismux/core-shared/testing/symlinks";
import * as ServerConfig from "../config.ts";
import {
  createSharedConfigLockPool,
  isNonRepositoryGitStderr,
  makeGitVcsDriverCore,
  parseGitCheckoutProgressLine,
  splitNullSeparatedGitStdoutPaths,
  windowsLongPathConfigEnv,
} from "./GitVcsDriverCore.ts";
import { autoPullProjects } from "../serverRuntimeStartup.ts";
import * as GitVcsDriver from "./GitVcsDriver.ts";
import { VcsAutomaticFetchInterval } from "./VcsAutomaticFetchInterval.ts";
import { gitConfigEnv } from "./VcsProcess.ts";

const encodeGitCommandError = Schema.encodeEffect(Schema.fromJsonString(GitCommandError));
const decodeVcsRef = Schema.decodeUnknownSync(VcsRef);
const decodeVcsListRefsResult = Schema.decodeUnknownSync(VcsListRefsResult);

const layerServerConfig = ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-git-vcs-driver-test-",
});
const layerTest = GitVcsDriver.layer.pipe(
  Layer.provideMerge(layerServerConfig),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const makeNonRepositoryHandle = () =>
  ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(1),
    exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(128)),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    unref: Effect.succeed(Effect.void),
    stdin: Sink.drain,
    stdout: Stream.empty,
    stderr: Stream.encodeText(Stream.make("fatal: not a git repository")),
    all: Stream.empty,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });

const makeSuccessfulHandle = (stdout: string) =>
  ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(1),
    exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    unref: Effect.succeed(Effect.void),
    stdin: Sink.drain,
    stdout: Stream.encodeText(Stream.make(stdout)),
    stderr: Stream.empty,
    all: Stream.empty,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });

const makeFailedHandle = (stderr: string) =>
  ChildProcessSpawner.makeHandle({
    ...makeNonRepositoryHandle(),
    exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(1)),
    stderr: Stream.encodeText(Stream.make(stderr)),
  });

// Releases the lock as soon as a matching git command fails on it, before the driver retries.
const makeDriverReleasingLock = (
  matches: (args: ReadonlyArray<string>) => boolean,
  lockPath: string,
) =>
  Effect.gen(function* () {
    const failures = yield* Ref.make(0);
    const fileSystem = yield* FileSystem.FileSystem;
    const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
    const spawner = ChildProcessSpawner.make((command) =>
      Effect.gen(function* () {
        const handle = yield* delegate.spawn(command);
        if (!ChildProcess.isStandardCommand(command) || !matches(command.args.map(String)))
          return handle;
        return ChildProcessSpawner.makeHandle({
          ...handle,
          exitCode: handle.exitCode.pipe(
            Effect.tap((exitCode) =>
              exitCode === 0
                ? Effect.void
                : Ref.update(failures, (count) => count + 1).pipe(
                    Effect.andThen(fileSystem.remove(lockPath, { force: true })),
                    Effect.orDie,
                  ),
            ),
          ),
        });
      }),
    );
    const driver = yield* makeGitVcsDriverCore().pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provide(layerServerConfig),
    );
    return { driver, failures };
  });

const makeTmpDir = (
  prefix = "git-vcs-driver-test-",
): Effect.Effect<string, PlatformError.PlatformError, FileSystem.FileSystem | Scope.Scope> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    return yield* fileSystem.realPath(yield* fileSystem.makeTempDirectoryScoped({ prefix }));
  });

const writeTextFile = (
  cwd: string,
  relativePath: string,
  contents: string,
): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const pathService = yield* Path.Path;
    const filePath = pathService.join(cwd, relativePath);
    yield* fileSystem.makeDirectory(pathService.dirname(filePath), { recursive: true });
    yield* fileSystem.writeFileString(filePath, contents);
  });

const makeReviewDiffFileContentsInput = (
  cwd: string,
  overrides: Partial<Omit<ReviewDiffFileContentsInput, "cwd">> = {},
): ReviewDiffFileContentsInput => ({
  cwd,
  sourceKind: "working-tree",
  changeType: "change",
  baseRef: "HEAD",
  headRef: null,
  oldPath: "README.md",
  newPath: "README.md",
  ...overrides,
});

const git = (
  cwd: string,
  args: ReadonlyArray<string>,
  env?: NodeJS.ProcessEnv,
): Effect.Effect<string, GitCommandError, GitVcsDriver.GitVcsDriver> =>
  Effect.gen(function* () {
    const driver = yield* GitVcsDriver.GitVcsDriver;
    const result = yield* driver.execute({
      operation: "GitVcsDriver.test.git",
      cwd,
      args,
      ...(env ? { env } : {}),
      timeoutMs: 10_000,
    });
    return result.stdout.trim();
  });

const [, gitMajor, gitMinor] =
  /(\d+)\.(\d+)/u.exec(NodeChildProcess.execFileSync("git", ["--version"], { encoding: "utf8" })) ??
  [];
const gitHasReftable = Number(gitMajor) > 2 || (Number(gitMajor) === 2 && Number(gitMinor) >= 45);

const gitWithStdin = (
  cwd: string,
  args: ReadonlyArray<string>,
  stdin: string,
): Effect.Effect<string, GitCommandError, GitVcsDriver.GitVcsDriver> =>
  Effect.flatMap(GitVcsDriver.GitVcsDriver, (driver) =>
    driver.execute({ operation: "GitVcsDriver.test.git", cwd, args, stdin, timeoutMs: 10_000 }),
  ).pipe(Effect.map((result) => result.stdout.trim()));

// Git blocks file submodule transports (CVE-2022-39253) despite repo config; local fixtures need env permission.
const withGitFileProtocol = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.flatMap(HostProcess.Environment, (env) =>
    effect.pipe(
      Effect.provideService(HostProcess.Environment, { ...env, GIT_ALLOW_PROTOCOL: "file" }),
    ),
  );

const initRepoWithCommit = (
  cwd: string,
): Effect.Effect<
  { readonly initialBranch: string },
  GitCommandError | PlatformError.PlatformError,
  GitVcsDriver.GitVcsDriver | FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const pathService = yield* Path.Path;
    // Git commits whatever already sits in cwd, so only an empty one can take the shared copy.
    const empty =
      !(yield* fileSystem.exists(cwd)) || (yield* fileSystem.readDirectory(cwd)).length === 0;
    if (empty) {
      if (!repoTemplate) {
        const template = yield* fileSystem.makeTempDirectory({
          prefix: "git-vcs-driver-template-",
        });
        yield* commitInitialRepo(template);
        repoTemplate = template;
      }
      yield* fileSystem.copy(repoTemplate, cwd);
    } else {
      yield* commitInitialRepo(cwd);
    }
    const head = yield* fileSystem.readFileString(pathService.join(cwd, ".git", "HEAD"));
    return { initialBranch: head.trim().replace(/^ref: refs\/heads\//, "") };
  });

const commitInitialRepo = (cwd: string, initArgs: ReadonlyArray<string> = []) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const pathService = yield* Path.Path;
    yield* git(cwd, ["init", ...initArgs]);
    // Newer Git detaches auto-maintenance after commit; its lock file would race the template copy.
    yield* fileSystem.writeFileString(
      pathService.join(cwd, ".git", "config"),
      "[user]\n\temail = test@test.com\n\tname = Test\n[maintenance]\n\tauto = false\n",
      { flag: "a" },
    );
    yield* writeTextFile(cwd, "README.md", "# test\n");
    yield* git(cwd, ["add", "."]);
    yield* git(cwd, ["commit", "-m", "initial commit"]);
  });

// Most tests start from the same one-commit repository; they copy it instead of spawning git.
let repoTemplate: string | undefined;
afterAll(() => {
  if (repoTemplate) NodeFS.rmSync(repoTemplate, { recursive: true, force: true });
});

it.layer(layerTest)("GitVcsDriver core integration", (it) => {
  describe("refName operations", () => {
    it.effect("lists root and upstream metadata and optionally includes matching remote refs", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const remote = yield* makeTmpDir("git-vcs-driver-remote-");
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        yield* git(remote, ["init", "--bare"]);
        yield* git(cwd, ["remote", "add", "origin", remote]);
        yield* git(cwd, ["push", "-u", "origin", initialBranch]);
        yield* git(cwd, ["remote", "add", "team/upstream", remote]);
        yield* git(cwd, ["push", "team/upstream", "HEAD:refs/heads/feature/a"]);
        yield* git(cwd, ["branch", "--track", "feature/a", "team/upstream/feature/a"]);
        yield* git(cwd, ["branch", "--no-track", "local-only"]);
        const driver = yield* GitVcsDriver.GitVcsDriver;

        const deduplicated = yield* driver.listRefs({ cwd });
        assert.equal(
          deduplicated.refs.some((ref) => ref.name === `origin/${initialBranch}`),
          false,
        );

        const worktreePath = yield* makeTmpDir("git-vcs-driver-worktree-");
        yield* git(cwd, ["worktree", "add", worktreePath, "feature/a"]);
        yield* writeTextFile(worktreePath, "packages/app/file.txt", "nested project\n");
        const pathService = yield* Path.Path;
        const nestedCwd = pathService.join(worktreePath, "packages", "app");
        const complete = yield* driver.listRefs({
          cwd: nestedCwd,
          includeMatchingRemoteRefs: true,
        });
        const untracked = complete.refs.find((ref) => ref.name === "local-only");
        assert.ok(untracked);
        assert.equal("upstreamRef" in untracked, false);
        assert.deepEqual(decodeVcsRef(untracked), untracked);
        assert.equal(
          complete.refs.some((ref) => ref.name === initialBranch),
          true,
        );
        assert.equal(
          complete.refs.some((ref) => ref.name === `origin/${initialBranch}`),
          true,
        );

        const remoteOnly = yield* driver.listRefs({
          cwd,
          includeMatchingRemoteRefs: true,
          refKind: "remote",
          limit: 1,
        });
        assert.equal(remoteOnly.refs.length, 1);
        assert.equal(remoteOnly.refs[0]?.name, `origin/${initialBranch}`);
        assert.equal(remoteOnly.refs[0]?.isRemote, true);

        const tracked = complete.refs.find((ref) => ref.name === "feature/a");
        assert.ok(tracked);
        assert.deepEqual(decodeVcsRef(tracked), {
          ...tracked,
          upstreamRef: "refs/remotes/team/upstream/feature/a",
        });
        const aliasCwd = pathService.join(cwd, "worktree-alias");
        NodeFS.symlinkSync(worktreePath, aliasCwd, "junction");
        const aliased = yield* driver.listRefs({ cwd: aliasCwd });
        const expected = [
          { ...complete, isAtRepositoryRoot: false },
          { ...aliased, isAtRepositoryRoot: true },
        ];
        assert.deepEqual([complete, aliased], expected);
        assert.deepEqual(
          [decodeVcsListRefsResult(complete), decodeVcsListRefsResult(aliased)],
          expected,
        );
      }),
    );

    it.effect("marks the origin default ref as default when no local copy exists", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const remote = yield* makeTmpDir("git-vcs-driver-remote-");
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        yield* git(remote, ["init", "--bare"]);
        yield* git(cwd, ["remote", "add", "origin", remote]);
        yield* git(cwd, ["push", "-u", "origin", initialBranch]);
        yield* git(cwd, ["remote", "set-head", "origin", initialBranch]);
        yield* git(cwd, ["checkout", "-b", "feature/only-local"]);
        yield* git(cwd, ["branch", "-D", initialBranch]);
        const driver = yield* GitVcsDriver.GitVcsDriver;

        const refs = yield* driver.listRefs({ cwd });
        const remoteDefault = refs.refs.find((ref) => ref.name === `origin/${initialBranch}`);
        assert.equal(remoteDefault?.isRemote, true);
        assert.equal(remoteDefault?.isDefault, true);
      }),
    );

    it.effect("preserves exact custom names and refuses collisions without a suffix", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        yield* driver.createRef({ cwd, refName: "Julius/ABC-123" });
        const failed = yield* driver
          .renameBranch({
            cwd,
            oldBranch: initialBranch,
            newBranch: "Julius/ABC-123",
            exactName: true,
          })
          .pipe(Effect.exit);
        assert.equal(failed._tag, "Failure");
        assert.equal(yield* git(cwd, ["branch", "--show-current"]), initialBranch);
        const renamed = yield* driver.renameBranch({
          cwd,
          oldBranch: initialBranch,
          newBranch: "Julius/ABC-124.v2",
          exactName: true,
        });
        assert.equal(renamed.branch, "Julius/ABC-124.v2");
      }),
    );

    it.effect.each(["t3", "T3"])("flattens a generated name when parent %s blocks it", (parent) =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        yield* initRepoWithCommit(cwd);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        // A local `t3` branch is why launches start on the flat `t3-<hex>` temporary branch.
        yield* git(cwd, ["branch", parent]);
        yield* git(cwd, ["checkout", "-b", "t3-abcd1234"]);
        yield* git(cwd, ["branch", "t3-fix-login"]);

        const renamed = yield* driver.renameBranch({
          cwd,
          oldBranch: "t3-abcd1234",
          newBranch: "t3/fix-login",
        });

        assert.equal(renamed.branch, "t3-fix-login-1");
        assert.equal(yield* git(cwd, ["branch", "--show-current"]), "t3-fix-login-1");
      }),
    );

    it.effect.each(["t3-fix-login/child", "T3-Fix-Login/child", "T3-FIX-LOGIN"])(
      "skips a flattened name blocked by %s",
      (occupied) =>
        Effect.gen(function* () {
          const cwd = yield* makeTmpDir();
          yield* initRepoWithCommit(cwd);
          const driver = yield* GitVcsDriver.GitVcsDriver;
          yield* git(cwd, ["branch", "t3"]);
          yield* git(cwd, ["checkout", "-b", "t3-abcd1234"]);
          yield* git(cwd, ["branch", occupied]);

          const renamed = yield* driver.renameBranch({
            cwd,
            oldBranch: "t3-abcd1234",
            newBranch: "t3/fix-login",
          });

          assert.equal(renamed.branch, "t3-fix-login-1");
          assert.equal(yield* git(cwd, ["branch", "--show-current"]), "t3-fix-login-1");
        }),
    );

    it.effect("refuses exhausted automatic suffixes without changing existing branches", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const oid = yield* git(cwd, ["rev-parse", "HEAD"]);
        yield* gitWithStdin(
          cwd,
          ["update-ref", "--stdin"],
          Array.from(
            { length: 101 },
            (_, index) => `create refs/heads/${index === 0 ? "topic" : `topic-${index}`} ${oid}\n`,
          ).join(""),
        );
        const result = yield* driver
          .renameBranch({ cwd, oldBranch: initialBranch, newBranch: "topic" })
          .pipe(Effect.result);
        assert.isTrue(Result.isFailure(result));
        if (Result.isFailure(result))
          assert.include(result.failure.detail, "Could not find an available branch name");
        assert.equal(yield* git(cwd, ["branch", "--show-current"]), initialBranch);
        assert.equal((yield* driver.listLocalBranchNames(cwd)).length, 102);
      }),
    );

    it.effect.each(["rename", "createWorktree"] as const)(
      "preserves a concurrent creator's branch when %s loses the atomic ref operation",
      (operation) =>
        Effect.gen(function* () {
          const cwd = yield* makeTmpDir();
          const { initialBranch } = yield* initRepoWithCommit(cwd);
          const expected = yield* git(cwd, [
            "commit-tree",
            "HEAD^{tree}",
            "-m",
            "concurrent winner",
          ]);
          const original = yield* GitVcsDriver.GitVcsDriver;
          const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
          let claimed = false;
          const spawner = ChildProcessSpawner.make((command) =>
            Effect.gen(function* () {
              if (
                !claimed &&
                ChildProcess.isStandardCommand(command) &&
                command.args[0] === "branch" &&
                command.args.includes(operation === "rename" ? "-m" : "--no-track")
              ) {
                claimed = true;
                yield* original
                  .execute({
                    cwd,
                    operation: "test.concurrentCreator",
                    args: ["update-ref", "refs/heads/topic", expected, ""],
                  })
                  .pipe(Effect.orDie);
              }
              return yield* delegate.spawn(command);
            }),
          );
          const driver = yield* makeGitVcsDriverCore().pipe(
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
            Effect.provide(layerServerConfig),
          );
          const result = yield* (
            operation === "rename"
              ? driver
                  .renameBranch({ cwd, oldBranch: initialBranch, newBranch: "topic" })
                  .pipe(Effect.asVoid)
              : driver
                  .createWorktree({
                    cwd,
                    refName: initialBranch,
                    newRefName: "topic",
                    path: NodePath.join(cwd, "checkout"),
                  })
                  .pipe(Effect.asVoid)
          ).pipe(Effect.result);
          assert.isTrue(claimed);
          assert.isTrue(Result.isFailure(result));
          assert.equal(yield* git(cwd, ["rev-parse", "refs/heads/topic"]), expected);
          assert.equal(yield* git(cwd, ["branch", "--show-current"]), initialBranch);
        }),
    );

    it.effect.each(["untracked", "other-remote"] as const)(
      "refuses a remote switch that collides with a local branch (%s)",
      (tracking) =>
        Effect.gen(function* () {
          const cwd = yield* makeTmpDir();
          const { initialBranch } = yield* initRepoWithCommit(cwd);
          const remote = yield* makeTmpDir("git-remote-");
          yield* git(remote, ["init", "--bare"]);
          yield* git(cwd, ["remote", "add", "upstream", remote]);
          yield* git(cwd, ["push", "upstream", "HEAD:refs/heads/feature"]);
          yield* git(cwd, ["fetch", "upstream"]);
          yield* git(cwd, ["checkout", "--no-track", "-b", "feature"]);
          yield* git(cwd, ["commit", "--allow-empty", "-m", "Local work"]);
          if (tracking === "other-remote") {
            yield* git(cwd, ["remote", "add", "origin", remote]);
            yield* git(cwd, ["fetch", "origin"]);
            yield* git(cwd, ["branch", "--set-upstream-to=origin/feature", "feature"]);
          }
          const featureHead = yield* git(cwd, ["rev-parse", "feature"]);
          const upstream = yield* git(cwd, [
            "for-each-ref",
            "--format=%(upstream)",
            "refs/heads/feature",
          ]);
          yield* git(cwd, ["checkout", initialBranch]);
          const head = yield* git(cwd, ["rev-parse", "HEAD"]);
          yield* writeTextFile(cwd, "README.md", "Uncommitted work\n");
          const driver = yield* GitVcsDriver.GitVcsDriver;

          const result = yield* driver
            .switchRef({ cwd, refName: "upstream/feature" })
            .pipe(Effect.result);
          assert.isTrue(Result.isFailure(result));
          assert.equal(yield* git(cwd, ["branch", "--show-current"]), initialBranch);
          assert.equal(yield* git(cwd, ["rev-parse", "HEAD"]), head);
          assert.equal(yield* git(cwd, ["rev-parse", "feature"]), featureHead);
          assert.equal(
            yield* git(cwd, ["for-each-ref", "--format=%(upstream)", "refs/heads/feature"]),
            upstream,
          );
          assert.equal(
            yield* (yield* FileSystem.FileSystem).readFileString(
              (yield* Path.Path).join(cwd, "README.md"),
            ),
            "Uncommitted work\n",
          );
          // Selecting the existing local branch remains an explicit, attached checkout.
          assert.equal((yield* driver.switchRef({ cwd, refName: "feature" })).refName, "feature");
          assert.equal(yield* git(cwd, ["symbolic-ref", "HEAD"]), "refs/heads/feature");
        }),
    );

    it.effect("rejects a missing branch without restoring a matching dirty file", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        yield* writeTextFile(cwd, "obsolete-branch", "original\n");
        yield* git(cwd, ["add", "obsolete-branch"]);
        yield* git(cwd, ["commit", "-m", "tracked file"]);
        yield* git(cwd, ["branch", "obsolete-branch"]);
        yield* git(cwd, ["branch", "-D", "obsolete-branch"]);
        yield* writeTextFile(cwd, "obsolete-branch", "uncommitted work\n");

        const result = yield* driver
          .switchRef({ cwd, refName: "obsolete-branch" })
          .pipe(Effect.result);

        assert.equal(result._tag, "Failure");
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        assert.equal(
          yield* fileSystem.readFileString(path.join(cwd, "obsolete-branch")),
          "uncommitted work\n",
        );
        assert.equal(yield* git(cwd, ["branch", "--show-current"]), initialBranch);
      }),
    );

    it.effect("explains how to proceed when local changes block a branch switch", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        yield* writeTextFile(cwd, "example.txt", "main\n");
        yield* git(cwd, ["add", "example.txt"]);
        yield* git(cwd, ["commit", "-m", "main example"]);
        yield* git(cwd, ["checkout", "-q", "-b", "feature"]);
        yield* writeTextFile(cwd, "example.txt", "feature\n");
        yield* git(cwd, ["commit", "-am", "feature example"]);
        yield* git(cwd, ["checkout", "-q", initialBranch]);
        yield* writeTextFile(cwd, "example.txt", "uncommitted work\n");

        const error = yield* driver.switchRef({ cwd, refName: "feature" }).pipe(Effect.flip);

        assert.match(error.detail, /local changes/i);
        assert.match(error.detail, /commit|stash|discard/i);
        assert.equal(yield* git(cwd, ["branch", "--show-current"]), initialBranch);
      }),
    );

    it.effect("treats ref names that look like options as ref names", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const fileSystem = yield* FileSystem.FileSystem;
        const pathService = yield* Path.Path;
        const remote = yield* makeTmpDir("git-remote-");
        yield* git(remote, ["init", "--bare"]);
        yield* git(cwd, ["remote", "add", "origin", remote]);
        yield* git(cwd, ["push", "origin", "HEAD:refs/heads/feature", "HEAD:refs/heads/-M"]);
        // Git refuses such branch names, but update-ref writes them, here tracking origin/feature.
        yield* git(cwd, ["update-ref", "refs/heads/-f", "HEAD"]);
        yield* git(cwd, ["config", "branch.-f.remote", "origin"]);
        yield* git(cwd, ["config", "branch.-f.merge", "refs/heads/feature"]);
        yield* git(cwd, ["branch", "keep"]);
        yield* writeTextFile(cwd, "README.md", "uncommitted work\n");
        const branches = yield* driver.listLocalBranchNames(cwd);
        const worktrees = yield* makeTmpDir("git-worktrees-");

        yield* driver.switchRef({ cwd, refName: "-f" }).pipe(Effect.flip);
        yield* driver.switchRef({ cwd, refName: "origin/feature" }).pipe(Effect.flip);
        yield* driver.createRef({ cwd, refName: "--list" }).pipe(Effect.flip);
        for (const [refName, newRefName] of [
          ["--detach", undefined],
          ["-M", undefined],
          ["-M", "renamed"],
          ["-D", "keep"],
          ["keep", "-M"],
          ["keep", "-D"],
        ] as const) {
          yield* driver
            .createWorktree({
              cwd,
              path: pathService.join(worktrees, "wt"),
              refName,
              ...(newRefName ? { newRefName } : {}),
            })
            .pipe(Effect.flip);
        }

        assert.equal(
          yield* fileSystem.readFileString(pathService.join(cwd, "README.md")),
          "uncommitted work\n",
        );
        assert.equal(yield* git(cwd, ["branch", "--show-current"]), initialBranch);
        assert.deepEqual(yield* driver.listLocalBranchNames(cwd), branches);
        assert.isFalse(yield* fileSystem.exists(pathService.join(worktrees, "wt")));

        yield* git(cwd, ["checkout", "-q", "keep"]);
        yield* git(cwd, ["checkout", "-q", initialBranch]);
        assert.equal((yield* driver.switchRef({ cwd, refName: "-" })).refName, "keep");
        const previous = yield* driver.createWorktree({
          cwd,
          path: pathService.join(worktrees, "previous"),
          refName: "-",
        });
        assert.equal(
          yield* git(previous.worktree.path, ["branch", "--show-current"]),
          initialBranch,
        );
        const fromPrevious = yield* driver.createWorktree({
          cwd,
          path: pathService.join(worktrees, "from-previous"),
          refName: "-",
          newRefName: "from-previous",
        });
        assert.equal(
          yield* git(fromPrevious.worktree.path, ["rev-parse", "HEAD"]),
          yield* git(cwd, ["rev-parse", initialBranch]),
        );
      }),
    );
  });

  describe("remote operations", () => {
    it.effect.each([
      {
        configuration: "ordinary",
        fetchRefspecs: ["+refs/heads/*:refs/remotes/origin/*"],
        addsMapping: false,
      },
      {
        configuration: "restricted",
        fetchRefspecs: [
          "+refs/heads/main:refs/remotes/origin/main",
          "+refs/heads/team/*:refs/remotes/origin/team/*",
          "+refs/heads/release/release-*:refs/remotes/origin/release/release-*",
        ],
        addsMapping: true,
      },
    ])(
      "sets a fetched branch's upstream with $configuration fetch configuration",
      ({ fetchRefspecs, addsMapping }) =>
        Effect.gen(function* () {
          const cwd = yield* makeTmpDir();
          yield* initRepoWithCommit(cwd);
          const remote = yield* makeTmpDir("git-remote-");
          yield* git(remote, ["init", "--bare"]);
          yield* git(cwd, ["remote", "add", "origin", remote]);
          yield* git(cwd, ["config", "--unset-all", "remote.origin.fetch"]);
          for (const refspec of fetchRefspecs) {
            yield* git(cwd, ["config", "--add", "remote.origin.fetch", refspec]);
          }
          const remoteBranch = "feature/example-change";
          const branch = "review/example-change";
          const mapping = `+refs/heads/${remoteBranch}*:refs/remotes/origin/${remoteBranch}*`;
          yield* git(cwd, [
            "push",
            remote,
            "HEAD:refs/heads/main",
            `HEAD:refs/heads/${remoteBranch}`,
          ]);
          const driver = yield* GitVcsDriver.GitVcsDriver;
          yield* driver.fetchRemoteTrackingBranch({ cwd, remoteName: "origin", remoteBranch });
          yield* git(cwd, ["checkout", "--no-track", "-b", branch, `origin/${remoteBranch}`]);

          const input = { cwd, branch, remoteName: "origin", remoteBranch };
          yield* driver.setBranchUpstream(input);
          yield* driver.setBranchUpstream(input);

          assert.equal(
            yield* git(cwd, ["rev-parse", "--abbrev-ref", `${branch}@{upstream}`]),
            `origin/${remoteBranch}`,
          );
          assert.equal(yield* git(cwd, ["config", `branch.${branch}.remote`]), "origin");
          assert.equal(
            yield* git(cwd, ["config", `branch.${branch}.merge`]),
            `refs/heads/${remoteBranch}`,
          );
          assert.deepEqual(
            (yield* git(cwd, ["config", "--get-all", "remote.origin.fetch"])).split("\n"),
            addsMapping ? [...fetchRefspecs, mapping] : fetchRefspecs,
          );
          // A merged PR's head is deleted; later fetches of the remote must keep working.
          yield* git(remote, ["--git-dir", remote, "branch", "-D", remoteBranch]);
          yield* git(cwd, ["fetch", "origin"]);
        }),
    );

    it.effect.each(["ordinary", "restricted"] as const)(
      "retries upstream configuration with a config lock and %s fetch mappings",
      (configuration) =>
        Effect.gen(function* () {
          const cwd = yield* makeTmpDir();
          const { initialBranch } = yield* initRepoWithCommit(cwd);
          yield* git(cwd, ["remote", "add", "origin", "https://example.invalid/repo.git"]);
          if (configuration === "restricted") {
            yield* git(cwd, [
              "config",
              "remote.origin.fetch",
              `+refs/heads/${initialBranch}:refs/remotes/origin/${initialBranch}`,
            ]);
          }
          yield* git(cwd, ["branch", "review/pr-head"]);
          yield* git(cwd, ["update-ref", "refs/remotes/origin/pr-head", "HEAD"]);
          const lockPath = (yield* Path.Path).join(cwd, ".git", "config.lock");
          yield* (yield* FileSystem.FileSystem).writeFileString(lockPath, "");
          const { driver, failures } = yield* makeDriverReleasingLock(
            configuration === "restricted"
              ? (args) => args[0] === "config" && args[1] === "--add"
              : (args) => args.includes("--set-upstream-to"),
            lockPath,
          );

          yield* TestClock.withLive(
            driver.setBranchUpstream({
              cwd,
              branch: "review/pr-head",
              remoteName: "origin",
              remoteBranch: "pr-head",
            }),
          );

          assert.equal(yield* Ref.get(failures), 1);
          assert.equal(
            yield* git(cwd, ["rev-parse", "--abbrev-ref", "review/pr-head@{upstream}"]),
            "origin/pr-head",
          );
        }),
    );

    it.effect("ensureRemote reuses a partial clone remote and avoids its name", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        yield* git(cwd, ["init"]);
        yield* git(cwd, [
          "remote",
          "add",
          "origin",
          "https://github.com/Fish-under-sea/Prismux.git",
        ]);
        yield* git(cwd, ["config", "remote.origin.promisor", "true"]);
        yield* git(cwd, ["config", "remote.origin.partialclonefilter", "blob:none"]);
        const driver = yield* GitVcsDriver.GitVcsDriver;

        const reused = yield* driver.ensureRemote({
          cwd,
          preferredName: "origin",
          url: "git@github.com:Fish-under-sea/Prismux.git",
        });
        assert.equal(reused, "origin");
        const added = yield* driver.ensureRemote({
          cwd,
          preferredName: "origin",
          url: "https://github.com/another-owner/prismux.git",
        });
        assert.equal(added, "origin-1");
      }),
    );

    it.effect.each(["\n", "\r\n"])(
      "ensureRemote preserves spaces in fetch URLs and reserves their names (%j)",
      (lineEnding) =>
        Effect.gen(function* () {
          const cwd = yield* makeTmpDir();
          const fetchUrl = " ../team repos/shared (fetch) [blob:none].git ";
          const pushUrl = "../team repos/push (push).git";
          yield* git(cwd, ["init"]);
          yield* git(cwd, ["remote", "add", "origin", fetchUrl]);
          yield* git(cwd, ["remote", "set-url", "--push", "origin", pushUrl]);
          yield* git(cwd, ["config", "remote.origin.promisor", "true"]);
          yield* git(cwd, ["config", "remote.origin.partialclonefilter", "blob:none"]);
          const liveDriver = yield* GitVcsDriver.GitVcsDriver;
          const listing = yield* liveDriver.execute({
            cwd,
            args: ["remote", "-v"],
            operation: "test",
          });
          const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
          const spawner = ChildProcessSpawner.make((command) =>
            ChildProcess.isStandardCommand(command) &&
            command.args[0] === "remote" &&
            command.args[1] === "-v"
              ? Effect.succeed(makeSuccessfulHandle(listing.stdout.replace(/\r?\n/g, lineEnding)))
              : delegate.spawn(command),
          );
          const driver = yield* makeGitVcsDriverCore().pipe(
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
            Effect.provide(layerServerConfig),
          );

          assert.equal(
            yield* driver.ensureRemote({ cwd, preferredName: "origin", url: fetchUrl }),
            "origin",
          );
          assert.equal(
            yield* driver.ensureRemote({ cwd, preferredName: "origin", url: pushUrl }),
            "origin-1",
          );
          const fetch = yield* liveDriver.execute({
            cwd,
            args: ["config", "--get", "remote.origin.url"],
            operation: "test",
          });
          const push = yield* liveDriver.execute({
            cwd,
            args: ["config", "--get", "remote.origin.pushurl"],
            operation: "test",
          });
          assert.equal(fetch.stdout, `${fetchUrl}\n`);
          assert.equal(push.stdout, `${pushUrl}\n`);
          assert.equal(yield* git(cwd, ["config", "--get", "remote.origin-1.url"]), pushUrl);
        }),
    );

    it.effect("ensureRemote returns the remote a parallel call added for the same URL", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        yield* git(cwd, ["init"]);
        // Hold the first add until both calls have listed remotes, so both decide to add.
        let listings = 0;
        const bothListed = yield* Deferred.make<void>();
        const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
        const spawner = ChildProcessSpawner.make((command) =>
          Effect.gen(function* () {
            const args = ChildProcess.isStandardCommand(command) ? command.args.map(String) : [];
            if (args[0] === "remote" && args[1] === "-v") {
              listings += 1;
              if (listings === 2) yield* Deferred.succeed(bothListed, undefined);
            }
            if (args[0] === "remote" && args[1] === "add") yield* Deferred.await(bothListed);
            return yield* delegate.spawn(command);
          }),
        );
        const driver = yield* makeGitVcsDriverCore().pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.provide(layerServerConfig),
        );
        const input = { cwd, preferredName: "fork", url: "https://github.com/fork/prismux.git" };

        const names = yield* Effect.all([driver.ensureRemote(input), driver.ensureRemote(input)], {
          concurrency: "unbounded",
        });

        assert.deepEqual(names, ["fork", "fork"]);
      }),
    );

    it.effect("retries a config write while another process holds the config lock", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        yield* initRepoWithCommit(cwd);
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const lockPath = path.join(cwd, ".git", "config.lock");
        yield* fileSystem.writeFileString(lockPath, "");
        const { driver, failures } = yield* makeDriverReleasingLock(
          (args) => args[1] === "t3.test",
          lockPath,
        );

        // The retry waits on the real clock; the lock is already gone by then.
        yield* TestClock.withLive(
          driver.writeConfigValue({ cwd, key: "t3.test", value: "written" }),
        );

        assert.equal(yield* Ref.get(failures), 1);
        assert.equal(yield* git(cwd, ["config", "t3.test"]), "written");
      }),
    );

    it.effect.each(["createWorktree", "switchRef"] as const)(
      "tracks a remote start point once another process releases the config lock: %s",
      (operation) =>
        Effect.gen(function* () {
          const cwd = yield* makeTmpDir();
          const { initialBranch } = yield* initRepoWithCommit(cwd);
          const remote = yield* makeTmpDir("git-remote-");
          yield* git(remote, ["init", "--bare"]);
          yield* git(cwd, ["remote", "add", "origin", remote]);
          yield* git(cwd, ["push", "origin", `${initialBranch}:refs/heads/feature/tracked`]);
          yield* git(cwd, ["fetch", "origin"]);
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const lockPath = path.join(cwd, ".git", "config.lock");
          yield* fileSystem.writeFileString(lockPath, "");
          const { driver, failures } = yield* makeDriverReleasingLock(
            (args) => args.some((arg) => arg.startsWith("--set-upstream-to")),
            lockPath,
          );

          // The upstream retry waits on the real clock; the lock is already gone by then.
          if (operation === "createWorktree") {
            yield* TestClock.withLive(
              driver.createWorktree({
                cwd,
                path: path.join(yield* makeTmpDir("git-worktrees-"), "tracked"),
                refName: "origin/feature/tracked",
                newRefName: "feature/tracked",
              }),
            );
          } else {
            const switched = yield* TestClock.withLive(
              driver.switchRef({ cwd, refName: "origin/feature/tracked" }),
            );
            assert.equal(switched.refName, "feature/tracked");
          }

          assert.equal(yield* Ref.get(failures), 1);
          assert.equal(
            yield* git(cwd, ["rev-parse", "--abbrev-ref", "feature/tracked@{upstream}"]),
            "origin/feature/tracked",
          );
        }),
    );

    it.effect(
      "leaves no untracked branch behind when the config stays locked during a switch",
      () =>
        Effect.gen(function* () {
          const cwd = yield* makeTmpDir();
          const { initialBranch } = yield* initRepoWithCommit(cwd);
          const remote = yield* makeTmpDir("git-remote-");
          yield* git(remote, ["init", "--bare"]);
          yield* git(cwd, ["remote", "add", "upstream", remote]);
          yield* git(cwd, ["push", "upstream", `${initialBranch}:refs/heads/feature`]);
          yield* git(cwd, ["fetch", "upstream"]);
          const fileSystem = yield* FileSystem.FileSystem;
          const lockPath = (yield* Path.Path).join(cwd, ".git", "config.lock");
          yield* fileSystem.writeFileString(lockPath, "");
          const driver = yield* GitVcsDriver.GitVcsDriver;

          // The upstream retry waits on the real clock before giving up.
          yield* TestClock.withLive(driver.switchRef({ cwd, refName: "upstream/feature" })).pipe(
            Effect.flip,
          );
          assert.equal(yield* git(cwd, ["branch", "--show-current"]), initialBranch);
          assert.equal(yield* git(cwd, ["branch", "--list", "feature"]), "");

          yield* fileSystem.remove(lockPath);
          const switched = yield* driver.switchRef({ cwd, refName: "upstream/feature" });
          assert.equal(switched.refName, "feature");
          assert.equal(
            yield* git(cwd, ["rev-parse", "--abbrev-ref", "feature@{upstream}"]),
            "upstream/feature",
          );
        }),
    );

    it.effect("fetches a remote branch into a tracking branch past another process's lock", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        const remote = yield* makeTmpDir("git-remote-");
        yield* git(remote, ["init", "--bare"]);
        yield* git(cwd, ["remote", "add", "origin", remote]);
        yield* git(cwd, ["push", "origin", `${initialBranch}:refs/heads/pr-head`]);
        const lockPath = (yield* Path.Path).join(cwd, ".git", "config.lock");
        yield* (yield* FileSystem.FileSystem).writeFileString(lockPath, "");
        const { driver, failures } = yield* makeDriverReleasingLock(
          (args) => args.some((arg) => arg.startsWith("--set-upstream-to")),
          lockPath,
        );

        yield* TestClock.withLive(
          driver.fetchRemoteBranch({
            cwd,
            remoteName: "origin",
            remoteBranch: "pr-head",
            localBranch: "review/pr-head",
          }),
        );

        assert.equal(yield* Ref.get(failures), 1);
        assert.equal(
          yield* git(cwd, ["rev-parse", "--abbrev-ref", "review/pr-head@{upstream}"]),
          "origin/pr-head",
        );
      }),
    );

    // regression: #12485 explain fetch failures without exposing remote output
    it.effect("explains a real fetch failure for a missing local remote", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        yield* initRepoWithCommit(cwd);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const missingRemote = `${cwd}/private-missing-remote`;
        yield* git(cwd, ["remote", "add", "origin", missingRemote]);
        const error = yield* driver.fetchRemote({ cwd, remoteName: "origin" }).pipe(Effect.flip);
        assert.include(error.detail, "could not access the remote repository");
        assert.equal(error.exitCode, 128);
        assert.isAbove(error.stderrLength ?? 0, 0);
        assert.notInclude(error.detail, missingRemote);
        assert.notProperty(error, "stderr");
      }),
    );

    it.effect("fetches from a configured remote whose name looks like an option", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const remote = yield* makeTmpDir("git-remote-");
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const fileSystem = yield* FileSystem.FileSystem;
        // Remote names come from .git/config. Read as an option, this one runs `touch` in cwd.
        const remoteName = "--upload-pack=touch${IFS}t3-marker;false";
        yield* git(remote, ["init", "--bare"]);
        yield* git(cwd, [
          "push",
          remote,
          `HEAD:refs/heads/${initialBranch}`,
          "HEAD:refs/pull/7/head",
        ]);
        yield* git(cwd, ["config", `remote.${remoteName}.url`, remote]);

        assert.equal(yield* driver.resolvePrimaryRemoteName(cwd), remoteName);
        yield* driver.fetchRemoteTrackingBranch({ cwd, remoteName, remoteBranch: initialBranch });
        yield* driver.fetchRemote({ cwd, remoteName });
        const head = yield* driver.fetchRefCommit({ cwd, ref: "refs/pull/7/head" });

        assert.isFalse(yield* fileSystem.exists((yield* Path.Path).join(cwd, "t3-marker")));
        assert.equal(head.commitSha, yield* git(cwd, ["rev-parse", "HEAD"]));
        assert.equal(
          yield* git(cwd, ["rev-parse", `refs/remotes/${remoteName}/${initialBranch}`]),
          head.commitSha,
        );
      }),
    );

    it.effect("ensureRemote reuses an existing remote across ssh/https transport variants", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        yield* initRepoWithCommit(cwd);
        const driver = yield* GitVcsDriver.GitVcsDriver;

        yield* git(cwd, [
          "remote",
          "add",
          "origin",
          "https://github.com/Fish-under-sea/Prismux.git",
        ]);

        const reusedForSsh = yield* driver.ensureRemote({
          cwd,
          preferredName: "pingdotgg",
          url: "git@github.com:Fish-under-sea/Prismux.git",
        });
        assert.equal(reusedForSsh, "origin");

        const reusedForSshScheme = yield* driver.ensureRemote({
          cwd,
          preferredName: "pingdotgg",
          url: "ssh://git@github.com/Fish-under-sea/Prismux",
        });
        assert.equal(reusedForSshScheme, "origin");

        const reusedForBareSshScheme = yield* driver.ensureRemote({
          cwd,
          preferredName: "pingdotgg",
          url: "ssh://github.com/Fish-under-sea/Prismux",
        });
        assert.equal(reusedForBareSshScheme, "origin");

        const reusedForSshPort = yield* driver.ensureRemote({
          cwd,
          preferredName: "pingdotgg",
          url: "ssh://git@github.com:22/Fish-under-sea/Prismux",
        });
        assert.equal(reusedForSshPort, "origin");

        const reusedForSshWithPort = yield* driver.ensureRemote({
          cwd,
          preferredName: "pingdotgg",
          url: "ssh://git@github.com:22/Fish-under-sea/Prismux.git",
        });
        assert.equal(reusedForSshWithPort, "origin");

        const addedForFork = yield* driver.ensureRemote({
          cwd,
          preferredName: "octocat",
          url: "git@github.com:octocat/prismux.git",
        });
        assert.equal(addedForFork, "octocat");
        assert.equal(yield* git(cwd, ["remote"]), "octocat\norigin");
      }),
    );
  });
});
