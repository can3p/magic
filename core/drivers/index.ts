// Every driver, by key. The broker looks drivers up here; a new driver is one line.
import type { DriverKey } from "../contracts.ts";
import type { Driver } from "./driver.ts";
import { driver as files } from "./files/index.ts";
import { driver as net } from "./net/index.ts";
import { driver as notifications } from "./notifications/index.ts";

export const DRIVERS: Record<DriverKey, Driver> = { net, files, notifications };
