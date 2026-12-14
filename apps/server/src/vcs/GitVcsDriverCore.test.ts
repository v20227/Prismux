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

describe("isNonRepositoryGitStderr", () => {
  it.each([
    "fatal: not a git repository (or any of the parent directories): .git",
    "fatal: not a git repository: /missing-git-directory",
    // Git 2.56+ wording for a `.git` gitfile that points at a missing directory.
    "fatal: gitfile does not point to a valid repository: /tmp/worktrees/feature/.git",
    "FATAL: GITFILE DOES NOT POINT TO A VALID REPOSITORY: /tmp/x/.git",
  ])("classifies %j as a non-repository", (stderr) => {
    assert.isTrue(isNonRepositoryGitStderr(stderr));
  });

  it.each([
    "",
    "fatal: ambiguous argument 'HEAD': unknown revision or path not in the working tree.",
    "fatal: Unable to create '/repo/.git/index.lock': File exists.",
    "fatal: invalid gitfile format: /repo/.git",
  ])("does not classify %j as a non-repository", (stderr) => {
    assert.isFalse(isNonRepositoryGitStderr(stderr));
  });
});

it.effect("runs background Git in its own lane so user commands never queue behind it", () =>
  Effect.gen(function* () {
    const gate = yield* Deferred.make<void>();
    const starts = yield* Queue.unbounded<string>();
    const spawner = ChildProcessSpawner.make((command) =>
      Effect.gen(function* () {
        yield* Queue.offer(
          starts,
          ChildProcess.isStandardCommand(command) ? String(command.args[0]) : "",
        );
        return ChildProcessSpawner.makeHandle({
          ...makeSuccessfulHandle("ok"),
          exitCode: Deferred.await(gate).pipe(Effect.as(ChildProcessSpawner.ExitCode(0))),
        });
      }),
    );
    const driver = yield* makeGitVcsDriverCore().pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provide(layerServerConfig),
    );
    const run = (args: ReadonlyArray<string>) =>
      driver.execute({ operation: "test.gitLane", cwd: "/repo", args: [...args] });
    const background = yield* Effect.forEach(
      Array.from({ length: 12 }),
      () => run(["background"]),
      {
        concurrency: "unbounded",
      },
    ).pipe(Effect.provideService(GitVcsDriver.BackgroundGitWork, true), Effect.forkChild);
    const foreground = yield* Effect.forEach(Array.from({ length: 4 }), () => run(["foreground"]), {
      concurrency: "unbounded",
    }).pipe(Effect.forkChild);

    yield* TestClock.adjust("2 seconds");
    const started = yield* Queue.takeAll(starts);
    assert.deepStrictEqual([...started].toSorted(), [
      "background",
      "background",
      "foreground",
      "foreground",
      "foreground",
      "foreground",
    ]);
    yield* Deferred.succeed(gate, undefined);
    assert.equal((yield* Fiber.join(background)).length, 12);
    assert.equal((yield* Fiber.join(foreground)).length, 4);
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

describe("Git output collection", () => {
  // Git writes in arbitrary chunk sizes; one byte per chunk splits every
  // multibyte character across reads.
  const byteChunks = (text: string) =>
    Stream.fromIterable(Array.from(new TextEncoder().encode(text), (byte) => Uint8Array.of(byte)));
  const makeDriver = (output: { stdout?: string; stderr?: string }) =>
    makeGitVcsDriverCore().pipe(
      Effect.provideService(
        ChildProcessSpawner.ChildProcessSpawner,
        ChildProcessSpawner.make(() =>
          Effect.succeed(
            ChildProcessSpawner.makeHandle({
              ...makeSuccessfulHandle(""),
              stdout: byteChunks(output.stdout ?? ""),
              stderr: byteChunks(output.stderr ?? ""),
            }),
          ),
        ),
      ),
    );

  it.effect("returns the same split UTF-8 and NUL output with and without line callbacks", () =>
    Effect.gen(function* () {
      const stdout = "a\\b\0雪\nlast ";
      const stderr = "Receiving é\r\nUpdating 雪\rdone";
      const driver = yield* makeDriver({ stdout, stderr });
      const input = { operation: "test.chunkedGitOutput", cwd: "/repo", args: ["status"] };
      const expected = {
        exitCode: 0,
        stdout,
        stderr,
        stdoutTruncated: false,
        stderrTruncated: false,
      };

      assert.deepEqual(yield* driver.execute(input), expected);

      const stdoutLines: string[] = [];
      const stderrLines: string[] = [];
      const withCallbacks = yield* driver.execute({
        ...input,
        progress: {
          onStdoutLine: (line) => Effect.sync(() => void stdoutLines.push(line)),
          onStderrLine: (line) => Effect.sync(() => void stderrLines.push(line)),
        },
      });
      assert.deepEqual(withCallbacks, expected);
      assert.deepEqual(stdoutLines, ["a\\b\0雪", "last "]);
      assert.deepEqual(stderrLines, ["Receiving é", "Updating 雪", "done"]);
    }).pipe(
      Effect.provide(
        layerServerConfig.pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );

  it.effect("caps output without line callbacks", () =>
    Effect.gen(function* () {
      const driver = yield* makeDriver({ stderr: "é雪\rdone" });
      const input = {
        operation: "test.cappedGitOutput",
        cwd: "/repo",
        args: ["status"],
        maxOutputBytes: 3,
      };

      const truncated = yield* driver.execute({ ...input, appendTruncationMarker: true });
      assert.equal(truncated.stderr, "é\uFFFD");
      assert.isTrue(truncated.stderrTruncated);

      const error = yield* driver.execute(input).pipe(Effect.flip);
      assert.equal(error.outputLength, 4);
      assert.include(error.detail, "exceeded 3 bytes");
    }).pipe(
      Effect.provide(
        layerServerConfig.pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );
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

it.effect.each(["root", "nested", "worktree"] as const)(
  "skips clean filters while the %s index is locked and resumes after unlock",
  (location) =>
    Effect.gen(function* () {
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const repository = yield* makeTmpDir();
      yield* initRepoWithCommit(repository);
      const cwd = location === "worktree" ? yield* makeTmpDir() : repository;
      if (location === "worktree") {
        yield* git(repository, ["worktree", "add", "--detach", cwd]);
      }
      yield* git(cwd, ["config", "filter.probe.clean", "echo clean >> .filter-runs; cat"]);
      yield* writeTextFile(cwd, ".gitattributes", "asset.bin filter=probe\n");
      yield* writeTextFile(cwd, ".gitignore", ".filter-runs\n");
      yield* writeTextFile(cwd, "asset.bin", "original\n");
      yield* git(cwd, ["add", "."]);
      yield* git(cwd, ["commit", "-m", "filtered asset"]);
      NodeFS.utimesSync(path.join(cwd, "asset.bin"), 1, 1);
      const runsPath = path.join(cwd, ".filter-runs");
      yield* fs.remove(runsPath, { force: true });
      const indexPath = yield* git(cwd, ["rev-parse", "--git-path", "index"]);
      const lockPath = `${path.resolve(cwd, indexPath)}.lock`;
      yield* fs.writeFileString(lockPath, "");
      const statusCwd = location === "nested" ? path.join(cwd, "nested") : cwd;
      yield* fs.makeDirectory(statusCwd, { recursive: true });

      for (let poll = 0; poll < 3; poll++) {
        const result = yield* driver.statusDetailsLocal(statusCwd).pipe(Effect.result);
        assert.isTrue(Result.isFailure(result));
        if (Result.isFailure(result)) assert.include(result.failure.detail, "index is locked");
      }
      assert.isFalse(yield* fs.exists(runsPath));
      assert.isTrue(yield* fs.exists(lockPath));

      yield* fs.remove(lockPath);
      const status = yield* driver.statusDetailsLocal(statusCwd);
      assert.isFalse(status.hasWorkingTreeChanges);
      assert.include(yield* fs.readFileString(runsPath), "clean");
    }).pipe(Effect.provide(layerTest)),
);

it.effect.each(["origin", "github"] as const)(
  "recognizes %s as the primary remote after a driver mutation",
  (remoteName) =>
    Effect.gen(function* () {
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const cwd = yield* makeTmpDir();
      const remote = yield* makeTmpDir("git-vcs-driver-remote-");
      yield* initRepoWithCommit(cwd);
      yield* git(remote, ["init", "--bare"]);

      assert.equal((yield* driver.statusDetailsLocal(cwd)).hasOriginRemote, false);
      assert.equal((yield* driver.listRefs({ cwd })).hasPrimaryRemote, false);

      yield* driver.ensureRemote({ cwd, preferredName: remoteName, url: remote });

      assert.equal((yield* driver.statusDetailsLocal(cwd)).hasOriginRemote, true);
      assert.equal((yield* driver.listRefs({ cwd })).hasPrimaryRemote, true);
    }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "refreshes remote status after external init while refs still cache a non-repository",
  () =>
    Effect.gen(function* () {
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const fs = yield* FileSystem.FileSystem;
      const cwd = yield* fs.realPath(yield* makeTmpDir());
      assert.isFalse((yield* driver.listRefs({ cwd })).isRepo);
      yield* git(cwd, ["init"]);

      assert.isFalse((yield* driver.statusDetailsLocal(cwd)).hasOriginRemote);
      yield* driver.ensureRemote({ cwd, preferredName: "origin", url: cwd });
      assert.isTrue((yield* driver.statusDetailsLocal(cwd)).hasOriginRemote);
    }).pipe(Effect.provide(layerTest)),
);

it.effect.each([
  { hookExitCode: 0, commonDirFailure: "none" },
  { hookExitCode: 1, commonDirFailure: "none" },
  { hookExitCode: 0, commonDirFailure: "error" },
  { hookExitCode: 1, commonDirFailure: "error" },
  { hookExitCode: 0, commonDirFailure: "non-repository" },
  { hookExitCode: 1, commonDirFailure: "non-repository" },
])(
  "invalidates sibling worktree refs and status after checkout hook exit $hookExitCode with common-dir failure $commonDirFailure",
  ({ hookExitCode, commonDirFailure }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
        const spawnedArgs: Array<ReadonlyArray<string>> = [];
        let invalidationFailure = "none";
        const spawner = ChildProcessSpawner.make((command) =>
          Effect.gen(function* () {
            if (!ChildProcess.isStandardCommand(command)) {
              return yield* Effect.die("expected a standard Git command");
            }
            spawnedArgs.push(command.args.map(String));
            if (invalidationFailure !== "none" && command.args.includes("--git-common-dir")) {
              if (invalidationFailure === "non-repository") return makeNonRepositoryHandle();
              return ChildProcessSpawner.makeHandle({
                ...makeNonRepositoryHandle(),
                stderr: Stream.encodeText(Stream.make("fatal: could not read repository metadata")),
              });
            }
            return yield* delegate.spawn(command);
          }),
        );
        const driver = yield* makeGitVcsDriverCore().pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        );
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        const path = yield* Path.Path;
        const fs = yield* FileSystem.FileSystem;
        const siblingPath = path.join(yield* makeTmpDir("git-worktrees-"), "sibling");
        yield* git(cwd, ["worktree", "add", "-b", "cache-sibling", siblingPath, "HEAD"]);

        const before = yield* driver.listRefs({ cwd: siblingPath, refresh: true });
        assert.isTrue(before.refs.find((ref) => ref.name === "cache-sibling")?.current);
        const statusBefore = yield* driver.statusDetailsLocal(siblingPath);
        assert.isFalse(statusBefore.hasOriginRemote);
        assert.isFalse(statusBefore.isDefaultBranch);
        yield* driver.listRefs({ cwd, refresh: true });
        yield* git(cwd, ["checkout", "-b", "creator-current"]);
        yield* writeTextFile(
          cwd,
          ".git/hooks/post-checkout",
          "#!/bin/sh\n" +
            "git remote add origin https://example.invalid/repo.git || exit 2\n" +
            "git update-ref refs/remotes/origin/cache-sibling HEAD || exit 2\n" +
            "git symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/cache-sibling || exit 2\n" +
            `exit ${hookExitCode}\n`,
        );
        yield* fs.chmod(path.join(cwd, ".git/hooks/post-checkout"), 0o755);
        const worktreePath = path.join(yield* makeTmpDir("git-worktrees-"), "created");
        spawnedArgs.length = 0;
        invalidationFailure = commonDirFailure;

        const created = yield* driver
          .createWorktree({
            cwd,
            path: worktreePath,
            refName: initialBranch,
            newRefName: "feature/cache-created",
          })
          .pipe(Effect.result);

        assert.equal(Result.isSuccess(created), hookExitCode === 0);
        if (Result.isFailure(created)) {
          assert.equal(created.failure.operation, "GitVcsDriver.createWorktree");
          assert.equal(created.failure.detail, "git worktree add failed");
          assert.equal(created.failure.exitCode, hookExitCode);
        }
        const metadataQueries = spawnedArgs.filter((args) => args.includes("--git-common-dir"));
        assert.deepStrictEqual(
          metadataQueries,
          Array.from({ length: 2 }, () => ["rev-parse", "--git-common-dir"]),
        );
        assert.isFalse(spawnedArgs.some((args) => args.includes("symbolic-ref")));
        invalidationFailure = "none";

        spawnedArgs.length = 0;
        const creatorStatus = yield* driver.statusDetailsLocal(cwd);
        assert.equal(creatorStatus.branch, "creator-current");
        assert.isTrue(spawnedArgs.some((args) => args.includes("--git-common-dir")));
        const siblingRefs = yield* driver.listRefs({ cwd: siblingPath });
        const createdRef = siblingRefs.refs.find((ref) => ref.name === "feature/cache-created");
        assert.isDefined(createdRef?.worktreePath);
        assert.equal(
          NodeFS.realpathSync.native(createdRef!.worktreePath!),
          NodeFS.realpathSync.native(worktreePath),
        );
        assert.isTrue(siblingRefs.hasPrimaryRemote);
        assert.isTrue(siblingRefs.refs.find((ref) => ref.name === "cache-sibling")?.current);
        const statusAfter = yield* driver.statusDetailsLocal(siblingPath);
        assert.isTrue(statusAfter.hasOriginRemote);
        assert.isTrue(statusAfter.isDefaultBranch);
        const creatorRefs = yield* driver.listRefs({ cwd });
        assert.isTrue(creatorRefs.refs.find((ref) => ref.name === "creator-current")?.current);
        assert.isFalse(creatorRefs.refs.find((ref) => ref.name === initialBranch)?.current);
      }),
    ).pipe(Effect.provide(layerTest)),
);

it.effect.each(["branch", "detached", "nested", "aliased-root", "aliased-nested"] as const)(
  "discovers only the common directory during worktree creation from %s",
  (location) =>
    Effect.scoped(
      Effect.gen(function* () {
        const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
        const spawnedArgs: Array<ReadonlyArray<string>> = [];
        const spawner = ChildProcessSpawner.make((command) => {
          if (ChildProcess.isStandardCommand(command)) spawnedArgs.push(command.args.map(String));
          return delegate.spawn(command);
        });
        const driver = yield* makeGitVcsDriverCore().pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        );
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        const path = yield* Path.Path;
        if (location === "detached") yield* git(cwd, ["checkout", "--detach"]);
        const isNested = location === "nested" || location === "aliased-nested";
        const physicalCwd = isNested ? path.join(cwd, "nested") : cwd;
        const fs = yield* FileSystem.FileSystem;
        yield* fs.makeDirectory(physicalCwd, { recursive: true });
        const isAliased = location === "aliased-root" || location === "aliased-nested";
        const creationCwd = isAliased
          ? path.join(yield* makeTmpDir("git-alias-"), "link")
          : physicalCwd;
        if (isAliased) NodeFS.symlinkSync(physicalCwd, creationCwd, "junction");
        const worktreePath = path.join(yield* makeTmpDir("git-worktrees-"), "cold");

        yield* driver.createWorktree({
          cwd: creationCwd,
          path: worktreePath,
          refName: initialBranch,
          newRefName: "feature/cold",
        });

        assert.equal(spawnedArgs.filter((args) => args.includes("--git-common-dir")).length, 2);
        assert.isFalse(spawnedArgs.some((args) => args.includes("--show-toplevel")));
        assert.isFalse(spawnedArgs.some((args) => args.includes("symbolic-ref")));
        spawnedArgs.length = 0;
        const originalStatus = yield* driver.statusDetailsLocal(creationCwd);
        assert.equal(originalStatus.branch, location === "detached" ? null : initialBranch);
        const originalRefs = yield* driver.listRefs({ cwd: creationCwd });
        assert.equal(originalRefs.isAtRepositoryRoot, !isNested);
        assert.deepStrictEqual(
          originalRefs.refs.filter((ref) => ref.current).map((ref) => ref.name),
          location === "detached" ? [] : [initialBranch],
        );
        assert.equal(spawnedArgs.filter((args) => args.includes("--git-common-dir")).length, 1);
        const refs = yield* driver.listRefs({ cwd: worktreePath });
        assert.isTrue(refs.refs.find((ref) => ref.name === "feature/cold")?.current);
        assert.equal(
          yield* git(worktreePath, ["rev-parse", "HEAD"]),
          yield* git(cwd, ["rev-parse", "HEAD"]),
        );
      }),
    ).pipe(Effect.provide(layerTest)),
);

it.effect.each(["bare", "unborn"] as const)(
  "invalidates a %s repository after worktree creation",
  (state) =>
    Effect.scoped(
      Effect.gen(function* () {
        const source = yield* makeTmpDir();
        const cwd = yield* makeTmpDir("git-discovery-fallback-");
        if (state === "bare") {
          yield* initRepoWithCommit(source);
          yield* git(source, ["clone", "--bare", source, cwd]);
        } else {
          yield* git(cwd, ["init"]);
        }
        const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
        const spawnedArgs: Array<ReadonlyArray<string>> = [];
        const spawner = ChildProcessSpawner.make((command) => {
          if (ChildProcess.isStandardCommand(command)) spawnedArgs.push(command.args.map(String));
          return delegate.spawn(
            state === "bare" ? ChildProcess.setEnv(command, { GIT_DIR: cwd }) : command,
          );
        });
        const driver = yield* makeGitVcsDriverCore().pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        );
        const path = yield* Path.Path;
        const worktreePath = path.join(yield* makeTmpDir("git-worktrees-"), "fallback");
        const result = yield* driver
          .createWorktree({
            cwd,
            path: worktreePath,
            refName: "HEAD",
            newRefName: "feature/fallback",
          })
          .pipe(Effect.result);
        assert.equal(Result.isSuccess(result), state === "bare");
        if (Result.isFailure(result)) {
          assert.equal(result.failure.operation, "GitVcsDriver.createWorktree.createBranch");
          assert.equal(result.failure.detail, "git branch failed");
        }
        assert.equal(
          spawnedArgs.filter((args) => args.includes("--git-common-dir")).length,
          state === "bare" ? 2 : 1,
        );
        assert.isFalse(spawnedArgs.some((args) => args[0] === "symbolic-ref"));
        spawnedArgs.length = 0;
        const refs = yield* driver.listRefs({ cwd });
        assert.isTrue(refs.isRepo);
        if (state === "bare") {
          assert.isTrue(refs.refs.some((ref) => ref.name === "feature/fallback"));
        } else {
          assert.isEmpty(refs.refs);
        }
        assert.equal(
          spawnedArgs.filter((args) => args.includes("--git-common-dir")).length,
          state === "bare" ? 2 : 1,
        );
      }),
    ).pipe(Effect.provide(layerTest)),
);

it.effect("reads the project's own repository when the server inherited GIT_DIR", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const cwd = yield* makeTmpDir();
      const other = yield* makeTmpDir();
      const { initialBranch } = yield* initRepoWithCommit(cwd);
      yield* initRepoWithCommit(other);
      yield* git(other, ["switch", "-c", "other-repository"]);
      const driver = yield* GitVcsDriver.GitVcsDriver;
      yield* Effect.addFinalizer(() => Effect.sync(() => vi.unstubAllEnvs()));
      vi.stubEnv("GIT_DIR", path.join(other, ".git"));
      assert.equal((yield* driver.statusDetailsLocal(cwd)).branch, initialBranch);
      const refs = yield* driver.listRefs({ cwd });
      assert.isFalse(refs.refs.some((ref) => ref.name === "other-repository"));
    }),
  ).pipe(Effect.provide(layerTest)),
);

it.effect("reads a branch whose name starts with a parenthesis as attached", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      yield* initRepoWithCommit(cwd);
      yield* git(cwd, ["switch", "-c", "(topic"]);
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const status = yield* driver.statusDetailsLocal(cwd, { includeDivergence: false });
      assert.equal(status.branch, "(topic");
    }),
  ).pipe(Effect.provide(layerTest)),
);

it.effect.each(["an existing", "a new"] as const)(
  "follows a checkout of %s branch made outside the driver after refs were cached",
  (branch) =>
    Effect.scoped(
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        if (branch === "an existing") yield* git(cwd, ["branch", "feature/outside"]);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        yield* driver.listRefs({ cwd });

        yield* git(
          cwd,
          branch === "an existing"
            ? ["switch", "feature/outside"]
            : ["switch", "-c", "feature/outside"],
        );

        const refs = (yield* driver.listRefs({ cwd })).refs;
        const previous = refs.find((ref) => ref.name === initialBranch);
        assert.isTrue(refs.find((ref) => ref.name === "feature/outside")?.current);
        assert.isFalse(previous?.current);
        assert.isNull(previous?.worktreePath ?? null);
      }),
    ).pipe(Effect.provide(layerTest)),
);

it.effect.each(["on a branch", "detached", "unborn"] as const)(
  "reuses the cached repository layout for review requests when %s",
  (state) =>
    Effect.scoped(
      Effect.gen(function* () {
        const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
        const spawnedArgs: Array<ReadonlyArray<string>> = [];
        const spawner = ChildProcessSpawner.make((command) => {
          if (ChildProcess.isStandardCommand(command)) spawnedArgs.push(command.args.map(String));
          return delegate.spawn(command);
        });
        const driver = yield* makeGitVcsDriverCore().pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        );
        const discoveries = () => {
          const spawned = (matches: (args: ReadonlyArray<string>) => boolean) =>
            spawnedArgs.filter(matches).length;
          const counts = {
            commonDir: spawned((args) => args.includes("--git-common-dir")),
            worktreeRoot: spawned((args) => args.includes("--show-toplevel")),
            branch: spawned((args) => args.includes("symbolic-ref") && args.includes("HEAD")),
          };
          spawnedArgs.length = 0;
          return counts;
        };
        const warm = { commonDir: 0, worktreeRoot: 0, branch: 0 };
        const branchRead = { ...warm, branch: 1 };
        const cwd = yield* makeTmpDir();
        if (state === "unborn") {
          yield* git(cwd, ["init", "-b", "main"]);
        } else {
          yield* initRepoWithCommit(cwd);
          yield* writeTextFile(cwd, "committed.txt", "committed\n");
          yield* git(cwd, ["add", "."]);
          yield* git(cwd, ["commit", "-m", "add file"]);
          if (state === "detached") yield* git(cwd, ["checkout", "--detach"]);
        }
        yield* writeTextFile(cwd, "new.txt", "new\n");
        spawnedArgs.length = 0;

        const workingTreeFile = {
          cwd,
          file: { path: "new.txt", previousPath: null, sourceKind: "working-tree" },
        } as const;
        const workingTree = yield* driver.getReviewDiffPreview(workingTreeFile);
        assert.deepStrictEqual(discoveries(), { commonDir: 1, worktreeRoot: 1, branch: 0 });
        assert.deepStrictEqual(
          workingTree.sources
            .find((source) => source.kind === "working-tree")!
            .files!.map((file) => file.path),
          ["new.txt"],
        );
        yield* driver.getReviewDiffPreview(workingTreeFile);
        assert.deepStrictEqual(discoveries(), warm);

        if (state !== "unborn") {
          const commitSha = yield* git(cwd, ["rev-parse", "HEAD"]);
          const commit = yield* driver.getReviewDiffPreview({
            cwd,
            commitSha,
            file: { path: "committed.txt", previousPath: null, sourceKind: "commit" },
          });
          assert.deepStrictEqual(discoveries(), warm);
          assert.include(commit.sources[0]!.diff, "+committed");
        }

        const headRef = (preview: Effect.Success<ReturnType<typeof driver.getReviewDiffPreview>>) =>
          preview.sources.find((entry) => entry.kind === "branch-range")!.headRef;
        const general = yield* driver.getReviewDiffPreview({ cwd });
        assert.deepStrictEqual(discoveries(), branchRead);
        assert.equal(
          headRef(general),
          state === "detached" ? "HEAD" : yield* git(cwd, ["branch", "--show-current"]),
        );

        // A checkout made outside the driver is visible to the next request.
        if (state !== "detached") yield* git(cwd, ["checkout", "-b", "outside-checkout"]);
        const afterCheckout = yield* driver.getReviewDiffPreview({ cwd });
        assert.deepStrictEqual(discoveries(), branchRead);
        if (state !== "detached") assert.equal(headRef(afterCheckout), "outside-checkout");

        // A file read under that preview reuses its merge base instead of resolving it again.
        const branchFile = yield* driver.getReviewDiffPreview({
          cwd,
          mergeBase: afterCheckout.sources.find((entry) => entry.kind === "branch-range")!
            .mergeBase!,
          file: { path: "new.txt", previousPath: null, sourceKind: "branch-range" },
        });
        assert.isFalse(spawnedArgs.some((args) => args.includes("merge-base")));
        assert.deepStrictEqual(discoveries(), warm);
        assert.deepStrictEqual(
          branchFile.sources
            .find((source) => source.kind === "branch-range")!
            .files!.map((file) => file.path),
          ["new.txt"],
        );

        yield* driver.getReviewBranchCommits({ cwd });
        assert.deepStrictEqual(discoveries(), branchRead);

        // A cached layout must not outlive a removed cwd.
        yield* (yield* FileSystem.FileSystem).remove(cwd, { recursive: true });
        assert.isEmpty((yield* driver.getReviewDiffPreview(workingTreeFile)).sources);
        assert.isEmpty((yield* driver.getReviewDiffPreview({ cwd })).sources);
      }),
    ).pipe(Effect.provide(layerTest)),
);

it.effect("resolves a branch's base once while its refs and branch config are unchanged", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
      const spawnedArgs: Array<ReadonlyArray<string>> = [];
      let failRemoteLookup = false;
      const spawner = ChildProcessSpawner.make((command) => {
        if (!ChildProcess.isStandardCommand(command)) return delegate.spawn(command);
        spawnedArgs.push(command.args.map(String));
        return failRemoteLookup && command.args.includes("remote")
          ? Effect.fail(
              PlatformError.systemError({
                _tag: "Unknown",
                module: "ChildProcess",
                method: "spawn",
              }),
            )
          : delegate.spawn(command);
      });
      const driver = yield* makeGitVcsDriverCore().pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
      const cwd = yield* makeTmpDir();
      yield* initRepoWithCommit(cwd);
      yield* git(cwd, ["checkout", "-b", "feature/x"]);
      yield* writeTextFile(cwd, "feature.txt", "feature\n");
      yield* git(cwd, ["add", "."]);
      yield* git(cwd, ["commit", "-m", "feature"]);
      const lookups = () => {
        const count = spawnedArgs.filter((args) =>
          args.includes("branch.feature/x.prismux-merge-base-ref"),
        ).length;
        spawnedArgs.length = 0;
        return count;
      };
      spawnedArgs.length = 0;

      // One thread switch: two local status reads and the two diff preview passes.
      yield* driver.statusDetailsLocal(cwd);
      yield* driver.statusDetailsLocal(cwd);
      const tracked = yield* driver.getReviewDiffPreview({ cwd, trackedOnly: true });
      assert.isDefined(tracked.completionToken);
      assert.equal(lookups(), 1);
      // The complete pass adds only the untracked listing to the tracked pass it follows.
      const complete = yield* driver.getReviewDiffPreview({
        cwd,
        completionToken: tracked.completionToken!,
      });
      assert.deepStrictEqual(
        spawnedArgs.map((args) => args.find((arg) => !arg.startsWith("-") && !arg.includes("="))),
        ["ls-files"],
      );
      assert.isUndefined(complete.incomplete);
      assert.deepStrictEqual(complete.sources, tracked.sources);
      spawnedArgs.length = 0;
      // A token is used once, and untracked files are still diffed when there are some.
      yield* writeTextFile(cwd, "untracked.txt", "untracked\n");
      const second = yield* driver.getReviewDiffPreview({ cwd, trackedOnly: true });
      const withUntracked = yield* driver.getReviewDiffPreview({
        cwd,
        completionToken: second.completionToken!,
      });
      assert.include(
        withUntracked.sources.flatMap((source) => source.files?.map((file) => file.path) ?? []),
        "untracked.txt",
      );
      const reused = yield* driver.getReviewDiffPreview({
        cwd,
        completionToken: tracked.completionToken!,
      });
      assert.deepStrictEqual(reused.sources, withUntracked.sources);
      yield* (yield* FileSystem.FileSystem).remove(`${cwd}/untracked.txt`);
      yield* driver.statusDetailsLocal(cwd);
      spawnedArgs.length = 0;

      // Git for Windows' no-op `fetch --dry-run` touches a refs directory without moving a ref.
      NodeFS.utimesSync(`${cwd}/.git/refs/heads`, 1_893_456_000, 1_893_456_000);
      yield* driver.statusDetailsLocal(cwd);
      assert.equal(lookups(), 0);

      yield* git(cwd, ["config", "branch.feature/x.prismux-merge-base-ref", "refs/heads/main"]);
      yield* driver.statusDetailsLocal(cwd);
      assert.equal(lookups(), 1);

      const includeDir = yield* makeTmpDir();
      const includedConfig = `${includeDir}/included.gitconfig`;
      yield* git(cwd, ["config", "include.path", includedConfig]);
      yield* driver.statusDetailsLocal(cwd);
      lookups();
      yield* git(cwd, [
        "config",
        "--file",
        includedConfig,
        "branch.feature/x.t3-merge-base",
        "main",
      ]);
      yield* driver.statusDetailsLocal(cwd);
      assert.equal(lookups(), 1);

      // A fallback forced by a failed remote lookup is resolved again once git recovers.
      yield* git(cwd, [
        "config",
        "--file",
        includedConfig,
        "--unset",
        "branch.feature/x.t3-merge-base",
      ]);
      yield* git(cwd, ["config", "--unset", "branch.feature/x.prismux-merge-base-ref"]);
      failRemoteLookup = true;
      yield* driver.getReviewDiffPreview({ cwd });
      failRemoteLookup = false;
      lookups();
      yield* driver.getReviewDiffPreview({ cwd });
      yield* driver.getReviewDiffPreview({ cwd });
      assert.equal(lookups(), 1);
    }),
  ).pipe(Effect.provide(layerTest)),
);

it.effect.each([
  { kind: "working-tree", request: { sourceKind: "working-tree" } },
  { kind: "commit", request: { sourceKind: "commit", commitSha: "HEAD" } },
] as const)("keeps $kind review requests safe without a worktree root", ({ request }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
      const bareRoot = yield* makeTmpDir("git-review-bare-");
      const spawner = ChildProcessSpawner.make((command) =>
        delegate.spawn(
          ChildProcess.isStandardCommand(command) && command.options.cwd === bareRoot
            ? ChildProcess.setEnv(command, { GIT_DIR: bareRoot })
            : command,
        ),
      );
      const driver = yield* makeGitVcsDriverCore().pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
      const path = yield* Path.Path;
      const file = { path: "README.md", previousPath: null, sourceKind: request.sourceKind };
      const input = (cwd: string) => ({
        cwd,
        file,
        ...("commitSha" in request ? { commitSha: request.commitSha } : {}),
      });
      const source = yield* makeTmpDir();
      yield* initRepoWithCommit(source);
      yield* git(source, ["clone", "--bare", source, bareRoot]);
      const nonRepository = yield* makeTmpDir();
      for (const cwd of [bareRoot, nonRepository, path.join(nonRepository, "missing")]) {
        assert.isEmpty((yield* driver.getReviewDiffPreview(input(cwd))).sources);
      }

      const brokenConfig = yield* makeTmpDir();
      yield* initRepoWithCommit(brokenConfig);
      yield* writeTextFile(brokenConfig, ".git/config", "[broken");
      const error = yield* driver.getReviewDiffPreview(input(brokenConfig)).pipe(Effect.flip);
      assert.equal(error.operation, "GitVcsDriver.resolveRepositoryPaths.commonDir");
    }),
  ).pipe(Effect.provide(layerTest)),
);

it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "preserves embedded newlines in repository paths after worktree creation",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const fs = yield* FileSystem.FileSystem;
        const cwd = path.join(yield* makeTmpDir(), "repo\nwith-newline");
        yield* fs.makeDirectory(cwd);
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const worktreePath = path.join(yield* makeTmpDir("git-worktrees-"), "newline");
        yield* driver.createWorktree({
          cwd,
          path: worktreePath,
          refName: initialBranch,
          newRefName: "feature/newline",
        });
        const status = yield* driver.statusDetailsLocal(cwd);
        assert.equal(status.branch, initialBranch);
        const refs = yield* driver.listRefs({ cwd });
        assert.isTrue(refs.refs.find((ref) => ref.name === initialBranch)?.current);
        assert.isTrue(refs.refs.some((ref) => ref.name === "feature/newline"));
      }),
    ).pipe(Effect.provide(layerTest)),
);

it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "preserves a trailing carriage return in the repository root after creation through an alias",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const fs = yield* FileSystem.FileSystem;
        const sandbox = yield* makeTmpDir();
        const repository = path.join(sandbox, "repo\r");
        const cwd = path.join(sandbox, "alias");
        yield* fs.makeDirectory(repository);
        const { initialBranch } = yield* initRepoWithCommit(repository);
        NodeFS.symlinkSync(repository, cwd, "junction");
        const driver = yield* GitVcsDriver.GitVcsDriver;
        yield* driver.createWorktree({
          cwd,
          path: path.join(yield* makeTmpDir("git-worktrees-"), "created"),
          refName: initialBranch,
          newRefName: "feature/carriage-return",
        });
        const status = yield* driver.statusDetailsLocal(cwd);
        assert.equal(status.workingTree.rootPath, NodeFS.realpathSync.native(repository));
        assert.equal(status.branch, initialBranch);
        const refs = yield* driver.listRefs({ cwd });
        assert.isTrue(refs.isAtRepositoryRoot);
        assert.isTrue(refs.refs.some((ref) => ref.name === "feature/carriage-return"));
      }),
    ).pipe(Effect.provide(layerTest)),
);

it.effect(
  "reads fresh metadata when another mutation completes during common-directory discovery",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        yield* initRepoWithCommit(cwd);
        const commit = yield* git(cwd, ["rev-parse", "HEAD"]);
        const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
        const discoveryComplete = yield* Deferred.make<void>();
        const releaseDiscovery = yield* Deferred.make<void>();
        let holdDiscovery = false;
        const spawner = ChildProcessSpawner.make((command) =>
          Effect.gen(function* () {
            const handle = yield* delegate.spawn(command);
            if (
              !holdDiscovery ||
              !ChildProcess.isStandardCommand(command) ||
              !command.args.includes("--git-common-dir")
            )
              return handle;
            holdDiscovery = false;
            const output = yield* Stream.runCollect(handle.stdout);
            yield* handle.exitCode;
            yield* Deferred.succeed(discoveryComplete, undefined);
            yield* Deferred.await(releaseDiscovery);
            return ChildProcessSpawner.makeHandle({
              ...handle,
              stdout: Stream.fromIterable(output),
            });
          }),
        );
        const driver = yield* makeGitVcsDriverCore().pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        );
        yield* driver.listRefs({ cwd, refresh: true });
        const path = yield* Path.Path;
        const worktreePath = path.join(yield* makeTmpDir("git-worktrees-"), "concurrent");
        holdDiscovery = true;
        const creation = yield* driver
          .createWorktree({
            cwd,
            path: worktreePath,
            refName: "HEAD",
            newRefName: "feature/concurrent",
          })
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* Effect.gen(function* () {
          yield* Deferred.await(discoveryComplete);
          yield* driver.switchRef({ cwd, refName: commit });
        }).pipe(Effect.ensuring(Deferred.succeed(releaseDiscovery, undefined)));
        const created = yield* Fiber.join(creation);
        assert.equal(created.worktree.path, worktreePath);
        const refs = yield* driver.listRefs({ cwd });
        assert.isEmpty(refs.refs.filter((ref) => ref.current));
        assert.isTrue(refs.refs.some((ref) => ref.name === "feature/concurrent"));
        assert.equal((yield* driver.statusDetailsLocal(cwd)).branch, null);
      }),
    ).pipe(Effect.provide(layerTest)),
);

it.effect("invalidates cached metadata after interrupted worktree creation", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      yield* initRepoWithCommit(cwd);
      const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
      const discoveryComplete = yield* Deferred.make<void>();
      const releaseDiscovery = yield* Deferred.make<void>();
      let holdDiscovery = false;
      const spawner = ChildProcessSpawner.make((command) =>
        Effect.gen(function* () {
          const handle = yield* delegate.spawn(command);
          if (
            !holdDiscovery ||
            !ChildProcess.isStandardCommand(command) ||
            !command.args.includes("--git-common-dir")
          )
            return handle;
          holdDiscovery = false;
          const output = yield* Stream.runCollect(handle.stdout);
          yield* handle.exitCode;
          yield* Deferred.succeed(discoveryComplete, undefined);
          yield* Deferred.await(releaseDiscovery);
          return ChildProcessSpawner.makeHandle({ ...handle, stdout: Stream.fromIterable(output) });
        }),
      );
      const driver = yield* makeGitVcsDriverCore().pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
      yield* driver.listRefs({ cwd, refresh: true });
      yield* driver.statusDetailsLocal(cwd);
      yield* git(cwd, ["checkout", "-b", "creator-current"]);
      const path = yield* Path.Path;
      const worktreePath = path.join(yield* makeTmpDir("git-worktrees-"), "interrupted");
      holdDiscovery = true;
      const creation = yield* driver
        .createWorktree({
          cwd,
          path: worktreePath,
          refName: "HEAD",
          newRefName: "feature/interrupted",
        })
        .pipe(Effect.forkChild({ startImmediately: true }));
      const cancellation = yield* Effect.gen(function* () {
        yield* Deferred.await(discoveryComplete);
        return yield* Fiber.interrupt(creation).pipe(Effect.forkChild({ startImmediately: true }));
      }).pipe(Effect.ensuring(Deferred.succeed(releaseDiscovery, undefined)));
      yield* Fiber.join(cancellation);
      const exit = yield* Fiber.await(creation);
      assert.isTrue(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause));
      const refs = yield* driver.listRefs({ cwd });
      assert.isTrue(refs.refs.find((ref) => ref.name === "creator-current")?.current);
      const interruptedRef = refs.refs.find((ref) => ref.name === "feature/interrupted");
      assert.isDefined(interruptedRef?.worktreePath);
      assert.equal(
        NodeFS.realpathSync.native(interruptedRef!.worktreePath!),
        NodeFS.realpathSync.native(worktreePath),
      );
      assert.equal((yield* driver.statusDetailsLocal(cwd)).branch, "creator-current");
      const nextPath = path.join(yield* makeTmpDir("git-worktrees-"), "after-interruption");
      yield* driver.createWorktree({
        cwd,
        path: nextPath,
        refName: "HEAD",
        newRefName: "feature/after",
      });
      assert.isTrue(
        (yield* driver.listRefs({ cwd })).refs.some((ref) => ref.name === "feature/after"),
      );
    }),
  ).pipe(Effect.provide(layerTest)),
);

describe("pullCurrentBranch", () => {
  // A fast-forward that prints over 1 MB takes thousands of files, so the real pull's output is
  // padded past the cap instead.
  const withPaddedPull = (
    stream: "stdout" | "stderr",
    onPull?: (args: ReadonlyArray<string>) => void,
  ) =>
    Effect.gen(function* () {
      const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
      const padding = new Uint8Array(1_000_001).fill(0x20);
      const paddingSpawner = ChildProcessSpawner.make((command) =>
        Effect.gen(function* () {
          const handle = yield* delegate.spawn(command);
          const isPull =
            ChildProcess.isStandardCommand(command) &&
            command.args.includes("pull") &&
            command.args.includes("--ff-only");
          if (isPull) onPull?.(command.args.map(String));
          return isPull
            ? ChildProcessSpawner.makeHandle({
                ...handle,
                [stream]: Stream.concat(handle[stream], Stream.make(padding)),
              })
            : handle;
        }),
      );
      return yield* makeGitVcsDriverCore().pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, paddingSpawner),
      );
    });

  const cloneBehindRemote = Effect.gen(function* () {
    const cwd = yield* makeTmpDir();
    const remote = yield* makeTmpDir("git-vcs-driver-remote-");
    const updater = yield* makeTmpDir("git-vcs-driver-updater-");
    const { initialBranch } = yield* initRepoWithCommit(cwd);
    yield* git(remote, ["init", "--bare"]);
    yield* git(cwd, ["remote", "add", "origin", remote]);
    yield* git(cwd, ["push", "-u", "origin", initialBranch]);
    yield* git(updater, ["clone", remote, "."]);
    yield* git(updater, ["config", "user.email", "test@test.com"]);
    yield* git(updater, ["config", "user.name", "Test"]);
    yield* writeTextFile(updater, "remote.txt", "remote\n");
    yield* git(updater, ["add", "remote.txt"]);
    yield* git(updater, ["commit", "-m", "remote commit"]);
    yield* git(updater, ["push", "origin", initialBranch]);
    return {
      cwd,
      remote,
      updater,
      initialBranch,
      remoteHead: yield* git(updater, ["rev-parse", "HEAD"]),
    };
  });

  it.effect("resolves a status waiter when Pull claims its queued fetch", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { cwd, remoteHead } = yield* cloneBehindRemote;
        const blockers: string[] = [];
        for (let index = 0; index < 4; index++) {
          const blocker = yield* cloneBehindRemote;
          blockers.push(NodeFS.realpathSync.native(blocker.cwd));
        }
        const targetPath = NodeFS.realpathSync.native(cwd);
        const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
        const release = yield* Deferred.make<void>();
        const blockersStarted = yield* Deferred.make<void>();
        const targetEntered = yield* Deferred.make<void>();
        let running = 0;
        let targetFetches = 0;
        let waiterSucceeded = false;
        const spawner = ChildProcessSpawner.make((command) =>
          Effect.gen(function* () {
            const handle = yield* delegate.spawn(command);
            if (!ChildProcess.isStandardCommand(command) || !command.args.includes("fetch"))
              return handle;
            const commandCwd = String(command.options.cwd);
            if (commandCwd === targetPath) targetFetches++;
            if (blockers.includes(commandCwd)) {
              running++;
              if (running === 4) yield* Deferred.succeed(blockersStarted, undefined);
              yield* Deferred.await(release);
            }
            return handle;
          }),
        );
        const driver = yield* makeGitVcsDriverCore().pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        );
        const tracer = Tracer.make({
          span(options) {
            const span = new Tracer.NativeSpan(options);
            if (options.name === "GitVcsDriver.fetchRemoteForStatus.wait") {
              const attribute = span.attribute.bind(span);
              span.attribute = (key, value) => {
                attribute(key, value);
                if (key === "statusFetch.joining") Deferred.doneUnsafe(targetEntered, Effect.void);
              };
              const end = span.end.bind(span);
              span.end = (endTime, exit) => {
                waiterSucceeded = Exit.isSuccess(exit);
                end(endTime, exit);
              };
            }
            return span;
          },
        });
        yield* Effect.gen(function* () {
          for (const blocker of blockers) {
            yield* driver.statusDetailsRemote(blocker).pipe(Effect.forkChild);
          }
          yield* Deferred.await(blockersStarted);
          const status = yield* driver
            .statusDetailsRemote(cwd)
            .pipe(Effect.withTracer(tracer), Effect.forkChild({ startImmediately: true }));
          yield* Deferred.await(targetEntered);
          const pull = yield* driver.pullCurrentBranch(cwd);
          const refreshed = yield* Fiber.join(status);
          assert.equal(pull.status, "pulled");
          assert.equal(yield* git(cwd, ["rev-parse", "HEAD"]), remoteHead);
          assert.isTrue(waiterSucceeded);
          assert.equal(refreshed.behindCount, 0);
          assert.equal(targetFetches, 0);
        }).pipe(Effect.ensuring(Deferred.succeed(release, undefined)));
      }),
    ).pipe(Effect.provide(layerTest)),
  );

  it.effect("the startup pull waits for a status fetch that runs past five seconds", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { cwd, remoteHead } = yield* cloneBehindRemote;
        const targetPath = NodeFS.realpathSync.native(cwd);
        const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
        const fetchHeld = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        let held = false;
        const spawner = ChildProcessSpawner.make((command) =>
          Effect.gen(function* () {
            if (
              !held &&
              ChildProcess.isStandardCommand(command) &&
              command.args.includes("fetch") &&
              String(command.options.cwd) === targetPath
            ) {
              held = true;
              yield* Deferred.succeed(fetchHeld, undefined);
              yield* Deferred.await(release);
            }
            return yield* delegate.spawn(command);
          }),
        );
        const driver = yield* makeGitVcsDriverCore().pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        );
        const startup = yield* autoPullProjects(
          [{ id: ProjectId.make("behind"), workspaceRoot: cwd, autoPull: true }],
          { ...DEFAULT_SERVER_SETTINGS, defaultAutoPull: true },
        ).pipe(Effect.provideService(GitVcsDriver.GitVcsDriver, driver), Effect.forkChild);
        yield* Deferred.await(fetchHeld);
        yield* TestClock.adjust("6 seconds");
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(startup);
        assert.equal(yield* git(cwd, ["rev-parse", "HEAD"]), remoteHead);
      }),
    ).pipe(Effect.provide(layerTest)),
  );

  const claimedFetchFallbacks = ["diverged", "interrupted", "upstream-only"] as const;

  it.effect.each(claimedFetchFallbacks)(
    "falls back to the claimed status fetch when Pull is %s",
    (failure) =>
      Effect.scoped(
        Effect.gen(function* () {
          const { cwd, updater, remoteHead } = yield* cloneBehindRemote;
          if (failure === "upstream-only") {
            yield* git(updater, ["push", "origin", "HEAD:refs/heads/other"]);
            yield* writeTextFile(cwd, ".git/refs/remotes/origin/other.lock", "");
          }
          if (failure === "diverged") {
            yield* writeTextFile(cwd, "local.txt", "local\n");
            yield* git(cwd, ["add", "local.txt"]);
            yield* git(cwd, ["commit", "-m", "local commit"]);
          }
          const blockers: string[] = [];
          for (let index = 0; index < 4; index++) {
            const blocker = yield* cloneBehindRemote;
            blockers.push(NodeFS.realpathSync.native(blocker.cwd));
          }
          const targetPath = NodeFS.realpathSync.native(cwd);
          const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
          const release = yield* Deferred.make<void>();
          const blockersStarted = yield* Deferred.make<void>();
          const targetEntered = yield* Deferred.make<void>();
          const targetFetchStarted = yield* Deferred.make<void>();
          const pullBeforeFetch = yield* Deferred.make<void>();
          const releasePull = yield* Deferred.make<void>();
          let running = 0;
          let targetFetches = 0;
          let waiterSucceeded = false;
          let targetFetchExitCode: number | undefined;
          const spawner = ChildProcessSpawner.make((command) =>
            Effect.gen(function* () {
              if (ChildProcess.isStandardCommand(command)) {
                const commandCwd = NodeFS.realpathSync.native(String(command.options.cwd));
                if (
                  commandCwd === targetPath &&
                  failure === "interrupted" &&
                  command.args[0] === "rev-parse" &&
                  command.args[1] === "HEAD" &&
                  command.args.length === 2
                ) {
                  yield* Deferred.succeed(pullBeforeFetch, undefined);
                  yield* Deferred.await(releasePull);
                }
              }
              const handle = yield* delegate.spawn(command);
              // A status fetch downloads once, then fetches again only to move refs.
              if (!ChildProcess.isStandardCommand(command) || !command.args.includes("--dry-run"))
                return handle;
              const commandCwd = String(command.options.cwd);
              if (commandCwd === targetPath) {
                targetFetches++;
                yield* Deferred.succeed(targetFetchStarted, undefined);
                return ChildProcessSpawner.makeHandle({
                  ...handle,
                  exitCode: handle.exitCode.pipe(
                    Effect.tap((exitCode) =>
                      Effect.sync(() => {
                        targetFetchExitCode = exitCode;
                      }),
                    ),
                  ),
                });
              }
              if (blockers.includes(commandCwd)) {
                running++;
                if (running === 4) yield* Deferred.succeed(blockersStarted, undefined);
                yield* Deferred.await(release);
              }
              return handle;
            }),
          );
          const driver = yield* makeGitVcsDriverCore().pipe(
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          );
          const tracer = Tracer.make({
            span(options) {
              const span = new Tracer.NativeSpan(options);
              if (options.name === "GitVcsDriver.fetchRemoteForStatus.wait") {
                const attribute = span.attribute.bind(span);
                span.attribute = (key, value) => {
                  attribute(key, value);
                  if (key === "statusFetch.joining")
                    Deferred.doneUnsafe(targetEntered, Effect.void);
                };
                const end = span.end.bind(span);
                span.end = (endTime, exit) => {
                  waiterSucceeded = Exit.isSuccess(exit);
                  end(endTime, exit);
                };
              }
              return span;
            },
          });
          yield* Effect.gen(function* () {
            for (const blocker of blockers) {
              yield* driver.statusDetailsRemote(blocker).pipe(Effect.forkChild);
            }
            yield* Deferred.await(blockersStarted);
            const status = yield* driver
              .statusDetailsRemote(cwd)
              .pipe(Effect.withTracer(tracer), Effect.forkChild({ startImmediately: true }));
            yield* Deferred.await(targetEntered);
            if (failure === "interrupted") {
              const pull = yield* driver.pullCurrentBranch(cwd).pipe(Effect.forkChild);
              yield* Deferred.await(pullBeforeFetch);
              yield* Fiber.interrupt(pull);
              const exit = yield* Fiber.await(pull);
              assert.isTrue(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause));
            } else if (failure === "upstream-only") {
              assert.equal((yield* driver.pullCurrentBranch(cwd)).status, "pulled");
              yield* (yield* FileSystem.FileSystem).remove(
                `${cwd}/.git/refs/remotes/origin/other.lock`,
              );
            } else {
              const error = yield* Effect.flip(driver.pullCurrentBranch(cwd));
              assert.equal(error.operation, "GitVcsDriver.pullCurrentBranch.pull");
            }
            assert.equal(targetFetches, 0);
            yield* Deferred.succeed(release, undefined);
            yield* Deferred.await(targetFetchStarted);
            assert.isTrue((yield* Fiber.join(status)).isRepo);
            assert.isTrue(waiterSucceeded);
            assert.equal(targetFetches, 1);
            assert.equal(targetFetchExitCode, 0);
            if (failure === "upstream-only") {
              assert.equal(yield* git(cwd, ["rev-parse", "refs/remotes/origin/other"]), remoteHead);
            }
          }).pipe(
            Effect.ensuring(
              Effect.all([
                Deferred.succeed(release, undefined),
                Deferred.succeed(releasePull, undefined),
              ]),
            ),
          );
        }),
      ).pipe(Effect.provide(layerTest)),
  );

  it.effect("waits for a running status fetch before starting Pull", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { cwd, remoteHead } = yield* cloneBehindRemote;
        const targetPath = NodeFS.realpathSync.native(cwd);
        const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
        const fetchStarted = yield* Deferred.make<void>();
        const releaseFetch = yield* Deferred.make<void>();
        const pullResolvedCommonDir = yield* Deferred.make<void>();
        const pullStarted = yield* Deferred.make<void>();
        const events: string[] = [];
        const spawner = ChildProcessSpawner.make((command) =>
          Effect.gen(function* () {
            if (!ChildProcess.isStandardCommand(command)) return yield* delegate.spawn(command);
            const target = NodeFS.realpathSync.native(String(command.options.cwd)) === targetPath;
            if (target && command.args.includes("pull")) {
              events.push("pull-spawn");
              yield* Deferred.succeed(pullStarted, undefined);
            }
            const handle = yield* delegate.spawn(command);
            if (target && command.args.includes("fetch")) {
              yield* Deferred.succeed(fetchStarted, undefined);
              yield* Deferred.await(releaseFetch);
              yield* handle.exitCode;
              events.push("fetch-exit");
            }
            return handle;
          }),
        );
        const driver = yield* makeGitVcsDriverCore().pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        );
        const tracer = Tracer.make({
          span(options) {
            const span = new Tracer.NativeSpan(options);
            if (options.name === "resolveGitCommonDir") {
              const end = span.end.bind(span);
              span.end = (endTime, exit) => {
                end(endTime, exit);
                Deferred.doneUnsafe(pullResolvedCommonDir, Effect.void);
              };
            }
            return span;
          },
        });
        yield* Effect.gen(function* () {
          yield* driver.statusDetailsRemote(cwd).pipe(Effect.forkChild);
          yield* Deferred.await(fetchStarted);
          const pull = yield* driver
            .pullCurrentBranch(cwd)
            .pipe(Effect.withTracer(tracer), Effect.forkChild({ startImmediately: true }));
          yield* Deferred.await(pullResolvedCommonDir);
          assert.isFalse(yield* Deferred.isDone(pullStarted));
          assert.isUndefined(pull.pollUnsafe());
          yield* Deferred.succeed(releaseFetch, undefined);
          const result = yield* Fiber.join(pull);
          assert.equal(result.status, "pulled");
          assert.equal(yield* git(cwd, ["rev-parse", "HEAD"]), remoteHead);
          // The status fetch downloads, then fetches again to move the refs it found.
          assert.deepEqual(events, ["fetch-exit", "fetch-exit", "pull-spawn"]);
        }).pipe(Effect.ensuring(Deferred.succeed(releaseFetch, undefined)));
      }),
    ).pipe(Effect.provide(layerTest)),
  );

  it.effect("still fetches other branches on the first pull", () =>
    Effect.gen(function* () {
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const { cwd, updater, remoteHead } = yield* cloneBehindRemote;
      yield* git(updater, ["push", "origin", "HEAD:refs/heads/other"]);

      const result = yield* driver.pullCurrentBranch(cwd);

      assert.equal(result.status, "pulled");
      assert.equal(yield* git(cwd, ["rev-parse", "HEAD"]), remoteHead);
      assert.equal(yield* git(cwd, ["rev-parse", "refs/remotes/origin/other"]), remoteHead);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("does not scan the working tree to pull", () =>
    Effect.gen(function* () {
      const { cwd, initialBranch, remoteHead } = yield* cloneBehindRemote;
      const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
      const spawnedArgs: Array<ReadonlyArray<string>> = [];
      const spawner = ChildProcessSpawner.make((command) => {
        if (ChildProcess.isStandardCommand(command)) spawnedArgs.push(command.args.map(String));
        return delegate.spawn(command);
      });
      const driver = yield* makeGitVcsDriverCore().pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );

      const result = yield* driver.pullCurrentBranch(cwd);

      assert.deepEqual(result, {
        status: "pulled",
        refName: initialBranch,
        upstreamRef: `origin/${initialBranch}`,
      });
      assert.equal(yield* git(cwd, ["rev-parse", "HEAD"]), remoteHead);
      // The status broadcast after a pull re-reads the working tree for the UI.
      assert.deepEqual(
        spawnedArgs.filter((args) => args.includes("status") || args.includes("--numstat")),
        [],
      );
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("pulls into an unborn branch that tracks an unfetched upstream", () =>
    Effect.gen(function* () {
      const { remote, initialBranch, remoteHead } = yield* cloneBehindRemote;
      const cwd = yield* makeTmpDir();
      yield* git(cwd, ["init", "--initial-branch", initialBranch]);
      yield* git(cwd, ["remote", "add", "origin", remote]);
      yield* git(cwd, ["config", `branch.${initialBranch}.remote`, "origin"]);
      yield* git(cwd, ["config", `branch.${initialBranch}.merge`, `refs/heads/${initialBranch}`]);
      const driver = yield* makeGitVcsDriverCore();

      const result = yield* driver.pullCurrentBranch(cwd);

      assert.deepEqual(result, {
        status: "pulled",
        refName: initialBranch,
        upstreamRef: `origin/${initialBranch}`,
      });
      assert.equal(yield* git(cwd, ["rev-parse", "HEAD"]), remoteHead);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect.each([false, true])(
    "pulls past an unrelated lock with custom fetch mapping=%s",
    (customMapping) =>
      Effect.gen(function* () {
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const fs = yield* FileSystem.FileSystem;
        const { cwd, updater, initialBranch, remoteHead } = yield* cloneBehindRemote;
        yield* git(cwd, ["tag", initialBranch]);
        yield* git(updater, ["push", "origin", "HEAD:refs/heads/other"]);
        const remoteName = customMapping ? "team/upstream" : "origin";
        const refPrefix = customMapping
          ? `refs/remotes/${remoteName}/mapped`
          : "refs/remotes/origin";
        if (customMapping) {
          yield* git(cwd, ["remote", "rename", "origin", remoteName]);
          yield* git(cwd, ["config", `remote.${remoteName}.fetch`, `+refs/heads/*:${refPrefix}/*`]);
          yield* git(cwd, ["update-ref", `${refPrefix}/${initialBranch}`, "HEAD"]);
        }
        const lock = `.git/${refPrefix}/other.lock`;
        yield* writeTextFile(cwd, lock, "");

        const result = yield* driver.pullCurrentBranch(cwd);

        assert.equal(result.status, "pulled");
        assert.equal(yield* git(cwd, ["rev-parse", "HEAD"]), remoteHead);
        assert.equal(yield* git(cwd, ["rev-parse", `${refPrefix}/${initialBranch}`]), remoteHead);
        assert.isTrue(yield* fs.exists(`${cwd}/${lock}`));
        assert.equal(yield* fs.readFileString(`${cwd}/${lock}`), "");
      }).pipe(Effect.provide(layerTest)),
  );

  it.effect("reports an upstream lock after the fallback without removing it", () =>
    Effect.gen(function* () {
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const fs = yield* FileSystem.FileSystem;
      const { cwd, initialBranch } = yield* cloneBehindRemote;
      const before = yield* git(cwd, ["rev-parse", "HEAD"]);
      const lock = `.git/refs/remotes/origin/${initialBranch}.lock`;
      yield* writeTextFile(cwd, lock, "");

      const error = yield* Effect.flip(driver.pullCurrentBranch(cwd));

      assert.include(error.detail, "could not update a local reference");
      assert.equal(yield* git(cwd, ["rev-parse", "HEAD"]), before);
      assert.isTrue(yield* fs.exists(`${cwd}/${lock}`));
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect.each(["branch", "HEAD"] as const)(
    "does not retry a failed fetch if another operation moved %s",
    (moved) =>
      Effect.gen(function* () {
        const fixtureDriver = yield* GitVcsDriver.GitVcsDriver;
        const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
        const { cwd, updater } = yield* cloneBehindRemote;
        yield* git(updater, ["push", "origin", "HEAD:refs/heads/other"]);
        yield* writeTextFile(cwd, ".git/refs/remotes/origin/other.lock", "");
        let pulls = 0;
        const spawner = ChildProcessSpawner.make((command) =>
          Effect.gen(function* () {
            const handle = yield* delegate.spawn(command);
            if (!ChildProcess.isStandardCommand(command) || !command.args.includes("pull")) {
              return handle;
            }
            pulls += 1;
            return ChildProcessSpawner.makeHandle({
              ...handle,
              exitCode: handle.exitCode.pipe(
                Effect.tap(() =>
                  git(
                    cwd,
                    moved === "branch"
                      ? ["checkout", "-b", "moved"]
                      : ["commit", "--allow-empty", "-m", "concurrent commit"],
                  ).pipe(
                    Effect.provideService(GitVcsDriver.GitVcsDriver, fixtureDriver),
                    Effect.orDie,
                  ),
                ),
              ),
            });
          }),
        );
        const driver = yield* makeGitVcsDriverCore().pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        );

        const error = yield* Effect.flip(driver.pullCurrentBranch(cwd));

        assert.include(error.detail, "could not update a local reference");
        assert.equal(pulls, 1);
      }).pipe(Effect.scoped, Effect.provide(layerServerConfig.pipe(Layer.provideMerge(layerTest)))),
  );

  it.effect.each(["stdout", "stderr"] as const)(
    "reports a fast-forward whose %s passes the cap as pulled",
    (stream) =>
      Effect.scoped(
        Effect.gen(function* () {
          const driver = yield* withPaddedPull(stream);
          yield* Effect.gen(function* () {
            const { cwd, remoteHead } = yield* cloneBehindRemote;

            const result = yield* driver.pullCurrentBranch(cwd);

            assert.equal(result.status, "pulled");
            assert.equal(yield* git(cwd, ["rev-parse", "HEAD"]), remoteHead);
          }).pipe(Effect.provideService(GitVcsDriver.GitVcsDriver, driver));
        }),
      ).pipe(
        Effect.provide(
          layerServerConfig.pipe(
            Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      ),
  );

  it.effect("still fails a pull that Git rejects, whatever its output size", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const pulls: ReadonlyArray<string>[] = [];
        const driver = yield* withPaddedPull("stderr", (args) => pulls.push(args));
        yield* Effect.gen(function* () {
          const { cwd } = yield* cloneBehindRemote;
          yield* writeTextFile(cwd, "local.txt", "local\n");
          yield* git(cwd, ["add", "local.txt"]);
          yield* git(cwd, ["commit", "-m", "local commit"]);

          const error = yield* Effect.flip(driver.pullCurrentBranch(cwd));

          assert.equal(error.operation, "GitVcsDriver.pullCurrentBranch.pull");
          assert.equal(error.exitCode, 128);
          assert.notInclude(error.detail, "exceeded");
          assert.lengthOf(pulls, 1);
        }).pipe(Effect.provideService(GitVcsDriver.GitVcsDriver, driver));
      }),
    ).pipe(
      Effect.provide(
        layerServerConfig.pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );

  // A slow smudge filter (LFS) can hold the checkout past 30 seconds; killing it there leaves a
  // half-updated working tree. The automatic pulls and pull request refresh use these defaults.
  it.effect.each(["pull", "merge"] as const)(
    "lets a slow %s checkout finish instead of killing it at 30 seconds",
    (subcommand) =>
      Effect.gen(function* () {
        const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
        const { cwd, remoteHead } = yield* cloneBehindRemote;
        yield* git(cwd, ["fetch", "origin"]);
        const checkoutStarted = yield* Deferred.make<void>();
        const releaseCheckout = yield* Deferred.make<void>();
        const spawner = ChildProcessSpawner.make((command) =>
          Effect.gen(function* () {
            const handle = yield* delegate.spawn(command);
            if (!ChildProcess.isStandardCommand(command) || command.args[0] !== subcommand) {
              return handle;
            }
            yield* Deferred.succeed(checkoutStarted, undefined);
            return ChildProcessSpawner.makeHandle({
              ...handle,
              exitCode: Deferred.await(releaseCheckout).pipe(Effect.andThen(handle.exitCode)),
            });
          }),
        );
        const driver = yield* makeGitVcsDriverCore().pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        );

        const move =
          subcommand === "pull"
            ? Effect.asVoid(driver.pullCurrentBranch(cwd))
            : Effect.asVoid(driver.refreshCheckedOutBranch({ cwd, targetCommit: remoteHead }));
        const moving = yield* move.pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(checkoutStarted);
        yield* TestClock.adjust("60 seconds");
        yield* Deferred.succeed(releaseCheckout, undefined);

        yield* Fiber.join(moving);
        assert.equal(yield* git(cwd, ["rev-parse", "HEAD"]), remoteHead);
      }).pipe(Effect.provide(layerTest)),
  );
});

it.effect.each(["a T3 branch creation", "an external worktree addition"] as const)(
  "refreshes an in-flight ref snapshot after %s",
  (mutation) =>
    Effect.scoped(
      Effect.gen(function* () {
        const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
        const firstScanCompleted = yield* Deferred.make<void>();
        const releaseOtherScans = yield* Deferred.make<void>();
        const firstScan = yield* Ref.make(true);
        const coordinatingSpawner = ChildProcessSpawner.make((command) =>
          Effect.gen(function* () {
            if (!ChildProcess.isStandardCommand(command)) {
              return yield* Effect.die("expected a standard Git command");
            }
            const isWorktreeScan =
              command.args.includes("worktree") && command.args.includes("--porcelain");
            const isRefScan =
              command.args.includes("for-each-ref") &&
              command.args.includes("refs/heads") &&
              command.args.includes("refs/remotes");
            if (!isRefScan && (!isWorktreeScan || mutation === "a T3 branch creation")) {
              return yield* delegate.spawn(command);
            }
            if (!(yield* Ref.getAndSet(firstScan, false))) {
              yield* Deferred.await(releaseOtherScans);
              return yield* delegate.spawn(command);
            }
            const handle = yield* delegate.spawn(command);
            return ChildProcessSpawner.makeHandle({
              ...handle,
              exitCode: handle.exitCode.pipe(
                Effect.tap(() =>
                  Deferred.succeed(firstScanCompleted, undefined).pipe(
                    Effect.andThen(Deferred.await(releaseOtherScans)),
                  ),
                ),
              ),
            });
          }),
        );
        const driver = yield* makeGitVcsDriverCore().pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, coordinatingSpawner),
        );
        const cwd = yield* makeTmpDir();
        const worktree = (yield* Path.Path).join(cwd, "linked checkout");
        const refName = "feature/during-refresh";
        yield* initRepoWithCommit(cwd).pipe(
          Effect.provideService(GitVcsDriver.GitVcsDriver, driver),
        );
        const list = driver.listRefs({ cwd, refresh: true, query: refName });
        const inFlight = yield* list.pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(firstScanCompleted);

        if (mutation === "a T3 branch creation") {
          yield* driver.createRef({ cwd, refName });
          yield* Deferred.succeed(releaseOtherScans, undefined);
          assert.equal((yield* Fiber.join(inFlight)).refs[0]?.name, refName);
        } else {
          yield* git(cwd, ["worktree", "add", "-b", refName, worktree]).pipe(
            Effect.provideService(GitVcsDriver.GitVcsDriver, driver),
          );
          const refresh = yield* list.pipe(Effect.forkChild({ startImmediately: true }));
          yield* Deferred.succeed(releaseOtherScans, undefined);
          assert.equal((yield* Fiber.join(refresh)).refs[0]?.worktreePath, worktree);
          yield* Fiber.join(inFlight);
        }
      }),
    ).pipe(
      Effect.provide(
        layerServerConfig.pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
);

it.effect("a refreshed ref list reads the current branch and repository paths once", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
      const spawnedArgs: Array<ReadonlyArray<string>> = [];
      const recordingSpawner = ChildProcessSpawner.make((command) => {
        if (ChildProcess.isStandardCommand(command)) spawnedArgs.push(command.args.map(String));
        return delegate.spawn(command);
      });
      const driver = yield* makeGitVcsDriverCore().pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, recordingSpawner),
      );
      const cwd = yield* makeTmpDir();
      yield* initRepoWithCommit(cwd).pipe(Effect.provideService(GitVcsDriver.GitVcsDriver, driver));
      yield* git(cwd, ["checkout", "-b", "outside-checkout"]).pipe(
        Effect.provideService(GitVcsDriver.GitVcsDriver, driver),
      );
      spawnedArgs.length = 0;

      // The branch selector's paginated queries send two refreshes at once.
      const [first, second] = yield* Effect.all(
        [
          driver.listRefs({ cwd, refresh: true }),
          driver.listRefs({ cwd, refresh: true, limit: 1 }),
        ],
        { concurrency: 2 },
      );

      assert.equal(first.refs.find((ref) => ref.current)?.name, "outside-checkout");
      assert.equal(second.refs.find((ref) => ref.current)?.name, "outside-checkout");
      assert.equal(spawnedArgs.filter((args) => args[0] === "symbolic-ref").length, 1);
      assert.equal(spawnedArgs.filter((args) => args[0] === "rev-parse").length, 1);
    }),
  ).pipe(
    Effect.provide(
      layerServerConfig.pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);

it.effect("keeps cached branch occupancy when Git cannot rescan worktrees", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
      let failWorktreeScan = false;
      const spawner = ChildProcessSpawner.make((command) =>
        failWorktreeScan &&
        ChildProcess.isStandardCommand(command) &&
        command.args.includes("worktree") &&
        command.args.includes("--porcelain")
          ? Effect.fail(
              PlatformError.systemError({
                _tag: "Unknown",
                module: "ChildProcess",
                method: "spawn",
              }),
            )
          : delegate.spawn(command),
      );
      const driver = yield* makeGitVcsDriverCore().pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
      const cwd = yield* makeTmpDir();
      const { initialBranch } = yield* initRepoWithCommit(cwd);
      const list = driver.listRefs({ cwd, refresh: true, query: initialBranch });
      const cached = yield* list;
      assert.equal(cached.refs[0]?.worktreePath, cwd);

      failWorktreeScan = true;
      assert.deepEqual(yield* list, cached);
    }).pipe(Effect.provide(layerTest)),
  ),
);

it.effect("superseded ref snapshots of one repository do not evict another's", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
      const quietRepo = yield* makeTmpDir();
      const quietRepoRealPath = NodeFS.realpathSync.native(quietRepo);
      const quietRepoScans = yield* Ref.make(0);
      const countingSpawner = ChildProcessSpawner.make((command) =>
        Effect.gen(function* () {
          if (
            ChildProcess.isStandardCommand(command) &&
            command.args.includes("for-each-ref") &&
            command.args.includes("refs/remotes") &&
            NodeFS.realpathSync.native(String(command.options.cwd)).startsWith(quietRepoRealPath)
          ) {
            yield* Ref.update(quietRepoScans, (count) => count + 1);
          }
          return yield* delegate.spawn(command);
        }),
      );
      const driver = yield* makeGitVcsDriverCore().pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, countingSpawner),
      );
      const busyRepo = yield* makeTmpDir();
      yield* initRepoWithCommit(quietRepo).pipe(
        Effect.provideService(GitVcsDriver.GitVcsDriver, driver),
      );
      yield* initRepoWithCommit(busyRepo).pipe(
        Effect.provideService(GitVcsDriver.GitVcsDriver, driver),
      );

      yield* driver.listRefs({ cwd: quietRepo });
      // More epochs than the snapshot cache holds.
      for (let index = 0; index < 70; index++) {
        yield* driver.invalidateRefs(busyRepo);
        yield* driver.listRefs({ cwd: busyRepo });
      }
      yield* driver.listRefs({ cwd: quietRepo });

      assert.equal(yield* Ref.get(quietRepoScans), 1);
    }),
  ).pipe(
    Effect.provide(
      layerServerConfig.pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);

it.effect("invalidates a ref snapshot when a mutation fails after changing Git", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
      const partiallyFailingSpawner = ChildProcessSpawner.make((command) =>
        Effect.gen(function* () {
          if (!ChildProcess.isStandardCommand(command)) {
            return yield* Effect.die("expected a standard Git command");
          }
          if (command.args[0] === "branch" && command.args.at(-1) === "feature/partial-failure") {
            const handle = yield* delegate.spawn(command);
            yield* handle.exitCode;
            return makeNonRepositoryHandle();
          }
          return yield* delegate.spawn(command);
        }),
      );
      const driver = yield* makeGitVcsDriverCore().pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, partiallyFailingSpawner),
      );
      const cwd = yield* makeTmpDir();
      yield* initRepoWithCommit(cwd).pipe(Effect.provideService(GitVcsDriver.GitVcsDriver, driver));
      yield* driver.listRefs({ cwd, refresh: true });

      yield* driver.createRef({ cwd, refName: "feature/partial-failure" }).pipe(Effect.flip);

      const refs = yield* driver.listRefs({ cwd });
      assert.isTrue(refs.refs.some((ref) => ref.name === "feature/partial-failure"));
    }),
  ).pipe(
    Effect.provide(
      layerServerConfig.pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);

it.effect("lists external worktree paths even within the ref snapshot refresh window", () =>
  Effect.gen(function* () {
    const cwd = yield* makeTmpDir();
    const path = yield* Path.Path;
    const worktree = path.join(cwd, "another checkout");
    const movedWorktree = path.join(cwd, "moved checkout");
    yield* initRepoWithCommit(cwd);
    yield* git(cwd, ["branch", "feature"]);
    const driver = yield* GitVcsDriver.GitVcsDriver;
    const list = driver.listRefs({ cwd, refresh: true, query: "feature" });
    yield* list;

    yield* git(cwd, ["worktree", "add", worktree, "feature"]);
    assert.equal((yield* list).refs[0]?.worktreePath, worktree);
    yield* git(cwd, ["worktree", "move", worktree, movedWorktree]);
    assert.equal((yield* list).refs[0]?.worktreePath, movedWorktree);
    yield* git(cwd, ["worktree", "remove", movedWorktree]);
    assert.isNull((yield* list).refs[0]?.worktreePath);

    yield* git(cwd, ["worktree", "add", "-b", "new-branch", worktree]);
    const newBranchQuery = { cwd, query: "new-branch" };
    assert.equal(
      (yield* driver.listRefs({ ...newBranchQuery, refresh: true })).refs[0]?.worktreePath,
      worktree,
    );
    assert.equal((yield* driver.listRefs(newBranchQuery)).refs[0]?.worktreePath, worktree);
  }).pipe(Effect.provide(layerTest), Effect.scoped),
);

it.effect("marks the current branch when worktree metadata is unavailable", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
      const incompleteMetadataSpawner = ChildProcessSpawner.make((command) =>
        Effect.gen(function* () {
          if (!ChildProcess.isStandardCommand(command)) {
            return yield* Effect.die("expected a standard Git command");
          }
          const isWorktreeRoot =
            command.args.includes("rev-parse") && command.args.includes("--show-toplevel");
          const isWorktreeList =
            command.args.includes("worktree") && command.args.includes("--porcelain");
          if (isWorktreeRoot || isWorktreeList) {
            return makeNonRepositoryHandle();
          }
          return yield* delegate.spawn(command);
        }),
      );
      const driver = yield* makeGitVcsDriverCore().pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, incompleteMetadataSpawner),
      );
      const cwd = yield* makeTmpDir();
      const { initialBranch } = yield* initRepoWithCommit(cwd).pipe(
        Effect.provideService(GitVcsDriver.GitVcsDriver, driver),
      );

      const refs = yield* driver.listRefs({ cwd, refresh: true });

      assert.isTrue(refs.isRepo);
      assert.isTrue(refs.refs.find((ref) => ref.name === initialBranch)?.current);
    }),
  ).pipe(
    Effect.provide(
      layerServerConfig.pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);

it.effect("ignores worktree metadata for directories that no longer exist", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
      const missingWorktreePath = "/missing/deleted-worktree";
      const staleWorktreeSpawner = ChildProcessSpawner.make((command) =>
        Effect.gen(function* () {
          if (!ChildProcess.isStandardCommand(command)) {
            return yield* Effect.die("expected a standard Git command");
          }
          const isWorktreeList =
            command.args.includes("worktree") && command.args.includes("--porcelain");
          if (isWorktreeList) {
            return makeSuccessfulHandle(
              `worktree ${missingWorktreePath}\0HEAD deadbeef\0branch refs/heads/stale-worktree\0\0`,
            );
          }
          return yield* delegate.spawn(command);
        }),
      );
      const driver = yield* makeGitVcsDriverCore().pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, staleWorktreeSpawner),
      );
      const cwd = yield* makeTmpDir();
      yield* initRepoWithCommit(cwd).pipe(Effect.provideService(GitVcsDriver.GitVcsDriver, driver));
      yield* git(cwd, ["branch", "stale-worktree"]).pipe(
        Effect.provideService(GitVcsDriver.GitVcsDriver, driver),
      );

      const refs = yield* driver.listRefs({ cwd, refresh: true });

      assert.equal(refs.refs.find((ref) => ref.name === "stale-worktree")?.worktreePath, null);
    }),
  ).pipe(
    Effect.provide(
      layerServerConfig.pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);

it.effect("reads worktrees from git that rejects worktree list -z", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
      // Git before 2.36 has no `worktree list -z` and exits with a usage error.
      const oldGitSpawner = ChildProcessSpawner.make((command) =>
        Effect.gen(function* () {
          if (!ChildProcess.isStandardCommand(command)) {
            return yield* Effect.die("expected a standard Git command");
          }
          if (command.args.includes("worktree") && command.args.includes("-z")) {
            return ChildProcessSpawner.makeHandle({
              pid: ChildProcessSpawner.ProcessId(1),
              exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(129)),
              isRunning: Effect.succeed(false),
              kill: () => Effect.void,
              unref: Effect.succeed(Effect.void),
              stdin: Sink.drain,
              stdout: Stream.empty,
              stderr: Stream.encodeText(Stream.make("error: unknown switch `z'")),
              all: Stream.empty,
              getInputFd: () => Sink.drain,
              getOutputFd: () => Stream.empty,
            });
          }
          return yield* delegate.spawn(command);
        }),
      );
      const driver = yield* makeGitVcsDriverCore().pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, oldGitSpawner),
      );
      const cwd = yield* makeTmpDir();
      yield* initRepoWithCommit(cwd).pipe(Effect.provideService(GitVcsDriver.GitVcsDriver, driver));
      const worktreePath = NodeFS.realpathSync.native(yield* makeTmpDir());
      yield* git(cwd, ["worktree", "add", "-b", "feature/old-git", worktreePath]).pipe(
        Effect.provideService(GitVcsDriver.GitVcsDriver, driver),
      );

      const refs = yield* driver.listRefs({ cwd, refresh: true });
      const listedPath = refs.refs.find((ref) => ref.name === "feature/old-git")?.worktreePath;
      assert.equal(listedPath && NodeFS.realpathSync.native(listedPath), worktreePath);

      const paths = yield* driver.listWorktreePaths(cwd);
      assert.include(
        paths.map((listed) => NodeFS.realpathSync.native(listed)),
        worktreePath,
      );
    }),
  ).pipe(
    Effect.provide(
      layerServerConfig.pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);

it.effect("commits selected files with git that rejects --pathspec-from-file", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
      // Git before 2.25 has no `add --pathspec-from-file` and exits with a usage error.
      const oldGitSpawner = ChildProcessSpawner.make((command) => {
        if (!ChildProcess.isStandardCommand(command)) {
          return Effect.die("expected a standard Git command");
        }
        if (command.args.at(-1) === "version") {
          return Effect.succeed(makeSuccessfulHandle("git version 2.24.4\n"));
        }
        if (command.args.some((arg) => String(arg).startsWith("--pathspec-from-file"))) {
          return Effect.succeed(makeFailedHandle("error: unknown option `pathspec-from-file=-'"));
        }
        return delegate.spawn(command);
      });
      const driver = yield* makeGitVcsDriverCore().pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, oldGitSpawner),
      );
      yield* Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        yield* initRepoWithCommit(cwd);
        const selected = ["selected[1].txt", "-dash.txt", "with space.txt"];
        for (const file of selected) yield* writeTextFile(cwd, file, "selected\n");
        yield* writeTextFile(cwd, "left.txt", "left\n");

        yield* driver.commit(cwd, "Selected", "", { stage: { filePaths: selected } });

        assert.sameMembers(
          (yield* git(cwd, ["show", "--pretty=", "--name-only", "-z", "HEAD"]))
            .split("\0")
            .filter(Boolean),
          selected,
        );
        assert.equal(yield* git(cwd, ["status", "--porcelain"]), "?? left.txt");
      }).pipe(Effect.provideService(GitVcsDriver.GitVcsDriver, driver));
    }),
  ).pipe(
    Effect.provide(
      layerServerConfig.pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);

it.effect("does not report a separate git dir as the worktree of its branch", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const cwd = yield* makeTmpDir();
      const gitDir = yield* makeTmpDir();
      yield* git(cwd, ["init", `--separate-git-dir=${gitDir}`]);
      yield* git(cwd, ["config", "user.email", "test@test.com"]);
      yield* git(cwd, ["config", "user.name", "Test"]);
      yield* git(cwd, ["commit", "--allow-empty", "-m", "init"]);

      const refs = yield* driver.listRefs({ cwd, refresh: true });
      const worktreePath = refs.refs.find((ref) => ref.current)?.worktreePath;

      assert.equal(
        worktreePath && NodeFS.realpathSync.native(worktreePath),
        NodeFS.realpathSync.native(cwd),
      );
    }),
  ).pipe(Effect.provide(layerTest)),
);

it.effect.each([
  {
    name: "HTTPS credentials",
    stderr: "fatal: Authentication failed for",
    expected: "could not authenticate",
  },
  {
    name: "SSH credentials",
    stderr: "git@example.com: Permission denied (publickey).",
    expected: "could not authenticate",
  },
  {
    name: "disabled prompts",
    stderr: "fatal: could not read Username: terminal prompts disabled",
    expected: "could not authenticate",
  },
  {
    name: "DNS failure",
    stderr: "fatal: Could not resolve host: example.com",
    expected: "could not reach the remote",
  },
  {
    name: "connection failure",
    stderr: "ssh: connect to host example.com port 22: Connection refused",
    expected: "could not reach the remote",
  },
  {
    name: "missing remote",
    stderr: "remote: Repository not found.",
    expected: "could not access the remote repository",
  },
  {
    name: "invalid remote",
    stderr: "fatal: remote does not appear to be a git repository",
    expected: "could not access the remote repository",
  },
  {
    name: "reference lock",
    stderr: "error: cannot lock ref 'refs/remotes/origin/main': is at abc but expected def",
    expected: "could not update a local reference",
    attempts: 2,
  },
  {
    name: "lock file",
    stderr: "fatal: Unable to create '/repo/.git/FETCH_HEAD.lock': File exists.",
    expected: "could not update a local reference",
    attempts: 2,
  },
  {
    name: "reference race on Git 2.53",
    stderr: "error: fetching ref refs/remotes/origin/main failed: incorrect old value provided",
    expected: "could not update a local reference",
    attempts: 2,
  },
  {
    name: "held reference lock on Git 2.53",
    stderr: "error: fetching ref refs/remotes/origin/main failed: reference already exists",
    expected: "could not update a local reference",
    attempts: 2,
  },
  {
    name: "broken local ref",
    stderr: "fatal: bad object refs/remotes/origin/dev 2",
    expected: "broken local ref",
  },
  {
    name: "unrelated remote chatter",
    stderr:
      "remote: Help: authentication failed, connection refused, cannot lock ref\nremote: unrelated service error",
    expected: "git fetch origin failed",
  },
  {
    name: "HTTPS DNS failure",
    stderr:
      "fatal: unable to access 'https://example.com/repo.git/': Could not resolve host: example.com",
    expected: "could not reach the remote",
  },
  {
    name: "unknown failure",
    stderr: "fatal: unexpected remote failure",
    expected: "git fetch origin failed",
  },
] as const)("reports $name during fetch without retaining remote output", (scenario) =>
  Effect.gen(function* () {
    const secret = "secret-fetch-token";
    const stderr = `${scenario.stderr}\nhttps://user:${secret}@example.com/private?token=${secret}`;
    const attempts = yield* Ref.make(0);
    const spawner = ChildProcessSpawner.make((command) =>
      Effect.gen(function* () {
        if (!ChildProcess.isStandardCommand(command))
          return yield* Effect.die("expected Git command");
        if (command.args[0] !== "fetch") return makeNonRepositoryHandle();
        assert.deepEqual(command.args, ["fetch", "--quiet", "--", "origin"]);
        assert.equal(command.options.env?.LANGUAGE, "C");
        assert.equal(command.options.env?.GIT_TERMINAL_PROMPT, "0");
        yield* Ref.update(attempts, (count) => count + 1);
        return ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(1),
          exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(128)),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          unref: Effect.succeed(Effect.void),
          stdin: Sink.drain,
          stdout: Stream.encodeText(Stream.make(secret)),
          stderr: Stream.encodeText(Stream.make(stderr)),
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        });
      }),
    );
    const driver = yield* makeGitVcsDriverCore().pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
    const cwd = yield* makeTmpDir();
    const error = yield* driver.fetchRemote({ cwd, remoteName: "origin" }).pipe(Effect.flip);
    assert.include(error.detail, scenario.expected);
    assert.equal(error.exitCode, 128);
    assert.equal(error.stderrLength, stderr.length);
    assert.equal(error.stdoutLength, secret.length);
    assert.notInclude(error.message, secret);
    assert.notInclude(yield* encodeGitCommandError(error), secret);
    assert.notProperty(error, "stderr");
    assert.notProperty(error, "args");
    assert.equal(yield* Ref.get(attempts), "attempts" in scenario ? scenario.attempts : 1);
  }).pipe(
    Effect.provide(
      layerServerConfig.pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);

it.effect("retries a fetch that lost a ref update to another Git process", () =>
  Effect.gen(function* () {
    const attempts = yield* Ref.make(0);
    const spawner = ChildProcessSpawner.make((command) =>
      Effect.gen(function* () {
        if (!ChildProcess.isStandardCommand(command))
          return yield* Effect.die("expected Git command");
        if (command.args[0] !== "fetch") return makeNonRepositoryHandle();
        const attempt = yield* Ref.updateAndGet(attempts, (count) => count + 1);
        if (attempt > 1) return makeSuccessfulHandle("");
        return ChildProcessSpawner.makeHandle({
          ...makeNonRepositoryHandle(),
          exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(1)),
          stderr: Stream.encodeText(
            Stream.make(
              "error: fetching ref refs/remotes/origin/main failed: incorrect old value provided",
            ),
          ),
        });
      }),
    );
    const driver = yield* makeGitVcsDriverCore().pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
    const cwd = yield* makeTmpDir();
    yield* driver.fetchRemote({ cwd, remoteName: "origin", refName: "main" });
    assert.equal(yield* Ref.get(attempts), 2);
  }).pipe(
    Effect.provide(
      layerServerConfig.pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);

it.effect("does not fetch for status when the branch tracks a local branch", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fetches: Array<ReadonlyArray<string>> = [];
      const spawner = ChildProcessSpawner.make((command) => {
        if (ChildProcess.isStandardCommand(command) && command.args.includes("fetch")) {
          fetches.push(command.args.map(String));
        }
        return delegate.spawn(command);
      });
      const driver = yield* makeGitVcsDriverCore().pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
      const cwd = yield* makeTmpDir();
      const remote = yield* makeTmpDir("git-vcs-driver-remote-");
      yield* initRepoWithCommit(cwd);
      yield* git(remote, ["init", "--bare"]);
      yield* git(cwd, ["remote", "add", "feature", remote]);
      yield* git(cwd, ["branch", "feature/base"]);
      yield* git(cwd, ["checkout", "-b", "stacked", "--track", "feature/base"]);

      const status = yield* driver.statusDetailsRemote(cwd);

      assert.equal(status.upstreamRef, "feature/base");
      assert.deepStrictEqual(fetches, []);
    }),
  ).pipe(Effect.provide(layerTest)),
);

it.effect("does not fetch for status when the automatic fetch interval is zero", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fetches: Array<ReadonlyArray<string>> = [];
      const spawner = ChildProcessSpawner.make((command) => {
        if (ChildProcess.isStandardCommand(command) && command.args.includes("fetch")) {
          fetches.push(command.args.map(String));
        }
        return delegate.spawn(command);
      });
      const driver = yield* makeGitVcsDriverCore().pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(VcsAutomaticFetchInterval, Effect.succeed(Duration.zero)),
      );
      const cwd = yield* makeTmpDir();
      const remote = yield* makeTmpDir("git-vcs-driver-remote-");
      const { initialBranch } = yield* initRepoWithCommit(cwd);
      yield* git(remote, ["init", "--bare"]);
      yield* git(cwd, ["remote", "add", "origin", remote]);
      yield* git(cwd, ["push", "--set-upstream", "origin", initialBranch]);

      yield* driver.statusDetails(cwd);
      const status = yield* driver.statusDetailsRemote(cwd);

      assert.equal(status.upstreamRef, `origin/${initialBranch}`);
      assert.deepStrictEqual(fetches, []);
    }),
  ).pipe(Effect.provide(layerTest)),
);

it.effect("lets a worktree checkout that is still working run past five minutes", () =>
  Effect.gen(function* () {
    const checkoutStarted = yield* Deferred.make<void>();
    const checkoutFinished = yield* Deferred.make<void>();
    const spawner = ChildProcessSpawner.make((command) =>
      Effect.gen(function* () {
        if (!ChildProcess.isStandardCommand(command))
          return yield* Effect.die("expected Git command");
        if (!command.args.includes("worktree") || command.args.includes("-h"))
          return makeSuccessfulHandle("");
        yield* Deferred.succeed(checkoutStarted, undefined);
        return ChildProcessSpawner.makeHandle({
          ...makeSuccessfulHandle(""),
          exitCode: Deferred.await(checkoutFinished).pipe(
            Effect.as(ChildProcessSpawner.ExitCode(0)),
          ),
          stderr: Stream.encodeText(
            Stream.concat(
              Stream.make("Updating files:  40% (49052/122629)\n"),
              Stream.fromEffect(
                Deferred.await(checkoutFinished).pipe(
                  Effect.as("Updating files: 100% (122629/122629), done.\n"),
                ),
              ),
            ),
          ),
        });
      }),
    );
    const driver = yield* makeGitVcsDriverCore().pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
    const path = yield* Path.Path;
    const cwd = yield* makeTmpDir();
    const worktreePath = path.join(cwd, "worktree");

    const creation = yield* driver
      .createWorktree({ cwd, refName: "main", newRefName: "t3/slow-checkout", path: worktreePath })
      .pipe(Effect.forkChild);
    yield* Deferred.await(checkoutStarted);
    yield* TestClock.adjust("6 minutes");
    yield* Deferred.succeed(checkoutFinished, undefined);

    const result = yield* Fiber.join(creation);
    assert.equal(result.worktree.path, worktreePath);
    assert.equal(result.worktree.refName, "t3/slow-checkout");
  }).pipe(
    Effect.provide(
      layerServerConfig.pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);

it.effect("cancels a slow submodule checkout without reporting best-effort success", () =>
  Effect.gen(function* () {
    const updateStarted = yield* Deferred.make<void>();
    const updateStopped = yield* Deferred.make<void>();
    const finished = yield* Ref.make<ReadonlyArray<{ ok: boolean; detail: string | null }>>([]);
    const claimed = yield* Ref.make<string | null>(null);
    const spawner = ChildProcessSpawner.make((command) => {
      if (
        ChildProcess.isStandardCommand(command) &&
        command.args[0] === "submodule" &&
        command.args[1] === "update"
      ) {
        return Effect.acquireRelease(
          Effect.succeed(
            ChildProcessSpawner.makeHandle({
              ...makeSuccessfulHandle(""),
              exitCode: Deferred.succeed(updateStarted, undefined).pipe(
                Effect.andThen(Effect.never),
              ),
            }),
          ),
          () => Deferred.succeed(updateStopped, undefined),
        );
      }
      return Effect.succeed(makeSuccessfulHandle(""));
    });
    const driver = yield* makeGitVcsDriverCore().pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
    const cwd = yield* makeTmpDir();
    const path = yield* Path.Path;
    const worktreePath = path.join(cwd, "worktree");
    yield* writeTextFile(worktreePath, ".gitmodules", "");
    const creation = yield* driver
      .createWorktree(
        { cwd, refName: "main", newRefName: "bugfix/cancel-submodules", path: worktreePath },
        {
          progress: {
            onWorktreeClaimed: (value) => Ref.set(claimed, value),
            onSubmodulesFinished: (result) => Ref.update(finished, (items) => [...items, result]),
          },
        },
      )
      .pipe(Effect.forkChild);
    yield* Deferred.await(updateStarted);
    yield* TestClock.adjust("6 minutes");
    yield* Fiber.interrupt(creation);
    const exit = yield* Fiber.await(creation);
    assert.isTrue(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause));
    assert.isTrue(yield* Deferred.isDone(updateStopped));
    assert.equal(yield* Ref.get(claimed), worktreePath);
    assert.isEmpty(yield* Ref.get(finished));
  }).pipe(
    Effect.provide(
      layerServerConfig.pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);

// regression: #18537 the fetch before creating a worktree outgrew the 30s default
it.effect.each(["healthy", "hung"] as const)("bounds a %s remote fetch at five minutes", (fetch) =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const finished = yield* Deferred.make<void>();
    const spawner = ChildProcessSpawner.make((command) =>
      Effect.succeed(
        ChildProcess.isStandardCommand(command) && command.args[0] === "fetch"
          ? ChildProcessSpawner.makeHandle({
              ...makeSuccessfulHandle(""),
              exitCode: Deferred.succeed(started, undefined).pipe(
                Effect.andThen(Deferred.await(finished)),
                Effect.as(ChildProcessSpawner.ExitCode(0)),
              ),
            })
          : makeNonRepositoryHandle(),
      ),
    );
    const driver = yield* makeGitVcsDriverCore().pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
    const fetching = yield* driver
      .fetchRemote({ cwd: yield* makeTmpDir(), remoteName: "origin" })
      .pipe(Effect.result, Effect.forkChild({ startImmediately: true }));
    yield* Deferred.await(started);
    yield* TestClock.adjust("31 seconds");
    if (fetch === "healthy") yield* Deferred.succeed(finished, undefined);
    else {
      yield* TestClock.adjust("268 seconds");
      assert.isUndefined(fetching.pollUnsafe());
      yield* TestClock.adjust("1 second");
    }

    const result = yield* Fiber.join(fetching);
    assert.equal(
      Result.isFailure(result) ? result.failure.detail : "fetched",
      fetch === "healthy" ? "fetched" : "Git command timed out.",
    );
  }).pipe(
    Effect.provide(
      layerServerConfig.pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);

describe("rejected git refs", () => {
  const remoteUrl = "https://user:token-123@git.example.invalid/org/secret-repo.git";
  const failedPush = `error: failed to push some refs to '${remoteUrl}'`;
  const leakedText = [
    "token-123",
    "secret-repo",
    "git.example.invalid",
    "private-branch",
    "workflow scope",
  ];

  const failWith = (stderr: string) => {
    const spawner = ChildProcessSpawner.make(() => Effect.succeed(makeFailedHandle(stderr)));
    const layer = GitVcsDriver.layer.pipe(
      Layer.provide(layerServerConfig),
      Layer.provideMerge(
        Layer.merge(
          Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
          Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
        ),
      ),
    );
    return Effect.gen(function* () {
      const driver = yield* GitVcsDriver.GitVcsDriver;
      return yield* driver
        .execute({
          operation: "GitVcsDriver.test.rejectedRef",
          cwd: "/repo",
          args: ["push", "origin", "HEAD"],
        })
        .pipe(Effect.flip);
    }).pipe(Effect.provide(layer));
  };

  it.effect.each([
    {
      label: "a ref the remote refused",
      stderr: [
        "remote: Unable to determine if workflow can be created; workflow scope may be required.",
        `To ${remoteUrl}`,
        " ! [remote rejected] private-branch -> private-branch (workflow scope may be required.)",
        failedPush,
      ],
      reason: "push_rejected_by_remote" as const,
      detail: "The remote rejected the push.",
    },
    {
      label: "a non-fast-forward push",
      stderr: [
        `To ${remoteUrl}`,
        " ! [rejected]        private-branch -> private-branch (non-fast-forward)",
        failedPush,
      ],
      reason: "push_rejected_non_fast_forward" as const,
      detail: "Pull or rebase",
    },
  ])("names $label without quoting stderr", ({ stderr, reason, detail }) =>
    Effect.gen(function* () {
      const error = yield* failWith(stderr.join("\n"));

      assert.deepInclude(error, { reason });
      assert.include(error.detail, detail);
      for (const text of leakedText) assert.notInclude(error.message, text);
    }),
  );

  // A fetch into a diverged local branch prints the same rejected line, but
  // never "failed to push some refs".
  it.effect("leaves a rejected fetch unclassified", () =>
    Effect.gen(function* () {
      const error = yield* failWith(
        [`From ${remoteUrl}`, " ! [rejected]        main       -> side  (non-fast-forward)"].join(
          "\n",
        ),
      );

      assert.equal(error.reason, undefined);
      assert.equal(error.detail, "Git command exited with a non-zero status.");
    }),
  );
});

it.layer(layerTest)("GitVcsDriver core integration", (it) => {
  // regression: #26577 a timed-out git that outlives its timeout holds a process permit
  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "kills a timed-out git command that ignores SIGTERM",
    () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        yield* initRepoWithCommit(cwd);
        const pathService = yield* Path.Path;
        const fileSystem = yield* FileSystem.FileSystem;
        const markerPath = pathService.join(yield* makeTmpDir(), "outlived-timeout");
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const trapped = yield* Deferred.make<void>();

        const command = yield* driver
          .execute({
            operation: "GitVcsDriver.test.ignoresSigterm",
            cwd,
            args: [
              "-c",
              `alias.hang=!trap '' TERM; echo trapped; sleep 3; touch '${markerPath}'`,
              "hang",
            ],
            progress: {
              onStdoutLine: (line) =>
                line === "trapped" ? Deferred.succeed(trapped, undefined) : Effect.void,
            },
          })
          .pipe(Effect.forkChild);
        yield* Deferred.await(trapped);
        // The driver's timeout ends a command the same way: by interrupting it.
        yield* Fiber.interrupt(command);

        assert.isFalse(
          yield* fileSystem.exists(markerPath),
          "the timed-out git command kept running until it finished on its own",
        );
      }),
  );

  it.effect("keeps large change sets available for status and commit preparation", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const driver = yield* GitVcsDriver.GitVcsDriver;
      yield* git(cwd, ["init"]);
      yield* git(cwd, ["config", "user.email", "test@test.com"]);
      yield* git(cwd, ["config", "user.name", "Test"]);
      // Selected paths add up to more than Linux's default 2 MiB argument limit.
      const dir = "d".repeat(200);
      yield* fs.makeDirectory(path.join(cwd, dir));
      const files = Array.from(
        { length: 6_000 },
        (_, index) => `${dir}/file-${String(index).padStart(5, "0")}-${"x".repeat(160)}.txt`,
      );
      yield* Effect.forEach(files, (file) => fs.writeFileString(path.join(cwd, file), "before\n"), {
        concurrency: 16,
        discard: true,
      });
      yield* git(cwd, ["add", "."]);
      const unborn = yield* driver.statusDetailsLocal(cwd);
      assert.lengthOf(unborn.workingTree.files, files.length);
      assert.equal(unborn.workingTree.insertions, files.length);
      const initial = yield* driver.commit(cwd, "initial", "");
      assert.match(initial.commitSha, /^[a-f0-9]{40}$/);
      assert.isFalse((yield* driver.statusDetailsLocal(cwd)).hasWorkingTreeChanges);
      yield* Effect.forEach(files, (file) => fs.writeFileString(path.join(cwd, file), "after\n"), {
        concurrency: 16,
        discard: true,
      });
      const status = yield* driver.statusDetailsLocal(cwd);
      assert.isTrue(status.hasWorkingTreeChanges);
      assert.lengthOf(status.workingTree.files, files.length);
      assert.equal(status.workingTree.insertions, files.length);
      assert.equal(status.workingTree.deletions, files.length);
      const context = yield* driver.prepareCommitContext(cwd, undefined, { includePatch: false });
      assert.isNotNull(context);
      assert.isAbove(context!.stagedSummary.length, 1_000_000);
      assert.lengthOf(context!.stagedSummary.split("\n"), files.length);
      const selected = files.slice(1);
      yield* driver.commit(cwd, "selected", "", { stage: { filePaths: selected } });
      assert.equal(yield* git(cwd, ["log", "-1", "--pretty=%s"]), "selected");
      assert.equal(yield* git(cwd, ["status", "--porcelain"]), `M ${files[0]}`);
    }),
  );
});

describe("Windows long path configuration", () => {
  const readGitConfig = Effect.fn("readGitConfig")(function* (
    platform: NodeJS.Platform,
    key: string,
  ) {
    const layer = GitVcsDriver.layer.pipe(
      Layer.provide(layerServerConfig),
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      Layer.provide(Layer.succeed(HostProcess.Platform, platform)),
    );
    return yield* Effect.gen(function* () {
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const cwd = yield* makeTmpDir("git-longpath-test-");
      const result = yield* driver.execute({
        operation: "GitVcsDriverTest.readGitConfig",
        cwd,
        args: ["config", "--get", key],
        env: {
          GIT_CONFIG_COUNT: "2",
          GIT_CONFIG_KEY_0: "user.name",
          GIT_CONFIG_VALUE_0: "inherited-name",
          GIT_CONFIG_KEY_1: "core.longpaths",
          GIT_CONFIG_VALUE_1: "false",
          GIT_CONFIG_KEY_2: "user.name",
          GIT_CONFIG_VALUE_2: "outside-count",
        },
      });
      return result.stdout.trim();
    }).pipe(Effect.provide(layer), Effect.scoped);
  });

  it.effect("enables long paths for every Git command on Windows", () =>
    Effect.gen(function* () {
      assert.equal(yield* readGitConfig("win32", "core.longpaths"), "true");
      assert.equal(yield* readGitConfig("win32", "user.name"), "inherited-name");
    }),
  );

  it("extends the per-command count when inherited and per-command casings differ", () => {
    assert.deepStrictEqual(
      windowsLongPathConfigEnv("win32", { GIT_CONFIG_COUNT: "0", git_config_count: "1" }),
      {
        GIT_CONFIG_COUNT: "2",
        git_config_count: "2",
        GIT_CONFIG_KEY_1: "core.longpaths",
        GIT_CONFIG_VALUE_1: "true",
      },
    );
  });

  it("reads only the exact count name outside Windows", () => {
    assert.deepStrictEqual(
      gitConfigEnv({ git_config_count: "3" }, "safe.bareRepository", "explicit", "linux"),
      {
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "safe.bareRepository",
        GIT_CONFIG_VALUE_0: "explicit",
      },
    );
  });

  it("appends after inherited entries, parsing the count as Git does", () => {
    for (const [count, next] of [
      [undefined, 0],
      ["", 0],
      ["0", 0],
      ["-0", 0],
      ["2", 2],
      [" 2", 2],
      ["+2", 2],
      ["02", 2],
    ] as const) {
      assert.deepStrictEqual(
        windowsLongPathConfigEnv("win32", count === undefined ? {} : { GIT_CONFIG_COUNT: count }),
        {
          GIT_CONFIG_COUNT: String(next + 1),
          [`GIT_CONFIG_KEY_${next}`]: "core.longpaths",
          [`GIT_CONFIG_VALUE_${next}`]: "true",
        },
        `GIT_CONFIG_COUNT=${JSON.stringify(count)}`,
      );
    }
  });

  // regression: #14917 Windows worktrees with long paths failed or stranded
  it("leaves a count Git would reject for Git to report", () => {
    for (const count of ["nope", "2x", "-1", "1.5", "  ", "1 "]) {
      assert.deepStrictEqual(
        windowsLongPathConfigEnv("win32", { GIT_CONFIG_COUNT: count }),
        {},
        `GIT_CONFIG_COUNT=${JSON.stringify(count)}`,
      );
    }
  });
});

it.layer(layerTest)("branch change totals after a failed read", (it) => {
  it.effect("do not list untracked files again on every status read", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* makeTmpDir("git-untracked-totals-");
      yield* initRepoWithCommit(cwd);
      const many = path.join(cwd, "many");
      yield* fs.makeDirectory(many);
      yield* Effect.forEach(
        Array.from({ length: 5_001 }, (_, index) => index),
        (index) => fs.writeFileString(path.join(many, `file-${index}`), ""),
        { concurrency: 64, discard: true },
      );

      let listings = 0;
      const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
      const spawner = ChildProcessSpawner.make((command) =>
        Effect.suspend(() => {
          if (
            ChildProcess.isStandardCommand(command) &&
            command.args.includes("ls-files") &&
            command.args.includes("--others")
          )
            listings++;
          return delegate.spawn(command);
        }),
      );
      const driver = yield* makeGitVcsDriverCore().pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provide(layerServerConfig),
      );
      const read = driver.statusDetailsLocal(cwd, { includeBranchChanges: true });

      assert.strictEqual((yield* read).branchChanges, undefined, "too many files to count");
      assert.strictEqual(listings, 1);
      yield* read;
      yield* read;
      assert.strictEqual(listings, 1, "the failed listing is not repeated within the backoff");

      yield* TestClock.adjust("1 minute");
      yield* read;
      assert.strictEqual(listings, 2, "it is retried once the backoff passes");
      yield* TestClock.adjust("1 minute");
      yield* read;
      assert.strictEqual(listings, 2, "and the next backoff is longer");

      // A change at the untracked-roots level scans again at once and counts again.
      yield* fs.remove(many, { recursive: true });
      yield* writeTextFile(cwd, "notes.txt", "one\ntwo\n");
      const status = yield* read;
      assert.strictEqual(listings, 3);
      assert.deepStrictEqual(status.branchChanges, { baseRef: null, insertions: 2, deletions: 0 });
    }),
  );

  it.effect("back off a timed-out branch diff until it expires or HEAD moves", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTmpDir("git-branch-totals-timeout-");
      yield* initRepoWithCommit(cwd);
      yield* git(cwd, ["branch", "-M", "main"]);
      yield* git(cwd, ["checkout", "-b", "feature"]);
      yield* writeTextFile(cwd, "feature.txt", "one\n");
      yield* git(cwd, ["add", "feature.txt"]);
      yield* git(cwd, ["commit", "-m", "feature"]);

      let diffs = 0;
      let hang = true;
      const diffStarted = yield* Queue.unbounded<void>();
      const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
      const spawner = ChildProcessSpawner.make((command) =>
        Effect.suspend(() => {
          // Status diffs the working tree against HEAD; the branch totals diff the merge base.
          if (
            !ChildProcess.isStandardCommand(command) ||
            !command.args.includes("diff-index") ||
            command.args.includes("HEAD")
          ) {
            return delegate.spawn(command);
          }
          diffs++;
          if (!hang) return delegate.spawn(command);
          return Queue.offer(diffStarted, undefined).pipe(
            Effect.as(
              ChildProcessSpawner.makeHandle({
                ...makeSuccessfulHandle(""),
                isRunning: Effect.succeed(true),
                exitCode: Effect.never,
              }),
            ),
          );
        }),
      );
      const driver = yield* makeGitVcsDriverCore().pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provide(layerServerConfig),
      );
      const read = driver.statusDetailsLocal(cwd, { includeBranchChanges: true });

      const first = yield* read.pipe(Effect.forkChild);
      yield* Queue.take(diffStarted);
      yield* TestClock.adjust("30 seconds");
      assert.strictEqual((yield* Fiber.join(first)).branchChanges, undefined);
      assert.strictEqual(diffs, 1);
      assert.strictEqual((yield* read).branchChanges, undefined);
      assert.strictEqual(diffs, 1, "the same HEAD and base are not diffed within the backoff");

      hang = false;
      yield* TestClock.adjust("1 minute");
      assert.deepStrictEqual((yield* read).branchChanges, {
        baseRef: "main",
        insertions: 1,
        deletions: 0,
      });
      assert.strictEqual(diffs, 2, "it is retried once the backoff passes");

      hang = true;
      const again = yield* read.pipe(Effect.forkChild);
      yield* Queue.take(diffStarted);
      yield* TestClock.adjust("30 seconds");
      yield* Fiber.join(again);
      yield* read;
      assert.strictEqual(diffs, 3);

      hang = false;
      yield* writeTextFile(cwd, "feature.txt", "one\ntwo\n");
      yield* git(cwd, ["commit", "-am", "more"]);
      const status = yield* read;
      assert.strictEqual(diffs, 4, "a new HEAD diffs again within the backoff");
      assert.deepStrictEqual(status.branchChanges, {
        baseRef: "main",
        insertions: 2,
        deletions: 0,
      });
    }),
  );

  it.effect(
    "serializes concurrent shared-config locks per repository and releases idle entries for ephemeral worktrees",
    () =>
      Effect.gen(function* () {
        const pool = createSharedConfigLockPool();
        const firstEntered = yield* Deferred.make<void>();
        const releaseFirst = yield* Deferred.make<void>();
        const events: string[] = [];

        const firstFiber = yield* pool
          .withLock(
            "/repos/shared/.git",
            Effect.gen(function* () {
              events.push("first-start");
              yield* Deferred.succeed(firstEntered, undefined);
              yield* Deferred.await(releaseFirst);
              events.push("first-end");
            }),
          )
          .pipe(Effect.forkChild({ startImmediately: true }));

        yield* Deferred.await(firstEntered);
        assert.strictEqual(pool.size, 1);

        const secondFiber = yield* pool
          .withLock(
            "/repos/shared/.git",
            Effect.sync(() => {
              events.push("second-run");
            }),
          )
          .pipe(Effect.forkChild({ startImmediately: true }));

        yield* Effect.yieldNow;
        assert.deepStrictEqual(events, ["first-start"]);
        assert.strictEqual(pool.size, 1);

        yield* Deferred.succeed(releaseFirst, undefined);
        yield* Fiber.join(firstFiber);
        yield* Fiber.join(secondFiber);

        assert.deepStrictEqual(events, ["first-start", "first-end", "second-run"]);
        assert.strictEqual(pool.size, 0, "idle repo lock must be evicted after last user finishes");

        // Ephemeral worktree keys (including failing operations) must never accumulate.
        for (let i = 0; i < 300; i += 1) {
          if (i % 2 === 0) {
            yield* pool.withLock(`/ephemeral/repo-${i}/.git`, Effect.void);
          } else {
            const exit = yield* Effect.exit(
              pool.withLock(`/ephemeral/repo-${i}/.git`, Effect.fail("boom")),
            );
            assert.isTrue(Exit.isFailure(exit));
          }
        }
        assert.strictEqual(pool.size, 0);
      }),
  );
});
