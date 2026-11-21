// dockyard-trash: Dockyard's Mac Trash helper (recovery contract v1 §2.2).
//
//   dockyard-trash trash <absolute-path> <receipt-file>
//     Moves the item to the system Trash with
//     NSFileManager trashItemAtURL:resultingItemURL:error:, then durably writes
//     the receipt (temp file + fsync + rename + dir fsync) BEFORE printing
//     {"ok":true,"trashPath":...}. No error branch deletes anything.
//
//   dockyard-trash rename-excl <source> <target>
//     renamex_np(RENAME_EXCL): same-filesystem rename that never replaces.
//
// Output: one JSON line on stdout. Exit 0 on success, 1 on a reported error,
// 2 on usage errors. Build: tools/mac-trash-helper/build.sh
import Darwin
import Foundation

func emit(_ object: [String: Any]) {
  let data = (try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])) ?? Data("{\"ok\":false,\"code\":\"encode-failed\"}".utf8)
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write(Data("\n".utf8))
}

func fail(_ code: String, _ message: String, _ extra: [String: Any] = [:], status: Int32 = 1) -> Never {
  var object: [String: Any] = ["ok": false, "code": code, "message": message]
  object.merge(extra) { _, new in new }
  emit(object)
  exit(status)
}

func posixCode(_ err: Int32) -> String {
  switch err {
  case ENOENT: return "not-found"
  case EEXIST, ENOTEMPTY: return "exists"
  case EXDEV: return "cross-filesystem"
  case EACCES, EPERM: return "permission-denied"
  case EROFS: return "read-only-volume"
  case ENOSPC: return "no-space"
  case ENAMETOOLONG: return "name-too-long"
  case ENOTDIR: return "parent-not-directory"
  case ENOTSUP: return "unsupported"
  default: return "failed"
  }
}

func fsyncPath(_ path: String) throws {
  let fd = open(path, O_RDONLY)
  if fd < 0 { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
  defer { close(fd) }
  if fsync(fd) != 0 { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
}

func writeDurably(_ data: Data, to path: String) throws {
  let dir = (path as NSString).deletingLastPathComponent
  let temp = path + ".tmp-\(getpid())"
  let fd = open(temp, O_WRONLY | O_CREAT | O_TRUNC, 0o600)
  if fd < 0 { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
  var ok = false
  defer {
    close(fd)
    if !ok { unlink(temp) }  // only our own partial temp file, never user data
  }
  try data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
    var offset = 0
    while offset < raw.count {
      let n = write(fd, raw.baseAddress! + offset, raw.count - offset)
      if n < 0 {
        if errno == EINTR { continue }
        throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
      }
      offset += n
    }
  }
  if fsync(fd) != 0 { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
  if rename(temp, path) != 0 { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
  ok = true
  try fsyncPath(dir)
}

func cocoaCode(_ error: NSError) -> String {
  if error.domain == NSCocoaErrorDomain {
    switch error.code {
    case NSFileNoSuchFileError, NSFileReadNoSuchFileError: return "not-found"
    case NSFileWriteNoPermissionError, NSFileReadNoPermissionError: return "permission-denied"
    case NSFeatureUnsupportedError: return "trash-unsupported"
    case NSFileWriteVolumeReadOnlyError: return "read-only-volume"
    case NSFileWriteOutOfSpaceError: return "no-space"
    default: break
    }
  }
  if error.domain == NSPOSIXErrorDomain { return posixCode(Int32(error.code)) }
  if let underlying = error.userInfo[NSUnderlyingErrorKey] as? NSError { return cocoaCode(underlying) }
  return "trash-failed"
}

func trash(_ path: String, receipt: String) -> Never {
  guard path.hasPrefix("/"), receipt.hasPrefix("/") else {
    fail("invalid-argument", "paths must be absolute", status: 2)
  }
  let receiptDir = (receipt as NSString).deletingLastPathComponent
  var isDir: ObjCBool = false
  guard FileManager.default.fileExists(atPath: receiptDir, isDirectory: &isDir), isDir.boolValue,
        access(receiptDir, W_OK) == 0 else {
    // Checked before trashing: without a durable receipt we must not trash.
    fail("receipt-dir-unavailable", "receipt directory missing or not writable: \(receiptDir)")
  }
  var st = stat()
  if lstat(path, &st) != 0 {
    let err = errno
    fail(posixCode(err), String(cString: strerror(err)), ["errno": Int(err)])
  }
  let url = URL(fileURLWithPath: path)
  var volume: [String: Any] = [:]
  if let values = try? url.resourceValues(forKeys: [.volumeURLKey, .volumeUUIDStringKey]) {
    if let v = values.volume { volume["path"] = v.path }
    if let u = values.volumeUUIDString { volume["uuid"] = u }
  }
  var resulting: NSURL?
  do {
    try FileManager.default.trashItem(at: url, resultingItemURL: &resulting)
  } catch let error as NSError {
    fail(cocoaCode(error), error.localizedDescription, ["nsDomain": error.domain, "nsCode": error.code])
  }
  guard let trashPath = (resulting as URL?)?.path else {
    fail("no-resulting-url", "system returned no Trash location", ["volume": volume])
  }
  let record: [String: Any] = [
    "version": 1,
    "originalPath": path,
    "trashPath": trashPath,
    "trashedAt": ISO8601DateFormatter().string(from: Date()),
    "volume": volume,
  ]
  do {
    let data = try JSONSerialization.data(withJSONObject: record, options: [.sortedKeys])
    try writeDurably(data, to: receipt)
  } catch {
    // The item IS in the Trash; report its location so the caller can record it.
    fail("receipt-write-failed", "\(error)", ["trashPath": trashPath, "volume": volume])
  }
  emit(["ok": true, "trashPath": trashPath, "volume": volume])
  exit(0)
}

func renameExcl(_ source: String, _ target: String) -> Never {
  guard source.hasPrefix("/"), target.hasPrefix("/") else {
    fail("invalid-argument", "paths must be absolute", status: 2)
  }
  if renamex_np(source, target, UInt32(RENAME_EXCL)) != 0 {
    let err = errno
    fail(posixCode(err), String(cString: strerror(err)), ["errno": Int(err)])
  }
  emit(["ok": true, "path": target])
  exit(0)
}

let args = CommandLine.arguments
if args.count == 4 && args[1] == "trash" { trash(args[2], receipt: args[3]) }
if args.count == 4 && args[1] == "rename-excl" { renameExcl(args[2], args[3]) }
if args.count == 2 && args[1] == "--version" { emit(["ok": true, "version": 1]); exit(0) }
fail("usage", "usage: dockyard-trash trash <path> <receipt> | rename-excl <source> <target>", status: 2)
