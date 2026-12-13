// @effect-diagnostics nodeBuiltinImport:off - Native OS shell association bridge uses Node fs/path/child_process directly
/**
 * Native OS file association enumeration, default browser detection with PNG icons,
 * safe open-with-application launching, and Save-As copying.
 */
import type {
  DesktopDefaultBrowserInfo,
  DesktopFileApplication,
  DesktopSaveFileAsResult,
} from "@prismux/core-contracts";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const VALID_ICON_DATA_URL_RE = /^data:image\/(?:png|svg\+xml);base64,[A-Za-z0-9+/=]+$/;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/u;

const FILE_APPLICATIONS_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const FILE_APPLICATIONS_CACHE_MAX_ENTRIES = 128;
const NATIVE_QUERY_TIMEOUT_MS = 15_000;

export type NativeCommandRunner = (
  command: string,
  args: readonly string[],
  signal: AbortSignal,
  visibility: "hidden" | "visible",
) => Promise<{ readonly stdout: string; readonly stderr: string }>;

export interface ElectronNativeHooks {
  readonly getFileIcon?: (filePath: string) => Promise<string | null>;
  readonly openPath?: (filePath: string) => Promise<string>;
  readonly showItemInFolder?: (filePath: string) => void;
  readonly showSaveDialog?: (options: {
    readonly title?: string;
    readonly defaultPath: string;
    readonly filters?: Array<{ readonly name: string; readonly extensions: string[] }>;
    readonly properties?: Array<"showOverwriteConfirmation" | "createDirectory">;
  }) => Promise<{ readonly canceled: boolean; readonly filePath?: string | undefined }>;
  readonly getDownloadsPath?: () => string;
}

export interface NativeFileAssociationsInternals {
  readonly platform?: NodeJS.Platform;
  readonly run?: NativeCommandRunner;
  readonly env?: NodeJS.ProcessEnv;
  readonly now?: () => number;
  readonly electron?: ElectronNativeHooks;
}

/** Shell-free `execFile` runner with UTF-8 stdio, abort propagation, and timeout guard. */
export const runNativeCommand: NativeCommandRunner = (command, args, signal, visibility) =>
  new Promise((resolve, reject) => {
    NodeChildProcess.execFile(
      command,
      [...args],
      {
        encoding: "utf8",
        signal,
        timeout: NATIVE_QUERY_TIMEOUT_MS,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: visibility === "hidden",
      },
      (error, stdout, stderr) => {
        if (error !== null) {
          reject(
            Object.assign(new Error(error.message, { cause: error }), {
              code: (error as NodeJS.ErrnoException).code,
              stdout,
              stderr,
            }),
          );
          return;
        }
        resolve({ stdout, stderr });
      },
    );
  });

/**
 * Embedded C# Win32 Shell bridge (source-level port of DSH `file-applications-windows.js`
 * plus default HTTPS browser discovery via `AssocQueryString` + `UserChoice` registry).
 * All user inputs arrive as Base64-decoded UTF-8 strings, never PowerShell expressions.
 */
const WINDOWS_SHELL_ASSOCIATIONS_CS = String.raw`
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;
using Microsoft.Win32;

public static class PrismuxFileAssociations {
  [ComImport, Guid("973810ae-9599-4b88-9e4d-6ee98c9552da"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IEnumHandlers {
    [PreserveSig] int Next(uint count, out IHandler handler, out uint fetched);
  }
  [ComImport, Guid("f04061ac-1659-4a3f-a954-775aa57fc083"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IHandler {
    void GetName([MarshalAs(UnmanagedType.LPWStr)] out string name);
    void GetUIName([MarshalAs(UnmanagedType.LPWStr)] out string name);
    void GetIconLocation([MarshalAs(UnmanagedType.LPWStr)] out string path, out int index);
    [PreserveSig] int IsRecommended();
    void MakeDefault([MarshalAs(UnmanagedType.LPWStr)] string description);
    void Invoke(IDataObject data);
    void CreateInvoker(IDataObject data, [MarshalAs(UnmanagedType.Interface)] out object invoker);
  }
  [ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IShellItem {
    void BindToHandler(IntPtr context, ref Guid handler, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IDataObject data);
  }

  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  static extern void SHAssocEnumHandlers(string extension, uint filter, out IEnumHandlers handlers);
  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  static extern void SHCreateItemFromParsingName(string path, IntPtr context, ref Guid iid, out IShellItem item);
  [DllImport("shlwapi.dll", CharSet = CharSet.Unicode)]
  static extern int AssocQueryString(uint flags, uint kind, string association, string extra, StringBuilder output, ref uint size);
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
  static extern int SHDefExtractIcon(string path, int index, uint flags, out IntPtr large, out IntPtr small, uint size);
  [DllImport("user32.dll")]
  static extern bool DestroyIcon(IntPtr icon);
  [DllImport("shlwapi.dll", CharSet = CharSet.Unicode)]
  static extern int SHLoadIndirectString(string source, StringBuilder output, uint size, IntPtr reserved);

  [DllImport("shlwapi.dll", PreserveSig = false)]
  static extern void SHCreateThreadRef(IntPtr count, out IntPtr reference);
  [DllImport("shlwapi.dll", PreserveSig = false)]
  static extern void SHSetThreadRef(IntPtr reference);
  [DllImport("shell32.dll")]
  static extern void SHSetInstanceExplorer(IntPtr reference);

  [StructLayout(LayoutKind.Sequential)]
  struct Message {
    public IntPtr window;
    public uint message;
    public UIntPtr wParam;
    public IntPtr lParam;
    public uint time;
    public int x, y;
    public uint reserved;
  }
  [DllImport("user32.dll", SetLastError = true)]
  static extern UIntPtr SetTimer(IntPtr window, UIntPtr id, uint milliseconds, IntPtr callback);
  [DllImport("user32.dll")]
  static extern bool KillTimer(IntPtr window, UIntPtr id);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern int GetMessage(out Message message, IntPtr window, uint min, uint max);
  [DllImport("user32.dll")]
  static extern bool TranslateMessage(ref Message message);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern IntPtr DispatchMessage(ref Message message);

  static void WithShellLifetime(Action action) {
    IntPtr count = Marshal.AllocHGlobal(sizeof(int));
    IntPtr reference = IntPtr.Zero;
    try {
      Marshal.WriteInt32(count, 0);
      SHCreateThreadRef(count, out reference);
      SHSetThreadRef(reference);
      SHSetInstanceExplorer(reference);
      int owned = Marshal.ReadInt32(count);
      try { action(); }
      finally {
        if (Marshal.ReadInt32(count) > owned) {
          UIntPtr timer = SetTimer(IntPtr.Zero, UIntPtr.Zero, 10, IntPtr.Zero);
          if (timer == UIntPtr.Zero) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
          try {
            while (Marshal.ReadInt32(count) > owned) {
              Message message;
              if (GetMessage(out message, IntPtr.Zero, 0, 0) <= 0) throw new InvalidOperationException("Shell handoff message loop ended");
              TranslateMessage(ref message);
              DispatchMessage(ref message);
            }
          } finally { KillTimer(IntPtr.Zero, timer); }
        }
      }
    } finally {
      SHSetInstanceExplorer(IntPtr.Zero);
      SHSetThreadRef(IntPtr.Zero);
      int remaining = reference == IntPtr.Zero ? 0 : Marshal.Release(reference);
      if (remaining == 0) Marshal.FreeHGlobal(count);
    }
  }

  public sealed class Application {
    public string id;
    public string name;
    public string iconDataUrl;
    public bool isDefault;
    public string executablePath;
  }

  public sealed class BrowserInfo {
    public string name;
    public string executablePath;
    public string progId;
    public string iconDataUrl;
  }

  static string Associated(string association, uint kind, string extra) {
    if (String.IsNullOrEmpty(association)) return null;
    uint size = 0;
    AssocQueryString(0, kind, association, extra, null, ref size);
    if (size == 0) return null;
    var text = new StringBuilder((int)size);
    return AssocQueryString(0, kind, association, extra, text, ref size) == 0 ? text.ToString() : null;
  }

  static string ResolveIndirectString(string source) {
    if (String.IsNullOrEmpty(source)) return null;
    var output = new StringBuilder(1024);
    return SHLoadIndirectString(source, output, (uint)output.Capacity, IntPtr.Zero) == 0 ? output.ToString() : null;
  }

  static string BitmapToDataUrl(Bitmap source) {
    using (var resized = (source.Width == 32 && source.Height == 32) ? null : new Bitmap(source, new Size(32, 32)))
    using (var stream = new MemoryStream()) {
      (resized ?? source).Save(stream, ImageFormat.Png);
      return "data:image/png;base64," + Convert.ToBase64String(stream.ToArray());
    }
  }

  static string PngFromIconSource(string source, int index) {
    if (String.IsNullOrEmpty(source)) return null;
    IntPtr large = IntPtr.Zero, small = IntPtr.Zero;
    try {
      source = Environment.ExpandEnvironmentVariables(source).Trim().Trim('"');
      if (source.StartsWith("@{", StringComparison.Ordinal) && source.EndsWith("}", StringComparison.Ordinal)) {
        var resolved = ResolveIndirectString(source);
        if (!String.IsNullOrEmpty(resolved)) source = resolved;
      }
      if (Path.GetExtension(source).Equals(".png", StringComparison.OrdinalIgnoreCase) && File.Exists(source)) {
        using (var original = Image.FromFile(source))
        using (var resized = new Bitmap(original, new Size(32, 32)))
        using (var stream = new MemoryStream()) {
          resized.Save(stream, ImageFormat.Png);
          return "data:image/png;base64," + Convert.ToBase64String(stream.ToArray());
        }
      }
      if (SHDefExtractIcon(source, index, 0, out large, out small, 32) == 0 && large != IntPtr.Zero) {
        using (var image = Icon.FromHandle(large))
        using (var bitmap = image.ToBitmap()) {
          return BitmapToDataUrl(bitmap);
        }
      }
      if (File.Exists(source)) {
        using (var associated = Icon.ExtractAssociatedIcon(source)) {
          if (associated != null) {
            using (var bitmap = associated.ToBitmap()) {
              return BitmapToDataUrl(bitmap);
            }
          }
        }
      }
      return null;
    } catch (Exception) {
      return null;
    } finally {
      if (large != IntPtr.Zero) DestroyIcon(large);
      if (small != IntPtr.Zero) DestroyIcon(small);
    }
  }

  static string IconData(IHandler handler, string id, string fallbackExe) {
    string source = null; int index = 0;
    try { handler.GetIconLocation(out source, out index); } catch (Exception) {}
    if (!String.IsNullOrEmpty(source)) {
      var icon = PngFromIconSource(source, index);
      if (icon != null) return icon;
    }
    if (!String.IsNullOrEmpty(id) && !String.Equals(id, source, StringComparison.OrdinalIgnoreCase)) {
      var icon = PngFromIconSource(id, 0);
      if (icon != null) return icon;
    }
    if (!String.IsNullOrEmpty(fallbackExe) && !String.Equals(fallbackExe, source, StringComparison.OrdinalIgnoreCase)) {
      return PngFromIconSource(fallbackExe, 0);
    }
    return null;
  }

  static void Visit(string path, Action<IHandler> visit) {
    var extension = Path.GetExtension(path);
    if (extension.Length == 0) return;
    IEnumHandlers handlers;
    SHAssocEnumHandlers(extension, 0, out handlers);
    try {
      while (true) {
        IHandler handler; uint fetched;
        int result = handlers.Next(1, out handler, out fetched);
        Marshal.ThrowExceptionForHR(result);
        if (result != 0 || fetched == 0) break;
        try { visit(handler); } finally { Marshal.FinalReleaseComObject(handler); }
      }
    } finally { Marshal.FinalReleaseComObject(handlers); }
  }

  static bool MatchesDefault(string id, string executable, string appId) {
    if (String.IsNullOrEmpty(id)) return false;
    if (!String.IsNullOrEmpty(executable)) {
      if (String.Equals(id, executable, StringComparison.OrdinalIgnoreCase)) return true;
      string exeFileName = Path.GetFileName(executable);
      if (!String.IsNullOrEmpty(exeFileName) && String.Equals(Path.GetFileName(id), exeFileName, StringComparison.OrdinalIgnoreCase)) {
        return true;
      }
    }
    if (!String.IsNullOrEmpty(appId) && String.Equals(id, appId, StringComparison.OrdinalIgnoreCase)) {
      return true;
    }
    return false;
  }

  static string FriendlyNameFromExecutable(string exePath) {
    if (String.IsNullOrEmpty(exePath)) return null;
    try {
      if (File.Exists(exePath)) {
        var info = FileVersionInfo.GetVersionInfo(exePath);
        if (!String.IsNullOrWhiteSpace(info.FileDescription)) return info.FileDescription.Trim();
        if (!String.IsNullOrWhiteSpace(info.ProductName)) return info.ProductName.Trim();
      }
    } catch (Exception) {}
    return Path.GetFileNameWithoutExtension(exePath);
  }

  public static Application[] List(string path) {
    var extension = Path.GetExtension(path);
    var executable = extension.Length == 0 ? null : Associated(extension, 2, null);
    var friendly = extension.Length == 0 ? null : Associated(extension, 4, null);
    var appId = extension.Length == 0 ? null : Associated(extension, 21, null);
    var apps = new List<Application>();
    var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    try {
      Visit(path, delegate(IHandler handler) {
        string id, name;
        handler.GetName(out id);
        handler.GetUIName(out name);
        if (String.IsNullOrEmpty(id) || !seen.Add(id)) return;
        bool isDefault = MatchesDefault(id, executable, appId);
        string resolvedExe = isDefault && !String.IsNullOrEmpty(executable)
          ? executable
          : (Path.IsPathRooted(id) && File.Exists(id) ? id : null);
        apps.Add(new Application {
          id = id,
          name = String.IsNullOrWhiteSpace(name) ? (FriendlyNameFromExecutable(resolvedExe) ?? id) : name.Trim(),
          iconDataUrl = IconData(handler, id, resolvedExe),
          isDefault = isDefault,
          executablePath = resolvedExe
        });
      });
    } catch (Exception) {
      // Fall back to AssocQueryString entry below when SHAssocEnumHandlers cannot enumerate.
    }
    if (apps.Count == 0 && !String.IsNullOrEmpty(executable)) {
      apps.Add(new Application {
        id = executable,
        name = !String.IsNullOrWhiteSpace(friendly) ? friendly.Trim() : (FriendlyNameFromExecutable(executable) ?? Path.GetFileNameWithoutExtension(executable)),
        iconDataUrl = PngFromIconSource(executable, 0),
        isDefault = true,
        executablePath = executable
      });
    }
    apps.Sort(delegate(Application a, Application b) {
      if (a.isDefault == b.isDefault) return 0;
      return a.isDefault ? -1 : 1;
    });
    return apps.ToArray();
  }

  public static void Open(string path, string application) {
    WithShellLifetime(delegate { OpenRegistered(path, application); });
  }

  static void OpenRegistered(string path, string application) {
    bool opened = false;
    Visit(path, delegate(IHandler handler) {
      string id;
      handler.GetName(out id);
      if (opened || !String.Equals(id, application, StringComparison.OrdinalIgnoreCase)) return;
      var iid = typeof(IShellItem).GUID;
      IShellItem item;
      SHCreateItemFromParsingName(path, IntPtr.Zero, ref iid, out item);
      IDataObject data = null;
      try {
        var bhid = new Guid("b8c0bd9f-ed24-455c-83e6-d5390c4fe8c4");
        var dataIid = typeof(IDataObject).GUID;
        item.BindToHandler(IntPtr.Zero, ref bhid, ref dataIid, out data);
        handler.Invoke(data);
        opened = true;
      } finally {
        if (data != null) Marshal.FinalReleaseComObject(data);
        Marshal.FinalReleaseComObject(item);
      }
    });
    if (!opened) throw new InvalidOperationException("Application is not registered for this file");
  }

  static string ReadRegistryDefaultValue(RegistryKey root, string subKey) {
    try {
      using (var key = root.OpenSubKey(subKey)) {
        if (key == null) return null;
        return key.GetValue("") as string;
      }
    } catch (Exception) {
      return null;
    }
  }

  static string ReadRegistryValue(RegistryKey root, string subKey, string valueName) {
    try {
      using (var key = root.OpenSubKey(subKey)) {
        if (key == null) return null;
        return key.GetValue(valueName) as string;
      }
    } catch (Exception) {
      return null;
    }
  }

  static string ExtractExecutableFromCommand(string command) {
    if (String.IsNullOrWhiteSpace(command)) return null;
    string expanded = Environment.ExpandEnvironmentVariables(command).Trim();
    if (expanded.StartsWith("\"", StringComparison.Ordinal)) {
      int endQuote = expanded.IndexOf('"', 1);
      if (endQuote > 1) return expanded.Substring(1, endQuote - 1);
    }
    int exeIdx = expanded.IndexOf(".exe", StringComparison.OrdinalIgnoreCase);
    if (exeIdx > 0) {
      return expanded.Substring(0, exeIdx + 4).Trim('"');
    }
    int spaceIdx = expanded.IndexOf(' ');
    return (spaceIdx > 0 ? expanded.Substring(0, spaceIdx) : expanded).Trim('"');
  }

  static void ParseIconSpec(string spec, out string path, out int index) {
    path = null;
    index = 0;
    if (String.IsNullOrWhiteSpace(spec)) return;
    string trimmed = Environment.ExpandEnvironmentVariables(spec).Trim();
    int comma = trimmed.LastIndexOf(',');
    if (comma > 0) {
      int parsed;
      if (Int32.TryParse(trimmed.Substring(comma + 1).Trim(), out parsed)) {
        path = trimmed.Substring(0, comma).Trim().Trim('"');
        index = parsed;
        return;
      }
    }
    path = trimmed.Trim('"');
  }

  static string ReadProgIdForScheme(string scheme) {
    string[] paths = new string[] {
      @"Software\Microsoft\Windows\Shell\Associations\UrlAssociations\" + scheme + @"\UserChoiceLatest\ProgId",
      @"Software\Microsoft\Windows\Shell\Associations\UrlAssociations\" + scheme + @"\UserChoice"
    };
    foreach (string subKey in paths) {
      string progId = ReadRegistryValue(Registry.CurrentUser, subKey, "ProgId");
      if (!String.IsNullOrWhiteSpace(progId)) return progId.Trim();
    }
    return null;
  }

  public static BrowserInfo GetDefaultBrowser() {
    string progId = ReadProgIdForScheme("https") ?? ReadProgIdForScheme("http");
    string exePath = Associated("https", 2, "open");
    if (String.IsNullOrWhiteSpace(exePath) && !String.IsNullOrEmpty(progId)) {
      exePath = Associated(progId, 2, "open");
    }
    if (String.IsNullOrWhiteSpace(exePath) && !String.IsNullOrEmpty(progId)) {
      string cmd = ReadRegistryDefaultValue(Registry.ClassesRoot, progId + @"\shell\open\command");
      exePath = ExtractExecutableFromCommand(cmd);
    }
    if (!String.IsNullOrWhiteSpace(exePath)) {
      exePath = Environment.ExpandEnvironmentVariables(exePath).Trim().Trim('"');
    } else {
      exePath = null;
    }

    string friendlyName = null;
    if (!String.IsNullOrEmpty(progId)) {
      string appName = ReadRegistryValue(Registry.ClassesRoot, progId + @"\Application", "ApplicationName");
      if (!String.IsNullOrWhiteSpace(appName)) {
        friendlyName = appName.StartsWith("@", StringComparison.Ordinal) ? (ResolveIndirectString(appName) ?? appName) : appName;
      }
    }
    if (String.IsNullOrWhiteSpace(friendlyName)) {
      friendlyName = Associated("https", 4, "open");
    }
    if (String.IsNullOrWhiteSpace(friendlyName) && !String.IsNullOrEmpty(progId)) {
      friendlyName = Associated(progId, 4, "open");
    }
    if (String.IsNullOrWhiteSpace(friendlyName) && !String.IsNullOrEmpty(exePath)) {
      friendlyName = FriendlyNameFromExecutable(exePath);
    }

    string iconDataUrl = null;
    if (!String.IsNullOrEmpty(progId)) {
      string defaultIconSpec = ReadRegistryDefaultValue(Registry.ClassesRoot, progId + @"\DefaultIcon")
        ?? ReadRegistryValue(Registry.ClassesRoot, progId + @"\Application", "ApplicationIcon");
      string iconPath; int iconIndex;
      ParseIconSpec(defaultIconSpec, out iconPath, out iconIndex);
      if (!String.IsNullOrEmpty(iconPath)) {
        iconDataUrl = PngFromIconSource(iconPath, iconIndex);
      }
    }
    if (iconDataUrl == null && !String.IsNullOrEmpty(exePath)) {
      iconDataUrl = PngFromIconSource(exePath, 0);
    }

    if (String.IsNullOrWhiteSpace(friendlyName) && String.IsNullOrWhiteSpace(exePath)) {
      return null;
    }
    return new BrowserInfo {
      name = String.IsNullOrWhiteSpace(friendlyName) ? Path.GetFileNameWithoutExtension(exePath) : friendlyName.Trim(),
      executablePath = exePath,
      progId = progId,
      iconDataUrl = iconDataUrl
    };
  }
}
`;

const MAC_FILE_APPLICATIONS_JXA = `
ObjC.import('AppKit');
function run(argv) {
  var workspace = $.NSWorkspace.sharedWorkspace;
  var file = $.NSURL.fileURLWithPath(argv[0]);
  var preferred = workspace.URLForApplicationToOpenURL(file);
  var preferredPath = preferred.isNil() ? null : ObjC.unwrap(preferred.path);
  var urls = workspace.URLsForApplicationsToOpenURL(file);
  var apps = [];
  var seen = {};
  for (var i = 0; i < urls.count; i++) {
    var url = urls.objectAtIndex(i);
    var appPath = ObjC.unwrap(url.path);
    if (!appPath || seen[appPath]) continue;
    seen[appPath] = true;
    var icon = workspace.iconForFile(appPath);
    var thumbnail = $.NSImage.alloc.initWithSize($.NSMakeSize(32, 32));
    thumbnail.lockFocus;
    icon.drawInRectFromRectOperationFraction($.NSMakeRect(0, 0, 32, 32), $.NSZeroRect, $.NSCompositingOperationSourceOver, 1);
    thumbnail.unlockFocus;
    var bitmap = $.NSBitmapImageRep.imageRepWithData(thumbnail.TIFFRepresentation);
    var png = bitmap.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({}));
    var iconDataUrl = png.isNil() ? null : 'data:image/png;base64,' + ObjC.unwrap(png.base64EncodedStringWithOptions(0));
    apps.push({
      id: appPath,
      name: ObjC.unwrap($.NSFileManager.defaultManager.displayNameAtPath(appPath)),
      iconDataUrl: iconDataUrl,
      isDefault: appPath === preferredPath,
      executablePath: appPath
    });
  }
  return JSON.stringify(apps);
}`;

const MAC_DEFAULT_BROWSER_JXA = `
ObjC.import('AppKit');
function run() {
  var workspace = $.NSWorkspace.sharedWorkspace;
  var url = $.NSURL.URLWithString('https://example.com');
  var appUrl = workspace.URLForApplicationToOpenURL(url);
  if (appUrl.isNil()) return 'null';
  var appPath = ObjC.unwrap(appUrl.path);
  var name = ObjC.unwrap($.NSFileManager.defaultManager.displayNameAtPath(appPath));
  var bundle = $.NSBundle.bundleWithURL(appUrl);
  var bundleId = bundle.isNil() || bundle.bundleIdentifier.isNil() ? null : ObjC.unwrap(bundle.bundleIdentifier);
  var icon = workspace.iconForFile(appPath);
  var thumbnail = $.NSImage.alloc.initWithSize($.NSMakeSize(32, 32));
  thumbnail.lockFocus;
  icon.drawInRectFromRectOperationFraction($.NSMakeRect(0, 0, 32, 32), $.NSZeroRect, $.NSCompositingOperationSourceOver, 1);
  thumbnail.unlockFocus;
  var bitmap = $.NSBitmapImageRep.imageRepWithData(thumbnail.TIFFRepresentation);
  var png = bitmap.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({}));
  var iconDataUrl = png.isNil() ? null : 'data:image/png;base64,' + ObjC.unwrap(png.base64EncodedStringWithOptions(0));
  return JSON.stringify({
    name: name,
    executablePath: appPath,
    progId: bundleId,
    iconDataUrl: iconDataUrl
  });
}`;

const KNOWN_BROWSER_NAMES: Readonly<Record<string, string>> = {
  "msedge.exe": "Microsoft Edge",
  "chrome.exe": "Google Chrome",
  "firefox.exe": "Mozilla Firefox",
  "brave.exe": "Brave",
  "arc.exe": "Arc",
  "opera.exe": "Opera",
  "vivaldi.exe": "Vivaldi",
  "zen.exe": "Zen Browser",
  "waterfox.exe": "Waterfox",
  "librewolf.exe": "LibreWolf",
  "chromium.exe": "Chromium",
  "360chrome.exe": "360极速浏览器",
  "360chromex.exe": "360极速浏览器X",
  "qqbrowser.exe": "QQ浏览器",
};

interface CachedFileAppsEntry {
  readonly applications: readonly DesktopFileApplication[];
  readonly expiresAt: number;
}

const fileApplicationsCache = new Map<string, CachedFileAppsEntry>();
const fileApplicationsInFlight = new Map<string, Promise<readonly DesktopFileApplication[]>>();

let defaultBrowserCached: DesktopDefaultBrowserInfo | null | undefined = undefined;
let defaultBrowserInFlight: Promise<DesktopDefaultBrowserInfo | null> | null = null;

/** Resets all in-memory caches (intended for tests or explicit refresh). */
export function clearNativeFileAssociationsCaches(): void {
  fileApplicationsCache.clear();
  fileApplicationsInFlight.clear();
  defaultBrowserCached = undefined;
  defaultBrowserInFlight = null;
}

export function isValidIconDataUrl(value: unknown): value is string {
  return typeof value === "string" && VALID_ICON_DATA_URL_RE.test(value);
}

export function validateSafeFilesystemPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed.length === 0 || CONTROL_CHARS_RE.test(trimmed)) {
    throw new Error("Invalid filesystem path.");
  }
  return trimmed;
}

export function sanitizeSuggestedFileName(
  rawName: string | null | undefined,
  fallbackPath: string,
): string {
  const fallback =
    NodePath.basename(fallbackPath.replace(/[/\\]+/g, "/"))
      .replace(CONTROL_CHARS_RE, "")
      .trim() || "file";
  if (typeof rawName !== "string") return fallback;
  const cleaned = NodePath.basename(rawName.replace(/[/\\]+/g, "/"))
    .replace(CONTROL_CHARS_RE, "")
    .replace(/[<>:"|?*]/g, "_")
    .trim();
  if (cleaned.length === 0 || cleaned === "." || cleaned === "..") {
    return fallback;
  }
  return cleaned;
}

export function fileAssociationCacheKey(filePath: string): string {
  const normalized = filePath.trim();
  const base = normalized.slice(
    Math.max(normalized.lastIndexOf("/"), normalized.lastIndexOf("\\")) + 1,
  );
  const dot = base.lastIndexOf(".");
  if (dot > 0 && dot < base.length - 1) {
    return `ext:${base.slice(dot).toLowerCase()}`;
  }
  return `path:${normalized.toLowerCase()}`;
}

function readLruFileAppsCache(
  key: string,
  now: number,
): readonly DesktopFileApplication[] | undefined {
  const entry = fileApplicationsCache.get(key);
  if (entry === undefined) return undefined;
  if (entry.expiresAt <= now) {
    fileApplicationsCache.delete(key);
    return undefined;
  }
  // Refresh LRU recency order.
  fileApplicationsCache.delete(key);
  fileApplicationsCache.set(key, entry);
  return entry.applications;
}

function writeLruFileAppsCache(
  key: string,
  applications: readonly DesktopFileApplication[],
  now: number,
): void {
  fileApplicationsCache.delete(key);
  fileApplicationsCache.set(key, {
    applications,
    expiresAt: now + FILE_APPLICATIONS_CACHE_TTL_MS,
  });
  while (fileApplicationsCache.size > FILE_APPLICATIONS_CACHE_MAX_ENTRIES) {
    const oldestKey = fileApplicationsCache.keys().next().value;
    if (oldestKey === undefined) break;
    fileApplicationsCache.delete(oldestKey);
  }
}

export function normalizeFriendlyBrowserName(
  rawName: string | null | undefined,
  executablePath: string | null | undefined,
): string {
  const trimmed = typeof rawName === "string" ? rawName.trim() : "";
  if (trimmed.length > 0 && !/\.exe$/i.test(trimmed)) {
    return trimmed;
  }
  if (typeof executablePath === "string" && executablePath.trim().length > 0) {
    const exeName = NodePath.basename(executablePath.trim().replace(/[/\\]+/g, "/")).toLowerCase();
    const known = KNOWN_BROWSER_NAMES[exeName];
    if (known) return known;
    const stem = exeName.replace(/\.exe$/i, "");
    if (stem.length > 0) {
      return stem.charAt(0).toUpperCase() + stem.slice(1);
    }
  }
  return trimmed.replace(/\.exe$/i, "") || "默认浏览器";
}

function parseFileApplicationsPayload(raw: unknown): DesktopFileApplication[] {
  const list = Array.isArray(raw) ? raw : raw !== null && typeof raw === "object" ? [raw] : [];
  const results: DesktopFileApplication[] = [];
  const seen = new Set<string>();
  for (const entry of list) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    const id = typeof record.id === "string" ? record.id.trim() : "";
    const name = typeof record.name === "string" ? record.name.trim() : "";
    if (!id || !name) continue;
    const dedupKey = id.toLowerCase();
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    const rawIcon = record.iconDataUrl ?? record.icon ?? null;
    const iconDataUrl = isValidIconDataUrl(rawIcon) ? rawIcon : null;
    const isDefault = Boolean(record.isDefault ?? record.default);
    const executablePath =
      typeof record.executablePath === "string" && record.executablePath.trim().length > 0
        ? record.executablePath.trim()
        : null;
    results.push({
      id,
      name,
      iconDataUrl,
      isDefault,
      ...(executablePath !== null ? { executablePath } : {}),
    });
  }
  results.sort((a, b) => (a.isDefault === b.isDefault ? 0 : a.isDefault ? -1 : 1));
  return results;
}

async function runWindowsAssociationsPowerShell(
  body: string,
  signal: AbortSignal,
  run: NativeCommandRunner,
): Promise<string> {
  const script = `$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -ReferencedAssemblies System,System.Core,System.Drawing -TypeDefinition @'
${WINDOWS_SHELL_ASSOCIATIONS_CS}
'@
${body}
`;
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "prismux-file-assoc-"));
  const scriptPath = NodePath.join(directory, "associations.ps1");
  try {
    // UTF-8 BOM guarantees Windows PowerShell 5.1 parses UTF-8 correctly.
    await NodeFSP.writeFile(scriptPath, `\uFEFF${script}`, "utf8");
    const result = await run(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-File", scriptPath],
      signal,
      "hidden",
    );
    return result.stdout.trim();
  } finally {
    await NodeFSP.rm(directory, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function tryElectronFileIcon(
  filePath: string | null | undefined,
  electronHooks?: ElectronNativeHooks,
): Promise<string | null> {
  if (!filePath || !electronHooks?.getFileIcon) return null;
  try {
    const dataUrl = await electronHooks.getFileIcon(filePath);
    return isValidIconDataUrl(dataUrl) ? dataUrl : null;
  } catch {
    return null;
  }
}

async function desktopEntryFields(text: string): Promise<Record<string, string>> {
  let inMain = false;
  const fields: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith("[")) {
      inMain = trimmed === "[Desktop Entry]";
      continue;
    }
    if (!inMain || trimmed.startsWith("#")) continue;
    const sepIndex = trimmed.indexOf("=");
    if (sepIndex > 0) {
      fields[trimmed.slice(0, sepIndex).trim()] = trimmed.slice(sepIndex + 1).trim();
    }
  }
  return fields;
}

async function findLinuxDesktopFile(
  root: string,
  desktopId: string,
  directory = root,
): Promise<string | null> {
  let entries;
  try {
    entries = await NodeFSP.readdir(directory, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    const fullPath = NodePath.join(directory, entry.name);
    if (
      !entry.isDirectory() &&
      NodePath.relative(root, fullPath).split(NodePath.sep).join("-") === desktopId
    ) {
      return fullPath;
    }
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      const found = await findLinuxDesktopFile(
        root,
        desktopId,
        NodePath.join(directory, entry.name),
      );
      if (found !== null) return found;
    }
  }
  return null;
}

async function readLinuxIconDataUrl(
  iconName: string,
  dataDirs: readonly string[],
): Promise<string | null> {
  const readOne = async (candidate: string): Promise<string | null> => {
    const mime = candidate.endsWith(".png")
      ? "image/png"
      : candidate.endsWith(".svg")
        ? "image/svg+xml"
        : null;
    if (!mime) return null;
    try {
      if (!(await NodeFSP.stat(candidate)).isFile()) return null;
      const bytes = await NodeFSP.readFile(candidate);
      return `data:${mime};base64,${bytes.toString("base64")}`;
    } catch {
      return null;
    }
  };
  if (NodePath.isAbsolute(iconName)) return readOne(iconName);
  for (const dir of dataDirs) {
    for (const size of ["48x48", "32x32", "64x64", "128x128", "256x256"]) {
      for (const ext of ["png", "svg"]) {
        const hit = await readOne(
          NodePath.join(dir, "icons", "hicolor", size, "apps", `${iconName}.${ext}`),
        );
        if (hit) return hit;
      }
    }
    const scalable = await readOne(
      NodePath.join(dir, "icons", "hicolor", "scalable", "apps", `${iconName}.svg`),
    );
    if (scalable) return scalable;
    for (const ext of ["png", "svg"]) {
      const pixmap = await readOne(NodePath.join(dir, "pixmaps", `${iconName}.${ext}`));
      if (pixmap) return pixmap;
    }
  }
  return null;
}

async function queryLinuxFileApplications(
  filePath: string,
  signal: AbortSignal,
  run: NativeCommandRunner,
  env: NodeJS.ProcessEnv,
): Promise<DesktopFileApplication[]> {
  try {
    const info = await run(
      "gio",
      ["info", "-a", "standard::content-type", filePath],
      signal,
      "hidden",
    );
    const mime = /standard::content-type:\s*(\S+)/.exec(info.stdout)?.[1];
    if (!mime) return [];
    const mimeResult = await run("env", ["LC_ALL=C", "gio", "mime", mime], signal, "hidden");
    const preferred = /^Default application.*:\s*(.+\.desktop)\s*$/m.exec(mimeResult.stdout)?.[1];
    const ids = [
      ...new Set([
        ...(preferred ? [preferred] : []),
        ...mimeResult.stdout
          .split(/\r?\n/)
          .filter((line) => /^\s+.*\.desktop\s*$/.test(line))
          .map((line) => line.trim()),
      ]),
    ];
    const dataDirs = [
      env.XDG_DATA_HOME ?? NodePath.join(env.HOME ?? NodeOS.homedir(), ".local", "share"),
      ...(env.XDG_DATA_DIRS ?? "/usr/local/share:/usr/share").split(":").filter(Boolean),
    ];
    const apps: DesktopFileApplication[] = [];
    for (const id of ids) {
      let entryPath: string | null = null;
      for (const dir of dataDirs) {
        entryPath = await findLinuxDesktopFile(NodePath.join(dir, "applications"), id);
        if (entryPath) break;
      }
      if (!entryPath) continue;
      const fields = await desktopEntryFields(await NodeFSP.readFile(entryPath, "utf8"));
      if (!fields.Name || fields.Hidden === "true") continue;
      const iconDataUrl = fields.Icon ? await readLinuxIconDataUrl(fields.Icon, dataDirs) : null;
      apps.push({
        id: entryPath,
        name: fields.Name,
        iconDataUrl,
        isDefault: id === preferred,
        executablePath: entryPath,
      });
    }
    return apps;
  } catch {
    return [];
  }
}

async function queryFileApplicationsUncached(
  filePath: string,
  signal: AbortSignal,
  internals: NativeFileAssociationsInternals,
): Promise<DesktopFileApplication[]> {
  // oxlint-disable-next-line prismux/no-global-process-runtime -- platform fallback when internals omits platform
  const platform = internals.platform ?? process.platform;
  const run = internals.run ?? runNativeCommand;
  const env = internals.env ?? process.env;

  if (platform === "win32") {
    const encodedPath = Buffer.from(filePath, "utf8").toString("base64");
    const stdout = await runWindowsAssociationsPowerShell(
      `$path = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedPath}'))
ConvertTo-Json -InputObject @([PrismuxFileAssociations]::List($path)) -Depth 4 -Compress`,
      signal,
      run,
    );
    if (!stdout) return [];
    const parsed = parseFileApplicationsPayload(JSON.parse(stdout));
    // Fill missing icons via Electron's native app.getFileIcon when available.
    const enriched = await Promise.all(
      parsed.map(async (app) => {
        if (app.iconDataUrl !== null) return app;
        const fallbackIcon = await tryElectronFileIcon(
          app.executablePath ?? app.id,
          internals.electron,
        );
        return fallbackIcon ? { ...app, iconDataUrl: fallbackIcon } : app;
      }),
    );
    return enriched;
  }

  if (platform === "darwin") {
    try {
      const { stdout } = await run(
        "osascript",
        ["-l", "JavaScript", "-e", MAC_FILE_APPLICATIONS_JXA, filePath],
        signal,
        "hidden",
      );
      return parseFileApplicationsPayload(JSON.parse(stdout || "[]"));
    } catch {
      const fallbackIcon = await tryElectronFileIcon(filePath, internals.electron);
      return fallbackIcon
        ? [
            {
              id: "default",
              name: "Default Application",
              iconDataUrl: fallbackIcon,
              isDefault: true,
            },
          ]
        : [];
    }
  }

  if (platform === "linux") {
    return queryLinuxFileApplications(filePath, signal, run, env);
  }

  return [];
}

/**
 * Enumerates OS-registered applications for `filePath` (default first, with 32x32 PNG icons).
 * Results are cached per extension in an LRU cache (10-minute TTL) with in-flight deduplication.
 */
export async function listFileApplications(
  rawFilePath: string,
  options?: { readonly refresh?: boolean; readonly signal?: AbortSignal },
  internals: NativeFileAssociationsInternals = {},
): Promise<readonly DesktopFileApplication[]> {
  const filePath = validateSafeFilesystemPath(rawFilePath);
  const key = fileAssociationCacheKey(filePath);
  const now = (internals.now ?? Date.now)();

  if (!options?.refresh) {
    const cached = readLruFileAppsCache(key, now);
    if (cached !== undefined) {
      return cached;
    }
    const existing = fileApplicationsInFlight.get(key);
    if (existing !== undefined) {
      return existing;
    }
  }

  const controller = new AbortController();
  const signal = options?.signal
    ? AbortSignal.any([controller.signal, options.signal])
    : controller.signal;

  const task = queryFileApplicationsUncached(filePath, signal, internals)
    .then((apps) => {
      writeLruFileAppsCache(key, apps, (internals.now ?? Date.now)());
      return apps;
    })
    .catch(() => [] as readonly DesktopFileApplication[])
    .finally(() => {
      if (fileApplicationsInFlight.get(key) === task) {
        fileApplicationsInFlight.delete(key);
      }
    });

  fileApplicationsInFlight.set(key, task);
  return task;
}

async function queryDefaultBrowserUncached(
  signal: AbortSignal,
  internals: NativeFileAssociationsInternals,
): Promise<DesktopDefaultBrowserInfo | null> {
  // oxlint-disable-next-line prismux/no-global-process-runtime -- platform fallback when internals omits platform
  const platform = internals.platform ?? process.platform;
  const run = internals.run ?? runNativeCommand;
  const env = internals.env ?? process.env;

  if (platform === "win32") {
    const stdout = await runWindowsAssociationsPowerShell(
      `$browser = [PrismuxFileAssociations]::GetDefaultBrowser()
if ($null -eq $browser) { 'null' } else { ConvertTo-Json -InputObject $browser -Depth 4 -Compress }`,
      signal,
      run,
    );
    if (!stdout || stdout === "null") return null;
    const raw = JSON.parse(stdout) as Record<string, unknown> | null;
    if (!raw || typeof raw !== "object") return null;
    const executablePath =
      typeof raw.executablePath === "string" && raw.executablePath.trim().length > 0
        ? raw.executablePath.trim()
        : null;
    const progId =
      typeof raw.progId === "string" && raw.progId.trim().length > 0 ? raw.progId.trim() : null;
    const name = normalizeFriendlyBrowserName(
      typeof raw.name === "string" ? raw.name : null,
      executablePath,
    );
    let iconDataUrl = isValidIconDataUrl(raw.iconDataUrl) ? raw.iconDataUrl : null;
    if (iconDataUrl === null && executablePath !== null) {
      iconDataUrl = await tryElectronFileIcon(executablePath, internals.electron);
    }
    return {
      name,
      executablePath,
      progId,
      iconDataUrl,
    };
  }

  if (platform === "darwin") {
    try {
      const { stdout } = await run(
        "osascript",
        ["-l", "JavaScript", "-e", MAC_DEFAULT_BROWSER_JXA],
        signal,
        "hidden",
      );
      if (!stdout || stdout.trim() === "null") return null;
      const raw = JSON.parse(stdout) as Record<string, unknown>;
      const executablePath =
        typeof raw.executablePath === "string" && raw.executablePath.trim().length > 0
          ? raw.executablePath.trim()
          : null;
      const progId =
        typeof raw.progId === "string" && raw.progId.trim().length > 0 ? raw.progId.trim() : null;
      const name = normalizeFriendlyBrowserName(
        typeof raw.name === "string" ? raw.name : null,
        executablePath,
      );
      const iconDataUrl = isValidIconDataUrl(raw.iconDataUrl)
        ? raw.iconDataUrl
        : await tryElectronFileIcon(executablePath, internals.electron);
      return { name, executablePath, progId, iconDataUrl };
    } catch {
      return null;
    }
  }

  if (platform === "linux") {
    try {
      const { stdout } = await run(
        "xdg-settings",
        ["get", "default-web-browser"],
        signal,
        "hidden",
      );
      const desktopId = stdout.trim();
      if (!desktopId) return null;
      const dataDirs = [
        env.XDG_DATA_HOME ?? NodePath.join(env.HOME ?? NodeOS.homedir(), ".local", "share"),
        ...(env.XDG_DATA_DIRS ?? "/usr/local/share:/usr/share").split(":").filter(Boolean),
      ];
      for (const dir of dataDirs) {
        const entryPath = await findLinuxDesktopFile(NodePath.join(dir, "applications"), desktopId);
        if (!entryPath) continue;
        const fields = await desktopEntryFields(await NodeFSP.readFile(entryPath, "utf8"));
        const iconDataUrl = fields.Icon ? await readLinuxIconDataUrl(fields.Icon, dataDirs) : null;
        return {
          name: fields.Name ?? desktopId.replace(/\.desktop$/i, ""),
          executablePath: entryPath,
          progId: desktopId,
          iconDataUrl,
        };
      }
      return {
        name: desktopId.replace(/\.desktop$/i, ""),
        executablePath: null,
        progId: desktopId,
        iconDataUrl: null,
      };
    } catch {
      const fallback = env.BROWSER?.trim();
      return fallback
        ? {
            name: NodePath.basename(fallback),
            executablePath: fallback,
            progId: null,
            iconDataUrl: null,
          }
        : null;
    }
  }

  return null;
}

/**
 * Resolves the OS real default web browser name, executable path, ProgId, and 32x32 PNG icon.
 * Lazily initialized and cached in memory so subsequent reads resolve in 0ms.
 */
export async function getDefaultBrowserInfo(
  options?: { readonly refresh?: boolean; readonly signal?: AbortSignal },
  internals: NativeFileAssociationsInternals = {},
): Promise<DesktopDefaultBrowserInfo | null> {
  if (options?.refresh) {
    defaultBrowserCached = undefined;
    defaultBrowserInFlight = null;
  } else {
    if (defaultBrowserCached !== undefined) {
      return defaultBrowserCached;
    }
    if (defaultBrowserInFlight !== null) {
      return defaultBrowserInFlight;
    }
  }

  const controller = new AbortController();
  const signal = options?.signal
    ? AbortSignal.any([controller.signal, options.signal])
    : controller.signal;

  const task = queryDefaultBrowserUncached(signal, internals)
    .then((info) => {
      defaultBrowserCached = info;
      return info;
    })
    .catch(() => {
      defaultBrowserCached = null;
      return null;
    })
    .finally(() => {
      if (defaultBrowserInFlight === task) {
        defaultBrowserInFlight = null;
      }
    });

  defaultBrowserInFlight = task;
  return task;
}

/** Non-blocking warm-up hook invoked after Electron ready so first URL right-click hits 0ms cache. */
export function warmupDefaultBrowserInfo(internals: NativeFileAssociationsInternals = {}): void {
  if (defaultBrowserCached !== undefined || defaultBrowserInFlight !== null) {
    return;
  }
  void getDefaultBrowserInfo(undefined, internals).catch(() => undefined);
}

/**
 * Safely opens a local file with the specified registered application (or the OS default).
 * Strictly validates paths and avoids shell command interpolation to prevent injection.
 */
export async function openWithApplication(
  rawFilePath: string,
  rawApplication?: string | null,
  internals: NativeFileAssociationsInternals = {},
): Promise<boolean> {
  const filePath = validateSafeFilesystemPath(rawFilePath);
  const info = await NodeFSP.stat(filePath).catch(() => null);
  if (info === null) {
    return false;
  }

  const application =
    typeof rawApplication === "string" && rawApplication.trim().length > 0
      ? rawApplication.trim()
      : null;
  if (application !== null && CONTROL_CHARS_RE.test(application)) {
    throw new Error("Invalid application identifier.");
  }

  // oxlint-disable-next-line prismux/no-global-process-runtime -- platform fallback when internals omits platform
  const platform = internals.platform ?? process.platform;
  const run = internals.run ?? runNativeCommand;
  const controller = new AbortController();

  if (application === null) {
    if (internals.electron?.openPath) {
      const errorMessage = await internals.electron.openPath(filePath);
      return errorMessage === "";
    }
    if (platform === "win32") {
      try {
        await run("explorer.exe", [filePath], controller.signal, "visible");
        return true;
      } catch (error) {
        // Explorer exits 1 after delegating to the running desktop shell.
        if (error instanceof Error && "code" in error && (error as { code?: unknown }).code === 1) {
          return true;
        }
        return false;
      }
    }
    if (platform === "darwin") {
      await run("open", [filePath], controller.signal, "hidden");
      return true;
    }
    if (platform === "linux") {
      await run("xdg-open", [filePath], controller.signal, "hidden");
      return true;
    }
    return false;
  }

  if (platform === "win32") {
    const encodedPath = Buffer.from(filePath, "utf8").toString("base64");
    const encodedApp = Buffer.from(application, "utf8").toString("base64");
    try {
      await runWindowsAssociationsPowerShell(
        `$path = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedPath}'))
$application = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedApp}'))
[PrismuxFileAssociations]::Open($path, $application)`,
        controller.signal,
        run,
      );
      return true;
    } catch {
      // Fallback: if caller passed a verified absolute `.exe` path directly, launch shell-free.
      if (NodePath.isAbsolute(application) && /\.exe$/i.test(application)) {
        const exeStat = await NodeFSP.stat(application).catch(() => null);
        if (exeStat?.isFile()) {
          await run(application, [filePath], controller.signal, "visible");
          return true;
        }
      }
      return false;
    }
  }

  if (platform === "darwin") {
    await run("open", ["-a", application, filePath], controller.signal, "hidden");
    return true;
  }

  if (platform === "linux") {
    if (application.endsWith(".desktop") && NodePath.isAbsolute(application)) {
      await run("gio", ["launch", application, filePath], controller.signal, "hidden");
      return true;
    }
    return false;
  }

  return false;
}

/**
 * Reveals a file in the host OS file manager (Explorer / Finder / XDG file manager).
 */
export async function showItemInFolder(
  rawFilePath: string,
  internals: NativeFileAssociationsInternals = {},
): Promise<boolean> {
  const filePath = validateSafeFilesystemPath(rawFilePath);
  const info = await NodeFSP.stat(filePath).catch(() => null);
  if (info === null) {
    return false;
  }
  if (internals.electron?.showItemInFolder) {
    internals.electron.showItemInFolder(filePath);
    return true;
  }
  // oxlint-disable-next-line prismux/no-global-process-runtime -- platform fallback when internals omits platform
  const platform = internals.platform ?? process.platform;
  const run = internals.run ?? runNativeCommand;
  const controller = new AbortController();
  if (platform === "win32") {
    try {
      await run("explorer.exe", [`/select,${filePath}`], controller.signal, "visible");
      return true;
    } catch (error) {
      if (error instanceof Error && "code" in error && (error as { code?: unknown }).code === 1) {
        return true;
      }
      return false;
    }
  }
  if (platform === "darwin") {
    await run("open", ["-R", filePath], controller.signal, "hidden");
    return true;
  }
  if (platform === "linux") {
    await run("xdg-open", [NodePath.dirname(filePath)], controller.signal, "hidden");
    return true;
  }
  return false;
}

/**
 * Opens a native Save dialog and copies `sourcePath` to the user-selected destination via `fs.promises.copyFile`.
 */
export async function saveFileAs(
  rawSourcePath: string,
  suggestedName?: string | null,
  internals: NativeFileAssociationsInternals = {},
): Promise<DesktopSaveFileAsResult> {
  const sourcePath = validateSafeFilesystemPath(rawSourcePath);
  const sourceStat = await NodeFSP.stat(sourcePath);
  if (!sourceStat.isFile()) {
    throw new Error("Source path is not a regular file.");
  }
  if (!internals.electron?.showSaveDialog) {
    return { status: "cancelled", savedPath: null };
  }

  const safeName = sanitizeSuggestedFileName(suggestedName, sourcePath);
  const downloadsDir = internals.electron.getDownloadsPath?.() ?? NodeOS.homedir();
  const defaultPath = NodePath.join(downloadsDir, safeName);
  const extension = NodePath.extname(safeName).replace(/^\./, "").toLowerCase();
  const filters =
    extension.length > 0
      ? [
          { name: `${extension.toUpperCase()} Files`, extensions: [extension] },
          { name: "All Files", extensions: ["*"] },
        ]
      : [{ name: "All Files", extensions: ["*"] }];

  const result = await internals.electron.showSaveDialog({
    title: safeName,
    defaultPath,
    filters,
    properties: ["showOverwriteConfirmation", "createDirectory"],
  });

  if (result.canceled || !result.filePath) {
    return { status: "cancelled", savedPath: null };
  }

  const destinationPath = validateSafeFilesystemPath(result.filePath);
  const [realSource, realDest] = await Promise.all([
    NodeFSP.realpath(sourcePath).catch(() => sourcePath),
    NodeFSP.realpath(destinationPath).catch(() => destinationPath),
  ]);
  if (realSource !== realDest) {
    await NodeFSP.copyFile(sourcePath, destinationPath);
  }
  return { status: "saved", savedPath: destinationPath };
}
