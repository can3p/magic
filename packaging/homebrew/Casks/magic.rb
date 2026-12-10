# Homebrew cask for Magic. The release workflow (.github/workflows/release.yml) replaces :VERSION and
# :SHA256 below and pushes the result to the tap, can3p/homebrew-magic (Casks/magic.rb), when the
# HOMEBREW_TAP_TOKEN secret is set. The URL names the version, so the sha256 stays true after later releases.
cask "magic" do
  version ":VERSION"
  sha256 ":SHA256"

  url "https://github.com/can3p/magic/releases/download/v#{version}/Magic.dmg"
  name "Magic"
  desc "Live environment where agents build and change desktop apps"
  homepage "https://github.com/can3p/magic"

  depends_on macos: :ventura

  app "Magic.app"

  zap trash: [
    "~/Library/Application Support/Magic",
    "~/Magic",
  ]
end
