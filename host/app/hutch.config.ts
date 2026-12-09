// Run `bun run bundle` first (it writes bundle/core.js and bundle/lib/, which electrobun.config.ts copies
// into the app). MAGIC_ENV picks the channel: the release build is `stable`.
export default {
  scripts: {
    bundle: ["bun", "run", "bundle"],
    build: ["hutch", "electrobun", "build", "--env=stable"],
  },
};
