# Homebrew cask for Magic. The release workflow (.github/workflows/release.yml) replaces :VERSION and
# :SHA256 below and prints the filled cask in the job summary. Publishing it to a tap repository
# (can3p/homebrew-magic, Casks/magic.rb) is the owner's step; nothing here does that.
cask "magic" do
  version ":VERSION"
  sha256 ":SHA256"

  url "https://github.com/can3p/magic/releases/latest/download/Magic.dmg"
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
