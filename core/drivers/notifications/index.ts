// The `notifications` driver (task G). Stub: every part throws until the task fills it in (core/drivers/README.md).
import { type Driver, DriverError, type Method } from "../driver.ts";

const todo = (): never => {
  throw new DriverError("failed", "notifications is not implemented yet");
};
const stub = (kind: "read" | "write"): Method<unknown> => ({
  kind,
  parse: todo,
  cover: todo,
  run: todo,
  summary: todo,
});

export const driver: Driver = {
  key: "notifications",
  items: todo,
  methods: {
    notify: stub("write"),
  },
};
