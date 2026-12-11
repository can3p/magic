// magic-auth: asks for Touch ID or the login password before the grant sheet allows a sensitive item.
// Usage: magic-auth <reason> [timeout seconds]
// Exit 0: the owner authenticated. 1: failed, cancelled or timed out. 2: no way to authenticate here.
// Built by `bun run auth` in host/app (swiftc, ad-hoc signed) and copied into Magic.app as auth/magic-auth.
import Foundation
import LocalAuthentication

let args = CommandLine.arguments
let reason = args.count > 1 && !args[1].isEmpty ? args[1] : "allow an app's request"
let timeout = args.count > 2 ? (Double(args[2]) ?? 0) : 0

// One exit only: the timeout and the policy callback run on different threads, and two concurrent
// exit() calls can deadlock in atexit handlers (seen on CI: "timed out", then "canceled", then a hang).
let finishLock = NSLock()
func finish(_ code: Int32) -> Never {
  finishLock.lock()  // never unlocked: the first caller ends the process, later ones wait forever
  _exit(code)
}

let context = LAContext()
var error: NSError?
guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else {
  FileHandle.standardError.write("unavailable: \(error?.localizedDescription ?? "unknown")\n".data(using: .utf8)!)
  finish(2)
}

context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { success, err in
  if let err = err {
    FileHandle.standardError.write("failed: \(err.localizedDescription)\n".data(using: .utf8)!)
  }
  finish(success ? 0 : 1)
}

if timeout > 0 {
  DispatchQueue.global().asyncAfter(deadline: .now() + timeout) {
    FileHandle.standardError.write("timed out\n".data(using: .utf8)!)
    finish(1)
  }
}

dispatchMain()
