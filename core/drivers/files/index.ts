// The `files` driver (task E). Stub: every part throws until the task fills it in (core/drivers/README.md).
import { type Driver, DriverError, type Method } from "../driver.ts";

const todo = (): never => {
  throw new DriverError("failed", "files is not implemented yet");
};
const stub = (kind: "read" | "write"): Method<unknown> => ({
  kind,
  parse: todo,
  cover: todo,
  run: todo,
  summary: todo,
});

export const driver: Driver = {
  key: "files",
  items: todo,
  methods: {
    read: stub("read"),
    stat: stub("read"),
    list: stub("read"),
    watch: { ...stub("read"), stream: true },
    write: stub("write"),
  },
};
