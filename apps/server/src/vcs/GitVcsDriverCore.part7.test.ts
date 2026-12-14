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
  describe("commit context", () => {
    it.effect("reads history through a chain of shared clones", () =>
      Effect.gen(function* () {
        const root = yield* makeTmpDir();
        const fileSystem = yield* FileSystem.FileSystem;
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const seed = `${root}/clone-0`;
        yield* fileSystem.makeDirectory(seed);
        yield* initRepoWithCommit(seed);
        let previous = seed;
        for (let index = 1; index <= 6; index += 1) {
          const next = `${root}/clone-${index}`;
          yield* git(root, ["clone", "--quiet", "--shared", previous, next]);
          previous = next;
        }
        // Six shared clones deep is within Git's alternate limit, not one level deeper.
        yield* writeTextFile(previous, "README.md", "changed\n");
        const chained = yield* driver.prepareCommitContext(previous, ["README.md"]);
        assert.include(chained?.stagedSummary ?? "", "M\tREADME.md");
        assert.include(chained?.stagedPatch ?? "", "-# test");
      }),
    );

    it.effect("leaves no objects behind when no commit follows, in a linked worktree too", () =>
      Effect.gen(function* () {
        const repo = yield* makeTmpDir();
        yield* initRepoWithCommit(repo);
        const linked = `${repo}/linked`;
        yield* git(repo, ["worktree", "add", "--quiet", linked]);
        const driver = yield* GitVcsDriver.GitVcsDriver;

        for (const cwd of [repo, linked]) {
          yield* writeTextFile(cwd, "README.md", `changed in ${cwd}\n`);
          yield* writeTextFile(cwd, "draft.txt", `drafted in ${cwd}\n`);
          const blobs = [
            yield* git(cwd, ["hash-object", "draft.txt"]),
            yield* git(cwd, ["hash-object", "README.md"]),
          ];
          const context = yield* driver.prepareCommitContext(cwd);
          assert.include(context?.stagedPatch ?? "", `+drafted in ${cwd}`);
          assert.include(context?.stagedPatch ?? "", "-# test");
          for (const blob of blobs) {
            const probe = yield* driver.execute({
              operation: "GitVcsDriver.test.git",
              cwd,
              args: ["cat-file", "-e", blob],
              allowNonZeroExit: true,
              timeoutMs: 10_000,
            });
            assert.notEqual(probe.exitCode, 0, `${blob} stayed in the repository`);
          }
        }
      }),
    );

    it.effect("prepares source patches without running textconv", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        yield* initRepoWithCommit(cwd);
        yield* git(cwd, ["config", "diff.probe.textconv", "touch textconv-ran; echo converted"]);
        yield* writeTextFile(cwd, ".gitattributes", "*.doc diff=probe\n");
        yield* writeTextFile(cwd, "notes.doc", "original source\n");
        yield* git(cwd, ["add", "."]);
        yield* git(cwd, ["commit", "-m", "source document"]);
        yield* writeTextFile(cwd, "notes.doc", "updated source\n");
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const fileSystem = yield* FileSystem.FileSystem;

        const context = yield* driver.prepareCommitContext(cwd, ["notes.doc"]);

        assert.include(context?.stagedPatch ?? "", "-original source");
        assert.include(context?.stagedPatch ?? "", "+updated source");
        assert.notInclude(context?.stagedPatch ?? "", "converted");
        assert.include(context?.stagedSummary ?? "", "notes.doc");
        assert.isFalse(yield* fileSystem.exists(`${cwd}/textconv-ran`));
      }),
    );

    it.effect("can omit the patch while preserving change detection and the real index", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        yield* initRepoWithCommit(cwd);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        assert.isNull(yield* driver.prepareCommitContext(cwd, undefined, { includePatch: false }));
        yield* writeTextFile(cwd, "selected.txt", "selected content\n");
        yield* writeTextFile(cwd, "other.txt", "other content\n");
        yield* git(cwd, ["add", "other.txt"]);
        const before = yield* git(cwd, ["diff", "--cached"]);
        const summaryOnly = yield* driver.prepareCommitContext(cwd, ["selected.txt"], {
          includePatch: false,
        });
        assert.include(summaryOnly?.stagedSummary ?? "", "selected.txt");
        assert.notInclude(summaryOnly?.stagedSummary ?? "", "other.txt");
        assert.equal(summaryOnly?.stagedPatch, "");
        const full = yield* driver.prepareCommitContext(cwd, ["selected.txt"]);
        assert.equal(full?.stagedSummary, summaryOnly?.stagedSummary);
        assert.include(full?.stagedPatch ?? "", "+selected content");
        assert.equal(yield* git(cwd, ["diff", "--cached"]), before);
      }),
    );

    it.effect.each(["root", "aliased-nested"] as const)(
      "prepares selected files without staging and commits only those files from %s",
      (location) =>
        Effect.gen(function* () {
          const sandbox = yield* makeTmpDir();
          const path = yield* Path.Path;
          const fileSystem = yield* FileSystem.FileSystem;
          const repository = path.join(sandbox, "repo");
          const nested = path.join(repository, "sub", "dir");
          yield* fileSystem.makeDirectory(nested, { recursive: true });
          yield* initRepoWithCommit(repository);
          const cwd = location === "aliased-nested" ? path.join(sandbox, "link") : repository;
          if (location === "aliased-nested") NodeFS.symlinkSync(nested, cwd, "junction");
          const driver = yield* GitVcsDriver.GitVcsDriver;
          const selected = "sub/dir/a.txt";
          yield* writeTextFile(repository, selected, "a\n");
          yield* writeTextFile(repository, "b.txt", "b\n");

          const context = yield* driver.prepareCommitContext(cwd, [selected]);
          assert.include(context?.stagedSummary ?? "", "a.txt");
          assert.notInclude(context?.stagedSummary ?? "", "b.txt");
          assert.equal(yield* git(repository, ["diff", "--cached", "--name-only"]), "");

          // A selected file staged and then reverted stages to nothing, like git commit --only.
          const head = yield* git(repository, ["rev-parse", "HEAD"]);
          yield* writeTextFile(repository, "README.md", "staged\n");
          yield* git(repository, ["add", "README.md"]);
          yield* git(repository, ["restore", "--source=HEAD", "--worktree", "--", "README.md"]);
          const empty = yield* driver
            .commit(cwd, "Empty", "", { stage: { filePaths: ["README.md"] } })
            .pipe(Effect.flip);
          assert.equal(empty._tag, "GitNothingToCommitError");
          assert.equal(yield* git(repository, ["rev-parse", "HEAD"]), head);

          const commit = yield* driver.commit(cwd, "Add a", "", {
            stage: { filePaths: [selected] },
          });
          assert.match(commit.commitSha, /^[a-f0-9]{40}$/);
          assert.equal(yield* git(repository, ["log", "-1", "--pretty=%s"]), "Add a");
          assert.equal(
            yield* git(repository, ["diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"]),
            selected,
          );
          const status = yield* git(repository, ["status", "--porcelain"]);
          assert.include(status, "?? b.txt");
          assert.notInclude(status, "a.txt");
        }),
    );

    it.effect("stops a selected-file commit when another process holds the index lock", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        yield* initRepoWithCommit(cwd);
        const head = yield* git(cwd, ["rev-parse", "HEAD"]);
        yield* writeTextFile(cwd, "a.txt", "a\n");
        yield* writeTextFile(cwd, "staged.txt", "staged\n");
        yield* git(cwd, ["add", "staged.txt"]);
        const lockPath = (yield* Path.Path).join(cwd, ".git", "index.lock");
        yield* (yield* FileSystem.FileSystem).writeFileString(lockPath, "");
        const { driver } = yield* makeDriverReleasingLock(
          (args) => args.includes("reset"),
          lockPath,
        );

        const error = yield* driver
          .commit(cwd, "Add a", "", { stage: { filePaths: ["a.txt"] } })
          .pipe(Effect.flip);

        assert.equal(error.operation, "GitVcsDriver.commit.reset");
        assert.equal(yield* git(cwd, ["rev-parse", "HEAD"]), head);
        assert.equal(yield* git(cwd, ["diff", "--cached", "--name-only"]), "staged.txt");
      }),
    );

    it.effect.each([
      { location: "root", ref: "refs/heads/MERGE_HEAD" },
      { location: "nested", ref: "refs/heads/MERGE_HEAD" },
      { location: "worktree", ref: "refs/heads/MERGE_HEAD" },
      { location: "root", ref: "refs/tags/MERGE_HEAD" },
      { location: "nested", ref: "refs/tags/MERGE_HEAD" },
      { location: "worktree", ref: "refs/tags/MERGE_HEAD" },
    ])(
      "commits selected files with a MERGE_HEAD ref and no merge ($location, $ref)",
      ({ location, ref }) =>
        Effect.gen(function* () {
          let cwd = yield* makeTmpDir();
          yield* initRepoWithCommit(cwd);
          const driver = yield* GitVcsDriver.GitVcsDriver;
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const originalHead = yield* git(cwd, ["rev-parse", "HEAD"]);
          yield* git(cwd, ["update-ref", ref, originalHead]);
          if (location === "worktree") {
            const linked = path.join(yield* makeTmpDir(), "linked");
            yield* git(cwd, ["worktree", "add", "-b", "linked", linked]);
            cwd = linked;
          }
          const commitCwd = location === "nested" ? path.join(cwd, "nested") : cwd;
          yield* fs.makeDirectory(commitCwd, { recursive: true });
          yield* writeTextFile(cwd, "selected.txt", "selected\n");
          yield* writeTextFile(cwd, "unrelated.txt", "unrelated\n");
          const mergePath = yield* git(commitCwd, ["rev-parse", "--git-path", "MERGE_HEAD"]);
          assert.isFalse(yield* fs.exists(path.resolve(commitCwd, mergePath)));

          yield* driver.commit(commitCwd, "Selected without merge", "", {
            stage: { filePaths: ["selected.txt"] },
          });

          assert.equal(yield* git(cwd, ["show", "-s", "--format=%P", "HEAD"]), originalHead);
          assert.equal(
            yield* git(cwd, ["show", "--pretty=", "--name-only", "HEAD"]),
            "selected.txt",
          );
          assert.equal(yield* git(cwd, ["rev-parse", ref]), originalHead);
          assert.include(yield* git(cwd, ["status", "--porcelain"]), "?? unrelated.txt");
        }),
    );

    it.effect.each([
      { location: "root", conflict: false, encoding: "utf8" },
      { location: "nested", conflict: false, encoding: "utf8" },
      { location: "worktree", conflict: false, encoding: "utf8" },
      { location: "root", conflict: true, encoding: "utf8" },
      { location: "nested", conflict: true, encoding: "utf8" },
      { location: "worktree", conflict: true, encoding: "utf8" },
      { location: "root", conflict: true, encoding: "utf16le" },
      { location: "root", conflict: true, encoding: "utf16le", large: true },
    ])(
      "rejects selected-file merge commits without mutation ($location, conflict: $conflict, $encoding)",
      ({ location, conflict, encoding, large }) =>
        Effect.gen(function* () {
          let cwd = yield* makeTmpDir();
          const { initialBranch } = yield* initRepoWithCommit(cwd);
          const writeReadme = (text: string) =>
            Effect.sync(() =>
              NodeFS.writeFileSync(
                NodePath.join(cwd, "README.md"),
                encoding === "utf16le" ? Buffer.from(`\ufeff${text}`, "utf16le") : text,
              ),
            );
          if (encoding === "utf16le") {
            yield* writeTextFile(
              cwd,
              ".gitattributes",
              "README.md text working-tree-encoding=UTF-16\n",
            );
            yield* writeReadme("base\n");
            yield* git(cwd, ["add", "."]);
            yield* git(cwd, ["commit", "-m", "Declare UTF-16 encoding"]);
          }
          const driver = yield* GitVcsDriver.GitVcsDriver;
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          yield* git(cwd, ["checkout", "-b", "feature"]);
          yield* writeTextFile(cwd, "feature.txt", "feature\n");
          if (conflict) yield* writeReadme("feature version\n");
          yield* git(cwd, ["add", "."]);
          yield* git(cwd, ["commit", "-m", "Feature"]);
          const featureHead = yield* git(cwd, ["rev-parse", "HEAD"]);
          yield* git(cwd, ["checkout", initialBranch]);
          yield* writeTextFile(cwd, "main.txt", "main\n");
          if (conflict) yield* writeReadme("main version\n");
          yield* git(cwd, ["add", "."]);
          yield* git(cwd, ["commit", "-m", "Main"]);
          const mainHead = yield* git(cwd, ["rev-parse", "HEAD"]);
          if (location === "worktree") {
            const worktree = path.join(yield* makeTmpDir(), "linked");
            yield* git(cwd, ["worktree", "add", "-b", "linked", worktree]);
            cwd = worktree;
          }
          const merge = yield* driver.execute({
            operation: "test.merge",
            cwd,
            args: ["merge", "--no-commit", "--no-ff", "feature"],
            allowNonZeroExit: true,
          });
          assert.equal(merge.exitCode, conflict ? 1 : 0);
          yield* writeTextFile(cwd, "unrelated.txt", "unrelated\n");
          const commitCwd = location === "nested" ? path.join(cwd, "nested") : cwd;
          yield* fs.makeDirectory(commitCwd, { recursive: true });
          const gitDir = yield* git(cwd, ["rev-parse", "--absolute-git-dir"]);
          const names = ["index", "MERGE_HEAD", "MERGE_MSG", "MERGE_MODE", "ORIG_HEAD"];
          const before = names.map((name) => NodeFS.readFileSync(path.join(gitDir, name)));
          const files = ["README.md", "feature.txt", "main.txt", "unrelated.txt"];
          const contents = files.map((name) => NodeFS.readFileSync(path.join(cwd, name)));
          const unmerged = yield* git(cwd, ["ls-files", "--unmerged"]);

          const result = yield* driver
            .commit(commitCwd, "Partial merge", "", { stage: { filePaths: ["feature.txt"] } })
            .pipe(Effect.result);
          if (Result.isSuccess(result)) {
            const parents = yield* git(cwd, ["show", "-s", "--format=%P", "HEAD"]);
            assert.fail(
              `Selected merge commit succeeded with parents ${parents}; MERGE_HEAD exists: ${NodeFS.existsSync(path.join(gitDir, "MERGE_HEAD"))}`,
            );
          } else {
            assert.include(result.failure.detail, "Cannot commit selected files during a merge");
            assert.include(result.failure.detail, "Commit all files");
          }
          assert.deepEqual(
            names.map((name) => NodeFS.readFileSync(path.join(gitDir, name))),
            before,
          );
          assert.deepEqual(
            files.map((name) => NodeFS.readFileSync(path.join(cwd, name))),
            contents,
          );
          assert.equal(yield* git(cwd, ["rev-parse", "HEAD"]), mainHead);
          assert.equal(yield* git(cwd, ["ls-files", "--unmerged"]), unmerged);

          const resolvedText = `Heading\n=======\n\nresolved${large ? "x".repeat(17 * 1024 * 1024) : ""}\n`;
          if (conflict) {
            const unresolved = yield* driver
              .commit(commitCwd, "Unresolved merge", "", { stage: {} })
              .pipe(Effect.result);
            assert.isTrue(Result.isFailure(unresolved), "committed an unresolved conflict");
            assert.equal(yield* git(cwd, ["rev-parse", "HEAD"]), mainHead);
            assert.equal(yield* git(cwd, ["ls-files", "--unmerged"]), unmerged);
            // A lone "=======" is a heading underline, not a conflict boundary.
            yield* writeReadme(resolvedText);
            assert.isNotNull(
              yield* driver.prepareCommitContext(commitCwd, undefined, { includePatch: false }),
            );
          }
          yield* driver.commit(commitCwd, "Finish merge", "", { stage: {} });
          assert.equal(
            yield* git(cwd, ["show", "-s", "--format=%P", "HEAD"]),
            `${mainHead} ${featureHead}`,
          );
          assert.isFalse(NodeFS.existsSync(path.join(gitDir, "MERGE_HEAD")));
          assert.equal(yield* git(cwd, ["show", "HEAD:feature.txt"]), "feature");
          assert.equal(yield* git(cwd, ["show", "HEAD:unrelated.txt"]), "unrelated");
          if (large) {
            assert.equal(
              yield* git(cwd, ["cat-file", "-s", "HEAD:README.md"]),
              String(Buffer.byteLength(resolvedText)),
            );
          } else if (conflict)
            assert.equal(
              yield* git(cwd, ["show", "HEAD:README.md"]),
              "Heading\n=======\n\nresolved",
            );
        }),
    );

    it.effect("reports a merge resolved to HEAD's tree as committable", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        // A branch named MERGE_HEAD is not a merge in progress.
        yield* git(cwd, ["branch", "MERGE_HEAD"]);
        assert.isNull(yield* driver.prepareCommitContext(cwd, undefined, { includePatch: false }));
        const empty = yield* driver.commit(cwd, "Empty", "", { stage: {} }).pipe(Effect.flip);
        assert.equal(empty._tag, "GitNothingToCommitError");
        yield* git(cwd, ["branch", "-D", "MERGE_HEAD"]);
        yield* git(cwd, ["checkout", "-b", "feature"]);
        yield* writeTextFile(cwd, "README.md", "feature version\n");
        yield* git(cwd, ["commit", "-am", "Feature"]);
        yield* git(cwd, ["checkout", initialBranch]);
        yield* writeTextFile(cwd, "README.md", "main version\n");
        yield* git(cwd, ["commit", "-am", "Main"]);
        const merge = yield* driver.execute({
          operation: "test.merge",
          cwd,
          args: ["merge", "feature"],
          allowNonZeroExit: true,
        });
        assert.equal(merge.exitCode, 1);
        yield* writeTextFile(cwd, "README.md", "main version\n");

        assert.isNotNull(
          yield* driver.prepareCommitContext(cwd, undefined, { includePatch: false }),
        );
        const mainHead = yield* git(cwd, ["rev-parse", "HEAD"]);
        const featureHead = yield* git(cwd, ["rev-parse", "feature"]);
        yield* driver.commit(cwd, "Merge feature", "", { stage: {} });
        assert.equal(
          yield* git(cwd, ["show", "-s", "--format=%P", "HEAD"]),
          `${mainHead} ${featureHead}`,
        );
      }),
    );

    it.effect.each([
      { operation: "cherry-pick", head: "CHERRY_PICK_HEAD", refs: "files" },
      { operation: "revert", head: "REVERT_HEAD", refs: "files" },
      // Reftable keeps CHERRY_PICK_HEAD and REVERT_HEAD as refs with no file under .git.
      { operation: "cherry-pick", head: "CHERRY_PICK_HEAD", refs: "reftable" },
      { operation: "revert", head: "REVERT_HEAD", refs: "reftable" },
    ])(
      "rejects selected-file commits during a $operation ($refs)",
      ({ operation, head, refs }, ctx) =>
        Effect.gen(function* () {
          if (refs === "reftable" && !gitHasReftable)
            return ctx.skip("Needs Git 2.45 or later for reftable.");
          const cwd = yield* makeTmpDir();
          if (refs === "reftable") yield* commitInitialRepo(cwd, ["--ref-format=reftable"]);
          else yield* initRepoWithCommit(cwd);
          // Reftable leaves .git/HEAD as a stub, so ask Git for the branch.
          const initialBranch = yield* git(cwd, ["symbolic-ref", "--short", "HEAD"]);
          const driver = yield* GitVcsDriver.GitVcsDriver;
          yield* git(cwd, ["checkout", "-b", "other"]);
          yield* writeTextFile(cwd, "README.md", "other version\n");
          yield* writeTextFile(cwd, "picked.txt", "picked\n");
          yield* git(cwd, ["add", "."]);
          yield* git(cwd, ["commit", "-m", "Other"]);
          if (operation === "cherry-pick") yield* git(cwd, ["checkout", initialBranch]);
          yield* writeTextFile(cwd, "README.md", "main version\n");
          yield* git(cwd, ["commit", "-am", "Main"]);
          const originalHead = yield* git(cwd, ["rev-parse", "HEAD"]);
          yield* git(cwd, ["branch", head]);
          const result = yield* driver.execute({
            operation: `test.${operation}`,
            cwd,
            args: [operation, operation === "cherry-pick" ? "other" : "HEAD~1"],
            allowNonZeroExit: true,
          });
          assert.equal(result.exitCode, 1);
          yield* writeTextFile(cwd, "README.md", "resolved version\n");
          yield* git(cwd, ["add", "README.md"]);
          const selected = operation === "cherry-pick" ? "picked.txt" : "README.md";

          const commit = yield* driver
            .commit(cwd, "Partial", "", { stage: { filePaths: [selected] } })
            .pipe(Effect.result);

          assert.isTrue(Result.isFailure(commit), `Selected-file ${operation} commit succeeded`);
          assert.equal(yield* git(cwd, ["rev-parse", "HEAD"]), originalHead);
          assert.equal(
            yield* git(cwd, [
              "-c",
              "core.warnAmbiguousRefs=false",
              "rev-parse",
              "--verify",
              "--symbolic-full-name",
              head,
            ]),
            head,
          );
        }),
    );

    it.effect("rejects selected-file commits during a multi-commit no-commit cherry-pick", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const path = yield* Path.Path;
        yield* writeTextFile(cwd, "a.txt", "base a\n");
        yield* writeTextFile(cwd, "b.txt", "base b\n");
        yield* git(cwd, ["add", "."]);
        yield* git(cwd, ["commit", "-m", "Base"]);
        yield* git(cwd, ["checkout", "-b", "feature"]);
        yield* writeTextFile(cwd, "a.txt", "feature a\n");
        yield* writeTextFile(cwd, "b.txt", "feature b\n");
        yield* git(cwd, ["commit", "-am", "Feature one"]);
        yield* writeTextFile(cwd, "later.txt", "later\n");
        yield* git(cwd, ["add", "."]);
        yield* git(cwd, ["commit", "-m", "Feature two"]);
        yield* git(cwd, ["checkout", initialBranch]);
        yield* writeTextFile(cwd, "a.txt", "main a\n");
        yield* writeTextFile(cwd, "b.txt", "main b\n");
        yield* git(cwd, ["commit", "-am", "Main"]);
        const head = yield* git(cwd, ["rev-parse", "HEAD"]);
        const started = yield* driver.execute({
          operation: "test.sequencer",
          cwd,
          args: ["cherry-pick", "--no-commit", "feature~1", "feature"],
          allowNonZeroExit: true,
        });
        assert.equal(started.exitCode, 1);
        yield* writeTextFile(cwd, "a.txt", "resolved a\n");
        const gitDir = yield* git(cwd, ["rev-parse", "--absolute-git-dir"]);
        assert.isFalse(NodeFS.existsSync(path.join(gitDir, "CHERRY_PICK_HEAD")));
        const names = ["index", "sequencer/todo", "sequencer/head"];
        const before = names.map((name) => NodeFS.readFileSync(path.join(gitDir, name)));

        const error = yield* driver
          .commit(cwd, "Partial", "", { stage: { filePaths: ["a.txt"] } })
          .pipe(Effect.flip);
        assert.include(error.detail, "Cannot commit selected files during a cherry-pick or revert");
        assert.deepEqual(
          names.map((name) => NodeFS.readFileSync(path.join(gitDir, name))),
          before,
        );
        assert.equal(yield* git(cwd, ["rev-parse", "HEAD"]), head);
      }),
    );

    it.effect("treats selected file paths literally", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        yield* initRepoWithCommit(cwd);
        const driver = yield* GitVcsDriver.GitVcsDriver;

        yield* writeTextFile(cwd, "selected[1].txt", "literal\n");
        yield* writeTextFile(cwd, "selected1.txt", "pattern match\n");

        const context = yield* driver.prepareCommitContext(cwd, ["selected[1].txt"]);

        assert.include(context?.stagedSummary ?? "", "selected[1].txt");
        assert.notInclude(context?.stagedSummary ?? "", "selected1.txt");
        assert.equal(yield* git(cwd, ["diff", "--cached", "--name-only"]), "");
        yield* driver.commit(cwd, "Add literal path", "", {
          stage: { filePaths: ["selected[1].txt"] },
        });
        assert.equal(
          yield* git(cwd, ["show", "--pretty=", "--name-only", "HEAD"]),
          "selected[1].txt",
        );

        const status = yield* git(cwd, ["status", "--porcelain"]);
        assert.include(status, "?? selected1.txt");
      }),
    );

    it.effect("keeps other files conflicted through a selected-file commit", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        yield* initRepoWithCommit(cwd);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        // git stash pop leaves README.md conflicted with no merge in progress.
        yield* writeTextFile(cwd, "README.md", "stashed version\n");
        yield* git(cwd, ["stash"]);
        yield* writeTextFile(cwd, "README.md", "committed version\n");
        yield* writeTextFile(cwd, "same.txt", "same\n");
        yield* writeTextFile(cwd, "gone.txt", "gone\n");
        yield* git(cwd, ["add", "same.txt", "gone.txt"]);
        yield* git(cwd, ["commit", "-am", "Change README"]);
        const pop = yield* driver.execute({
          operation: "test.stashPop",
          cwd,
          args: ["stash", "pop"],
          allowNonZeroExit: true,
        });
        assert.equal(pop.exitCode, 1);
        const unmerged = yield* git(cwd, ["ls-files", "--unmerged"]);

        // A selected file staged and then reverted has nothing to commit despite the conflict.
        const unchangedHead = yield* git(cwd, ["rev-parse", "HEAD"]);
        yield* writeTextFile(cwd, "same.txt", "staged\n");
        yield* git(cwd, ["add", "same.txt"]);
        yield* git(cwd, ["restore", "--source=HEAD", "--worktree", "--", "same.txt"]);
        const empty = yield* driver
          .commit(cwd, "Empty", "", { stage: { filePaths: ["same.txt"] } })
          .pipe(Effect.flip);
        assert.equal(empty._tag, "GitNothingToCommitError");
        assert.equal(yield* git(cwd, ["rev-parse", "HEAD"]), unchangedHead);
        assert.equal(yield* git(cwd, ["ls-files", "--unmerged"]), unmerged);

        yield* (yield* FileSystem.FileSystem).remove((yield* Path.Path).join(cwd, "gone.txt"));
        yield* driver.commit(cwd, "Remove gone", "", { stage: { filePaths: ["gone.txt"] } });
        assert.equal(
          yield* git(cwd, ["show", "--pretty=", "--name-status", "HEAD"]),
          "D\tgone.txt",
        );

        yield* writeTextFile(cwd, "other.txt", "other\n");
        const head = yield* git(cwd, ["rev-parse", "HEAD"]);
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const nested = path.join(cwd, "nested");
        yield* fs.makeDirectory(nested);
        // A formatting hook stages its edit into the temporary index that --only commits from.
        yield* writeTextFile(
          cwd,
          ".git/hooks/pre-commit",
          "#!/bin/sh\necho formatted >> other.txt\ngit add other.txt\n",
        );
        yield* fs.chmod(path.join(cwd, ".git/hooks/pre-commit"), 0o755);

        yield* driver.commit(cwd, "Add other", "", { stage: { filePaths: ["other.txt"] } });

        assert.equal(yield* git(cwd, ["rev-parse", "HEAD~1"]), head);
        assert.equal(yield* git(cwd, ["show", "--pretty=", "--name-only", "HEAD"]), "other.txt");
        assert.equal(yield* git(cwd, ["show", "HEAD:other.txt"]), "other\nformatted");
        assert.equal(yield* git(cwd, ["show", ":other.txt"]), "other\nformatted");
        assert.equal(yield* git(cwd, ["ls-files", "--unmerged"]), unmerged);
        const all = yield* driver.prepareCommitContext(nested).pipe(Effect.flip);
        assert.equal(
          all.detail,
          "Cannot commit with unresolved merge conflicts in README.md. Resolve them, then commit.",
        );
      }),
    );

    const commitWithHooks = (hooks: Record<string, string>) =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        yield* initRepoWithCommit(cwd);
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        for (const [name, script] of Object.entries(hooks)) {
          yield* writeTextFile(cwd, `.git/hooks/${name}`, `#!/bin/sh\n${script}\n`);
          yield* fs.chmod(path.join(cwd, ".git/hooks", name), 0o755);
        }
        yield* writeTextFile(cwd, "a.txt", "a\n");
        const events: string[] = [];
        const result = yield* (yield* GitVcsDriver.GitVcsDriver)
          .commit(cwd, "Add a", "", {
            stage: { filePaths: ["a.txt"] },
            progress: {
              onHookStarted: (hookName) => Effect.sync(() => void events.push(`start ${hookName}`)),
              onHookFinished: ({ hookName, exitCode }) =>
                Effect.sync(() => void events.push(`finish ${hookName} ${exitCode}`)),
            },
          })
          .pipe(Effect.result);
        return { events, committed: Result.isSuccess(result) };
      });

    it.effect("reports each commit hook finishing with its exit code", () =>
      Effect.gen(function* () {
        // The pre-commit hook runs git, whose own children reuse child_id 0 in the shared trace.
        const { events, committed } = yield* commitWithHooks({
          "pre-commit": "git -c alias.noop='!false' noop\nexit 0",
          "commit-msg": "exit 0",
        });
        assert.isTrue(committed);
        assert.deepEqual(events, [
          "start pre-commit",
          "finish pre-commit 0",
          "start commit-msg",
          "finish commit-msg 0",
        ]);
      }),
    );

    it.effect("reports the exit code of a commit hook that rejects the commit", () =>
      Effect.gen(function* () {
        const { events, committed } = yield* commitWithHooks({ "commit-msg": "exit 3" });
        assert.isFalse(committed);
        assert.deepEqual(events, ["start commit-msg", "finish commit-msg 3"]);
      }),
    );

    it.effect.each([false, true])(
      "preserves partial staging and split-index files (split: %s)",
      (split) =>
        Effect.gen(function* () {
          const cwd = yield* makeTmpDir();
          yield* initRepoWithCommit(cwd);
          if (split) yield* git(cwd, ["config", "core.splitIndex", "true"]);
          yield* writeTextFile(cwd, "README.md", "# test\nstaged\n");
          yield* git(cwd, ["add", "README.md"]);
          yield* writeTextFile(cwd, "README.md", "# test\nstaged\nunstaged\n");
          yield* writeTextFile(cwd, "untracked.txt", "untracked\n");
          yield* writeTextFile(cwd, ".gitignore", "ignored.txt\n");
          yield* writeTextFile(cwd, "ignored.txt", "ignored\n");
          const before = NodeFS.readFileSync(`${cwd}/.git/index`);
          const shared = NodeFS.readdirSync(`${cwd}/.git`).filter((name) =>
            name.startsWith("sharedindex."),
          );
          const driver = yield* GitVcsDriver.GitVcsDriver;
          for (const paths of [undefined, ["README.md"]]) {
            const context = yield* driver.prepareCommitContext(cwd, paths);
            assert.include(context?.stagedPatch ?? "", "unstaged");
            assert.notInclude(context?.stagedSummary ?? "", "ignored.txt");
            assert.deepEqual(NodeFS.readFileSync(`${cwd}/.git/index`), before);
            assert.deepEqual(
              NodeFS.readdirSync(`${cwd}/.git`).filter((name) => name.startsWith("sharedindex.")),
              shared,
            );
          }
        }),
    );

    it.effect("prepares an unborn repository without creating a real index", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const driver = yield* GitVcsDriver.GitVcsDriver;
        yield* driver.initRepo({ cwd });
        yield* git(cwd, ["config", "user.email", "test@test.com"]);
        yield* git(cwd, ["config", "user.name", "Test"]);
        yield* writeTextFile(cwd, "initial.txt", "initial\n");
        for (const paths of [undefined, ["initial.txt"]]) {
          const context = yield* driver.prepareCommitContext(cwd, paths);
          assert.include(context?.stagedSummary ?? "", "initial.txt");
          assert.isFalse(NodeFS.existsSync(`${cwd}/.git/index`));
        }
        yield* driver.commit(cwd, "Initial", "", { stage: { filePaths: ["initial.txt"] } });
        assert.equal(yield* git(cwd, ["show", "HEAD:initial.txt"]), "initial");
      }),
    );

    it.effect("preserves merge metadata while preparing selected and all files", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        yield* git(cwd, ["checkout", "-b", "feature"]);
        yield* writeTextFile(cwd, "feature.txt", "feature\n");
        yield* git(cwd, ["add", "."]);
        yield* git(cwd, ["commit", "-m", "Feature"]);
        yield* git(cwd, ["checkout", initialBranch]);
        yield* git(cwd, ["merge", "--no-commit", "--no-ff", "feature"]);
        yield* writeTextFile(cwd, "README.md", "# test\nmerge edit\n");
        const names = ["index", "MERGE_HEAD", "MERGE_MSG", "ORIG_HEAD"];
        const before = names.map((name) => NodeFS.readFileSync(`${cwd}/.git/${name}`));
        const driver = yield* GitVcsDriver.GitVcsDriver;
        for (const paths of [undefined, ["README.md"]]) {
          yield* driver.prepareCommitContext(cwd, paths);
          assert.deepEqual(
            names.map((name) => NodeFS.readFileSync(`${cwd}/.git/${name}`)),
            before,
          );
        }
      }),
    );
  });

  describe("remote operations", () => {
    it.effect("creates a worktree from the latest fetched remote commit", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const remote = yield* makeTmpDir("git-remote-");
        const peer = yield* makeTmpDir("git-peer-");
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        yield* git(remote, ["init", "--bare"]);
        yield* git(cwd, ["remote", "add", "origin", remote]);
        yield* git(cwd, ["push", "-u", "origin", initialBranch]);
        yield* git(remote, ["--git-dir=.", "symbolic-ref", "HEAD", `refs/heads/${initialBranch}`]);
        const beforeFetch = yield* git(cwd, ["rev-parse", `refs/remotes/origin/${initialBranch}`]);

        yield* git(peer, ["clone", remote, "."]);
        yield* git(peer, ["config", "user.email", "test@test.com"]);
        yield* git(peer, ["config", "user.name", "Test"]);
        yield* writeTextFile(peer, "remote-change.txt", "remote\n");
        yield* git(peer, ["add", "remote-change.txt"]);
        yield* git(peer, ["commit", "-m", "remote change"]);
        yield* git(peer, ["push", "origin", initialBranch]);
        const remoteHead = yield* git(peer, ["rev-parse", "HEAD"]);
        assert.notEqual(beforeFetch, remoteHead);

        yield* git(peer, ["push", "origin", "HEAD:refs/heads/unrelated"]);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        yield* driver.fetchRemote({
          cwd,
          remoteName: "origin",
          refName: `origin/${initialBranch}`,
        });
        assert.isFalse(
          yield* driver.remoteBranchExists({ cwd, remoteName: "origin", refName: "unrelated" }),
        );

        assert.equal(
          yield* driver.remoteBranchExists({
            cwd,
            remoteName: "origin",
            refName: initialBranch,
          }),
          true,
        );
        assert.equal(
          yield* driver.remoteBranchExists({
            cwd,
            remoteName: "origin",
            refName: "local-only",
          }),
          false,
        );

        const resolvedBase = yield* driver.resolveRemoteTrackingCommit({
          cwd,
          refName: initialBranch,
          fallbackRemoteName: "origin",
        });
        const explicitlyResolvedBase = yield* driver.resolveRemoteTrackingCommit({
          cwd,
          refName: `origin/${initialBranch}`,
          fallbackRemoteName: "origin",
        });

        assert.deepEqual(resolvedBase, {
          commitSha: remoteHead,
          remoteRefName: `origin/${initialBranch}`,
        });
        assert.deepEqual(explicitlyResolvedBase, resolvedBase);
        assert.equal(yield* git(cwd, ["rev-parse", initialBranch]), beforeFetch);

        const pathService = yield* Path.Path;
        const worktreePath = pathService.join(
          yield* makeTmpDir("git-fetched-worktrees-"),
          "fetched-origin",
        );
        yield* driver.createWorktree({
          cwd,
          path: worktreePath,
          refName: resolvedBase.commitSha,
          newRefName: "prismux/fetched-origin",
          baseRefName: resolvedBase.remoteRefName,
        });

        assert.equal(yield* git(worktreePath, ["rev-parse", "HEAD"]), remoteHead);
        const preview = yield* driver.getReviewDiffPreview({ cwd: worktreePath });
        const comparisonBase = preview.sources.find(
          (source) => source.kind === "branch-range",
        )!.baseRef;
        assert.equal(
          yield* git(worktreePath, ["rev-parse", `${comparisonBase}^{commit}`]),
          remoteHead,
        );
        assert.equal(
          yield* driver.readConfigValue(worktreePath, "branch.prismux/fetched-origin.remote"),
          null,
        );
        const status = yield* driver.statusDetails(worktreePath);
        assert.equal(status.aheadCount, 0);
        assert.equal(status.aheadOfDefaultCount, 0);

        yield* driver.fetchRemote({ cwd, remoteName: "origin", refName: "local-only" });
        assert.isTrue(
          yield* driver.remoteBranchExists({ cwd, remoteName: "origin", refName: "unrelated" }),
        );
      }),
    );

    it.effect("fetches the selected worktree base for Changes", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const fork = yield* makeTmpDir("git-fork-");
        const source = yield* makeTmpDir("git-source-");
        yield* initRepoWithCommit(cwd);
        yield* git(cwd, ["branch", "-M", "stable"]);
        yield* git(fork, ["init", "--bare"]);
        yield* git(source, ["init", "--bare"]);
        yield* git(cwd, ["remote", "add", "origin", fork]);
        yield* git(cwd, ["remote", "add", "upstream", source]);
        yield* git(cwd, ["push", "origin", "stable"]);
        yield* git(cwd, ["push", "-u", "upstream", "stable:release"]);
        const localHead = yield* git(cwd, ["rev-parse", "HEAD"]);

        yield* writeTextFile(cwd, "fork.txt", "fork-only work\n");
        yield* git(cwd, ["add", "fork.txt"]);
        yield* git(cwd, ["commit", "-m", "fork work"]);
        yield* git(cwd, ["push", "origin", "HEAD:refs/heads/release"]);
        yield* git(cwd, ["reset", "--hard", localHead]);

        // Advance the source without updating this checkout's tracking refs.
        yield* writeTextFile(cwd, "upstream.txt", "upstream-only work\n");
        yield* git(cwd, ["add", "upstream.txt"]);
        yield* git(cwd, ["commit", "-m", "source advance"]);
        const remoteHead = yield* git(cwd, ["rev-parse", "HEAD"]);
        yield* git(source, ["--git-dir=.", "fetch", cwd, "stable:refs/heads/release"]);
        yield* git(cwd, ["reset", "--hard", localHead]);
        const driver = yield* GitVcsDriver.GitVcsDriver;

        const fetched = yield* driver.fetchWorktreeBaseCommit({ cwd, refName: "stable" });
        assert.deepEqual(fetched, {
          commitSha: remoteHead,
          remoteRefName: "upstream/release",
        });
        yield* git(cwd, ["update-ref", "-d", "refs/remotes/upstream/release"]);
        assert.deepEqual(
          yield* driver.fetchWorktreeBaseCommit({ cwd, refName: "upstream/release" }),
          { commitSha: remoteHead, remoteRefName: "upstream/release" },
        );
        yield* git(cwd, ["branch", "--unset-upstream", "stable"]);
        assert.deepEqual(yield* driver.fetchWorktreeBaseCommit({ cwd, refName: "stable" }), {
          commitSha: localHead,
          remoteRefName: "origin/stable",
        });
        assert.equal(yield* git(cwd, ["rev-parse", "stable"]), localHead);

        const path = yield* Path.Path;
        const worktreePath = path.join(yield* makeTmpDir("git-worktrees-"), "feature");
        yield* driver.createWorktree({
          cwd,
          path: worktreePath,
          refName: fetched!.commitSha,
          newRefName: "feature/from-upstream",
          baseRefName: `refs/remotes/${fetched!.remoteRefName}`,
        });
        assert.equal(yield* git(worktreePath, ["rev-parse", "HEAD"]), remoteHead);
        yield* writeTextFile(worktreePath, "feature.txt", "feature work\n");
        yield* git(worktreePath, ["add", "feature.txt"]);
        yield* git(worktreePath, ["commit", "-m", "feature work"]);

        const preview = yield* driver.getReviewDiffPreview({ cwd: worktreePath });
        const changes = preview.sources.find((source) => source.kind === "branch-range")!;
        assert.deepStrictEqual(changes.files, [
          {
            path: "feature.txt",
            previousPath: null,
            changeType: "new",
            additions: 1,
            deletions: 0,
          },
        ]);
        assert.include(changes.diff, "+feature work");
        assert.notInclude(changes.diff, "upstream-only work");
        const status = yield* driver.statusDetailsLocal(worktreePath, {
          includeBranchChanges: true,
        });
        assert.strictEqual(status.aheadCount, 1);
        assert.strictEqual(status.branchChanges?.insertions, 1);
        assert.strictEqual(status.branchChanges?.deletions, 0);
        // gh pr create consumes this setting verbatim as the hosted target branch.
        assert.equal(
          yield* driver.readConfigValue(
            worktreePath,
            "branch.feature/from-upstream.prismux-merge-base",
          ),
          "release",
        );
        assert.equal(changes.baseRef, "upstream/release");
      }),
    );

    it.effect("does not use a deleted remote worktree base's stale tracking commit", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const remote = yield* makeTmpDir("git-remote-");
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        yield* git(remote, ["init", "--bare"]);
        yield* git(cwd, ["remote", "add", "origin", remote]);
        yield* git(cwd, ["push", "-u", "origin", `${initialBranch}:release`]);
        yield* git(remote, ["--git-dir=.", "update-ref", "-d", "refs/heads/release"]);
        const driver = yield* GitVcsDriver.GitVcsDriver;

        assert.equal(
          yield* git(cwd, ["rev-parse", "refs/remotes/origin/release"]),
          yield* git(cwd, ["rev-parse", "HEAD"]),
        );
        assert.isNull(yield* driver.fetchWorktreeBaseCommit({ cwd, refName: initialBranch }));
        yield* git(cwd, ["remote", "remove", "origin"]);
        assert.isNull(yield* driver.fetchWorktreeBaseCommit({ cwd, refName: initialBranch }));
      }),
    );

    it.effect("fetches a worktree base without downloading tags", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const remote = yield* makeTmpDir("git-remote-");
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        yield* git(remote, ["init", "--bare"]);
        yield* git(cwd, ["remote", "add", "origin", remote]);
        yield* git(cwd, ["push", "-u", "origin", initialBranch]);
        const localHead = yield* git(cwd, ["rev-parse", "HEAD"]);
        yield* git(cwd, ["commit", "--allow-empty", "-m", "tagged release"]);
        const remoteHead = yield* git(cwd, ["rev-parse", "HEAD"]);
        yield* git(cwd, ["tag", "v1"]);
        yield* git(cwd, ["push", "origin", initialBranch, "v1"]);
        yield* git(cwd, ["tag", "-d", "v1"]);
        yield* git(cwd, ["reset", "--hard", localHead]);
        yield* git(cwd, ["update-ref", "-d", `refs/remotes/origin/${initialBranch}`]);
        const driver = yield* GitVcsDriver.GitVcsDriver;

        assert.deepEqual(yield* driver.fetchWorktreeBaseCommit({ cwd, refName: initialBranch }), {
          commitSha: remoteHead,
          remoteRefName: `origin/${initialBranch}`,
        });
        assert.equal(yield* git(cwd, ["tag", "--list", "v1"]), "");
      }),
    );

    it.effect("fetches the remote a caller already resolved for the worktree base", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const remote = yield* makeTmpDir("git-remote-");
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        yield* git(remote, ["init", "--bare"]);
        yield* git(cwd, ["remote", "add", "origin", remote]);
        yield* git(cwd, ["push", "origin", initialBranch]);
        const head = yield* git(cwd, ["rev-parse", "HEAD"]);
        const driver = yield* GitVcsDriver.GitVcsDriver;

        assert.isNull(yield* driver.fetchWorktreeBaseCommit({ cwd, refName: "unpublished" }));
        assert.deepEqual(
          yield* driver.fetchWorktreeBaseCommit({
            cwd,
            refName: "unpublished",
            remote: { remoteName: "origin", branchName: initialBranch },
          }),
          { commitSha: head, remoteRefName: `origin/${initialBranch}` },
        );
      }),
    );

    it.effect("fails instead of falling back when the worktree base remote is unreachable", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        yield* git(cwd, ["remote", "add", "origin", `${cwd}/missing.git`]);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const error = yield* driver
          .fetchWorktreeBaseCommit({ cwd, refName: initialBranch })
          .pipe(Effect.flip);
        assert.equal(error._tag, "GitCommandError");
      }),
    );

    it.effect.each([false, true])(
      "pushes with upstream setup and skips when already up to date (autoSetupMerge=%s)",
      (autoSetupMerge) =>
        Effect.gen(function* () {
          const cwd = yield* makeTmpDir();
          const remote = yield* makeTmpDir("git-remote-");
          const { initialBranch } = yield* initRepoWithCommit(cwd);
          if (autoSetupMerge) {
            yield* git(cwd, ["config", "branch.autoSetupMerge", "always"]);
          }
          yield* git(remote, ["init", "--bare"]);
          yield* git(cwd, ["remote", "add", "origin", remote]);
          yield* (yield* GitVcsDriver.GitVcsDriver).createRef({
            cwd,
            refName: "feature/push",
          });
          yield* (yield* GitVcsDriver.GitVcsDriver).switchRef({
            cwd,
            refName: "feature/push",
          });
          yield* writeTextFile(cwd, "feature.txt", "feature\n");
          yield* git(cwd, ["add", "-A"]);
          yield* (yield* GitVcsDriver.GitVcsDriver).commit(cwd, "Add feature", "");

          const driver = yield* GitVcsDriver.GitVcsDriver;
          if (autoSetupMerge) {
            assert.equal(yield* driver.readConfigValue(cwd, "branch.feature/push.remote"), ".");
            assert.equal(
              yield* driver.readConfigValue(cwd, "branch.feature/push.merge"),
              `refs/heads/${initialBranch}`,
            );
          }

          const pushed = yield* (yield* GitVcsDriver.GitVcsDriver).pushCurrentBranch(cwd, null);
          assert.deepInclude(pushed, {
            status: "pushed",
            branch: "feature/push",
            setUpstream: true,
          });
          assert.equal(
            yield* git(cwd, ["rev-parse", "--abbrev-ref", "@{upstream}"]),
            "origin/feature/push",
          );

          if (autoSetupMerge) {
            assert.equal(
              yield* driver.readConfigValue(cwd, "branch.feature/push.prismux-merge-base"),
              initialBranch,
            );
            assert.equal(
              yield* driver.readConfigValue(cwd, "branch.feature/push.prismux-merge-base-ref"),
              `refs/heads/${initialBranch}`,
            );
          }

          const skipped = yield* (yield* GitVcsDriver.GitVcsDriver).pushCurrentBranch(cwd, null);
          assert.deepInclude(skipped, {
            status: "skipped_up_to_date",
            branch: "feature/push",
          });
        }),
    );

    it.effect("publishes a new branch at the same commit as its local upstream", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const remote = yield* makeTmpDir("git-remote-");
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        yield* git(remote, ["init", "--bare"]);
        yield* git(cwd, ["remote", "add", "origin", remote]);
        yield* git(cwd, ["push", "-u", "origin", initialBranch]);
        const remoteBase = yield* git(remote, [
          "--git-dir=.",
          "rev-parse",
          `refs/heads/${initialBranch}`,
        ]);
        yield* writeTextFile(cwd, "feature.txt", "feature\n");
        yield* git(cwd, ["add", "feature.txt"]);
        const { commitSha } = yield* driver.commit(cwd, "Add feature", "");
        yield* git(cwd, ["config", "branch.autoSetupMerge", "always"]);
        yield* driver.createRef({ cwd, refName: "feature/push" });
        yield* driver.switchRef({ cwd, refName: "feature/push" });
        assert.equal(
          yield* git(cwd, ["rev-parse", "--symbolic-full-name", "@{upstream}"]),
          `refs/heads/${initialBranch}`,
        );

        const pushed = yield* driver.pushCurrentBranch(cwd, null);

        assert.deepInclude(pushed, {
          status: "pushed",
          upstreamBranch: "origin/feature/push",
          setUpstream: true,
        });
        assert.equal(
          yield* git(remote, ["--git-dir=.", "rev-parse", "refs/heads/feature/push"]),
          commitSha,
        );
        assert.equal(
          yield* git(remote, ["--git-dir=.", "rev-parse", `refs/heads/${initialBranch}`]),
          remoteBase,
        );
      }),
    );

    it.effect("republishes a branch whose upstream was deleted", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const remote = yield* makeTmpDir("git-remote-");
        yield* initRepoWithCommit(cwd);
        yield* git(remote, ["init", "--bare"]);
        yield* git(cwd, ["remote", "add", "origin", remote]);
        yield* (yield* GitVcsDriver.GitVcsDriver).createRef({
          cwd,
          refName: "feature/push",
        });
        yield* (yield* GitVcsDriver.GitVcsDriver).switchRef({
          cwd,
          refName: "feature/push",
        });
        yield* writeTextFile(cwd, "feature.txt", "feature\n");
        yield* git(cwd, ["add", "-A"]);
        yield* (yield* GitVcsDriver.GitVcsDriver).commit(cwd, "Add feature", "");

        yield* (yield* GitVcsDriver.GitVcsDriver).pushCurrentBranch(cwd, null);

        yield* git(cwd, ["push", "origin", "--delete", "feature/push"]);
        yield* writeTextFile(cwd, "followup.txt", "followup\n");
        yield* git(cwd, ["add", "-A"]);
        yield* (yield* GitVcsDriver.GitVcsDriver).commit(cwd, "Add followup", "");
        const republished = yield* (yield* GitVcsDriver.GitVcsDriver).pushCurrentBranch(cwd, null);
        assert.deepInclude(republished, { status: "pushed", branch: "feature/push" });
        assert.equal(
          yield* git(remote, ["--git-dir=.", "rev-parse", "refs/heads/feature/push"]),
          yield* git(cwd, ["rev-parse", "HEAD"]),
        );

        const fork = yield* makeTmpDir("git-fork-");
        yield* git(fork, ["init", "--bare"]);
        yield* git(cwd, ["remote", "add", "fork", fork]);
        yield* git(cwd, ["remote", "add", "feature", fork]);
        yield* git(cwd, ["push", "-u", "fork", "feature/push"]);
        yield* git(cwd, ["push", "fork", "--delete", "feature/push"]);
        yield* writeTextFile(cwd, "fork.txt", "fork\n");
        yield* git(cwd, ["add", "-A"]);
        yield* (yield* GitVcsDriver.GitVcsDriver).commit(cwd, "Add fork change", "");
        assert.deepInclude(
          yield* (yield* GitVcsDriver.GitVcsDriver).resolvePushTarget(cwd, {
            branch: "feature/push",
            hasUpstream: false,
          }),
          { remoteName: "fork", branchName: "feature/push" },
        );
        const forkRepublished = yield* (yield* GitVcsDriver.GitVcsDriver).pushCurrentBranch(
          cwd,
          null,
        );
        assert.deepInclude(forkRepublished, { upstreamBranch: "fork/feature/push" });
        assert.equal(
          yield* git(fork, ["--git-dir=.", "rev-parse", "refs/heads/feature/push"]),
          yield* git(cwd, ["rev-parse", "HEAD"]),
        );

        yield* git(cwd, ["config", "branch.feature/push.remote", "."]);
        yield* git(cwd, ["config", "branch.feature/push.merge", "refs/heads/push"]);
        yield* writeTextFile(cwd, "local.txt", "local\n");
        yield* git(cwd, ["add", "-A"]);
        yield* (yield* GitVcsDriver.GitVcsDriver).commit(cwd, "Add local change", "");
        const localUpstreamGone = yield* (yield* GitVcsDriver.GitVcsDriver).pushCurrentBranch(
          cwd,
          null,
        );
        assert.deepInclude(localUpstreamGone, { upstreamBranch: "origin/feature/push" });

        yield* git(cwd, ["push", "fork", "HEAD:refs/heads/release"]);
        yield* git(cwd, ["branch", "-u", "fork/release"]);
        yield* git(cwd, ["push", "fork", "--delete", "release"]);
        yield* writeTextFile(cwd, "release.txt", "release\n");
        yield* git(cwd, ["add", "-A"]);
        yield* (yield* GitVcsDriver.GitVcsDriver).commit(cwd, "Add release change", "");
        yield* (yield* GitVcsDriver.GitVcsDriver).pushCurrentBranch(cwd, null);
        assert.equal(
          yield* (yield* GitVcsDriver.GitVcsDriver).readConfigValue(
            cwd,
            "branch.feature/push.prismux-merge-base",
          ),
          "release",
        );
      }),
    );

    it.effect("rebases a pushed branch's pulls when branch.autoSetupRebase asks for it", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const remote = yield* makeTmpDir("git-remote-");
        yield* initRepoWithCommit(cwd);
        yield* git(remote, ["init", "--bare"]);
        yield* git(cwd, ["remote", "add", "origin", remote]);
        yield* git(cwd, ["config", "branch.autoSetupRebase", "always"]);
        yield* git(cwd, ["checkout", "-q", "-b", "feature/rebase"]);
        const driver = yield* GitVcsDriver.GitVcsDriver;

        assert.deepInclude(yield* driver.pushCurrentBranch(cwd, null), { setUpstream: true });
        assert.equal(yield* driver.readConfigValue(cwd, "branch.feature/rebase.rebase"), "true");
      }),
    );

    it.effect("reports a push whose upstream could not be recorded", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const remote = yield* makeTmpDir("git-remote-");
        yield* initRepoWithCommit(cwd);
        yield* git(remote, ["init", "--bare"]);
        yield* git(cwd, ["remote", "add", "origin", remote]);
        yield* git(cwd, ["checkout", "-q", "-b", "feature/locked"]);
        yield* writeTextFile(cwd, ".git/config.lock", "");
        const driver = yield* GitVcsDriver.GitVcsDriver;

        // Recording the upstream retries on the real clock before giving up.
        const pushed = yield* TestClock.withLive(driver.pushCurrentBranch(cwd, null));

        assert.deepInclude(pushed, { status: "pushed", setUpstream: false });
        assert.include(
          yield* git(cwd, ["ls-remote", "origin", "refs/heads/feature/locked"]),
          yield* git(cwd, ["rev-parse", "HEAD"]),
        );
        assert.equal(yield* driver.readConfigValue(cwd, "branch.feature/locked.remote"), null);
      }),
    );

    it.effect.each(["feature/push", "origin/feature/push"])(
      "publishes %s when the configured diff base already contains HEAD",
      (branch) =>
        Effect.gen(function* () {
          const cwd = yield* makeTmpDir();
          const originRemote = yield* makeTmpDir("git-origin-remote-");
          const upstreamRemote = yield* makeTmpDir("git-upstream-remote-");
          yield* initRepoWithCommit(cwd);
          const driver = yield* GitVcsDriver.GitVcsDriver;
          yield* git(cwd, ["branch", "-M", "main"]);
          yield* git(originRemote, ["init", "--bare"]);
          yield* git(upstreamRemote, ["init", "--bare"]);
          yield* git(cwd, ["remote", "add", "origin", originRemote]);
          yield* git(cwd, ["remote", "add", "upstream", upstreamRemote]);
          yield* git(cwd, ["push", "origin", "main", "main:refs/heads/feature/push"]);
          yield* git(cwd, ["checkout", "--no-track", "-b", branch]);
          yield* writeTextFile(cwd, "feature.txt", "feature\n");
          yield* git(cwd, ["add", "-A"]);
          yield* driver.commit(cwd, "Add feature", "");
          yield* git(cwd, ["push", "upstream", "HEAD:refs/heads/main"]);
          yield* git(cwd, ["config", `branch.${branch}.gh-merge-base`, "upstream/main"]);

          const status = yield* driver.statusDetails(cwd);
          assert.equal(status.hasUpstream, false);
          assert.equal(status.aheadCount, 0);
          assert.equal(status.behindCount, 0);
          const head = yield* git(cwd, ["rev-parse", "HEAD"]);
          assert.notEqual(
            yield* git(originRemote, ["--git-dir=.", "rev-parse", "refs/heads/feature/push"]),
            head,
          );

          const pushed = yield* driver.pushCurrentBranch(cwd, null);
          assert.deepInclude(pushed, {
            status: "pushed",
            branch,
            upstreamBranch: "origin/feature/push",
            setUpstream: true,
          });
          assert.equal(
            yield* git(originRemote, ["--git-dir=.", "rev-parse", "refs/heads/feature/push"]),
            head,
          );

          yield* git(cwd, ["branch", "--unset-upstream"]);
          const skipped = yield* driver.pushCurrentBranch(cwd, null);
          assert.deepInclude(skipped, { status: "skipped_up_to_date", branch });

          yield* writeTextFile(cwd, "remote.txt", "remote update\n");
          yield* git(cwd, ["add", "-A"]);
          yield* driver.commit(cwd, "Advance publish branch", "");
          yield* git(cwd, ["push", "origin", "HEAD:refs/heads/feature/push"]);
          const publishedHead = yield* git(originRemote, [
            "--git-dir=.",
            "rev-parse",
            "refs/heads/feature/push",
          ]);
          yield* git(cwd, ["reset", "--hard", head]);
          const skippedBehindRemote = yield* driver.pushCurrentBranch(cwd, null);
          assert.deepInclude(skippedBehindRemote, { status: "skipped_up_to_date", branch });
          assert.equal(
            yield* git(originRemote, ["--git-dir=.", "rev-parse", "refs/heads/feature/push"]),
            publishedHead,
          );

          const pushOnlyRemote = yield* makeTmpDir("git-push-only-remote-");
          yield* git(pushOnlyRemote, ["init", "--bare"]);
          yield* git(cwd, ["remote", "set-url", "--push", "origin", pushOnlyRemote]);
          const pushedToPushUrl = yield* driver.pushCurrentBranch(cwd, null);
          assert.deepInclude(pushedToPushUrl, { status: "pushed", branch });
          assert.equal(
            yield* git(pushOnlyRemote, ["--git-dir=.", "rev-parse", "refs/heads/feature/push"]),
            head,
          );
        }),
    );

    it.effect(
      "pushes upstream branches to the remote branch name, not the upstream shorthand",
      () =>
        Effect.gen(function* () {
          const cwd = yield* makeTmpDir();
          const remote = yield* makeTmpDir("git-remote-");
          yield* initRepoWithCommit(cwd);
          const driver = yield* GitVcsDriver.GitVcsDriver;
          yield* git(cwd, ["branch", "-M", "main"]);
          yield* git(remote, ["init", "--bare"]);
          yield* git(cwd, ["remote", "add", "origin", remote]);
          yield* git(cwd, ["push", "-u", "origin", "main"]);
          yield* writeTextFile(cwd, "upstream.txt", "upstream\n");
          yield* git(cwd, ["add", "-A"]);
          yield* driver.commit(cwd, "Add upstream update", "");

          const pushed = yield* driver.pushCurrentBranch(cwd, null);

          assert.deepInclude(pushed, {
            status: "pushed",
            branch: "main",
            upstreamBranch: "origin/main",
            setUpstream: false,
          });
          assert.equal(
            yield* git(remote, ["--git-dir=.", "log", "-1", "--pretty=%s", "main"]),
            "Add upstream update",
          );
          const badBranch = yield* driver.execute({
            operation: "GitVcsDriver.test.showBadRemoteBranch",
            cwd: remote,
            args: ["--git-dir=.", "show-ref", "--verify", "--quiet", "refs/heads/origin/main"],
            allowNonZeroExit: true,
            timeoutMs: 10_000,
          });
          assert.notEqual(badBranch.exitCode, 0);
        }),
    );

    it.effect.each([
      { baseBranch: "dev", local: false, branch: "feature/x", deleted: false },
      { baseBranch: "dev", local: true, branch: "feature/x", deleted: false },
      { baseBranch: "feature/base", local: true, branch: "feature/x", deleted: false },
      { baseBranch: "upstream", local: true, branch: "feature/x", deleted: false },
      { baseBranch: "upstream/feature/x", local: true, branch: "feature/x", deleted: false },
      { baseBranch: "dev", local: false, branch: "origin/dev", deleted: true },
    ])(
      "publishes $branch tracking $baseBranch (local=$local, deleted=$deleted) without updating the base",
      ({ baseBranch, local, branch, deleted }) =>
        Effect.gen(function* () {
          const cwd = yield* makeTmpDir();
          const remote = yield* makeTmpDir("git-remote-");
          const upstream = yield* makeTmpDir("git-upstream-");
          yield* initRepoWithCommit(cwd);
          const driver = yield* GitVcsDriver.GitVcsDriver;
          yield* git(cwd, ["branch", "-M", "main"]);
          yield* git(remote, ["init", "--bare"]);
          yield* git(cwd, ["remote", "add", "origin", remote]);
          yield* git(cwd, ["push", "-u", "origin", "main"]);
          yield* git(cwd, ["checkout", "--no-track", "-b", baseBranch]);
          yield* git(cwd, ["push", "-u", "origin", baseBranch]);
          const devSha = yield* git(cwd, ["rev-parse", "HEAD"]);
          yield* git(upstream, ["init", "--bare"]);
          yield* git(cwd, ["remote", "add", "upstream", upstream]);
          yield* writeTextFile(cwd, "upstream.txt", "upstream work\n");
          yield* git(cwd, ["add", "-A"]);
          yield* driver.commit(cwd, "Add upstream update", "");
          yield* git(cwd, ["push", "upstream", baseBranch]);
          const upstreamDevSha = yield* git(cwd, ["rev-parse", "HEAD"]);
          yield* git(cwd, [
            "checkout",
            "--track",
            "-b",
            branch,
            local ? `refs/heads/${baseBranch}` : `refs/remotes/upstream/${baseBranch}`,
          ]);
          assert.equal(
            yield* driver.readConfigValue(cwd, `branch.${branch}.remote`),
            local ? "." : "upstream",
          );
          yield* writeTextFile(cwd, "feature.txt", "feature\n");
          yield* git(cwd, ["add", "-A"]);
          yield* driver.commit(cwd, "Add feature", "");
          if (deleted) {
            yield* git(cwd, ["push", "upstream", "--delete", baseBranch]);
          }
          const publishBranch = branch === "origin/dev" ? "dev" : branch;
          assert.deepInclude(
            yield* driver.resolvePushTarget(cwd, { branch, hasUpstream: !deleted }),
            { remoteName: "origin", branchName: publishBranch },
          );

          const pushed = yield* driver.pushCurrentBranch(cwd, null);

          assert.deepInclude(pushed, {
            status: "pushed",
            branch,
            upstreamBranch: `origin/${publishBranch}`,
            setUpstream: true,
          });
          assert.equal(
            yield* git(remote, ["--git-dir=.", "log", "-1", "--pretty=%s", publishBranch]),
            "Add feature",
          );
          if (publishBranch !== baseBranch) {
            assert.equal(
              yield* git(remote, ["--git-dir=.", "rev-parse", `refs/heads/${baseBranch}`]),
              devSha,
            );
          }
          assert.equal(
            yield* git(upstream, [
              "--git-dir=.",
              "for-each-ref",
              "--format=%(objectname)",
              `refs/heads/${baseBranch}`,
            ]),
            deleted ? "" : upstreamDevSha,
          );
          assert.equal(
            yield* git(cwd, ["rev-parse", "--symbolic-full-name", "@{upstream}"]),
            `refs/remotes/origin/${publishBranch}`,
          );
          assert.equal(
            yield* driver.readConfigValue(cwd, `branch.${branch}.prismux-merge-base`),
            baseBranch,
          );
          assert.equal(
            yield* driver.readConfigValue(cwd, `branch.${branch}.prismux-merge-base-ref`),
            local ? `refs/heads/${baseBranch}` : `refs/remotes/upstream/${baseBranch}`,
          );
          assert.equal(yield* git(cwd, ["rev-parse", `refs/heads/${baseBranch}`]), upstreamDevSha);

          if (deleted) return;

          const preview = yield* driver.getReviewDiffPreview({ cwd });
          const changes = preview.sources.find((source) => source.kind === "branch-range")!;
          assert.deepStrictEqual(changes.files, [
            {
              path: "feature.txt",
              previousPath: null,
              changeType: "new",
              additions: 1,
              deletions: 0,
            },
          ]);
          assert.equal(
            changes.baseRef,
            local ? `refs/heads/${baseBranch}` : `upstream/${baseBranch}`,
          );
        }),
    );

    it.effect.each([
      { upstreamRef: "refs/remotes/origin/main", baseKey: "gh-merge-base" },
      { upstreamRef: "refs/heads/main", baseKey: "gh-merge-base" },
      { upstreamRef: "refs/heads/main", baseKey: "t3-merge-base" },
      { upstreamRef: "refs/heads/main", baseKey: "prismux-merge-base" },
    ])(
      "keeps a recorded $baseKey when publishing a branch tracking $upstreamRef",
      ({ upstreamRef, baseKey }) =>
        Effect.gen(function* () {
          const cwd = yield* makeTmpDir();
          const remote = yield* makeTmpDir("git-remote-");
          yield* initRepoWithCommit(cwd);
          const driver = yield* GitVcsDriver.GitVcsDriver;
          yield* git(cwd, ["branch", "-M", "main"]);
          yield* git(remote, ["init", "--bare"]);
          yield* git(cwd, ["remote", "add", "origin", remote]);
          yield* git(cwd, ["push", "-u", "origin", "main"]);
          yield* git(cwd, ["checkout", "--track", "-b", "feature/y", upstreamRef]);
          yield* git(cwd, ["config", `branch.feature/y.${baseKey}`, "release/v2"]);
          yield* git(cwd, [
            "config",
            "branch.feature/y.prismux-merge-base-ref",
            "refs/heads/release/v2",
          ]);
          yield* writeTextFile(cwd, "feature.txt", "feature\n");
          yield* git(cwd, ["add", "-A"]);
          yield* driver.commit(cwd, "Add feature", "");

          const pushed = yield* driver.pushCurrentBranch(cwd, null);

          assert.deepInclude(pushed, {
            status: "pushed",
            branch: "feature/y",
            upstreamBranch: "origin/feature/y",
            setUpstream: true,
          });
          assert.equal(
            yield* driver.readConfigValue(cwd, `branch.feature/y.${baseKey}`),
            "release/v2",
          );
          assert.equal(yield* driver.readBranchBase(cwd, "feature/y"), "release/v2");
          assert.equal(
            yield* driver.readConfigValue(cwd, "branch.feature/y.prismux-merge-base-ref"),
            "refs/heads/release/v2",
          );
        }),
    );

    it.effect(
      "readBranchBase prefers prismux-merge-base over legacy t3-merge-base and gh-merge-base",
      () =>
        Effect.gen(function* () {
          const cwd = yield* makeTmpDir();
          yield* initRepoWithCommit(cwd);
          const driver = yield* GitVcsDriver.GitVcsDriver;
          yield* git(cwd, ["checkout", "-b", "feature/base-order"]);

          yield* git(cwd, ["config", "branch.feature/base-order.gh-merge-base", "gh-base"]);
          assert.equal(yield* driver.readBranchBase(cwd, "feature/base-order"), "gh-base");

          yield* git(cwd, ["config", "branch.feature/base-order.t3-merge-base", "t3-base"]);
          assert.equal(yield* driver.readBranchBase(cwd, "feature/base-order"), "t3-base");

          yield* git(cwd, [
            "config",
            "branch.feature/base-order.prismux-merge-base",
            "prismux-base",
          ]);
          assert.equal(yield* driver.readBranchBase(cwd, "feature/base-order"), "prismux-base");
        }),
    );

    it.effect.each(["main", "feature/base"])(
      "rejects publishing a branch tracking local %s without a git remote",
      (parent) =>
        Effect.gen(function* () {
          const cwd = yield* makeTmpDir();
          yield* initRepoWithCommit(cwd);
          const driver = yield* GitVcsDriver.GitVcsDriver;
          yield* git(cwd, ["branch", "-M", parent]);
          yield* git(cwd, ["checkout", "--track", "-b", "child", `refs/heads/${parent}`]);
          yield* writeTextFile(cwd, "feature.txt", "feature\n");
          yield* git(cwd, ["add", "-A"]);
          yield* driver.commit(cwd, "Add feature", "");
          const parentSha = yield* git(cwd, ["rev-parse", `refs/heads/${parent}`]);

          const error = yield* driver.pushCurrentBranch(cwd, null).pipe(Effect.flip);

          assert.equal(error._tag, "GitCommandError");
          assert.equal(error.operation, "GitVcsDriver.pushCurrentBranch");
          assert.equal(
            error.detail,
            "Cannot push because no git remote is configured for this repository.",
          );
          assert.equal(yield* git(cwd, ["rev-parse", `refs/heads/${parent}`]), parentSha);
        }),
    );

    it.effect("publishes a local-tracking branch named like a remote ref under its full name", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const remote = yield* makeTmpDir("git-remote-");
        yield* initRepoWithCommit(cwd);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        yield* git(cwd, ["branch", "-M", "main"]);
        yield* git(remote, ["init", "--bare"]);
        yield* git(cwd, ["remote", "add", "origin", remote]);
        yield* git(cwd, ["push", "-u", "origin", "main"]);
        const mainSha = yield* git(cwd, ["rev-parse", "refs/heads/main"]);
        yield* git(cwd, ["checkout", "--track", "-b", "origin/main", "refs/heads/main"]);
        yield* writeTextFile(cwd, "feature.txt", "feature\n");
        yield* git(cwd, ["add", "-A"]);
        yield* driver.commit(cwd, "Add feature", "");

        const pushed = yield* driver.pushCurrentBranch(cwd, null);

        assert.deepInclude(pushed, {
          status: "pushed",
          branch: "origin/main",
          upstreamBranch: "origin/origin/main",
        });
        assert.equal(yield* git(remote, ["--git-dir=.", "rev-parse", "refs/heads/main"]), mainSha);
        assert.equal(
          yield* git(remote, ["--git-dir=.", "log", "-1", "--pretty=%s", "refs/heads/origin/main"]),
          "Add feature",
        );
      }),
    );

    it.effect("still pushes a git-mangled tracking alias to its upstream head", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const remote = yield* makeTmpDir("git-remote-");
        yield* initRepoWithCommit(cwd);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        yield* git(cwd, ["branch", "-M", "main"]);
        yield* git(remote, ["init", "--bare"]);
        yield* git(cwd, ["remote", "add", "my-org/upstream", remote]);
        yield* git(cwd, ["push", "my-org/upstream", "main:effect-atom"]);
        yield* git(cwd, ["fetch", "my-org/upstream"]);
        yield* git(cwd, ["checkout", "--track", "my-org/upstream/effect-atom"]);
        assert.equal(
          yield* git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]),
          "upstream/effect-atom",
        );
        yield* writeTextFile(cwd, "alias.txt", "alias\n");
        yield* git(cwd, ["add", "-A"]);
        yield* driver.commit(cwd, "Add alias update", "");

        const pushed = yield* driver.pushCurrentBranch(cwd, null);

        assert.deepInclude(pushed, {
          status: "pushed",
          branch: "upstream/effect-atom",
          upstreamBranch: "my-org/upstream/effect-atom",
          setUpstream: false,
        });
        assert.equal(
          yield* git(remote, ["--git-dir=.", "log", "-1", "--pretty=%s", "effect-atom"]),
          "Add alias update",
        );

        yield* git(cwd, ["push", "my-org/upstream", "--delete", "effect-atom"]);
        assert.deepInclude(
          yield* driver.resolvePushTarget(cwd, {
            branch: "upstream/effect-atom",
            hasUpstream: false,
          }),
          { remoteName: "my-org/upstream", branchName: "effect-atom" },
        );
        assert.deepInclude(yield* driver.pushCurrentBranch(cwd, null), {
          upstreamBranch: "my-org/upstream/effect-atom",
          setUpstream: true,
        });
        assert.equal(
          yield* git(remote, ["--git-dir=.", "rev-parse", "refs/heads/effect-atom"]),
          yield* git(cwd, ["rev-parse", "HEAD"]),
        );
        assert.equal(
          yield* git(remote, [
            "--git-dir=.",
            "for-each-ref",
            "--format=%(refname)",
            "refs/heads/upstream/",
          ]),
          "",
        );
      }),
    );

    it.effect("pushes to the requested remote instead of the primary remote", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const originRemote = yield* makeTmpDir("git-origin-remote-");
        const publishRemote = yield* makeTmpDir("git-publish-remote-");
        yield* initRepoWithCommit(cwd);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        yield* git(cwd, ["branch", "-M", "main"]);
        yield* git(originRemote, ["init", "--bare"]);
        yield* git(publishRemote, ["init", "--bare"]);
        yield* git(cwd, ["remote", "add", "origin", originRemote]);
        yield* git(cwd, ["remote", "add", "origin-1", publishRemote]);

        const pushed = yield* driver.pushCurrentBranch(cwd, null, { remoteName: "origin-1" });

        assert.deepInclude(pushed, {
          status: "pushed",
          branch: "main",
          upstreamBranch: "origin-1/main",
          setUpstream: true,
        });
        assert.equal(
          yield* git(publishRemote, ["--git-dir=.", "log", "-1", "--pretty=%s", "main"]),
          "initial commit",
        );
        const originMain = yield* driver.execute({
          operation: "GitVcsDriver.test.originMainMissing",
          cwd: originRemote,
          args: ["--git-dir=.", "show-ref", "--verify", "--quiet", "refs/heads/main"],
          allowNonZeroExit: true,
          timeoutMs: 10_000,
        });
        assert.notEqual(originMain.exitCode, 0);
      }),
    );

    it.effect.each(["branch.topic.pushRemote", "remote.pushDefault"] as const)(
      "pushes a branch tracking its upstream head to the %s remote",
      (configKey) =>
        Effect.gen(function* () {
          const cwd = yield* makeTmpDir();
          const upstreamRemote = yield* makeTmpDir("git-upstream-remote-");
          const forkRemote = yield* makeTmpDir("git-fork-remote-");
          yield* initRepoWithCommit(cwd);
          const driver = yield* GitVcsDriver.GitVcsDriver;
          yield* git(upstreamRemote, ["init", "--bare"]);
          yield* git(forkRemote, ["init", "--bare"]);
          yield* git(cwd, ["remote", "add", "upstream", upstreamRemote]);
          yield* git(cwd, ["remote", "add", "fork", forkRemote]);
          yield* git(cwd, ["checkout", "-b", "topic"]);
          yield* git(cwd, ["push", "upstream", "topic"]);
          yield* git(cwd, ["push", "fork", "topic"]);
          yield* git(cwd, ["branch", "--set-upstream-to=upstream/topic"]);
          yield* git(cwd, ["config", configKey, "fork"]);
          const upstreamTopicSha = yield* git(cwd, ["rev-parse", "HEAD"]);
          yield* writeTextFile(cwd, "fork.txt", "fork\n");
          yield* git(cwd, ["add", "-A"]);
          yield* driver.commit(cwd, "Add fork update", "");

          const pushed = yield* driver.pushCurrentBranch(cwd, null);

          assert.deepInclude(pushed, {
            status: "pushed",
            branch: "topic",
            upstreamBranch: "fork/topic",
            pushRemote: "fork",
            setUpstream: false,
          });
          assert.equal(
            yield* git(forkRemote, ["--git-dir=.", "log", "-1", "--pretty=%s", "topic"]),
            "Add fork update",
          );
          assert.equal(
            yield* git(upstreamRemote, ["--git-dir=.", "rev-parse", "topic"]),
            upstreamTopicSha,
          );
          assert.equal(
            yield* git(cwd, ["rev-parse", "--abbrev-ref", "@{upstream}"]),
            "upstream/topic",
          );
        }),
    );

    it.effect.each(["deleted", "rewound"] as const)(
      "pushes an up-to-date tracked branch to the push remote when its branch there is %s",
      (forkState) =>
        Effect.gen(function* () {
          const cwd = yield* makeTmpDir();
          const upstreamRemote = yield* makeTmpDir("git-upstream-remote-");
          const forkRemote = yield* makeTmpDir("git-fork-remote-");
          yield* initRepoWithCommit(cwd);
          const driver = yield* GitVcsDriver.GitVcsDriver;
          yield* git(upstreamRemote, ["init", "--bare"]);
          yield* git(forkRemote, ["init", "--bare"]);
          yield* git(cwd, ["remote", "add", "upstream", upstreamRemote]);
          yield* git(cwd, ["remote", "add", "fork", forkRemote]);
          yield* git(cwd, ["checkout", "-b", "topic"]);
          yield* writeTextFile(cwd, "upstream.txt", "upstream\n");
          yield* git(cwd, ["add", "-A"]);
          yield* driver.commit(cwd, "Add upstream update", "");
          yield* git(cwd, ["push", "-u", "upstream", "topic"]);
          yield* git(cwd, ["config", "remote.pushDefault", "fork"]);
          // Another checkout changes the fork after this one last fetched it,
          // leaving a local fork/topic that still contains HEAD.
          yield* git(cwd, ["push", "fork", "topic"]);
          yield* git(
            forkRemote,
            forkState === "deleted"
              ? ["--git-dir=.", "update-ref", "-d", "refs/heads/topic"]
              : ["--git-dir=.", "update-ref", "refs/heads/topic", "topic~1"],
          );

          const pushed = yield* driver.pushCurrentBranch(cwd, null);

          assert.deepInclude(pushed, {
            status: "pushed",
            upstreamBranch: "fork/topic",
            pushRemote: "fork",
          });
          assert.equal(
            yield* git(forkRemote, ["--git-dir=.", "log", "-1", "--pretty=%s", "topic"]),
            "Add upstream update",
          );
          assert.equal(
            yield* git(cwd, ["rev-parse", "--abbrev-ref", "@{upstream}"]),
            "upstream/topic",
          );
        }),
    );

    it.effect.each([
      { pushUrls: [], status: "skipped_up_to_date" },
      { pushUrls: ["mirror"], status: "pushed" },
      { pushUrls: ["fork", "mirror"], status: "pushed" },
    ] as const)(
      "skips an up-to-date tracked branch only when every push URL has it (pushurl $pushUrls)",
      ({ pushUrls, status }) =>
        Effect.gen(function* () {
          const cwd = yield* makeTmpDir();
          const upstreamRemote = yield* makeTmpDir("git-upstream-remote-");
          const remotes = {
            fork: yield* makeTmpDir("git-fork-remote-"),
            mirror: yield* makeTmpDir("git-mirror-remote-"),
          };
          yield* initRepoWithCommit(cwd);
          const driver = yield* GitVcsDriver.GitVcsDriver;
          yield* git(upstreamRemote, ["init", "--bare"]);
          yield* git(remotes.fork, ["init", "--bare"]);
          yield* git(remotes.mirror, ["init", "--bare"]);
          yield* git(cwd, ["remote", "add", "upstream", upstreamRemote]);
          yield* git(cwd, ["remote", "add", "fork", remotes.fork]);
          yield* git(cwd, ["checkout", "-b", "topic"]);
          yield* git(cwd, ["push", "-u", "upstream", "topic"]);
          yield* git(cwd, ["push", "fork", "topic"]);
          yield* git(cwd, ["config", "remote.pushDefault", "fork"]);
          for (const name of pushUrls) {
            yield* git(cwd, ["remote", "set-url", "--add", "--push", "fork", remotes[name]]);
          }

          const pushed = yield* driver.pushCurrentBranch(cwd, null);

          assert.deepInclude(pushed, { status, upstreamBranch: "fork/topic", pushRemote: "fork" });
          const head = yield* git(cwd, ["rev-parse", "HEAD"]);
          for (const name of pushUrls) {
            assert.equal(
              yield* git(remotes[name], ["--git-dir=.", "rev-parse", "refs/heads/topic"]),
              head,
            );
          }
          assert.equal(
            yield* git(cwd, ["rev-parse", "--abbrev-ref", "@{upstream}"]),
            "upstream/topic",
          );
        }),
    );

    it.effect("pushes an up-to-date branch whose tracked remote has a separate push URL", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const fetchRemote = yield* makeTmpDir("git-fetch-remote-");
        const pushRemote = yield* makeTmpDir("git-push-remote-");
        yield* initRepoWithCommit(cwd);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        yield* git(fetchRemote, ["init", "--bare"]);
        yield* git(pushRemote, ["init", "--bare"]);
        yield* git(cwd, ["remote", "add", "origin", fetchRemote]);
        yield* git(cwd, ["checkout", "-b", "topic"]);
        yield* git(cwd, ["push", "-u", "origin", "topic"]);
        yield* git(cwd, ["remote", "set-url", "--push", "origin", pushRemote]);

        const pushed = yield* driver.pushCurrentBranch(cwd, null);

        assert.deepInclude(pushed, { status: "pushed", upstreamBranch: "origin/topic" });
        assert.equal(
          yield* git(pushRemote, ["--git-dir=.", "rev-parse", "refs/heads/topic"]),
          yield* git(cwd, ["rev-parse", "HEAD"]),
        );
      }),
    );

    it.effect("skips an up-to-date branch whose differently named upstream is its base", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const upstreamRemote = yield* makeTmpDir("git-upstream-remote-");
        const forkRemote = yield* makeTmpDir("git-fork-remote-");
        yield* initRepoWithCommit(cwd);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        yield* git(upstreamRemote, ["init", "--bare"]);
        yield* git(forkRemote, ["init", "--bare"]);
        yield* git(cwd, ["remote", "add", "upstream", upstreamRemote]);
        yield* git(cwd, ["remote", "add", "fork", forkRemote]);
        yield* git(cwd, ["push", "upstream", "HEAD:refs/heads/release"]);
        yield* git(cwd, ["fetch", "upstream"]);
        yield* git(cwd, ["checkout", "-b", "topic", "--track", "upstream/release"]);
        yield* git(cwd, ["config", "remote.pushDefault", "fork"]);

        const pushed = yield* driver.pushCurrentBranch(cwd, null);

        assert.deepInclude(pushed, {
          status: "skipped_up_to_date",
          upstreamBranch: "upstream/release",
        });
        assert.equal(yield* git(forkRemote, ["--git-dir=.", "branch", "--list", "topic"]), "");
      }),
    );
  });
});
