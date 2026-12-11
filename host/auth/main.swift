// magic-auth: asks for Touch ID or the login password before the grant sheet allows a sensitive item.
// Usage: magic-auth <reason> [timeout seconds]
// Exit 0: the owner authenticated. 1: failed, cancelled or timed out. 2: no way to authenticate here.
// Built by `bun run auth` in host/app (swiftc, ad-hoc signed) and copied into Magic.app as auth/magic-auth.
import Foundation
import LocalAuthentication

let args = CommandLine.arguments
let reason = args.count > 1 && !args[1].isEmpty ? args[1] : "allow an app's request"
let timeout = args.count > 2 ? (Double(args[2]) ?? 0) : 0

let context = LAContext()
var error: NSError?
guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else {
  FileHandle.standardError.write("unavailable: \(error?.localizedDescription ?? "unknown")\n".data(using: .utf8)!)
  exit(2)
}

context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { success, err in
  if let err = err {
    FileHandle.standardError.write("failed: \(err.localizedDescription)\n".data(using: .utf8)!)
  }
  exit(success ? 0 : 1)
}

if timeout > 0 {
  DispatchQueue.global().asyncAfter(deadline: .now() + timeout) {
    FileHandle.standardError.write("timed out\n".data(using: .utf8)!)
    context.invalidate()
    exit(1)
  }
}

dispatchMain()
