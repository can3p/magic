// magic-auth: asks for Touch ID or the login password before the grant sheet allows a sensitive item.
// Usage: magic-auth <reason> [timeout seconds]
// Exit 0: the owner authenticated. 1: failed, cancelled or timed out. 2: no way to authenticate here.
// Before exiting it writes `magic-auth: <code>` on stdout: the host takes that line as the verdict, so a
// process that is slow to die (seen on CI after a timeout) still answers in time.
// Built by `bun run auth` in host/app (swiftc, ad-hoc signed) and copied into Magic.app as auth/magic-auth.
import Foundation
import LocalAuthentication

let args = CommandLine.arguments
let reason = args.count > 1 && !args[1].isEmpty ? args[1] : "allow an app's request"
let timeout = args.count > 2 ? (Double(args[2]) ?? 0) : 0

func say(_ fd: Int32, _ text: String) {
  let bytes = Array(text.utf8)
  _ = bytes.withUnsafeBufferPointer { write(fd, $0.baseAddress, $0.count) }
}

// One exit only: the timeout and the policy callback run on different threads, and two concurrent
// exit() calls can deadlock in atexit handlers. The first caller takes the lock and never returns.
let finishLock = NSLock()
func finish(_ code: Int32) -> Never {
  finishLock.lock()
  say(1, "magic-auth: \(code)\n")
  _exit(code)
}

// Last resort, independent of LocalAuthentication and of the lock: if the process is still here shortly
// after its timeout, it kills itself (the verdict line is already out, or the host counts it as failed).
if timeout > 0 {
  let watchdog = Thread {
    Thread.sleep(forTimeInterval: timeout + 3)
    say(2, "watchdog: still running, SIGKILL\n")
    kill(getpid(), SIGKILL)
  }
  watchdog.start()
}

// LocalAuthentication runs on a background queue, so neither the timeout nor the watchdog waits on it.
DispatchQueue.global(qos: .userInitiated).async {
  let context = LAContext()
  var error: NSError?
  guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else {
    say(2, "unavailable: \(error?.localizedDescription ?? "unknown")\n")
    finish(2)
  }
  context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { success, err in
    if let err = err { say(2, "failed: \(err.localizedDescription)\n") }
    finish(success ? 0 : 1)
  }
}

if timeout > 0 {
  DispatchQueue.global().asyncAfter(deadline: .now() + timeout) {
    say(2, "timed out\n")
    finish(1)
  }
}

dispatchMain()
