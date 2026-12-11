import type { FullConfig } from "@playwright/test";
import { cleanup } from "./prod";

// Runs even when specs fail: removes every stamped event, message, alert and upload row.
export default async function globalTeardown(config: FullConfig) {
  await cleanup(config.projects[0].use.baseURL!);
}
